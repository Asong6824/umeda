import type {
  BlogPublisherConfigUpdate,
  BlogPublisherPublicConfig,
} from '@umeda/maker-shared/blog-studio';
import { oauthSecureStorageAvailable } from '../plugin-oauth/identityStore.js';
import { atomicWriteFileSync, readAtomicFileSync } from '../utils/atomicWriteFile.js';

export interface SafeStoragePort {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface BlogPublisherSecretPayload {
  revalidate_secret?: string;
  preview_secret?: string;
  public_read_token?: string;
  tos_access_key?: string;
  tos_secret_key?: string;
}

interface StoredBlogPublicMeta {
  site_url: string;
  local_repo_path: string;
  default_author: string;
  tos_endpoint: string;
  tos_region: string;
  tos_bucket: string;
  tos_public_base_url: string;
}

interface StoredBlogConfigEnvelope {
  version: 1;
  meta: StoredBlogPublicMeta;
  /** Encrypted JSON of BlogPublisherSecretPayload prefixed with `safe-storage:v1:`. */
  encrypted_secret: string | null;
}

const ENCRYPTED_PREFIX = 'safe-storage:v1:';

const DEFAULT_META: StoredBlogPublicMeta = {
  site_url: '',
  local_repo_path: '',
  default_author: '阿松',
  tos_endpoint: 'tos-cn-beijing.volces.com',
  tos_region: 'cn-beijing',
  tos_bucket: 'blog-assets-asong',
  tos_public_base_url: 'https://blog-assets-asong.tos-cn-beijing.volces.com',
};

export class BlogCredentialError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function normalizeUrlBase(raw: string, fieldName: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BlogCredentialError('INVALID_URL', `${fieldName} 必须是合法的 http(s) URL。`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new BlogCredentialError('INVALID_URL', `${fieldName} 仅支持 http:// 或 https:// 协议。`);
  }
  return trimmed;
}

export class BlogPublisherCredentialStore {
  constructor(
    private readonly filePath: string,
    private readonly safeStorage: SafeStoragePort,
  ) {}

  private isSecureStorageAvailable(): boolean {
    const backend = this.safeStorage.getSelectedStorageBackend?.();
    return oauthSecureStorageAvailable({
      platform: process.platform,
      available: this.safeStorage.isEncryptionAvailable(),
      backend,
    });
  }

  private async readEnvelope(): Promise<StoredBlogConfigEnvelope | null> {
    try {
      const raw = readAtomicFileSync(this.filePath);
      if (raw === null) return null;
      const parsed = JSON.parse(raw) as StoredBlogConfigEnvelope;
      if (!parsed || parsed.version !== 1 || !parsed.meta) return null;
      return parsed;
    } catch {
      throw new BlogCredentialError('BLOG_CONFIG_CORRUPT', '博客配置读取失败，请检查本机配置。');
    }
  }

  private encryptSecret(payload: BlogPublisherSecretPayload): string | null {
    const cleaned: BlogPublisherSecretPayload = {};
    for (const [key, value] of Object.entries(payload)) {
      if (typeof value === 'string' && value.trim()) {
        cleaned[key as keyof BlogPublisherSecretPayload] = value.trim();
      }
    }
    if (Object.keys(cleaned).length === 0) return null;
    if (!this.isSecureStorageAvailable()) {
      throw new BlogCredentialError(
        'SAFE_STORAGE_UNAVAILABLE',
        '当前系统密钥环加密不可用（含 Linux basic_text），已拒绝明文保存博客发布或 TOS 凭证。',
      );
    }
    const encrypted = this.safeStorage.encryptString(JSON.stringify(cleaned));
    return `${ENCRYPTED_PREFIX}${encrypted.toString('base64')}`;
  }

  private decryptSecret(raw: string | null): BlogPublisherSecretPayload {
    if (!raw) return {};
    if (!raw.startsWith(ENCRYPTED_PREFIX)) {
      throw new BlogCredentialError('BLOG_SECRET_FORMAT_INVALID', '已保存的凭证格式不受支持。');
    }
    if (!this.isSecureStorageAvailable()) {
      throw new BlogCredentialError('SAFE_STORAGE_UNAVAILABLE', '当前系统密钥环不可用，无法解密博客或 TOS 凭证。');
    }
    const buf = Buffer.from(raw.slice(ENCRYPTED_PREFIX.length), 'base64');
    const plain = this.safeStorage.decryptString(buf);
    const parsed = JSON.parse(plain) as BlogPublisherSecretPayload;
    return parsed && typeof parsed === 'object' ? parsed : {};
  }

