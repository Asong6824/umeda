/**
 * Value: the Z-Library adapter's security boundaries and domain resilience have no other coverage —
 * credentials must never follow a redirect off the mirror trust boundary (exact-host for custom/remote
 * mirrors), an expired session must be told apart from a rejected request, anti-bot pages (513/517,
 * DiamWall HTML, JS challenges, redirect loops, off-allowlist 302s) must never pass mirror health
 * probing or be saved as a book, built-in mirror outages must fail over seamlessly without signing the
 * owner out while custom mirrors never leak credentials across hosts, and custom mirror / proxy /
 * remote manifest settings must enforce strict HTTPS and no-plaintext-secret rules.
 * Minimal failures: a 513 DiamWall or off-allowlist 302 answering faster than a healthy mirror and
 * hijacking mirror selection; a built-in mirror dying mid-session instead of failing over; a custom
 * mirror redirecting credentials to another host; a proxy URL embedding credentials; a download hop to
 * a foreign host carrying remix_userkey; an HTML interstitial written into the vault.
 * Tier: unit, real filesystem in a temp directory, no network and no real waits (>=100ms).
 */
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  isAllowedForCredentials,
  parseAllowedOrigin,
  parseDomainListContent,
  parseManifestUrl,
  parseMirrorOrigin,
  parseProxyUrl,
  toElectronProxyRules,
} from '../domains';
import { createZlibraryClient, probeOrigin, verifyMirrorOrigin, ZlibraryError, type ZlibraryFetch } from '../client';
import { downloadToFile } from '../download';
import { createElectronZlibraryFetch } from '../electronFetch';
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
const healthyDomainsBody = (domains: Array<string | { domain: string }> = [{ domain: 'z-library.sk' }, { domain: '1lib.sk' }]) =>
  body({ success: 1, domains: domains.map(d => (typeof d === 'string' ? { domain: d } : d)) });

