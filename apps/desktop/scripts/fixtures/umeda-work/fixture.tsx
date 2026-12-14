import { mountPage, subscription } from '../../ui-page/harness';
import type { WorkItem, WorkManagementRequest, WorkRecordSummary, WorkProgressRecord } from '@cindy/maker-shared/work-management';
import { WorkPage } from '../../../src/renderer/features/work-management/WorkPage';

const stamp = { dataOwnerId: 'work-fixture', ownerGeneration: 1 };
const DAY = 86_400_000;
void mountPage({
  host: ctx => {
    const item = (id: string, kind: WorkItem['kind'], title: string): WorkItem => ({ schema_version: 1, id, kind, title, description: '', status: kind === 'task' ? 'todo' : 'doing', project_ids: [], goal_ids: [], progress: null, revision: 1, created_at: 1795305600000, updated_at: 1795305600000 });
    // The timeline case needs dates relative to today so the calendar axis shows a real spread.
    const now = Date.now(), at = (days: number) => now - days * DAY;
    let items: WorkItem[] = ctx.case === 'empty' ? [] : ctx.case === 'timeline' ? [
      { ...item('goal', 'goal', 'Build durable habits'), description: 'Keep learning and turn useful ideas into practice.', progress: { percent: 25, basis: 'First reading milestone completed.' }, created_at: at(84), updated_at: at(3) },
      { ...item('project', 'project', 'Reading companion'), goal_ids: ['goal'], progress: { percent: 55, basis: 'Core reading flow and notes synced.' }, created_at: at(70), updated_at: at(1) },
      { ...item('project-2', 'project', 'Personal site refresh'), goal_ids: ['goal'], progress: { percent: 70, basis: 'Palette calibrated and deployed.' }, created_at: at(40), updated_at: at(2) },
      { ...item('task', 'task', 'Read a chapter'), project_ids: ['project'], status: 'doing', created_at: at(62), updated_at: at(1) },
      { ...item('task-2', 'task', 'Summarize useful ideas'), project_ids: ['project'], status: 'done', created_at: at(44), updated_at: at(12) },
      { ...item('task-3', 'task', 'Draft the reading plan'), project_ids: ['project'], status: 'todo', created_at: at(21), updated_at: at(21) },
      { ...item('task-4', 'task', 'Fix the broken bookmark'), project_ids: ['project-2'], status: 'blocked', created_at: at(9), updated_at: at(5) },
      { ...item('task-6', 'task', 'Deploy static build'), project_ids: ['project-2'], status: 'done', created_at: at(12), updated_at: at(12) },
      { ...item('task-5', 'task', 'Order the next book'), status: 'cancelled', created_at: at(6), updated_at: at(2) },
      { ...item('task-old', 'task', 'Set up the reading list'), project_ids: ['project'], status: 'done', created_at: at(200), updated_at: at(150) },
    ] : [
      { ...item('goal', 'goal', 'Build durable habits'), description: 'Keep learning and turn useful ideas into practice.', progress: { percent: 25, basis: 'First reading milestone completed.' } },
      { ...item('project', 'project', 'Reading companion'), goal_ids: ['goal'] },
      { ...item('task', 'task', 'Read a chapter'), project_ids: ['project'] },
      { ...item('task-2', 'task', ctx.case === 'long' ? 'Review a longer research note and preserve its sources, unanswered questions, and useful connections to the next project milestone' : 'Summarize useful ideas'), project_ids: ['project'] },
    ];
    const records = new Map<string, WorkRecordSummary[]>();
    const fullRecords = new Map<string, WorkProgressRecord>();
    const timelineEvents = [
      { sequence: 1, created_at: at(150), actor: 'user' as const, summary: 'Prepared initial reading list', item_ids: ['goal', 'task-old'] },
      { sequence: 2, created_at: at(62), actor: 'user' as const, summary: 'Started first chapter notes', item_ids: ['task'] },
      { sequence: 3, created_at: at(48), actor: 'agent' as const, agent_kind: 'claude', summary: 'Extracted key references into project journal', item_ids: ['task', 'project'] },
      { sequence: 4, created_at: at(44), actor: 'user' as const, summary: 'Created summary milestone', item_ids: ['task-2'] },
      { sequence: 5, created_at: at(30), actor: 'agent' as const, agent_kind: 'codex', summary: 'Updated project progress to 55%', item_ids: ['project', 'goal'] },
      { sequence: 6, created_at: at(12), actor: 'user' as const, summary: 'Completed idea synthesis and deployed static build', item_ids: ['task-2', 'task-6', 'project-2'] },
      { sequence: 7, created_at: at(9), actor: 'user' as const, summary: 'Logged bookmark parser issue', item_ids: ['task-4'] },
      { sequence: 8, created_at: at(5), actor: 'agent' as const, agent_kind: 'codex', summary: 'Blocked waiting for local fixture credentials', item_ids: ['task-4', 'project-2'] },
      { sequence: 9, created_at: at(2), actor: 'user' as const, summary: 'Cancelled duplicate book order', item_ids: ['task-5'] },
      { sequence: 10, created_at: at(1), actor: 'agent' as const, agent_kind: 'claude', summary: 'Drafted section comparisons and updated chapter status', item_ids: ['task', 'project'] },
    ];
    if (ctx.case === 'imported') {
      items[0].description = '# Build durable habits\n\n## Outcomes\n\n**A useful milestone**\n\n- Read a chapter\n\n| Item | Result |\n| --- | --- |\n| Reading | Started |\n\nSee [[Reading companion]].\n\n---\nKOS 导入来源：30_目标/Habits.md\n原始状态：active\n以下保留原始元数据；当前业务状态以 Umeda 为准，不自动回写原文档。\n\n```yaml\ntype: goal\nallocation_weight: 20\n```\n';
      const summary: WorkRecordSummary = { sequence: 1, request_id: 'imported-record', summary: 'Reader delivered', created_at: 1795305600000, actor: { kind: 'user' }, verification_count: 1 };
      records.set('goal', [summary]);
      fullRecords.set(summary.request_id, { schema_version: 1, ...summary, item_ids: ['project'], changes: [{ before: { ...items[1], status: 'todo' }, after: items[1] }], verification: [{ description: 'Readback matched', outcome: 'reported_passed' }] });
    }
    const changed = subscription('work-changed');
    let hasConflict = ctx.case === 'conflict';
    return { workManagement: {
      available: async () => true,
      syncStatus: async () => ({ scope: 'fixture', cursor: 2, queued: hasConflict ? 1 : 0, conflict_count: hasConflict ? 1 : 0, conflicts: hasConflict ? [{ request_id: 'fixture-conflict', error: 'WORK_VERSION_CONFLICT', summary: 'Offline progress update' }] : [] }),
      syncConflict: async () => ({ record: { summary: 'Offline progress update' }, local: [{ ...items[0], description: '**Local draft** remains available.', progress: { percent: 40, basis: 'Local milestone' } }], remote: [{ ...items[0], description: '**Shared update** from another device.', progress: { percent: 20, basis: 'Shared milestone' } }] }),
      resolveSync: async () => { hasConflict = false; (window as unknown as { __uiPage: { emit(name: string, value: unknown): void } }).__uiPage.emit('work-changed', stamp); },
      onChanged: changed,
      execute: async (request: WorkManagementRequest) => {
        if (request.operation === 'list') return { ok: true, items: items.filter(value => (!request.kind || value.kind === request.kind) && (!request.query || value.title.toLowerCase().includes(request.query.toLowerCase())) && (!request.project_id || value.project_ids.includes(request.project_id)) && (!request.goal_id || value.goal_ids.includes(request.goal_id) || value.project_ids.some(id => items.find(project => project.id === id)?.goal_ids.includes(request.goal_id!)))), next_after: null };
        if (request.operation === 'get') return { ok: true, item: items.find(value => value.id === request.id), records: records.get(request.id) ?? [], next_before_record: null };
        if (request.operation === 'record') return { ok: true, record: fullRecords.get(request.request_id) };
        if (request.operation === 'timeline') {
          // Same window rule as the host: open work always, finished work only when touched inside the window.
          const until = request.until ?? Date.now();
          const inWindow = items.filter(value => value.created_at <= until && (value.updated_at >= request.since || (value.status !== 'done' && value.status !== 'cancelled')));
          const included = new Set(inWindow.map(value => value.id));
          const context = items.filter(value => !included.has(value.id) && inWindow.some(row => row.project_ids.includes(value.id) || row.goal_ids.includes(value.id)));
          return { ok: true, timeline: {
            items: [...inWindow, ...context].map(({ id, kind, title, status, revision, progress, project_ids, goal_ids, created_at, updated_at }) => ({ id, kind, title, status, revision, progress, project_ids, goal_ids, created_at, updated_at })),
            events: timelineEvents.filter(event => event.created_at >= request.since && event.created_at <= until),
            truncated: false,
          } };
        }
        if (request.operation === 'create') {
          const value = { ...item(`created-${items.length}`, request.kind, request.title), description: request.description ?? '', project_ids: request.project_ids ?? [], goal_ids: request.goal_ids ?? [] };
          items = [...items, value]; return { ok: true, items: [value] };
        }
        if (request.operation === 'update') {
          const previous = items;
          for (const change of request.changes) {
            const { expected_revision: _revision, ...patch } = change;
            items = items.map(value => value.id === change.id ? { ...value, ...patch, revision: value.revision + 1 } : value);
            records.set(change.id, [{ sequence: 1, request_id: request.request_id, summary: request.summary, created_at: 1795305600000, actor: { kind: 'user' }, verification_count: 0 }]);
          }
          fullRecords.set(request.request_id, { schema_version: 1, request_id: request.request_id, summary: request.summary, created_at: 1795305600000, actor: { kind: 'user' }, item_ids: request.changes.map(change => change.id), changes: request.changes.map(change => ({ before: previous.find(value => value.id === change.id)!, after: items.find(value => value.id === change.id)! })), verification: [] });
          (window as unknown as { __uiPage: { emit(name: string, value: unknown): void } }).__uiPage.emit('work-changed', stamp);
          return { ok: true, items: request.changes.map(change => items.find(value => value.id === change.id)) };
        }
        throw new Error('No raw work records in this UI fixture');
      },
    } };
  },
  render: () => <WorkPage />,
});
