/**
 * Z-Library 的渲染进程入口。只接受受信任窗口的请求；错误只回代码与中文提示，
 * 不回堆栈、凭据、镜像 Cookie 或本机绝对路径。
 */
import { ipcMain } from 'electron';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer';
import { createHostZlibraryService, zlibraryFailure } from './host';
import type { ZlibraryRequest } from './service';

export const ZLIBRARY_CHANNEL = 'zlibrary:request';

export function registerZlibraryIpc(): void {
  ipcMain.handle(ZLIBRARY_CHANNEL, async (event, request: unknown) => {
    assertTrustedAppRendererEvent(event);
    try {
      return { ok: true, result: await createHostZlibraryService().call(request as ZlibraryRequest) };
    } catch (error) { const failure = zlibraryFailure(error); return { ok: false, error: failure.errorCode, hint: failure.hint }; }
  });
}
