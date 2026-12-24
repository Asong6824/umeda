import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { VAULT_FILE_MAX_BYTES, type VaultSummary, type VaultFile, type VaultPurgeRequest, type VaultPurgeResult } from '@umeda/device-link';
import { filesFromSnapshot, type CloudUsageEntry, type LibraryModel, type WorkbenchSnapshot, type SearchResults, type VaultLinkIndex, type StorageCleanupResult, type StorageReport, type BookTextPart } from './model';
import { fromBase64 } from './encoding';
import type { SaveTextOptions } from './service';
import type { LibraryRequest } from './rpc';
import type { WorkbenchHost } from './ports';
import type { BookshelfClassification, ShelfEdit } from '../bookshelf/state';
import type { WebClipResult } from './webClip';

/** A view projection. Durable state and delivery belong to the host service. */
export class LibraryClient implements LibraryModel {
  private view: WorkbenchSnapshot = { catalog: { vaults: [], files: {}, cursors: {}, updatedAt: 0 }, pending: [], loading: true, offline: false, error: null, conflicts: [], progress: 0 };
  private views = new Set<() => void>();
  private loaded: Promise<void> | null = null;
  private closed = false;
  constructor(readonly host: WorkbenchHost, receive: (listener: (snapshot: WorkbenchSnapshot) => void) => () => void) {
    this.detach = receive(snapshot => this.accept(snapshot));
  }
  private detach: () => void;
  private accept(snapshot: WorkbenchSnapshot) {
    if (this.closed || (snapshot.serviceId && snapshot.serviceId === this.view.serviceId && snapshot.sequence !== undefined && snapshot.sequence <= (this.view.sequence ?? -1))) return;
    this.view = snapshot;
    for (const listener of this.views) listener();
  }
  private command<T>(command: LibraryRequest['command'], args?: Record<string, unknown>) {
    return this.host.call<T>('library', { command, args });
  }
  subscribe = (listener: () => void) => { this.views.add(listener); return () => { this.views.delete(listener); }; };
  getSnapshot = () => this.view;
  ready(): Promise<void> {
    if (this.closed) return Promise.reject(new Error('LIBRARY_VIEW_CLOSED'));
    return this.loaded ??= this.command<WorkbenchSnapshot>('ready').then(snapshot => { this.accept(snapshot); }).catch(error => { this.loaded = null; throw error; });
  }
  async initialize() { await this.ready(); }
  async readBookshelf() { await this.ready(); return this.command<BookshelfClassification>('readBookshelf'); }
  async editBookshelf(edit: ShelfEdit) {
    await this.ready();
    const result = await this.command<{ snapshot: WorkbenchSnapshot; classification: BookshelfClassification }>('editBookshelf', { edit });
    this.accept(result.snapshot); return result.classification;
  }
  async search(vaultId: string, query: string) { await this.ready(); return this.command<SearchResults>('search', { vaultId, query }); }
  async linkIndex(vaultId: string) { await this.ready(); return this.command<VaultLinkIndex>('linkIndex', { vaultId }); }
  async pinOffline(vaultId: string, path?: string) { await this.ready(); this.accept(await this.command<WorkbenchSnapshot>('pinOffline', { vaultId, path })); }
  async cancelOffline(vaultId: string, path: string) { await this.ready(); this.accept(await this.command<WorkbenchSnapshot>('cancelOffline', { vaultId, path })); }
  async refresh() { await this.ready(); this.accept(await this.command<WorkbenchSnapshot>('refresh')); }
  files(vaultId: string) { return filesFromSnapshot(this.view, vaultId); }
  async readText(vaultId: string, file: VaultSummary) { await this.ready(); return this.command<string>('readText', { vaultId, file }); }
  async saveText(vaultId: string, path: string, text: string, baseRevision: number, options?: SaveTextOptions) {
    await this.ready();
    this.accept(await this.command<WorkbenchSnapshot>('saveText', {
      vaultId, path, text, baseRevision,
      ...(options?.fromEditId ? { fromEditId: options.fromEditId } : {}),
    }));
  }
  async preference<T>(key: string, fallback: T) { await this.ready(); return this.command<T>('preference', { key, fallback }); }
  async savePreference(key: string, value: unknown) { await this.ready(); await this.command<void>('savePreference', { key, value }); }
  async capture(vaultId: string, title: string, body: string) { await this.ready(); return this.command<string>('capture', { vaultId, title, body }); }
  async saveWebClip(clip: unknown, vaultId?: string) {
    await this.ready();
    const reply = await this.command<{ snapshot: WorkbenchSnapshot; result: WebClipResult }>('saveWebClip', { clip, vaultId });
    this.accept(reply.snapshot);
    return reply.result;
  }
  watch() { return () => {}; }
  async history(vaultId: string, path: string, before?: number) { await this.ready(); return this.command<{ files: VaultFile[]; more: boolean; indexing?: boolean; indexCursor?: string }>('history', { vaultId, path, before }); }
  async readVersion(vaultId: string, file: VaultFile) { await this.ready(); return this.command<string>('readVersion', { vaultId, file }); }
  async restore(vaultId: string, path: string, revision: number, baseRevision: number) { await this.ready(); this.accept(await this.command<WorkbenchSnapshot>('restore', { vaultId, path, revision, baseRevision })); }
  async deleteFile(vaultId: string, path: string, baseRevision: number) { await this.ready(); this.accept(await this.command<WorkbenchSnapshot>('deleteFile', { vaultId, path, baseRevision })); }
  async deleteWhiteboard(vaultId: string, path: string, baseRevision: number) { await this.ready(); this.accept(await this.command<WorkbenchSnapshot>('deleteWhiteboard', { vaultId, path, baseRevision })); }
  async cancelMove(vaultId: string, id: string) { await this.ready(); this.accept(await this.command<WorkbenchSnapshot>('cancelMove', { vaultId, id })); }
  async retryMove(vaultId: string, id: string) { await this.ready(); this.accept(await this.command<WorkbenchSnapshot>('retryMove', { vaultId, id })); }
  async storageReport() { await this.ready(); return this.command<StorageReport | null>('storageReport'); }
  async cleanupStorage() { await this.ready(); return this.command<StorageCleanupResult | null>('cleanupStorage'); }
  async cloudUsage(vaultId?: string) { await this.ready(); return this.command<CloudUsageEntry[]>('cloudUsage', vaultId ? { vaultId } : {}); }
  async purgeCloud(vaultId: string, request: VaultPurgeRequest) { await this.ready(); return this.command<VaultPurgeResult>('purgeCloud', { vaultId, request }); }
  async indexBookPart(vaultId: string, file: VaultSummary, position: number, part: BookTextPart) { await this.ready(); this.accept(await this.command<WorkbenchSnapshot>('indexBookPart', { vaultId, file, position, part })); }
  async completeBookIndex(vaultId: string, file: VaultSummary, count: number) { await this.ready(); this.accept(await this.command<WorkbenchSnapshot>('completeBookIndex', { vaultId, file, count })); }
  async move(vaultId: string, path: string, to: string, baseRevision: number) { await this.ready(); this.accept(await this.command<WorkbenchSnapshot>('move', { vaultId, path, to, baseRevision })); }
  async readBytes(vaultId: string, file: VaultSummary, current: () => boolean = () => true, options: { localOnly?: boolean } = {}) {
    await this.ready();
    if (!file.hash || file.size > VAULT_FILE_MAX_BYTES) throw new Error('INVALID_LIBRARY_FILE');
    const bytes = new Uint8Array(file.size);
    if (file.size === 0) {
      if (bytesToHex(sha256(bytes)) !== file.hash) throw new Error('VAULT_HASH_MISMATCH');
      return bytes;
    }
    const command = options.localOnly ? 'readLocalBinaryPart' : 'readBinaryPart';
    const fetchChunk = async (offset: number) => {
      if (!current()) throw new DOMException('Reader closed', 'AbortError');
      // A distinct command fails closed on an older host instead of ignoring a flag and downloading.
      const data = fromBase64(await this.command<string>(command, { vaultId, file, offset }));
      if (!current()) throw new DOMException('Reader closed', 'AbortError');
      if (data.length !== Math.min(256 * 1024, file.size - offset)) throw new Error('INVALID_BINARY_RANGE');
      bytes.set(data, offset);
    };
    // Probe offset 0 first so an unsupported legacy host or missing local cache fails fast in one call.
    await fetchChunk(0);
    const remaining: number[] = [];
    for (let offset = 256 * 1024; offset < file.size; offset += 256 * 1024) remaining.push(offset);
    let cursor = 0;
    const concurrency = Math.min(4, remaining.length);
    const worker = async () => {
      while (cursor < remaining.length) await fetchChunk(remaining[cursor++]);
    };
    if (concurrency > 0) await Promise.all(Array.from({ length: concurrency }, worker));
    if (!current()) throw new DOMException('Reader closed', 'AbortError');
    if (bytesToHex(sha256(bytes)) !== file.hash) throw new Error('VAULT_HASH_MISMATCH');
    return bytes;
  }
  dispose() { this.closed = true; this.detach(); this.views.clear(); }
}
