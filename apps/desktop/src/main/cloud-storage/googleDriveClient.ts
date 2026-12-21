import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  normalizeRemotePath,
  type CloudObjectRef,
  type CloudStorageDownloadResult,
  type CloudStorageEntry,
  type CloudStorageQuota,
  type CloudStorageStatus,
  type CloudStorageSyncSummary,
  type CloudStorageUploadResult,
} from '@umeda/maker-shared/cloud-storage';
import {
  CloudCredentialError,
  type GoogleDriveCredentialStore,
  type GoogleDrivePublicMeta,
  type GoogleDriveSecretPayload,
  type GoogleOAuthClientConfig,
} from './credentials';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const DEFAULT_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MiB (multiple of 256 KiB required by Google Drive resumable upload)
const AUTH_TIMEOUT_MS = 5 * 60_000;

const MIME_BY_EXT: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.epub': 'application/epub+zip',
  '.srt': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json',
};

export class CloudStorageError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface GoogleDriveClientDeps {
  credentials: GoogleDriveCredentialStore;
  fetch?: typeof globalThis.fetch;
  openExternal: (url: string) => Promise<void>;
  now?: () => number;
  chunkSizeBytes?: number;
}

interface DriveFileMeta {
  id: string;
  name: string;
  mimeType?: string;
  size?: string;
  md5Checksum?: string;
  modifiedTime?: string;
  webViewLink?: string;
  trashed?: boolean;
}

function escapeDriveQuery(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function guessMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

function base64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hashLocalFile(filePath: string): Promise<{ size: number; sha256: string; md5: string }> {
  const st = await fsp.stat(filePath);
  if (!st.isFile()) {
    throw new CloudStorageError('INVALID_LOCAL_FILE', `不是普通文件: ${filePath}`);
  }
  const sha = createHash('sha256');
  const md5 = createHash('md5');
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) {
    sha.update(chunk);
    md5.update(chunk);
  }
  return {
    size: st.size,
    sha256: sha.digest('hex'),
    md5: md5.digest('hex'),
  };
}

