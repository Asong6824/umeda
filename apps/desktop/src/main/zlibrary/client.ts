/**
 * Z-Library EAPI 客户端（主进程）。
 *
 * 移植自 heartleo/zlib（MIT，Copyright (c) 2026 heartleo）的 internal/zlib/eapi*.go：
 * 登录、搜索、书籍详情、下载链接、书单与配额。只发用户明确请求的那一次调用，不预取、
 * 不轮询、不扇出；失败不自动重试。远端返回的书名、简介都是不可信资料，不进指令位置。
 */
import { isAllowedOrigin } from './domains';

export type ZlibraryErrorCode =
  | 'ZLIB_AUTH_REQUIRED' | 'ZLIB_SESSION_EXPIRED' | 'ZLIB_LOGIN_REJECTED'
  | 'ZLIB_BOT_PROTECTION' | 'ZLIB_REJECTED' | 'ZLIB_UNAVAILABLE' | 'ZLIB_INVALID_RESPONSE'
  | 'ZLIB_BUSY' | 'ZLIB_LIBRARY_UNAVAILABLE' | 'ZLIB_TIMEOUT';

export class ZlibraryError extends Error {
  constructor(readonly code: ZlibraryErrorCode, readonly detail = '') { super(code); }
}

export interface ZlibraryCredentials { userId: string; userKey: string }
export interface ZlibraryBook {
  id: string; hash: string; title: string; author: string; year: string; publisher: string;
  language: string; extension: string; size: number; cover: string | null; description: string; isbn: string;
}
export interface ZlibraryPage { books: ZlibraryBook[]; page: number; totalPages: number }
export interface ZlibraryQuota { downloadsToday: number | null; downloadsLimit: number | null; premium: boolean }
export interface ZlibrarySearchOptions {
  query: string; page?: number; limit?: number; exact?: boolean;
  yearFrom?: number; yearTo?: number; languages?: string[]; extensions?: string[]; order?: string;
}
export type ZlibraryFetch = (url: string, init: RequestInit) => Promise<Response>;

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
/** 单次 API 回复上限。真实最大的是书籍列表，远小于此；防的是镜像无限吐数据。 */
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_FIELD = 4000;
const DIAMWALL_TITLE = /<title[^>]*>[^<]*diamwall[^<]*<\/title>/i;
/** 镜像不可达时不能让界面一直转圈：单次调用到点即失败。 */
export const ZLIBRARY_REQUEST_TIMEOUT_MS = 20_000;
/** 延迟测试只判断「通不通」，所以给更短的预算。 */
export const ZLIBRARY_PROBE_TIMEOUT_MS = 8_000;
const MAX_REDIRECTS = 3;

const text = (value: unknown, max = MAX_FIELD): string => {
  if (value === null || value === undefined) return '';
  const raw = typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
  // 远端文本可能夹带控制字符与超长字段；只保留可打印内容并截断。
  return raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
};
const int = (value: unknown): number => {
  const parsed = typeof value === 'number' ? value : Number.parseInt(text(value, 32), 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
};
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {});

function mapBook(value: unknown): ZlibraryBook | null {
  const book = record(value);
  const id = text(book.id, 64), hash = text(book.hash, 128);
  if (!id || !hash || !/^[A-Za-z0-9._-]+$/.test(id) || !/^[A-Za-z0-9._-]+$/.test(hash)) return null;
  const cover = text(book.cover, 600);
  return {
    id, hash,
    title: text(book.title, 400) || '（无标题）',
    author: text(book.author, 400),
    year: text(book.year, 16),
    publisher: text(book.publisher, 200),
    language: text(book.language, 40),
    extension: text(book.extension, 16).toLowerCase(),
    size: int(book.filesize) || int(book.filesizeString),
    cover: /^https:\/\//i.test(cover) ? cover : null,
    description: text(book.description, 1200),
    isbn: text(book.isbn13 ?? book.isbn ?? book.isbn10, 32),
  };
}

async function readBody(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > MAX_RESPONSE_BYTES) { await reader.cancel(); throw new ZlibraryError('ZLIB_INVALID_RESPONSE', 'response too large'); }
      chunks.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * 一次 EAPI 调用：凭据只发往白名单镜像，任何失败都归一成 ZlibraryError。
 *
 * 镜像更替频繁，常用 301／307 把 API 挪到另一个域名：白名单内的跳转逐跳跟随，
 * 白名单外的一律拒绝（账号凭据不出白名单这条边界不因「跟跳转」而放松）。
 */