describe('zlibrary mirror allowlist, proxy and manifest parsing', () => {
  it('accepts built-in suffixes and exact-host custom/remote mirrors only', () => {
    expect(parseAllowedOrigin('https://z-lib.gd')).toBe('https://z-lib.gd');
    expect(parseAllowedOrigin('https://Z-Library.sk')).toBe('https://z-library.sk');
    expect(parseMirrorOrigin('libb.la')).toBe('https://libb.la');
    expect(parseMirrorOrigin('https://Mirror.Example/')).toBe('https://mirror.example');
    for (const rejected of [
      'http://z-lib.gd', 'https://z-lib.gd:8443', 'https://z-lib.gd/eapi', 'https://evil.example',
      'https://z-lib.gd.evil.example', 'https://user:pass@z-lib.gd', 'https://127.0.0.1', 'https://localhost',
    ]) {
      expect(parseAllowedOrigin(rejected)).toBeNull();
    }
    for (const badMirror of ['http://libb.la', '127.0.0.1', 'localhost', 'libb.la:8443', 'libb.la/path', 'user:pass@libb.la', '中文.example']) {
      expect(parseMirrorOrigin(badMirror)).toBeNull();
    }

    const policy = { userMirrors: ['https://personal.example'], remoteMirrors: ['https://synced.example'] };
    expect(parseAllowedOrigin('https://personal.example', policy)).toBe('https://personal.example');
    expect(parseAllowedOrigin('https://sub.personal.example', policy)).toBeNull();
    expect(parseAllowedOrigin('https://synced.example', policy)).toBe('https://synced.example');
    expect(parseAllowedOrigin('https://sub.synced.example', policy)).toBeNull();

    // 内置官方镜像允许在内置集合内携带凭据跳转，自定义镜像仅允许同精确 host。
    expect(isAllowedForCredentials(new URL('https://z-library.qa/eapi/book/search'), 'https://z-lib.gd', policy)).toBe(true);
    expect(isAllowedForCredentials(new URL('https://personal.example/eapi/book/search'), 'https://z-lib.gd', policy)).toBe(false);
    expect(isAllowedForCredentials(new URL('https://personal.example/eapi/book/search'), 'https://personal.example', policy)).toBe(true);
    expect(isAllowedForCredentials(new URL('https://z-lib.gd/eapi/book/search'), 'https://personal.example', policy)).toBe(false);
  });

  it('validates proxy URLs without credentials and parses JSON/Go domain manifests', () => {
    expect(parseProxyUrl('http://127.0.0.1:7890')).toBe('http://127.0.0.1:7890');
    expect(parseProxyUrl('socks5h://127.0.0.1:1080/')).toBe('socks5h://127.0.0.1:1080');
    expect(toElectronProxyRules('socks5h://127.0.0.1:1080')).toBe('socks5://127.0.0.1:1080');
    for (const bad of ['ftp://127.0.0.1:21', 'http://user:pass@127.0.0.1:7890', 'http://127.0.0.1:7890/path', 'not-a-url']) {
      expect(parseProxyUrl(bad)).toBeNull();
    }

    expect(parseManifestUrl('https://raw.githubusercontent.com/heartleo/zlib/main/internal/zlib/domain_policy.go'))
      .toBe('https://raw.githubusercontent.com/heartleo/zlib/main/internal/zlib/domain_policy.go');
    for (const bad of ['http://example.com/list.json', 'https://user:pass@example.com/list.json', 'https://127.0.0.1/list.json']) {
      expect(parseManifestUrl(bad)).toBeNull();
    }

    expect(parseDomainListContent('["zlib.bz", "https://new-one.example", "http://bad.example"]'))
      .toEqual(['https://zlib.bz', 'https://new-one.example']);
    expect(parseDomainListContent('{"domains":[{"domain":"alpha.example"},{"domain":"beta.example"}]}'))
      .toEqual(['https://alpha.example', 'https://beta.example']);
    expect(parseDomainListContent('var allowedDomainSuffixes = []string{\n\t"z-lib.gd",\n\t"fresh.example",\n}'))
      .toEqual(['https://z-lib.gd', 'https://fresh.example']);
    expect(parseDomainListContent('<html><body>not a list</body></html>')).toEqual([]);
  });
});

describe('zlibrary EAPI client', () => {
  const client = (fetch: (url: string, init: RequestInit) => Promise<Response>, policy?: { userMirrors?: string[] }) =>
    createZlibraryClient(origin, fetch, { policy });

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

  it('tells an expired session apart from a rejected request and from anti-bot pages', async () => {
    const expired = client(async () => body({ success: 0, error: 'Invalid credentials' }, { status: 400 }));
    await expect(expired.search(credentials, { query: 'a' })).rejects.toMatchObject({ code: 'ZLIB_SESSION_EXPIRED' });
    const rejected = client(async () => body({ success: 0, error: 'Daily limit reached' }, { status: 400 }));
    await expect(rejected.search(credentials, { query: 'a' })).rejects.toMatchObject({ code: 'ZLIB_REJECTED', detail: 'Daily limit reached' });
    const blocked = client(async () => new Response('<html><head><title>DiamWall — verifying</title></head></html>', { headers: { 'content-type': 'text/html' } }));
    await expect(blocked.search(credentials, { query: 'a' })).rejects.toMatchObject({ code: 'ZLIB_BOT_PROTECTION' });
    const challenged = client(async () => new Response(`<html><script>f('${'a'.repeat(40)}','c_token=1')</script></html>`, { headers: { 'content-type': 'text/html' } }));
    await expect(challenged.search(credentials, { query: 'a' })).rejects.toMatchObject({ code: 'ZLIB_BOT_PROTECTION' });
    const anonymous = client(async () => body({ success: 1 }));
    await expect(anonymous.search(null, { query: 'a' })).rejects.toBeInstanceOf(ZlibraryError);
  });

  it('reports only the quota, never the account identity', async () => {
    const quota = await client(async () => body({ success: 1, user: { id: 42, email: 'reader@example.com', downloads_today: '3', downloads_limit: '10', isPremium: '0' } })).quota(credentials);
    expect(quota).toEqual({ downloadsToday: 3, downloadsLimit: 10, premium: false });
    expect(JSON.stringify(quota)).not.toContain('reader@example.com');
  });

  it('follows a redirect inside the allowlist and refuses one that leaves it or leaves a custom mirror', async () => {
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

    // 自定义镜像即便跳转到内置域名也必须拒绝携带凭据跨站重定向。
    const customSeen: string[] = [];
    const customClient = createZlibraryClient('https://custom.example', async (url) => {
      customSeen.push(url);
      return new Response(null, { status: 307, headers: { location: 'https://z-lib.gd/eapi/book/search' } });
    }, { policy: { userMirrors: ['https://custom.example'] } });
    await expect(customClient.search(credentials, { query: 'rust' })).rejects.toMatchObject({ code: 'ZLIB_UNAVAILABLE' });
    expect(customSeen).toEqual(['https://custom.example/eapi/book/search']);
  });

  it('fails on a deadline instead of waiting for a mirror that never answers', async () => {
    const hanging = createZlibraryClient(origin, (_url, init) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }), { timeoutMs: 5 });
    await expect(hanging.login('reader@example.com', 'pw')).rejects.toMatchObject({ code: 'ZLIB_TIMEOUT' });
  });
});

