/**
 * Shared provider-agnostic Cloud Object / Large File Storage contract for Umeda.
 * First provider: Google Drive (API v3 + resumable upload + OAuth2 PKCE).
 * Future providers (Cloudflare R2, S3, OSS) implement the exact same CloudObjectRef
 * and CloudStorageRequest surface without changing Creation, KOS, or Agent callers.
 *
 * Zero React/Electron/Node runtime dependencies.
 */

export type CloudStorageProviderId = 'google_drive' | (string & {});

/** Device-independent pointer to an object stored in personal cloud storage. */
export interface CloudObjectRef {
  provider: CloudStorageProviderId;
  /** Logical slash-separated path inside the configured root folder (e.g. "creation/video/naval/ep01/ep01.mp4"). */
  remote_path: string;
  /** Provider-native immutable file ID (e.g. Google Drive fileId) for fast direct access. */
  object_id?: string | null;
  size_bytes?: number | null;
  mime_type?: string | null;
  sha256?: string | null;
  md5?: string | null;
  web_url?: string | null;
  uploaded_at?: number | null;
}

export interface CloudStorageQuota {
  usage_bytes: number | null;
  limit_bytes: number | null;
}

export interface CloudStorageStatus {
  provider: 'google_drive';
  configured_client: boolean;
  client_id_hint: string | null;
  connected: boolean;
  encryption_available: boolean;
  account_email: string | null;
  account_name: string | null;
  root_folder_name: string;
  root_folder_id: string | null;
  quota: CloudStorageQuota | null;
  authorizing: boolean;
}

export interface CloudStorageEntry {
  object_id: string;
  name: string;
  remote_path: string;
  is_folder: boolean;
  size_bytes: number | null;
  mime_type: string | null;
  md5?: string | null;
  modified_at: number | null;
  web_url: string | null;
}

export interface CloudStorageSyncSummary {
  direction: 'push' | 'pull';
  local_dir: string;
  remote_prefix: string;
  dry_run: boolean;
  scanned_files: number;
  transferred_files: number;
  skipped_files: number;
  transferred_bytes: number;
  errors: Array<{ path: string; reason: string }>;
}

export interface CloudStorageUploadResult {
  ref: CloudObjectRef;
  skipped: boolean;
}

export interface CloudStorageDownloadResult {
  local_path: string;
  size_bytes: number;
  skipped: boolean;
  ref: CloudObjectRef;
}

export type CloudStorageRequest =
  | { operation: 'status' }
  | { operation: 'import_client_json' }
  | { operation: 'configure_client'; client_id: string; client_secret?: string; root_folder_name?: string }
  | { operation: 'update_config'; root_folder_name?: string }
  | { operation: 'authorize' }
  | { operation: 'cancel_authorize' }
  | { operation: 'disconnect'; clear_client?: boolean }
  | { operation: 'upload_file'; local_path: string; remote_path: string; overwrite?: boolean; skip_if_unchanged?: boolean }
  | { operation: 'download_file'; object_id?: string; remote_path?: string; local_path: string; skip_if_unchanged?: boolean }
  | { operation: 'list'; remote_prefix?: string; limit?: number }
  | { operation: 'stat'; object_id?: string; remote_path?: string }
  | { operation: 'delete'; object_id?: string; remote_path?: string }
  | { operation: 'sync_dir'; direction: 'push' | 'pull'; local_dir: string; remote_prefix: string; dry_run?: boolean; concurrency?: number };

export interface CloudStorageResponse {
  ok?: boolean;
  errorCode?: string;
  hint?: string;
  status?: CloudStorageStatus;
  canceled?: boolean;
  upload?: CloudStorageUploadResult;
  download?: CloudStorageDownloadResult;
  entries?: CloudStorageEntry[];
  entry?: CloudStorageEntry | null;
  deleted?: boolean;
  sync?: CloudStorageSyncSummary;
}

export interface CloudStorageApi {
  available(): Promise<boolean>;
  execute(request: CloudStorageRequest): Promise<CloudStorageResponse>;
  onChanged(listener: () => void): () => void;
}

export const CLOUD_STORAGE_AVAILABLE_CHANNEL = 'umeda-cloud-storage:available';
export const CLOUD_STORAGE_EXECUTE_CHANNEL = 'umeda-cloud-storage:execute';
export const CLOUD_STORAGE_CHANGED_CHANNEL = 'umeda-cloud-storage:changed';

export function normalizeRemotePath(input: string): string {
  const cleaned = input.replace(/\\/g, '/').trim().replace(/^\/+|\/+$/g, '');
  if (!cleaned) return '';
  const segments = cleaned.split('/').filter(Boolean);
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || seg.includes('\0')) {
      throw new Error('INVALID_REMOTE_PATH');
    }
  }
  return segments.join('/');
}

export function formatStorageBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}
