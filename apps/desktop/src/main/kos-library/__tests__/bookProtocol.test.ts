/**
 * 测试价值
 * - 生产入口与可观察结果：registerUmedaBookProtocolHandler 与 umedaBookSchemePrivilege（Desktop `umeda-book://` 协议）。
 *   验证自定义协议开启 corsEnabled 并为本机 dev/prod 渲染端返回完整 CORS 与 OPTIONS 预检响应头，拒绝外部站点来源（403），
 *   并正确服务 HEAD、200/206 Range、416、既有 content 缓存零拷贝复用与 EPUB 单条流式读取。
 * - Bug / 规则依据：corsEnabled=false 导致 Chromium 拦截 pdf.js/epub.js 对 umeda-book:// 的 XMLHttpRequest；
 *   docs/dev-rules/electron-security-and-process-boundaries.md §7（自定义协议 fail-closed）。
 * - 现有覆盖缺口：host.test.ts 未覆盖 umeda-book:// 协议特权、CORS 预检、Range 206 与 EPUB 条目读取。
 * - 最小失败输入：带 `Origin: http://localhost:5174` 与 `Range: bytes=0-3` 的预检/读取请求，及带 `Origin: https://evil.example` 的跨域请求。Tier：unit。
 */
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = {
  userData: '',
  handler: null as ((request: Request) => Promise<Response>) | null,
  relayBaseUrl: 'https://relay.invalid' as string | null,
};

vi.mock('electron', () => ({
  app: { getPath: () => state.userData },
  net: { fetch: vi.fn() },
  protocol: {
    handle: vi.fn((_scheme: string, fn: (request: Request) => Promise<Response>) => {
      state.handler = fn;
    }),
  },
}));

vi.mock('../../device-link/selfHostedRelayRouting', () => ({
  activeSelfHostedRelay: () => (state.relayBaseUrl ? { authMode: 'none', baseUrl: state.relayBaseUrl } : null),
}));

vi.mock('../../vault-sync/wake', () => ({
  wakeVaultSync: vi.fn(),
}));

const {
  buildUmedaBookFileUrl,
  buildUmedaEpubBaseUrl,
  registerUmedaBookProtocolHandler,
  umedaBookSchemePrivilege,
} = await import('../bookProtocol');

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

describe('umeda-book:// protocol handler', () => {
  beforeEach(async () => {
    state.userData = await fs.mkdtemp(path.join(os.tmpdir(), 'umeda-book-proto-'));
    state.relayBaseUrl = 'https://relay.invalid';
    state.handler = null;
    registerUmedaBookProtocolHandler();
  });

  afterEach(async () => {
    await fs.rm(state.userData, { recursive: true, force: true });
  });

  it('registers corsEnabled privilege and enforces fail-closed CORS + OPTIONS preflight', async () => {
    expect(umedaBookSchemePrivilege).toEqual({
      scheme: 'umeda-book',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        bypassCSP: false,
        stream: false,
        corsEnabled: true,
      },
    });
    expect(state.handler).toBeTypeOf('function');

    const preflight = await state.handler!(new Request('umeda-book://file/kos/' + 'a'.repeat(64), {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:5174', 'Access-Control-Request-Headers': 'range' },
    }));
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('http://localhost:5174');
    expect(preflight.headers.get('access-control-allow-headers')).toContain('Range');
    expect(preflight.headers.get('access-control-expose-headers')).toContain('Content-Range');

    const prodPreflight = await state.handler!(new Request('umeda-book://file/kos/' + 'a'.repeat(64), {
      method: 'OPTIONS',
      headers: { Origin: 'null' },
    }));
    expect(prodPreflight.status).toBe(204);
    expect(prodPreflight.headers.get('access-control-allow-origin')).toBe('*');

    const blocked = await state.handler!(new Request('umeda-book://file/kos/' + 'a'.repeat(64), {
      method: 'GET',
      headers: { Origin: 'https://evil.example' },
    }));
    expect(blocked.status).toBe(403);
  });

  it('serves HEAD, 206 byte ranges, and 416 directly from existing kos-library/content cache', async () => {
    const payload = new TextEncoder().encode('%PDF-1.7\n0123456789abcdef');
    const hash = sha256(payload);
    const contentDir = path.join(state.userData, 'kos-library', 'content');
    await fs.mkdir(contentDir, { recursive: true });
    await fs.writeFile(path.join(contentDir, hash), payload);

    const url = buildUmedaBookFileUrl('kos', {
      path: 'books/sample.pdf',
      revision: 1,
      hash,
      size: payload.byteLength,
    });

    const head = await state.handler!(new Request(url, {
      method: 'HEAD',
      headers: { Origin: 'http://localhost:5174' },
    }));
    expect(head.status).toBe(200);
    expect(head.headers.get('accept-ranges')).toBe('bytes');
    expect(head.headers.get('content-length')).toBe(String(payload.byteLength));
    expect(head.headers.get('access-control-allow-origin')).toBe('http://localhost:5174');

    const partial = await state.handler!(new Request(url, {
      method: 'GET',
      headers: { Origin: 'http://localhost:5174', Range: 'bytes=0-7' },
    }));
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe(`bytes 0-7/${payload.byteLength}`);
    expect(await partial.text()).toBe('%PDF-1.7');

    const outOfRange = await state.handler!(new Request(url, {
      method: 'GET',
      headers: { Origin: 'http://localhost:5174', Range: 'bytes=999-1200' },
    }));
    expect(outOfRange.status).toBe(416);
    expect(outOfRange.headers.get('content-range')).toBe(`bytes */${payload.byteLength}`);
  });

  it('streams individual EPUB zip entries with CORS headers', async () => {
    const zip = new JSZip();
    zip.file('META-INF/container.xml', '<container/>');
    zip.file('OEBPS/ch1.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><body>Hello</body></html>');
    const epubBytes = await zip.generateAsync({ type: 'uint8array' });
    const hash = sha256(epubBytes);
    const blobDir = path.join(state.userData, 'kos-library', 'book-blobs');
    await fs.mkdir(blobDir, { recursive: true });
    await fs.writeFile(path.join(blobDir, `${hash}.epub`), epubBytes);

    const baseUrl = buildUmedaEpubBaseUrl('kos', {
      path: 'books/demo.epub',
      revision: 1,
      hash,
      size: epubBytes.byteLength,
    });
    const res = await state.handler!(new Request(`${baseUrl}OEBPS/ch1.xhtml`, {
      method: 'GET',
      headers: { Origin: 'http://localhost:5174' },
    }));
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:5174');
    expect(res.headers.get('content-type')).toContain('application/xhtml+xml');
    expect(await res.text()).toContain('Hello');
  });
});
