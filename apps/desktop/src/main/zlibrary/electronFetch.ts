/**
 * 走 Electron `net.request`（Chromium 网络栈，默认继承系统代理与证书），替代 `net.fetch`。
 *
 * Electron 的 `net.fetch` 在 `ClientRequest` 的 `response` 回调里直接把响应头交给 undici
 * `Headers.set` 且未捕获异常；当 Z-Library 下载节点返回含原始 UTF-8 中文书名的
 * `Content-Disposition`（码点 > 255，非法 ByteString）时，会作为主进程 `uncaughtException`
 * 直接让整个应用崩溃退出。
 *
 * 本适配保留手动重定向（凭据只在白名单内发送的边界由调用方把控）、POST 表单、流式背压、
 * AbortSignal 取消以及可选的独立 Proxy 分区会话；同时把非 Latin-1 响应头按 UTF-8 字节安全
 * 转存并兜底捕获一切回调异常。
 */
import { net, session } from 'electron';
import type { ZlibraryFetch } from './client';
import { parseProxyUrl, toElectronProxyRules } from './domains';

export type ElectronRequestFactory = (options: Electron.ClientRequestConstructorOptions) => Electron.ClientRequest;

export interface ElectronZlibraryFetchOptions {
  /** 返回当前配置的独立 Proxy URL；空串表示继承系统 Proxy。 */
  getProxyUrl?: () => string | Promise<string>;
  /** 测试注入用：返回隔离的 Electron Session。 */
  getProxySession?: () => Pick<Electron.Session, 'setProxy'>;
}

const ZLIBRARY_PROXY_PARTITION = 'zlibrary-proxy';
const sessionProxyState = new WeakMap<Pick<Electron.Session, 'setProxy'>, { applied: string; queue: Promise<void> }>();

function appendSafeHeader(headers: Headers, name: string, raw: string): void {
  // Chromium 的 IncomingMessage 会把未编码的 UTF-8 响应头解码成码点 > 255 的字符串；
  // undici Headers 只接受 Latin-1 ByteString，先转回原始字节序列再写入。
  const latin1 = /[^\u0000-\u00ff]/.test(raw) ? Buffer.from(raw, 'utf8').toString('latin1') : raw;
  try {
    headers.append(name, latin1);
  } catch {
    // 忽略含控制字符或非法字段名的畸形头，不让它中断正常下载或击穿进程。
  }
}

function encodeRedirectLocation(location: string, baseUrl: string): string {
  if (!/[^\u0000-\u00ff]/.test(location)) return location;
  try {
    return new URL(location, baseUrl).toString();
  } catch {
    return Buffer.from(location, 'utf8').toString('latin1');
  }
}

function normalizeRequestBody(body: BodyInit | null | undefined): Buffer | undefined {
  if (body === null || body === undefined) return undefined;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), 'utf8');
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  throw new TypeError('Unsupported Z-Library request body type');
}

