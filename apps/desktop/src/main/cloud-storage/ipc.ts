import { BrowserWindow, ipcMain } from 'electron';
import {
  CLOUD_STORAGE_AVAILABLE_CHANNEL,
  CLOUD_STORAGE_CHANGED_CHANNEL,
  CLOUD_STORAGE_EXECUTE_CHANNEL,
  type CloudStorageRequest,
} from '@umeda/maker-shared/cloud-storage';
import { onQuit } from '../lifecycle';
import { createLogger } from '../logger';
import { assertTrustedAppRendererEvent, isTrustedAppRendererWindow } from '../security/trustedAppRenderer';
import { throwIpcError } from '../utils/ipcValidate';
import { isIpcError } from '../../shared/ipc-errors';
import {
  executeCloudStorageRequest,
  isCloudStorageAvailable,
  setCloudStorageChangeListener,
  stopCloudStorage,
} from './service';

const log = createLogger('cloud-storage');

export function registerCloudStorageIpc(): void {
  onQuit('cloud-storage', stopCloudStorage);

  ipcMain.handle(CLOUD_STORAGE_AVAILABLE_CHANNEL, (event) => {
    assertTrustedAppRendererEvent(event);
    return isCloudStorageAvailable();
  });

  ipcMain.handle(CLOUD_STORAGE_EXECUTE_CHANNEL, async (event, request: CloudStorageRequest) => {
    assertTrustedAppRendererEvent(event);
    if (!isCloudStorageAvailable()) {
      throwIpcError('PRECONDITION_FAILED', 'Cloud storage unavailable');
    }
    if (!request || typeof request !== 'object' || typeof request.operation !== 'string') {
      throwIpcError('INVALID_PARAMS', 'Invalid cloud storage request');
    }
    try {
      const result = await executeCloudStorageRequest(request);
      if (result.ok === false) {
        const code = result.errorCode === 'NOT_FOUND'
          ? 'NOT_FOUND'
          : result.errorCode === 'INVALID_INPUT' || result.errorCode === 'INVALID_CLIENT_JSON' || result.errorCode === 'INVALID_LOCAL_FILE'
            ? 'INVALID_PARAMS'
            : 'PRECONDITION_FAILED';
        throwIpcError(code, result.hint || String(result.errorCode));
      }
      return result;
    } catch (error) {
      if (isIpcError(error)) throw error;
      throwIpcError('INTERNAL', 'Cloud storage request failed');
    }
  });

  setCloudStorageChangeListener(() => {
    for (const window of BrowserWindow.getAllWindows()) {
      try {
        if (isTrustedAppRendererWindow(window)) {
          window.webContents.send(CLOUD_STORAGE_CHANGED_CHANNEL);
        }
      } catch {
        log.warn('cloud storage invalidation could not reach a renderer');
      }
    }
  });
}
