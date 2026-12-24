import { createHash, randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import {
  isVaultId,
  isVaultPath,
  VAULT_CHUNK_BYTES,
  VAULT_FILE_MAX_BYTES,
  VAULT_LEGACY_FILE_MAX_BYTES,
  type VaultFile,
  type VaultInfo,
  type VaultSummary,
} from '@umeda/device-link';
import { RelayError } from '../src/errors';
import { readJson } from './requestJson';
import type { ObjectStorage } from './runtime';

/** Minimal R2 binding port, shared by workerd and in-memory contract tests. */
export interface VaultBucket {
  put(key: string, value: Uint8Array): Promise<unknown>;
  get(
    key: string,
    options?: { range: { offset: number; length: number } },
  ): Promise<{ body: ReadableStream<Uint8Array> } | null>;
  /** R2 `list`, narrowed to the fields the usage scan reads. */
  list(options: { prefix: string; limit: number; cursor?: string }): Promise<{
    objects: Array<{ key: string; size: number; uploaded?: Date | number }>;
    truncated: boolean;
    cursor?: string;
  }>;
  /** R2 `delete`, batched by the caller. The content-addressed objects are immutable, so a
   * release is the only thing that ever removes one. */
  delete(keys: string[]): Promise<unknown>;
  /** R2 `head`, narrowed to the size a chunked commit verifies before recording it. */
  head(key: string): Promise<{ size: number } | null>;
}
type IndexSummary = Pick<VaultSummary, 'frontmatter' | 'excerpt' | 'indexError'>;
/** Content-addressed objects a record is made of: one object, or ordered parts above the
 * single-request ceiling. Parts are immutable objects too, so release treats them alike. */
type ContentPart = { hash: string; size: number };
type IndexedFile = VaultFile & { summary?: IndexSummary; parts?: ContentPart[] };
const contentParts = (file: IndexedFile): ContentPart[] =>
  file.parts?.length ? file.parts : file.hash ? [{ hash: file.hash, size: file.size }] : [];
function summary(bytes: Uint8Array): IndexSummary {
  const text = new TextDecoder().decode(bytes.subarray(0, 20 * 1024));
  const match = /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)(?:\r?\n|$)/.exec(text);
  const indexError =
    match && match[1].length > 16 * 1024
      ? 'frontmatter-too-large'
      : !match && /^(?:\uFEFF)?---\r?\n/.test(text)
        ? 'frontmatter-unclosed'
        : undefined;
  return {
    frontmatter: match && !indexError ? match[1] : '',
    excerpt: text.slice(match?.[0].length ?? 0).slice(0, 600),
    ...(indexError ? { indexError } : {}),
  };
}
function documentId(id: string, file: VaultFile): string {
  return file.documentId ?? createHash('sha256').update(JSON.stringify(['umeda-document-v1', id, file.path])).digest('hex');
}
function publicFile(file: VaultFile, id: string): VaultFile {
  const { path, revision, hash, size, modifiedAt, deleted } = file;
  return { path, revision, hash, size, modifiedAt, deleted, documentId: documentId(id, file), ...(file.aliases ? { aliases: file.aliases } : {}), ...(file.movedTo ? { movedTo: file.movedTo } : {}) };
}
/** Parse single HTTP `Range: bytes=start-end` header per RFC 9110. */
function parseHttpByteRange(header: string, totalSize: number): { start: number; end: number } | 'unsatisfiable' | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return null;
  if (totalSize <= 0) return 'unsatisfiable';
  let start: number;
  let end: number;
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'unsatisfiable';
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Number(rawEnd) : totalSize - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
    if (start >= totalSize || start > end) return 'unsatisfiable';
    end = Math.min(end, totalSize - 1);
  }
  return { start, end };
}
const ROOT = 'vault-v1:';
/** Usage is a billing-shaped read: a short cache keeps repeated card opens off object storage. */
const USAGE_TTL_MS = 300_000;
const USAGE_PAGE_LIMIT = 1000;
const USAGE_PAGE_BUDGET = 200;
/** Content release is irreversible, so every reference is read before anything is removed. */
const PURGE_RECORD_PAGE = 512;
const PURGE_RECORD_PAGES = 400;
const PURGE_OBJECT_PAGES = USAGE_PAGE_BUDGET;
/** R2 accepts at most 1000 keys per delete. */
const PURGE_DELETE_BATCH = 1000;
/** A blob is written before its record commits, so a just-uploaded object may have no record
 * yet. Recent objects are never released, whatever the metadata says. */