function renderOAuthCallbackHtml(success: boolean, detail: string): string {
  const title = success ? 'Google Drive 已连接' : 'Google Drive 授权未完成';
  const safeDetail = detail.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch] ?? ch));
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f8f8f6;color:#262626;}
.card{background:#fff;border:1px solid #d7d7d4;border-radius:16px;padding:28px 32px;max-width:420px;text-align:center;}
h1{font-size:18px;margin:0 0 8px;}p{font-size:14px;color:#525252;margin:0;line-height:1.6;}</style></head>
<body><div class="card"><h1>${title}</h1><p>${safeDetail}</p></div></body></html>`;
}

export class GoogleDriveClient {
  private readonly fetchFn: typeof globalThis.fetch;
  private readonly now: () => number;
  private readonly chunkSizeBytes: number;

  private refreshInFlight: Promise<string> | null = null;
  private folderLocks = new Map<string, Promise<string>>();
  private folderIdCache = new Map<string, string>();
  private activeAuthCancel: (() => void) | null = null;
  private cachedQuota: CloudStorageQuota | null = null;

  constructor(private readonly deps: GoogleDriveClientDeps) {
    this.fetchFn = deps.fetch ?? globalThis.fetch;
    this.now = deps.now ?? (() => Date.now());
    this.chunkSizeBytes = Math.max(256 * 1024, deps.chunkSizeBytes ?? DEFAULT_CHUNK_BYTES);
  }

  private clearCaches(): void {
    this.folderIdCache.clear();
    this.cachedQuota = null;
  }

  async getStatus(includeQuota = false): Promise<CloudStorageStatus> {
    const encryptionAvailable = this.deps.credentials.isEncryptionAvailable();
    let meta: GoogleDrivePublicMeta = {
      root_folder_name: 'umeda',
      root_folder_id: null,
      account_email: null,
      account_name: null,
      client_id_hint: null,
    };
    let secret: GoogleDriveSecretPayload | null = null;
    try {
      const loaded = await this.deps.credentials.load();
      meta = loaded.meta;
      secret = loaded.secret;
    } catch (error) {
      if (!(error instanceof CloudCredentialError)) throw error;
    }

    const connected = Boolean(secret?.client_id && (secret.refresh_token || secret.access_token));
    if (connected && includeQuota && !this.cachedQuota) {
      try {
        await this.refreshAboutInfo();
        const reloaded = await this.deps.credentials.load();
        meta = reloaded.meta;
      } catch {
        // Status read should never fail completely on transient network error
      }
    }

    return {
      provider: 'google_drive',
      configured_client: Boolean(secret?.client_id),
      client_id_hint: meta.client_id_hint,
      connected,
      encryption_available: encryptionAvailable,
      account_email: meta.account_email,
      account_name: meta.account_name,
      root_folder_name: meta.root_folder_name,
      root_folder_id: meta.root_folder_id,
      quota: this.cachedQuota,
      authorizing: this.activeAuthCancel !== null,
    };
  }

  async configureClient(config: GoogleOAuthClientConfig, rootFolderName?: string): Promise<CloudStorageStatus> {
    const current = await this.deps.credentials.load().catch(() => ({
      meta: { root_folder_name: 'umeda', root_folder_id: null, account_email: null, account_name: null, client_id_hint: null },
      secret: null,
    }));
    const sameClient = current.secret?.client_id === config.client_id;
    const nextRootName = rootFolderName?.trim() || current.meta.root_folder_name || 'umeda';
    const rootChanged = nextRootName !== current.meta.root_folder_name;

    const nextSecret: GoogleDriveSecretPayload = {
      client_id: config.client_id,
      ...(config.client_secret ? { client_secret: config.client_secret } : {}),
      auth_uri: config.auth_uri,
      token_uri: config.token_uri,
      ...(sameClient && current.secret?.refresh_token ? { refresh_token: current.secret.refresh_token } : {}),
      ...(sameClient && current.secret?.access_token ? { access_token: current.secret.access_token } : {}),
      ...(sameClient && current.secret?.expires_at ? { expires_at: current.secret.expires_at } : {}),
    };

    const nextMeta: GoogleDrivePublicMeta = {
      root_folder_name: nextRootName,
      root_folder_id: sameClient && !rootChanged ? current.meta.root_folder_id : null,
      account_email: sameClient ? current.meta.account_email : null,
      account_name: sameClient ? current.meta.account_name : null,
      client_id_hint: null,
    };

    this.clearCaches();
    await this.deps.credentials.save(nextMeta, nextSecret);
    return this.getStatus(false);
  }

  async updateConfig(patch: { root_folder_name?: string }): Promise<CloudStorageStatus> {
    const current = await this.deps.credentials.load();
    const nextRoot = patch.root_folder_name?.trim();
    if (nextRoot && nextRoot !== current.meta.root_folder_name) {
      this.clearCaches();
      await this.deps.credentials.save(
        { ...current.meta, root_folder_name: nextRoot, root_folder_id: null },
        current.secret,
      );
    }
    return this.getStatus(false);
  }

  async disconnect(clearClient = false): Promise<CloudStorageStatus> {
    this.cancelAuthorize();
    this.clearCaches();
    const current = await this.deps.credentials.load().catch(() => ({
      meta: { root_folder_name: 'umeda', root_folder_id: null, account_email: null, account_name: null, client_id_hint: null },
      secret: null,
    }));
    if (clearClient || !current.secret) {
      await this.deps.credentials.save(
        { root_folder_name: current.meta.root_folder_name, root_folder_id: null, account_email: null, account_name: null, client_id_hint: null },
        null,
      );
    } else {
      await this.deps.credentials.save(
        { ...current.meta, root_folder_id: null, account_email: null, account_name: null },
        {
          client_id: current.secret.client_id,
          ...(current.secret.client_secret ? { client_secret: current.secret.client_secret } : {}),
          auth_uri: current.secret.auth_uri,
          token_uri: current.secret.token_uri,
        },
      );
    }
    return this.getStatus(false);
  }

  cancelAuthorize(): boolean {
    if (!this.activeAuthCancel) return false;
    const cancel = this.activeAuthCancel;
    this.activeAuthCancel = null;
    cancel();
    return true;
  }

  async authorize(): Promise<CloudStorageStatus> {
    const loaded = await this.deps.credentials.load();
    if (!loaded.secret?.client_id) {
      throw new CloudStorageError('CLIENT_NOT_CONFIGURED', '请先导入 Google OAuth 客户端 JSON 文件。');
    }
    this.cancelAuthorize();

    const verifier = base64Url(randomBytes(32));
    const challenge = base64Url(createHash('sha256').update(verifier).digest());
    const state = base64Url(randomBytes(24));

    const { authCode, redirectUri } = await new Promise<{ authCode: string; redirectUri: string }>((resolve, reject) => {
      let settled = false;
      let boundRedirectUri = '';
      const server = http.createServer((req, res) => {
        const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (reqUrl.pathname !== '/oauth2callback') {
          res.writeHead(404);
          res.end();
          return;
        }
        const returnedState = reqUrl.searchParams.get('state');
        const returnedCode = reqUrl.searchParams.get('code');
        const returnedError = reqUrl.searchParams.get('error');

        if (returnedState !== state) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(renderOAuthCallbackHtml(false, '状态校验失败，请返回 Umeda 重新发起授权。'));
          return;
        }
        if (returnedError || !returnedCode) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(renderOAuthCallbackHtml(false, `授权未完成（${returnedError || 'missing_code'}），可关闭此页面。`));
          finish(() => reject(new CloudStorageError('OAUTH_DENIED', `Google 授权被拒绝或失败: ${returnedError || 'missing_code'}`)));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderOAuthCallbackHtml(true, '授权成功！你可以关闭此标签页并返回 Umeda。'));
        finish(() => resolve({ authCode: returnedCode, redirectUri: boundRedirectUri }));
      });

      const timer = setTimeout(() => {
        finish(() => reject(new CloudStorageError('OAUTH_TIMEOUT', 'Google Drive 授权超时，请重试。')));
      }, AUTH_TIMEOUT_MS);

      const finish = (cb: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.activeAuthCancel === cancel) this.activeAuthCancel = null;
        server.close(() => {});
        cb();
      };

      const cancel = () => {
        finish(() => reject(new CloudStorageError('OAUTH_CANCELLED', '已取消 Google Drive 授权。')));
      };
      this.activeAuthCancel = cancel;

      server.on('error', (err) => {
        finish(() => reject(new CloudStorageError('OAUTH_LOOPBACK_ERROR', `启动本地回调监听失败: ${err.message}`)));
      });

      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (!addr || typeof addr === 'string') {
          finish(() => reject(new CloudStorageError('OAUTH_LOOPBACK_ERROR', '无法获取本地回调端口。')));
          return;
        }
        boundRedirectUri = `http://127.0.0.1:${addr.port}/oauth2callback`;
        const authUrl = new URL(loaded.secret!.auth_uri);
        authUrl.searchParams.set('client_id', loaded.secret!.client_id);
        authUrl.searchParams.set('redirect_uri', boundRedirectUri);
        authUrl.searchParams.set('response_type', 'code');
        authUrl.searchParams.set('scope', DRIVE_SCOPE);
        authUrl.searchParams.set('access_type', 'offline');
        authUrl.searchParams.set('prompt', 'consent');
        authUrl.searchParams.set('code_challenge', challenge);
        authUrl.searchParams.set('code_challenge_method', 'S256');
        authUrl.searchParams.set('state', state);

        void this.deps.openExternal(authUrl.toString()).catch((err) => {
          finish(() => reject(new CloudStorageError('OAUTH_BROWSER_ERROR', `无法打开浏览器: ${err instanceof Error ? err.message : String(err)}`)));
        });
      });
    });
    const body = new URLSearchParams({
      code: authCode,
      client_id: loaded.secret.client_id,
      ...(loaded.secret.client_secret ? { client_secret: loaded.secret.client_secret } : {}),
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: verifier,
    });

    const tokenResp = await this.fetchFn(loaded.secret.token_uri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    const tokenJson = (await tokenResp.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };
    if (!tokenResp.ok || !tokenJson.access_token) {
      throw new CloudStorageError(
        'OAUTH_TOKEN_ERROR',
        `换取 Google Drive 访问令牌失败: ${tokenJson.error_description || tokenJson.error || tokenResp.status}`,
      );
    }

    const updatedSecret: GoogleDriveSecretPayload = {
      ...loaded.secret,
      access_token: tokenJson.access_token,
      refresh_token: tokenJson.refresh_token ?? loaded.secret.refresh_token,
      expires_at: this.now() + Math.max(60, Number(tokenJson.expires_in ?? 3600)) * 1000,
    };
    await this.deps.credentials.save(loaded.meta, updatedSecret);
    this.clearCaches();
    await this.refreshAboutInfo();
    return this.getStatus(true);
  }

  private async getAccessToken(): Promise<string> {
    const loaded = await this.deps.credentials.load();
    const secret = loaded.secret;
    if (!secret?.client_id || (!secret.refresh_token && !secret.access_token)) {
      throw new CloudStorageError('NOT_CONNECTED', 'Google Drive 尚未连接，请先完成授权。');
    }
    if (secret.access_token && typeof secret.expires_at === 'number' && secret.expires_at > this.now() + 60_000) {
      return secret.access_token;
    }
    if (!secret.refresh_token) {
      if (secret.access_token) return secret.access_token;
      throw new CloudStorageError('NOT_CONNECTED', 'Google Drive 授权已过期，请重新连接。');
    }

    if (!this.refreshInFlight) {
      this.refreshInFlight = (async () => {
        const body = new URLSearchParams({
          client_id: secret.client_id,
          ...(secret.client_secret ? { client_secret: secret.client_secret } : {}),
          refresh_token: secret.refresh_token!,
          grant_type: 'refresh_token',
        });
        const resp = await this.fetchFn(secret.token_uri, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
        });
        const json = (await resp.json().catch(() => ({}))) as {
          access_token?: string;
          expires_in?: number;
          error?: string;
          error_description?: string;
        };
        if (!resp.ok || !json.access_token) {
          if (json.error === 'invalid_grant') {
            await this.disconnect(false);
            throw new CloudStorageError('NOT_CONNECTED', 'Google Drive 授权已失效，请重新连接。');
          }
          throw new CloudStorageError('TOKEN_REFRESH_FAILED', `刷新 Google Drive 令牌失败: ${json.error || resp.status}`);
        }
        const nextSecret: GoogleDriveSecretPayload = {
          ...secret,
          access_token: json.access_token,
          expires_at: this.now() + Math.max(60, Number(json.expires_in ?? 3600)) * 1000,
        };
        await this.deps.credentials.save(loaded.meta, nextSecret);
        return json.access_token;
      })().finally(() => {
        this.refreshInFlight = null;
      });
    }
    return this.refreshInFlight;
  }

  private async fetchAuthed(url: string, init: RequestInit = {}, retries = 3): Promise<Response> {
    let attempt = 0;
    while (true) {
      const token = await this.getAccessToken();
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${token}`);
      const resp = await this.fetchFn(url, { ...init, headers });

      if (resp.status === 401 && attempt === 0) {
        // Force refresh once on 401
        const loaded = await this.deps.credentials.load();
        if (loaded.secret) {
          await this.deps.credentials.save(loaded.meta, { ...loaded.secret, expires_at: 0 });
        }
        attempt += 1;
        continue;
      }

      if ((resp.status === 429 || (resp.status >= 500 && resp.status < 600)) && attempt < retries) {
        attempt += 1;
        const backoffMs = Math.min(4000, 300 * 2 ** attempt);
        await new Promise((r) => setTimeout(r, backoffMs));
        continue;
      }
      return resp;
    }
  }

  private async refreshAboutInfo(): Promise<void> {
    const resp = await this.fetchAuthed(
      `${DRIVE_API_BASE}/about?fields=user(emailAddress,displayName),storageQuota(usage,limit)`,
    );
    if (!resp.ok) return;
    const data = (await resp.json().catch(() => ({}))) as {
      user?: { emailAddress?: string; displayName?: string };
      storageQuota?: { usage?: string; limit?: string };
    };
    const usage = data.storageQuota?.usage ? Number(data.storageQuota.usage) : null;
    const limit = data.storageQuota?.limit ? Number(data.storageQuota.limit) : null;
    this.cachedQuota = {
      usage_bytes: usage !== null && Number.isFinite(usage) ? usage : null,
      limit_bytes: limit !== null && Number.isFinite(limit) ? limit : null,
    };
    const loaded = await this.deps.credentials.load();
    await this.deps.credentials.save(
      {
        ...loaded.meta,
        account_email: data.user?.emailAddress ?? loaded.meta.account_email,
        account_name: data.user?.displayName ?? loaded.meta.account_name,
      },
      loaded.secret,
    );
  }

  private async findChild(parentId: string, name: string, folderOnly?: boolean): Promise<DriveFileMeta | null> {
    const parts = [
      `'${escapeDriveQuery(parentId)}' in parents`,
      `name = '${escapeDriveQuery(name)}'`,
      'trashed = false',
    ];
    if (folderOnly === true) parts.push(`mimeType = '${FOLDER_MIME}'`);
    if (folderOnly === false) parts.push(`mimeType != '${FOLDER_MIME}'`);

    const url = new URL(`${DRIVE_API_BASE}/files`);
    url.searchParams.set('q', parts.join(' and '));
    url.searchParams.set('fields', 'files(id,name,mimeType,size,md5Checksum,modifiedTime,webViewLink)');
    url.searchParams.set('pageSize', '1');
    url.searchParams.set('spaces', 'drive');

    const resp = await this.fetchAuthed(url.toString());
    if (!resp.ok) {
      throw new CloudStorageError('DRIVE_API_ERROR', `查询 Google Drive 目录失败 (${resp.status})`);
    }
    const json = (await resp.json()) as { files?: DriveFileMeta[] };
    return json.files?.[0] ?? null;
  }

  private async createFolder(parentId: string, name: string): Promise<string> {
    const resp = await this.fetchAuthed(`${DRIVE_API_BASE}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
    });
    if (!resp.ok) {
      throw new CloudStorageError('DRIVE_API_ERROR', `创建 Google Drive 目录失败 (${resp.status})`);
    }
    const json = (await resp.json()) as { id: string };
    return json.id;
  }

  private async ensureFolderUnder(parentId: string, name: string, cacheKey: string): Promise<string> {
    const cached = this.folderIdCache.get(cacheKey);
    if (cached) return cached;

    const existingLock = this.folderLocks.get(cacheKey);
    if (existingLock) return existingLock;

    const task = (async () => {
      const existing = await this.findChild(parentId, name, true);
      const id = existing ? existing.id : await this.createFolder(parentId, name);
      this.folderIdCache.set(cacheKey, id);
      return id;
    })().finally(() => {
      this.folderLocks.delete(cacheKey);
    });
    this.folderLocks.set(cacheKey, task);
    return task;
  }

  private async ensureRootFolder(): Promise<string> {
    const loaded = await this.deps.credentials.load();
    const rootName = loaded.meta.root_folder_name || 'umeda';
    if (loaded.meta.root_folder_id) {
      this.folderIdCache.set('', loaded.meta.root_folder_id);
      return loaded.meta.root_folder_id;
    }
    const id = await this.ensureFolderUnder('root', rootName, '');
    // Re-load after Drive API calls so we never clobber a freshly refreshed access token.
    const latest = await this.deps.credentials.load();
    await this.deps.credentials.save({ ...latest.meta, root_folder_id: id }, latest.secret);
    return id;
  }

  private async ensureFolderPath(remoteDir: string): Promise<string> {
    const normalized = normalizeRemotePath(remoteDir);
    let parentId = await this.ensureRootFolder();
    if (!normalized) return parentId;

    const segments = normalized.split('/');
    let prefix = '';
    for (const seg of segments) {
      prefix = prefix ? `${prefix}/${seg}` : seg;
      parentId = await this.ensureFolderUnder(parentId, seg, prefix);
    }
    return parentId;
  }

  private async findFolderPath(remoteDir: string): Promise<string | null> {
    const normalized = normalizeRemotePath(remoteDir);
    const loaded = await this.deps.credentials.load();
    const rootName = loaded.meta.root_folder_name || 'umeda';
    let parentId: string | null = loaded.meta.root_folder_id ?? this.folderIdCache.get('') ?? null;
    if (!parentId) {
      const foundRoot = await this.findChild('root', rootName, true);
      if (!foundRoot) return null;
      parentId = foundRoot.id;
      this.folderIdCache.set('', parentId);
    }
    if (!normalized) return parentId;

    let prefix = '';
    for (const seg of normalized.split('/')) {
      prefix = prefix ? `${prefix}/${seg}` : seg;
      const cached = this.folderIdCache.get(prefix);
      if (cached) {
        parentId = cached;
        continue;
      }
      const child = await this.findChild(parentId, seg, true);
      if (!child) return null;
      parentId = child.id;
      this.folderIdCache.set(prefix, parentId);
    }
    return parentId;
  }

  private async resolveFile(target: { objectId?: string; remotePath?: string }): Promise<{ meta: DriveFileMeta; remotePath: string } | null> {
    if (target.objectId) {
      const resp = await this.fetchAuthed(
        `${DRIVE_API_BASE}/files/${encodeURIComponent(target.objectId)}?fields=id,name,mimeType,size,md5Checksum,modifiedTime,webViewLink,trashed`,
      );
      if (resp.status === 404) return null;
      if (!resp.ok) throw new CloudStorageError('DRIVE_API_ERROR', `读取文件元信息失败 (${resp.status})`);
      const meta = (await resp.json()) as DriveFileMeta;
      if (meta.trashed) return null;
      return { meta, remotePath: target.remotePath ? normalizeRemotePath(target.remotePath) : meta.name };
    }

    if (target.remotePath) {
      const normalized = normalizeRemotePath(target.remotePath);
      if (!normalized) return null;
      const segments = normalized.split('/');
      const fileName = segments.pop()!;
      const parentDir = segments.join('/');
      const parentId = await this.findFolderPath(parentDir);
      if (!parentId) return null;
      const child = await this.findChild(parentId, fileName);
      if (!child) return null;
      return { meta: child, remotePath: normalized };
    }

    throw new CloudStorageError('INVALID_INPUT', '请提供 object_id 或 remote_path。');
  }

  async uploadFile(
    localPath: string,
    remotePathInput: string,
    options: { overwrite?: boolean; skipIfUnchanged?: boolean } = {},
  ): Promise<CloudStorageUploadResult> {
    const remotePath = normalizeRemotePath(remotePathInput);
    if (!remotePath) {
      throw new CloudStorageError('INVALID_INPUT', 'remote_path 不能为空。');
    }
    const { size, sha256, md5 } = await hashLocalFile(localPath);
    const mimeType = guessMimeType(localPath);

    const segments = remotePath.split('/');
    const fileName = segments.pop()!;
    const parentDir = segments.join('/');
    const parentId = await this.ensureFolderPath(parentDir);

    const existing = await this.findChild(parentId, fileName, false);
    if (existing && options.skipIfUnchanged !== false && existing.md5Checksum && existing.md5Checksum === md5) {
      return {
        skipped: true,
        ref: {
          provider: 'google_drive',
          remote_path: remotePath,
          object_id: existing.id,
          size_bytes: size,
          mime_type: existing.mimeType ?? mimeType,
          sha256,
          md5,
          web_url: existing.webViewLink ?? `https://drive.google.com/file/d/${existing.id}/view`,
          uploaded_at: existing.modifiedTime ? Date.parse(existing.modifiedTime) : this.now(),
        },
      };
    }

    // Start Google Drive Resumable Upload session
    const isPatch = Boolean(existing && options.overwrite !== false);
    const initUrl = isPatch
      ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(existing!.id)}?uploadType=resumable&fields=id,name,mimeType,size,md5Checksum,modifiedTime,webViewLink`
      : `${DRIVE_UPLOAD_BASE}/files?uploadType=resumable&fields=id,name,mimeType,size,md5Checksum,modifiedTime,webViewLink`;

    const initResp = await this.fetchAuthed(initUrl, {
      method: isPatch ? 'PATCH' : 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Upload-Content-Type': mimeType,
        'X-Upload-Content-Length': String(size),
      },
      body: JSON.stringify(isPatch ? { name: fileName } : { name: fileName, parents: [parentId] }),
    });
    if (!initResp.ok) {
      throw new CloudStorageError('DRIVE_UPLOAD_ERROR', `初始化 Google Drive 上传会话失败 (${initResp.status})`);
    }
    const uploadUri = initResp.headers.get('location');
    if (!uploadUri) {
      throw new CloudStorageError('DRIVE_UPLOAD_ERROR', 'Google Drive 未返回 resumable upload 地址。');
    }

    let uploadedMeta: DriveFileMeta | null = null;
    if (size === 0) {
      const resp = await this.fetchFn(uploadUri, {
        method: 'PUT',
        headers: { 'Content-Length': '0', 'Content-Type': mimeType },
        body: new Uint8Array(0),
      });
      if (!resp.ok) throw new CloudStorageError('DRIVE_UPLOAD_ERROR', `上传空文件失败 (${resp.status})`);
      uploadedMeta = (await resp.json()) as DriveFileMeta;
    } else {
      const handle = await fsp.open(localPath, 'r');
      try {
        let offset = 0;
        while (offset < size) {
          const chunkLen = Math.min(this.chunkSizeBytes, size - offset);
          const buffer = Buffer.allocUnsafe(chunkLen);
          const { bytesRead } = await handle.read(buffer, 0, chunkLen, offset);
          if (bytesRead <= 0) break;
          const slice = bytesRead === chunkLen ? buffer : buffer.subarray(0, bytesRead);
          const end = offset + bytesRead - 1;

          let attempt = 0;
          while (true) {
            const resp = await this.fetchFn(uploadUri, {
              method: 'PUT',
              headers: {
                'Content-Type': mimeType,
                'Content-Length': String(bytesRead),
                'Content-Range': `bytes ${offset}-${end}/${size}`,
              },
              body: slice,
            });
            if (resp.status === 308) {
              break;
            }
            if (resp.status === 200 || resp.status === 201) {
              uploadedMeta = (await resp.json()) as DriveFileMeta;
              break;
            }
            if ((resp.status === 429 || resp.status >= 500) && attempt < 3) {
              attempt += 1;
              await new Promise((r) => setTimeout(r, Math.min(4000, 300 * 2 ** attempt)));
              continue;
            }
            throw new CloudStorageError('DRIVE_UPLOAD_ERROR', `分块上传失败 (HTTP ${resp.status} at bytes ${offset}-${end})`);
          }
          offset += bytesRead;
        }
      } finally {
        await handle.close();
      }
    }

    if (!uploadedMeta?.id) {
      throw new CloudStorageError('DRIVE_UPLOAD_ERROR', '上传完成但未收到 Google Drive 文件回执。');
    }

    return {
      skipped: false,
      ref: {
        provider: 'google_drive',
        remote_path: remotePath,
        object_id: uploadedMeta.id,
        size_bytes: size,
        mime_type: uploadedMeta.mimeType ?? mimeType,
        sha256,
        md5: uploadedMeta.md5Checksum ?? md5,
        web_url: uploadedMeta.webViewLink ?? `https://drive.google.com/file/d/${uploadedMeta.id}/view`,
        uploaded_at: this.now(),
      },
    };
  }

  async downloadFile(options: {
    objectId?: string;
    remotePath?: string;
    localPath: string;
    skipIfUnchanged?: boolean;
  }): Promise<CloudStorageDownloadResult> {
    const resolved = await this.resolveFile({ objectId: options.objectId, remotePath: options.remotePath });
    if (!resolved) {
      throw new CloudStorageError('NOT_FOUND', 'Google Drive 上未找到对应文件。');
    }
    const { meta, remotePath } = resolved;

    if (options.skipIfUnchanged !== false && meta.md5Checksum) {
      const localCheck = await hashLocalFile(options.localPath).catch(() => null);
      if (localCheck && localCheck.md5 === meta.md5Checksum) {
        return {
          local_path: options.localPath,
          size_bytes: localCheck.size,
          skipped: true,
          ref: {
            provider: 'google_drive',
            remote_path: remotePath,
            object_id: meta.id,
            size_bytes: localCheck.size,
            mime_type: meta.mimeType ?? null,
            sha256: localCheck.sha256,
            md5: meta.md5Checksum,
            web_url: meta.webViewLink ?? `https://drive.google.com/file/d/${meta.id}/view`,
            uploaded_at: meta.modifiedTime ? Date.parse(meta.modifiedTime) : null,
          },
        };
      }
    }

    const resp = await this.fetchAuthed(`${DRIVE_API_BASE}/files/${encodeURIComponent(meta.id)}?alt=media`);
    if (!resp.ok || !resp.body) {
      throw new CloudStorageError('DRIVE_DOWNLOAD_ERROR', `下载文件失败 (${resp.status})`);
    }

    await fsp.mkdir(path.dirname(options.localPath), { recursive: true });
    const tempPath = `${options.localPath}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      const nodeReadable = Readable.fromWeb(resp.body as unknown as import('node:stream/web').ReadableStream);
      await pipeline(nodeReadable, fs.createWriteStream(tempPath));
      await fsp.rename(tempPath, options.localPath);
    } catch (error) {
      await fsp.rm(tempPath, { force: true }).catch(() => {});
      throw error;
    }

    const downloaded = await hashLocalFile(options.localPath);
    return {
      local_path: options.localPath,
      size_bytes: downloaded.size,
      skipped: false,
      ref: {
        provider: 'google_drive',
        remote_path: remotePath,
        object_id: meta.id,
        size_bytes: downloaded.size,
        mime_type: meta.mimeType ?? null,
        sha256: downloaded.sha256,
        md5: meta.md5Checksum ?? downloaded.md5,
        web_url: meta.webViewLink ?? `https://drive.google.com/file/d/${meta.id}/view`,
        uploaded_at: meta.modifiedTime ? Date.parse(meta.modifiedTime) : null,
      },
    };
  }

  async list(remotePrefix = '', limit = 100): Promise<CloudStorageEntry[]> {
    const normalized = normalizeRemotePath(remotePrefix);
    const folderId = await this.findFolderPath(normalized);
    if (!folderId) return [];

    const url = new URL(`${DRIVE_API_BASE}/files`);
    url.searchParams.set('q', `'${escapeDriveQuery(folderId)}' in parents and trashed = false`);
    url.searchParams.set('fields', 'files(id,name,mimeType,size,md5Checksum,modifiedTime,webViewLink)');
    url.searchParams.set('pageSize', String(Math.min(Math.max(1, limit), 200)));
    url.searchParams.set('orderBy', 'folder,name');
    url.searchParams.set('spaces', 'drive');

    const resp = await this.fetchAuthed(url.toString());
    if (!resp.ok) {
      throw new CloudStorageError('DRIVE_API_ERROR', `列出 Google Drive 目录失败 (${resp.status})`);
    }
    const json = (await resp.json()) as { files?: DriveFileMeta[] };
    return (json.files ?? []).map((file) => {
      const isFolder = file.mimeType === FOLDER_MIME;
      return {
        object_id: file.id,
        name: file.name,
        remote_path: normalized ? `${normalized}/${file.name}` : file.name,
        is_folder: isFolder,
        size_bytes: file.size ? Number(file.size) : null,
        mime_type: file.mimeType ?? null,
        md5: file.md5Checksum ?? null,
        modified_at: file.modifiedTime ? Date.parse(file.modifiedTime) : null,
        web_url: file.webViewLink ?? (isFolder
          ? `https://drive.google.com/drive/folders/${file.id}`
          : `https://drive.google.com/file/d/${file.id}/view`),
      };
    });
  }

  async stat(target: { objectId?: string; remotePath?: string }): Promise<CloudStorageEntry | null> {
    const resolved = await this.resolveFile(target);
    if (!resolved) return null;
    const { meta, remotePath } = resolved;
    const isFolder = meta.mimeType === FOLDER_MIME;
    return {
      object_id: meta.id,
      name: meta.name,
      remote_path: remotePath,
      is_folder: isFolder,
      size_bytes: meta.size ? Number(meta.size) : null,
      mime_type: meta.mimeType ?? null,
      md5: meta.md5Checksum ?? null,
      modified_at: meta.modifiedTime ? Date.parse(meta.modifiedTime) : null,
      web_url: meta.webViewLink ?? (isFolder
        ? `https://drive.google.com/drive/folders/${meta.id}`
        : `https://drive.google.com/file/d/${meta.id}/view`),
    };
  }

  async delete(target: { objectId?: string; remotePath?: string }): Promise<boolean> {
    const resolved = await this.resolveFile(target);
    if (!resolved) return false;
    const resp = await this.fetchAuthed(`${DRIVE_API_BASE}/files/${encodeURIComponent(resolved.meta.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    });
    if (!resp.ok) {
      throw new CloudStorageError('DRIVE_API_ERROR', `移入 Google Drive 回收站失败 (${resp.status})`);
    }
    this.folderIdCache.clear();
    return true;
  }

  /**
   * Append-only directory sync (exact `rclone copy` semantics: never deletes remote or local files).
   */
  async syncDirectory(options: {
    direction: 'push' | 'pull';
    localDir: string;
    remotePrefix: string;
    dryRun?: boolean;
    concurrency?: number;
  }): Promise<CloudStorageSyncSummary> {
    const remotePrefix = normalizeRemotePath(options.remotePrefix);
    const concurrency = Math.min(6, Math.max(1, options.concurrency ?? 3));
    const dryRun = options.dryRun === true;
    const summary: CloudStorageSyncSummary = {
      direction: options.direction,
      local_dir: options.localDir,
      remote_prefix: remotePrefix,
      dry_run: dryRun,
      scanned_files: 0,
      transferred_files: 0,
      skipped_files: 0,
      transferred_bytes: 0,
      errors: [],
    };

    const runPool = async <T>(items: T[], worker: (item: T) => Promise<void>) => {
      let cursor = 0;
      const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        while (cursor < items.length) {
          const idx = cursor;
          cursor += 1;
          await worker(items[idx]);
        }
      });
      await Promise.all(runners);
    };

    if (options.direction === 'push') {
      const files: Array<{ localPath: string; relPath: string }> = [];
      const walk = async (dir: string, relPrefix: string) => {
        const entries = await fsp.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.name === '.DS_Store' || entry.name === '.git' || entry.name.endsWith('.tmp') || entry.name.includes('.part')) continue;
          const abs = path.join(dir, entry.name);
          const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
          if (entry.isDirectory()) {
            await walk(abs, rel);
          } else if (entry.isFile()) {
            files.push({ localPath: abs, relPath: rel });
          }
        }
      };
      await walk(options.localDir, '');
      summary.scanned_files = files.length;

      await runPool(files, async (item) => {
        const targetRemote = remotePrefix ? `${remotePrefix}/${item.relPath}` : item.relPath;
        try {
          if (dryRun) {
            const existing = await this.stat({ remotePath: targetRemote });
            const localInfo = await hashLocalFile(item.localPath);
            if (existing?.md5 && existing.md5 === localInfo.md5) {
              summary.skipped_files += 1;
            } else {
              summary.transferred_files += 1;
              summary.transferred_bytes += localInfo.size;
            }
            return;
          }
          const res = await this.uploadFile(item.localPath, targetRemote, { overwrite: true, skipIfUnchanged: true });
          if (res.skipped) summary.skipped_files += 1;
          else {
            summary.transferred_files += 1;
            summary.transferred_bytes += res.ref.size_bytes ?? 0;
          }
        } catch (error) {
          summary.errors.push({ path: item.relPath, reason: error instanceof Error ? error.message : String(error) });
        }
      });
      return summary;
    }

    // Pull: recursively collect remote files under remotePrefix
    const remoteFiles: CloudStorageEntry[] = [];
    const walkRemote = async (prefix: string) => {
      const entries = await this.list(prefix, 200);
      for (const entry of entries) {
        if (entry.is_folder) {
          await walkRemote(entry.remote_path);
        } else {
          remoteFiles.push(entry);
        }
      }
    };
    await walkRemote(remotePrefix);
    summary.scanned_files = remoteFiles.length;

    await runPool(remoteFiles, async (entry) => {
      const rel = remotePrefix && entry.remote_path.startsWith(`${remotePrefix}/`)
        ? entry.remote_path.slice(remotePrefix.length + 1)
        : entry.remote_path;
      const destPath = path.join(options.localDir, ...rel.split('/'));
      try {
        if (dryRun) {
          const localInfo = await hashLocalFile(destPath).catch(() => null);
          if (localInfo && entry.md5 && localInfo.md5 === entry.md5) {
            summary.skipped_files += 1;
          } else {
            summary.transferred_files += 1;
            summary.transferred_bytes += entry.size_bytes ?? 0;
          }
          return;
        }
        const res = await this.downloadFile({
          objectId: entry.object_id,
          remotePath: entry.remote_path,
          localPath: destPath,
          skipIfUnchanged: true,
        });
        if (res.skipped) summary.skipped_files += 1;
        else {
          summary.transferred_files += 1;
          summary.transferred_bytes += res.size_bytes;
        }
      } catch (error) {
        summary.errors.push({ path: rel, reason: error instanceof Error ? error.message : String(error) });
      }
    });
    return summary;
  }
}
