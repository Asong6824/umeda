import path from 'node:path';
import { realpath } from 'node:fs/promises';
import { app, BrowserWindow, ipcMain, net } from 'electron';
import { activeSelfHostedRelay } from '../device-link/selfHostedRelayRouting';
import { activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending, ownerScopedUserDataPath } from '../appSessionState';
import { LibrarySqlService, defaultLibraryDbWorkerPath } from '../cindy-brain/librarySqlService';
import { createBetterSqliteDatabase, resolveBetterSqliteModuleEntry, resolveBetterSqliteNativeBinding } from '../localDb/betterSqliteFactory';
import { assertTrustedAppRendererEvent, isTrustedAppRendererWindow } from '../security/trustedAppRenderer';
import { throwIpcError } from '../utils/ipcValidate';
import { createLogger } from '../logger';
import { onQuit } from '../lifecycle';
import { createKosLibrary, KosLibraryError, type KosLibrary } from './host';
import { startLegacyWorkRetirement } from './retire-legacy-work-host';
import { readManagedVaultPart } from '../vault-sync/managed';
import { clipperAddress } from '../../../extensions/umeda-web-clipper/native/socket-address.mjs';
import { startWebClipperSocket } from './web-clipper';

export const KOS_LIBRARY_CHANNEL = 'kos:library';
export const KOS_AVAILABLE_CHANNEL = 'kos:available';
export const KOS_STATE_CHANNEL = 'kos:state';
/** Installed KOS plugin Library, read only for the one-time copy. */
const PLUGIN_LIBRARY = ['libraries', '_ns__local__kos-workbench', 'umeda-library.sqlite'];

const log = createLogger('kos-library');
let starting: Promise<KosLibrary> | null = null;
let current: KosLibrary | null = null;
let sql: LibrarySqlService | null = null;
let pushTimer: ReturnType<typeof setTimeout> | undefined;
let retirementStarted = false;

function relay(): string | null {
  const route = activeSelfHostedRelay();
  return route?.authMode === 'none' ? route.baseUrl : null;
}
function broadcast() {
  if (pushTimer || !current) return;
  // Coalesce bursts: the snapshot already carries the newest full state.
  pushTimer = setTimeout(() => {
    pushTimer = undefined;
    const snapshot = current?.service.getSnapshot();
    if (!snapshot) return;
    for (const window of BrowserWindow.getAllWindows()) {
      try { if (isTrustedAppRendererWindow(window)) window.webContents.send(KOS_STATE_CHANNEL, snapshot); }
      catch { log.warn('kos library state could not reach a renderer'); }
    }
  }, 16);
}
export function getKosLibrary(): Promise<KosLibrary> {
  if (current) return Promise.resolve(current);
  const baseUrl = relay();
  if (!baseUrl) return Promise.reject(new KosLibraryError('KOS_LIBRARY_UNAVAILABLE'));
  sql ??= new LibrarySqlService({
    workerScriptPath: defaultLibraryDbWorkerPath,
    betterSqliteModulePath: () => resolveBetterSqliteModuleEntry() ?? 'better-sqlite3',
    betterSqliteNativeBinding: resolveBetterSqliteNativeBinding,
    log,
  });
  const service = sql;
  return starting ??= createKosLibrary({
    root: path.join(app.getPath('userData'), 'kos-library'),
    baseUrl,
    sql: service,
    fetch: (url, init) => net.fetch(url, init),
    pluginDatabase: (() => { try { return ownerScopedUserDataPath(...PLUGIN_LIBRARY); } catch { return null; } })(),
    async copySqlite(from, to) {
      const db = createBetterSqliteDatabase(from, { readonly: true });
      try { await db.backup(to); } finally { db.close(); }
    },
    active: () => relay() === baseUrl,
    readLocalBinaryPart: (vaultId, file, offset) => readManagedVaultPart(app.getPath('userData'), baseUrl, vaultId, file, offset, () => relay() === baseUrl),
  }).then(created => {
    current = created;
    created.service.subscribe(broadcast);
    if (created.meta.migratedFrom) log.info('kos library copied from plugin', { at: created.meta.migratedFrom.at });
    // The relay route is only active once the library can start, so the one-shot retirement
    // runs here instead of at IPC registration.
    if (!retirementStarted && process.env.UMEDA_KOS_RETIRE_WORK) { retirementStarted = true; startLegacyWorkRetirement(created); }
    return created;
  }).finally(() => { starting = null; });
}

/** Woken by Vault change notices; a missing or stopped library is not an error. */
export function wakeKosLibrary(): void { void current?.wake(); }
export function stopKosLibrary(): void {
  current?.stop(); current = null;
  void sql?.dispose(); sql = null;
}

export function registerKosLibraryIpc(): void {
  if (process.platform === 'darwin' && process.env.UMEDA_WEB_CLIPPER === '1' && process.env.XDT_UI_MOCK !== '1') {
    const controller = new AbortController();
    onQuit('umeda-web-clipper', () => controller.abort());
    void realpath(app.getPath('userData')).then(profile => startWebClipperSocket({ ...clipperAddress(profile), signal: controller.signal, async save(clip, signal) {
      const owner = activeOwnerScopeKey();
      const baseUrl = relay();
      const isCurrent = () => !signal.aborted && !isAppSessionBoundaryPending() && activeOwnerScopeKey() === owner && relay() === baseUrl;
      if (!baseUrl || getActiveAppSession().mode !== 'local' || !isCurrent()) throw new KosLibraryError('KOS_LIBRARY_UNAVAILABLE');
      const instance = await getKosLibrary();
      if (instance.meta.relay !== baseUrl) throw new KosLibraryError('KOS_LIBRARY_UNAVAILABLE');
      return instance.service.saveWebClip(clip, undefined, isCurrent);
    } })).catch(() => { if (!controller.signal.aborted) log.warn('local web clipper socket unavailable'); });
  }
  onQuit('kos-library', stopKosLibrary);
  ipcMain.handle(KOS_AVAILABLE_CHANNEL, event => { assertTrustedAppRendererEvent(event); return !!relay(); });
  ipcMain.handle(KOS_LIBRARY_CHANNEL, async (event, request: unknown) => {
    assertTrustedAppRendererEvent(event);
    let instance: KosLibrary;
    try { instance = await getKosLibrary(); }
    catch (error) {
      const code = error instanceof KosLibraryError ? error.message : 'KOS_LIBRARY_UNAVAILABLE';
      log.warn('kos library could not start', { code });
      throwIpcError('PRECONDITION_FAILED', code);
    }
    // Electron drops custom error fields across invoke; the page maps status 409/423 itself.
    try { return { ok: true, result: await instance.call(request) }; }
    catch (error) {
      const status = (error as { status?: number })?.status;
      return { ok: false, error: error instanceof Error ? error.message : 'KOS_LIBRARY_FAILED', ...(typeof status === 'number' ? { status } : {}) };
    }
  });
}