describe('zlibrary real EAPI mirror probe', () => {
  it('validates /eapi/info/domains JSON without credentials and extracts advertised domains', async () => {
    let seenUrl = '';
    let headers: Record<string, string> = {};
    const result = await probeOrigin(origin, async (url, init) => {
      seenUrl = url;
      headers = init.headers as Record<string, string>;
      return healthyDomainsBody(['z-library.sk', 'fresh-mirror.example']);
    });
    expect(seenUrl).toBe('https://z-lib.gd/eapi/info/domains');
    expect(result).toMatchObject({
      origin,
      finalOrigin: origin,
      reachable: true,
      status: 'healthy',
      advertisedDomains: ['https://z-library.sk', 'https://fresh-mirror.example'],
    });
    expect(headers['remix-userkey']).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
  });

  it('rejects 513 DiamWall, JS challenges, off-allowlist 302s, redirect loops, 404s and non-EAPI 200s', async () => {
    // 2026-12-28 实机回归：z-library.im 513 DiamWall 与 z-lib.by 302 跳往 tw.zlib.ch 不能被判为可用。
    const diamwall513 = await probeOrigin('https://z-library.im', async () =>
      new Response('<html><title>DiamWall</title></html>', { status: 513, headers: { 'content-type': 'text/html' } }));
    expect(diamwall513).toMatchObject({ reachable: false, status: 'diamwall', httpStatus: 513 });

    const offAllowlistSeen: string[] = [];
    const offAllowlist = await probeOrigin('https://z-lib.by', async (url) => {
      offAllowlistSeen.push(url);
      return new Response(null, { status: 302, headers: { location: 'https://tw.zlib.ch/' } });
    });
    expect(offAllowlist).toMatchObject({ reachable: false, status: 'redirect_outside', finalOrigin: 'https://tw.zlib.ch' });
    expect(offAllowlistSeen).toEqual(['https://z-lib.by/eapi/info/domains']);

    const selfLoopDiamwall = await probeOrigin('https://z-lib.sk', async () =>
      new Response(null, { status: 307, headers: { location: 'https://z-lib.sk/eapi/info/domains', 'set-cookie': '__diamwall=1; Path=/' } }));
    expect(selfLoopDiamwall).toMatchObject({ reachable: false, status: 'diamwall' });

    const challenge = await probeOrigin(origin, async () =>
      new Response(`<html><script>x('${'b'.repeat(40)}','c_token=abc')</script></html>`, { status: 200, headers: { 'content-type': 'text/html' } }));
    expect(challenge).toMatchObject({ reachable: false, status: 'challenged' });

    const notEapi = await probeOrigin(origin, async () => body({ ok: true }));
    expect(notEapi).toMatchObject({ reachable: false, status: 'invalid_eapi' });

    const notFound = await probeOrigin(origin, async () => body({ success: 0, error: 'Requested page not found' }, { status: 404 }));
    expect(notFound).toMatchObject({ reachable: false, status: 'http_error', httpStatus: 404 });

    // 白名单内重定向到健康镜像则应跟随并记录最终 origin。
    const inAllowlist = await probeOrigin('https://z-lib.by', async (url) =>
      url.startsWith('https://z-lib.by/')
        ? new Response(null, { status: 302, headers: { location: 'https://zlib.bz/eapi/info/domains' } })
        : healthyDomainsBody());
    expect(inAllowlist).toMatchObject({ origin: 'https://z-lib.by', finalOrigin: 'https://zlib.bz', reachable: true, status: 'healthy' });

    // verifyMirrorOrigin 要求精确 host，拒绝跨站跳转。
    await expect(verifyMirrorOrigin('custom.example', async () =>
      new Response(null, { status: 302, headers: { location: 'https://other.example/eapi/info/domains' } })))
      .rejects.toMatchObject({ code: 'ZLIB_MIRROR_UNVERIFIED' });
  });

  it('reports an unreachable mirror and one that never answers', async () => {
    await expect(probeOrigin(origin, async () => { throw new Error('ECONNREFUSED'); })).resolves.toMatchObject({ reachable: false, status: 'network', detail: 'network' });
    const hanging = probeOrigin(origin, (_url, init) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }), 5);
    await expect(hanging).resolves.toMatchObject({ reachable: false, status: 'timeout', detail: 'timeout' });
    await expect(probeOrigin('https://evil.example', async () => healthyDomainsBody())).resolves.toMatchObject({ reachable: false, status: 'not_allowed' });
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
      url: `${origin}/eapi/book/1/hash/file`, target: path.join(root, 'book.bin'), credentials, maxBytes: 1024, origin,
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

describe('zlibrary mirror selection, failover, custom mirrors and remote sync', () => {
  const roots: string[] = [];
  afterAll(async () => { for (const root of roots) await fs.rm(root, { recursive: true, force: true }); });
  const serviceFor = async (fetch: ZlibraryFetch, opts: { upstreamPolicyUrl?: string; now?: () => number } = {}) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'zlib-service-'));
    roots.push(root);
    return {
      root,
      service: createZlibraryService({ userData: root, baseUrl: 'https://relay.invalid', fetch, isCurrent: () => true, ...opts }),
    };
  };
  const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
  const signedIn = () => json({ success: 1, user: { id: 42, remix_userkey: 'key' } });
  const slow = (ms: number) => new Promise(resolve => { setTimeout(resolve, ms); });

  it('ignores fast 513/302 false positives, picks the fastest healthy mirror, and keeps healthy sessions untouched', async () => {
    const posted: string[] = [];
    const { service } = await serviceFor(async (url, init) => {
      if ((init.method ?? 'GET') === 'POST') {
        posted.push(url);
        if (url.endsWith('/eapi/user/login')) return signedIn();
        return json({ success: 1, books: [], pagination: { current: 1, total_pages: 1 } });
      }
      // 模拟真实故障现场：z-library.im 513 最快、z-lib.by 外跳 302 次快，真正健康的是稍慢的 z-library.qa。
      if (url === 'https://z-library.im/eapi/info/domains') {
        return new Response('<html><title>DiamWall</title></html>', { status: 513, headers: { 'content-type': 'text/html' } });
      }
      if (url === 'https://z-lib.by/eapi/info/domains') {
        return new Response(null, { status: 302, headers: { location: 'https://tw.zlib.ch/' } });
      }
      if (url === 'https://z-lib.gd/eapi/info/domains') { await slow(30); return healthyDomainsBody(); }
      if (url === 'https://z-library.qa/eapi/info/domains') { await slow(10); return healthyDomainsBody(); }
      throw new Error('ECONNREFUSED');
    });

    expect(await service.call({ operation: 'connect' })).toMatchObject({ reachable: true, logged_in: false, origin: 'https://z-library.qa' });
    expect((await service.call({ operation: 'status' })).origin).toBe('https://z-library.qa');

    await service.call({ operation: 'login', email: 'reader@example.com', password: 'pw' });
    expect(posted).toEqual(['https://z-library.qa/eapi/user/login']);
    // 当前已登录镜像仍然健康时，connect 不打扰已有会话。
    expect(await service.call({ operation: 'connect' })).toMatchObject({ logged_in: true, origin: 'https://z-library.qa', switched: false });
    expect(await service.call({ operation: 'search', query: 'rust' })).toMatchObject({ scope: 'zlibrary_search', origin: 'https://z-library.qa' });
  });

  it('seamlessly fails over across built-in mirrors during search without re-login, and never retries rejected passwords', async () => {
    let qaDown = false;
    let rejectPassword = false;
    const posted: string[] = [];
    const { service } = await serviceFor(async (url, init) => {
      if ((init.method ?? 'GET') === 'POST') {
        posted.push(url);
        if (url.startsWith('https://z-library.qa') && qaDown) {
          return new Response('<html><title>DiamWall</title></html>', { status: 513, headers: { 'content-type': 'text/html' } });
        }
        if (url.endsWith('/eapi/user/login')) {
          return rejectPassword ? json({ success: 0, error: 'Invalid credentials' }) : signedIn();
        }
        return json({ success: 1, books: [{ id: 1, hash: 'h1', title: 'Recovered Book', extension: 'epub', filesize: 100 }], pagination: { current: 1, total_pages: 1 } });
      }
      if (url === 'https://z-library.qa/eapi/info/domains') {
        return qaDown
          ? new Response('<html><title>DiamWall</title></html>', { status: 513, headers: { 'content-type': 'text/html' } })
          : healthyDomainsBody();
      }
      if (url === 'https://zlib.bz/eapi/info/domains') return healthyDomainsBody();
      throw new Error('ECONNREFUSED');
    });

    await service.call({ operation: 'login', email: 'reader@example.com', password: 'pw', origin: 'https://z-library.qa' });
    // 原先登录的 z-library.qa 突然套上 DiamWall 513：search 自动无感故障转移到健康的 zlib.bz 并保留会话。
    qaDown = true;
    const search = await service.call({ operation: 'search', query: 'rust' });
    expect(search).toMatchObject({ scope: 'zlibrary_search', origin: 'https://zlib.bz', switched: true });
    expect((await service.call({ operation: 'status' }))).toMatchObject({ logged_in: true, origin: 'https://zlib.bz' });

    // 手动在内置官方镜像间切换同样保留登录态。
    qaDown = false;
    expect(await service.call({ operation: 'origin', origin: 'https://z-library.qa' }))
      .toMatchObject({ origin: 'https://z-library.qa', logged_in: true, relogin_required: false });

    // 密码被拒绝是账号问题，绝不换镜像再试一次。
    await service.call({ operation: 'logout' });
    posted.length = 0; rejectPassword = true;
    await expect(service.call({ operation: 'login', email: 'reader@example.com', password: 'wrong' }))
      .rejects.toMatchObject({ code: 'ZLIB_LOGIN_REJECTED' });
    expect(posted).toEqual(['https://z-library.qa/eapi/user/login']);
  });

  it('verifies and persists custom mirrors, isolates their credentials, and discovers upstream/EAPI candidates without auto-trusting', async () => {
    let customDown = false;
    const upstreamUrl = 'https://upstream.example/domain_policy.go';
    const manifestUrl = 'https://controlled.example/mirrors.json';
    const seenAuthHosts: string[] = [];
    let clock = 1_000_000;

    const { service } = await serviceFor(async (url, init) => {
      const headers = (init.headers ?? {}) as Record<string, string>;
      if (headers['remix-userkey']) seenAuthHosts.push(new URL(url).hostname);
      if (url === upstreamUrl) {
        return new Response('var allowedDomainSuffixes = []string{"upstream-new.example"}', { status: 200 });
      }
      if (url === manifestUrl) {
        return json({ mirrors: ['https://remote-controlled.example'] });
      }
      if (url === 'https://my-mirror.example/eapi/info/domains') {
        if (customDown) throw new Error('ECONNREFUSED');
        return healthyDomainsBody(['discovered-via-eapi.example']);
      }
      if (url === 'https://discovered-via-eapi.example/eapi/info/domains') return healthyDomainsBody();
      if (url === 'https://upstream-new.example/eapi/info/domains') return healthyDomainsBody();
      if (url === 'https://remote-controlled.example/eapi/info/domains') return healthyDomainsBody();
      if (url === 'https://my-mirror.example/eapi/user/login') return signedIn();
      if (url === 'https://my-mirror.example/eapi/book/search') {
        if (customDown) throw new Error('ECONNREFUSED');
        return json({ success: 1, books: [], pagination: { current: 1, total_pages: 1 } });
      }
      throw new Error('ECONNREFUSED');
    }, { upstreamPolicyUrl: upstreamUrl, now: () => clock });

    // 全部内置镜像挂掉时，自动检查上游发现健康候选但不自动放进白名单。
    const firstConnect = await service.call({ operation: 'connect' });
    expect(firstConnect).toMatchObject({
      reachable: false,
      discovered: [expect.objectContaining({ origin: 'https://upstream-new.example', source: 'upstream' })],
    });
    expect((await service.call({ operation: 'status' })).user_mirrors).toEqual([]);

    // 内置域名不能重复添加为自定义镜像。
    await expect(service.call({ operation: 'add_mirror', origin: 'z-lib.gd' })).rejects.toMatchObject({ code: 'ZLIB_MIRROR_ALREADY_BUILTIN' });

    // 两步验真并信任自定义镜像。
    expect(await service.call({ operation: 'add_mirror', origin: 'my-mirror.example', verify_only: true }))
      .toMatchObject({ verified: true, origin: 'https://my-mirror.example' });
    expect(await service.call({ operation: 'add_mirror', origin: 'my-mirror.example' }))
      .toMatchObject({ added: true, origin: 'https://my-mirror.example', user_mirrors: ['https://my-mirror.example'] });

    // 探测时能从自定义镜像的 /eapi/info/domains 发现新候选，同样不自动信任。
    const probeRes = await service.call({ operation: 'probe' });
    expect(probeRes.discovered).toEqual([expect.objectContaining({ origin: 'https://discovered-via-eapi.example', source: 'eapi' })]);

    // 登录自定义镜像并确认跨重启可读；一旦该自定义镜像挂掉，绝不静默把凭据转发给其他域名。
    await service.call({ operation: 'login', email: 'reader@example.com', password: 'pw', origin: 'https://my-mirror.example' });
    expect((await service.call({ operation: 'status' }))).toMatchObject({ logged_in: true, origin: 'https://my-mirror.example' });
    customDown = true;
    await expect(service.call({ operation: 'search', query: 'rust' })).rejects.toMatchObject({ code: 'ZLIB_UNAVAILABLE' });
    expect(seenAuthHosts).toEqual(['my-mirror.example']);

    // 从自定义镜像切到内置镜像会清除旧会话。
    expect(await service.call({ operation: 'origin', origin: 'https://z-lib.gd' }))
      .toMatchObject({ origin: 'https://z-lib.gd', logged_in: false, relogin_required: true });

    // 移除自定义镜像与配置 Proxy / 远端清单。
    expect(await service.call({ operation: 'remove_mirror', origin: 'https://my-mirror.example' }))
      .toMatchObject({ removed: true, user_mirrors: [] });
    await expect(service.call({ operation: 'set_proxy', proxy_url: 'http://user:pass@127.0.0.1:7890' }))
      .rejects.toMatchObject({ code: 'ZLIB_INVALID_PROXY' });
    expect(await service.call({ operation: 'set_proxy', proxy_url: 'socks5h://127.0.0.1:7890' }))
      .toMatchObject({ proxy_url: 'socks5h://127.0.0.1:7890' });

    const synced = await service.call({ operation: 'sync_mirrors', manifest_url: manifestUrl });
    expect(synced).toMatchObject({
      manifest_url: manifestUrl,
      remote_mirrors: ['https://remote-controlled.example'],
    });
    expect((await service.call({ operation: 'connect' }))).toMatchObject({
      reachable: true,
      origin: 'https://remote-controlled.example',
    });
    clock += 7 * 60 * 60 * 1000;
    expect(await service.call({ operation: 'sync_mirrors', manifest_url: '' }))
      .toMatchObject({ manifest_url: '', remote_mirrors: [] });
  });
});