export function createElectronZlibraryFetch(
  requestFactory: ElectronRequestFactory = (options) => net.request(options),
  fetchOptions: ElectronZlibraryFetchOptions = {},
): ZlibraryFetch {
  const resolveRequestSession = async (): Promise<Electron.Session | undefined> => {
    if (!fetchOptions.getProxyUrl) return undefined;
    const raw = (await fetchOptions.getProxyUrl()).trim();
    if (!raw) return undefined;
    const normalized = parseProxyUrl(raw);
    if (!normalized) throw new Error('Invalid proxy URL');
    const proxySession = fetchOptions.getProxySession
      ? fetchOptions.getProxySession()
      : session.fromPartition(ZLIBRARY_PROXY_PARTITION, { cache: false });
    let state = sessionProxyState.get(proxySession);
    if (!state) {
      state = { applied: '', queue: Promise.resolve() };
      sessionProxyState.set(proxySession, state);
    }
    if (normalized !== state.applied) {
      const targetState = state;
      const next = targetState.queue.then(async () => {
        if (normalized === targetState.applied) return;
        await proxySession.setProxy({ mode: 'fixed_servers', proxyRules: toElectronProxyRules(normalized) });
        targetState.applied = normalized;
      });
      targetState.queue = next.catch(() => undefined);
      await next;
    }
    return proxySession as Electron.Session;
  };

  return async (url: string, init: RequestInit = {}): Promise<Response> => {
    const signal = init.signal;
    if (signal?.aborted) throw new Error('Request aborted');
    const requestSession = await resolveRequestSession();
    if (signal?.aborted) throw new Error('Request aborted');

    return new Promise<Response>((resolve, reject) => {
      let settled = false;
      let request: Electron.ClientRequest | null = null;
      let abortStream: (() => void) | null = null;
      const detach = () => signal?.removeEventListener('abort', onAbort);
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        detach();
        reject(error);
      };
      const abortRequest = () => {
        try { request?.abort(); } catch { /* ignore */ }
      };
      const onAbort = () => {
        fail(new Error('Request aborted'));
        abortStream?.();
        abortRequest();
      };

      if (signal?.aborted) {
        fail(new Error('Request aborted'));
        return;
      }

      try {
        const method = (init.method ?? 'GET').toUpperCase();
        const redirect = init.redirect === 'follow' || init.redirect === 'error' ? init.redirect : 'manual';
        const bodyBuffer = normalizeRequestBody(init.body);
        request = requestFactory({
          url,
          method,
          redirect,
          useSessionCookies: false,
          ...(requestSession ? { session: requestSession } : {}),
        });
        if (init.headers) {
          new Headers(init.headers).forEach((value, name) => {
            request!.setHeader(name, value);
          });
        }

        request.on('error', (error) => {
          fail(error instanceof Error ? error : new Error(String(error)));
        });
        request.on('abort', () => {
          fail(new Error('Request aborted'));
        });
        request.once('close', () => {
          fail(new Error('Request closed'));
        });

        request.on('redirect', (statusCode, _method, redirectUrl) => {
          if (settled) return;
          try {
            const headers = new Headers();
            appendSafeHeader(headers, 'location', encodeRedirectLocation(redirectUrl, url));
            const status = statusCode >= 300 && statusCode < 400 ? statusCode : 302;
            const response = new Response(null, { status, headers });
            settled = true;
            detach();
            resolve(response);
            abortRequest();
          } catch (error) {
            fail(error instanceof Error ? error : new Error(String(error)));
            abortRequest();
          }
        });

        request.on('response', (incoming) => {
          if (settled) return;
          try {
            const status = incoming.statusCode;
            if (status < 200 || status > 599) throw new Error(`Invalid HTTP status: ${status}`);
            const headers = new Headers();
            for (const [name, values] of Object.entries(incoming.headers ?? {})) {
              if (Array.isArray(values)) {
                for (const value of values) appendSafeHeader(headers, name, value);
              } else if (typeof values === 'string') {
                appendSafeHeader(headers, name, values);
              }
            }

            const nullBody = status === 204 || status === 205 || status === 304;
            const streamLike = incoming as Electron.IncomingMessage & { pause?: () => void; resume?: () => void };
            let body: ReadableStream<Uint8Array> | null = null;
            if (nullBody) {
              detach();
              streamLike.resume?.();
            } else {
              let streamClosed = false;
              body = new ReadableStream<Uint8Array>(
                {
                  start(controller) {
                    const close = () => {
                      if (streamClosed) return;
                      streamClosed = true;
                      abortStream = null;
                      detach();
                      controller.close();
                    };
                    const errorOut = (error: Error) => {
                      if (streamClosed) return;
                      streamClosed = true;
                      abortStream = null;
                      detach();
                      controller.error(error);
                    };
                    abortStream = () => errorOut(new Error('Request aborted'));
                    incoming.on('data', (chunk: Buffer) => {
                      if (streamClosed) return;
                      controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
                      if ((controller.desiredSize ?? 1) <= 0) streamLike.pause?.();
                    });
                    incoming.once('end', close);
                    incoming.once('error', (error: Error) => {
                      errorOut(error instanceof Error ? error : new Error(String(error)));
                    });
                    incoming.once('aborted', () => {
                      errorOut(new Error('Response aborted'));
                    });
                  },
                  pull() {
                    if (!streamClosed) streamLike.resume?.();
                  },
                  cancel() {
                    streamClosed = true;
                    abortStream = null;
                    detach();
                    abortRequest();
                  },
                },
                { highWaterMark: 64 * 1024, size: (chunk) => chunk.byteLength },
              );
            }

            const response = new Response(body, { status, headers });
            settled = true;
            resolve(response);
          } catch (error) {
            fail(error instanceof Error ? error : new Error(String(error)));
            abortRequest();
          }
        });

        signal?.addEventListener('abort', onAbort, { once: true });
        if (bodyBuffer !== undefined) request.end(bodyBuffer);
        else request.end();
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
        abortRequest();
      }
    });
  };
}
