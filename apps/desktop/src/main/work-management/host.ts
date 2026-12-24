import type { WorkManagementCallback } from '@umeda/mcps';
import { splitWorkDescription, type WorkManagementRequest } from '@umeda/maker-shared/work-management';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState';
import { getDbClient, tryGetDbClient } from '../localDb/client/current';
import { executeWorkManagementRequest } from './service';

function stripDescriptionFooter(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (typeof record.description !== 'string') return value;
  const { body, metadataSuffix } = splitWorkDescription(record.description);
  return metadataSuffix ? { ...record, description: body } : value;
}

function sanitizeAgentWorkResult(operation: WorkManagementRequest['operation'], result: Record<string, unknown>): Record<string, unknown> {
  if (result.ok === false) return result;
  if (operation === 'get' && result.item) {
    return { ...result, item: stripDescriptionFooter(result.item) };
  }
  if (operation === 'record' && result.record && typeof result.record === 'object' && !Array.isArray(result.record)) {
    const rec = result.record as Record<string, unknown>;
    if (Array.isArray(rec.changes)) {
      const changes = rec.changes.map(entry => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
        const change = entry as Record<string, unknown>;
        return {
          ...change,
          ...(change.before ? { before: stripDescriptionFooter(change.before) } : {}),
          ...(change.after ? { after: stripDescriptionFooter(change.after) } : {}),
        };
      });
      return { ...result, record: { ...rec, changes } };
    }
  }
  return result;
}

/** Shared business data, independent of current Session lifecycle. No automatic context loading. */
export const executeWorkManagement: WorkManagementCallback = async (context, request) => {
  if (!context.sessionId) return { ok: false, errorCode: 'WORK_CONTEXT_CHANGED' };
  const db = getDbClient(), owner = activeOwnerScopeKey();
  const row = await db.queryOne<{ cleared_at: number | null }>('SELECT cleared_at FROM sessions WHERE id=? AND status<>?', [context.sessionId, 'deleted']);
  if (!row || isAppSessionBoundaryPending() || owner !== activeOwnerScopeKey() || db !== tryGetDbClient())
    return { ok: false, errorCode: 'WORK_CONTEXT_CHANGED' };
  let effectiveRequest = request;
  // Preserve any hidden legacy KOS import footer when an Agent updates an item's body.
  if (request.operation === 'update' && Array.isArray(request.changes) && request.changes.some(change => typeof change.description === 'string')) {
    const changes = await Promise.all(request.changes.map(async change => {
      if (typeof change.description !== 'string' || splitWorkDescription(change.description).metadataSuffix) return change;
      const stored = await db.queryOne<{ data: string }>('SELECT data FROM umeda_work_items WHERE id=?', [change.id]);
      if (!stored?.data) return change;
      try {
        const parsed = JSON.parse(stored.data) as { description?: unknown };
        const suffix = typeof parsed.description === 'string' ? splitWorkDescription(parsed.description).metadataSuffix : '';
        return suffix ? { ...change, description: change.description + suffix } : change;
      } catch { return change; }
    }));
    effectiveRequest = { ...request, changes };
  }
  const result = await executeWorkManagementRequest(
    { kind: 'agent_report', session_id: context.sessionId, epoch: row.cleared_at ?? 0, agent_kind: context.agentKind },
    effectiveRequest,
  );
  return sanitizeAgentWorkResult(request.operation, result);
};
