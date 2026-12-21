import type { CloudStorageRequest } from '@umeda/maker-shared/cloud-storage';
import type { CloudStorageCallback } from '@umeda/mcps';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState';
import { getDbClient, tryGetDbClient } from '../localDb/client/current';
import { executeCloudStorageRequest } from './service';

const UI_ONLY_OPERATIONS = new Set<CloudStorageRequest['operation']>([
  'import_client_json',
  'configure_client',
  'authorize',
  'cancel_authorize',
  'disconnect',
]);

/**
 * Agent entry to Umeda native cloud storage (Google Drive).
 * Auth & credential setup remain strictly UI-only; Agent never sees OAuth secrets or tokens.
 */
export const executeCloudStorage: CloudStorageCallback = async (context, request: CloudStorageRequest) => {
  if (!context.sessionId) return { ok: false, errorCode: 'CLOUD_STORAGE_CONTEXT_CHANGED' };
  if (UI_ONLY_OPERATIONS.has(request.operation)) {
    return {
      ok: false,
      errorCode: 'CLOUD_STORAGE_UI_ONLY',
      hint: 'Google Drive 凭据导入与授权仅可在桌面界面由主人完成，Agent 不能直接操作凭证。',
    };
  }
  const db = getDbClient();
  const owner = activeOwnerScopeKey();
  const row = await db.queryOne<{ cleared_at: number | null }>(
    'SELECT cleared_at FROM sessions WHERE id=? AND status<>?',
    [context.sessionId, 'deleted'],
  );
  if (!row || isAppSessionBoundaryPending() || owner !== activeOwnerScopeKey() || db !== tryGetDbClient()) {
    return { ok: false, errorCode: 'CLOUD_STORAGE_CONTEXT_CHANGED' };
  }
  return (await executeCloudStorageRequest(request)) as unknown as Record<string, unknown>;
};
