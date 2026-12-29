/**
 * loadCodexRewindNativeBoundary 的真实 SQLite 回归 (#4994 review P2)。
 *
 * rewind.test.ts 按队列喂查询结果,不会执行 /clear 截断与 context_rebuild
 * rewind_at 豁免。这里用 drizzle + better-sqlite3 跑同一条 SQL,确认旧线程
 * 边界不会漏进第一轮判定。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { getTableConfig } from 'drizzle-orm/sqlite-core';

import type { DbClient } from '../localDb/client/DbClient';
import { clearCurrentDbClient, setCurrentDbClient } from '../localDb/client/current';
import { messages, sessions } from '../localDb/schema';
import { commitRewindAtMessage } from '../maker-orchestration/rewind';

// Keep the real local rewind SQL and history helpers without starting the
// unrelated device-link host (same boundary as rewind.test.ts, #6563).
vi.mock('../device-link/index.js', () => ({
  remoteBackgroundInvoke: () => { throw new Error('unexpected remote invocation in local rewind'); },
}));

// Local SQL rewind reuses fork helpers without initializing the device-link host.
vi.mock('../device-link/index.js', () => ({
  remoteBackgroundInvoke: () => { throw new Error('unexpected remote invocation in local rewind'); },
}));

const commitRewindFilesMock = vi.fn();
const isTurnRunningMock = vi.fn(() => false);
const {
  recomputePrRefsForSessionMock,
  executeCodexFileRewindPlanWithThreadRollbackMock,
  executeCodexFileRestorePlanWithThreadRollbackMock,
  detectCwdMock,
} = vi.hoisted(() => ({
  recomputePrRefsForSessionMock: vi.fn(),
  executeCodexFileRewindPlanWithThreadRollbackMock: vi.fn(),
  executeCodexFileRestorePlanWithThreadRollbackMock: vi.fn(),
  detectCwdMock: vi.fn(),
}));

type FakeSession = {
  agentKind: 'codex' | 'antigravity';
  sdkSessionId: string;
  workDir: string;
  remoteHostId: string | null;
  isTurnRunning: () => boolean;
  commitRewindFiles: typeof commitRewindFilesMock;
};

const fakeSession: FakeSession = {
  agentKind: 'codex',
  sdkSessionId: 'codex-thread-live',
  workDir: '/work',
  remoteHostId: null,
  isTurnRunning: isTurnRunningMock,
  commitRewindFiles: commitRewindFilesMock,
};

const closeSessionMock = vi.fn(async () => undefined);
vi.mock('../maker-host/index.js', () => ({
  getMaker: () => ({
    getSession: () => fakeSession,
    getSessionMeta: async () => ({ sdkSessionId: fakeSession.sdkSessionId }),
    closeSession: closeSessionMock,
  }),
  withRehydrateCloseSuppressed: (_sessionId: string, fn: () => Promise<unknown>) => fn(),
}));

vi.mock('../git-context/prRefsStore.js', () => ({
  recomputePrRefsForSession: recomputePrRefsForSessionMock,
}));

vi.mock('../git-snapshot/codexFileRewindExecutor', () => ({
  executeCodexFileRewindPlanWithThreadRollback: executeCodexFileRewindPlanWithThreadRollbackMock,
}));

vi.mock('../git-snapshot/codexFileRestoreExecutor', () => ({
  executeCodexFileRestorePlanWithThreadRollback: executeCodexFileRestorePlanWithThreadRollbackMock,
}));

vi.mock('../worktree/WorktreeManager.js', () => ({
  detectCwd: detectCwdMock,
}));

vi.mock('../messagePersistBroadcaster.js', () => ({
  setLastAssistantTranscriptUuid: vi.fn(),
}));

const txMock = vi.fn(async (_name: string, _args: unknown): Promise<string[]> => []);

let sqlite: Database.Database;
let client: DbClient;

function insertSession(over: {
  clearedAt?: number | null;
  agentKind?: 'codex' | 'antigravity';
  sdkSessionId?: string;
} = {}): void {
  client.drizzle
    .insert(sessions)
    .values({
      id: 'sess-1',
      title: 'demo',
      workingDir: '/work',
      model: over.agentKind === 'antigravity' ? 'gemini-4-neon' : 'gpt-5.4',
      agentKind: over.agentKind ?? 'codex',
      sdkSessionId: over.sdkSessionId ?? 'codex-thread-live',
      createdAt: 1,
      updatedAt: 1,
      clearedAt: over.clearedAt ?? null,
    })
    .run();
}

function insertMessage(row: {
  id: string;
  role: 'user' | 'assistant' | 'context_rebuild' | 'agent_switch';
  createdAt: number;
  rewindAt?: number | null;
  content?: string;
  agentMeta?: string | null;
}): void {
  client.drizzle
    .insert(messages)
    .values({
      id: row.id,
      clientId: row.id,
      sessionId: 'sess-1',
      role: row.role,
      content: row.content ?? '"hi"',
      agentMeta: row.agentMeta ?? null,
      createdAt: row.createdAt,
      rewindAt: row.rewindAt ?? null,
    })
    .run();
}

const oldAnchorMeta = JSON.stringify({
  turnCompleted: true,
  nativeForkAnchor: {
    agentKind: 'codex',
    kind: 'turn',
    sdkSessionId: 'codex-thread-old',
    id: 'turn-old',
  },
});

beforeEach(() => {
  sqlite = new Database(':memory:');
  for (const table of [sessions, messages]) {
    const { name, columns } = getTableConfig(table);
    sqlite.exec(
      `CREATE TABLE "${name}" (${columns.map((column) => `"${column.name}" ${column.getSQLType()}`).join(', ')})`,
    );
  }
  const db = drizzle(sqlite);
  client = {
    drizzle: db,
    tx: txMock,
    queryOne: async <T = unknown>(sql: string, params: unknown[] = []) =>
      sqlite.prepare(sql).get(...params) as T | undefined,
  } as unknown as DbClient;
  setCurrentDbClient(client, 'test-user');
  fakeSession.agentKind = 'codex';
  fakeSession.sdkSessionId = 'codex-thread-live';
  closeSessionMock.mockClear();
  txMock.mockClear();
  txMock.mockResolvedValue([]);
  commitRewindFilesMock.mockReset();
  commitRewindFilesMock.mockResolvedValue({ sdkSessionId: 'fresh-thread' });
  executeCodexFileRewindPlanWithThreadRollbackMock.mockReset();
  executeCodexFileRewindPlanWithThreadRollbackMock.mockImplementation(
    async (
      _plan: unknown,
      _sessionId: string,
      hooks: { commitThreadRollback: (execution: unknown) => Promise<unknown> },
    ) => ({
      fileRewind: null,
      threadRollback: await hooks.commitThreadRollback(null),
    }),
  );
  executeCodexFileRestorePlanWithThreadRollbackMock.mockReset();
  executeCodexFileRestorePlanWithThreadRollbackMock.mockImplementation(
    async (
      _plan: unknown,
      _sessionId: string,
      hooks: { commitThreadRollback: (execution: unknown) => Promise<unknown> },
    ) => ({
      fileRestore: null,
      threadRollback: await hooks.commitThreadRollback(null),
    }),
  );
  isTurnRunningMock.mockReturnValue(false);
  recomputePrRefsForSessionMock.mockResolvedValue(undefined);
  detectCwdMock.mockResolvedValue({
    gitInstalled: false,
    isGitRepo: false,
    isInsideWorktree: false,
  });
});

afterEach(() => {
  clearCurrentDbClient(client);
  sqlite.close();
});

describe('Codex rewind native boundary SQL (#4994)', () => {
  it('does not borrow a native turn from history before /clear', async () => {
    insertSession({ clearedAt: 2500 });
    insertMessage({ id: 'old-user', role: 'user', createdAt: 1000 });
    insertMessage({
      id: 'old-asst',
      role: 'assistant',
      createdAt: 2000,
      agentMeta: oldAnchorMeta,
    });
    insertMessage({ id: 'target', role: 'user', createdAt: 3000 });

    await commitRewindAtMessage('sess-1', 'target');

    expect(commitRewindFilesMock).toHaveBeenCalledWith('', '', {
      tailTurnsToDrop: 1,
      rewindsToNativeThreadStart: true,
    });
  });

  it('keeps a hidden context_rebuild marker as the native-thread cutoff', async () => {
    insertSession();
    insertMessage({ id: 'old-user', role: 'user', createdAt: 1000 });
    insertMessage({
      id: 'old-asst',
      role: 'assistant',
      createdAt: 2000,
      agentMeta: oldAnchorMeta,
    });
    insertMessage({
      id: 'rebuild',
      role: 'context_rebuild',
      createdAt: 2500,
      rewindAt: 2501,
      content: JSON.stringify({ reason: 'context-overflow' }),
    });
    insertMessage({ id: 'target', role: 'user', createdAt: 3000 });

    await commitRewindAtMessage('sess-1', 'target');

    expect(commitRewindFilesMock).toHaveBeenCalledWith('', '', {
      tailTurnsToDrop: 1,
      rewindsToNativeThreadStart: true,
    });
  });

  it('refuses a target at or before /clear instead of treating it as the native thread start', async () => {
    insertSession({ clearedAt: 2500 });
    insertMessage({ id: 'old-user', role: 'user', createdAt: 1000 });
    insertMessage({
      id: 'old-asst',
      role: 'assistant',
      createdAt: 2000,
      agentMeta: oldAnchorMeta,
    });
    insertMessage({ id: 'post-clear', role: 'user', createdAt: 3000 });

    await expect(commitRewindAtMessage('sess-1', 'old-user')).rejects.toMatchObject({
      code: 'REWIND_UNSUPPORTED_HISTORY',
    });
    expect(commitRewindFilesMock).not.toHaveBeenCalled();
  });
});

describe('Antigravity rewind native boundary SQL', () => {
  const agyAnchorMeta = (sdkSessionId: string, id: string, turnCompleted = true) =>
    JSON.stringify({
      turnCompleted,
      nativeForkAnchor: {
        agentKind: 'antigravity',
        kind: 'message',
        sdkSessionId,
        id,
      },
    });

  it('resets to an empty-handoff context reset when target is the first visible turn after /clear', async () => {
    fakeSession.agentKind = 'antigravity';
    fakeSession.sdkSessionId = 'agy-live';
    insertSession({ agentKind: 'antigravity', sdkSessionId: 'agy-live', clearedAt: 2500 });
    insertMessage({ id: 'old-user', role: 'user', createdAt: 1000 });
    insertMessage({ id: 'old-asst', role: 'assistant', createdAt: 2000, agentMeta: agyAnchorMeta('agy-live', 'step-1') });
    insertMessage({ id: 'target', role: 'user', createdAt: 3000 });

    await commitRewindAtMessage('sess-1', 'target');

    // Does not persist a 0-turn empty session/new id (which would skip <host_context> across restart).
    expect(commitRewindFilesMock).not.toHaveBeenCalled();
    expect(closeSessionMock).toHaveBeenCalledWith('sess-1');
    const txArgs = txMock.mock.calls[0]?.[1] as { nativeContextReset?: { markerContent: string } } | undefined;
    expect(txArgs?.nativeContextReset).toBeDefined();
    expect(JSON.parse(txArgs!.nativeContextReset!.markerContent)).toMatchObject({
      handoff: '',
      consumed: false,
      reason: 'message-rewind',
    });
  });

  it('preserves pre-switch history via nativeContextReset instead of wiping to an empty session', async () => {
    fakeSession.agentKind = 'antigravity';
    fakeSession.sdkSessionId = 'agy-live';
    insertSession({ agentKind: 'antigravity', sdkSessionId: 'agy-live' });
    insertMessage({ id: 'u1', role: 'user', createdAt: 1000, content: '"earlier claude prompt"' });
    insertMessage({ id: 'a1', role: 'assistant', createdAt: 1500, content: '"earlier claude reply"' });
    insertMessage({
      id: 'sw',
      role: 'agent_switch',
      createdAt: 2000,
      content: JSON.stringify({ fromAgentKind: 'cc', toAgentKind: 'antigravity', fromSdkSessionId: 'cc-1' }),
    });
    insertMessage({ id: 'target', role: 'user', createdAt: 3000 });

    await commitRewindAtMessage('sess-1', 'target');

    expect(commitRewindFilesMock).not.toHaveBeenCalled();
    expect(closeSessionMock).toHaveBeenCalledWith('sess-1');
    const txArgs = txMock.mock.calls[0]?.[1] as { nativeContextReset?: { markerContent: string } } | undefined;
    expect(txArgs?.nativeContextReset).toBeDefined();
    expect(JSON.parse(txArgs!.nativeContextReset!.markerContent).handoff).toContain('earlier claude prompt');
  });

  it('uses the newest completed Antigravity anchor and fails closed on cancelled turns', async () => {
    fakeSession.agentKind = 'antigravity';
    fakeSession.sdkSessionId = 'agy-live';
    insertSession({ agentKind: 'antigravity', sdkSessionId: 'agy-live' });
    insertMessage({ id: 'u1', role: 'user', createdAt: 1000 });
    insertMessage({ id: 'a1', role: 'assistant', createdAt: 1500, agentMeta: agyAnchorMeta('agy-live', 'step-1', true) });
    insertMessage({ id: 'u2', role: 'user', createdAt: 2000 });
    insertMessage({ id: 'a2', role: 'assistant', createdAt: 2500, agentMeta: agyAnchorMeta('agy-live', 'step-3', false) });
    insertMessage({ id: 'target', role: 'user', createdAt: 3000 });

    await commitRewindAtMessage('sess-1', 'target');

    // a2 was cancelled (turnCompleted=false), so rewind must NOT borrow step-1; it must reset with handoff.
    expect(commitRewindFilesMock).not.toHaveBeenCalled();
    expect(closeSessionMock).toHaveBeenCalledWith('sess-1');
  });

  it('allows rewinding before a prior context_rebuild boundary via nativeContextReset without reusing pre-rebuild anchors', async () => {
    fakeSession.agentKind = 'antigravity';
    fakeSession.sdkSessionId = 'agy-post-rebuild';
    insertSession({ agentKind: 'antigravity', sdkSessionId: 'agy-post-rebuild' });
    insertMessage({ id: 'u1', role: 'user', createdAt: 1000, content: '"turn 1 prompt"' });
    // Even if sdkSessionId collided synthetically, a pre-rebuild anchor must never be reused across context_rebuild.
    insertMessage({ id: 'a1', role: 'assistant', createdAt: 1500, content: '"turn 1 reply"', agentMeta: agyAnchorMeta('agy-post-rebuild', 'step-1', true) });
    insertMessage({ id: 'u2', role: 'user', createdAt: 2000, content: '"turn 2 prompt"' });
    insertMessage({ id: 'a2', role: 'assistant', createdAt: 2500, content: '"turn 2 reply"' });
    insertMessage({
      id: 'cr1',
      role: 'context_rebuild',
      createdAt: 3000,
      rewindAt: 3000,
      content: JSON.stringify({ handoff: 'prior handoff', consumed: true, reason: 'message-rewind' }),
    });
    insertMessage({ id: 'u3', role: 'user', createdAt: 4000, content: '"turn 3 prompt"' });
    insertMessage({ id: 'a3', role: 'assistant', createdAt: 4500, content: '"turn 3 reply"', agentMeta: agyAnchorMeta('agy-post-rebuild', 'step-new', true) });

    await commitRewindAtMessage('sess-1', 'u2');

    expect(commitRewindFilesMock).not.toHaveBeenCalled();
    expect(closeSessionMock).toHaveBeenCalledWith('sess-1');
    const txArgs = txMock.mock.calls[0]?.[1] as { nativeContextReset?: { markerContent: string } } | undefined;
    expect(txArgs?.nativeContextReset).toBeDefined();
    expect(JSON.parse(txArgs!.nativeContextReset!.markerContent)).toMatchObject({
      consumed: false,
      reason: 'message-rewind',
      handoff: expect.stringContaining('turn 1 prompt'),
    });
  });
});
