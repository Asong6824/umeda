import { lstat, mkdir, unlink } from 'node:fs/promises';
import { createConnection, createServer, type Socket } from 'node:net';
import { CLIP_LIMIT, CLIP_PROTOCOL } from '../../../extensions/umeda-web-clipper/protocol.mjs';
import { withCrossProcessLock } from '../device-link/crossProcessLock';
import type { LibraryService } from '@cindy/kos-workbench/library/service';

const errors = new Map([
  ['INVALID_WEB_CLIP', 'INVALID_CLIP'], ['WEB_CLIP_TOO_LARGE', 'INVALID_CLIP'],
  ['WEB_CLIP_VAULT_REQUIRED', 'LIBRARY_UNAVAILABLE'], ['WEB_CLIP_VAULT_AMBIGUOUS', 'LIBRARY_UNAVAILABLE'],
  ['KOS_LIBRARY_UNAVAILABLE', 'LIBRARY_UNAVAILABLE'], ['KOS_LIBRARY_STOPPED', 'LIBRARY_UNAVAILABLE'],
  ['WEB_CLIP_CANCELLED', 'LIBRARY_UNAVAILABLE'],
  ['WEB_CLIP_RESTORE_REQUIRED', 'RESTORE_REQUIRED'],
]);

async function ensurePrivateDirectory(directory: string) {
  try { await mkdir(directory, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o700) throw new Error('CLIPPER_DIRECTORY_UNSAFE');
}

function probe(socketPath: string) {
  return new Promise<boolean>((resolve, reject) => {
    const socket = createConnection(socketPath);
    socket.setTimeout(500, () => socket.destroy(new Error('CLIPPER_PROBE_TIMEOUT')));
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ECONNREFUSED' || error.code === 'ENOENT') resolve(false);
      else reject(error);
    });
  });
}

export async function startWebClipperSocket({ directory, socketPath, save, signal }: {
  directory: string; socketPath: string; signal: AbortSignal;
  save(clip: unknown, signal: AbortSignal): ReturnType<LibraryService['saveWebClip']>;
}) {
  await ensurePrivateDirectory(directory);
  return withCrossProcessLock(socketPath + '.lock', { label: 'umeda-web-clipper' }, async status => {
    if (!status.held || signal.aborted) return false;
    // Only remove a stale socket in the private directory, under the same lock
    // every instance uses to bind. A live desktop keeps its existing binding.
    const prior = await lstat(socketPath).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    });
    if (prior) {
      if (!prior.isSocket() || prior.uid !== process.getuid?.()) throw new Error('CLIPPER_ADDRESS_UNSAFE');
      if (await probe(socketPath)) return false;
      await unlink(socketPath);
    }
    const sockets = new Set<Socket>();
    let pending = 0;
    const server = createServer({ allowHalfOpen: true }, socket => {
      if (sockets.size >= 8 || signal.aborted) { socket.destroy(); return; }
      sockets.add(socket);
      const request = new AbortController();
      const timer = setTimeout(() => socket.destroy(), 15_000);
      socket.on('error', () => {});
      socket.once('close', () => { request.abort(); clearTimeout(timer); sockets.delete(socket); });
      const chunks: Buffer[] = [];
      let size = 0;
      socket.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > CLIP_LIMIT) socket.destroy(); else chunks.push(chunk);
      });
      socket.on('end', () => {
        if (!size || socket.destroyed) { socket.end(); return; }
        const reply = (value: object) => { if (!socket.destroyed) socket.end(JSON.stringify({ protocol: CLIP_PROTOCOL, ...value })); };
        let input: { protocol?: unknown; clip?: unknown };
        try { input = JSON.parse(Buffer.concat(chunks, size).toString('utf8')); }
        catch { reply({ ok: false, error: 'INVALID_CLIP' }); return; }
        if (input?.protocol !== CLIP_PROTOCOL || !input.clip || typeof input.clip !== 'object' || Array.isArray(input.clip)
          || Object.keys(input).some(key => key !== 'protocol' && key !== 'clip')) {
          reply({ ok: false, error: 'INVALID_CLIP' }); return;
        }
        if (pending >= 4) { reply({ ok: false, error: 'BUSY' }); return; }
        pending++;
        void (async () => {
          try {
            // Only one domain action; never accept a browser-supplied command,
            // path or destination vault. Return no snapshot or local metadata.
            const result = await save(input.clip, request.signal);
            reply({ ok: true, kind: result.kind, outcome: result.outcome });
          } catch (error) {
            reply({ ok: false, error: errors.get((error as Error)?.message) ?? 'SAVE_FAILED' });
          } finally { pending--; }
        })();
      });
    });
    const stop = () => {
      for (const socket of sockets) socket.destroy();
      if (server.listening) server.close();
      signal.removeEventListener('abort', stop);
    };
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, () => { server.removeListener('error', reject); resolve(); });
    });
    server.on('error', stop);
    if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
    return !signal.aborted;
  }, signal);
}
