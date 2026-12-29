/**
 * ACP (Agent Client Protocol) JSON-RPC 2.0 stdio transport and client for `agy acp`.
 *
 * Uses strict LF-only NDJSON framing (matching Pi/Codex transports) so Unicode
 * U+2028/U+2029 inside JSON strings never split frames, with bounded frame size
 * and credential-redacted diagnostic logging.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

import { redactSensitiveText } from '@umeda/maker-shared/error-redaction';
import type { Logger } from '../../interfaces/logger.js';
import type {
  AcpJsonRpcError,
  AcpJsonRpcNotification,
  AcpJsonRpcRequest,
  AcpJsonRpcResponse,
} from './acp-types.js';

export interface AcpTransportCloseInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
  reason: string;
}

export interface AcpTransport {
  writeLine(line: string): Promise<void>;
  onLine(handler: (line: string) => void): () => void;
  onStderr?(handler: (line: string) => void): () => void;
  onClose(handler: (info: AcpTransportCloseInfo) => void): () => void;
  close(reason?: string): Promise<void>;
  readonly pid: number | undefined;
  isClosed(): boolean;
}

export interface AcpStdioTransportOptions {
  binaryPath: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  logger: Logger;
  onProcessSpawned?: (pid: number) => void | (() => void);
}

const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const CLOSE_GRACE_MS = 2_000;
const FORCE_KILL_TIMEOUT_MS = 3_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MAX_STARTUP_STDERR_CHARS = 2_000;

function attachLfReader(
  stream: NodeJS.ReadableStream,
  onLine: (line: string) => void,
  onOversized?: () => void,
): void {
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  let droppingOversized = false;

  const flush = (chunk: string) => {
    let idx = 0;
    while (idx < chunk.length) {
      const nl = chunk.indexOf('\n', idx);
      if (nl === -1) {
        const piece = chunk.slice(idx);
        if (!droppingOversized) {
          if (Buffer.byteLength(buffer, 'utf8') + Buffer.byteLength(piece, 'utf8') > MAX_FRAME_BYTES) {
            buffer = '';
            droppingOversized = true;
            onOversized?.();
          } else {
            buffer += piece;
          }
        }
        return;
      }
      const piece = chunk.slice(idx, nl);
      idx = nl + 1;
      if (droppingOversized) {
        droppingOversized = false;
        buffer = '';
        continue;
      }
      if (Buffer.byteLength(buffer, 'utf8') + Buffer.byteLength(piece, 'utf8') > MAX_FRAME_BYTES) {
        buffer = '';
        onOversized?.();
        continue;
      }
      const line = (buffer + piece).replace(/\r$/, '');
      buffer = '';
      if (line.length > 0) onLine(line);
    }
  };

  stream.on('data', (chunk: Buffer | string) => {
    const str = typeof chunk === 'string' ? chunk : decoder.write(chunk);
    if (str.length > 0) flush(str);
  });
  stream.on('end', () => {
    const tail = decoder.end();
    if (tail.length > 0) flush(tail);
    if (!droppingOversized && buffer.length > 0) {
      const line = buffer.replace(/\r$/, '');
      buffer = '';
      if (line.length > 0) onLine(line);
    }
  });
}

export function createAcpStdioTransport(opts: AcpStdioTransportOptions): AcpTransport {
  const child: ChildProcessWithoutNullStreams = spawn(opts.binaryPath, opts.args, {
    cwd: opts.cwd,
    env: opts.env as NodeJS.ProcessEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const lineHandlers = new Set<(line: string) => void>();
  const stderrHandlers = new Set<(line: string) => void>();
  const closeHandlers = new Set<(info: AcpTransportCloseInfo) => void>();

  let closed = false;
  let closePromise: Promise<void> | null = null;
  let exitResolved = false;
  let resolveExit: () => void = () => {};
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = () => {
      if (exitResolved) return;
      exitResolved = true;
      resolve();
    };
  });

  let spawnedCleanup: (() => void) | undefined;
  if (typeof child.pid === 'number') {
    const ret = opts.onProcessSpawned?.(child.pid);
    if (typeof ret === 'function') spawnedCleanup = ret;
  }

  const cleanupSpawnObserver = () => {
    const fn = spawnedCleanup;
    spawnedCleanup = undefined;
    try { fn?.(); } catch { /* ignore */ }
  };

  const emitClose = (info: AcpTransportCloseInfo) => {
    if (closed) return;
    closed = true;
    cleanupSpawnObserver();
    resolveExit();
    for (const handler of [...closeHandlers]) {
      try { handler(info); } catch { /* ignore */ }
    }
  };

  attachLfReader(
    child.stdout,
    (line) => {
      for (const handler of [...lineHandlers]) {
        try { handler(line); } catch { /* ignore */ }
      }
    },
    () => {
      opts.logger.warn('antigravity acp: dropped stdout frame exceeding 16 MiB');
    },
  );

  attachLfReader(child.stderr, (line) => {
    for (const handler of [...stderrHandlers]) {
      try { handler(line); } catch { /* ignore */ }
    }
  });

  child.on('error', (err) => {
    opts.logger.warn('antigravity acp process error', {
      error: redactSensitiveText(err.message),
    });
    emitClose({ code: null, signal: null, reason: `spawn error: ${err.message}` });
  });

  child.on('close', (code, signal) => {
    emitClose({
      code,
      signal,
      reason: signal ? `killed by ${signal}` : `exited with code ${code ?? 'null'}`,
    });
  });

  child.stdin.on('error', () => {
    // Broken pipe on shutdown is expected; writeLine rejects individually.
  });

  return {
    get pid() {
      return child.pid;
    },
    isClosed() {
      return closed;
    },
    writeLine(line: string): Promise<void> {
      if (closed || child.stdin.destroyed || !child.stdin.writable) {
        return Promise.reject(new Error('Antigravity ACP transport is closed'));
      }
      return new Promise<void>((resolve, reject) => {
        child.stdin.write(`${line}\n`, 'utf8', (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    },
    onLine(handler) {
      lineHandlers.add(handler);
      return () => { lineHandlers.delete(handler); };
    },
    onStderr(handler) {
      stderrHandlers.add(handler);
      return () => { stderrHandlers.delete(handler); };
    },
    onClose(handler) {
      closeHandlers.add(handler);
      return () => { closeHandlers.delete(handler); };
    },
    close(_reason?: string): Promise<void> {
      if (closePromise) return closePromise;
      closePromise = (async () => {
        if (exitResolved) return;
        try { child.stdin.end(); } catch { /* ignore */ }
        try { child.kill('SIGTERM'); } catch { /* ignore */ }

        let graceTimer: NodeJS.Timeout | undefined;
        await Promise.race([
          exitPromise,
          new Promise<void>((resolve) => {
            graceTimer = setTimeout(resolve, CLOSE_GRACE_MS);
            graceTimer.unref?.();
          }),
        ]);
        if (graceTimer) clearTimeout(graceTimer);

        if (!exitResolved) {
          try { child.kill('SIGKILL'); } catch { /* ignore */ }
          let killTimer: NodeJS.Timeout | undefined;
          await Promise.race([
            exitPromise,
            new Promise<void>((resolve) => {
              killTimer = setTimeout(resolve, FORCE_KILL_TIMEOUT_MS);
              killTimer.unref?.();
            }),
          ]);
          if (killTimer) clearTimeout(killTimer);
        }
      })();
      return closePromise;
    },
  };
}

export class AcpRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;
  readonly method?: string;

  constructor(err: AcpJsonRpcError, method?: string) {
    super(method ? `ACP ${method} failed (${err.code}): ${err.message}` : `ACP error (${err.code}): ${err.message}`);
    this.name = 'AcpRpcError';
    this.code = err.code;
    this.data = err.data;
    this.method = method;
  }
}

export interface AcpClientOptions {
  transport: AcpTransport;
  logger: Logger;
  onNotification?: (notification: AcpJsonRpcNotification) => void;
  onServerRequest?: (request: AcpJsonRpcRequest) => Promise<unknown>;
  onClose?: (info: AcpTransportCloseInfo) => void;
}

export class AcpClient {
  private readonly transport: AcpTransport;
  private readonly logger: Logger;
  private nextId = 1;
  private readonly pending = new Map<
    number | string,
    {
      method: string;
      resolve: (value: unknown) => void;
      reject: (err: Error) => void;
      timer?: NodeJS.Timeout;
    }
  >();
  private startupStderr = '';
  private receivedAnyResponse = false;
  private closed = false;
  private unsubscribers: Array<() => void> = [];

  constructor(private readonly opts: AcpClientOptions) {
    this.transport = opts.transport;
    this.logger = opts.logger;

    this.unsubscribers.push(
      this.transport.onLine((line) => this.handleLine(line)),
      this.transport.onClose((info) => this.handleClose(info)),
    );
    if (this.transport.onStderr) {
      this.unsubscribers.push(
        this.transport.onStderr((line) => {
          const clean = redactSensitiveText(line);
          if (!this.receivedAnyResponse && this.startupStderr.length < MAX_STARTUP_STDERR_CHARS) {
            this.startupStderr += (this.startupStderr ? '\n' : '') + clean;
            if (this.startupStderr.length > MAX_STARTUP_STDERR_CHARS) {
              this.startupStderr = this.startupStderr.slice(-MAX_STARTUP_STDERR_CHARS);
            }
          }
          this.logger.debug('antigravity acp stderr', { line: clean.slice(0, 500) });
        }),
      );
    }
  }

  get isClosed(): boolean {
    return this.closed || this.transport.isClosed();
  }

  getStartupStderr(): string {
    return this.startupStderr;
  }

  async request<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number; noTimeout?: boolean },
  ): Promise<T> {
    if (this.isClosed) {
      throw new Error(`ACP client is closed while sending ${method}`);
    }
    const id = this.nextId++;
    const payload: AcpJsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };

    return new Promise<T>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      if (!options?.noTimeout) {
        const timeoutMs = options?.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`ACP request timeout after ${timeoutMs}ms: ${method}`));
        }, timeoutMs);
        timer.unref?.();
      }

      this.pending.set(id, {
        method,
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });

      this.transport.writeLine(JSON.stringify(payload)).catch((err) => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        if (entry.timer) clearTimeout(entry.timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  async notify(method: string, params?: Record<string, unknown>): Promise<void> {
    if (this.isClosed) return;
    const payload: AcpJsonRpcNotification = {
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
    };
    await this.transport.writeLine(JSON.stringify(payload));
  }

  async close(reason?: string): Promise<void> {
    this.closed = true;
    this.rejectAllPending(new Error(reason ? `ACP client closed: ${reason}` : 'ACP client closed'));
    await this.transport.close(reason);
    for (const unsub of this.unsubscribers) {
      try { unsub(); } catch { /* ignore */ }
    }
    this.unsubscribers = [];
  }

  private handleLine(line: string): void {
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      msg = parsed as Record<string, unknown>;
    } catch {
      this.logger.debug('antigravity acp ignored non-json stdout line', {
        preview: redactSensitiveText(line).slice(0, 200),
      });
      return;
    }

    const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined && msg.id !== null;
    const hasMethod = typeof msg.method === 'string' && msg.method.length > 0;

    // 1. Response to one of our outgoing requests
    if (hasId && !hasMethod) {
      const resp = msg as unknown as AcpJsonRpcResponse;
      const key = resp.id!;
      const entry = this.pending.get(key);
      if (!entry) return;
      this.pending.delete(key);
      if (entry.timer) clearTimeout(entry.timer);
      this.receivedAnyResponse = true;
      if (resp.error) {
        entry.reject(new AcpRpcError(resp.error, entry.method));
      } else {
        entry.resolve(resp.result);
      }
      return;
    }

    // 2. Incoming request from Agent → Client (e.g., session/request_permission)
    if (hasId && hasMethod) {
      const req = msg as unknown as AcpJsonRpcRequest;
      void this.handleIncomingRequest(req);
      return;
    }

    // 3. Incoming notification from Agent → Client (e.g., session/update)
    if (hasMethod) {
      try {
        this.opts.onNotification?.(msg as unknown as AcpJsonRpcNotification);
      } catch (err) {
        this.logger.warn('antigravity acp notification handler failed', {
          method: msg.method,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  private async handleIncomingRequest(req: AcpJsonRpcRequest): Promise<void> {
    const sendResponse = async (resp: AcpJsonRpcResponse) => {
      if (this.isClosed) return;
      try {
        await this.transport.writeLine(JSON.stringify(resp));
      } catch {
        /* ignore write failure during shutdown */
      }
    };

    if (!this.opts.onServerRequest) {
      await sendResponse({
        jsonrpc: '2.0',
        id: req.id,
        error: { code: -32601, message: `Method not implemented by client: ${req.method}` },
      });
      return;
    }

    try {
      const result = await this.opts.onServerRequest(req);
      await sendResponse({
        jsonrpc: '2.0',
        id: req.id,
        result: result ?? null,
      });
    } catch (err) {
      await sendResponse({
        jsonrpc: '2.0',
        id: req.id,
        error: {
          code: -32000,
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }

  private handleClose(info: AcpTransportCloseInfo): void {
    this.closed = true;
    const stderrHint = this.startupStderr ? ` (${this.startupStderr.slice(0, 300)})` : '';
    this.rejectAllPending(new Error(`Antigravity ACP process ${info.reason}${stderrHint}`));
    try {
      this.opts.onClose?.(info);
    } catch {
      /* ignore */
    }
  }

  private rejectAllPending(error: Error): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(error);
    }
  }
}