  async readFull(): Promise<{ meta: StoredBlogPublicMeta; secrets: BlogPublisherSecretPayload }> {
    const env = await this.readEnvelope();
    if (!env) return { meta: { ...DEFAULT_META }, secrets: {} };
    const meta: StoredBlogPublicMeta = {
      ...DEFAULT_META,
      ...env.meta,
    };
    const secrets = this.decryptSecret(env.encrypted_secret);
    return { meta, secrets };
  }

  async getPublicConfig(): Promise<BlogPublisherPublicConfig> {
    const env = await this.readEnvelope();
    const meta: StoredBlogPublicMeta = env ? { ...DEFAULT_META, ...env.meta } : { ...DEFAULT_META };
    let secrets: BlogPublisherSecretPayload = {};
    if (env?.encrypted_secret) {
      try {
        secrets = this.decryptSecret(env.encrypted_secret);
      } catch {
        secrets = {};
      }
    }
    return {
      site_url: meta.site_url,
      local_repo_path: meta.local_repo_path,
      default_author: meta.default_author,
      revalidate_secret_configured: Boolean(secrets.revalidate_secret),
      preview_secret_configured: Boolean(secrets.preview_secret),
      public_read_token_configured: Boolean(secrets.public_read_token),
      tos_endpoint: meta.tos_endpoint,
      tos_region: meta.tos_region,
      tos_bucket: meta.tos_bucket,
      tos_public_base_url: meta.tos_public_base_url,
      tos_credentials_configured: Boolean(secrets.tos_access_key && secrets.tos_secret_key),
    };
  }

  async updateConfig(patch: BlogPublisherConfigUpdate): Promise<BlogPublisherPublicConfig> {
    const existingEnv = await this.readEnvelope();
    const prevMeta: StoredBlogPublicMeta = existingEnv
      ? { ...DEFAULT_META, ...existingEnv.meta }
      : { ...DEFAULT_META };
    const prevSecrets = existingEnv?.encrypted_secret ? this.decryptSecret(existingEnv.encrypted_secret) : {};

    const nextMeta: StoredBlogPublicMeta = {
      site_url: patch.site_url !== undefined ? normalizeUrlBase(patch.site_url, '个人网站地址') : prevMeta.site_url,
      local_repo_path: patch.local_repo_path !== undefined ? patch.local_repo_path.trim() : prevMeta.local_repo_path,
      default_author: patch.default_author !== undefined ? (patch.default_author.trim() || '阿松') : prevMeta.default_author,
      tos_endpoint: patch.tos_endpoint !== undefined ? patch.tos_endpoint.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '') : prevMeta.tos_endpoint,
      tos_region: patch.tos_region !== undefined ? patch.tos_region.trim() : prevMeta.tos_region,
      tos_bucket: patch.tos_bucket !== undefined ? patch.tos_bucket.trim() : prevMeta.tos_bucket,
      tos_public_base_url: patch.tos_public_base_url !== undefined ? normalizeUrlBase(patch.tos_public_base_url, 'TOS 公开访问域名') : prevMeta.tos_public_base_url,
    };

    const nextSecrets: BlogPublisherSecretPayload = { ...prevSecrets };
    const applySecret = (key: keyof BlogPublisherSecretPayload, val: string | null | undefined) => {
      if (val === undefined) return;
      if (val === null || val.trim() === '') delete nextSecrets[key];
      else nextSecrets[key] = val.trim();
    };
    applySecret('revalidate_secret', patch.revalidate_secret);
    applySecret('preview_secret', patch.preview_secret);
    applySecret('public_read_token', patch.public_read_token);
    applySecret('tos_access_key', patch.tos_access_key);
    applySecret('tos_secret_key', patch.tos_secret_key);

    const envelope: StoredBlogConfigEnvelope = {
      version: 1,
      meta: nextMeta,
      encrypted_secret: this.encryptSecret(nextSecrets),
    };

    atomicWriteFileSync(this.filePath, `${JSON.stringify(envelope, null, 2)}\n`);
    return this.getPublicConfig();
  }
}
