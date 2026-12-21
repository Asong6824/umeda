/**
 * 测试价值
 * - 生产入口与可观察结果：GoogleDriveCredentialStore + parseGoogleOAuthClientJson + GoogleDriveClient：
 *   解析 Google Desktop OAuth JSON、safeStorage 加密落盘（无明文）及加密不可用时 fail-closed、
 *   过期令牌自动刷新、多块 resumable upload（308→200）、MD5 跳过未变化文件、流式原子下载，以及
 *   只增不删的 syncDirectory(push/pull)。
 * - 规则依据：docs/dev-rules/credentials-and-local-storage.md（凭证不得明文落盘、加密不可用拒绝降级明文）
 *   与 Umeda 原生云存储需求（替代外置 rclone CLI）。
 * - 现有覆盖缺口：新模块，尚无加密凭据与 Drive v3 传输协议单测。
 * - 最小失败输入：safeStorage 不可用仍保存明文；大于分块阈值的文件未正确发送 Content-Range 导致上传中断。
 * - tier：unit（内存 mock fetch + 内存 fake safeStorage + os.tmpdir 临时文件，不访问外网或真实账号）。
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CloudCredentialError,
  GoogleDriveCredentialStore,
  parseGoogleOAuthClientJson,
  type SafeStoragePort,
} from '../credentials';
import { GoogleDriveClient } from '../googleDriveClient';

function createFakeSafeStorage(available = true): SafeStoragePort {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.from(`enc::${plain}`, 'utf8'),
    decryptString: (buf) => {
      const text = buf.toString('utf8');
      if (!text.startsWith('enc::')) throw new Error('bad cipher');
      return text.slice(5);
    },
  };
}

describe('GoogleDriveCredentialStore & GoogleDriveClient', () => {
  let tmp: string;
  let credFile: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'umeda-cloud-storage-'));
    credFile = path.join(tmp, 'google-drive.json');
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('parses Google Desktop OAuth JSON, encrypts secrets with safeStorage, and fails closed when unavailable', async () => {
    const parsed = parseGoogleOAuthClientJson(JSON.stringify({
      installed: {
        client_id: 'fake-client-1234567890.apps.googleusercontent.com',
        client_secret: 'fake-secret-value-not-real',
        auth_uri: 'https://accounts.google.com/o/oauth2/auth',
        token_uri: 'https://oauth2.googleapis.com/token',
      },
    }));
    expect(parsed.client_id).toBe('fake-client-1234567890.apps.googleusercontent.com');

    const failStore = new GoogleDriveCredentialStore(credFile, createFakeSafeStorage(false));
    await expect(
      failStore.save(
        { root_folder_name: 'umeda', root_folder_id: null, account_email: null, account_name: null, client_id_hint: null },
        { ...parsed, refresh_token: 'fake-refresh' },
      ),
    ).rejects.toThrow(CloudCredentialError);
    expect(fs.existsSync(credFile)).toBe(false);

    const store = new GoogleDriveCredentialStore(credFile, createFakeSafeStorage(true));
    await store.save(
      { root_folder_name: 'umeda', root_folder_id: null, account_email: 'owner@example.invalid', account_name: 'Owner', client_id_hint: null },
      { ...parsed, refresh_token: 'fake-refresh-token' },
    );

    const diskRaw = fs.readFileSync(credFile, 'utf8');
    expect(diskRaw).toContain('safe-storage:v1:');
    expect(diskRaw).not.toContain('fake-secret-value-not-real');
    expect(diskRaw).not.toContain('fake-refresh-token');

    const loaded = await store.load();
    expect(loaded.secret?.refresh_token).toBe('fake-refresh-token');
    expect(loaded.meta.client_id_hint).toContain('…');
  });

  it('refreshes expired token, performs multi-chunk resumable upload, skips unchanged files, downloads, and syncs directories', async () => {
    const store = new GoogleDriveCredentialStore(credFile, createFakeSafeStorage(true));
    let now = 1_700_000_000_000;
    await store.save(
      { root_folder_name: 'umeda', root_folder_id: null, account_email: 'owner@example.invalid', account_name: 'Owner', client_id_hint: null },
      {
        client_id: 'fake-client.apps.googleusercontent.com',
        client_secret: 'fake-secret',
        auth_uri: 'https://accounts.google.com/o/oauth2/auth',
        token_uri: 'https://oauth2.googleapis.com/token',
        refresh_token: 'fake-refresh',
        access_token: 'expired-token',
        expires_at: now - 1000,
      },
    );

    // In-memory fake Google Drive backend
    let idSeq = 1;
    const folders = new Map<string, { id: string; parentId: string; name: string }>();
    const files = new Map<string, { id: string; parentId: string; name: string; mimeType: string; bytes: Buffer; md5: string }>();
    const sessions = new Map<string, { parentId: string; name: string; mimeType: string; chunks: Buffer[]; existingId?: string }>();
    let refreshCount = 0;
    const rangesSeen: string[] = [];

    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url === 'https://oauth2.googleapis.com/token') {
        refreshCount += 1;
        return new Response(JSON.stringify({ access_token: 'fresh-token', expires_in: 3600 }), { status: 200 });
      }

      if (url.startsWith('https://upload.example.invalid/session/')) {
        const session = sessions.get(url)!;
        const headers = new Headers(init?.headers);
        const range = headers.get('content-range') ?? '';
        rangesSeen.push(range);
        const bodyBuf = Buffer.from(init?.body as Uint8Array);
        session.chunks.push(bodyBuf);
        const match = /bytes (\d+)-(\d+)\/(\d+)/.exec(range);
        const end = match ? Number(match[2]) : bodyBuf.length - 1;
        const total = match ? Number(match[3]) : bodyBuf.length;
        if (end + 1 < total) {
          return new Response(null, { status: 308 });
        }
        const full = Buffer.concat(session.chunks);
        const md5 = createHash('md5').update(full).digest('hex');
        const id = session.existingId ?? `file_${idSeq++}`;
        files.set(id, { id, parentId: session.parentId, name: session.name, mimeType: session.mimeType, bytes: full, md5 });
        return new Response(JSON.stringify({
          id,
          name: session.name,
          mimeType: session.mimeType,
          size: String(full.length),
          md5Checksum: md5,
          webViewLink: `https://drive.google.com/file/d/${id}/view`,
        }), { status: 200 });
      }

      const authHeader = new Headers(init?.headers).get('authorization');
      expect(authHeader).toBe('Bearer fresh-token');

      if (url.startsWith('https://www.googleapis.com/upload/drive/v3/files')) {
        const parsedBody = JSON.parse(String(init?.body ?? '{}')) as { name: string; parents?: string[] };
        const patchMatch = /\/files\/([^?]+)/.exec(url);
        const existingId = method === 'PATCH' && patchMatch ? decodeURIComponent(patchMatch[1]) : undefined;
        const parentId = existingId ? files.get(existingId)!.parentId : (parsedBody.parents?.[0] ?? 'root');
        const sessionUrl = `https://upload.example.invalid/session/${idSeq++}`;
        const mimeType = new Headers(init?.headers).get('x-upload-content-type') ?? 'application/octet-stream';
        sessions.set(sessionUrl, { parentId, name: parsedBody.name, mimeType, chunks: [], existingId });
        return new Response(null, { status: 200, headers: { location: sessionUrl } });
      }

      if (url.startsWith('https://www.googleapis.com/drive/v3/files?') && method === 'GET') {
        const q = new URL(url).searchParams.get('q') ?? '';
        const parentMatch = /'([^']+)' in parents/.exec(q);
        const nameMatch = /name = '([^']+)'/.exec(q);
        const parentId = parentMatch?.[1] ?? 'root';
        const folderOnly = q.includes("mimeType = 'application/vnd.google-apps.folder'");
        const fileOnly = q.includes("mimeType != 'application/vnd.google-apps.folder'");

        const matched: Array<Record<string, unknown>> = [];
        if (!fileOnly) {
          for (const f of folders.values()) {
            if (f.parentId === parentId && (!nameMatch || f.name === nameMatch[1])) {
              matched.push({ id: f.id, name: f.name, mimeType: 'application/vnd.google-apps.folder' });
            }
          }
        }
        if (!folderOnly) {
          for (const f of files.values()) {
            if (f.parentId === parentId && (!nameMatch || f.name === nameMatch[1])) {
              matched.push({
                id: f.id,
                name: f.name,
                mimeType: f.mimeType,
                size: String(f.bytes.length),
                md5Checksum: f.md5,
                webViewLink: `https://drive.google.com/file/d/${f.id}/view`,
              });
            }
          }
        }
        return new Response(JSON.stringify({ files: matched }), { status: 200 });
      }

      if (url.startsWith('https://www.googleapis.com/drive/v3/files?fields=id') && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { name: string; parents: string[] };
        const id = `folder_${idSeq++}`;
        folders.set(id, { id, parentId: body.parents[0], name: body.name });
        return new Response(JSON.stringify({ id }), { status: 200 });
      }

      const fileGetMatch = /^https:\/\/www\.googleapis\.com\/drive\/v3\/files\/([^?]+)\?(.*)$/.exec(url);
      if (fileGetMatch && method === 'GET') {
        const id = decodeURIComponent(fileGetMatch[1]);
        const file = files.get(id);
        if (!file) return new Response(null, { status: 404 });
        if (fileGetMatch[2].includes('alt=media')) {
          return new Response(new Uint8Array(file.bytes), { status: 200 });
        }
        return new Response(JSON.stringify({
          id: file.id,
          name: file.name,
          mimeType: file.mimeType,
          size: String(file.bytes.length),
          md5Checksum: file.md5,
          webViewLink: `https://drive.google.com/file/d/${file.id}/view`,
        }), { status: 200 });
      }

      return new Response(JSON.stringify({ error: `unhandled ${method} ${url}` }), { status: 500 });
    });

    const client = new GoogleDriveClient({
      credentials: store,
      fetch: mockFetch as unknown as typeof globalThis.fetch,
      openExternal: async () => {},
      now: () => now,
      chunkSizeBytes: 256 * 1024, // 256 KiB chunks for fast multi-chunk test
    });

    // 600 KiB video -> 3 resumable upload chunks (256 + 256 + 88 KiB)
    const bigVideo = path.join(tmp, 'ep01.mp4');
    const bigBytes = Buffer.alloc(600 * 1024, 0x42);
    fs.writeFileSync(bigVideo, bigBytes);

    const up1 = await client.uploadFile(bigVideo, 'creation/video/naval/ep01/ep01.mp4');
    expect(refreshCount).toBe(1);
    expect(up1.skipped).toBe(false);
    expect(rangesSeen).toEqual([
      `bytes 0-262143/${bigBytes.length}`,
      `bytes 262144-524287/${bigBytes.length}`,
      `bytes 524288-${bigBytes.length - 1}/${bigBytes.length}`,
    ]);
    expect(up1.ref.object_id).toBeTruthy();

    // Second upload of identical bytes skips via MD5 match
    const up2 = await client.uploadFile(bigVideo, 'creation/video/naval/ep01/ep01.mp4');
    expect(up2.skipped).toBe(true);
    expect(up2.ref.object_id).toBe(up1.ref.object_id);

    // Download to another path and verify byte equality, then verify skip-unchanged
    const downloadedPath = path.join(tmp, 'pulled', 'ep01.mp4');
    const dl1 = await client.downloadFile({ objectId: up1.ref.object_id!, remotePath: up1.ref.remote_path, localPath: downloadedPath });
    expect(dl1.skipped).toBe(false);
    expect(fs.readFileSync(downloadedPath).equals(bigBytes)).toBe(true);

    const dl2 = await client.downloadFile({ objectId: up1.ref.object_id!, remotePath: up1.ref.remote_path, localPath: downloadedPath });
    expect(dl2.skipped).toBe(true);

    // Append-only directory sync push + pull
    const srcDir = path.join(tmp, 'sync-src');
    fs.mkdirSync(path.join(srcDir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'a.txt'), 'hello');
    fs.writeFileSync(path.join(srcDir, 'sub', 'b.txt'), 'world');
    fs.writeFileSync(path.join(srcDir, '.DS_Store'), 'ignored');

    const pushSummary = await client.syncDirectory({ direction: 'push', localDir: srcDir, remotePrefix: 'projects/video-assets' });
    expect(pushSummary).toMatchObject({ scanned_files: 2, transferred_files: 2, skipped_files: 0, errors: [] });

    const pullDir = path.join(tmp, 'sync-pull');
    const pullSummary = await client.syncDirectory({ direction: 'pull', localDir: pullDir, remotePrefix: 'projects/video-assets' });
    expect(pullSummary).toMatchObject({ scanned_files: 2, transferred_files: 2, skipped_files: 0, errors: [] });
    expect(fs.readFileSync(path.join(pullDir, 'sub', 'b.txt'), 'utf8')).toBe('world');
  });
});
