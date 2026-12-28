import * as SQLite from 'expo-sqlite';
import { randomUUID } from 'expo-crypto';
import { AppState, Platform } from 'react-native';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { CREATION_VAULT_ID, CREATION_VAULT_NAME, VaultClient } from '@umeda/device-link';
import {
  CreationStudioStore,
  type CreationSqlPort,
  type CreationSqlResult,
} from '@umeda/maker-shared/creation-store';
import type { CreationRequest, CreationResponse } from '@umeda/maker-shared/creation-studio';
import { syncCreationVault } from '@umeda/maker-shared/creation-vault-sync';
import { createWorkSyncLoop } from '@umeda/maker-shared/work-sync';
import { getMobileAuthOwner, isMobileAuthOwnerCurrent } from '@/auth/authOwnerGeneration';
import { getActiveSelfHostedRelay } from '@/device-link/selfHostedRelayRouting';
import { personalRelayStorageScope } from '@/storage/personalRelayScope';
import { handleMobileBlogOperation } from './mobileBlogBroker';

const sha256Hex = (bytes: Uint8Array) => bytesToHex(sha256(bytes));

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
  'upload_blog_image',
  'publish_blog',
  'rollback_blog_release',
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
  'import_cloud_stamps_release',
]);

const listeners = new Set<() => void>();
export function subscribeCreationChanges(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emitChanged(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // View invalidation cannot roll back a committed local save.
    }
  }
}

export interface CreationRuntime {
  key: string;
  execute(request: CreationRequest): Promise<CreationResponse>;
  isSyncing(): boolean;
  wake(): void;
  pause(): void;
  stop(): void;
}

let active: CreationRuntime | null = null;

function isReaderSql(sql: string): boolean {
  const trimmed = sql.trimStart().toUpperCase();
  return trimmed.startsWith('SELECT') || trimmed.startsWith('WITH') || trimmed.startsWith('PRAGMA');
}

function toBindValues(params?: unknown[]): SQLite.SQLiteBindValue[] {
  if (!params || params.length === 0) return [];
  return params.map((value) => {
    if (value === undefined || value === null) return null;
    if (typeof value === 'string' || typeof value === 'number' || value instanceof Uint8Array) return value;
    if (typeof value === 'boolean') return value ? 1 : 0;
    return String(value);
  });
}

/**
 * Native app-owned Creation Studio runtime: local expo-sqlite index + bounded
 * CloudVault open-file sync loop, scoped to the active owner and personal relay.
 */
