/**
 * Value: the Z-Library adapter's security boundaries have no other coverage — credentials
 * must not follow a redirect off the mirror allowlist, an expired session must be told
 * apart from a rejected request, an anti-bot page must never be saved as a book, and an
 * import must never overwrite or duplicate a file already in the library. A mirror that
 * never answers must fail on a deadline instead of leaving the panel spinning. Automatic
 * mirror selection must never sign the owner out of a live session and must never retry a
 * rejected password on another mirror.
 * Minimal failures: a download hop to a foreign host that still carries remix_userkey; a
 * `{"success":0,"error":"Invalid credentials"}` answered as a generic rejection; an
 * HTML interstitial written into the vault; a second import of the same book replacing
 * the first; an API call to a mirror that hangs forever; a faster mirror silently replacing
 * the mirror a live session is bound to; a wrong password sent to a second mirror.
 * Tier: unit, real filesystem in a temp directory, no network and no real waits.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseAllowedOrigin } from '../domains';
import { createZlibraryClient, probeOrigin, ZlibraryError, type ZlibraryFetch } from '../client';
import { downloadToFile } from '../download';
import { importIntoVault, safeBookName } from '../import';
import { createZlibraryService } from '../service';

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`sealed:${value}`),
    decryptString: (value: Buffer) => value.toString().replace(/^sealed:/, ''),
  },
  app: { getPath: () => '' },
}));

const origin = 'https://z-lib.gd';
const credentials = { userId: '42', userKey: 'secret-key' };
const body = (value: unknown, init?: ResponseInit) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' }, ...init });

describe('zlibrary mirror allowlist', () => {
  it('accepts only HTTPS origins of known mirrors', () => {
    expect(parseAllowedOrigin('https://z-lib.gd')).toBe('https://z-lib.gd');
    expect(parseAllowedOrigin('https://Z-Library.sk')).toBe('https://z-library.sk');
    for (const rejected of ['http://z-lib.gd', 'https://z-lib.gd:8443', 'https://z-lib.gd/eapi', 'https://evil.example', 'https://z-lib.gd.evil.example', 'https://user:pass@z-lib.gd']) {
      expect(parseAllowedOrigin(rejected)).toBeNull();
    }
  });
});

describe('zlibrary EAPI client', () => {
  const client = (fetch: (url: string, init: RequestInit) => Promise<Response>) => createZlibraryClient(origin, fetch);

  it('sends the search form and the client source the API requires', async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const result = await client(async (url, init) => { seen = { url, init }; return body({ success: 1, books: [{ id: 7, hash: 'abc', title: 'A book', extension: 'PDF', filesize: '1024' }], pagination: { current: 2, total_pages: 5 } }); })
      .search(credentials, { query: 'rust', page: 2, exact: true, languages: ['English'], extensions: ['PDF'] });
    const headers = seen!.init.headers as Record<string, string>;
    expect(seen!.url).toBe('https://z-lib.gd/eapi/book/search');
    expect(headers.source).toBe('android');
    expect(headers['remix-userkey']).toBe('secret-key');
    expect(String(seen!.init.body)).toContain('message=rust');
    expect(String(seen!.init.body)).toContain('languages%5B%5D=english');
    expect(result.page).toBe(2);
    expect(result.books[0]).toMatchObject({ id: '7', title: 'A book', extension: 'pdf', size: 1024 });
  });

  it('tells an expired session apart from a rejected request and from an anti-bot page', async () => {
    const expired = client(async () => body({ success: 0, error: 'Invalid credentials' }, { status: 400 }));
    await expect(expired.search(credentials, { query: 'a' })).rejects.toMatchObject({ code: 'ZLIB_SESSION_EXPIRED' });
    const rejected = client(async () => body({ success: 0, error: 'Daily limit reached' }, { status: 400 }));
    await expect(rejected.search(credentials, { query: 'a' })).rejects.toMatchObject({ code: 'ZLIB_REJECTED', detail: 'Daily limit reached' });
    const blocked = client(async () => new Response('<html><head><title>DiamWall — verifying</title></head></html>', { headers: { 'content-type': 'text/html' } }));
    await expect(blocked.search(credentials, { query: 'a' })).rejects.toMatchObject({ code: 'ZLIB_BOT_PROTECTION' });
    const anonymous = client(async () => body({ success: 1 }));
    await expect(anonymous.search(null, { query: 'a' })).rejects.toBeInstanceOf(ZlibraryError);
  });

  it('reports only the quota, never the account identity', async () => {
    const quota = await client(async () => body({ success: 1, user: { id: 42, email: 'reader@example.com', downloads_today: '3', downloads_limit: '10', isPremium: '0' } })).quota(credentials);
    expect(quota).toEqual({ downloadsToday: 3, downloadsLimit: 10, premium: false });
    expect(JSON.stringify(quota)).not.toContain('reader@example.com');
  });

  it('follows a redirect inside the allowlist and refuses one that leaves it', async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const redirecting = client(async (url, init) => {
      seen.push({ url, headers: init.headers as Record<string, string> });
      return seen.length === 1
        ? new Response(null, { status: 307, headers: { location: 'https://z-library.im/eapi/user/login' } })
        : body({ success: 1, user: { id: 42, remix_userkey: 'key' } });
    });
    await expect(redirecting.login('reader@example.com', 'pw')).resolves.toEqual({ userId: '42', userKey: 'key' });
    expect(seen.map(item => item.url)).toEqual(['https://z-lib.gd/eapi/user/login', 'https://z-library.im/eapi/user/login']);
    const foreign = client(async (url, init) => {
      seen.push({ url, headers: init.headers as Record<string, string> });
      return new Response(null, { status: 302, headers: { location: 'https://evil.example/eapi/user/login' } });
    });
    await expect(foreign.login('reader@example.com', 'pw')).rejects.toMatchObject({ code: 'ZLIB_UNAVAILABLE' });
    expect(seen.filter(item => item.url.startsWith('https://evil.example'))).toEqual([]);
  });

  it('fails on a deadline instead of waiting for a mirror that never answers', async () => {
    const hanging = createZlibraryClient(origin, (_url, init) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }), { timeoutMs: 5 });
    await expect(hanging.login('reader@example.com', 'pw')).rejects.toMatchObject({ code: 'ZLIB_TIMEOUT' });
  });
});

describe('zlibrary mirror probe', () => {
  it('measures a reachable mirror and never sends account credentials', async () => {
    let headers: Record<string, string> = {};
    const result = await probeOrigin(origin, async (_url, init) => { headers = init.headers as Record<string, string>; return new Response(null, { status: 200 }); });
    expect(result).toMatchObject({ origin, reachable: true, detail: 'http 200' });
    expect(headers['remix-userkey']).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
  });

  it('reports an unreachable mirror and one that never answers', async () => {
    await expect(probeOrigin(origin, async () => { throw new Error('ECONNREFUSED'); })).resolves.toMatchObject({ reachable: false, detail: 'network' });
    const hanging = probeOrigin(origin, (_url, init) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }), 5);
    await expect(hanging).resolves.toMatchObject({ reachable: false, detail: 'timeout' });
    await expect(probeOrigin('https://evil.example', async () => new Response(null))).resolves.toMatchObject({ reachable: false, detail: 'origin not allowed' });
  });
});

describe('zlibrary download', () => {
  let root = '';
  beforeAll(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'zlib-test-')); });
  afterAll(async () => { await fs.rm(root, { recursive: true, force: true }); });

  it('drops the account credentials when a redirect leaves the mirror allowlist', async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const payload = new TextEncoder().encode('book bytes');
    const result = await downloadToFile({
      url: `${origin}/eapi/book/1/hash/file`, target: path.join(root, 'book.bin'), credentials, maxBytes: 1024,
      fetch: async (url, init) => {
        seen.push({ url, headers: init.headers as Record<string, string> });
        if (seen.length === 1) return new Response(null, { status: 302, headers: { location: 'https://cdn.example/download/1' } });
        return new Response(payload, { headers: { 'content-type': 'application/octet-stream' } });
      },
    });
    expect(seen[0].headers['remix-userkey']).toBe('secret-key');
    expect(seen[1].url).toBe('https://cdn.example/download/1');
    expect(seen[1].headers['remix-userkey']).toBeUndefined();
    expect(seen[1].headers.cookie).toBeUndefined();
    expect(result.size).toBe(payload.length);
    expect(result.hash).toBe(createHash('sha256').update(payload).digest('hex'));
  });

  it('refuses an anti-bot page and a body over the ceiling', async () => {
    const html = (target: string) => downloadToFile({ url: `${origin}/d`, target: path.join(root, target), credentials, maxBytes: 16,
      fetch: async () => new Response('<html>blocked</html>', { headers: { 'content-type': 'text/html' } }) });
    await expect(html('blocked.bin')).rejects.toMatchObject({ code: 'ZLIB_BOT_PROTECTION' });
    const large = (target: string) => downloadToFile({ url: `${origin}/d`, target: path.join(root, target), credentials, maxBytes: 4,
      fetch: async () => new Response(new Uint8Array(64), { headers: { 'content-type': 'application/octet-stream' } }) });
    await expect(large('large.bin')).rejects.toMatchObject({ code: 'ZLIB_REJECTED' });
    await expect(fs.stat(path.join(root, 'large.bin'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('zlibrary import', () => {
  let root = '', vault = '', staging = '';
  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'zlib-import-'));
    vault = path.join(root, 'vault'); staging = path.join(root, 'staging.bin');
    await fs.mkdir(vault);
  });
  afterAll(async () => { await fs.rm(root, { recursive: true, force: true }); });

  it('keeps an existing file, dedupes identical content and never writes outside the vault', async () => {
    expect(safeBookName('../../etc/passwd', 'PDF')).toBe('etc passwd.pdf');
    expect(safeBookName('.NET in depth', 'epub')).toBe('NET in depth.epub');
    expect(safeBookName('   ', '')).toBe('book');
    const first = new TextEncoder().encode('first edition');
    await fs.writeFile(staging, first);
    const saved = await importIntoVault({ vaultDirectory: vault, staging, name: 'A Book.pdf', maxBytes: 1024 });
    expect(saved).toMatchObject({ path: '书籍/A Book.pdf', size: first.length, deduped: false });
    const again = await importIntoVault({ vaultDirectory: vault, staging, name: 'A Book.pdf', maxBytes: 1024 });
    expect(again).toMatchObject({ path: '书籍/A Book.pdf', deduped: true });
    await fs.writeFile(staging, new TextEncoder().encode('second edition'));
    const other = await importIntoVault({ vaultDirectory: vault, staging, name: 'A Book.pdf', maxBytes: 1024 });
    expect(other.path).toBe('书籍/A Book (2).pdf');
    expect(await fs.readFile(path.join(vault, '书籍', 'A Book.pdf'), 'utf8')).toBe('first edition');
    await expect(importIntoVault({ vaultDirectory: vault, staging, name: '../escape.pdf', maxBytes: 1024 })).rejects.toMatchObject({ message: 'ZLIBRARY_INVALID_PATH' });
  });
});

describe('zlibrary mirror selection', () => {
  const roots: string[] = [];
  afterAll(async () => { for (const root of roots) await fs.rm(root, { recursive: true, force: true }); });
  const serviceFor = async (fetch: ZlibraryFetch) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'zlib-service-'));
    roots.push(root);
    return createZlibraryService({ userData: root, baseUrl: 'https://relay.invalid', fetch, isCurrent: () => true });
  };
  const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
  const signedIn = () => json({ success: 1, user: { id: 42, remix_userkey: 'key' } });
  const slow = (ms: number) => new Promise(resolve => { setTimeout(resolve, ms); });

  it('picks the fastest reachable mirror before sign-in and never disturbs a signed-in session', async () => {
    const posted: string[] = [];
    const service = await serviceFor(async (url, init) => {
      if ((init.method ?? 'GET') === 'POST') { posted.push(url); return signedIn(); }
      if (url === 'https://z-lib.gd/eapi/user/login') { await slow(25); return new Response(null, { status: 200 }); }
      if (url === 'https://z-library.sk/eapi/user/login') return new Response(null, { status: 200 });
      throw new Error('ECONNREFUSED');
    });
    expect(await service.call({ operation: 'connect' })).toMatchObject({ reachable: true, logged_in: false, origin: 'https://z-library.sk' });
    expect((await service.call({ operation: 'status' })).origin).toBe('https://z-library.sk');

    await service.call({ operation: 'login', email: 'reader@example.com', password: 'pw' });
    expect(posted).toEqual(['https://z-library.sk/eapi/user/login']);
    // 会话绑定在镜像上：再快的镜像也不能把已经登录的会话换掉。
    expect(await service.call({ operation: 'connect' })).toMatchObject({ logged_in: true, origin: 'https://z-library.sk' });
    expect(await service.call({ operation: 'search', query: 'rust' })).toMatchObject({ scope: 'zlibrary_search' });
  });

  it('falls back to another mirror when the preferred one cannot be reached, and never retries a rejected password', async () => {
    const posted: string[] = [];
    let rejectPassword = false;
    const service = await serviceFor(async (url, init) => {
      if ((init.method ?? 'GET') === 'POST') {
        posted.push(url);
        if (url.startsWith('https://z-lib.gd')) throw new Error('ECONNREFUSED');
        return rejectPassword ? json({ success: 0, error: 'Invalid credentials' }) : signedIn();
      }
      if (url === 'https://z-lib.gd/eapi/user/login' || url === 'https://z-library.im/eapi/user/login') return new Response(null, { status: 200 });
      throw new Error('ECONNREFUSED');
    });
    expect(await service.call({ operation: 'login', email: 'reader@example.com', password: 'pw' }))
      .toMatchObject({ logged_in: true, origin: 'https://z-library.im', switched: true });
    expect(posted).toEqual(['https://z-lib.gd/eapi/user/login', 'https://z-library.im/eapi/user/login']);

    // 密码被拒绝是账号问题，不是镜像问题：绝不换镜像再试一次。
    await service.call({ operation: 'logout' });
    posted.length = 0; rejectPassword = true;
    await expect(service.call({ operation: 'login', email: 'reader@example.com', password: 'wrong' })).rejects.toMatchObject({ code: 'ZLIB_LOGIN_REJECTED' });
    expect(posted).toEqual(['https://z-library.im/eapi/user/login']);
  });
});
