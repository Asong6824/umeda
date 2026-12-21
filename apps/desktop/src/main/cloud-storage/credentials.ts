import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export interface SafeStoragePort {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface GoogleOAuthClientConfig {
  client_id: string;
  client_secret?: string;
  auth_uri: string;
  token_uri: string;
}

export interface GoogleDriveSecretPayload {
  client_id: string;
  client_secret?: string;
  auth_uri: string;
  token_uri: string;
  refresh_token?: string;
  access_token?: string;
  expires_at?: number;
}

export interface GoogleDrivePublicMeta {
  root_folder_name: string;
  root_folder_id: string | null;
  account_email: string | null;
  account_name: string | null;
  client_id_hint: string | null;
}

interface StoredCredentialEnvelope {
  version: 1;
  meta: GoogleDrivePublicMeta;
  /** Encrypted JSON of GoogleDriveSecretPayload prefixed with `safe-storage:v1:`. */
  encrypted_secret: string | null;
}

const DEFAULT_AUTH_URI = 'https://accounts.google.com/o/oauth2/v2/auth';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const ENCRYPTED_PREFIX = 'safe-storage:v1:';

export class CloudCredentialError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function maskClientId(clientId: string | null | undefined): string | null {
  const trimmed = clientId?.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 16) return `${trimmed.slice(0, 4)}…`;
  return `${trimmed.slice(0, 8)}…${trimmed.slice(-14)}`;
}

/**
 * Parse a Google Cloud Console Desktop/Web OAuth client JSON file.
 * Supports `{ installed: { ... } }`, `{ web: { ... } }`, or flat `{ client_id, client_secret }`.
 */
export function parseGoogleOAuthClientJson(raw: string): GoogleOAuthClientConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CloudCredentialError('INVALID_CLIENT_JSON', '无法解析 Google OAuth 客户端 JSON 文件。');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new CloudCredentialError('INVALID_CLIENT_JSON', 'Google OAuth JSON 格式不正确。');
  }
  const obj = parsed as Record<string, unknown>;
  const section = (
    (obj.installed && typeof obj.installed === 'object' ? obj.installed : null)
    ?? (obj.web && typeof obj.web === 'object' ? obj.web : null)
    ?? obj
  ) as Record<string, unknown>;

  const clientId = typeof section.client_id === 'string' ? section.client_id.trim() : '';
  if (!clientId) {
    throw new CloudCredentialError('INVALID_CLIENT_JSON', 'JSON 中缺少有效的 client_id 字段。');
  }
  const clientSecret = typeof section.client_secret === 'string' && section.client_secret.trim()
    ? section.client_secret.trim()
    : undefined;
  const authUri = typeof section.auth_uri === 'string' && section.auth_uri.startsWith('https://')
    ? section.auth_uri
    : DEFAULT_AUTH_URI;
  const tokenUri = typeof section.token_uri === 'string' && section.token_uri.startsWith('https://')
    ? section.token_uri
    : DEFAULT_TOKEN_URI;

  return {
    client_id: clientId,
    ...(clientSecret ? { client_secret: clientSecret } : {}),
    auth_uri: authUri,
    token_uri: tokenUri,
  };
}

async function writeAtomicPrivate(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tempPath, content, { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tempPath, filePath);
  } finally {
    await fs.rm(tempPath, { force: true }).catch(() => {});
  }
}

export class GoogleDriveCredentialStore {
  constructor(
    private readonly filePath: string,
    private readonly safeStorage: SafeStoragePort,
  ) {}

  isEncryptionAvailable(): boolean {
    try {
      return this.safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  private defaultMeta(): GoogleDrivePublicMeta {
    return {
      root_folder_name: 'umeda',
      root_folder_id: null,
      account_email: null,
      account_name: null,
      client_id_hint: null,
    };
  }

  private async readEnvelope(): Promise<StoredCredentialEnvelope> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredCredentialEnvelope>;
      if (parsed.version !== 1 || !parsed.meta) {
        return { version: 1, meta: this.defaultMeta(), encrypted_secret: null };
      }
      return {
        version: 1,
        meta: {
          root_folder_name: typeof parsed.meta.root_folder_name === 'string' && parsed.meta.root_folder_name.trim()
            ? parsed.meta.root_folder_name.trim()
            : 'umeda',
          root_folder_id: typeof parsed.meta.root_folder_id === 'string' ? parsed.meta.root_folder_id : null,
          account_email: typeof parsed.meta.account_email === 'string' ? parsed.meta.account_email : null,
          account_name: typeof parsed.meta.account_name === 'string' ? parsed.meta.account_name : null,
          client_id_hint: typeof parsed.meta.client_id_hint === 'string' ? parsed.meta.client_id_hint : null,
        },
        encrypted_secret: typeof parsed.encrypted_secret === 'string' ? parsed.encrypted_secret : null,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { version: 1, meta: this.defaultMeta(), encrypted_secret: null };
      }
      throw new CloudCredentialError('CREDENTIAL_UNREADABLE', '云存储配置文件损坏或不可读。');
    }
  }

  async load(): Promise<{ meta: GoogleDrivePublicMeta; secret: GoogleDriveSecretPayload | null }> {
    const envelope = await this.readEnvelope();
    if (!envelope.encrypted_secret) {
      return { meta: envelope.meta, secret: null };
    }
    if (!envelope.encrypted_secret.startsWith(ENCRYPTED_PREFIX)) {
      throw new CloudCredentialError('CREDENTIAL_CORRUPT', '云存储密文格式无效。');
    }
    if (!this.isEncryptionAvailable()) {
      throw new CloudCredentialError('ENCRYPTION_UNAVAILABLE', '当前系统加密服务不可用，无法解密云存储凭证。');
    }
    try {
      const cipherBuf = Buffer.from(envelope.encrypted_secret.slice(ENCRYPTED_PREFIX.length), 'base64');
      const plain = this.safeStorage.decryptString(cipherBuf);
      const secret = JSON.parse(plain) as GoogleDriveSecretPayload;
      if (!secret || typeof secret.client_id !== 'string' || !secret.client_id) {
        return { meta: envelope.meta, secret: null };
      }
      return { meta: envelope.meta, secret };
    } catch {
      throw new CloudCredentialError('CREDENTIAL_DECRYPT_FAILED', '无法解密 Google Drive 凭证，请重新导入或授权。');
    }
  }

  async save(meta: GoogleDrivePublicMeta, secret: GoogleDriveSecretPayload | null): Promise<void> {
    let encryptedSecret: string | null = null;
    if (secret) {
      if (!this.isEncryptionAvailable()) {
        throw new CloudCredentialError(
          'ENCRYPTION_UNAVAILABLE',
          '系统安全加密（safeStorage）不可用，拒绝以明文保存 Google Drive 凭证。',
        );
      }
      const cipher = this.safeStorage.encryptString(JSON.stringify(secret));
      encryptedSecret = `${ENCRYPTED_PREFIX}${cipher.toString('base64')}`;
    }

    const envelope: StoredCredentialEnvelope = {
      version: 1,
      meta: {
        ...meta,
        client_id_hint: secret ? maskClientId(secret.client_id) : null,
      },
      encrypted_secret: encryptedSecret,
    };
    await writeAtomicPrivate(this.filePath, JSON.stringify(envelope, null, 2));
  }
}
