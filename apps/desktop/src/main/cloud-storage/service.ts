import * as fsp from 'node:fs/promises';
import path from 'node:path';
import { app, BrowserWindow, dialog, safeStorage, shell } from 'electron';
import type { CloudStorageRequest, CloudStorageResponse } from '@umeda/maker-shared/cloud-storage';
import { activeSelfHostedRelay } from '../device-link/selfHostedRelayRouting';
import { createLogger } from '../logger';
import { CloudCredentialError, GoogleDriveCredentialStore, parseGoogleOAuthClientJson } from './credentials';
import { CloudStorageError, GoogleDriveClient } from './googleDriveClient';

const log = createLogger('cloud-storage');

let clientInstance: GoogleDriveClient | null = null;
let changeListener: (() => void) | undefined;

const STATUS_CHANGING_OPS = new Set<CloudStorageRequest['operation']>([
  'import_client_json',
  'configure_client',
  'update_config',
  'authorize',
  'cancel_authorize',
  'disconnect',
]);

export function isCloudStorageAvailable(): boolean {
  return activeSelfHostedRelay()?.authMode === 'none';
}

export function setCloudStorageChangeListener(listener: () => void): void {
  changeListener = listener;
}

export function getCloudStorageClient(): GoogleDriveClient {
  if (!clientInstance) {
    const storePath = path.join(app.getPath('userData'), 'cloud-storage', 'google-drive.json');
    const credentialStore = new GoogleDriveCredentialStore(storePath, safeStorage);
    clientInstance = new GoogleDriveClient({
      credentials: credentialStore,
      openExternal: (url) => shell.openExternal(url),
    });
  }
  return clientInstance;
}

export function stopCloudStorage(): void {
  clientInstance?.cancelAuthorize();
  clientInstance = null;
}

function notifyChanged(): void {
  try {
    changeListener?.();
  } catch {
    log.warn('cloud storage change listener failed');
  }
}

export async function executeCloudStorageRequest(request: CloudStorageRequest): Promise<CloudStorageResponse> {
  if (!isCloudStorageAvailable()) {
    return { ok: false, errorCode: 'CLOUD_STORAGE_UNAVAILABLE', hint: '云存储仅在个人 Umeda 模式下可用。' };
  }

  const client = getCloudStorageClient();
  try {
    let response: CloudStorageResponse;
    switch (request.operation) {
      case 'status': {
        response = { ok: true, status: await client.getStatus(true) };
        break;
      }
      case 'import_client_json': {
        const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
        const options: Electron.OpenDialogOptions = {
          title: '选择 Google OAuth 客户端 JSON 文件',
          properties: ['openFile'],
          filters: [{ name: 'JSON', extensions: ['json'] }],
        };
        const picked = win
          ? await dialog.showOpenDialog(win, options)
          : await dialog.showOpenDialog(options);
        if (picked.canceled || picked.filePaths.length === 0) {
          return { ok: true, canceled: true, status: await client.getStatus(false) };
        }
        const raw = await fsp.readFile(picked.filePaths[0], 'utf8');
        const config = parseGoogleOAuthClientJson(raw);
        const status = await client.configureClient(config);
        response = { ok: true, status };
        break;
      }
      case 'configure_client': {
        const status = await client.configureClient(
          {
            client_id: request.client_id.trim(),
            ...(request.client_secret?.trim() ? { client_secret: request.client_secret.trim() } : {}),
            auth_uri: 'https://accounts.google.com/o/oauth2/v2/auth',
            token_uri: 'https://oauth2.googleapis.com/token',
          },
          request.root_folder_name,
        );
        response = { ok: true, status };
        break;
      }
      case 'update_config': {
        const status = await client.updateConfig({ root_folder_name: request.root_folder_name });
        response = { ok: true, status };
        break;
      }
      case 'authorize': {
        notifyChanged();
        const status = await client.authorize();
        response = { ok: true, status };
        break;
      }
      case 'cancel_authorize': {
        client.cancelAuthorize();
        response = { ok: true, status: await client.getStatus(false) };
        break;
      }
      case 'disconnect': {
        const status = await client.disconnect(request.clear_client === true);
        response = { ok: true, status };
        break;
      }
      case 'upload_file': {
        const upload = await client.uploadFile(request.local_path, request.remote_path, {
          overwrite: request.overwrite,
          skipIfUnchanged: request.skip_if_unchanged,
        });
        response = { ok: true, upload };
        break;
      }
      case 'download_file': {
        const download = await client.downloadFile({
          objectId: request.object_id,
          remotePath: request.remote_path,
          localPath: request.local_path,
          skipIfUnchanged: request.skip_if_unchanged,
        });
        response = { ok: true, download };
        break;
      }
      case 'list': {
        const entries = await client.list(request.remote_prefix ?? '', request.limit);
        response = { ok: true, entries };
        break;
      }
      case 'stat': {
        const entry = await client.stat({ objectId: request.object_id, remotePath: request.remote_path });
        response = { ok: true, entry };
        break;
      }
      case 'delete': {
        const deleted = await client.delete({ objectId: request.object_id, remotePath: request.remote_path });
        response = { ok: true, deleted };
        break;
      }
      case 'sync_dir': {
        const sync = await client.syncDirectory({
          direction: request.direction,
          localDir: request.local_dir,
          remotePrefix: request.remote_prefix,
          dryRun: request.dry_run,
          concurrency: request.concurrency,
        });
        response = { ok: true, sync };
        break;
      }
    }

    if (STATUS_CHANGING_OPS.has(request.operation)) {
      notifyChanged();
    }
    return response;
  } catch (error) {
    if (STATUS_CHANGING_OPS.has(request.operation)) notifyChanged();
    if (error instanceof CloudStorageError || error instanceof CloudCredentialError) {
      return { ok: false, errorCode: error.code, hint: error.message };
    }
    log.warn('cloud storage request failed', {
      operation: request.operation,
      error: error instanceof Error ? error.message : String(error),
    });
    return { ok: false, errorCode: 'CLOUD_STORAGE_ERROR', hint: '云存储操作失败，请检查网络连接或授权状态。' };
  }
}
