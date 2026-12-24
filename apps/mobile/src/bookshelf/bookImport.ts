import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import {
  isVaultPath,
  VAULT_CHUNK_BYTES,
  VAULT_FILE_MAX_BYTES,
  VAULT_LEGACY_FILE_MAX_BYTES,
  type VaultFile,
  type VaultSummary,
} from '@umeda/device-link';
import {
  nativeBookReaderAvailable,
  nativeBookReaderModule,
  type ImportedBookFile,
} from '../../modules/umeda-book-reader/src';
import { fromBase64 } from '../../../../packages/kos-workbench/src/library/encoding';
import { mobileLibrary } from '@/vault/runtime';
import { getActiveSelfHostedRelay } from '@/device-link/selfHostedRelayRouting';
import { getMobileAuthOwner } from '@/auth/authOwnerGeneration';
import { vaultStorageScope } from '@/vault/scope';
import { pinBookHash, refreshBookStorageInventory, uploadLocalCoverToCloud } from './bookStorage';

const BOOKSHELF_IMPORT_FOLDER = '书籍';

export interface BookImportResult {
  vaultId: string;
  path: string;
  hash: string;
  size: number;
  format: 'pdf' | 'epub';
  localPath: string;
  deduped: boolean;
}

function sanitizeBookFileName(rawName: string, ext: 'pdf' | 'epub'): string {
  const withoutExt = rawName.replace(/\.(pdf|epub)$/i, '');
  const cleaned = withoutExt
    .replace(/[\\/\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 120);
  return `${cleaned || 'book'}.${ext}`;
}

function chooseUniqueVaultPath(existing: VaultSummary[], fileName: string, hash: string): { path: string; deduped: boolean } {
  const byHash = existing.find((item) => !item.deleted && item.hash === hash);
  if (byHash) return { path: byHash.path, deduped: true };

  const activePaths = new Set(existing.filter((item) => !item.deleted).map((item) => item.path));
  const dot = fileName.lastIndexOf('.');
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot) : '';

  for (let attempt = 0; attempt < 50; attempt++) {
    const candidate = attempt === 0
      ? `${BOOKSHELF_IMPORT_FOLDER}/${fileName}`
      : `${BOOKSHELF_IMPORT_FOLDER}/${stem} (${attempt + 1})${ext}`;
    if (isVaultPath(candidate) && !activePaths.has(candidate)) {
      return { path: candidate, deduped: false };
    }
  }
  throw new Error('BOOK_IMPORT_NAME_EXHAUSTED');
}