async function eapi(
  origin: string, fetch: ZlibraryFetch, credentials: ZlibraryCredentials | null,
  method: 'GET' | 'POST', path: string, form?: URLSearchParams, timeoutMs = ZLIBRARY_REQUEST_TIMEOUT_MS,
): Promise<Record<string, unknown>> {
  let url = new URL(`${origin}${path}`);
  if (method === 'GET' && form) url.search = form.toString();
  let requestMethod: 'GET' | 'POST' = method;
  let requestBody = method === 'POST' ? (form ?? new URLSearchParams()).toString() : undefined;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isAllowedOrigin(url)) throw new ZlibraryError('ZLIB_UNAVAILABLE', 'origin not allowed');
    const headers: Record<string, string> = { accept: 'application/json', source: 'android', 'user-agent': USER_AGENT };
    if (requestMethod === 'POST') headers['content-type'] = 'application/x-www-form-urlencoded';
    if (credentials) {
      headers['remix-userid'] = credentials.userId;
      headers['remix-userkey'] = credentials.userKey;
      headers.cookie = `remix_userid=${credentials.userId}; remix_userkey=${credentials.userKey}`;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response, body: string;
    try {
      response = await fetch(url.toString(), { method: requestMethod, headers, redirect: 'manual', signal: controller.signal, ...(requestBody === undefined ? {} : { body: requestBody }) });
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel().catch(() => undefined);
        if (hop === MAX_REDIRECTS) throw new ZlibraryError('ZLIB_UNAVAILABLE', 'too many redirects');
        url = new URL(location, url);
        // 301／302／303 按 HTTP 语义改写为 GET；307／308 保留方法与表单。
        if (response.status !== 307 && response.status !== 308) { requestMethod = 'GET'; requestBody = undefined; }
        continue;
      }
      body = await readBody(response).catch(() => { throw new ZlibraryError('ZLIB_INVALID_RESPONSE', 'unreadable body'); });
    } catch (error) {
      if (error instanceof ZlibraryError) throw error;
      throw new ZlibraryError(controller.signal.aborted ? 'ZLIB_TIMEOUT' : 'ZLIB_UNAVAILABLE', 'network');
    } finally { clearTimeout(timer); }
    return parseEapiResponse(response, body, credentials, path);
  }
  throw new ZlibraryError('ZLIB_UNAVAILABLE', 'too many redirects');
}

function parseEapiResponse(response: Response, body: string, credentials: ZlibraryCredentials | null, path: string): Record<string, unknown> {
  const type = response.headers.get('content-type') ?? '';
  // DiamWall 拦截页可能带着正常状态码返回；513/517 或带 diamwall 标题的 HTML 即被拦截。
  if (response.status === 513 || response.status === 517 || (/html/i.test(type) && DIAMWALL_TITLE.test(body))) {
    throw new ZlibraryError('ZLIB_BOT_PROTECTION');
  }
  let payload: unknown;
  try { payload = JSON.parse(body); } catch { throw new ZlibraryError('ZLIB_INVALID_RESPONSE', `http ${response.status}`); }
  const result = record(payload);
  if (int(result.success) !== 1) {
    const error = text(result.error, 200);
    // 被吊销或过期的会话在每个已登录接口上都回同一句 envelope，需要与普通拒绝区分。
    if (credentials && path !== '/eapi/user/login' && ['invalid credentials', 'please login'].includes(error.toLowerCase())) {
      throw new ZlibraryError('ZLIB_SESSION_EXPIRED');
    }
    throw new ZlibraryError(path === '/eapi/user/login' ? 'ZLIB_LOGIN_REJECTED' : 'ZLIB_REJECTED', error);
  }
  return result;
}

export interface ZlibraryProbe { origin: string; reachable: boolean; ms: number; detail: string }

/**
 * 测一次镜像是否可达与往返耗时。不带任何凭据、不跟随跳转：只回答「这台机器现在连不连得上」。
 */
