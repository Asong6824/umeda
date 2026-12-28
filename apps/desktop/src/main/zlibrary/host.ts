/**
 * Agent helper 工具与图形界面共用的宿主实现。
 *
 * 两者走同一套校验、同一套下载与入库、同一份回执；Agent 侧只多一层「不许代填账号密码」：
 * 登录、登出、镜像信任与 Proxy 配置只接受界面发起的请求。
 */
import { app } from 'electron';
import type { ZlibraryRequest } from '@umeda/mcps';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState';
import { activeSelfHostedRelay } from '../device-link/selfHostedRelayRouting';
import { wakeKosLibrary } from '../kos-library/ipc';
import { wakeVaultSync } from '../vault-sync/wake';
import { createZlibraryConfigStore } from './config';
import { createZlibraryService } from './service';
import { createElectronZlibraryFetch } from './electronFetch';
import { ZlibraryError } from './client';
import { ZlibrarySessionError } from './session';
import { ZlibraryImportError } from './import';

export const ZLIBRARY_HINTS: Record<string, string> = {
  ZLIB_AUTH_REQUIRED: '请先在书架的「找书」里登录 Z-Library 账号；Agent 不能代填账号密码。',
  ZLIB_SESSION_EXPIRED: 'Z-Library 登录已失效，请主人在书架的「找书」里重新登录。',
  ZLIB_LOGIN_REJECTED: '登录被拒绝，请核对邮箱和密码。',
  ZLIB_BOT_PROTECTION: '当前镜像要求浏览器验证，请稍后重试或更换镜像。',
  ZLIB_REJECTED: 'Z-Library 拒绝了这次请求（可能是今日下载额度已用完）。',
  ZLIB_UNAVAILABLE: '连接 Z-Library 失败，请检查网络或 Proxy 后重试。',
  ZLIB_TIMEOUT: 'Z-Library 镜像在限定时间内没有回应，请重试或换用其他镜像。',
  ZLIB_INVALID_RESPONSE: 'Z-Library 返回了无法识别的数据。',
  ZLIB_BUSY: '已有下载在进行，请等它完成。',
  ZLIB_LIBRARY_UNAVAILABLE: '资料库尚未连接，无法保存书籍。',
  ZLIB_SECURE_STORAGE_UNAVAILABLE: '系统安全存储不可用，无法保存登录状态。',
  ZLIB_INVALID_MIRROR: '请输入有效的 HTTPS 镜像域名（例如 mirror.example），不要包含路径、端口或账号密码。',
  ZLIB_MIRROR_ALREADY_BUILTIN: '这个域名已经是内置镜像，不需要重复添加。',
  ZLIB_MIRROR_UNVERIFIED: '无法验证该镜像的 Z-Library EAPI 响应（或它跳转到了其他域名），请检查域名或 Proxy。',
  ZLIB_INVALID_PROXY: '请输入有效的 Proxy 地址（支持 http、https、socks5、socks5h，不含账号密码与路径）。',
  ZLIB_INVALID_MANIFEST: '请输入有效的 HTTPS 镜像清单地址（不含账号密码）。',
  ZLIB_MANIFEST_FAILED: '拉取远端镜像清单失败或清单中没有可用域名，请检查地址与网络。',
};

export function createHostZlibraryService() {
  const route = activeSelfHostedRelay();
  const owner = activeOwnerScopeKey();
  const userData = app.getPath('userData');
  const configStore = createZlibraryConfigStore(userData);
  return createZlibraryService({
    userData,
    baseUrl: route?.baseUrl ?? '',
    fetch: createElectronZlibraryFetch(undefined, {
      getProxyUrl: () => configStore.readProxyUrl(),
    }),
    isCurrent: () => !isAppSessionBoundaryPending() && !!owner && activeOwnerScopeKey() === owner,
    afterImport: () => { wakeVaultSync(); wakeKosLibrary(); },
  });
}

export function zlibraryFailure(error: unknown): { ok: false; errorCode: string; hint: string } {
  const code = error instanceof ZlibraryError || error instanceof ZlibrarySessionError || error instanceof ZlibraryImportError
    ? error.message : 'ZLIB_UNAVAILABLE';
  return { ok: false, errorCode: code, hint: ZLIBRARY_HINTS[code] ?? 'Z-Library 暂时不可用。' };
}

/** Agent 工具入口：只放行查询与下载，不放行登录、登出、镜像信任与网络配置。 */
export async function executeZlibraryRequest(request: ZlibraryRequest): Promise<Record<string, unknown>> {
  try {
    const service = createHostZlibraryService();
    if (request.operation === 'search') {
      return await service.call({ operation: 'search', query: request.query, page: request.page, limit: request.limit, exact: request.exact,
        yearFrom: request.year_from, yearTo: request.year_to, languages: request.languages, extensions: request.extensions, order: request.order });
    }
    if (request.operation === 'feed') return await service.call({ operation: 'feed', kind: request.kind, page: request.page });
    if (request.operation === 'quota') return await service.call({ operation: 'quota' });
    if (request.operation === 'download') return await service.call({ operation: 'download', id: request.book_id, hash: request.hash, vault_id: request.vault_id });
    return { ok: false, errorCode: 'ZLIB_INVALID_RESPONSE', hint: '不支持的操作。' };
  } catch (error) { return zlibraryFailure(error); }
}
