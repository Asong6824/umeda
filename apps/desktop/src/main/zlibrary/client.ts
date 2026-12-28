/**
 * Z-Library EAPI 客户端（主进程）。
 *
 * 移植自 heartleo/zlib（MIT，Copyright (c) 2026 heartleo）的 internal/zlib/eapi*.go 与
 * domain_probe.go：登录、搜索、书籍详情、下载链接、书单、配额与 `/eapi/info/domains` 健康探测。
 * 只在明确请求时联网，不预取、不轮询；远端返回的书名、简介都是不可信资料，不进指令位置。
 */
import {
  isAllowedForCredentials,
  isAllowedOrigin,
  parseDomainListContent,
  parseManifestUrl,
  parseMirrorOrigin,
  type ZlibraryDomainPolicy,
} from './domains';

export type ZlibraryErrorCode =
  | 'ZLIB_AUTH_REQUIRED' | 'ZLIB_SESSION_EXPIRED' | 'ZLIB_LOGIN_REJECTED'
  | 'ZLIB_BOT_PROTECTION' | 'ZLIB_REJECTED' | 'ZLIB_UNAVAILABLE' | 'ZLIB_INVALID_RESPONSE'
  | 'ZLIB_BUSY' | 'ZLIB_LIBRARY_UNAVAILABLE' | 'ZLIB_TIMEOUT'
  | 'ZLIB_INVALID_MIRROR' | 'ZLIB_MIRROR_ALREADY_BUILTIN' | 'ZLIB_MIRROR_UNVERIFIED'
  | 'ZLIB_INVALID_PROXY' | 'ZLIB_INVALID_MANIFEST' | 'ZLIB_MANIFEST_FAILED';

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
const MAX_PROBE_BYTES = 64 * 1024;
const MAX_MANIFEST_BYTES = 512 * 1024;
const MAX_FIELD = 4000;
const DIAMWALL_TITLE = /<title[^>]*>[^<]*diamwall[^<]*<\/title>/i;
const CHALLENGE_TOKEN = /'([0-9A-Fa-f]{40})','c_token=/;
/** 镜像不可达时不能让界面一直转圈：单次调用到点即失败。 */
export const ZLIBRARY_REQUEST_TIMEOUT_MS = 20_000;
/** 健康探测只判断「通不通、是不是真 EAPI」，所以给更短的预算。 */
export const ZLIBRARY_PROBE_TIMEOUT_MS = 8_000;
export const ZLIBRARY_MANIFEST_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
const EAPI_DOMAINS_INFO_PATH = '/eapi/info/domains';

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

function isHtmlType(contentType: string): boolean {
  const clean = contentType.trim().toLowerCase();
  if (!clean) return true;
  const media = clean.split(';', 1)[0].trim();
  return media === 'text/html' || media === 'application/xhtml+xml';
}

function isChallengeBody(body: string): boolean {
  return body.length < 20_000 && CHALLENGE_TOKEN.test(body);
}

function hasDiamWallCookie(headers: Headers): boolean {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  const list = typeof withGetSetCookie.getSetCookie === 'function'
    ? withGetSetCookie.getSetCookie()
    : [headers.get('set-cookie') ?? ''];
  return list.some(value => value.toLowerCase().includes('__diamwall'));
}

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

async function readBody(response: Response, maxBytes = MAX_RESPONSE_BYTES): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > maxBytes) { await reader.cancel(); throw new ZlibraryError('ZLIB_INVALID_RESPONSE', 'response too large'); }
      chunks.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * 一次 EAPI 调用：凭据只发往受信任镜像，任何失败都归一成 ZlibraryError。
 *
 * 内置官方镜像允许在内置后缀内跟随 301／302／303／307／308 跳转；自定义与远端清单镜像
 * 只允许同精确 host 跳转，绝不把账号凭据跨站转发给其他域名。
 */