export function mobileCreation(): CreationRuntime | null {
  const owner = getMobileAuthOwner();
  const route = getActiveSelfHostedRelay();
  if (!route || route.authMode !== 'none' || owner.switching) {
    stopMobileCreation();
    return null;
  }

  const namespace = personalRelayStorageScope(owner.accountKey, route);
  const key = JSON.stringify([namespace, owner.generation, route.baseUrl]);
  if (active?.key === key) return active;
  stopMobileCreation();

  let alive = true;
  let syncing = false;
  let database: Promise<SQLite.SQLiteDatabase> | undefined;
  let tail: Promise<unknown> = Promise.resolve();
  let loop: ReturnType<typeof createWorkSyncLoop> | undefined;
  const controllers = new Set<AbortController>();

  const valid = () =>
    alive
    && isMobileAuthOwnerCurrent(owner)
    && route.baseUrl === getActiveSelfHostedRelay()?.baseUrl
    && route.relayId === getActiveSelfHostedRelay()?.relayId;

  const dbName = `umeda-creation-${namespace}.sqlite`;

  const openDb = () =>
    (database ??= (async () => {
      const db = await SQLite.openDatabaseAsync(dbName);
      try {
        await db.execAsync('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
        return db;
      } catch (error) {
        await db.closeAsync();
        throw error;
      }
    })().catch((error) => {
      database = undefined;
      throw error;
    }));

  const serialized = <T,>(task: () => Promise<T>): Promise<T> => {
    const next = tail.catch(() => undefined).then(async () => {
      if (!valid()) throw new Error('CREATION_CONTEXT_CHANGED');
      return task();
    });
    tail = next;
    return next;
  };

  const sqlPort: CreationSqlPort = {
    async open(): Promise<CreationSqlResult> {
      try {
        await serialized(async () => {
          await openDb();
        });
        return { ok: true };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    },
    async exec(_dbPath, sql, params): Promise<CreationSqlResult> {
      try {
        const rows = await serialized(async () => {
          const db = await openDb();
          const bind = toBindValues(params);
          if (isReaderSql(sql)) {
            return await db.getAllAsync(sql, bind);
          }
          await db.runAsync(sql, bind);
          return undefined;
        });
        return rows !== undefined ? { ok: true, rows } : { ok: true };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    },
    async batch(_dbPath, statements): Promise<CreationSqlResult> {
      try {
        await serialized(async () => {
          const db = await openDb();
          await db.withExclusiveTransactionAsync(async (tx) => {
            for (const st of statements) {
              await tx.runAsync(st.sql, toBindValues(st.params));
            }
          });
        });
        return { ok: true };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    },
    async migrate(_dbPath, targetVersion, steps): Promise<CreationSqlResult> {
      try {
        await serialized(async () => {
          const db = await openDb();
          const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
          const currentVersion = row?.user_version ?? 0;
          if (currentVersion > targetVersion) {
            throw new Error('CREATION_DATABASE_TOO_NEW');
          }
          for (const step of steps) {
            if (step.toVersion > currentVersion && step.toVersion <= targetVersion) {
              await db.withExclusiveTransactionAsync(async (tx) => {
                for (const statement of step.sql) {
                  await tx.execAsync(statement);
                }
                await tx.execAsync(`PRAGMA user_version = ${step.toVersion};`);
              });
            }
          }
        });
        return { ok: true };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    },
  };

  const store = new CreationStudioStore({
    databasePath: dbName,
    sql: sqlPort,
    randomId: randomUUID,
    deviceHint: () => (Platform.OS === 'ios' ? 'iPhone / iPad' : 'Android'),
  });

  const trackedFetch: typeof fetch = async (input, init) => {
    const controller = new AbortController();
    controllers.add(controller);
    const parentSignal = init?.signal;
    const onParentAbort = () => controller.abort();
    if (parentSignal) {
      if (parentSignal.aborted) controller.abort();
      else parentSignal.addEventListener('abort', onParentAbort);
    }
    try {
      return await fetch(input, { ...init, signal: controller.signal });
    } finally {
      if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
      controllers.delete(controller);
    }
  };

  const vault = new VaultClient(route.baseUrl, trackedFetch, sha256Hex);
  const scope = JSON.stringify([route.baseUrl, route.relayId]);

  const start = () => {
    if (!valid() || AppState.currentState !== 'active') return;
    if (!loop) {
      loop = createWorkSyncLoop(
        async (isAlive) => {
          if (!valid() || AppState.currentState !== 'active') return false;
          syncing = true;
          emitChanged();
          try {
            return await syncCreationVault({
              scope,
              store,
              vault,
              vaultId: CREATION_VAULT_ID,
              vaultName: CREATION_VAULT_NAME,
              current: () => isAlive() && valid() && AppState.currentState === 'active',
              changed: emitChanged,
            });
          } finally {
            syncing = false;
            emitChanged();
          }
        },
        () => {
          syncing = false;
          emitChanged();
        },
      );
    }
    loop.wake();
  };

  const pause = () => {
    loop?.stop();
    loop = undefined;
    for (const controller of controllers) controller.abort();
    if (syncing) {
      syncing = false;
      emitChanged();
    }
  };

  active = {
    key,
    isSyncing: () => syncing,
    wake: start,
    pause,
    async execute(request: CreationRequest): Promise<CreationResponse> {
      if (!valid()) {
        return { ok: false, errorCode: 'CREATION_CONTEXT_CHANGED', hint: '上下文已切换，请重试。' };
      }
      if (request.operation === 'trigger_sync') {
        start();
        return { ok: true, sync_status: await store.getSyncStatus() };
      }
      const brokered = await handleMobileBlogOperation(
        request,
        store,
        route.baseUrl,
        trackedFetch,
        sha256Hex,
      );
      const response = brokered ?? await store.execute(request);
      if (!valid()) {
        return { ok: false, errorCode: 'CREATION_CONTEXT_CHANGED', hint: '上下文已切换，请重试。' };
      }
      if (response.ok !== false && MUTATING_OPERATIONS.has(request.operation)) {
        emitChanged();
        start();
      }
      return response;
    },
    stop() {
      alive = false;
      pause();
      void tail
        .catch(() => undefined)
        .then(async () => {
          if (database) await (await database).closeAsync();
        })
        .catch(() => undefined);
    },
  };

  start();
  return active;
}

export function stopMobileCreation(expected?: CreationRuntime): void {
  if (expected && active !== expected) return;
  active?.stop();
  active = null;
}

export function wakeMobileCreation(): void {
  mobileCreation()?.wake();
}
