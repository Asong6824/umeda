import { createConnection } from 'node:net';
import { lstat } from 'node:fs/promises';
import { CLIP_LIMIT, CLIP_PROTOCOL } from '../protocol.mjs';
import { clipperAddress } from './socket-address.mjs';

async function firstMessage() {
  const buffer = Buffer.allocUnsafe(CLIP_LIMIT + 4);
  let size = 0, length;
  for await (const chunk of process.stdin.iterator({ destroyOnReturn: false })) {
    if (size + chunk.length > buffer.length) throw new Error('INVALID_CLIP');
    chunk.copy(buffer, size); size += chunk.length;
    if (length === undefined && size >= 4) length = buffer.readUInt32LE(0);
    if (length !== undefined && (!length || length > CLIP_LIMIT || size > length + 4)) throw new Error('INVALID_CLIP');
    if (length !== undefined && size === length + 4) return buffer.subarray(4, size);
  }
  throw new Error('INVALID_CLIP');
}

async function forward(profile, body) {
  const { directory, socketPath } = clipperAddress(profile);
  const dir = await lstat(directory), socket = await lstat(socketPath);
  if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o777) !== 0o700 || !socket.isSocket() || socket.uid !== process.getuid()) throw new Error('HOST_UNAVAILABLE');
  return new Promise((resolve, reject) => {
    const connection = createConnection(socketPath);
    const timer = setTimeout(() => connection.destroy(new Error('HOST_UNAVAILABLE')), 16_000);
    connection.once('close', () => clearTimeout(timer));
    connection.once('error', reject);
    connection.once('connect', () => connection.end(body));
    let reply = '';
    connection.setEncoding('utf8');
    connection.on('data', chunk => { reply += chunk; if (reply.length > 2048) connection.destroy(new Error('HOST_UNAVAILABLE')); });
    connection.on('end', () => {
      try { const result = JSON.parse(reply); if (result?.protocol !== CLIP_PROTOCOL) throw new Error(); resolve(result); }
      catch { reject(new Error('HOST_UNAVAILABLE')); }
    });
  });
}

let reply;
const [, , profile, expectedOrigin, browserOrigin] = process.argv;
try {
  if (browserOrigin !== expectedOrigin || !/^chrome-extension:\/\/[a-p]{32}\/$/.test(expectedOrigin ?? '')) throw new Error('HOST_UNAVAILABLE');
  const timer = setTimeout(() => process.stdin.destroy(new Error('INVALID_CLIP')), 4000);
  let body;
  try { body = await firstMessage(); }
  finally { clearTimeout(timer); process.stdin.pause(); }
  reply = await forward(profile, body);
} catch (error) {
  reply = { protocol: CLIP_PROTOCOL, ok: false, error: error?.message === 'INVALID_CLIP' ? 'INVALID_CLIP' : 'HOST_UNAVAILABLE' };
}
const encoded = Buffer.from(JSON.stringify(reply));
const header = Buffer.alloc(4); header.writeUInt32LE(encoded.length);
process.stdout.write(Buffer.concat([header, encoded]), () => process.exit(0));
