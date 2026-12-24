import { constants, createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { Readable } from 'node:stream';
import { app, net, protocol, type CustomScheme } from 'electron';
import JSZip from 'jszip';
import { isVaultId, isVaultPath, VAULT_FILE_MAX_BYTES } from '@umeda/device-link';
import { COVERS_ROOT } from '@umeda/kos-workbench/library/paths';
import { activeSelfHostedRelay } from '../device-link/selfHostedRelayRouting';
import { managedVaultRoot } from '../vault-sync/managed';
import { wakeVaultSync } from '../vault-sync/wake';
import { createLogger } from '../logger';

const log = createLogger('umeda-book-protocol');

const SCHEME = 'umeda-book';
const SHA256_RE = /^[a-f0-9]{64}$/;
const MAX_COVER_BYTES = 512 * 1024;
const MAX_CACHED_EPUBS = 4;

/** Privilege entry for the single registerSchemesAsPrivileged call in bootstrap-electron.ts.
 *  corsEnabled is load-bearing: pdf.js and epub.js fetch book bytes via XMLHttpRequest
 *  from the renderer origin (http://localhost in dev, file:// in prod), which Chromium
 *  blocks unless the custom scheme is registered as CORS-enabled. */
export const umedaBookSchemePrivilege: CustomScheme = {
  scheme: SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    bypassCSP: false,
    stream: false,
    corsEnabled: true,
  },
};

const LOOPBACK_ORIGIN_RE = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i;
const EXPOSE_HEADERS = 'Accept-Ranges, Content-Length, Content-Range, ETag, Content-Type';

/** Fail-closed CORS header derivation for renderer requests to `umeda-book://`.
 *  Returns `null` when an untrusted external web origin is present. */
export function bookCorsHeadersForRequest(request: Request): Record<string, string> | null {
  const origin = request.headers.get('origin');
  if (!origin) return {};
  if (origin === 'null' || origin === 'file://') {
    return {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': EXPOSE_HEADERS,
    };
  }
  if (LOOPBACK_ORIGIN_RE.test(origin)) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Expose-Headers': EXPOSE_HEADERS,
      Vary: 'Origin',
    };
  }
  return null;
}

export interface BookFileDescriptor {
  path: string;
  revision: number;
  hash: string;
  size: number;
}

type RangeResult =
  | { kind: 'range'; start: number; end: number }
  | { kind: 'unsatisfiable' }
  | null;

export function parseBookRangeHeader(header: string | null, totalSize: number): RangeResult {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return null;
  if (totalSize <= 0) return { kind: 'unsatisfiable' };
  let start: number;
  let end: number;
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: 'unsatisfiable' };
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Number(rawEnd) : totalSize - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
    if (start >= totalSize || start > end) return { kind: 'unsatisfiable' };
    end = Math.min(end, totalSize - 1);
  }
  return { kind: 'range', start, end };
}

function bookMimeForPath(filePath: string): string {
  const ext = path.posix.extname(filePath).toLowerCase();
  switch (ext) {
    case '.pdf': return 'application/pdf';
    case '.epub': return 'application/epub+zip';
    case '.xhtml': return 'application/xhtml+xml; charset=utf-8';
    case '.html':
    case '.htm': return 'text/html; charset=utf-8';
    case '.xml':
    case '.opf':
    case '.ncx': return 'application/xml; charset=utf-8';
    case '.css': return 'text/css; charset=utf-8';
    case '.js': return 'application/javascript; charset=utf-8';
    case '.svg': return 'image/svg+xml';
    case '.png': return 'image/png';
    case '.jpg':
    case '.jpeg': return 'image/jpeg';
    case '.gif': return 'image/gif';
    case '.webp': return 'image/webp';
    case '.woff': return 'font/woff';
    case '.woff2': return 'font/woff2';
    case '.ttf': return 'font/ttf';
    case '.otf': return 'font/otf';
    default: return 'application/octet-stream';
  }
}

function bookExtension(filePath: string): string {
  const ext = path.posix.extname(filePath).toLowerCase();
  if (ext === '.pdf' || ext === '.epub') return ext;
  return '.bin';
}