const PURGE_GRACE_MS = 15 * 60_000;
const PURGE_KEEP_DAYS_MAX = 3650;
const PURGE_OBJECT_KEY = /^vault-v1\/[a-zA-Z0-9_-]{1,80}\/([a-f0-9]{64})$/;
/** Paths per vault, counting deletion markers. The only hard limit the vault enforces. */
const VAULT_FILE_LIMIT = 10_000;
const json = (data: unknown) =>
  Response.json(data, {
    headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
/** A caller states how large a file it can hold; without the parameter it is the
 * pre-chunked ceiling, so a client that predates chunked uploads still sees a manifest
 * it can validate. */
const requestedMaxBytes = (url: URL): number => {
  const value = url.searchParams.has('max_bytes') ? Number(url.searchParams.get('max_bytes')) : VAULT_LEGACY_FILE_MAX_BYTES;
  if (!Number.isSafeInteger(value) || value < 1 || value > VAULT_FILE_MAX_BYTES)
    throw new RelayError('BAD_REQUEST', 'invalid max bytes');
  return value;
};

interface FileIndex {
  byPath: Map<string, IndexedFile>;
  ordered: IndexedFile[];
}

export class CloudVault {
  private serial: Promise<unknown> = Promise.resolve();
  private indexes = new Map<string, FileIndex>();
  private summaries = new Map<string, Promise<IndexedFile>>();
  private usageCache = new Map<string, { at: number; value: Record<string, number | boolean> }>();
  private transferBytes = 0;
  private transfers: Array<{ bytes: number; start(): void }> = [];
  private waiters = new Map<string, Set<() => void>>();
  constructor(
    private readonly storage: ObjectStorage,
    private readonly bucket: VaultBucket,
    private readonly changed: (vaultId: string, revision: number) => void = () => undefined,
  ) {}
  private metadata<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.serial.catch(() => undefined).then(operation);
    this.serial = result;
    return result;
  }
  private reserve(bytes: number, signal: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      const job = {
        bytes,
        start: () => {
          signal.removeEventListener('abort', abort);
          let released = false;
          this.transferBytes += bytes;
          resolve(() => {
            if (released) return;
            released = true;
            this.transferBytes -= bytes;
            this.admit();
          });
        },
      };
      const abort = () => {
        this.transfers = this.transfers.filter((item) => item !== job);
        reject(new RelayError('BAD_REQUEST', 'upload cancelled'));
        this.admit();
      };
      if (signal.aborted) {
        abort();
        return;
      }
      signal.addEventListener('abort', abort, { once: true });
      this.transfers.push(job);
      this.admit();
    });
  }
  private admit() {
    while (
      this.transfers.length &&
      this.transferBytes + this.transfers[0].bytes <= 64 * 1024 * 1024
    )
      this.transfers.shift()!.start();
  }
  private fileKey(id: string, path: string) {
    return `${ROOT}file:${id}:${createHash('sha256').update(path).digest('hex')}`;
  }
  private versionKey(id: string, file: VaultFile) {
    return `${ROOT}versions:${id}:${documentId(id, file)}:${String(file.revision).padStart(16, '0')}`;
  }
  /** One key per released revision: the authoritative history records are never rewritten. */
  private purgedKey(id: string, revision: number) {
    return `${ROOT}purged:${id}:${revision}`;
  }
  /** Bounded copy-forward index. Historical bytes/records are never rewritten or removed. */
  private async indexHistory(id: string): Promise<{ done: boolean; after: string }> {
    const key = `${ROOT}history-index:${id}`;
    const state = await this.storage.get<{ after: string; done: boolean }>(key);
    if (state?.done) return state;
    const entries = await this.storage.list<IndexedFile>({ prefix: `${ROOT}history:${id}:`, ...(state?.after ? { startAfter: state.after } : {}), limit: 128 });
    await Promise.all([...entries.values()].map(file => this.storage.put(this.versionKey(id, file), file)));
    const done = entries.size < 128;
    const next = { after: [...entries.keys()].at(-1) ?? state?.after ?? '', done };
    await this.storage.put(key, next);
    return next;
  }
  private async index(id: string): Promise<FileIndex> {
    let index = this.indexes.get(id);
    if (!index) {
      const files = [
        ...(await this.storage.list<IndexedFile>({ prefix: `${ROOT}file:${id}:` })).values(),
      ];
      index = {
        byPath: new Map(files.map((file) => [file.path, file])),
        ordered: files.sort((a, b) => a.revision - b.revision),
      };
      this.indexes.set(id, index);
    }
    return index;
  }
  private remember(id: string, file: IndexedFile) {
    const index = this.indexes.get(id);
    if (!index) return;
    index.byPath.set(file.path, file);
    index.ordered = [...index.ordered.filter((previous) => previous.path !== file.path), file].sort(
      (a, b) => a.revision - b.revision,
    );
  }
  private notify(id: string, revision: number) {
    // Any accepted write can change both the live manifest and the stored object set.
    this.usageCache.delete(id);
    for (const listener of this.waiters.get(id) ?? []) listener();
    try {
      this.changed(id, revision);
    } catch {
      /* A hint never changes an accepted save. */
    }
  }
  handle(request: Request): Promise<Response> {
    return this.route(request);
  }
  /**
   * Read-only footprint. Live numbers come from the metadata index; stored objects are
   * counted from object storage itself, because superseded versions and the content of
   * deleted documents are never removed there. Cached briefly and dropped on every write.
   */
  private async usage(id: string, maxBytes: number): Promise<Response> {
    const cached = this.usageCache.get(id);
    if (cached && Date.now() - cached.at < USAGE_TTL_MS) return json(cached.value);
    const live = await this.metadata(async () => {
      const { byPath, ordered } = await this.index(id);
      let liveFiles = 0, liveBytes = 0, tombstones = 0;
      const objects = new Map<string, number>();
      for (const file of byPath.values()) {
        // A client that cannot hold a file is never told about it, so its own arithmetic
        // (one live object per live file at most) keeps holding.
        if (file.size > maxBytes) continue;
        if (file.deleted) { tombstones += 1; continue; }
        liveFiles += 1;
        liveBytes += file.size;
        for (const part of contentParts(file)) objects.set(part.hash, part.size);
      }
      let liveObjectBytes = 0;
      for (const size of objects.values()) liveObjectBytes += size;
      return {
        revision: ordered.at(-1)?.revision ?? 0,
        liveFiles, liveBytes, liveObjects: objects.size, liveObjectBytes, tombstones,
      };
    });
    let blobObjects = 0, blobBytes = 0, cursor: string | undefined, pages = 0, complete = true;
    do {
      const page = await this.bucket.list({ prefix: `vault-v1/${id}/`, limit: USAGE_PAGE_LIMIT, ...(cursor ? { cursor } : {}) });
      for (const object of page.objects) {
        if (!Number.isSafeInteger(object.size) || object.size < 0) throw new RelayError('STATE_INVALID', 'invalid object size');
        blobObjects += 1;
        blobBytes += object.size;
      }
      cursor = page.truncated ? page.cursor : undefined;
      if (cursor && ++pages >= USAGE_PAGE_BUDGET) { complete = false; break; }
    } while (cursor);
    const value = { ...live, blobObjects, blobBytes, fileLimit: VAULT_FILE_LIMIT, complete, scannedAt: Date.now() };
    this.usageCache.set(id, { at: Date.now(), value });
    return json(value);
  }
  /**
   * Manual content release. Metadata, history records and deletion markers all stay; only
   * content-addressed objects nothing retained still references are removed, so the freed
   * bytes are exactly what the usage card reports as history and deleted content.
   *
   * The caller chooses the scopes and the retention window; this route never decides on a
   * timer. A scan that cannot read every reference refuses instead of guessing, and an
   * object uploaded inside the grace window is always kept, because a concurrent upload
   * writes its blob before its record commits.
   */
  private async purge(id: string, request: Request): Promise<Response> {
    const body = await readJson(request);
    const { dryRun, deletedDocuments, historyVersions } = body;
    if (body.keepDays !== undefined && body.keepDays !== null && typeof body.keepDays !== 'number')
      throw new RelayError('BAD_REQUEST', 'invalid purge request');
    const keepDays = typeof body.keepDays === 'number' ? body.keepDays : null;
    if (
      typeof dryRun !== 'boolean' || typeof deletedDocuments !== 'boolean' || typeof historyVersions !== 'boolean'
      || (!deletedDocuments && !historyVersions)
      || (keepDays !== null && (!Number.isSafeInteger(keepDays) || keepDays < 0 || keepDays > PURGE_KEEP_DAYS_MAX))
    ) throw new RelayError('BAD_REQUEST', 'invalid purge request');
    const now = Date.now(), cutoff = keepDays === null ? null : now - keepDays * 86_400_000;
    const result = await this.metadata(async () => {
      const readAll = async (prefix: string): Promise<Map<string, IndexedFile>> => {
        const all = new Map<string, IndexedFile>();
        let after: string | undefined, pages = 0;
        for (;;) {
          const page = await this.storage.list<IndexedFile>({ prefix, ...(after ? { startAfter: after } : {}), limit: PURGE_RECORD_PAGE });
          for (const [key, file] of page) all.set(key, file);
          if (page.size < PURGE_RECORD_PAGE) return all;
          after = [...page.keys()].at(-1);
          // A reference this scan never reached could still be live content.
          if (++pages >= PURGE_RECORD_PAGES) throw new RelayError('CONFLICT', 'purge scan incomplete');
        }
      };
      const current = await readAll(`${ROOT}file:${id}:`);
      const history = await readAll(`${ROOT}history:${id}:`);
      const documents = new Map<string, { live: boolean; deletedAt: number }>();
      for (const file of current.values()) {
        const document = documentId(id, file);
        const state = documents.get(document) ?? { live: false, deletedAt: 0 };
        if (file.deleted) state.deletedAt = Math.max(state.deletedAt, file.modifiedAt);
        else state.live = true;
        documents.set(document, state);
      }
      // Current content is never released, whatever the caller selected.
      const kept = new Set<string>();
      for (const file of current.values()) if (!file.deleted) for (const part of contentParts(file)) kept.add(part.hash);
      const retired: IndexedFile[] = [];
      let revision = 0;
      for (const record of history.values()) {
        revision = Math.max(revision, record.revision);
        if (!record.hash) continue;
        const state = documents.get(documentId(id, record));
        if (!state) { for (const part of contentParts(record)) kept.add(part.hash); continue; }
        // A deleted document is released by when it was deleted; the superseded versions of
        // a live document by when each version was written.
        const inScope = state.live ? historyVersions : deletedDocuments;
        const at = state.live ? record.modifiedAt : state.deletedAt;
        if (inScope && (cutoff === null || at <= cutoff)) retired.push(record);
        else for (const part of contentParts(record)) kept.add(part.hash);
      }
      const doomed: string[] = [], doomedHashes = new Set<string>();
      let bytes = 0, retained = 0, undated = 0, cursor: string | undefined, pages = 0, complete = true;
      do {
        const page = await this.bucket.list({ prefix: `vault-v1/${id}/`, limit: USAGE_PAGE_LIMIT, ...(cursor ? { cursor } : {}) });
        for (const object of page.objects) {
          const match = PURGE_OBJECT_KEY.exec(object.key);
          // A key this vault never wrote is not ours to remove.
          if (!match) continue;
          if (!Number.isSafeInteger(object.size) || object.size < 0) throw new RelayError('STATE_INVALID', 'invalid object size');
          if (kept.has(match[1])) continue;
          const uploaded = object.uploaded instanceof Date ? object.uploaded.getTime() : typeof object.uploaded === 'number' ? object.uploaded : NaN;
          if (!Number.isFinite(uploaded)) { retained += 1; undated += 1; continue; }
          if (now - uploaded < PURGE_GRACE_MS) { retained += 1; continue; }
          doomed.push(object.key);
          doomedHashes.add(match[1]);
          bytes += object.size;
        }
        cursor = page.truncated ? page.cursor : undefined;
        if (cursor && ++pages >= PURGE_OBJECT_PAGES) { complete = false; break; }
      } while (cursor);
      // A version counts as released only once every object it is made of is gone.
      const purgedRevisions = retired.filter((record) => contentParts(record).every((part) => doomedHashes.has(part.hash))).map((record) => record.revision);
      if (!dryRun && doomed.length) {
        // Markers first: a failure between the two steps leaves content unreachable rather
        // than a record that claims restorable content, and a repeated release finishes it.
        for (let at = 0; at < purgedRevisions.length; at += 128)
          await Promise.all(purgedRevisions.slice(at, at + 128).map((value) => this.storage.put(this.purgedKey(id, value), 1)));
        for (let at = 0; at < doomed.length; at += PURGE_DELETE_BATCH)
          await this.bucket.delete(doomed.slice(at, at + PURGE_DELETE_BATCH));
        this.usageCache.delete(id);
      }
      // Counts only: a released key or path never leaves this route.
      return { dryRun, objects: doomed.length, bytes, records: purgedRevisions.length, kept: retained, undated, complete, revision, scannedAt: now };
    });
    return json(result);
  }
  private async summarized(id: string, file: IndexedFile): Promise<IndexedFile> {
    if (file.deleted || !/\.md$/i.test(file.path) || file.summary) return file;
    const key = `${id}:${file.revision}`,
      existing = this.summaries.get(key);
    if (existing) return existing;
    const work = (async () => {
      const object = file.size
        ? await this.bucket.get(`vault-v1/${id}/${file.hash}`, {
            range: { offset: 0, length: Math.min(file.size, 20 * 1024) },
          })
        : null;
      if (file.size && !object) throw new RelayError('STATE_INVALID', 'file content missing');
      const updated = {
        ...file,
        summary: summary(
          object ? new Uint8Array(await new Response(object.body).arrayBuffer()) : new Uint8Array(),
        ),
      };
      await this.metadata(async () => {
        const current = await this.storage.get<IndexedFile>(this.fileKey(id, file.path));
        if (current?.revision === file.revision) {
          await this.storage.put(this.fileKey(id, file.path), updated);
          this.remember(id, updated);
        }
      });
      return updated;
    })().finally(() => this.summaries.delete(key));
    this.summaries.set(key, work);
    return work;
  }
  /** The single metadata commit behind every accepted write, deletion and chunked upload. */
  private async commit(
    id: string,
    path: string,
    base: number,
    content: { hash: string | null; size: number; parts?: ContentPart[]; prepared?: IndexSummary },
    writing: boolean,
  ): Promise<Response> {
    const fileKey = this.fileKey(id, path);
    try {
      const file = await this.metadata(async () => {
        const current = await this.storage.get<IndexedFile>(fileKey);
        if (
          (writing && current && !current.deleted && current.hash === content.hash) ||
          (!writing && current?.deleted)
        ) {
          if (current) this.remember(id, current);
          return current!;
        }
        if ((current?.revision ?? 0) !== base) throw new RelayError('CONFLICT', 'file changed');
        if (!current) {
          if (!writing) throw new RelayError('NOT_FOUND', 'file not found');
          if ((await this.index(id)).byPath.size >= VAULT_FILE_LIMIT)
            throw new RelayError('QUOTA_EXCEEDED', 'vault file count exceeded');
        }
        const seqKey = `${ROOT}seq:${id}`,
          revision = ((await this.storage.get<number>(seqKey)) ?? 0) + 1;
        await this.storage.put(seqKey, revision);
        const file: IndexedFile = {
          documentId: current && !current.movedTo ? documentId(id, current) : randomUUID(),
          ...(current?.aliases && !current.movedTo ? { aliases: current.aliases } : {}),
          path,
          revision,
          hash: content.hash,
          size: content.size,
          deleted: !writing,
          modifiedAt: Date.now(),
          ...(content.parts ? { parts: content.parts } : {}),
          ...(content.prepared ? { summary: content.prepared } : {}),
        };
        await this.storage.put(`${ROOT}history:${id}:${revision}`, file);
        await this.storage.put(this.versionKey(id, file), file);
        await this.storage.put(fileKey, file);
        this.remember(id, file);
        return file;
      });
      this.notify(id, file.revision);
      return json(publicFile(file, id));
    } catch (error) {
      this.indexes.delete(id);
      for (const listener of this.waiters.get(id) ?? []) listener();
      throw error;
    }
  }
  /** Content of one record as a single stream, pulling one object at a time so a large
   * book never lands in a Worker's memory. */
  private contentStream(id: string, file: IndexedFile): ReadableStream<Uint8Array> {
    const keys = contentParts(file).map((part) => `vault-v1/${id}/${part.hash}`);
    let index = 0;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        try {
          for (;;) {
            if (!reader) {
              if (index >= keys.length) { controller.close(); return; }
              const object = await this.bucket.get(keys[index++]);
              if (!object) throw new RelayError('STATE_INVALID', 'file content missing');
              reader = object.body.getReader();
            }
            const chunk = await reader.read();
            if (chunk.done) { reader.releaseLock(); reader = null; continue; }
            controller.enqueue(chunk.value);
            return;
          }
        } catch (error) { controller.error(error); }
      },
      cancel: async (reason) => { await reader?.cancel(reason).catch(() => undefined); },
    });
  }
  /** A streaming byte range [start, end] inclusive across one or more R2 objects. */
  private contentRangeStream(id: string, file: IndexedFile, start: number, end: number): ReadableStream<Uint8Array> {
    const slices: Array<{ key: string; offset: number; length: number }> = [];
    let within = start, remaining = end - start + 1;
    for (const part of contentParts(file)) {
      if (!remaining) break;
      if (within >= part.size) { within -= part.size; continue; }
      const take = Math.min(remaining, part.size - within);
      slices.push({ key: `vault-v1/${id}/${part.hash}`, offset: within, length: take });
      remaining -= take;
      within = 0;
    }
    let index = 0;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        try {
          if (remaining > 0) throw new RelayError('STATE_INVALID', 'file content missing');
          for (;;) {
            if (!reader) {
              if (index >= slices.length) { controller.close(); return; }
              const slice = slices[index++];
              const object = await this.bucket.get(slice.key, { range: { offset: slice.offset, length: slice.length } });
              if (!object) throw new RelayError('STATE_INVALID', 'file content missing');
              reader = object.body.getReader();
            }
            const chunk = await reader.read();
            if (chunk.done) { reader.releaseLock(); reader = null; continue; }
            controller.enqueue(chunk.value);
            return;
          }
        } catch (error) { controller.error(error); }
      },
      cancel: async (reason) => { await reader?.cancel(reason).catch(() => undefined); },
    });
  }
  /** A byte range across however many objects a record is made of. */
  private async rangeBytes(id: string, file: IndexedFile, offset: number, length: number): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    let within = offset, remaining = length;
    for (const part of contentParts(file)) {
      if (!remaining) break;
      if (within >= part.size) { within -= part.size; continue; }
      const take = Math.min(remaining, part.size - within);
      const object = await this.bucket.get(`vault-v1/${id}/${part.hash}`, { range: { offset: within, length: take } });
      if (!object) throw new RelayError('STATE_INVALID', 'file content missing');
      chunks.push(new Uint8Array(await new Response(object.body).arrayBuffer()));
      remaining -= take;
      within = 0;
    }
    if (remaining) throw new RelayError('STATE_INVALID', 'file content missing');
    return Buffer.concat(chunks);
  }
  private async page(
    id: string,
    after: number,
    indexed: boolean,
    budget: number | null,
    maxBytes: number,
  ): Promise<Response> {
    const candidates = await this.metadata(async () => {
      const { ordered: all } = await this.index(id);
      // Records a caller cannot hold are invisible to it; their deletion markers (size 0)
      // still arrive, so an old client never resurrects a file it cannot see.
      const ordered = all.filter((file) => file.size <= maxBytes);
      let low = 0,
        high = ordered.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (ordered[middle].revision <= after) low = middle + 1;
        else high = middle;
      }
      return {
        files: ordered.slice(low, low + (indexed ? (budget ? 1000 : 40) : 200)),
        remaining: ordered.length - low,
      };
    });
    const files: Array<VaultFile | VaultSummary> = [];
    let bytes = 128,
      legacy = 0;
    for (const candidate of candidates.files) {
      if (
        indexed &&
        !candidate.deleted &&
        /\.md$/i.test(candidate.path) &&
        !candidate.summary &&
        legacy++ >= 16
      )
        break;
      const file = indexed ? await this.summarized(id, candidate) : candidate;
      const item = indexed
        ? {
            ...publicFile(file, id),
            frontmatter: file.summary?.frontmatter ?? '',
            excerpt: file.summary?.excerpt ?? '',
            ...(file.summary?.indexError ? { indexError: file.summary.indexError } : {}),
          }
        : publicFile(file, id);
      const size = Buffer.byteLength(JSON.stringify(item)) + 1;
      if (budget && files.length && bytes + size > budget) break;
      bytes += size;
      files.push(item);
    }
    return json({
      files,
      cursor: files.at(-1)?.revision ?? after,
      more: candidates.remaining > files.length,
    });
  }
  private watch(request: Request, id: string, after: number, wait: number): Promise<Response> {
    return new Promise((resolve, reject) => {
      let ended = false;
      const listeners = this.waiters.get(id) ?? new Set<() => void>();
      this.waiters.set(id, listeners);
      const finish = (response?: Response, error?: unknown) => {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        listeners.delete(listener);
        if (!listeners.size && this.waiters.get(id) === listeners) this.waiters.delete(id);
        request.signal.removeEventListener('abort', abort);
        if (error) reject(error);
        else resolve(response!);
      };
      const check = async (expired = false) => {
        try {
          const revision = await this.metadata(
            async () => (await this.index(id)).ordered.at(-1)?.revision ?? 0,
          );
          if (expired || revision !== after)
            finish(
              json({
                revision,
                changed: revision > after,
                ...(revision < after ? { reset: true } : {}),
              }),
            );
        } catch (error) {
          finish(undefined, error);
        }
      };
      const listener = () => {
          void check();
        },
        abort = () => finish(json({ revision: after, changed: false }));
      const timer = setTimeout(() => {
        void check(true);
      }, wait);
      listeners.add(listener);
      request.signal.addEventListener('abort', abort, { once: true });
      if (request.signal.aborted) abort();
      else void check();
    });
  }
  private async route(request: Request): Promise<Response> {
    const url = new URL(request.url),
      parts = url.pathname.split('/').slice(3);
    if (!parts[0] && request.method === 'GET')
      return this.metadata(async () =>
        json({
          features: ['vault-library-v1'],
          vaults: [...(await this.storage.list<VaultInfo>({ prefix: `${ROOT}info:` })).values()],
        }),
      );
    const [id, action] = parts;
    if (!isVaultId(id) || parts.length > 2)
      throw new RelayError('BAD_REQUEST', 'invalid vault route');
    const infoKey = `${ROOT}info:${id}`;
    if (!action && request.method === 'PUT') {
      const { name } = await readJson(request);
      if (typeof name !== 'string' || !name.trim() || name.length > 120)
        throw new RelayError('BAD_REQUEST', 'invalid vault name');
      return this.metadata(async () => {
        const previous = await this.storage.get<VaultInfo>(infoKey);
        if (previous?.name !== name.trim())
          await this.storage.put(infoKey, { id, name: name.trim() });
        return json({ id, name: name.trim() });
      });
    }
    if (!(await this.storage.get(infoKey))) throw new RelayError('NOT_FOUND', 'vault not found');
    if (action === 'history' && request.method === 'GET') {
      const selected = url.searchParams.get('path'), after = Number(url.searchParams.get('before') ?? Number.MAX_SAFE_INTEGER);
      if (!isVaultPath(selected) || !Number.isSafeInteger(after) || after < 1) throw new RelayError('BAD_REQUEST', 'invalid history');
      const selectedRevision = url.searchParams.get('revision');
      if (selectedRevision !== null) {
        if (!/^[1-9][0-9]{0,15}$/.test(selectedRevision)) throw new RelayError('BAD_REQUEST', 'invalid version');
        const file = await this.metadata(async () => {
          const current = await this.storage.get<IndexedFile>(this.fileKey(id, selected));
          const historical = await this.storage.get<IndexedFile>(`${ROOT}history:${id}:${selectedRevision}`);
          if (!current || !historical || historical.deleted || documentId(id, historical) !== documentId(id, current)) throw new RelayError('NOT_FOUND', 'version not found');
          if (await this.storage.get(this.purgedKey(id, Number(selectedRevision)))) throw new RelayError('NOT_FOUND', 'version content purged');
          return historical;
        });
        const [first] = contentParts(file);
        if (!first || !(await this.bucket.head(`vault-v1/${id}/${first.hash}`)))
          throw new RelayError('NOT_FOUND', 'version content unavailable');
        return new Response(this.contentStream(id, file), { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
      }
      return this.metadata(async () => {
        const current = await this.storage.get<IndexedFile>(this.fileKey(id, selected));
        if (!current) throw new RelayError('NOT_FOUND', 'file not found');
        const indexed = await this.indexHistory(id);
        const prefix = `${ROOT}versions:${id}:${documentId(id, current)}:`;
        const files = [...(await this.storage.list<IndexedFile>({ prefix, end: prefix + String(after).padStart(16, '0'), reverse: true, limit: 51 })).values()];
        const page = files.slice(0, 50);
        const purged = await Promise.all(page.map(file => this.storage.get(this.purgedKey(id, file.revision))));
        return json({ files: page.map((file, at) => ({ ...publicFile(file, id), ...(purged[at] ? { purged: true } : {}) })), more: files.length > 50, indexing: !indexed.done, indexCursor: indexed.after });
      });
    }
    if ((action === 'move' || action === 'restore') && request.method === 'PUT') {
      const body = await readJson(request);
      if (!isVaultPath(body.path) || !Number.isSafeInteger(body.baseRevision) || Number(body.baseRevision) < 1)
        throw new RelayError('BAD_REQUEST', 'invalid document change');
      if (action === 'move' && (!isVaultPath(body.to) || body.to === body.path)) throw new RelayError('BAD_REQUEST', 'invalid target');
      if (action === 'restore' && (!Number.isSafeInteger(body.revision) || Number(body.revision) < 1)) throw new RelayError('BAD_REQUEST', 'invalid version');
      const transaction = this.storage.transaction?.bind(this.storage);
      if (!transaction) throw new RelayError('NOT_SUPPORTED', 'atomic storage unavailable');
      if (action === 'restore') {
        const version = await this.metadata(async () => {
          const record = await this.storage.get<IndexedFile>(`${ROOT}history:${id}:${body.revision}`);
          if (!record || record.deleted) throw new RelayError('NOT_FOUND', 'version not found');
          if (await this.storage.get(this.purgedKey(id, Number(body.revision)))) throw new RelayError('NOT_FOUND', 'version content purged');
          return record;
        });
        const [first] = contentParts(version);
        if (!first || !(await this.bucket.head(`vault-v1/${id}/${first.hash}`)))
          throw new RelayError('NOT_FOUND', 'version content unavailable');
      }
      const files = await this.metadata(async () => {
        const pathCount = (await this.index(id)).byPath.size;
        return transaction(async storage => {
        const current = await storage.get<IndexedFile>(this.fileKey(id, body.path as string));
        if (!current || current.revision !== body.baseRevision) throw new RelayError('CONFLICT', 'file changed');
        if (current.movedTo) throw new RelayError('CONFLICT', 'file moved');
        const seqKey = `${ROOT}seq:${id}`;
        let revision = (await storage.get<number>(seqKey)) ?? 0;
        const commit = async (file: IndexedFile) => {
          file = { ...file, revision: ++revision, modifiedAt: Date.now() };
          await storage.put(`${ROOT}history:${id}:${revision}`, file);
          await storage.put(this.versionKey(id, file), file);
          await storage.put(this.fileKey(id, file.path), file);
          return file;
        };
        let changes: IndexedFile[];
        if (action === 'move') {
          if (current.deleted) throw new RelayError('NOT_FOUND', 'file not found');
          const target = await storage.get<IndexedFile>(this.fileKey(id, body.to as string));
          if (target && !target.deleted) throw new RelayError('CONFLICT', 'target exists');
          if (!target && pathCount >= VAULT_FILE_LIMIT) throw new RelayError('QUOTA_EXCEEDED', 'vault file count exceeded');
          const stable = documentId(id, current);
          changes = [await commit({ ...current, documentId: stable, hash: null, size: 0, deleted: true, movedTo: body.to as string }),
            await commit({ ...current, documentId: stable, path: body.to as string, aliases: [...new Set([...(current.aliases ?? []), current.path])].filter(path => path !== body.to) })];
        } else {
          const historical = await storage.get<IndexedFile>(`${ROOT}history:${id}:${body.revision}`);
          if (!historical || historical.deleted || documentId(id, historical) !== documentId(id, current)) throw new RelayError('NOT_FOUND', 'version not found');
          changes = [await commit({ ...historical, path: current.path, documentId: documentId(id, current), aliases: current.aliases })];
        }
        await storage.put(seqKey, revision);
        return changes;
        });
      });
      this.indexes.delete(id);
      this.notify(id, files.at(-1)!.revision);
      return json({ files: files.map(file => publicFile(file, id)) });
    }
    if (['changes', 'index', 'watch'].includes(action) && request.method === 'GET') {
      const after = Number(url.searchParams.get('after') ?? 0);
      if (!Number.isSafeInteger(after) || after < 0)
        throw new RelayError('BAD_REQUEST', 'invalid cursor');
      if (action === 'watch') {
        const wait = Number(url.searchParams.get('wait') ?? 20000);
        if (!Number.isSafeInteger(wait) || wait < 0 || wait > 25000)
          throw new RelayError('BAD_REQUEST', 'invalid wait');
        return this.watch(request, id, after, wait);
      }
      const budget = url.searchParams.has('maxBytes')
        ? Number(url.searchParams.get('maxBytes'))
        : null;
      if (budget !== null && (!Number.isSafeInteger(budget) || budget < 131072 || budget > 1048576))
        throw new RelayError('BAD_REQUEST', 'invalid page budget');
      return this.page(id, after, action === 'index', action === 'index' ? budget : null, requestedMaxBytes(url));
    }
    if (action === 'usage' && request.method === 'GET') return this.usage(id, requestedMaxBytes(url));
    if (action === 'purge' && request.method === 'POST') return this.purge(id, request);
    if (action === 'part' && request.method === 'PUT') {
      const hash = url.searchParams.get('hash') ?? '';
      if (!/^[a-f0-9]{64}$/.test(hash)) throw new RelayError('BAD_REQUEST', 'invalid part hash');
      const declared = Number(request.headers.get('content-length') ?? VAULT_CHUNK_BYTES);
      if (!Number.isSafeInteger(declared) || declared < 0 || declared > VAULT_CHUNK_BYTES)
        throw new RelayError('PAYLOAD_TOO_LARGE', 'vault part too large');
      const release = await this.reserve(Math.max(131072, declared) * 2, request.signal);
      try {
        const reader = request.body?.getReader(),
          chunks: Uint8Array[] = [];
        let size = 0;
        if (reader)
          try {
            while (true) {
              const chunk = await reader.read();
              if (chunk.done) break;
              size += chunk.value.length;
              if (size > declared || size > VAULT_CHUNK_BYTES) {
                await reader.cancel();
                throw new RelayError('PAYLOAD_TOO_LARGE', 'vault part too large');
              }
              chunks.push(chunk.value);
            }
          } finally {
            reader.releaseLock();
          }
        const bytes = Buffer.concat(chunks);
        // The part is stored under its own hash, so a mismatch can never land under a key
        // that claims different content.
        if (createHash('sha256').update(bytes).digest('hex') !== hash)
          throw new RelayError('BAD_REQUEST', 'part hash mismatch');
        await this.bucket.put(`vault-v1/${id}/${hash}`, bytes);
        return json({ hash, size: bytes.length });
      } finally {
        release();
      }
    }
    if (action === 'chunk' && request.method === 'POST') {
      const path = url.searchParams.get('path');
      if (!isVaultPath(path)) throw new RelayError('BAD_REQUEST', 'invalid vault path');
      const base = Number(request.headers.get('x-vault-base-revision'));
      if (!request.headers.has('x-vault-base-revision') || !Number.isSafeInteger(base) || base < 0)
        throw new RelayError('BAD_REQUEST', 'base revision required');
      const body = await readJson(request);
      const parts: ContentPart[] = Array.isArray(body.parts) ? body.parts : [];
      const hash = typeof body.hash === 'string' ? body.hash : '',
        size = Number(body.size);
      if (
        !/^[a-f0-9]{64}$/.test(hash) || !Number.isSafeInteger(size) || size < 1 || size > VAULT_FILE_MAX_BYTES
        || !parts.length || parts.length > Math.ceil(VAULT_FILE_MAX_BYTES / VAULT_CHUNK_BYTES)
        || parts.some((part) => !part || !/^[a-f0-9]{64}$/.test(part.hash)
          || !Number.isSafeInteger(part.size) || part.size < 1 || part.size > VAULT_CHUNK_BYTES)
        || parts.reduce((total, part) => total + part.size, 0) !== size
      ) throw new RelayError('BAD_REQUEST', 'invalid chunked content');
      const fileKey = this.fileKey(id, path);
      const previous = await this.metadata(() => this.storage.get<IndexedFile>(fileKey));
      if (previous && !previous.deleted && previous.hash === hash) {
        this.notify(id, previous.revision);
        return json(publicFile(previous, id));
      }
      if ((previous?.revision ?? 0) !== base) throw new RelayError('CONFLICT', 'file changed');
      if (
        !previous &&
        (await this.metadata(async () => (await this.index(id)).byPath.size)) >= VAULT_FILE_LIMIT
      ) throw new RelayError('QUOTA_EXCEEDED', 'vault file count exceeded');
      // Every part is already an immutable content-addressed object. A missing or resized
      // part is refused before anything is recorded; an abandoned upload leaves only
      // unreferenced objects, which the existing release route already reclaims.
      for (const part of parts) {
        const stored = await this.bucket.head(`vault-v1/${id}/${part.hash}`);
        // The client uploaded these parts moments ago; a missing one means it must upload
        // again, which is a conflict to resolve rather than a relay fault.
        if (!stored || stored.size !== part.size) throw new RelayError('CONFLICT', 'part missing');
      }
      return this.commit(id, path, base, { hash, size, parts }, true);
    }
    if (action !== 'file' && action !== 'stat')
      throw new RelayError('NOT_FOUND', 'vault route not found');
    const path = url.searchParams.get('path');
    if (!isVaultPath(path)) throw new RelayError('BAD_REQUEST', 'invalid vault path');
    const fileKey = this.fileKey(id, path);
    if (request.method === 'GET' || (action === 'file' && request.method === 'HEAD')) {
      const current = await this.metadata(() => this.storage.get<IndexedFile>(fileKey));
      if (action === 'stat') {
        if (!current) throw new RelayError('NOT_FOUND', 'file not found');
        return json(publicFile(current, id));
      }
      if (!current || current.deleted) throw new RelayError('NOT_FOUND', 'file not found');
      if (url.searchParams.get('revision') !== String(current.revision))
        throw new RelayError('CONFLICT', 'file changed');
      const encoding = url.searchParams.get('encoding');
      if (encoding === 'base64' && request.method === 'GET') {
        const offset = Number(url.searchParams.get('offset') ?? 0),
          length = Math.min(256 * 1024, current.size - offset);
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > current.size)
          throw new RelayError('BAD_REQUEST', 'invalid offset');
        const bytes = length ? Buffer.from(await this.rangeBytes(id, current, offset, length)) : Buffer.alloc(0);
        return json({
          data: bytes.subarray(0, length).toString('base64'),
          offset,
          next: offset + length,
          size: current.size,
        });
      }
      const contentType = encoding === 'text' && /\.(md|txt|json|ya?ml|csv)$/i.test(path)
        ? 'text/plain; charset=utf-8'
        : 'application/octet-stream';
      const baseHeaders: Record<string, string> = {
        'content-type': contentType,
        'accept-ranges': 'bytes',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        ...(current.hash ? { etag: `"${current.hash}"` } : {}),
      };
      if (request.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: { ...baseHeaders, 'content-length': String(current.size) },
        });
      }
      const rangeHeader = request.headers.get('range');
      if (rangeHeader) {
        const parsed = parseHttpByteRange(rangeHeader, current.size);
        if (parsed === 'unsatisfiable') {
          return new Response(null, {
            status: 416,
            headers: { ...baseHeaders, 'content-range': `bytes */${current.size}` },
          });
        }
        if (parsed) {
          const length = parsed.end - parsed.start + 1;
          return new Response(this.contentRangeStream(id, current, parsed.start, parsed.end), {
            status: 206,
            headers: {
              ...baseHeaders,
              'content-length': String(length),
              'content-range': `bytes ${parsed.start}-${parsed.end}/${current.size}`,
            },
          });
        }
      }
      return new Response(this.contentStream(id, current), {
        headers: {
          ...baseHeaders,
          'content-length': String(current.size),
        },
      });
    }
    if (action !== 'file' || !['PUT', 'DELETE'].includes(request.method))
      throw new RelayError('NOT_FOUND', 'vault method not supported');
    const base = Number(request.headers.get('x-vault-base-revision'));
    if (!request.headers.has('x-vault-base-revision') || !Number.isSafeInteger(base) || base < 0)
      throw new RelayError('BAD_REQUEST', 'base revision required');
    const writing = request.method === 'PUT';
    let bytes: Uint8Array | undefined,
      hash: string | null = null,
      size = 0,
      prepared: IndexSummary | undefined;
    if (writing) {
      // One request still carries the whole body, so it keeps the pre-chunked ceiling;
      // anything larger arrives through `part` + `chunk`.
      const declared = Number(request.headers.get('content-length') ?? VAULT_LEGACY_FILE_MAX_BYTES);
      if (!Number.isSafeInteger(declared) || declared < 0 || declared > VAULT_LEGACY_FILE_MAX_BYTES)
        throw new RelayError('PAYLOAD_TOO_LARGE', 'vault file too large');
      const release = await this.reserve(Math.max(131072, declared) * 2, request.signal);
      try {
        const reader = request.body?.getReader(),
          chunks: Uint8Array[] = [];
        if (reader)
          try {
            while (true) {
              const chunk = await reader.read();
              if (chunk.done) break;
              size += chunk.value.length;
              if (size > declared || size > VAULT_LEGACY_FILE_MAX_BYTES) {
                await reader.cancel();
                throw new RelayError('PAYLOAD_TOO_LARGE', 'vault file too large');
              }
              chunks.push(chunk.value);
            }
          } finally {
            reader.releaseLock();
          }
        bytes = Buffer.concat(chunks);
        chunks.length = 0;
        hash = createHash('sha256').update(bytes).digest('hex');
        if (/\.md$/i.test(path)) prepared = summary(bytes);
        // Immutable upload preparation is independent of the metadata commit queue.
        const previous = await this.metadata(() => this.storage.get<IndexedFile>(fileKey));
        if (previous && !previous.deleted && previous.hash === hash) {
          this.notify(id, previous.revision);
          return json(publicFile(previous, id));
        }
        if ((previous?.revision ?? 0) !== base) throw new RelayError('CONFLICT', 'file changed');
        if (
          !previous &&
          (await this.metadata(async () => (await this.index(id)).byPath.size)) >= VAULT_FILE_LIMIT
        )
          throw new RelayError('QUOTA_EXCEEDED', 'vault file count exceeded');
        await this.bucket.put(`vault-v1/${id}/${hash}`, bytes);
        bytes = undefined;
      } finally {
        release();
      }
    }
    return this.commit(id, path, base, { hash, size, ...(prepared ? { prepared } : {}) }, writing);
  }
}
