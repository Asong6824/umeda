import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { LibraryService } from '@cindy/kos-workbench/library/service';
import { dispatchLibrary, runLibrary } from '@cindy/kos-workbench/library/rpc';
import { createLibraryStorage, LIBRARY_SCHEMA_2, LIBRARY_SCHEMA_3, contentHash, type Statement } from '@cindy/kos-workbench/library/storage';
import type { LibrarySqlService } from '../cindy-brain/librarySqlService';

/** Personal Umeda: one owner and one developer-maintained relay. */
export interface KosLibraryDeps {
  /** `userData/kos-library`. Never inside a Vault or the repository. */
  root: string;
  /** Relay origin from the app configuration. */
  baseUrl: string;
  sql: Pick<LibrarySqlService, 'open' | 'exec' | 'batch' | 'migrate'>;
  fetch(url: string, init: { method: string; headers?: Record<string, string>; body?: string; signal: AbortSignal }): Promise<{ status: number; text(): Promise<string> }>;
  /** Existing KOS plugin Library database. Read only; copied once, never modified. */
  pluginDatabase: string | null;
  copySqlite(from: string, to: string): Promise<void>;
  active(): boolean;
  /** Optional, bounded read from the current relay's managed mirror; no arbitrary disk paths. */
  readLocalBinaryPart?(vaultId: string, file: { path: string; size: number }, offset: number): Promise<string | null>;
}
export interface KosLibraryMeta { version: 1; relay: string; createdAt: number; migratedFrom: { path: string; at: number } | null }
export class KosLibraryError extends Error {}

const SCHEMA = [
  { toVersion: 1, sql: ['CREATE TABLE IF NOT EXISTS library_values (key TEXT PRIMARY KEY, value TEXT)'] },
  { toVersion: 2, sql: LIBRARY_SCHEMA_2 },
  { toVersion: 3, sql: LIBRARY_SCHEMA_3 },
];
const REPLY_MAX_CHARS = 8 * 1024 * 1024;
const exists = (file: string) => fs.access(file).then(() => true, () => false);

async function writeAtomic(file: string, content: string | Uint8Array) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try { await fs.writeFile(temporary, content, { mode: 0o600 }); await fs.rename(temporary, file); }
  finally { await fs.rm(temporary, { force: true }); }
}

/**
 * The plugin and native hosts use the same schema and the `relay:<origin>` scope, so a
 * whole-database copy carries drafts, outbox, moves and book indexes unchanged.
 * The database is only published together with meta.json; a copy without meta is redone.
 */
async function prepare(deps: KosLibraryDeps): Promise<{ database: string; meta: KosLibraryMeta }> {
  await fs.mkdir(path.join(deps.root, 'content'), { recursive: true });
  const database = path.join(deps.root, 'library.sqlite'), metaFile = path.join(deps.root, 'meta.json');
  let meta: KosLibraryMeta | null = null;
  try { meta = JSON.parse(await fs.readFile(metaFile, 'utf8')) as KosLibraryMeta; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new KosLibraryError('KOS_LIBRARY_META_UNREADABLE'); }
  if (meta) {
    if (meta.version !== 1 || typeof meta.relay !== 'string') throw new KosLibraryError('KOS_LIBRARY_META_UNREADABLE');
    // Changing the relay is a redeploy. Never mix another backend's cache or pending edits.
    if (meta.relay !== deps.baseUrl) throw new KosLibraryError('KOS_LIBRARY_RELAY_MISMATCH');
    return { database, meta };
  }
  for (const suffix of ['', '-wal', '-shm']) await fs.rm(database + suffix, { force: true });
  let migratedFrom: KosLibraryMeta['migratedFrom'] = null;
  if (deps.pluginDatabase && await exists(deps.pluginDatabase)) {
    const temporary = `${database}.${randomUUID()}.tmp`;
    try {
      await deps.copySqlite(deps.pluginDatabase, temporary);
      await fs.rename(temporary, database);
    } finally { await fs.rm(temporary, { force: true }); }
    const pluginContent = path.join(path.dirname(deps.pluginDatabase), 'content');
    for (const name of await fs.readdir(pluginContent).catch(() => [] as string[])) {
      if (!/^[a-f0-9]{64}$/.test(name)) continue;
      const bytes = await fs.readFile(path.join(pluginContent, name));
      if (contentHash(bytes) === name && !await exists(path.join(deps.root, 'content', name))) await writeAtomic(path.join(deps.root, 'content', name), bytes);
    }
    migratedFrom = { path: deps.pluginDatabase, at: Date.now() };
  }
  meta = { version: 1, relay: deps.baseUrl, createdAt: Date.now(), migratedFrom };
  await deps.sql.open(database).then(check);
  await deps.sql.migrate(database, 3, SCHEMA).then(check);
  await writeAtomic(metaFile, JSON.stringify(meta));
  return { database, meta };
}
function check<T extends { ok: boolean }>(result: T): T {
  if (!result.ok) throw new KosLibraryError(`KOS_LIBRARY_STORAGE:${(result as { code?: string }).code ?? 'DB_ERROR'}`);
  return result;
}