function activeRelayBaseUrl(): string | null {
  const route = activeSelfHostedRelay();
  return route?.authMode === 'none' ? route.baseUrl : null;
}

function bookBlobsDir(userData: string): string {
  return path.join(userData, 'kos-library', 'book-blobs');
}

function bookCoversDir(userData: string): string {
  return path.join(userData, 'kos-library', 'book-covers');
}

/** Resolve a real book file inside the active managed Vault mirror without copying bytes. */
async function resolveManagedMirrorFile(
  userData: string,
  baseUrl: string,
  vaultId: string,
  file: BookFileDescriptor,
): Promise<string | null> {
  if (!isVaultId(vaultId) || !isVaultPath(file.path)) return null;
  let config: { version?: number; vaults?: Array<{ id?: string; managed?: boolean; directory?: string }> };
  try {
    config = JSON.parse(await fs.readFile(path.join(userData, 'vault-sync.json'), 'utf8'));
  } catch {
    return null;
  }
  if (config.version !== 1 || !Array.isArray(config.vaults)) return null;
  const expectedDir = managedVaultRoot(userData, baseUrl, vaultId);
  const matching = config.vaults.filter((v) => v?.id === vaultId);
  if (
    matching.length !== 1
    || matching[0]?.managed !== true
    || typeof matching[0]?.directory !== 'string'
    || path.resolve(matching[0].directory) !== expectedDir
  ) {
    return null;
  }

  let realRoot: string;
  try {
    realRoot = await fs.realpath(expectedDir);
  } catch {
    return null;
  }
  const segments = file.path.split('/');
  let dir = realRoot;
  for (const part of segments.slice(0, -1)) {
    dir = path.join(dir, part);
    try {
      const st = await fs.lstat(dir);
      if (!st.isDirectory() || st.isSymbolicLink()) return null;
    } catch {
      return null;
    }
  }
  const candidate = path.join(realRoot, ...segments);
  try {
    const lst = await fs.lstat(candidate);
    if (!lst.isFile() || lst.isSymbolicLink()) return null;
    const realTarget = await fs.realpath(candidate);
    const rel = path.relative(realRoot, realTarget);
    if (rel.startsWith(`..${path.sep}`) || rel === '..' || path.isAbsolute(rel)) return null;
    if (lst.size !== file.size) return null;
    return realTarget;
  } catch {
    return null;
  }
}

const inflightDownloads = new Map<string, Promise<string>>();

/**
 * Resolve a book as a real single file on disk:
 *   1. Zero-copy from Desktop's managed Vault mirror when present and size-matched.
 *   2. Single-file immutable blob cache under `userData/kos-library/book-blobs/<sha256>.<ext>`.
 *   3. Otherwise stream once from the Relay raw binary endpoint, verify SHA-256, and atomically publish.
 */
