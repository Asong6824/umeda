/** Developer setup: register only this unpacked extension with Chrome on macOS. */
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, rename, realpath, readFile, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NATIVE_HOST } from '../protocol.mjs';

const [, , profile, suppliedId, ...rest] = process.argv;
if (process.platform !== 'darwin' || Number(process.versions.node.split('.')[0]) < 22 || !profile || !isAbsolute(profile) || rest.length) {
  console.error('Usage on macOS: node native/install.mjs "/absolute/Umeda/userData" [unpacked Chrome extension ID]');
  process.exit(1);
}
const nativeDir = dirname(fileURLToPath(import.meta.url));
const appProfile = await realpath(profile);
if (!(await lstat(appProfile)).isDirectory()) throw new Error('Specify the running Umeda userData directory');
const extension = await realpath(join(nativeDir, '..'));
const id = suppliedId ?? createHash('sha256').update(extension).digest('hex').slice(0, 32)
  .replace(/./g, digit => String.fromCharCode(97 + parseInt(digit, 16)));
if (!/^[a-p]{32}$/.test(id)) throw new Error('Invalid Chrome extension ID');
const origin = 'chrome-extension://' + id + '/';
const home = homedir();
const directory = join(home, 'Library/Application Support/Umeda/web-clipper-native');
const registration = join(home, 'Library/Application Support/Google/Chrome/NativeMessagingHosts');
await mkdir(directory, { recursive: true, mode: 0o700 });
const info = await lstat(directory);
if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) throw new Error('Native host directory is not private');
await mkdir(registration, { recursive: true, mode: 0o700 });
const registrationInfo = await lstat(registration);
if (!registrationInfo.isDirectory() || registrationInfo.uid !== process.getuid() || (registrationInfo.mode & 0o022))
  throw new Error('Unsafe Chrome registration directory');
const launcher = join(directory, 'host');
const manifest = join(registration, NATIVE_HOST + '.json');
const existing = await lstat(manifest).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
if (existing && (!existing.isFile() || existing.uid !== process.getuid() || existing.size > 4096 || JSON.parse(await readFile(manifest, 'utf8')).path !== launcher))
  throw new Error('An unrelated native host is already registered under this name');
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
async function atomic(file, data, mode) {
  const temp = file + '.' + randomUUID();
  await writeFile(temp, data, { flag: 'wx', mode });
  try { await rename(temp, file); }
  finally { await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
}
await atomic(launcher, '#!/bin/sh\nexec ' + [await realpath(process.execPath), join(nativeDir, 'host.mjs'), appProfile, origin].map(quote).join(' ') + ' "$@"\n', 0o700);
await atomic(manifest, JSON.stringify({ name: NATIVE_HOST, description: 'Save webpages to the local Umeda library', path: launcher, type: 'stdio', allowed_origins: [origin] }, null, 2) + '\n', 0o600);
console.log('Registered Umeda Web Clipper for Chrome: ' + id);