export async function createKosLibrary(deps: KosLibraryDeps) {
  const { database, meta } = await prepare(deps);
  await deps.sql.open(database).then(check);
  await deps.sql.migrate(database, 3, SCHEMA).then(check);
  let alive = true;
  const valid = () => alive && deps.active();
  const controllers = new Set<AbortController>();
  const blob = (hash: string) => {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new KosLibraryError('INVALID_LIBRARY_CONTENT_HASH');
    return path.join(deps.root, 'content', hash);
  };
  // The plugin wrote every row under scope 'plugin'; keep it so copied rows stay readable.
  const storage = createLibraryStorage('plugin', {
    async rows<T>(sql: string, params: Statement['params'] = []) {
      const result = check(await deps.sql.exec(database, sql, params)) as { rows?: unknown[] };
      return (result.rows ?? []) as T[];
    },
    async batch(statements, current) {
      if (!valid() || !current()) throw new KosLibraryError('KOS_LIBRARY_STOPPED');
      check(await deps.sql.batch(database, statements));
    },
    async legacy(key) {
      const rows = (check(await deps.sql.exec(database, 'SELECT value FROM library_values WHERE key=?', [key])) as { rows?: Array<{ value: string | null }> }).rows ?? [];
      return rows.length ? rows[0].value : null;
    },
    async readBlob(hash) {
      try { return new Uint8Array(await fs.readFile(blob(hash))); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
    },
    async writeBlob(hash, bytes) {
      if (!valid()) throw new KosLibraryError('KOS_LIBRARY_STOPPED');
      const target = blob(hash);
      if (await exists(target)) {
        if (contentHash(new Uint8Array(await fs.readFile(target))) !== hash) throw new KosLibraryError('LIBRARY_CONTENT_CORRUPT');
        return;
      }
      const temporary = `${target}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(temporary, bytes);
        if (contentHash(new Uint8Array(await fs.readFile(temporary))) !== hash) throw new KosLibraryError('LIBRARY_CONTENT_WRITE_FAILED');
        await fs.rename(temporary, target);
      } finally { await fs.rm(temporary, { force: true }); }
    },
    async deleteBlob(hash) {
      if (!valid()) throw new KosLibraryError('KOS_LIBRARY_STOPPED');
      await fs.rm(blob(hash), { force: true });
    },
  });
  const namespace = `relay:${deps.baseUrl}`;
  const service = new LibraryService({ async call<T>(operation: string, raw?: unknown): Promise<T> {
    if (!valid()) throw new KosLibraryError('KOS_LIBRARY_STOPPED');
    const payload = (raw ?? {}) as Record<string, any>;
    if (operation === 'info') return { namespace, atomic: true, contentSearch: true, indexedTexts: true, storageReport: true, localBinary: !!deps.readLocalBinaryPart } as T;
    if (operation === 'get') return await storage.get(payload.key) as T;
    if (operation === 'set') { await storage.set(payload.key, payload.value); return undefined as T; }
    if (operation === 'remove') { await storage.set(payload.key, null); return undefined as T; }
    if (operation === 'commit') { await storage.commit(payload.entries, valid); return undefined as T; }
    if (operation === 'storageReport') return await storage.report(payload.namespace, payload.pinnedKeys) as T;
    if (operation === 'cleanupStorage') return await storage.cleanup(payload.namespace, payload.pinnedKeys) as T;
    if (operation === 'contentSearch') return await storage.search(payload.keys, payload.query) as T;
    if (operation === 'readIndexedTexts') return await storage.readTexts(payload.keys) as T;
    if (operation === 'localBinaryPart') {
      try {
        const data = await deps.readLocalBinaryPart?.(payload.vaultId, payload.file, payload.offset);
        return (valid() ? data ?? null : null) as T;
      } catch { return null as T; } // Missing/unsafe files must not expose disk paths or trigger downloads.
    }
    if (operation !== 'http' || typeof payload.path !== 'string' || !/^\/api\/vaults(?:[/?]|$)/.test(payload.path) || payload.path.includes('..'))
      throw new KosLibraryError('INVALID_LIBRARY_REQUEST');
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 90_000);
    controllers.add(controller);
    try {
      const response = await deps.fetch(deps.baseUrl + payload.path, { method: payload.method ?? 'GET', headers: payload.headers, body: payload.body, signal: controller.signal });
      const body = await response.text();
      if (!valid()) throw new KosLibraryError('KOS_LIBRARY_STOPPED');
      if (body.length > REPLY_MAX_CHARS) throw new KosLibraryError('LIBRARY_REPLY_TOO_LARGE');
      return { status: response.status, body } as T;
    } finally { clearTimeout(timer); controllers.delete(controller); }
  } });
  const runner = runLibrary(service, valid);
  void runner.wake();
  return {
    meta, service,
    async call(input: unknown) {
      if (!valid()) throw new KosLibraryError('KOS_LIBRARY_STOPPED');
      return dispatchLibrary(service, input);
    },
    wake: runner.wake,
    stop() { alive = false; for (const controller of controllers) controller.abort(); runner.stop(); },
  };
}
export type KosLibrary = Awaited<ReturnType<typeof createKosLibrary>>;
