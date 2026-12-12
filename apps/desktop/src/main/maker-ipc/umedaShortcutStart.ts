import { UMEDA_SHORTCUT_MODEL, UMEDA_SHORTCUT_TEXT_MAX_BYTES, type UmedaShortcutStartReceipt } from '@cindy/device-link';
import type { AgentInputQueuedMessage } from '../../shared/agentInputQueue.js';
import { requireObject, throwIpcError } from '../utils/ipcValidate.js';
import { readClaimedClassicalStyle, readClaimedUiLanguage } from './uiLanguageErrorNote.js';

interface ShortcutSession {
  status: string;
  source?: string | null;
  agentKind?: string | null;
  workspaceKind: string | null;
  model?: string | null;
  workingDir: string | null;
  providerId: string | null;
  permissionMode?: string | null;
  planModeEnabled?: boolean | null;
  effort?: string | null;
  sdkSessionId?: string | null;
  remoteHostId?: string | null;
  orcaRole?: string | null;
  clearedAt?: number | null;
  userSendAt: number | null;
}

interface ShortcutStartDeps {
  assertCurrent(): void;
  withSessionLock<T>(id: string, task: () => Promise<T>): Promise<T>;
  session(id: string): Promise<ShortcutSession | null>;
  create(id: string): Promise<void>;
  receipt(id: string, clientId: string): Promise<'pending' | 'accepted' | 'removed' | 'unknown'>;
  enqueue(id: string, item: AgentInputQueuedMessage): Promise<unknown>;
}

/** Stable IDs and the ordinary durable input receipt survive both a lost reply and a Mac restart. */
export async function startUmedaShortcutTask(id: unknown, input: unknown, deps: ShortcutStartDeps): Promise<UmedaShortcutStartReceipt> {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) {
    throwIpcError('INVALID_PARAMS', 'Invalid shortcut task ID');
  }
  if (Array.isArray(input)) throwIpcError('INVALID_PARAMS', 'Shortcut input must be an object');
  const body = requireObject(input, 'Shortcut input');
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text || Buffer.byteLength(text, 'utf8') > UMEDA_SHORTCUT_TEXT_MAX_BYTES) {
    throwIpcError('INVALID_PARAMS', 'Invalid shortcut text');
  }
  const clientId = id;
  const started = performance.now();
  return deps.withSessionLock(id, async () => {
    deps.assertCurrent();
    let row = await deps.session(id);
    const existed = row !== null;
    deps.assertCurrent();
    if (!row) {
      await deps.create(id);
      deps.assertCurrent();
      row = await deps.session(id);
      deps.assertCurrent();
    }
    if (!row?.workingDir || row.status !== 'active' || row.source !== 'desktop'
      || row.workspaceKind !== 'dialogue' || row.agentKind !== 'codex' || row.model !== UMEDA_SHORTCUT_MODEL
      || row.remoteHostId || row.orcaRole || row.clearedAt != null) {
      throwIpcError('PRECONDITION_FAILED', 'Shortcut task is no longer available');
    }
    const createdInMs = Math.round(performance.now() - started);
    const receipt = existed ? await deps.receipt(id, clientId) : 'unknown';
    deps.assertCurrent();
    if (receipt === 'removed' || (receipt === 'unknown' && row.userSendAt != null)) {
      throwIpcError('PRECONDITION_FAILED', 'Shortcut input is no longer available');
    }
    if (receipt === 'unknown') {
      if (row.permissionMode !== 'auto' || row.planModeEnabled) {
        throwIpcError('PRECONDITION_FAILED', 'Shortcut task settings have changed');
      }
      const createdAt = new Date().toISOString();
      const uiLanguage = readClaimedUiLanguage(body);
      const classicalStyle = readClaimedClassicalStyle(body);
      await deps.enqueue(id, {
        clientId,
        text,
        ...(uiLanguage ? { uiLanguage } : {}),
        ...(classicalStyle ? { classicalStyle } : {}),
        durableDelivery: true,
        model: UMEDA_SHORTCUT_MODEL, effort: row.effort ?? '',
        permissionMode: 'auto', workingDir: row.workingDir,
        persistedContent: JSON.stringify({ text, images: [], files: [] }),
        chatMessage: { clientId, role: 'user', content: text, createdAt, isStreaming: false },
        createOpts: {
          agentKind: 'codex', workingDir: row.workingDir, model: UMEDA_SHORTCUT_MODEL,
          permissionMode: 'auto', planMode: false, fastMode: false,
          effort: row.effort ?? '',
          ...(row.providerId ? { providerId: row.providerId } : {}),
          ...(row.sdkSessionId ? { resumeSessionId: row.sdkSessionId } : {}),
        },
      });
      // The ordinary enqueue can return a projection after a cancellation.
      // Only the durable receipt proves ownership of this first input.
      const saved = await deps.receipt(id, clientId);
      if (saved === 'unknown') throwIpcError('INTERNAL', 'Shortcut input receipt unavailable');
      if (saved === 'removed') throwIpcError('PRECONDITION_FAILED', 'Shortcut input is no longer available');
    }
    return { sessionId: id, clientId, state: 'accepted', createdInMs, enqueuedInMs: Math.round(performance.now() - started) };
  });
}
