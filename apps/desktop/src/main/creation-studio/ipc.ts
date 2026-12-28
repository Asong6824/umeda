import { BrowserWindow, ipcMain } from 'electron';
import {
  CREATION_AVAILABLE_CHANNEL,
  CREATION_CHANGED_CHANNEL,
  CREATION_EXECUTE_CHANNEL,
  type CreationRequest,
} from '@umeda/maker-shared/creation-studio';
import { onQuit } from '../lifecycle';
import { createLogger } from '../logger';
import { assertTrustedAppRendererEvent, isTrustedAppRendererWindow } from '../security/trustedAppRenderer';
import { throwIpcError } from '../utils/ipcValidate';
import { isIpcError } from '../../shared/ipc-errors';
import {
  executeCreationStudioRequest,
  isCreationStudioAvailable,
  setCreationStudioChangeListener,
  stopCreationStudio,
} from './service';
import { configureCreationSyncNotification } from './sync';

const log = createLogger('creation-studio');

export function registerCreationStudioIpc(): void {
  onQuit('creation-studio', stopCreationStudio);

  ipcMain.handle(CREATION_AVAILABLE_CHANNEL, (event) => {
    assertTrustedAppRendererEvent(event);
    return isCreationStudioAvailable();
  });

  ipcMain.handle(CREATION_EXECUTE_CHANNEL, async (event, request: CreationRequest) => {
    assertTrustedAppRendererEvent(event);
    if (!isCreationStudioAvailable()) {
      throwIpcError('PRECONDITION_FAILED', 'Creation studio unavailable');
    }
    if (!request || typeof request !== 'object' || typeof request.operation !== 'string') {
      throwIpcError('INVALID_PARAMS', 'Invalid creation studio request');
    }
    try {
      const result = await executeCreationStudioRequest(request);
      if (
        result.ok === false
        && result.errorCode !== 'BLOG_VALIDATION_FAILED'
        && result.errorCode !== 'STAMPS_VALIDATION_FAILED'
      ) {
        const code = result.errorCode === 'CREATION_NOT_FOUND'
          ? 'NOT_FOUND'
          : result.errorCode === 'CREATION_INVALID_INPUT'
            ? 'INVALID_PARAMS'
            : 'PRECONDITION_FAILED';
        throwIpcError(code, result.hint || String(result.errorCode));
      }
      return result;
    } catch (error) {
      if (isIpcError(error)) throw error;
      throwIpcError('INTERNAL', 'Creation studio request failed');
    }
  });

  const broadcastChanged = () => {
    for (const window of BrowserWindow.getAllWindows()) {
      try {
        if (isTrustedAppRendererWindow(window)) {
          window.webContents.send(CREATION_CHANGED_CHANNEL);
        }
      } catch {
        log.warn('creation studio invalidation could not reach a renderer');
      }
    }
  };

  setCreationStudioChangeListener(broadcastChanged);
  configureCreationSyncNotification(broadcastChanged);
}