async function eapi(
  origin: string, fetch: ZlibraryFetch, credentials: ZlibraryCredentials | null,
  method: 'GET' | 'POST', path: string, form?: URLSearchParams,
  timeoutMs = ZLIBRARY_REQUEST_TIMEOUT_MS, policy?: ZlibraryDomainPolicy,
): Promise<Record<string, unknown>> {
  let url = new URL(`${origin}${path}`);
  if (method === 'GET' && form) url.search = form.toString();
  let requestMethod: 'GET' | 'POST' = method;
  let requestBody = method === 'POST' ? (form ?? new URLSearchParams()).toString() : undefined;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isAllowedForCredentials(url, origin, policy)) throw new ZlibraryError('ZLIB_UNAVAILABLE', 'origin not allowed');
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
      body = await readBody(response).catch((error) => {
        if (error instanceof ZlibraryError) throw error;
        throw new ZlibraryError(controller.signal.aborted ? 'ZLIB_TIMEOUT' : 'ZLIB_INVALID_RESPONSE', 'unreadable body');
      });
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
  // DiamWall 拦截页或浏览器 JS 挑战可能带着 200/513/517 返回。
  if (response.status === 513 || response.status === 517
    || (isHtmlType(type) && (DIAMWALL_TITLE.test(body) || isChallengeBody(body)))) {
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

export type ZlibraryProbeStatus =
  | 'healthy'
  | 'diamwall'
  | 'challenged'
  | 'redirect_loop'
  | 'redirect_outside'
  | 'http_error'
  | 'invalid_eapi'
  | 'timeout'
  | 'network'
  | 'not_allowed';

export interface ZlibraryProbe {
  origin: string;
  /** 跟随白名单内重定向后实际服务的 origin（若未发生跨 host 重定向则与 origin 相同）。 */
  finalOrigin?: string;
  reachable: boolean;
  status: ZlibraryProbeStatus;
  ms: number;
  detail: string;
  httpStatus?: number;
  /** 从健康响应 `/eapi/info/domains` 中提取的官方宣称域名列表（供候选发现用）。 */
  advertisedDomains?: string[];
}

export interface ProbeOriginOptions {
  timeoutMs?: number;
  policy?: ZlibraryDomainPolicy;
  /** 仅允许当前精确 host 响应（验证自定义镜像或未信任候选时开启，不跟随跨 host 重定向）。 */
  exactHostOnly?: boolean;
}

function extractAdvertisedDomains(domains: unknown[]): string[] {
  const out: string[] = [];
  for (const item of domains) {
    const raw = typeof item === 'string' ? item : record(item).domain;
    const normalized = parseMirrorOrigin(raw);
    if (normalized && !out.includes(normalized)) out.push(normalized);
    if (out.length >= 32) break;
  }
  return out;
}

/**
 * 探测单个镜像是否真实可用（移植自 heartleo/zlib `domain_probe.go`）：
 * 无凭据请求 `GET /eapi/info/domains`，手动跟随最多 3 跳白名单内重定向，
 * 识别 DiamWall（513/517/自跳转循环）、HTML 挑战页与外站跳转，
 * 仅当返回 200 且 JSON 满足 `{ success: 1, domains: [...] }` 时才判定 `reachable: true`。
 */
export async function probeOrigin(
  origin: string,
  fetch: ZlibraryFetch,
  timeoutOrOptions: number | ProbeOriginOptions = ZLIBRARY_PROBE_TIMEOUT_MS,
): Promise<ZlibraryProbe> {
  const opts: ProbeOriginOptions = typeof timeoutOrOptions === 'number'
    ? { timeoutMs: timeoutOrOptions }
    : timeoutOrOptions;
  const timeoutMs = opts.timeoutMs ?? ZLIBRARY_PROBE_TIMEOUT_MS;
  const normalizedOrigin = parseMirrorOrigin(origin);
  if (!normalizedOrigin) {
    return { origin, reachable: false, status: 'not_allowed', ms: 0, detail: 'origin not allowed' };
  }
  let current = new URL(`${normalizedOrigin}${EAPI_DOMAINS_INFO_PATH}`);
  if (!opts.exactHostOnly && !isAllowedOrigin(current, opts.policy)) {
    return { origin: normalizedOrigin, reachable: false, status: 'not_allowed', ms: 0, detail: 'origin not allowed' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  const elapsed = () => Date.now() - started;
  const seen = new Set<string>();
  let sawDiamWallCookie = false;

  const blockedOrLoop = (detail: string, httpStatus?: number): ZlibraryProbe =>
    sawDiamWallCookie
      ? { origin: normalizedOrigin, reachable: false, status: 'diamwall', ms: elapsed(), detail: 'diamwall redirect loop', httpStatus }
      : { origin: normalizedOrigin, reachable: false, status: 'redirect_loop', ms: elapsed(), detail, httpStatus };

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const currentHref = current.toString();
      if (seen.has(currentHref)) return blockedOrLoop('redirect loop');
      seen.add(currentHref);

      const response = await fetch(currentHref, {
        method: 'GET',
        headers: { accept: 'application/json', source: 'android', 'user-agent': USER_AGENT },
        redirect: 'manual',
        signal: controller.signal,
      });
      if (hasDiamWallCookie(response.headers)) sawDiamWallCookie = true;

      if (response.status === 513 || response.status === 517) {
        await response.body?.cancel().catch(() => undefined);
        return {
          origin: normalizedOrigin,
          reachable: false,
          status: 'diamwall',
          ms: elapsed(),
          detail: `http ${response.status}`,
          httpStatus: response.status,
        };
      }

      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel().catch(() => undefined);
        if (hop === MAX_REDIRECTS) return blockedOrLoop('too many redirects', response.status);
        let next: URL;
        try { next = new URL(location, current); } catch {
          return { origin: normalizedOrigin, reachable: false, status: 'http_error', ms: elapsed(), detail: `http ${response.status}`, httpStatus: response.status };
        }
        if (next.protocol !== 'https:' || next.username || next.password || next.port) {
          return { origin: normalizedOrigin, reachable: false, status: 'redirect_outside', ms: elapsed(), detail: 'insecure redirect', httpStatus: response.status };
        }
        const nextOrigin = `https://${next.hostname.toLowerCase().replace(/\.$/, '')}`;
        if (opts.exactHostOnly && nextOrigin !== normalizedOrigin) {
          return {
            origin: normalizedOrigin,
            finalOrigin: nextOrigin,
            reachable: false,
            status: 'redirect_outside',
            ms: elapsed(),
            detail: `redirects to ${nextOrigin}`,
            httpStatus: response.status,
          };
        }
        if (!opts.exactHostOnly && !isAllowedOrigin(next, opts.policy)) {
          return {
            origin: normalizedOrigin,
            finalOrigin: nextOrigin,
            reachable: false,
            status: 'redirect_outside',
            ms: elapsed(),
            detail: `redirects to ${nextOrigin}`,
            httpStatus: response.status,
          };
        }
        current = next;
        continue;
      }

      const body = await readBody(response, MAX_PROBE_BYTES).catch(() => '');
      const contentType = response.headers.get('content-type') ?? '';
      if (isHtmlType(contentType)) {
        if (DIAMWALL_TITLE.test(body)) {
          return { origin: normalizedOrigin, reachable: false, status: 'diamwall', ms: elapsed(), detail: 'diamwall challenge', httpStatus: response.status };
        }
        if (isChallengeBody(body)) {
          return { origin: normalizedOrigin, reachable: false, status: 'challenged', ms: elapsed(), detail: 'html challenge', httpStatus: response.status };
        }
      }

      if (response.status < 200 || response.status >= 300) {
        return {
          origin: normalizedOrigin,
          reachable: false,
          status: 'http_error',
          ms: elapsed(),
          detail: `http ${response.status}`,
          httpStatus: response.status,
        };
      }

      let parsed: unknown;
      try { parsed = JSON.parse(body); } catch {
        return {
          origin: normalizedOrigin,
          reachable: false,
          status: 'invalid_eapi',
          ms: elapsed(),
          detail: 'non-json response',
          httpStatus: response.status,
        };
      }
      const envelope = record(parsed);
      if (int(envelope.success) !== 1 || !Array.isArray(envelope.domains)) {
        return {
          origin: normalizedOrigin,
          reachable: false,
          status: 'invalid_eapi',
          ms: elapsed(),
          detail: 'not zlibrary eapi',
          httpStatus: response.status,
        };
      }

      const finalOrigin = `https://${current.hostname.toLowerCase().replace(/\.$/, '')}`;
      return {
        origin: normalizedOrigin,
        finalOrigin,
        reachable: true,
        status: 'healthy',
        ms: elapsed(),
        detail: finalOrigin !== normalizedOrigin ? `via ${finalOrigin}` : 'ok',
        httpStatus: response.status,
        advertisedDomains: extractAdvertisedDomains(envelope.domains),
      };
    }
    return blockedOrLoop('too many redirects');
  } catch {
    return {
      origin: normalizedOrigin,
      reachable: false,
      status: controller.signal.aborted ? 'timeout' : 'network',
      ms: elapsed(),
      detail: controller.signal.aborted ? 'timeout' : 'network',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 验证待添加的自定义镜像或候选域名：无凭据请求其 `/eapi/info/domains`，
 * 必须由该精确 host 直接返回有效 EAPI JSON，不接受跨站跳转。
 */
export async function verifyMirrorOrigin(
  rawOrigin: string,
  fetch: ZlibraryFetch,
  timeoutMs = ZLIBRARY_PROBE_TIMEOUT_MS,
): Promise<ZlibraryProbe> {
  const origin = parseMirrorOrigin(rawOrigin);
  if (!origin) throw new ZlibraryError('ZLIB_INVALID_MIRROR');
  const probe = await probeOrigin(origin, fetch, { timeoutMs, exactHostOnly: true });
  if (!probe.reachable) throw new ZlibraryError('ZLIB_MIRROR_UNVERIFIED', probe.detail);
  return probe;
}

/**
 * 无凭据拉取远端域名清单（支持 JSON 清单或 heartleo/zlib 的 `domain_policy.go`）。
 */
export async function fetchRemoteDomainList(
  rawUrl: string,
  fetch: ZlibraryFetch,
  timeoutMs = ZLIBRARY_MANIFEST_TIMEOUT_MS,
): Promise<string[]> {
  let current = parseManifestUrl(rawUrl);
  if (!current) throw new ZlibraryError('ZLIB_INVALID_MANIFEST');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await fetch(current, {
        method: 'GET',
        headers: { accept: 'application/json, text/plain, */*', 'user-agent': USER_AGENT },
        redirect: 'manual',
        signal: controller.signal,
      });
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel().catch(() => undefined);
        if (hop === MAX_REDIRECTS) throw new ZlibraryError('ZLIB_MANIFEST_FAILED', 'too many redirects');
        const next = parseManifestUrl(new URL(location, current).toString());
        if (!next) throw new ZlibraryError('ZLIB_MANIFEST_FAILED', 'invalid redirect');
        current = next;
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        await response.body?.cancel().catch(() => undefined);
        throw new ZlibraryError('ZLIB_MANIFEST_FAILED', `http ${response.status}`);
      }
      const body = await readBody(response, MAX_MANIFEST_BYTES);
      const domains = parseDomainListContent(body);
      if (!domains.length) throw new ZlibraryError('ZLIB_MANIFEST_FAILED', 'empty list');
      return domains;
    }
    throw new ZlibraryError('ZLIB_MANIFEST_FAILED', 'too many redirects');
  } catch (error) {
    if (error instanceof ZlibraryError) throw error;
    throw new ZlibraryError('ZLIB_MANIFEST_FAILED', controller.signal.aborted ? 'timeout' : 'network');
  } finally {
    clearTimeout(timer);
  }
}

function page(result: Record<string, unknown>, fallbackPage: number): ZlibraryPage {
  const books = (Array.isArray(result.books) ? result.books : []).map(mapBook).filter((book): book is ZlibraryBook => !!book).slice(0, 100);
  const pagination = record(result.pagination);
  return { books, page: int(pagination.current) || fallbackPage, totalPages: int(pagination.total_pages) };
}

export function createZlibraryClient(
  origin: string,
  fetch: ZlibraryFetch,
  options: { timeoutMs?: number; policy?: ZlibraryDomainPolicy } = {},
) {
  const call = (credentials: ZlibraryCredentials | null, method: 'GET' | 'POST', path: string, form?: URLSearchParams) =>
    eapi(origin, fetch, credentials, method, path, form, options.timeoutMs ?? ZLIBRARY_REQUEST_TIMEOUT_MS, options.policy);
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
