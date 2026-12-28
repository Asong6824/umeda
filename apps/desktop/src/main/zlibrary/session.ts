/**
 * Z-Library 会话存储：只落「镜像 + 用户 ID + 系统安全存储加密后的 userkey」。
 *
 * 密码永不落盘、永不进日志、模型与任务记录；主进程只在用户点击登录的那一次请求里持有它。
 * 系统安全存储不可用时拒绝保存，不降级成明文。
 */
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { safeStorage } from 'electron';
import { parseAllowedOrigin, type ZlibraryDomainPolicy } from './domains';
import type { ZlibraryCredentials } from './client';

export interface ZlibrarySession { origin: string; credentials: ZlibraryCredentials }
export class ZlibrarySessionError extends Error {}

const SEAL_PREFIX = 'safe-storage:v1:';
const directory = (userData: string) => path.join(userData, 'zlibrary');
const sessionFile = (userData: string) => path.join(directory(userData), 'session.json');
const originFile = (userData: string) => path.join(directory(userData), 'origin.json');

export function createZlibrarySessionStore(userData: string) {
  return {
    async read(policy?: ZlibraryDomainPolicy): Promise<ZlibrarySession | null> {
      let raw: string;
      try { raw = await fs.readFile(sessionFile(userData), 'utf8'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
      let stored: Record<string, unknown>;
      try { stored = JSON.parse(raw) as Record<string, unknown>; } catch { return null; }
      const origin = parseAllowedOrigin(stored.origin, policy);
      const userId = typeof stored.userId === 'string' ? stored.userId : '';
      const sealed = typeof stored.sealed === 'string' && stored.sealed.startsWith(SEAL_PREFIX) ? stored.sealed.slice(SEAL_PREFIX.length) : '';
      if (stored.version !== 1 || !origin || !userId || !sealed || !safeStorage.isEncryptionAvailable()) return null;
      try {
        const userKey = safeStorage.decryptString(Buffer.from(sealed, 'base64'));
        return userKey ? { origin, credentials: { userId, userKey } } : null;
      } catch { return null; }
    },
    async save(origin: string, credentials: ZlibraryCredentials, policy?: ZlibraryDomainPolicy): Promise<void> {
      const allowed = parseAllowedOrigin(origin, policy);
      if (!allowed) throw new ZlibrarySessionError('ZLIB_UNAVAILABLE');
      if (!safeStorage.isEncryptionAvailable()) throw new ZlibrarySessionError('ZLIB_SECURE_STORAGE_UNAVAILABLE');
      await fs.mkdir(directory(userData), { recursive: true, mode: 0o700 });
      const sealed = SEAL_PREFIX + safeStorage.encryptString(credentials.userKey).toString('base64');
      const temporary = path.join(directory(userData), `.session-${randomUUID()}.tmp`);
      try {
        await fs.writeFile(temporary, JSON.stringify({ version: 1, origin: allowed, userId: credentials.userId, sealed }), { flag: 'wx', mode: 0o600 });
        await fs.rename(temporary, sessionFile(userData));
      } finally { await fs.unlink(temporary).catch(() => undefined); }
    },
    async clear(): Promise<void> { await fs.rm(sessionFile(userData), { force: true }); },
    /** 用户选定的镜像；不是秘密，未登录时也要记住。 */
    async readOrigin(policy?: ZlibraryDomainPolicy): Promise<string | null> {
      try { return parseAllowedOrigin((JSON.parse(await fs.readFile(originFile(userData), 'utf8')) as { origin?: unknown }).origin, policy); }
      catch { return null; }
    },
    async saveOrigin(origin: string, policy?: ZlibraryDomainPolicy): Promise<void> {
      const allowed = parseAllowedOrigin(origin, policy);
      if (!allowed) throw new ZlibrarySessionError('ZLIB_UNAVAILABLE');
      await fs.mkdir(directory(userData), { recursive: true, mode: 0o700 });
      const temporary = path.join(directory(userData), `.origin-${randomUUID()}.tmp`);
      try {
        await fs.writeFile(temporary, JSON.stringify({ version: 1, origin: allowed }), { flag: 'wx', mode: 0o600 });
        await fs.rename(temporary, originFile(userData));
      } finally { await fs.unlink(temporary).catch(() => undefined); }
    },
  };
}
