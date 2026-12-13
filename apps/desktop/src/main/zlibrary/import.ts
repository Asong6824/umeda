/**
 * 把下载完成的暂存文件写入托管资料库目录。
 *
 * 复用资料库既有边界：路径必须过 isVaultPath（无隐藏段、无 ..、无反斜杠与控制字符、
 * 无凭据扩展名），写入永不覆盖已有文件，内容按 sha256 去重。文件落盘后由既有 Vault
 * 同步与资料服务接手，本模块不另建同步链路。
 */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { isVaultPath } from '@cindy/device-link';

export const ZLIBRARY_SHELF_FOLDER = '书籍';
export class ZlibraryImportError extends Error {}

/** 远端书名不可信：去掉路径分隔符、控制字符与首尾点，保留可读部分。 */
export function safeBookName(title: string, extension: string): string {
  // A segment that starts with a dot is a hidden file the library never mirrors, so every
  // leading dot and space goes; separators inside the name are already gone.
  const cleaned = title.replace(/[\\/\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 120);
  const extensionName = extension.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 10);
  return `${cleaned || 'book'}${extensionName ? `.${extensionName}` : ''}`;
}

async function resolveDirectory(root: string, relative: string): Promise<string> {
  const realRoot = await fs.realpath(root);
  let directory = realRoot;
  for (const part of relative.split('/').slice(0, -1)) {
    directory = path.join(directory, part);
    await fs.mkdir(directory).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new ZlibraryImportError('ZLIBRARY_UNSAFE_DIRECTORY');
  }
  return directory;
}

async function hashFile(target: string): Promise<string> {
  const digest = createHash('sha256');
  const handle = await fs.open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    for (let offset = 0; ;) {
      const buffer = Buffer.alloc(1024 * 1024);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      if (!bytesRead) break;
      digest.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
  } finally { await handle.close(); }
  return digest.digest('hex');
}

export interface ImportResult { path: string; hash: string; size: number; deduped: boolean }

/**
 * 复制并校验，绝不覆盖：目标已存在且内容相同则视为已入库（去重），内容不同则另起文件名。
 */
export async function importIntoVault(options: {
  vaultDirectory: string; staging: string; name: string; maxBytes: number;
}): Promise<ImportResult> {
  const base = `${ZLIBRARY_SHELF_FOLDER}/${options.name}`;
  if (!isVaultPath(base)) throw new ZlibraryImportError('ZLIBRARY_INVALID_PATH');
  const stat = await fs.stat(options.staging);
  if (!stat.isFile() || stat.size < 1 || stat.size > options.maxBytes) throw new ZlibraryImportError('ZLIBRARY_FILE_TOO_LARGE');
  const hash = await hashFile(options.staging);
  const directory = await resolveDirectory(options.vaultDirectory, base);
  for (let attempt = 0; attempt < 50; attempt++) {
    const extension = path.posix.extname(base), stem = base.slice(0, base.length - extension.length);
    const relative = attempt === 0 ? base : `${stem} (${attempt + 1})${extension}`;
    if (!isVaultPath(relative)) throw new ZlibraryImportError('ZLIBRARY_INVALID_PATH');
    const target = path.join(directory, path.posix.basename(relative));
    const temporary = path.join(directory, `.zlib-${randomUUID()}.tmp`);
    try {
      await fs.copyFile(options.staging, temporary, constants.COPYFILE_EXCL);
      const copied = await hashFile(temporary);
      if (copied !== hash) throw new ZlibraryImportError('ZLIBRARY_COPY_MISMATCH');
      await fs.link(temporary, target);
      const final = await hashFile(target);
      if (final !== hash) throw new ZlibraryImportError('ZLIBRARY_COPY_MISMATCH');
      return { path: relative, hash, size: stat.size, deduped: false };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      // 目标已存在：内容相同则不重复入库，不同则换下一个文件名。
      const existing = await fs.lstat(target);
      if (existing.isFile() && !existing.isSymbolicLink() && existing.size === stat.size && await hashFile(target) === hash) {
        return { path: relative, hash, size: stat.size, deduped: true };
      }
    } finally { await fs.rm(temporary, { force: true }).catch(() => undefined); }
  }
  throw new ZlibraryImportError('ZLIBRARY_NAME_EXHAUSTED');
}
