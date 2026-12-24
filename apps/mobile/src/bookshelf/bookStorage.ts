import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Network from 'expo-network';
import { Directory, File, Paths } from 'expo-file-system';
import { VaultClient, type VaultSummary } from '@umeda/device-link';
import { COVERS_ROOT } from '../../../../packages/kos-workbench/src/library/paths';
import {
  nativeBookReaderAvailable,
  nativeBookReaderModule,
  type BookDownloadProgressEvent,
  type BookDownloadResult,
  type LocalBookEntry,
} from '../../modules/umeda-book-reader/src';

export interface ActiveDownloadState {
  hash: string;
  progress: number;
  bytesWritten: number;
  totalBytes: number;
}

export interface BookStorageSnapshot {
  scope: string;
  books: Record<string, LocalBookEntry>;
  covers: Record<string, string>;
  downloads: Record<string, ActiveDownloadState>;
  pinnedHashes: string[];
  totalBytes: number;
  cacheLimitBytes: number;
  wifiPreloadEnabled: boolean;
}

export const CACHE_LIMIT_OPTIONS = [
  { labelKey: 'umedaBookshelf.cacheLimit2G', bytes: 2 * 1024 * 1024 * 1024 },
  { labelKey: 'umedaBookshelf.cacheLimit5G', bytes: 5 * 1024 * 1024 * 1024 },
  { labelKey: 'umedaBookshelf.cacheLimitUnlimited', bytes: 0 },
] as const;

const PREFS_KEY_PREFIX = 'umeda.bookshelf.storage.v1.';
const DEFAULT_CACHE_LIMIT_BYTES = 5 * 1024 * 1024 * 1024;

interface PersistedStoragePrefs {
  pinnedHashes: string[];
  cacheLimitBytes: number;
  wifiPreloadEnabled: boolean;
}

let state: BookStorageSnapshot = {
  scope: '',
  books: {},
  covers: {},
  downloads: {},
  pinnedHashes: [],
  totalBytes: 0,
  cacheLimitBytes: DEFAULT_CACHE_LIMIT_BYTES,
  wifiPreloadEnabled: true,
};

const listeners = new Set<() => void>();
let progressSub: { remove(): void } | null = null;
let loadedScope = '';
let preloading = false;
const inflightCoverFetches = new Set<string>();
const uploadedCoverKeys = new Set<string>();

function sanitizeScope(scope: string): string {
  const cleaned = scope.replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned ? cleaned.slice(0, 96) : 'default';
}

function emit() {
  for (const listener of listeners) listener();
}

function setState(patch: Partial<BookStorageSnapshot>) {
  state = { ...state, ...patch };
  emit();
}

function ensureProgressListener() {
  if (progressSub || !nativeBookReaderAvailable || !nativeBookReaderModule?.addListener) return;
  progressSub = nativeBookReaderModule.addListener('onDownloadProgress', (event: BookDownloadProgressEvent) => {
    const prev = state.downloads[event.hash];
    if (
      prev
      && Math.abs(prev.progress - event.progress) < 0.005
      && event.progress < 1
    ) {
      return;
    }
    setState({
      downloads: {
        ...state.downloads,
        [event.hash]: {
          hash: event.hash,
          progress: event.progress,
          bytesWritten: event.bytesWritten,
          totalBytes: event.totalBytes,
        },
      },
    });
  });
}

async function persistPrefs(scope: string, prefs: PersistedStoragePrefs) {
  if (!scope) return;
  await AsyncStorage.setItem(PREFS_KEY_PREFIX + scope, JSON.stringify(prefs)).catch(() => undefined);
}

async function loadPrefs(scope: string): Promise<PersistedStoragePrefs> {
  const fallback: PersistedStoragePrefs = {
    pinnedHashes: [],
    cacheLimitBytes: DEFAULT_CACHE_LIMIT_BYTES,
    wifiPreloadEnabled: true,
  };
  if (!scope) return fallback;
  try {
    const raw = await AsyncStorage.getItem(PREFS_KEY_PREFIX + scope);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedStoragePrefs>;
    return {
      pinnedHashes: Array.isArray(parsed.pinnedHashes) ? parsed.pinnedHashes.filter((h): h is string => typeof h === 'string') : [],
      cacheLimitBytes: typeof parsed.cacheLimitBytes === 'number' && parsed.cacheLimitBytes >= 0 ? parsed.cacheLimitBytes : DEFAULT_CACHE_LIMIT_BYTES,
      wifiPreloadEnabled: typeof parsed.wifiPreloadEnabled === 'boolean' ? parsed.wifiPreloadEnabled : true,
    };
  } catch {
    return fallback;
  }
}