export async function resolveBookFileOnDisk(
  userData: string,
  baseUrl: string,
  vaultId: string,
  file: BookFileDescriptor,
  allowDownload = true,
): Promise<string | null> {
  if (
    !isVaultId(vaultId)
    || !isVaultPath(file.path)
    || !SHA256_RE.test(file.hash)
    || !Number.isSafeInteger(file.size)
    || file.size < 1
    || file.size > VAULT_FILE_MAX_BYTES
  ) {
    return null;
  }

  const mirror = await resolveManagedMirrorFile(userData, baseUrl, vaultId, file);
  if (mirror) return mirror;

  // Reuse existing content-addressed blob from kos-library/content when already cached.
  const libraryContentPath = path.join(userData, 'kos-library', 'content', file.hash);
  try {
    const st = await fs.lstat(libraryContentPath);
    if (st.isFile() && !st.isSymbolicLink() && st.size === file.size) {
      return libraryContentPath;
    }
  } catch {
    // Check dedicated book-blobs cache next.
  }

  const blobsRoot = bookBlobsDir(userData);
  const blobPath = path.join(blobsRoot, `${file.hash}${bookExtension(file.path)}`);
  try {
    const st = await fs.lstat(blobPath);
    if (st.isFile() && !st.isSymbolicLink() && st.size === file.size) {
      return blobPath;
    }
  } catch {
    // Not cached yet.
  }

  if (!allowDownload || !Number.isSafeInteger(file.revision) || file.revision < 1) return null;

  const key = `${baseUrl}:${vaultId}:${file.hash}`;
  const existing = inflightDownloads.get(key);
  if (existing) return existing;

  const job = (async () => {
    await fs.mkdir(blobsRoot, { recursive: true, mode: 0o700 });
    const tmpPath = path.join(blobsRoot, `.${file.hash}.${randomUUID()}.part`);
    const url = `${baseUrl.replace(/\/$/, '')}/api/vaults/${encodeURIComponent(vaultId)}/file?path=${encodeURIComponent(file.path)}&revision=${file.revision}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Math.max(90_000, Math.ceil(file.size / (128 * 1024)) * 1000));
    try {
      const response = await net.fetch(url, { method: 'GET', signal: controller.signal });
      if (!response.ok || !response.body) throw new Error(`BOOK_DOWNLOAD_HTTP_${response.status}`);
      const hasher = createHash('sha256');
      const handle = await fs.open(tmpPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      let written = 0;
      try {
        const reader = response.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || !value.byteLength) continue;
            written += value.byteLength;
            if (written > file.size || written > VAULT_FILE_MAX_BYTES) {
              throw new Error('BOOK_SIZE_EXCEEDED');
            }
            hasher.update(value);
            await handle.write(value);
          }
        } finally {
          reader.releaseLock();
        }
      } finally {
        await handle.close();
      }
      if (written !== file.size || hasher.digest('hex') !== file.hash) {
        throw new Error('BOOK_HASH_MISMATCH');
      }
      await fs.rename(tmpPath, blobPath);
      return blobPath;
    } catch (err) {
      await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      throw err;
    } finally {
      clearTimeout(timeout);
      inflightDownloads.delete(key);
    }
  })();
  inflightDownloads.set(key, job);
  return job;
}

const epubZipCache = new Map<string, Promise<JSZip>>();

async function openEpubZip(hash: string, diskPath: string): Promise<JSZip> {
  const cached = epubZipCache.get(hash);
  if (cached) {
    // Refresh LRU order.
    epubZipCache.delete(hash);
    epubZipCache.set(hash, cached);
    return cached;
  }
  const promise = (async () => {
    const bytes = await fs.readFile(diskPath);
    return JSZip.loadAsync(bytes);
  })().catch((err) => {
    epubZipCache.delete(hash);
    throw err;
  });
  epubZipCache.set(hash, promise);
  while (epubZipCache.size > MAX_CACHED_EPUBS) {
    const oldest = epubZipCache.keys().next().value;
    if (oldest) epubZipCache.delete(oldest);
    else break;
  }
  return promise;
}

export async function findCachedCoverFile(userData: string, hash: string): Promise<{ path: string; mime: string } | null> {
  if (!SHA256_RE.test(hash)) return null;
  const dir = bookCoversDir(userData);
  for (const [ext, mime] of [['.jpg', 'image/jpeg'], ['.webp', 'image/webp'], ['.png', 'image/png']] as const) {
    const target = path.join(dir, `${hash}${ext}`);
    try {
      const st = await fs.lstat(target);
      if (st.isFile() && !st.isSymbolicLink() && st.size > 0) return { path: target, mime };
    } catch {
      // Check next extension.
    }
  }
  return null;
}

export async function saveBookCoverDataUrl(userData: string, hash: string, dataUrl: string): Promise<{ path: string; mime: string } | null> {
  if (!SHA256_RE.test(hash) || typeof dataUrl !== 'string') return null;
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match) return null;
  const mime = match[1]!;
  const ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg';
  const bytes = Buffer.from(match[2]!, 'base64');
  if (!bytes.length || bytes.length > MAX_COVER_BYTES) return null;
  const dir = bookCoversDir(userData);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, `${hash}${ext}`);
  const tmp = path.join(dir, `.${hash}.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(tmp, bytes, { mode: 0o600 });
    await fs.rename(tmp, target);
    return { path: target, mime };
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
  }
}

async function resolveManagedVaultDir(userData: string, baseUrl: string, vaultId: string): Promise<string | null> {
  if (!isVaultId(vaultId)) return null;
  let config: { version?: number; vaults?: Array<{ id?: string; managed?: boolean; directory?: string }> };
  try {
    config = JSON.parse(await fs.readFile(path.join(userData, 'vault-sync.json'), 'utf8'));
  } catch {
    return null;
  }
  if (config.version !== 1 || !Array.isArray(config.vaults)) return null;
  const expectedDir = managedVaultRoot(userData, baseUrl, vaultId);
  const matching = config.vaults.filter((v) => v?.id === vaultId);
  if (
    matching.length !== 1
    || matching[0]?.managed !== true
    || typeof matching[0]?.directory !== 'string'
    || path.resolve(matching[0].directory) !== expectedDir
  ) {
    return null;
  }
  try {
    return await fs.realpath(expectedDir);
  } catch {
    return null;
  }
}

/** Check whether a synced cloud cover already exists in Desktop's managed Vault mirror (`90_系统/umeda/covers/`). */
export async function findManagedVaultCoverFile(
  userData: string,
  baseUrl: string,
  vaultId: string,
  hash: string,
): Promise<{ path: string; mime: string } | null> {
  if (!SHA256_RE.test(hash)) return null;
  const realRoot = await resolveManagedVaultDir(userData, baseUrl, vaultId);
  if (!realRoot) return null;
  const coversDir = path.join(realRoot, ...COVERS_ROOT.replace(/\/$/, '').split('/'));
  for (const [ext, mime] of [['.jpg', 'image/jpeg'], ['.webp', 'image/webp'], ['.png', 'image/png']] as const) {
    const candidate = path.join(coversDir, `${hash}${ext}`);
    try {
      const st = await fs.lstat(candidate);
      if (st.isFile() && !st.isSymbolicLink() && st.size > 0 && st.size <= MAX_COVER_BYTES * 4) {
        return { path: candidate, mime };
      }
    } catch {
      // Check next extension.
    }
  }
  return null;
}

const publishedVaultCovers = new Set<string>();

/** Idempotently copy a lightweight book cover thumbnail into `90_系统/umeda/covers/<hash><ext>`
 *  inside the managed Vault mirror so Vault Sync delivers it to Mobile and other devices. */
export async function publishCoverToManagedVault(
  userData: string,
  baseUrl: string,
  vaultId: string,
  hash: string,
  coverFilePath: string,
): Promise<boolean> {
  if (!SHA256_RE.test(hash)) return false;
  const dedupeKey = `${vaultId}:${hash}`;
  if (publishedVaultCovers.has(dedupeKey)) return false;
  const realRoot = await resolveManagedVaultDir(userData, baseUrl, vaultId);
  if (!realRoot) return false;

  const existing = await findManagedVaultCoverFile(userData, baseUrl, vaultId, hash);
  if (existing) {
    publishedVaultCovers.add(dedupeKey);
    return false;
  }

  let bytes: Buffer;
  try {
    const st = await fs.lstat(coverFilePath);
    if (!st.isFile() || st.isSymbolicLink() || st.size < 1 || st.size > MAX_COVER_BYTES * 4) return false;
    bytes = await fs.readFile(coverFilePath);
  } catch {
    return false;
  }

  const extRaw = path.extname(coverFilePath).toLowerCase();
  const ext = extRaw === '.png' ? '.png' : extRaw === '.webp' ? '.webp' : '.jpg';
  const coversDir = path.join(realRoot, ...COVERS_ROOT.replace(/\/$/, '').split('/'));
  await fs.mkdir(coversDir, { recursive: true });
  const target = path.join(coversDir, `${hash}${ext}`);
  const tmp = path.join(coversDir, `.${hash}.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(tmp, bytes);
    await fs.rename(tmp, target);
    publishedVaultCovers.add(dedupeKey);
    wakeVaultSync();
    return true;
  } catch {
    return false;
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
  }
}

/** One-time lightweight backfill: publish any locally cached book covers to managed vaults so Mobile sees covers immediately. */
export async function backfillCachedCoversToManagedVaults(userData: string, baseUrl: string): Promise<number> {
  let config: { version?: number; vaults?: Array<{ id?: string; managed?: boolean; directory?: string }> };
  try {
    config = JSON.parse(await fs.readFile(path.join(userData, 'vault-sync.json'), 'utf8'));
  } catch {
    return 0;
  }
  if (config.version !== 1 || !Array.isArray(config.vaults)) return 0;
  const managedVaults = config.vaults.filter((v): v is { id: string; managed: true; directory: string } =>
    Boolean(v && isVaultId(String(v.id ?? '')) && v.managed === true && typeof v.directory === 'string'
      && path.resolve(v.directory) === managedVaultRoot(userData, baseUrl, String(v.id))));
  if (!managedVaults.length) return 0;

  let entries: string[];
  try {
    entries = await fs.readdir(bookCoversDir(userData));
  } catch {
    return 0;
  }
  let published = 0;
  for (const name of entries) {
    const match = /^([a-f0-9]{64})\.(jpg|png|webp)$/i.exec(name);
    if (!match) continue;
    const hash = match[1]!;
    const sourcePath = path.join(bookCoversDir(userData), name);
    // Publish into primary managed vault (and any other managed vault that already mirrors books).
    for (const vault of managedVaults) {
      if (await publishCoverToManagedVault(userData, baseUrl, vault.id, hash, sourcePath)) {
        published += 1;
      }
    }
  }
  return published;
}

/** Extract EPUB cover image straight from the local ZIP archive and persist to `book-covers/`. */
export async function extractAndCacheEpubCover(
  userData: string,
  hash: string,
  diskPath: string,
): Promise<{ path: string; mime: string } | null> {
  const existing = await findCachedCoverFile(userData, hash);
  if (existing) return existing;
  try {
    const zip = await openEpubZip(hash, diskPath);
    const containerXml = await zip.file('META-INF/container.xml')?.async('string');
    if (!containerXml) return null;
    const rootMatch = /full-path\s*=\s*["']([^"']+)["']/i.exec(containerXml);
    const opfPath = rootMatch?.[1];
    if (!opfPath) return null;
    const opfXml = await zip.file(opfPath)?.async('string');
    if (!opfXml) return null;
    const opfDir = path.posix.dirname(opfPath) === '.' ? '' : `${path.posix.dirname(opfPath)}/`;

    // Find cover item href via EPUB 3 `properties="cover-image"` or EPUB 2 `<meta name="cover" content="...">`.
    let coverHref: string | null = null;
    const itemTagRe = /<item\b[^>]*>/gi;
    const items: Array<{ id: string; href: string; mediaType: string; properties: string }> = [];
    for (const m of opfXml.matchAll(itemTagRe)) {
      const tag = m[0];
      const attr = (name: string) => {
        const am = new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i').exec(tag);
        return am?.[1] ?? '';
      };
      items.push({ id: attr('id'), href: attr('href'), mediaType: attr('media-type'), properties: attr('properties') });
    }
    const epub3Cover = items.find((item) => /\bcover-image\b/i.test(item.properties) && item.href);
    if (epub3Cover) {
      coverHref = epub3Cover.href;
    } else {
      const metaRe = /<meta\b[^>]*>/gi;
      let coverId = '';
      for (const m of opfXml.matchAll(metaRe)) {
        const tag = m[0];
        if (/\bname\s*=\s*["']cover["']/i.test(tag)) {
          const cm = /\bcontent\s*=\s*["']([^"']+)["']/i.exec(tag);
          if (cm?.[1]) { coverId = cm[1]; break; }
        }
      }
      if (coverId) {
        coverHref = items.find((item) => item.id === coverId && item.href)?.href ?? null;
      }
      if (!coverHref) {
        coverHref = items.find((item) => /cover/i.test(item.id + ' ' + item.href) && /^image\/(jpeg|png|webp)$/i.test(item.mediaType))?.href ?? null;
      }
    }
    if (!coverHref) return null;
    const resolvedEntry = path.posix.normalize(opfDir + decodeURIComponent(coverHref)).replace(/^\/+/, '');
    const entry = zip.file(resolvedEntry);
    if (!entry) return null;
    const bytes = await entry.async('nodebuffer');
    if (!bytes.length || bytes.length > MAX_COVER_BYTES * 4) return null;
    const extRaw = path.posix.extname(resolvedEntry).toLowerCase();
    const ext = extRaw === '.png' ? '.png' : extRaw === '.webp' ? '.webp' : '.jpg';
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    const dir = bookCoversDir(userData);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const target = path.join(dir, `${hash}${ext}`);
    const tmp = path.join(dir, `.${hash}.${randomUUID()}.tmp`);
    try {
      await fs.writeFile(tmp, bytes, { mode: 0o600 });
      await fs.rename(tmp, target);
    } finally {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
    }
    return { path: target, mime };
  } catch (err) {
    log.debug('epub cover extraction skipped', { error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

const authorizedBooks = new Map<string, { vaultId: string; file: BookFileDescriptor }>();

export function registerBookDescriptor(vaultId: string, file: BookFileDescriptor): void {
  if (!isVaultId(vaultId) || !isVaultPath(file.path) || !SHA256_RE.test(file.hash)) return;
  authorizedBooks.set(`${vaultId}:${file.hash}`, { vaultId, file });
}

export function buildUmedaBookFileUrl(vaultId: string, file: BookFileDescriptor): string {
  registerBookDescriptor(vaultId, file);
  return `${SCHEME}://file/${encodeURIComponent(vaultId)}/${file.hash}`;
}

export function buildUmedaBookCoverUrl(vaultId: string, file: BookFileDescriptor): string {
  registerBookDescriptor(vaultId, file);
  return `${SCHEME}://cover/${encodeURIComponent(vaultId)}/${file.hash}`;
}

export function buildUmedaEpubBaseUrl(vaultId: string, file: BookFileDescriptor): string {
  registerBookDescriptor(vaultId, file);
  return `${SCHEME}://epub/${encodeURIComponent(vaultId)}/${file.hash}/`;
}

function parseDescriptorFromUrl(url: URL): { vaultId: string; file: BookFileDescriptor; rest: string } | null {
  const parts = url.pathname.replace(/^\/+/, '').split('/');
  if (parts.length < 2) return null;
  const vaultId = decodeURIComponent(parts[0] ?? '');
  const hash = parts[1] ?? '';
  const rest = parts.slice(2).map((seg) => {
    try { return decodeURIComponent(seg); } catch { return seg; }
  }).join('/');
  if (!isVaultId(vaultId) || !SHA256_RE.test(hash)) return null;
  const registered = authorizedBooks.get(`${vaultId}:${hash}`);
  if (registered) {
    return { vaultId: registered.vaultId, file: registered.file, rest };
  }
  const filePath = url.searchParams.get('path') ?? '';
  const revision = Number(url.searchParams.get('revision') ?? 0);
  const size = Number(url.searchParams.get('size') ?? 0);
  if (
    !isVaultPath(filePath)
    || !Number.isSafeInteger(size)
    || size < 1
    || size > VAULT_FILE_MAX_BYTES
  ) {
    return null;
  }
  return { vaultId, file: { path: filePath, revision, hash, size }, rest };
}

export function registerUmedaBookProtocolHandler(): void {
  protocol.handle(SCHEME, async (request) => {
    const corsHeaders = bookCorsHeadersForRequest(request);
    if (corsHeaders === null) return new Response(null, { status: 403 });
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...corsHeaders,
          'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
          'Access-Control-Allow-Headers': 'Range, If-Range, Content-Type',
          'Access-Control-Max-Age': '600',
        },
      });
    }
    try {
      const url = new URL(request.url);
      const baseUrl = activeRelayBaseUrl();
      if (!baseUrl) return new Response(null, { status: 404, headers: corsHeaders });
      const userData = app.getPath('userData');
      const parsed = parseDescriptorFromUrl(url);
      if (!parsed) return new Response(null, { status: 400, headers: corsHeaders });

      if (url.host === 'cover') {
        let cover = await findCachedCoverFile(userData, parsed.file.hash);
        if (!cover) {
          cover = await findManagedVaultCoverFile(userData, baseUrl, parsed.vaultId, parsed.file.hash);
        }
        if (!cover && /\.epub$/i.test(parsed.file.path)) {
          const diskPath = await resolveBookFileOnDisk(userData, baseUrl, parsed.vaultId, parsed.file, false);
          if (diskPath) cover = await extractAndCacheEpubCover(userData, parsed.file.hash, diskPath);
        }
        if (!cover) return new Response(null, { status: 404, headers: corsHeaders });
        const bytes = await fs.readFile(cover.path);
        return new Response(new Uint8Array(bytes), {
          status: 200,
          headers: {
            ...corsHeaders,
            'Content-Type': cover.mime,
            'Content-Length': String(bytes.byteLength),
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        });
      }

      if (url.host === 'file') {
        const diskPath = await resolveBookFileOnDisk(userData, baseUrl, parsed.vaultId, parsed.file, true);
        if (!diskPath) return new Response(null, { status: 404, headers: corsHeaders });
        const stat = await fs.stat(diskPath);
        const totalSize = stat.size;
        const mimeType = bookMimeForPath(parsed.file.path);
        const baseHeaders: Record<string, string> = {
          ...corsHeaders,
          'Content-Type': mimeType,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
          ETag: `"${parsed.file.hash}"`,
        };
        if (request.method === 'HEAD') {
          return new Response(null, {
            status: 200,
            headers: { ...baseHeaders, 'Content-Length': String(totalSize) },
          });
        }
        const range = parseBookRangeHeader(request.headers.get('range'), totalSize);
        if (range?.kind === 'unsatisfiable') {
          return new Response(null, {
            status: 416,
            headers: { ...baseHeaders, 'Content-Range': `bytes */${totalSize}` },
          });
        }
        if (range?.kind === 'range') {
          const length = range.end - range.start + 1;
          const nodeStream = createReadStream(diskPath, { start: range.start, end: range.end });
          const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
          return new Response(webStream, {
            status: 206,
            headers: {
              ...baseHeaders,
              'Content-Length': String(length),
              'Content-Range': `bytes ${range.start}-${range.end}/${totalSize}`,
            },
          });
        }
        const nodeStream = createReadStream(diskPath);
        const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
        return new Response(webStream, {
          status: 200,
          headers: { ...baseHeaders, 'Content-Length': String(totalSize) },
        });
      }

      if (url.host === 'epub') {
        const entryPath = path.posix.normalize(parsed.rest).replace(/^\/+/, '');
        if (!entryPath || entryPath.startsWith('..')) return new Response(null, { status: 400, headers: corsHeaders });
        const diskPath = await resolveBookFileOnDisk(userData, baseUrl, parsed.vaultId, parsed.file, true);
        if (!diskPath) return new Response(null, { status: 404, headers: corsHeaders });
        const zip = await openEpubZip(parsed.file.hash, diskPath);
        const entry = zip.file(entryPath);
        if (!entry || entry.dir) return new Response(null, { status: 404, headers: corsHeaders });
        const bytes = await entry.async('uint8array');
        return new Response(bytes.slice(), {
          status: 200,
          headers: {
            ...corsHeaders,
            'Content-Type': bookMimeForPath(entryPath),
            'Content-Length': String(bytes.byteLength),
            'Cache-Control': 'private, max-age=3600',
          },
        });
      }

      return new Response(null, { status: 403, headers: corsHeaders });
    } catch (error) {
      log.warn('umeda-book protocol error', { error: error instanceof Error ? error.message : String(error) });
      return new Response(null, { status: 500, headers: corsHeaders });
    }
  });
}
