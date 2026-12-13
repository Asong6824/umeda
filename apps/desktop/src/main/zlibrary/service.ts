/**
 * Z-Library 业务编排：登录态、搜索、书单、配额、下载并入库。
 *
 * 入口只有两个——书架里的图形界面与 Agent 的 helper 工具——都走这里同一套校验与回执。
 * 没有「手动下载再导入」的路径：下载完成即写入托管资料库，由既有同步传播到其他设备。
 */
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { isVaultId, VAULT_FILE_MAX_BYTES } from '@cindy/device-link';
import { parseAllowedOrigin, ZLIBRARY_DEFAULT_ORIGIN, ZLIBRARY_MIRRORS } from './domains';
import { createZlibraryClient, probeOrigin, ZlibraryError, type ZlibraryBook, type ZlibraryCredentials, type ZlibraryFetch, type ZlibraryProbe } from './client';
import { createZlibrarySessionStore, ZlibrarySessionError } from './session';
import { downloadToFile } from './download';
import { importIntoVault, safeBookName } from './import';
import { managedVaultRoot } from '../vault-sync/managed';
import type { VaultConfiguration, VaultSyncConfiguration } from '../vault-sync/service';

export type ZlibraryRequest =
  | { operation: 'status' }
  | { operation: 'connect'; apply?: boolean }
  | { operation: 'probe'; origins?: string[] }
  | { operation: 'origin'; origin: string }
  | { operation: 'login'; email: string; password: string; origin?: string }
  | { operation: 'logout' }
  | { operation: 'search'; query: string; page?: number; limit?: number; exact?: boolean; yearFrom?: number; yearTo?: number; languages?: string[]; extensions?: string[]; order?: string }
  | { operation: 'feed'; kind: 'recommended' | 'most-popular' | 'saved' | 'downloaded'; page?: number }
  | { operation: 'quota' }
  | { operation: 'download'; id: string; hash: string; vault_id?: string };

const BOOK_FIELDS = (book: ZlibraryBook) => ({
  book_id: book.id, hash: book.hash, title: book.title, author: book.author, year: book.year,
  publisher: book.publisher, language: book.language, format: book.extension, size: book.size,
  isbn: book.isbn, description: book.description,
});