/**
 * 回归：2026-12-22 下载中文书时，Z-Library CDN 返回含原始 UTF-8 中文书名的
 * `Content-Disposition: attachment; filename="高..."`（码点 39640 > 255）；
 * Electron `net.fetch` 在 `ClientRequest` 的 `response` 回调里直接调 undici `Headers.set`，
 * 抛出未捕获的 ByteString TypeError 导致主进程直接崩溃退出。
 * 同时覆盖独立 Proxy 分区会话应用与清除语义。
 * Tier: unit（内存 EventEmitter fake，无真实网络与等待）。
 */
describe('zlibrary electron net.request adapter', () => {
  let root = '';
  beforeAll(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'zlib-efetch-')); });
  afterAll(async () => { await fs.rm(root, { recursive: true, force: true }); });

  class FakeClientRequest extends EventEmitter {
    readonly headers = new Map<string, string>();
    body: Buffer | undefined;
    aborted = false;
    constructor(readonly options: Electron.ClientRequestConstructorOptions) { super(); }
    setHeader(name: string, value: string) { this.headers.set(name.toLowerCase(), value); }
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) this.body = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk);
      this.emit('__ended');
      return this;
    }
    abort() { this.aborted = true; }
  }

  it('downloads books when CDN response headers contain non-Latin-1 UTF-8 filenames', async () => {
    const payload = Buffer.from('PK\x03\x04epub-content-bytes');
    const seen: FakeClientRequest[] = [];
    const fetch = createElectronZlibraryFetch((options) => {
      const req = new FakeClientRequest(options);
      seen.push(req);
      req.once('__ended', () => {
        queueMicrotask(() => {
          const incoming = Object.assign(new EventEmitter(), {
            statusCode: 200,
            headers: {
              'content-type': 'application/epub+zip',
              'content-length': String(payload.length),
              // 真实崩溃现场：索引 22 处为「高」（U+9AD8 = 39640 > 255）
              'content-disposition': 'attachment; filename="高效能人士的七个习惯.epub"',
              'x-malformed': 'line1\r\nline2',
            },
          });
          req.emit('response', incoming);
          incoming.emit('data', payload.subarray(0, 6));
          incoming.emit('data', payload.subarray(6));
          incoming.emit('end');
        });
      });
      return req as unknown as Electron.ClientRequest;
    });

    const target = path.join(root, 'book.epub');
    const result = await downloadToFile({
      url: `${origin}/dl/1`,
      target,
      credentials,
      maxBytes: 1024,
      fetch,
    });
    expect(seen[0].options).toMatchObject({ method: 'GET', redirect: 'manual', useSessionCookies: false });
    expect(result.size).toBe(payload.length);
    expect(result.hash).toBe(createHash('sha256').update(payload).digest('hex'));
    expect(await fs.readFile(target)).toEqual(payload);
  });

  it('preserves POST bodies, manual redirects with non-ASCII locations, and mid-stream aborts', async () => {
    const seen: FakeClientRequest[] = [];
    let midStreamIncoming: EventEmitter | null = null;
    const fetch = createElectronZlibraryFetch((options) => {
      const req = new FakeClientRequest(options);
      seen.push(req);
      req.once('__ended', () => {
        queueMicrotask(() => {
          if (seen.length === 1) {
            req.emit('redirect', 302, 'GET', 'https://cdn.example/书籍/高效.epub', {});
            return;
          }
          const incoming = Object.assign(new EventEmitter(), {
            statusCode: 200,
            headers: { 'content-type': 'application/octet-stream' },
          });
          midStreamIncoming = incoming;
          req.emit('response', incoming);
          incoming.emit('data', Buffer.from('partial'));
        });
      });
      return req as unknown as Electron.ClientRequest;
    });

    const redirectResponse = await fetch(`${origin}/eapi/book/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: 'remix_userkey=k' },
      body: 'message=test',
      redirect: 'manual',
    });
    expect(seen[0].options).toMatchObject({ method: 'POST', redirect: 'manual', useSessionCookies: false });
    expect(seen[0].headers.get('cookie')).toBe('remix_userkey=k');
    expect(seen[0].body?.toString('utf8')).toBe('message=test');
    expect(seen[0].aborted).toBe(true);
    expect(redirectResponse.status).toBe(302);
    expect(redirectResponse.headers.get('location')).toBe('https://cdn.example/%E4%B9%A6%E7%B1%8D/%E9%AB%98%E6%95%88.epub');

    const dropped = await fetch('https://cdn.example/drop', { redirect: 'manual' });
    const reader = dropped.body!.getReader();
    expect(Buffer.from((await reader.read()).value!).toString()).toBe('partial');
    midStreamIncoming!.emit('aborted');
    await expect(reader.read()).rejects.toThrow('Response aborted');
  });

  it('applies fixed proxy rules on an isolated session and falls back to default session when cleared', async () => {
    let proxy = 'socks5h://127.0.0.1:7890';
    const proxyConfigs: Electron.ProxyConfig[] = [];
    const fakeSession = {
      setProxy: vi.fn(async (cfg: Electron.ProxyConfig) => { proxyConfigs.push(cfg); }),
    };
    const seen: Electron.ClientRequestConstructorOptions[] = [];
    const fetch = createElectronZlibraryFetch((options) => {
      seen.push(options);
      const req = new FakeClientRequest(options);
      req.once('__ended', () => {
        queueMicrotask(() => {
          const incoming = Object.assign(new EventEmitter(), { statusCode: 204, headers: {} });
          req.emit('response', incoming);
        });
      });
      return req as unknown as Electron.ClientRequest;
    }, { getProxyUrl: () => proxy, getProxySession: () => fakeSession });

    await fetch(`${origin}/eapi/info/domains`, {});
    await fetch(`${origin}/eapi/info/domains`, {});
    // 相同 Proxy 只配置一次，不重复 setProxy。
    expect(proxyConfigs).toEqual([{ mode: 'fixed_servers', proxyRules: 'socks5://127.0.0.1:7890' }]);
    expect(seen[0].session).toBe(fakeSession);
    expect(seen[1].session).toBe(fakeSession);

    // 清空 Proxy 后恢复默认系统会话。
    proxy = '';
    await fetch(`${origin}/eapi/info/domains`, {});
    expect(seen[2].session).toBeUndefined();
  });
});
