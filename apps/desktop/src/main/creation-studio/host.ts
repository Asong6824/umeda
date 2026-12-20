import type { CreationRequest } from '@cindy/maker-shared/creation-studio';
import type { CreationStudioCallback } from '@cindy/mcps';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState';
import { getDbClient, tryGetDbClient } from '../localDb/client/current';
import { executeCreationStudioRequest } from './service';

const UI_ONLY_OPERATIONS = new Set<CreationRequest['operation']>([
  'pick_local_file',
  'read_artifact_preview',
  'open_artifact',
]);

/**
 * Agent entry to personal Umeda Creation Studio.
 * Only called on explicit user request (on-demand discovery, no default context injection).
 */
export const executeCreationStudio: CreationStudioCallback = async (context, request: CreationRequest) => {
  if (!context.sessionId) return { ok: false, errorCode: 'CREATION_CONTEXT_CHANGED' };
  if (UI_ONLY_OPERATIONS.has(request.operation)) {
    return { ok: false, errorCode: 'CREATION_INVALID_INPUT', hint: '此操作仅供桌面界面使用。' };
  }
  const db = getDbClient();
  const owner = activeOwnerScopeKey();
  const row = await db.queryOne<{ cleared_at: number | null }>(
    'SELECT cleared_at FROM sessions WHERE id=? AND status<>?',
    [context.sessionId, 'deleted'],
  );
  if (!row || isAppSessionBoundaryPending() || owner !== activeOwnerScopeKey() || db !== tryGetDbClient()) {
    return { ok: false, errorCode: 'CREATION_CONTEXT_CHANGED' };
  }
  return (await executeCreationStudioRequest(request)) as unknown as Record<string, unknown>;
};