async function stageLocalFile(sourceUri: string, scope: string, originalName?: string): Promise<ImportedBookFile> {
  if (nativeBookReaderAvailable && nativeBookReaderModule) {
    const staged = await nativeBookReaderModule.importLocalFile(sourceUri, scope);
    return {
      ...staged,
      fileName: originalName?.trim() || staged.fileName,
    };
  }
  const source = new File(sourceUri);
  const name = originalName?.trim() || source.name || 'book.pdf';
  const ext = /\.epub$/i.test(name) ? 'epub' : /\.pdf$/i.test(name) ? 'pdf' : null;
  if (!ext) throw new Error('UNSUPPORTED_BOOK_FORMAT');
  const bytes = await source.bytes();
  if (!bytes.length || bytes.length > VAULT_FILE_MAX_BYTES) throw new Error('BOOK_FILE_TOO_LARGE');
  const hash = bytesToHex(sha256(bytes));
  const dir = new Directory(Paths.document, 'umeda-books', scope, 'blobs');
  dir.create({ intermediates: true, idempotent: true });
  const dest = new File(dir, `${hash}.${ext}`);
  if (!dest.exists) await source.copy(dest);
  return {
    hash,
    size: bytes.length,
    ext,
    localUri: dest.uri,
    localPath: dest.uri.replace(/^file:\/\//, ''),
    fileName: name,
  };
}

async function uploadStagedBookToRelay(options: {
  baseUrl: string;
  vaultId: string;
  vaultPath: string;
  staged: ImportedBookFile;
  onProgress?: (ratio: number) => void;
}): Promise<VaultFile> {
  const { baseUrl, vaultId, vaultPath, staged, onProgress } = options;
  const root = `${baseUrl.replace(/\/$/, '')}/api/vaults/${encodeURIComponent(vaultId)}`;

  if (staged.size <= VAULT_LEGACY_FILE_MAX_BYTES) {
    // Small/medium book: single PUT with raw bytes.
    const bytes = await new File(staged.localUri).bytes();
    onProgress?.(0.3);
    const resp = await fetch(`${root}/file?path=${encodeURIComponent(vaultPath)}`, {
      method: 'PUT',
      headers: { 'x-vault-base-revision': '0', 'content-type': 'application/octet-stream' },
      body: bytes as unknown as BodyInit,
    });
    if (!resp.ok) throw new Error(`BOOK_UPLOAD_HTTP_${resp.status}`);
    onProgress?.(1);
    return (await resp.json()) as VaultFile;
  }

  // Large book (32 MiB - 200 MiB): stream 8 MiB slices natively via vault-chunked-v1.
  const parts: Array<{ hash: string; size: number }> = [];
  for (let offset = 0; offset < staged.size; offset += VAULT_CHUNK_BYTES) {
    const length = Math.min(VAULT_CHUNK_BYTES, staged.size - offset);
    let chunkBytes: Uint8Array;
    let partHash: string;
    if (nativeBookReaderAvailable && nativeBookReaderModule) {
      const slice = await nativeBookReaderModule.readFileSliceBase64(staged.localPath, offset, length);
      chunkBytes = fromBase64(slice.base64);
      partHash = slice.sha256;
    } else {
      const full = await new File(staged.localUri).bytes();
      chunkBytes = full.subarray(offset, offset + length);
      partHash = bytesToHex(sha256(chunkBytes));
    }
    const resp = await fetch(`${root}/part?hash=${partHash}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: chunkBytes as unknown as BodyInit,
    });
    if (!resp.ok) {
      if (resp.status === 404) throw new Error('VAULT_RELAY_CHUNKED_UNSUPPORTED');
      throw new Error(`BOOK_UPLOAD_PART_HTTP_${resp.status}`);
    }
    parts.push({ hash: partHash, size: chunkBytes.length });
    onProgress?.(Math.min(0.95, (offset + chunkBytes.length) / staged.size));
  }

  const commitResp = await fetch(`${root}/chunk?path=${encodeURIComponent(vaultPath)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-vault-base-revision': '0' },
    body: JSON.stringify({ hash: staged.hash, size: staged.size, parts }),
  });
  if (!commitResp.ok) throw new Error(`BOOK_UPLOAD_COMMIT_HTTP_${commitResp.status}`);
  onProgress?.(1);
  return (await commitResp.json()) as VaultFile;
}

/**
 * Import one local PDF/EPUB file into Umeda Bookshelf:
 * 1. Immediately copies to single-file local blob store + generates cover (offline ready immediately).
 * 2. Uploads to KOS Vault on Relay (supporting up to 200 MB via chunked upload).
 * 3. Refreshes `mobileLibrary` catalog so Mac and iPhone see the book immediately.
 */
export async function importLocalBookToShelf(options: {
  sourceUri: string;
  originalName?: string;
  targetVaultId?: string;
  onProgress?: (ratio: number) => void;
}): Promise<BookImportResult> {
  const route = getActiveSelfHostedRelay();
  const owner = getMobileAuthOwner();
  const library = mobileLibrary();
  if (!route || route.authMode !== 'none' || !library) {
    throw new Error('LIBRARY_UNAVAILABLE');
  }
  await library.service.ready();
  const snapshot = library.service.getSnapshot();
  const vaults = snapshot.catalog.vaults;
  const vaultId = options.targetVaultId
    ?? vaults.find((v) => v.id === 'umeda-default')?.id
    ?? vaults[0]?.id;
  if (!vaultId) throw new Error('BOOKSHELF_NO_VAULT');

  const scope = vaultStorageScope(owner.accountKey, route);
  const staged = await stageLocalFile(options.sourceUri, scope, options.originalName);
  const safeName = sanitizeBookFileName(staged.fileName, staged.ext);
  const existingFiles = library.service.files(vaultId);
  const { path: vaultPath, deduped } = chooseUniqueVaultPath(existingFiles, safeName, staged.hash);

  await pinBookHash(scope, staged.hash);
  await refreshBookStorageInventory(scope);

  if (!deduped) {
    await uploadStagedBookToRelay({
      baseUrl: route.baseUrl,
      vaultId,
      vaultPath,
      staged,
      onProgress: options.onProgress,
    });
    if (staged.coverUri) {
      void uploadLocalCoverToCloud({
        baseUrl: route.baseUrl,
        vaultId,
        hash: staged.hash,
        coverUri: staged.coverUri,
        existingFiles,
      });
    }
    await library.service.refresh();
  }

  return {
    vaultId,
    path: vaultPath,
    hash: staged.hash,
    size: staged.size,
    format: staged.ext,
    localPath: staged.localPath,
    deduped,
  };
}

/** Open the native iOS/Android document picker for PDF & EPUB files and import them into Bookshelf. */
export async function pickAndImportBooks(options?: {
  targetVaultId?: string;
  onProgress?: (ratio: number) => void;
}): Promise<BookImportResult[]> {
  const picked = await DocumentPicker.getDocumentAsync({
    type: ['application/pdf', 'application/epub+zip'],
    multiple: true,
    copyToCacheDirectory: true,
  });
  if (picked.canceled || !picked.assets?.length) return [];
  const imported: BookImportResult[] = [];
  for (const asset of picked.assets) {
    if (!/\.(pdf|epub)$/i.test(asset.name || asset.uri)) continue;
    const result = await importLocalBookToShelf({
      sourceUri: asset.uri,
      originalName: asset.name,
      targetVaultId: options?.targetVaultId,
      onProgress: options?.onProgress,
    });
    imported.push(result);
  }
  return imported;
}
