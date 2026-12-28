/**
 * Z-Library 非秘密网络偏好存储：自定义镜像、独立 Proxy 与远端清单缓存。
 *
 * 账号凭据仍只留在 `session.ts`（经 Electron safeStorage 加密），本文件不存任何密码或令牌；
 * Proxy URL 也拒绝内嵌账号密码，避免秘密明文落盘。
 */
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {
  isBuiltInMirror,
  parseManifestUrl,
  parseMirrorOrigin,
  parseProxyUrl,
  type ZlibraryDomainPolicy,
} from './domains';

export interface ZlibraryConfig {
  version: 1;
  userMirrors: string[];
  proxyUrl: string;
  manifestUrl: string;
  remoteMirrors: string[];
  remoteMirrorsUpdatedAt: number;
}

const DEFAULT_CONFIG: ZlibraryConfig = {
  version: 1,
  userMirrors: [],
  proxyUrl: '',
  manifestUrl: '',
  remoteMirrors: [],
  remoteMirrorsUpdatedAt: 0,
};

const directory = (userData: string) => path.join(userData, 'zlibrary');
const configFile = (userData: string) => path.join(directory(userData), 'config.json');

function sanitizeMirrors(raw: unknown, excludeBuiltIn: boolean): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const origin = parseMirrorOrigin(item);
    if (!origin) continue;
    if (excludeBuiltIn && isBuiltInMirror(origin)) continue;
    if (!out.includes(origin)) out.push(origin);
    if (out.length >= 64) break;
  }
  return out;
}

function normalizeConfig(raw: unknown): ZlibraryConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_CONFIG };
  const record = raw as Record<string, unknown>;
  const proxyUrl = parseProxyUrl(record.proxyUrl) ?? '';
  const manifestUrl = parseManifestUrl(record.manifestUrl) ?? '';
  const updatedAt = typeof record.remoteMirrorsUpdatedAt === 'number'
    && Number.isFinite(record.remoteMirrorsUpdatedAt)
    && record.remoteMirrorsUpdatedAt >= 0
    ? record.remoteMirrorsUpdatedAt
    : 0;
  return {
    version: 1,
    userMirrors: sanitizeMirrors(record.userMirrors, true),
    proxyUrl,
    manifestUrl,
    remoteMirrors: manifestUrl ? sanitizeMirrors(record.remoteMirrors, false) : [],
    remoteMirrorsUpdatedAt: manifestUrl ? updatedAt : 0,
  };
}

export function createZlibraryConfigStore(userData: string) {
  const read = async (): Promise<ZlibraryConfig> => {
    let raw: string;
    try { raw = await fs.readFile(configFile(userData), 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...DEFAULT_CONFIG };
      throw error;
    }
    try { return normalizeConfig(JSON.parse(raw)); }
    catch { return { ...DEFAULT_CONFIG }; }
  };

  const save = async (next: ZlibraryConfig): Promise<ZlibraryConfig> => {
    const normalized = normalizeConfig(next);
    await fs.mkdir(directory(userData), { recursive: true, mode: 0o700 });
    const temporary = path.join(directory(userData), `.config-${randomUUID()}.tmp`);
    try {
      await fs.writeFile(temporary, JSON.stringify(normalized, null, 2), { flag: 'wx', mode: 0o600 });
      await fs.rename(temporary, configFile(userData));
    } finally {
      await fs.unlink(temporary).catch(() => undefined);
    }
    return normalized;
  };

  const update = async (mutate: (current: ZlibraryConfig) => ZlibraryConfig): Promise<ZlibraryConfig> =>
    await save(mutate(await read()));

  return {
    read,
    save,
    update,
    async readPolicy(): Promise<ZlibraryDomainPolicy> {
      const cfg = await read();
      return { userMirrors: cfg.userMirrors, remoteMirrors: cfg.remoteMirrors };
    },
    async readProxyUrl(): Promise<string> {
      return (await read()).proxyUrl;
    },
  };
}
export type ZlibraryConfigStore = ReturnType<typeof createZlibraryConfigStore>;