export async function probeOrigin(origin: string, fetch: ZlibraryFetch, timeoutMs = ZLIBRARY_PROBE_TIMEOUT_MS): Promise<ZlibraryProbe> {
  const url = new URL(`${origin}/eapi/user/login`);
  if (!isAllowedOrigin(url)) return { origin, reachable: false, ms: 0, detail: 'origin not allowed' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  try {
    const response = await fetch(url.toString(), { method: 'GET', headers: { accept: 'application/json', source: 'android', 'user-agent': USER_AGENT }, redirect: 'manual', signal: controller.signal });
    await response.body?.cancel().catch(() => undefined);
    return { origin, reachable: true, ms: Date.now() - started, detail: response.status >= 300 && response.status < 400 ? 'redirect' : `http ${response.status}` };
  } catch {
    return { origin, reachable: false, ms: Date.now() - started, detail: controller.signal.aborted ? 'timeout' : 'network' };
  } finally { clearTimeout(timer); }
}

function page(result: Record<string, unknown>, fallbackPage: number): ZlibraryPage {
  const books = (Array.isArray(result.books) ? result.books : []).map(mapBook).filter((book): book is ZlibraryBook => !!book).slice(0, 100);
  const pagination = record(result.pagination);
  return { books, page: int(pagination.current) || fallbackPage, totalPages: int(pagination.total_pages) };
}

export function createZlibraryClient(origin: string, fetch: ZlibraryFetch, options: { timeoutMs?: number } = {}) {
  const call = (credentials: ZlibraryCredentials | null, method: 'GET' | 'POST', path: string, form?: URLSearchParams) =>
    eapi(origin, fetch, credentials, method, path, form, options.timeoutMs ?? ZLIBRARY_REQUEST_TIMEOUT_MS);
  const requireCredentials = (credentials: ZlibraryCredentials | null): ZlibraryCredentials => {
    if (!credentials) throw new ZlibraryError('ZLIB_AUTH_REQUIRED');
    return credentials;
  };
  return {
    async login(email: string, password: string): Promise<ZlibraryCredentials> {
      const result = await call(null, 'POST', '/eapi/user/login', new URLSearchParams({ email, password }));
      const user = record(result.user);
      const userId = text(user.id, 64), userKey = text(user.remix_userkey ?? user.remix_user_key, 256);
      if (!userId || !userKey) throw new ZlibraryError('ZLIB_LOGIN_REJECTED', 'missing credentials');
      return { userId, userKey };
    },
    async search(credentials: ZlibraryCredentials | null, options: ZlibrarySearchOptions): Promise<ZlibraryPage> {
      const pageNumber = Math.min(Math.max(options.page ?? 1, 1), 500), limit = Math.min(Math.max(options.limit ?? 20, 1), 50);
      const form = new URLSearchParams({ message: options.query, page: String(pageNumber), limit: String(limit) });
      if (options.exact) form.set('e', '1');
      if (options.yearFrom) form.set('yearFrom', String(options.yearFrom));
      if (options.yearTo) form.set('yearTo', String(options.yearTo));
      for (const language of (options.languages ?? []).slice(0, 10)) form.append('languages[]', language.toLowerCase());
      for (const extension of (options.extensions ?? []).slice(0, 12)) form.append('extensions[]', extension.toLowerCase());
      if (options.order) form.set('order', options.order);
      return page(await call(requireCredentials(credentials), 'POST', '/eapi/book/search', form), pageNumber);
    },
    async book(credentials: ZlibraryCredentials | null, id: string, hash: string): Promise<ZlibraryBook> {
      const result = await call(requireCredentials(credentials), 'GET', `/eapi/book/${encodeURIComponent(id)}/${encodeURIComponent(hash)}`);
      const book = mapBook({ id, hash, ...record(result.book) });
      if (!book) throw new ZlibraryError('ZLIB_INVALID_RESPONSE', 'book');
      return book;
    },
    /** 解析真实下载链接；只接受镜像自身 origin 上的 /eapi/book/{id}/{hash}/file。 */
    async fileLink(credentials: ZlibraryCredentials | null, id: string, hash: string): Promise<string> {
      const result = await call(requireCredentials(credentials), 'GET', `/eapi/book/${encodeURIComponent(id)}/${encodeURIComponent(hash)}/file`);
      const link = text(record(result.file).downloadLink ?? result.downloadLink ?? result.url ?? result.link, 2000);
      if (!link) throw new ZlibraryError('ZLIB_INVALID_RESPONSE', 'no download link');
      const resolved = new URL(link, origin);
      if (resolved.protocol !== 'https:') throw new ZlibraryError('ZLIB_INVALID_RESPONSE', 'insecure download link');
      return resolved.toString();
    },
    async feed(credentials: ZlibraryCredentials | null, kind: 'recommended' | 'most-popular' | 'saved' | 'downloaded', requested = 1): Promise<ZlibraryPage> {
      const pageNumber = Math.min(Math.max(requested, 1), 500);
      const path = kind === 'recommended' ? '/eapi/user/book/recommended' : kind === 'most-popular' ? '/eapi/book/most-popular'
        : kind === 'saved' ? '/eapi/user/book/saved' : '/eapi/user/book/downloaded';
      const paged = kind === 'saved' || kind === 'downloaded';
      return page(await call(requireCredentials(credentials), 'GET', path, paged ? new URLSearchParams({ page: String(pageNumber), limit: '50' }) : undefined), pageNumber);
    },
    /** 只回配额，不回邮箱等账号身份信息。 */
    async quota(credentials: ZlibraryCredentials | null): Promise<ZlibraryQuota> {
      const user = record(record(await call(requireCredentials(credentials), 'GET', '/eapi/user/profile')).user);
      const today = user.downloads_today ?? user.dailyDownloadsCount, limit = user.downloads_limit ?? user.dailyDownloadLimit;
      return {
        downloadsToday: user.downloads_today === undefined && user.dailyDownloadsCount === undefined ? null : int(today),
        downloadsLimit: user.downloads_limit === undefined && user.dailyDownloadLimit === undefined ? null : int(limit),
        premium: int(user.isPremium) === 1 || user.isPremium === true,
      };
    },
  };
}
export type ZlibraryClient = ReturnType<typeof createZlibraryClient>;