export function createZlibraryService(options: {
  userData: string; baseUrl: string; fetch: ZlibraryFetch; isCurrent: () => boolean; afterImport?: () => void;
}) {
  const store = createZlibrarySessionStore(options.userData);
  const stagingRoot = path.join(options.userData, 'zlibrary', 'staging');
  let downloading = false;
  const current = () => { if (!options.isCurrent()) throw new ZlibraryError('ZLIB_UNAVAILABLE', 'scope changed'); };

  const managedVaults = async (): Promise<VaultConfiguration[]> => {
    let config: VaultSyncConfiguration;
    try { config = JSON.parse(await fs.readFile(path.join(options.userData, 'vault-sync.json'), 'utf8')) as VaultSyncConfiguration; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    if (config.version !== 1 || !Array.isArray(config.vaults)) return [];
    return config.vaults.filter(vault => vault && isVaultId(vault.id) && typeof vault.directory === 'string'
      && vault.managed === true && path.resolve(vault.directory) === managedVaultRoot(options.userData, options.baseUrl, vault.id));
  };
  const session = async () => {
    current();
    const saved = await store.read();
    if (!saved) throw new ZlibraryError('ZLIB_AUTH_REQUIRED');
    return saved;
  };
  const clientFor = (origin: string) => createZlibraryClient(origin, options.fetch);
  const preferredOrigin = async () => (await store.readOrigin()) ?? ZLIBRARY_DEFAULT_ORIGIN;
  /**
   * 全部镜像各测一次（不带凭据、不跟随跳转）。自动挑选要的是「这台机器现在谁最快」，
   * 所以这里不设并发上限：14 个轻量请求一次发完，最坏情况也只是等一次探测时限。
   */
  const probeMirrors = async (): Promise<ZlibraryProbe[]> => await Promise.all([...ZLIBRARY_MIRRORS].map(origin => probeOrigin(origin, options.fetch)));
  const rankedOrigins = (results: ZlibraryProbe[]) => results.filter(item => item.reachable).sort((a, b) => a.ms - b.ms).map(item => item.origin);
  /** 只有「连不上」与「被这个镜像的浏览器验证拦住」才换镜像；账号密码被拒绝绝不换镜像重试。 */
  const mirrorFailure = (error: unknown) => error instanceof ZlibraryError && ['ZLIB_TIMEOUT', 'ZLIB_UNAVAILABLE', 'ZLIB_BOT_PROTECTION'].includes(error.code);

  return {
    async call(request: ZlibraryRequest): Promise<Record<string, unknown>> {
      if (!request || typeof request !== 'object' || typeof request.operation !== 'string') throw new ZlibraryError('ZLIB_INVALID_RESPONSE', 'request');
      if (request.operation === 'status') {
        current();
        const saved = await store.read();
        return { logged_in: !!saved, origin: saved?.origin ?? (await preferredOrigin()), mirrors: [...ZLIBRARY_MIRRORS], library_available: (await managedVaults()).length > 0 };
      }
      if (request.operation === 'connect') {
        current();
        // 镜像不作为常规控件：进界面时由程序挑一个可用且最快的，主人不需要先选地址再测延迟。
        const saved = await store.read();
        const previous = saved?.origin ?? (await preferredOrigin());
        const results = await probeMirrors();
        const fastest = rankedOrigins(results)[0] ?? null;
        if (!fastest) {
          if (request.apply) throw new ZlibraryError('ZLIB_UNAVAILABLE', 'no reachable mirror');
          return { reachable: false, origin: previous, previous, logged_in: !!saved, fastest: null, results };
        }
        if (request.apply) {
          // 换镜像即退出登录：会话绑定镜像，旧凭据不跨镜像复用。
          if (saved && saved.origin !== fastest) await store.clear();
          await store.saveOrigin(fastest);
          return { reachable: true, origin: fastest, previous, logged_in: !!saved && saved.origin === fastest, fastest, switched: previous !== fastest, results };
        }
        // 未登录时才替主人改选镜像；已登录的会话不因一次探测被动摇。
        if (!saved) await store.saveOrigin(fastest);
        const origin = saved?.origin ?? fastest;
        return { reachable: true, origin, previous, logged_in: !!saved, fastest, origin_reachable: results.find(item => item.origin === origin)?.reachable ?? false, results };
      }
      if (request.operation === 'origin') {
        current();
        const origin = parseAllowedOrigin(request.origin);
        if (!origin) throw new ZlibraryError('ZLIB_UNAVAILABLE', 'origin not allowed');
        // 会话绑定在镜像上：换镜像就必须重新登录，旧凭据不跨镜像复用。
        const saved = await store.read();
        if (saved && saved.origin !== origin) await store.clear();
        await store.saveOrigin(origin);
        return { origin, logged_in: !!saved && saved.origin === origin };
      }
      if (request.operation === 'probe') {
        current();
        const requested = Array.isArray(request.origins) && request.origins.length ? request.origins : [...ZLIBRARY_MIRRORS];
        const origins = [...new Set(requested.map(parseAllowedOrigin).filter((origin): origin is string => !!origin))].slice(0, ZLIBRARY_MIRRORS.length);
        if (!origins.length) throw new ZlibraryError('ZLIB_UNAVAILABLE', 'origin not allowed');
        // 用户明确要求测延迟才发起；并发有上限，不带凭据。
        const results: ZlibraryProbe[] = new Array(origins.length);
        let next = 0;
        const worker = async () => { for (;;) { const index = next++; if (index >= origins.length) return; results[index] = await probeOrigin(origins[index], options.fetch); } };
        await Promise.all(Array.from({ length: Math.min(6, origins.length) }, worker));
        return { results };
      }
      if (request.operation === 'login') {
        current();
        const email = request.email?.trim() ?? '', password = request.password ?? '';
        if (!email || email.length > 200 || !password || password.length > 200) throw new ZlibraryError('ZLIB_LOGIN_REJECTED', 'invalid input');
        const preferred = parseAllowedOrigin(request.origin ?? (await store.read())?.origin ?? (await preferredOrigin()));
        if (!preferred) throw new ZlibraryError('ZLIB_UNAVAILABLE', 'origin not allowed');
        // 密码只活在这一次请求里：不落盘、不进日志、不返回给任何调用方。
        const attempt = async (candidate: string) => { const value = await clientFor(candidate).login(email, password); current(); return value; };
        let origin = preferred, credentials: ZlibraryCredentials | null = null;
        try { credentials = await attempt(origin); }
        catch (error) {
          if (!mirrorFailure(error)) throw error;
          // 首选镜像连不上：按实测延迟换下一个可用镜像，最多再试两个。
          for (const candidate of rankedOrigins(await probeMirrors()).filter(item => item !== origin).slice(0, 2)) {
            try { credentials = await attempt(candidate); origin = candidate; break; }
            catch (retryError) { if (!mirrorFailure(retryError)) throw retryError; }
          }
          if (!credentials) throw new ZlibraryError('ZLIB_UNAVAILABLE', 'no reachable mirror');
        }
        await store.save(origin, credentials);
        await store.saveOrigin(origin);
        return { logged_in: true, origin, switched: origin !== preferred };
      }
      if (request.operation === 'logout') { current(); await store.clear(); return { logged_in: false }; }
      if (request.operation === 'search') {
        const saved = await session();
        const query = request.query?.trim() ?? '';
        if (!query || query.length > 300) throw new ZlibraryError('ZLIB_INVALID_RESPONSE', 'query');
        const result = await clientFor(saved.origin).search(saved.credentials, { ...request, query });
        current();
        return { scope: 'zlibrary_search', query, page: result.page, total_pages: result.totalPages, books: result.books.map(BOOK_FIELDS) };
      }
      if (request.operation === 'feed') {
        const saved = await session();
        const result = await clientFor(saved.origin).feed(saved.credentials, request.kind, request.page);
        current();
        return { scope: 'zlibrary_feed', kind: request.kind, page: result.page, total_pages: result.totalPages, books: result.books.map(BOOK_FIELDS) };
      }
      if (request.operation === 'quota') {
        const saved = await session();
        return { scope: 'zlibrary_account', ...(await clientFor(saved.origin).quota(saved.credentials)) };
      }
      if (request.operation !== 'download') throw new ZlibraryError('ZLIB_INVALID_RESPONSE', 'operation');
      if (downloading) throw new ZlibraryError('ZLIB_BUSY');
      const saved = await session();
      const id = request.id ?? '', hash = request.hash ?? '';
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(id) || !/^[A-Za-z0-9._-]{1,128}$/.test(hash)) throw new ZlibraryError('ZLIB_INVALID_RESPONSE', 'book reference');
      const vaults = await managedVaults();
      const vault = request.vault_id ? vaults.find(item => item.id === request.vault_id) : vaults[0];
      if (!vault) throw new ZlibraryError('ZLIB_LIBRARY_UNAVAILABLE');
      downloading = true;
      try {
        const client = clientFor(saved.origin);
        const book = await client.book(saved.credentials, id, hash);
        const url = await client.fileLink(saved.credentials, id, hash);
        await fs.mkdir(stagingRoot, { recursive: true, mode: 0o700 });
        const staging = path.join(stagingRoot, `${randomUUID()}.part`);
        try {
          const downloaded = await downloadToFile({ url, target: staging, credentials: saved.credentials, maxBytes: VAULT_FILE_MAX_BYTES, fetch: options.fetch });
          current();
          const extension = book.extension || (/\.([a-z0-9]{1,10})$/i.exec(new URL(url).pathname)?.[1] ?? '');
          const imported = await importIntoVault({ vaultDirectory: vault.directory, staging, name: safeBookName(book.title, extension), maxBytes: VAULT_FILE_MAX_BYTES });
          options.afterImport?.();
          return {
            status: 'local_saved', sync_status: 'not_confirmed', deduped: imported.deduped,
            vault_id: vault.id, path: imported.path, hash: imported.hash, size: imported.size,
            title: book.title, author: book.author, format: extension.toLowerCase(),
          };
        } finally { await fs.rm(staging, { force: true }).catch(() => undefined); }
      } finally { downloading = false; }
    },
  };
}
export type ZlibraryService = ReturnType<typeof createZlibraryService>;
export { ZlibraryError, ZlibrarySessionError };
