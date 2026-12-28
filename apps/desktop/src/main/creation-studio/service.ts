import path from 'node:path';
import { app, BrowserWindow, dialog, safeStorage, shell } from 'electron';
import type { CreationRequest, CreationResponse } from '@umeda/maker-shared/creation-studio';
import { activeSelfHostedRelay } from '../device-link/selfHostedRelayRouting';
import { LibrarySqlService, defaultLibraryDbWorkerPath } from '../umeda-brain/librarySqlService';
import { resolveBetterSqliteModuleEntry, resolveBetterSqliteNativeBinding } from '../localDb/betterSqliteFactory';
import { createLogger } from '../logger';
import { BlogPublisherCredentialStore } from './blogCredentials';
import { handleDesktopBlogOperation } from './blogPublisher';
import { handleDesktopStampsOperation } from './stampPublisher';
import { describePickedLocalPath } from './localFiles';
import { CreationStudioError, CreationStudioStore } from './store';
import { wakeCreationSync } from './sync';

const log = createLogger('creation-studio');

let storeInstance: CreationStudioStore | null = null;
let blogCredentialsInstance: BlogPublisherCredentialStore | null = null;
let sqlService: LibrarySqlService | null = null;
let changeListener: (() => void) | undefined;

const MUTATING_OPERATIONS = new Set<CreationRequest['operation']>([
  'upsert_work',
  'delete_work',
  'upsert_publication',
  'delete_publication',
  'record_metrics',
  'upsert_asset',
  'delete_asset',
  'upsert_template',
  'delete_template',
  'update_settings',
  'upsert_article_bundle',
  'update_blog_graph',
  'save_blog_site_schema',
  'refresh_blog_schema',
  'update_blog_config',
  'upload_blog_image',
  'publish_blog',
  'rollback_blog_release',
  'import_local_blog_repo',
  'import_cloud_blog_release',
  'upsert_station',
  'delete_station',
  'upsert_stamp',
  'delete_stamp',
  'upsert_station_route',
  'delete_station_route',
  'upsert_stamp_journey',
  'delete_stamp_journey',
  'upload_stamp_image',
  'publish_stamps',
  'rollback_stamps_release',
  'import_local_stamps_repo',
  'import_cloud_stamps_release',
]);

export function isCreationStudioAvailable(): boolean {
  return activeSelfHostedRelay()?.authMode === 'none';
}

export function setCreationStudioChangeListener(listener: () => void): void {
  changeListener = listener;
}

function getStore(): CreationStudioStore {
  if (!storeInstance) {
    sqlService ??= new LibrarySqlService({
      workerScriptPath: defaultLibraryDbWorkerPath,
      betterSqliteModulePath: () => resolveBetterSqliteModuleEntry() ?? 'better-sqlite3',
      betterSqliteNativeBinding: resolveBetterSqliteNativeBinding,
      log,
    });
    storeInstance = new CreationStudioStore({
      databasePath: path.join(app.getPath('userData'), 'creation-studio', 'creation.sqlite'),
      sql: sqlService,
      pickLocalFile: async (mode) => {
        const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
        const options: Electron.OpenDialogOptions = {
          properties: mode === 'directory' ? ['openDirectory'] : ['openFile'],
        };
        const result = win
          ? await dialog.showOpenDialog(win, options)
          : await dialog.showOpenDialog(options);
        if (result.canceled || result.filePaths.length === 0) return null;
        return describePickedLocalPath(result.filePaths[0]);
      },
      openLocalPath: async (absPath, reveal) => {
        if (reveal) {
          shell.showItemInFolder(absPath);
          return true;
        }
        const err = await shell.openPath(absPath);
        return err === '';
      },
    });
  }
  return storeInstance;
}

export function getCreationStudioStore(): CreationStudioStore {
  return getStore();
}

function getBlogCredentials(): BlogPublisherCredentialStore {
  if (!blogCredentialsInstance) {
    blogCredentialsInstance = new BlogPublisherCredentialStore(
      path.join(app.getPath('userData'), 'creation-studio', 'blog-config.json'),
      safeStorage,
    );
  }
  return blogCredentialsInstance;
}

export function stopCreationStudio(): void {
  storeInstance = null;
  blogCredentialsInstance = null;
  void sqlService?.dispose();
  sqlService = null;
}

export async function executeCreationStudioRequest(request: CreationRequest): Promise<CreationResponse> {
  if (!isCreationStudioAvailable()) {
    return { ok: false, errorCode: 'CREATION_UNAVAILABLE', hint: '创作模块仅在个人 Umeda 模式下可用。' };
  }
  try {
    const store = getStore();
    if (request.operation === 'trigger_sync') {
      wakeCreationSync();
      return { ok: true, sync_status: await store.getSyncStatus() };
    }
    const creds = getBlogCredentials();
    const blogHandled = await handleDesktopBlogOperation(request, store, creds);
    const stampsHandled = blogHandled ? null : await handleDesktopStampsOperation(request, store, creds);
    const result = blogHandled ?? stampsHandled ?? (await store.execute(request));
    if (result.ok !== false && MUTATING_OPERATIONS.has(request.operation)) {
      wakeCreationSync();
      try {
        changeListener?.();
      } catch {
        log.warn('creation studio change listener failed');
      }
    }
    return result;
  } catch (error) {
    if (error instanceof CreationStudioError) {
      return { ok: false, errorCode: error.code, hint: error.message };
    }
    log.warn('creation studio request failed', {
      operation: request.operation,
      error: error instanceof Error ? error.message : String(error),
    });
    return { ok: false, errorCode: 'CREATION_INTERNAL_ERROR', hint: '创作数据操作失败，请稍后重试。' };
  }
}