export function subscribeBookStorage(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getBookStorageSnapshot(): BookStorageSnapshot {
  return state;
}

export async function refreshBookStorageInventory(scope: string): Promise<void> {
  if (!scope) return;
  ensureProgressListener();
  const prefs = loadedScope === scope
    ? { pinnedHashes: state.pinnedHashes, cacheLimitBytes: state.cacheLimitBytes, wifiPreloadEnabled: state.wifiPreloadEnabled }
    : await loadPrefs(scope);
  loadedScope = scope;

  if (nativeBookReaderAvailable && nativeBookReaderModule) {
    try {
      const inv = await nativeBookReaderModule.inspectLocalBooks(scope);
      setState({
        scope,
        books: inv.books ?? {},
        covers: inv.covers ?? {},
        totalBytes: inv.totalBytes ?? 0,
        ...prefs,
      });
      return;
    } catch {
      // Fall through to expo-file-system scan.
    }
  }

  // Fallback inspection for Android / test runtime.
  const books: Record<string, LocalBookEntry> = {};
  let totalBytes = 0;
  try {
    const blobsDir = new Directory(Paths.document, 'umeda-books', scope, 'blobs');
    if (blobsDir.exists) {
      for (const item of blobsDir.list()) {
        if (!(item instanceof File)) continue;
        const match = /^([a-f0-9]{64})\.(pdf|epub)$/i.exec(item.name);
        if (!match) continue;
        const hash = match[1]!;
        const ext = match[2]!.toLowerCase() as 'pdf' | 'epub';
        const bytes = item.size ?? 0;
        totalBytes += bytes;
        books[hash] = {
          hash,
          ext,
          localUri: item.uri,
          localPath: item.uri.replace(/^file:\/\//, ''),
          bytes,
          updatedAt: item.modificationTime ?? 0,
        };
      }
    }
  } catch {
    // Ignore unreadable sandbox in unit test environment.
  }
  setState({ scope, books, covers: state.scope === scope ? state.covers : {}, totalBytes, ...prefs });
}

export async function pinBookHash(scope: string, hash: string): Promise<void> {
  if (!scope || !hash) return;
  if (state.pinnedHashes.includes(hash)) return;
  const next = [...state.pinnedHashes, hash];
  setState({ pinnedHashes: next });
  await persistPrefs(scope, {
    pinnedHashes: next,
    cacheLimitBytes: state.cacheLimitBytes,
    wifiPreloadEnabled: state.wifiPreloadEnabled,
  });
}

export async function unpinBookHash(scope: string, hash: string): Promise<void> {
  if (!scope || !hash) return;
  if (!state.pinnedHashes.includes(hash)) return;
  const next = state.pinnedHashes.filter((h) => h !== hash);
  setState({ pinnedHashes: next });
  await persistPrefs(scope, {
    pinnedHashes: next,
    cacheLimitBytes: state.cacheLimitBytes,
    wifiPreloadEnabled: state.wifiPreloadEnabled,
  });
}

export async function setBookCacheLimit(scope: string, cacheLimitBytes: number): Promise<void> {
  setState({ cacheLimitBytes });
  await persistPrefs(scope, {
    pinnedHashes: state.pinnedHashes,
    cacheLimitBytes,
    wifiPreloadEnabled: state.wifiPreloadEnabled,
  });
  if (cacheLimitBytes > 0) {
    await enforceCacheBudget(scope);
  }
}

export async function setWifiPreloadEnabled(scope: string, enabled: boolean): Promise<void> {
  setState({ wifiPreloadEnabled: enabled });
  await persistPrefs(scope, {
    pinnedHashes: state.pinnedHashes,
    cacheLimitBytes: state.cacheLimitBytes,
    wifiPreloadEnabled: enabled,
  });
}

export async function enforceCacheBudget(scope: string): Promise<void> {
  if (!scope || state.cacheLimitBytes <= 0 || state.totalBytes <= state.cacheLimitBytes) return;
  if (nativeBookReaderAvailable && nativeBookReaderModule) {
    await nativeBookReaderModule.evictUnpinnedBooks(scope, state.pinnedHashes, state.cacheLimitBytes).catch(() => undefined);
    await refreshBookStorageInventory(scope);
  }
}

export async function clearUnpinnedBookCache(scope: string): Promise<{ removedCount: number; removedBytes: number }> {
  if (!scope) return { removedCount: 0, removedBytes: 0 };
  if (nativeBookReaderAvailable && nativeBookReaderModule) {
    const res = await nativeBookReaderModule.evictUnpinnedBooks(scope, state.pinnedHashes, 0);
    await refreshBookStorageInventory(scope);
    return res;
  }
  let removedCount = 0;
  let removedBytes = 0;
  const keep = new Set(state.pinnedHashes);
  for (const entry of Object.values(state.books)) {
    if (keep.has(entry.hash)) continue;
    try {
      const f = new File(entry.localUri);
      if (f.exists) {
        f.delete();
        removedCount += 1;
        removedBytes += entry.bytes;
      }
    } catch {
      // Ignore single-file delete failures.
    }
  }
  await refreshBookStorageInventory(scope);
  return { removedCount, removedBytes };
}

export async function removeLocalBookCopy(scope: string, hash: string, ext: 'pdf' | 'epub'): Promise<void> {
  if (!scope || !hash) return;
  await unpinBookHash(scope, hash);
  if (nativeBookReaderAvailable && nativeBookReaderModule) {
    await nativeBookReaderModule.deleteLocalBook(scope, hash, ext);
  } else {
    const entry = state.books[hash];
    if (entry) {
      try {
        const f = new File(entry.localUri);
        if (f.exists) f.delete();
      } catch {
        // Ignore.
      }
    }
  }
  await refreshBookStorageInventory(scope);
}

/**
 * Download a book directly as a single immutable file using native URLSession + CryptoKit SHA-256
 * (no Base64, no 256 KB SQLite chunks, supports up to 200 MB).
 */
export async function downloadBookLocally(options: {
  baseUrl: string;
  scope: string;
  vaultId: string;
  file: VaultSummary;
  format: 'pdf' | 'epub';
  autoPin?: boolean;
}): Promise<BookDownloadResult> {
  const { baseUrl, scope, vaultId, file, format, autoPin = true } = options;
  if (!file.hash || file.revision < 1 || file.size < 1) {
    throw new Error('INVALID_BOOK_FILE');
  }
  ensureProgressListener();

  const existing = state.books[file.hash];
  if (existing && existing.bytes === file.size) {
    if (autoPin) await pinBookHash(scope, file.hash);
    if (!state.covers[file.hash] && nativeBookReaderAvailable && nativeBookReaderModule) {
      void nativeBookReaderModule.generateCover(existing.localPath, scope, file.hash, format).then((coverUri) => {
        if (coverUri) setState({ covers: { ...state.covers, [file.hash!]: coverUri } });
      }).catch(() => undefined);
    }
    return {
      hash: existing.hash,
      ext: existing.ext,
      localUri: existing.localUri,
      localPath: existing.localPath,
      bytes: existing.bytes,
      coverUri: state.covers[file.hash],
    };
  }

  const client = new VaultClient(baseUrl);
  const url = client.fileUrl(vaultId, file.path, file.revision);
  setState({
    downloads: {
      ...state.downloads,
      [file.hash]: { hash: file.hash, progress: 0, bytesWritten: 0, totalBytes: file.size },
    },
  });

  try {
    let result: BookDownloadResult;
    if (nativeBookReaderAvailable && nativeBookReaderModule) {
      result = await nativeBookReaderModule.downloadBook(url, scope, file.hash, format, file.size);
    } else {
      const dir = new Directory(Paths.document, 'umeda-books', scope, 'blobs');
      dir.create({ intermediates: true, idempotent: true });
      const target = new File(dir, `${file.hash}.${format}`);
      const part = new File(dir, `${file.hash}.${format}.part`);
      try {
        await File.downloadFileAsync(url, part, { idempotent: true });
        if (part.size !== file.size || (await part.digest('SHA-256')) !== file.hash) {
          throw new Error('VAULT_HASH_MISMATCH');
        }
        await part.move(target, { overwrite: true });
      } catch (err) {
        if (part.exists) part.delete();
        throw err;
      }
      result = {
        hash: file.hash,
        ext: format,
        localUri: target.uri,
        localPath: target.uri.replace(/^file:\/\//, ''),
        bytes: file.size,
      };
    }

    const nextDownloads = { ...state.downloads };
    delete nextDownloads[file.hash];
    const nextBooks: Record<string, LocalBookEntry> = {
      ...state.books,
      [result.hash]: {
        hash: result.hash,
        ext: result.ext,
        localUri: result.localUri,
        localPath: result.localPath,
        bytes: result.bytes,
        updatedAt: Date.now(),
      },
    };
    const nextCovers = result.coverUri ? { ...state.covers, [result.hash]: result.coverUri } : state.covers;
    const totalBytes = Object.values(nextBooks).reduce((sum, item) => sum + item.bytes, 0);
    setState({ books: nextBooks, covers: nextCovers, downloads: nextDownloads, totalBytes });

    if (autoPin) await pinBookHash(scope, result.hash);
    if (state.cacheLimitBytes > 0) void enforceCacheBudget(scope);
    return result;
  } catch (err) {
    const nextDownloads = { ...state.downloads };
    delete nextDownloads[file.hash];
    setState({ downloads: nextDownloads });
    throw err;
  }
}

export async function cancelBookDownload(hash: string): Promise<void> {
  if (!hash) return;
  if (nativeBookReaderAvailable && nativeBookReaderModule) {
    await nativeBookReaderModule.cancelDownload(hash).catch(() => undefined);
  }
  if (state.downloads[hash]) {
    const nextDownloads = { ...state.downloads };
    delete nextDownloads[hash];
    setState({ downloads: nextDownloads });
  }
}

/** Silently pre-cache top recently-read books when connected to Wi-Fi. */
export async function maybePreloadRecentBooksOnWifi(options: {
  baseUrl: string;
  scope: string;
  candidates: Array<{ vaultId: string; file: VaultSummary; format: 'pdf' | 'epub' }>;
}): Promise<void> {
  if (preloading || !state.wifiPreloadEnabled || !options.candidates.length) return;
  try {
    const net = await Network.getNetworkStateAsync();
    if (!net.isConnected || net.type !== Network.NetworkStateType.WIFI) return;
  } catch {
    return;
  }
  preloading = true;
  try {
    let downloaded = 0;
    for (const item of options.candidates) {
      if (downloaded >= 3) break;
      const hash = item.file.hash;
      if (!hash || state.books[hash] || state.downloads[hash]) continue;
      if (item.file.size > 100 * 1024 * 1024) continue;
      try {
        await downloadBookLocally({
          baseUrl: options.baseUrl,
          scope: options.scope,
          vaultId: item.vaultId,
          file: item.file,
          format: item.format,
          autoPin: false,
        });
        downloaded += 1;
      } catch {
        // Best-effort preload never interrupts the user.
      }
    }
  } finally {
    preloading = false;
  }
}

const COVER_EXTS = ['.jpg', '.webp', '.png'] as const;
const MAX_CLOUD_COVER_BYTES = 2 * 1024 * 1024;

/**
 * Fetch lightweight (15–30 KB) synced book cover thumbnails from `90_系统/umeda/covers/<hash>.*`
 * so uncached books display real covers on the shelf before downloading full book bytes.
 */
export async function syncCloudCoversForBooks(options: {
  baseUrl: string;
  scope: string;
  books: Array<{ vaultId: string; hash: string }>;
  filesForVault: (vaultId: string) => VaultSummary[];
}): Promise<void> {
  const { baseUrl, scope, books, filesForVault } = options;
  if (!baseUrl || !scope || !books.length) return;

  const coversByVault = new Map<string, Map<string, VaultSummary>>();
  const lookupCover = (vaultId: string, hash: string): VaultSummary | null => {
    let index = coversByVault.get(vaultId);
    if (!index) {
      index = new Map();
      for (const f of filesForVault(vaultId)) {
        if (f.deleted || !f.path.startsWith(COVERS_ROOT) || f.size < 1 || f.size > MAX_CLOUD_COVER_BYTES) continue;
        index.set(f.path, f);
      }
      coversByVault.set(vaultId, index);
    }
    for (const ext of COVER_EXTS) {
      const hit = index.get(`${COVERS_ROOT}${hash}${ext}`);
      if (hit) return hit;
    }
    return null;
  };

  const queue: Array<{ vaultId: string; hash: string; coverFile: VaultSummary; ext: string }> = [];
  for (const item of books) {
    if (!item.hash || state.covers[item.hash]) continue;
    const inflightKey = `${scope}:${item.hash}`;
    if (inflightCoverFetches.has(inflightKey)) continue;
    const coverFile = lookupCover(item.vaultId, item.hash);
    if (!coverFile) continue;
    const ext = COVER_EXTS.find((e) => coverFile.path.endsWith(e)) ?? '.jpg';
    queue.push({ vaultId: item.vaultId, hash: item.hash, coverFile, ext });
  }
  if (!queue.length) return;

  const coversDir = new Directory(Paths.cache, 'umeda-books', sanitizeScope(scope), 'covers');
  try {
    coversDir.create({ intermediates: true, idempotent: true });
  } catch {
    return;
  }

  const client = new VaultClient(baseUrl);
  let cursor = 0;
  const worker = async () => {
    while (cursor < queue.length) {
      const task = queue[cursor++]!;
      const inflightKey = `${scope}:${task.hash}`;
      if (state.covers[task.hash] || inflightCoverFetches.has(inflightKey)) continue;
      inflightCoverFetches.add(inflightKey);
      try {
        const dest = new File(coversDir, `${task.hash}${task.ext}`);
        if (dest.exists && (dest.size ?? 0) > 0) {
          setState({ covers: { ...state.covers, [task.hash]: dest.uri } });
          continue;
        }
        const part = new File(coversDir, `${task.hash}${task.ext}.part`);
        try {
          const url = client.fileUrl(task.vaultId, task.coverFile.path, task.coverFile.revision);
          await File.downloadFileAsync(url, part, { idempotent: true });
          if ((part.size ?? 0) > 0) {
            await part.move(dest, { overwrite: true });
            setState({ covers: { ...state.covers, [task.hash]: dest.uri } });
          } else if (part.exists) {
            part.delete();
          }
        } catch {
          if (part.exists) {
            try { part.delete(); } catch { /* ignore */ }
          }
        }
      } finally {
        inflightCoverFetches.delete(inflightKey);
      }
    }
  };

  const concurrency = Math.min(4, queue.length);
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
}

/** Fire-and-forget upload of a locally generated cover thumbnail to `90_系统/umeda/covers/<hash>.jpg` if absent in cloud. */
export async function uploadLocalCoverToCloud(options: {
  baseUrl: string;
  vaultId: string;
  hash: string;
  coverUri: string;
  existingFiles: VaultSummary[];
}): Promise<void> {
  const { baseUrl, vaultId, hash, coverUri, existingFiles } = options;
  if (!baseUrl || !vaultId || !hash || !coverUri) return;
  const key = `${vaultId}:${hash}`;
  if (uploadedCoverKeys.has(key)) return;
  const alreadySynced = existingFiles.some((f) => !f.deleted && f.path.startsWith(`${COVERS_ROOT}${hash}.`));
  if (alreadySynced) {
    uploadedCoverKeys.add(key);
    return;
  }
  uploadedCoverKeys.add(key);
  try {
    const coverFile = new File(coverUri);
    if (!coverFile.exists) { uploadedCoverKeys.delete(key); return; }
    const bytes = await coverFile.bytes();
    if (!bytes.length || bytes.length > MAX_CLOUD_COVER_BYTES) return;
    const vaultPath = `${COVERS_ROOT}${hash}.jpg`;
    const url = `${baseUrl.replace(/\/$/, '')}/api/vaults/${encodeURIComponent(vaultId)}/file?path=${encodeURIComponent(vaultPath)}`;
    const resp = await fetch(url, {
      method: 'PUT',
      headers: { 'x-vault-base-revision': '0', 'content-type': 'image/jpeg' },
      body: bytes as unknown as BodyInit,
    });
    if (!resp.ok && resp.status !== 409) {
      uploadedCoverKeys.delete(key);
    }
  } catch {
    uploadedCoverKeys.delete(key);
  }
}
