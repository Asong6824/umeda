import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkActivitySummary, WorkItem, WorkManagementActor, WorkManagementRequest, WorkTimeline } from '@umeda/maker-shared/work-management';
import { createBetterSqliteDatabase } from '../betterSqliteFactory';
import { runWorkManagementTransaction } from '../worker/opHandlers/workManagementTx';
import { runWorkReplica } from '@umeda/maker-shared/work-replication';
import { runWorkStore } from '@umeda/maker-shared/work-store';
import { tx } from '../worker/opHandlers/tx';

// Test value: story 8 and the explicit end-of-coding progress request. Production
// transaction + generated SQL must persist shared business facts atomically.
// Existing checkpoint tests only cover one execution Session, not business objects.
// Minimal failures: one stale revision in a batch; a lost receipt retried after a
// newer update; invalid progress without evidence. Tier: db (real SQLite/reopen).
// Standalone duration: 1.81s locally (2026-11-22).
describe('Umeda shared business progress', () => {
  let db: Database.Database, directory: string, counter: number;
  const actor = { session_id: 'codex', epoch: 0, agent_kind: 'codex' };
  const open = () => createBetterSqliteDatabase(path.join(directory, 'work.db'));
  const run = (request: WorkManagementRequest, source: WorkManagementActor = actor) => tx(db, { name: 'umedaWork.execute', args: {
    request, actor: source, created_id: `item-${++counter}`, now: counter,
  } }) as Record<string, unknown>;
  const create = (kind: 'goal' | 'project' | 'task', title: string, refs = {}) =>
    (run({ operation: 'create', request_id: `create-${counter + 1}`, kind, title, ...refs }).items as WorkItem[])[0];
  const get = (id: string) => run({ operation: 'get', id });
  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'umeda-business-')); counter = 0; db = open();
    db.pragma('foreign_keys=ON');
    db.exec("CREATE TABLE sessions(id TEXT PRIMARY KEY,status TEXT,cleared_at INTEGER); INSERT INTO sessions VALUES('codex','active',NULL),('claude','active',NULL)");
    db.exec(readFileSync(new URL('../../../../drizzle/0149_umeda_work_management.sql', import.meta.url), 'utf8'));
    db.exec(readFileSync(new URL('../../../../drizzle/0150_exotic_valeria_richards.sql', import.meta.url), 'utf8'));
    db.exec(readFileSync(new URL('../../../../drizzle/0151_vengeful_bulldozer.sql', import.meta.url), 'utf8'));
  });
  afterEach(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });

  it('updates tasks and goal progress together and records work in the linked project without completing it', () => {
    const goal = create('goal', 'Better reading'), project = create('project', 'Reader', { goal_ids: [goal.id] });
    const task = create('task', 'Fix return', { project_ids: [project.id] });
    const result = run({ operation: 'update', request_id: 'delivery', summary: 'Fixed return navigation', changes: [
      { id: task.id, expected_revision: 1, status: 'done' },
      { id: goal.id, expected_revision: 1, progress: { percent: 40, basis: 'Navigation milestone delivered; offline search remains' } },
    ], verification: [{ description: 'navigation checks', outcome: 'reported_passed', evidence: 'synthetic test run' }] });
    expect(result.recorded_item_ids).toEqual([goal.id, project.id, task.id].sort());
    expect(get(task.id).item).toMatchObject({ status: 'done', revision: 2 });
    expect(get(goal.id).item).toMatchObject({ status: 'doing', progress: { percent: 40 } });
    expect(run({ operation: 'list', kind: 'task', goal_id: goal.id }).items).toEqual([expect.objectContaining({ id: task.id })]);
    expect(get(project.id)).toMatchObject({ item: { status: 'doing', revision: 1 }, records: [expect.objectContaining({ request_id: 'delivery' }), expect.anything(), expect.anything()] });
    expect(run({ operation: 'record', request_id: 'delivery' }).record).toMatchObject({ actor: { kind: 'agent_report', agent_kind: 'codex' }, verification: [{ outcome: 'reported_passed' }] });
    expect(db.prepare('SELECT status FROM sessions WHERE id=?').get('codex')).toEqual({ status: 'active' });
  });

  // Test value: the dashboard pulse card needs truthful trend facts from real record
  // rows, not re-parsed blobs. Existing tests read single records but never the
  // bounded projection. Minimal failures: a completion event miscounted, a done task
  // listed as stagnant. Tier: db (real SQLite via production tx).
  it('projects bounded activity with status events, verification outcomes and stagnation', () => {
    const goal = create('goal', 'Better reading'), project = create('project', 'Reader', { goal_ids: [goal.id] });
    const task = create('task', 'Fix return', { project_ids: [project.id] });
    run({ operation: 'update', request_id: 'delivery', summary: 'Fixed return navigation', changes: [
      { id: task.id, expected_revision: 1, status: 'done' },
    ], verification: [{ description: 'navigation checks', outcome: 'reported_passed' }] });
    const activity = run({ operation: 'activity', since: 1 }).activity as WorkActivitySummary;
    expect(activity.records).toHaveLength(4);
    expect(activity.records[0].sequence).toBeGreaterThan(activity.records.at(-1)!.sequence);
    const delivery = activity.records.find(record => record.completed === 1)!;
    expect(delivery).toMatchObject({ operation: 'update', actor: 'agent', changed_items: 1, created_items: 0, completed: 1, cancelled: 0,
      verification: { reported_passed: 1, reported_failed: 0, not_run: 0, unknown: 0 } });
    expect(delivery).not.toHaveProperty('changes');
    const creates = activity.records.filter(record => record.operation === 'create');
    expect(creates).toHaveLength(3);
    expect(creates.every(record => record.created_items === 1 && record.completed === 0)).toBe(true);
    expect(activity.truncated).toBe(false);
    // The completed task leaves the stagnation list; doing goal and project stay, oldest update first.
    expect(activity.stagnation.map(item => item.id)).toEqual([goal.id, project.id]);
    expect(activity.stagnation.every(item => item.status === 'doing' && Number.isSafeInteger(item.updated_at))).toBe(true);
  });

  // Test value: the trend read is a bounded query — window, record cap and input
  // shape are the contract that keeps it a projection instead of an arbitrary dump.
  // Minimal failures: a record outside the window returned; an oversized limit accepted.
  // Tier: db (real SQLite via production tx).
  it('bounds activity by window and record cap and rejects invalid queries', () => {
    const task = create('task', 'One');
    run({ operation: 'update', request_id: 'second', summary: 'second pass', changes: [{ id: task.id, expected_revision: 1, status: 'doing' }] });
    const createStamp = (run({ operation: 'get', id: task.id }).records as { created_at: number }[]).at(-1)!.created_at;
    const windowed = run({ operation: 'activity', since: createStamp + 1 }).activity as WorkActivitySummary;
    expect(windowed.records).toHaveLength(1);
    expect(windowed.records[0].operation).toBe('update');
    const capped = run({ operation: 'activity', since: 1, limit: 1 }).activity as WorkActivitySummary;
    expect(capped.records).toHaveLength(1);
    expect(capped.truncated).toBe(true);
    expect(capped.stagnation.map(item => item.id)).toEqual([task.id]);
    expect(() => run({ operation: 'activity', since: 0 })).toThrow('WORK_INVALID_INPUT');
    expect(() => run({ operation: 'activity', since: 10, until: 9 })).toThrow('WORK_INVALID_INPUT');
    expect(() => run({ operation: 'activity', since: 1, limit: 1001 })).toThrow('WORK_INVALID_INPUT');
    expect(() => run({ operation: 'activity', since: 1, kind: 'task' } as WorkManagementRequest)).toThrow('WORK_INVALID_INPUT');
  });

  // Test value: the work timeline draws its bars from this bounded projection, so window
  // membership, linked parent context and event rows must come from real record rows.
  // Existing tests cover list/get/activity but never the item window or parent context.
  // Minimal failures: finished work outside the window leaking in; open work created before
  // the window disappearing; a project finished before the window losing its title for grouped
  // to-dos; a journal record losing its project link; an oversized limit accepted.
  // Tier: db (real SQLite via production tx).
  it('projects the timeline window with open work, parent context and record events', () => {
    const goal = create('goal', 'Better reading'), project = create('project', 'Reader', { goal_ids: [goal.id] });
    const open = create('task', 'Read a chapter', { project_ids: [project.id] }), finished = create('task', 'Fix return', { project_ids: [project.id] });
    run({ operation: 'update', request_id: 'delivery', summary: 'Fixed return', changes: [{ id: finished.id, expected_revision: 1, status: 'done' }] });
    run({ operation: 'update', request_id: 'close-project', summary: 'Reader wrapped', changes: [{ id: project.id, expected_revision: 1, status: 'done' }] });
    run({ operation: 'update', request_id: 'resume', summary: 'Chapter started', changes: [{ id: open.id, expected_revision: 1, status: 'doing' }] }, { kind: 'user' });
    const windowed = run({ operation: 'timeline', since: 7, until: 7 }).timeline as WorkTimeline;
    expect(windowed.items.map(value => value.id)).toEqual([goal.id, open.id, project.id]);
    expect(windowed.items.find(value => value.id === open.id)).toMatchObject({ status: 'doing', project_ids: [project.id], created_at: 3, updated_at: 7 });
    expect(windowed.items.find(value => value.id === project.id)).toMatchObject({ status: 'done', created_at: 2, updated_at: 6 });
    expect(windowed.events).toEqual([{ sequence: expect.any(Number), created_at: 7, actor: 'user', item_ids: [goal.id, open.id, project.id].sort(), summary: 'Chapter started' }]);
    expect(windowed.truncated).toBe(false);
    const everything = run({ operation: 'timeline', since: 0 }).timeline as WorkTimeline;
    expect(everything.items.map(value => value.id)).toEqual([goal.id, project.id, open.id, finished.id]);
    expect(everything.events).toHaveLength(7);
    expect(everything.events[0]).toMatchObject({ created_at: 7, actor: 'user', summary: 'Chapter started' });
    expect(everything.events.at(-1)).toMatchObject({ created_at: 1, actor: 'agent', agent_kind: 'codex', item_ids: [goal.id], summary: 'Created: Better reading' });
    const capped = run({ operation: 'timeline', since: 0, limit: 1 }).timeline as WorkTimeline;
    expect(capped.items.map(value => value.id)).toEqual([goal.id]);
    expect(capped.truncated).toBe(true);
    expect(() => run({ operation: 'timeline', since: 10, until: 9 })).toThrow('WORK_INVALID_INPUT');
    expect(() => run({ operation: 'timeline', since: 0, limit: 501 })).toThrow('WORK_INVALID_INPUT');
    expect(() => run({ operation: 'timeline', since: 0, kind: 'task' } as WorkManagementRequest)).toThrow('WORK_INVALID_INPUT');
  });

  it('rolls back the entire request on a stale version or invalid relationship', () => {
    const task = create('task', 'Implement'), goal = create('goal', 'Ship');
    expect(() => run({ operation: 'update', request_id: 'conflict', summary: 'done', changes: [
      { id: task.id, expected_revision: 1, status: 'done' }, { id: goal.id, expected_revision: 2, status: 'done' },
    ] })).toThrow('WORK_VERSION_CONFLICT');
    expect(get(task.id).item).toMatchObject({ status: 'todo', revision: 1 });
    expect(() => run({ operation: 'record', request_id: 'conflict' })).toThrow('WORK_NOT_FOUND');
    expect(() => run({ operation: 'update', request_id: 'bad-link', summary: 'link', changes: [
      { id: task.id, expected_revision: 1, project_ids: [goal.id] },
    ] })).toThrow('WORK_INVALID_RELATION');
    expect(get(task.id).item).toMatchObject({ project_ids: [], revision: 1 });
  });

  it('keeps immutable receipts across later edits and engine changes without repeating progress', () => {
    const task = create('task', 'Implement');
    const request: WorkManagementRequest = { operation: 'update', request_id: 'once', summary: 'done', changes: [{ id: task.id, expected_revision: 1, status: 'done' }] };
    const first = run(request);
    run({ operation: 'update', request_id: 'later', summary: 'Reopen after review', changes: [{ id: task.id, expected_revision: 2, status: 'doing' }] });
    expect(run(request, { session_id: 'claude', epoch: 0, agent_kind: 'claude-code' })).toEqual(first);
    expect(get(task.id).item).toMatchObject({ status: 'doing', revision: 3 });
    expect(() => run({ ...request, summary: 'different' })).toThrow('WORK_REQUEST_REUSED');
    const original = run({ operation: 'create', request_id: 'create-once', kind: 'task', title: 'Standalone' });
    expect(run({ operation: 'create', request_id: 'create-once', kind: 'task', title: 'Standalone' })).toEqual(original);
    expect(db.prepare('SELECT count(*) n FROM umeda_work_items').get()).toEqual({ n: 2 });
  });

  it('survives reopen and conversation clearing while rejecting old execution context', () => {
    const task = create('task', 'Not a conversation');
    db.prepare('UPDATE sessions SET cleared_at=10 WHERE id=?').run('codex');
    expect(() => run({ operation: 'update', request_id: 'stale-context', summary: 'done', changes: [{ id: task.id, expected_revision: 1, status: 'done' }] })).toThrow('WORK_CONTEXT_CHANGED');
    db.close(); db = open();
    expect(run({ operation: 'get', id: task.id }, { session_id: 'claude', epoch: 0, agent_kind: 'claude-code' }).item).toEqual(task);
    expect(run({ operation: 'get', id: task.id }, { ...actor, epoch: 10 }).item).toEqual(task);
    db.prepare('DELETE FROM sessions WHERE id=?').run('codex');
    expect(run({ operation: 'get', id: task.id }, { session_id: 'claude', epoch: 0, agent_kind: 'claude-code' }).item).toEqual(task);
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  });

  it('pages summaries and journals, preserving descriptions during record-only updates', () => {
    const project = create('project', 'Literal % project');
    const task = create('task', 'Other', { project_ids: [project.id] });
    run({ operation: 'update', request_id: 'describe', summary: 'Describe', changes: [{ id: project.id, expected_revision: 1, description: 'Keep this' }] });
    let revision = 2;
    for (let n = 0; n < 6; n++) run({ operation: 'update', request_id: `note-${n}`, summary: `Milestone ${n}`, changes: [{ id: project.id, expected_revision: revision++ }] });
    expect(get(project.id).item).toMatchObject({ description: 'Keep this', revision });
    const page = get(project.id);
    expect(page.records).toHaveLength(5);
    expect(run({ operation: 'get', id: project.id, before_record: page.next_before_record as number }).records).toHaveLength(4);
    const first = run({ operation: 'list', limit: 1 });
    expect(first.items).toHaveLength(1);
    expect(run({ operation: 'list', limit: 1, after: first.next_after as string }).next_after).toBeNull();
    expect(run({ operation: 'list', query: '%' }).items).toEqual([expect.objectContaining({ id: project.id })]);
    expect(run({ operation: 'list', project_id: project.id }).items).toEqual([expect.objectContaining({ id: task.id })]);
    expect((first.items as object[])[0]).not.toHaveProperty('description');
  });

  it('requires progress evidence and rejects fabricated verification and duplicate batch targets', () => {
    const goal = create('goal', 'Study');
    const invalid = [
      { changes: [{ id: goal.id, expected_revision: 1, progress: { percent: 30, basis: ' ' } }] },
      { changes: [{ id: goal.id, expected_revision: 1, progress: { percent: 101, basis: 'claim' } }] },
      { changes: [{ id: goal.id, expected_revision: 1 }], verification: [{ description: 'claim', outcome: 'host_verified' }] },
      { changes: [{ id: goal.id, expected_revision: 1 }, { id: goal.id, expected_revision: 1 }] },
    ];
    for (const patch of invalid) expect(() => run({ operation: 'update', request_id: 'invalid', summary: 'test', ...patch } as WorkManagementRequest)).toThrow('WORK_INVALID_INPUT');
    expect(get(goal.id).item).toMatchObject({ revision: 1, progress: null });
  });

  it('pages large UTF-8 summaries by bytes without dropping or repeating objects', () => {
    const goals = Array.from({ length: 12 }, (_, i) => create('goal', `Goal ${i}`));
    for (let offset = 0; offset < goals.length; offset += 6) run({ operation: 'update', request_id: `large-${offset}`, summary: 'Milestones',
      changes: goals.slice(offset, offset + 6).map(v => ({ id: v.id, expected_revision: 1, progress: { percent: 10, basis: '依据'.repeat(1000) } })) });
    let after: string | undefined;
    const seen: string[] = [];
    do {
      const page = run({ operation: 'list', kind: 'goal', limit: 50, ...(after ? { after } : {}) });
      expect(Buffer.byteLength(JSON.stringify(page), 'utf8')).toBeLessThan(64 * 1024);
      seen.push(...(page.items as WorkItem[]).map(v => v.id));
      after = page.next_after as string | undefined;
    } while (after);
    expect(seen.sort()).toEqual(goals.map(v => v.id).sort());
  });

  it('fences Agent conflict resolution inside the transaction and retains its reported provenance on an idempotent retry', () => {
    const task = create('task', 'Original');
    db.prepare('INSERT INTO umeda_work_confirmed_items(id,data) VALUES(?,?)').run(task.id, JSON.stringify(task));
    db.prepare("UPDATE umeda_work_outbox SET state='confirmed'").run();
    run({ operation: 'update', request_id: 'offline', summary: 'Local draft', changes: [{ id: task.id, expected_revision: 1, title: 'Local' }] });
    db.prepare("UPDATE umeda_work_outbox SET state='conflict',error='WORK_VERSION_CONFLICT' WHERE request_id='offline'").run();
    db.prepare("UPDATE sessions SET cleared_at=1 WHERE id='codex'").run();
    expect(() => run({ operation: 'sync_resolve', request_id: 'offline', choice: 'remote' })).toThrow('WORK_CONTEXT_CHANGED');
    expect(JSON.parse((db.prepare('SELECT data FROM umeda_work_items WHERE id=?').get(task.id) as { data: string }).data).title).toBe('Local');
    expect(db.prepare("SELECT state FROM umeda_work_outbox WHERE request_id='offline'").get()).toEqual({ state: 'conflict' });
    const currentActor = { session_id: 'codex', epoch: 1, agent_kind: 'codex' };
    const resolved = run({ operation: 'sync_resolve', request_id: 'offline', choice: 'local' }, currentActor);
    expect(run({ operation: 'sync_resolve', request_id: 'offline', choice: 'local' }, currentActor)).toEqual(resolved);
    const record = run({ operation: 'record', request_id: String(resolved.request_id) }, currentActor).record;
    expect(record).toMatchObject({ actor: { kind: 'agent_report', epoch: 1 } });
  });

  it('executes the same transaction in the inline-worker fallback without module dependencies', () => {
    const fallback = runInNewContext(`(${runWorkManagementTransaction.toString()})`);
    const sharedStore = runInNewContext(`(${runWorkStore.toString()})`);
    const result = fallback(db, { request: { operation: 'create', request_id: 'inline', kind: 'task', title: 'Fallback task' }, actor, created_id: 'fallback-task', now: 1 }, sharedStore, runInNewContext(`(${runWorkReplica.toString()})`));
    expect(result.items).toEqual([expect.objectContaining({ id: 'fallback-task', title: 'Fallback task' })]);
    expect(get('fallback-task').item).toMatchObject({ kind: 'task', revision: 1 });
  });

  it('lets the human UI and an Agent maintain the same item without creating a synthetic execution session', () => {
    const count = db.prepare('SELECT count(*) n FROM sessions').get();
    const created = tx(db, { name: 'umedaWork.execute', args: { actor: { kind: 'user' }, request: { operation: 'create', request_id: 'ui-create', kind: 'task', title: 'Read a chapter' }, created_id: 'human-item', now: 1 } }) as { items: WorkItem[] };
    expect(created.items[0]).toMatchObject({ id: 'human-item', status: 'todo' });
    const written = run({ operation: 'update', request_id: 'agent-progress', summary: 'Chapter read', changes: [{ id: 'human-item', expected_revision: 1, status: 'done' }] });
    expect(written.items).toEqual([expect.objectContaining({ id: 'human-item', revision: 2, status: 'done' })]);
    expect(run({ operation: 'record', request_id: 'ui-create' }).record).toMatchObject({ actor: { kind: 'user' } });
    expect(db.prepare('SELECT count(*) n FROM sessions').get()).toEqual(count);
  });

  /**
   * 测试价值
   * - 生产入口与可观察结果：runWorkStore / umedaWork.execute 的软删（trashed）、回收站列表、
   *   已删父项目在关联任务上暴露 trashed_parents、手动 purge（清理外键与悬空引用）以及 knowledge_links 反查。
   * - 规则依据：Umeda 工作管理回收站与跨界关联设计。
   * - 现有覆盖缺口：此前仅覆盖 create / update / list 正常态，未覆盖软删、父对象删除保留任务、purge 外键约束与知识关联。
   * - 最小失败输入：删除项目后查任务 list/get、尝试 purge 活跃项、再 purge 已删项目。tier: unit。
   */
  it('supports trash soft-delete, keeps tasks with trashed parent markers, purges safely, and indexes knowledge links', () => {
    run({ operation: 'create', request_id: 'c-proj', kind: 'project', title: 'Alpha Project' }, actor);
    const project = (run({ operation: 'list', kind: 'project' }).items as Array<{ id: string; revision: number }>)[0];
    run({
      operation: 'create',
      request_id: 'c-task',
      kind: 'task',
      title: 'Follow-up task',
      project_ids: [project.id],
      knowledge_links: [{ vault_id: 'notes', document_id: 'doc-1', path: 'cards/Note.md', title: 'Note' }],
    });
    const task = (run({ operation: 'list', kind: 'task' }).items as Array<{ id: string; revision: number }>)[0];

    // Cross-boundary reverse lookup by knowledge document works for active work items.
    const linked = run({ operation: 'list', knowledge_vault_id: 'notes', knowledge_document_id: 'doc-1' });
    expect((linked.items as Array<{ id: string }>).map(v => v.id)).toEqual([task.id]);

    // Refuses purging an active item directly.
    expect(() => run({ operation: 'purge', request_id: 'p-active', item_ids: [project.id] })).toThrow('WORK_INVALID_INPUT');

    // Moving the project to Trash hides it from active list, keeps the task active, and exposes trashed_parents.
    run({ operation: 'update', request_id: 'trash-proj', summary: 'Trash project', changes: [{ id: project.id, expected_revision: project.revision, trashed: true }] });
    expect((run({ operation: 'list', kind: 'project' }).items as unknown[])).toHaveLength(0);
    expect((run({ operation: 'list', trashed: true }).items as Array<{ id: string }>).map(v => v.id)).toEqual([project.id]);
    const activeTasks = run({ operation: 'list', kind: 'task' }).items as Array<{ id: string; trashed_parents?: Array<{ id: string; title: string }> }>;
    expect(activeTasks).toHaveLength(1);
    expect(activeTasks[0].trashed_parents).toEqual([expect.objectContaining({ id: project.id, title: 'Alpha Project' })]);
    expect(get(task.id).trashed_parents).toEqual([expect.objectContaining({ id: project.id, title: 'Alpha Project' })]);

    // Task can still be edited while its parent project is in Trash.
    run({ operation: 'update', request_id: 'edit-task', summary: 'Update task', changes: [{ id: task.id, expected_revision: task.revision, status: 'doing' }] });

    // Purging the trashed project removes it cleanly despite foreign keys and detaches dangling references on the task.
    const purged = run({ operation: 'purge', request_id: 'p-proj', item_ids: [project.id] });
    expect(purged.purged_ids).toEqual([project.id]);
    expect((run({ operation: 'list', trashed: true }).items as unknown[])).toHaveLength(0);
    const updatedTask = get(task.id).item as WorkItem;
    expect(updatedTask.project_ids).toEqual([]);
    expect(get(task.id).trashed_parents).toBeUndefined();
  });

  /**
   * 测试价值
   * - 生产入口与可观察结果：runWorkStore / umedaWork.execute 支持 update.recorded_at 补录任意时间进展，
   *   验证补录早于当前进度时不覆盖 item.progress、记录快照保留在 record/get、get 按有效时间倒序分页、
   *   timeline 与 activity 按补录时间归档。
   * - 规则依据：工作管理进展补录与时间轴一致性契约。
   * - 现有覆盖缺口：此前所有记录均使用 input.now，未覆盖任意时间 recorded_at 与乱序补录。
   * - 最小失败输入：先记录 12/15 40%、再补录 11/25 20% 与 12/18 60%，断言当前进度与排序。tier: unit。
   */
  it('supports backfilling progress at arbitrary recorded_at without clobbering newer completion', () => {
    const tCreate = Date.UTC(2026, 11, 19, 10, 0);
    const tNov25 = Date.UTC(2026, 10, 25, 18, 0);
    const tDec10 = Date.UTC(2026, 11, 10, 12, 0);
    const tDec15 = Date.UTC(2026, 11, 15, 12, 0);
    const tNow = Date.UTC(2026, 11, 19, 12, 0);

    let seq = 0;
    const execAt = (request: WorkManagementRequest, now: number) =>
      tx(db, { name: 'umedaWork.execute', args: { request, actor: { kind: 'user' }, created_id: `id-${++seq}`, now } }) as Record<string, unknown>;

    const created = execAt({ operation: 'create', request_id: 'g-create', kind: 'goal', title: 'Landing' }, tCreate);
    const goal = (created.items as WorkItem[])[0];

    // Invalid recorded_at is rejected.
    expect(() => execAt({
      operation: 'update', request_id: 'bad-time', summary: 'Bad', recorded_at: 0,
      changes: [{ id: goal.id, expected_revision: 1 }],
    }, tNow)).toThrow('WORK_INVALID_INPUT');

    // First backfill (Dec 10, 40%) sets current progress when previously empty.
    execAt({
      operation: 'update', request_id: 'bf-dec10', summary: 'Resume done', recorded_at: tDec10,
      changes: [{ id: goal.id, expected_revision: 1, progress: { percent: 40, basis: 'Resume done' } }],
    }, tNow);
    expect((get(goal.id).item as WorkItem).progress).toEqual({ percent: 40, basis: 'Resume done', recorded_at: tDec10 });

    // Newer backfill (Dec 15, 60%) advances current progress.
    execAt({
      operation: 'update', request_id: 'bf-dec15', summary: 'Onsite round', recorded_at: tDec15,
      changes: [{ id: goal.id, expected_revision: 2, progress: { percent: 60, basis: 'Onsite round' } }],
    }, tNow + 1000);
    expect((get(goal.id).item as WorkItem).progress).toEqual({ percent: 60, basis: 'Onsite round', recorded_at: tDec15 });

    // Older backfill (Nov 25, 20%) does NOT overwrite the newer 60% current progress,
    // but stores the 20% snapshot on the record and sorts chronologically in history & timeline.
    execAt({
      operation: 'update', request_id: 'bf-nov25', summary: 'Portfolio draft', recorded_at: tNov25,
      changes: [{ id: goal.id, expected_revision: 3, progress: { percent: 20, basis: 'Portfolio draft' } }],
    }, tNow + 2000);
    expect((get(goal.id).item as WorkItem).progress).toEqual({ percent: 60, basis: 'Onsite round', recorded_at: tDec15 });

    const detail = get(goal.id);
    const records = detail.records as Array<{ request_id: string; recorded_at?: number; progress?: { percent: number } }>;
    // Chronological order: create (Dec 19) -> bf-dec15 (Dec 15) -> bf-dec10 (Dec 10) -> bf-nov25 (Nov 25)
    expect(records.map(r => r.request_id)).toEqual(['g-create', 'bf-dec15', 'bf-dec10', 'bf-nov25']);
    expect(records[3]).toMatchObject({ request_id: 'bf-nov25', recorded_at: tNov25, progress: { percent: 20 } });

    const fullRecord = run({ operation: 'record', request_id: 'bf-nov25' }).record as {
      recorded_at: number;
      changes: Array<{ progress?: { percent: number; basis: string } }>;
    };
    expect(fullRecord.recorded_at).toBe(tNov25);
    expect(fullRecord.changes[0].progress).toMatchObject({ percent: 20, basis: 'Portfolio draft' });

    // Timeline window covering November includes both the backfilled event and the item created in December.
    const novTimeline = execAt({ operation: 'timeline', since: Date.UTC(2026, 10, 1), until: Date.UTC(2026, 10, 30, 23, 59) }, tNow + 3000) as {
      timeline: { items: Array<{ id: string }>; events: Array<{ created_at: number; recorded_at?: number }> };
    };
    expect(novTimeline.timeline.items.map(i => i.id)).toContain(goal.id);
    expect(novTimeline.timeline.events).toEqual([expect.objectContaining({ created_at: tNov25, recorded_at: tNov25 })]);

    // Activity query covering November returns the backfilled record at its recorded_at timestamp.
    const novActivity = execAt({ operation: 'activity', since: Date.UTC(2026, 10, 1), until: Date.UTC(2026, 10, 30, 23, 59) }, tNow + 3000) as {
      activity: { records: Array<{ created_at: number }> };
    };
    expect(novActivity.activity.records).toEqual([expect.objectContaining({ created_at: tNov25 })]);
  });
});
