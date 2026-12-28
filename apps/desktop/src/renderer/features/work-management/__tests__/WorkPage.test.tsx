// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import en from '../../../i18n/locales/en/common.json';
import type { WorkItem, WorkItemKind, WorkManagementRequest, WorkManagementResponse, WorkOwnerStamp } from '@umeda/maker-shared/work-management';
const state = vi.hoisted(() => ({ owner: { dataOwnerId: 'fixture', dataOwnerGeneration: 1 }, error: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => state.owner }));
vi.mock('@/lib/toast', () => ({ toast: { error: state.error } }));
import { WorkPage } from '../WorkPage';
import { WorkItemForm } from '../WorkItemForm';

// Value: user stories 5/8 require a usable UI over the shared host API, live Agent
// changes, scoped late replies and idempotent save retry. Existing MCP/DB tests
// cannot observe rendered data or editor lifecycle. Minimal failures: two saves
// before acknowledgement, old-owner list response, progress without its basis.
// Tier: unit; real React/standard controls, isolated host API, no disk/network.
// Standalone duration: 2.57s locally (2026-11-22, including reading regressions).
const i18n = createInstance();
void i18n.init({ lng: 'en', resources: { en: { common: en } }, defaultNS: 'common', initAsync: false });
const row = (id: string, kind: WorkItemKind, title: string): WorkItem => ({ schema_version: 1, id, kind, title, description: '', status: kind === 'task' ? 'todo' : 'doing', project_ids: [], goal_ids: [], progress: null, revision: 1, created_at: 1, updated_at: 1 });
const importFooter = '\n\n---\nKOS 导入来源：30_目标/Learn.md\n原始状态：active\n以下保留原始元数据；当前业务状态以 Umeda 为准，不自动回写原文档。\n\n```yaml\ntype: goal\nallocation_weight: 20\n```\n';
const mount = (component = <WorkPage />) => render(<StrictMode><I18nextProvider i18n={i18n}>{component}</I18nextProvider></StrictMode>);
describe('work management UI', () => {
  let items: WorkItem[], listeners: Set<(owner: WorkOwnerStamp) => void>, execute: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    localStorage.clear();
    state.owner = { dataOwnerId: 'fixture', dataOwnerGeneration: 1 }; vi.clearAllMocks();
    const goal = row('goal', 'goal', 'Learn systems'), project = { ...row('project', 'project', 'Reader'), goal_ids: ['goal'] };
    items = [goal, project, { ...row('task', 'task', 'Read a chapter'), project_ids: ['project'] }]; listeners = new Set();
    execute = vi.fn(async (request: WorkManagementRequest): Promise<WorkManagementResponse> => {
      if (request.operation === 'list') return { ok: true, items: items.filter(v => (!request.kind || v.kind === request.kind) && (!request.project_id || v.project_ids.includes(request.project_id)) && (!request.goal_id || v.goal_ids.includes(request.goal_id))), next_after: null };
      if (request.operation === 'get') return { ok: true, item: items.find(v => v.id === request.id), records: [], next_before_record: null };
      return { ok: true, items: [] };
    });
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: { workManagement: { available: vi.fn(async () => true), execute, onChanged: (cb: (owner: WorkOwnerStamp) => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; } } } });
  });
  afterEach(cleanup);
  const notify = () => act(() => { for (const fn of listeners) fn({ dataOwnerId: 'fixture', ownerGeneration: 1 }); });

  // Unit / workbench navigation: opening a dashboard object must enter the existing
  // detail writer directly, even before its list loads. Earlier tests only select rows.
  it('opens a workbench-selected object through the existing scoped detail request', async () => {
    mount(<WorkPage initialId="goal" />);
    expect(await screen.findByRole('heading', { name: /^Learn systems$/ })).toBeTruthy();
    expect(execute).toHaveBeenCalledWith({ operation: 'get', id: 'goal' }, { dataOwnerId: 'fixture', ownerGeneration: 1 });
    expect(execute.mock.calls.every(([request]) => ['list', 'get'].includes(request.operation))).toBe(true);
  });

  it('creates a title-only to-do from the real form and shows the persisted item', async () => {
    execute.mockImplementation(async (request: WorkManagementRequest) => {
      if (request.operation === 'create') { const value = row('new-task', request.kind, request.title); items.push(value); return { ok: true, items: [value] }; }
      if (request.operation === 'get') return { ok: true, item: items.find(v => v.id === request.id), records: [] };
      return { ok: true, items: items.filter(v => request.operation !== 'list' || !request.kind || v.kind === request.kind), next_after: null };
    });
    mount();
    await screen.findByText('Read a chapter');
    fireEvent.click(screen.getByRole('button', { name: 'New to-do' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Make a note' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ operation: 'create', kind: 'task', title: 'Make a note', description: '', project_ids: [], goal_ids: [], request_id: expect.any(String) }), { dataOwnerId: 'fixture', ownerGeneration: 1 });
    expect(await screen.findByRole('heading', { name: 'Make a note' })).toBeTruthy();
  });

  it('marks a to-do complete through a versioned command and refreshes from the same host records', async () => {
    mount(); await screen.findByText('Read a chapter');
    execute.mockImplementationOnce(async (request: WorkManagementRequest) => {
      expect(request).toMatchObject({ operation: 'update', changes: [{ id: 'task', expected_revision: 1, status: 'done' }] });
      items[2] = { ...items[2], status: 'done', revision: 2 };
      return { ok: true, items: [items[2]] };
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Complete Read a chapter' }));
    await screen.findByText('Show completed and cancelled (1)');
    expect(screen.queryByRole('checkbox', { name: 'Complete Read a chapter' })).toBeNull();
    fireEvent.click(screen.getByLabelText('Show completed and cancelled (1)'));
    expect(screen.getByRole('checkbox', { name: 'Reopen Read a chapter' }).getAttribute('aria-checked')).toBe('true');
  });

  it('shows related to-dos and live Agent progress without loading model context', async () => {
    mount(); await screen.findByText('Read a chapter');
    fireEvent.click(screen.getByRole('radio', { name: 'Projects' }));
    fireEvent.click(await screen.findByRole('button', { name: /Reader.*In progress/ }));
    await screen.findByRole('heading', { name: 'Linked to-dos' });
    expect(within(screen.getByRole('complementary')).getByText('Read a chapter')).toBeTruthy();
    // Re-selecting the active row must not clear its detail without a refetch.
    fireEvent.click(screen.getByRole('button', { name: /Reader.*In progress/ }));
    expect(screen.getByRole('heading', { name: 'Reader' })).toBeTruthy();
    items[1] = { ...items[1], progress: { percent: 60, basis: 'Reader milestone delivered' }, revision: 2 };
    notify();
    expect(await screen.findByText('Reader milestone delivered')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('value')).toBe('60');
    expect(execute.mock.calls.every(([request]) => ['list', 'get'].includes(request.operation))).toBe(true);
  });

  it('requires a reason for a changed percentage and submits only changed fields', async () => {
    const goal = items[0], save = vi.fn(async () => ({ ok: true })), close = vi.fn();
    mount(<WorkItemForm kind="goal" item={goal} catalog={{ goal: [goal], project: [], task: [] }} save={save} close={close} />);
    fireEvent.change(screen.getByLabelText('Progress (%)'), { target: { value: '40' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter a percentage from 0 to 100 and explain the progress.')).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Progress note (optional)'), { target: { value: 'First milestone completed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ operation: 'update', summary: 'First milestone completed', changes: [{ id: 'goal', expected_revision: 1, progress: { percent: 40, basis: 'First milestone completed' } }] }));
  });

  // Value: the Scheme B timeline is the only view that pairs the bounded `timeline` projection
  // with deterministic project color families, decoupled Day/Week/Month zoom, sidebar filters,
  // mini-calendar navigation, and read-only hover previews for bars and dots. Existing DB/list
  // tests do not observe rendered filtering, calendar widening, or hover summaries.
  // Minimal failures: finished work outside the window leaking in, project filter failing to
  // narrow rows, empty filter hiding reset action, "Month" not widening to since=0, or hovering
  // a progress dot failing to surface its summary and agent kind. Tier: unit.
  it('draws the Scheme B timeline with project colors, filters, hover previews, calendar and scale switching', async () => {
    const day = 86_400_000, now = Date.now();
    items.push(
      { ...row('goal-2', 'goal', 'Build engineering depth'), status: 'doing', created_at: now - 20 * day, updated_at: now - 1 * day },
      { ...row('project-2', 'project', 'Writing club'), status: 'doing', created_at: now - 30 * day, updated_at: now - 2 * day },
      { ...row('task-2', 'task', 'Draft outline'), status: 'blocked', project_ids: ['project-2'], created_at: now - 10 * day, updated_at: now - 2 * day },
      { ...row('old-task', 'task', 'Fix return'), status: 'done', project_ids: ['project'], created_at: now - 200 * day, updated_at: now - 150 * day },
    );
    const original = execute.getMockImplementation()!;
    execute.mockImplementation((request: WorkManagementRequest, owner: WorkOwnerStamp) => {
      if (request.operation === 'timeline') return Promise.resolve({ ok: true, timeline: {
        items: items.map(({ id, kind, title, status, revision, progress, project_ids, goal_ids, created_at, updated_at }) => ({ id, kind, title, status, revision, progress, project_ids, goal_ids, created_at, updated_at })),
        events: [
          { sequence: 1, created_at: now - 2 * day, actor: 'agent' as const, agent_kind: 'codex', summary: 'Completed chapter notes', item_ids: ['task'] },
          { sequence: 2, created_at: now - 2 * day, actor: 'user' as const, summary: 'Blocked on draft feedback', item_ids: ['task-2'] },
        ],
        truncated: false,
      } });
      return original(request, owner);
    });
    mount(); await screen.findByText('Read a chapter');
    fireEvent.click(screen.getByRole('radio', { name: 'Timeline' }));
    const timeline = await screen.findByRole('region', { name: 'Timeline' });
    expect(await within(timeline).findByRole('button', { name: /^Read a chapter, Not started, / })).toBeTruthy();
    expect(within(timeline).getByRole('button', { name: /^Reader, In progress, / })).toBeTruthy();
    expect(within(timeline).queryByRole('button', { name: /^Fix return/ })).toBeNull();
    expect(execute).toHaveBeenCalledWith({ operation: 'timeline', since: expect.any(Number) }, { dataOwnerId: 'fixture', ownerGeneration: 1 });

    // Hovering a progress dot displays its summary and agent kind in a read-only tooltip.
    const dot = timeline.querySelector('[data-timeline-dot="1"]') as HTMLElement;
    expect(dot).toBeTruthy();
    fireEvent.mouseMove(dot, { clientX: 200, clientY: 200 });
    const tip = await screen.findByRole('tooltip');
    expect(within(tip).getByText('Completed chapter notes')).toBeTruthy();
    expect(within(tip).getByText('Agent · codex')).toBeTruthy();
    fireEvent.mouseLeave(dot);
    expect(screen.queryByRole('tooltip')).toBeNull();

    // Open the calendar & filter drawer (defaults closed on compact/14" viewports), resize it, and filter by project/status.
    fireEvent.click(screen.getByRole('button', { name: 'Calendar' }));
    const sidebar = within(timeline).getByRole('complementary', { name: 'Calendar and filters' });
    const sidebarHandle = within(timeline).getByRole('separator', { name: 'Resize calendar sidebar' });
    fireEvent.pointerDown(sidebarHandle, { button: 0, clientX: 236 });
    fireEvent.pointerMove(document, { clientX: 296 });
    fireEvent.pointerUp(document);
    expect(sidebarHandle.getAttribute('aria-valuenow')).toBe('296');
    expect(localStorage.getItem('umeda.work.timelineSidebarWidth')).toBe('296');
    fireEvent.doubleClick(sidebarHandle);
    expect(sidebarHandle.getAttribute('aria-valuenow')).toBe('236');
    fireEvent.click(within(sidebar).getByRole('button', { name: /Writing club/ }));
    expect(within(timeline).queryByRole('button', { name: /^Read a chapter, Not started, / })).toBeNull();
    expect(within(timeline).getByRole('button', { name: /^Draft outline, Blocked, / })).toBeTruthy();
    fireEvent.click(within(sidebar).getByRole('button', { name: 'Completed' }));
    expect(within(timeline).getByText('No matching work in this filter')).toBeTruthy();
    fireEvent.click(within(timeline).getByRole('button', { name: 'Reset filters' }));
    expect(within(timeline).getByRole('button', { name: /^Read a chapter, Not started, / })).toBeTruthy();

    // Verify the axis extends past today into future calendar dates.
    const tomorrow = new Date(now + day);
    const tomorrowKey = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
    expect(timeline.querySelector(`[data-axis-date="${tomorrowKey}"]`)).toBeTruthy();

    // Switching scale to Month widens the host query to full history (`since: 0`).
    fireEvent.click(screen.getByRole('radio', { name: /^Month$/ }));
    expect(await within(timeline).findByRole('button', { name: /^Fix return, Completed, / })).toBeTruthy();
    expect(execute).toHaveBeenCalledWith({ operation: 'timeline', since: 0 }, { dataOwnerId: 'fixture', ownerGeneration: 1 });

    // Dragging the timeline title-column divider widens the sticky label column without breaking pan.
    const labelHandle = within(timeline).getByRole('separator', { name: 'Resize title column' });
    fireEvent.pointerDown(labelHandle, { button: 0, clientX: 208 });
    fireEvent.pointerMove(document, { clientX: 288 });
    fireEvent.pointerUp(document);
    expect(labelHandle.getAttribute('aria-valuenow')).toBe('288');
    expect(localStorage.getItem('umeda.work.timelineLabelWidth')).toBe('288');

    // Clicking a row opens the detail pane, collapses the sidebar, keeps opaque --surface on the sticky label cell,
    // and exposes a draggable detail-pane divider (dragging left widens the right-hand detail pane).
    const selectedButton = within(timeline).getByRole('button', { name: /^Read a chapter, Not started, / });
    fireEvent.click(selectedButton);
    expect(await screen.findByRole('heading', { name: 'Read a chapter' })).toBeTruthy();
    expect(within(timeline).queryByRole('complementary', { name: 'Calendar and filters' })).toBeNull();
    expect(selectedButton.closest('div')?.className).toContain('bg-[var(--surface)]');
    const detailHandle = screen.getByRole('separator', { name: 'Resize details pane' });
    fireEvent.pointerDown(detailHandle, { button: 0, clientX: 800 });
    fireEvent.pointerMove(document, { clientX: 720 });
    fireEvent.pointerUp(document);
    expect(detailHandle.getAttribute('aria-valuenow')).toBe('540');
    expect(localStorage.getItem('umeda.work.detailPaneWidth')).toBe('540');

    // Goals assign deterministic collision-free palette slots rather than falling back to a colliding hash.
    fireEvent.click(screen.getByRole('radio', { name: 'Goals' }));
    const goal1Button = await within(timeline).findByRole('button', { name: /^Learn systems, In progress, / });
    const goal2Button = within(timeline).getByRole('button', { name: /^Build engineering depth, In progress, / });
    const dotColor = (btn: HTMLElement) => (btn.previousElementSibling as HTMLElement | null)?.style.backgroundColor;
    expect(dotColor(goal1Button)).toBe('var(--work-project-1)');
    expect(dotColor(goal2Button)).toBe('var(--work-project-2)');
  });

  it('blocks duplicate submits and retries the identical command after a lost acknowledgement', async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error('ack lost')).mockResolvedValueOnce({ ok: true, items: [row('created', 'task', 'One thing')] });
    const close = vi.fn();
    mount(<WorkItemForm kind="task" catalog={{ goal: [], project: [], task: [] }} save={save} close={close} />);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'One thing' } });
    const form = screen.getByRole('button', { name: 'Save' }).closest('form')!;
    fireEvent.submit(form); fireEvent.submit(form);
    await waitFor(() => expect(close).toHaveBeenCalledWith('created'));
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[0][0]).toEqual(save.mock.calls[1][0]);
  });

  it('drops old-owner data and invalidations when the owner changes', async () => {
    let resolveOld!: (value: WorkManagementResponse) => void;
    execute.mockImplementation((request: WorkManagementRequest, owner: WorkOwnerStamp) => {
      if (owner.dataOwnerId === 'fixture' && request.operation === 'list' && request.kind === 'task') return new Promise(resolve => { resolveOld = resolve; });
      return Promise.resolve({ ok: true, items: request.operation === 'list' && request.kind === 'task' ? [row('new', 'task', 'New owner task')] : [], next_after: null });
    });
    const view = mount();
    await waitFor(() => expect(resolveOld).toBeTruthy());
    state.owner = { dataOwnerId: 'other-owner', dataOwnerGeneration: 2 };
    view.rerender(<StrictMode><I18nextProvider i18n={i18n}><WorkPage /></I18nextProvider></StrictMode>);
    await screen.findByText('New owner task');
    await act(async () => { resolveOld({ ok: true, items: [row('old', 'task', 'Private old task')] }); });
    expect(screen.queryByText('Private old task')).toBeNull();
    const count = execute.mock.calls.length;
    notify();
    expect(execute).toHaveBeenCalledTimes(count);
  });

  it('drops a late history page after selecting a different object for the same owner', async () => {
    const original = execute.getMockImplementation()!;
    let resolveHistory!: (result: WorkManagementResponse) => void;
    execute.mockImplementation((request: WorkManagementRequest, owner: WorkOwnerStamp) => {
      if (request.operation === 'get' && request.id === 'goal') {
        if (request.before_record) return new Promise(resolve => { resolveHistory = resolve; });
        return Promise.resolve({ ok: true, item: items[0], records: [], next_before_record: 7 });
      }
      return original(request, owner);
    });
    mount(); await screen.findByText('Read a chapter');
    fireEvent.click(screen.getByRole('radio', { name: 'Goals' }));
    fireEvent.click(await screen.findByRole('button', { name: /Learn systems.*In progress/ }));
    const history = await screen.findByRole('region', { name: 'Progress history' });
    fireEvent.click(await within(history).findByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(resolveHistory).toBeTruthy());
    fireEvent.click(screen.getByRole('radio', { name: 'Projects' }));
    fireEvent.click(await screen.findByRole('button', { name: /Reader.*In progress/ }));
    await screen.findByRole('heading', { name: 'Reader' });
    await act(async () => { resolveHistory({ ok: true, records: [{ sequence: 6, request_id: 'old-history', summary: 'Previous goal history', created_at: 1, actor: { kind: 'user' }, verification_count: 0 }], next_before_record: null }); });
    expect(screen.queryByText('Previous goal history')).toBeNull();
  });

  // Screenshot regression: imported YAML leaked into plain text, history had no
  // action, and related-object navigation retained the old pane's scroll offset.
  // These rendered outcomes are absent from the existing persistence tests.
  it('renders imported Markdown without metadata in the live editor and preserves the original metadata when editing', async () => {
    items[0].description = '## Outcomes\n\n**A useful milestone**\n\n- Read a chapter\n\nSee [[Reader]].' + importFooter;
    mount(); await screen.findByText('Read a chapter');
    fireEvent.click(screen.getByRole('radio', { name: 'Goals' }));
    fireEvent.click(await screen.findByRole('button', { name: /Learn systems.*In progress/ }));
    const detailPane = await screen.findByRole('complementary');
    await waitFor(() => expect(detailPane.textContent).toContain('Outcomes'));
    expect(detailPane.textContent).toContain('A useful milestone');
    expect(screen.queryByText(/allocation_weight/)).toBeNull();
    // Editing happens directly inside the detail pane without a separate modal dialog.
    expect(screen.queryByRole('dialog')).toBeNull();
    const titleField = within(detailPane).getByLabelText('Title') as HTMLTextAreaElement;
    fireEvent.change(titleField, { target: { value: 'Learn systems deeply' } });
    fireEvent.click(await within(detailPane).findByRole('button', { name: 'Save' }));
    await waitFor(() => expect(execute.mock.calls.some(([r]) => r.operation === 'update')).toBe(true));
    const command = execute.mock.calls.find(([r]) => r.operation === 'update')![0];
    expect(command.changes[0]).toMatchObject({ id: 'goal', title: 'Learn systems deeply' });
    // Updating progress happens inline right on the detail pane.
    fireEvent.click(within(detailPane).getByRole('button', { name: 'Set progress' }));
    fireEvent.change(within(detailPane).getByLabelText('Progress (%)'), { target: { value: '35' } });
    fireEvent.change(within(detailPane).getByLabelText('Progress note (optional)'), { target: { value: 'Milestone logged' } });
    fireEvent.click(within(detailPane).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(execute.mock.calls.filter(([r]) => r.operation === 'update').length).toBe(2));
    // Related-object navigation still resets the detail pane's scroll offset.
    detailPane.scrollTop = 850;
    fireEvent.click(within(detailPane).getByRole('button', { name: 'Reader' }));
    await screen.findByRole('heading', { name: 'Reader' });
    expect(screen.getByRole('complementary').scrollTop).toBe(0);
  });

  it('opens a full progress record and navigates to its changed object at the top of the detail pane', async () => {
    const original = execute.getMockImplementation()!;
    execute.mockImplementation((request: WorkManagementRequest, owner: WorkOwnerStamp) => {
      if (request.operation === 'record') return Promise.resolve({ ok: true, record: { schema_version: 1, request_id: 'delivery', summary: 'Reader delivered', created_at: 1, actor: { kind: 'user' }, item_ids: ['project'], changes: [{ before: { ...items[1], status: 'todo', goal_ids: [] }, after: items[1] }], verification: [{ description: 'Readback matched', outcome: 'reported_passed' }] } });
      if (request.operation === 'get' && request.id === 'goal') return Promise.resolve({ ok: true, item: items[0], records: [{ sequence: 1, request_id: 'delivery', summary: 'Reader delivered', created_at: 1, actor: { kind: 'user' }, verification_count: 1 }] });
      return original(request, owner);
    });
    mount(); await screen.findByText('Read a chapter');
    fireEvent.click(screen.getByRole('radio', { name: 'Goals' }));
    fireEvent.click(await screen.findByRole('button', { name: /Learn systems.*In progress/ }));
    const pane = await screen.findByRole('complementary'); pane.scrollTop = 850;
    fireEvent.click(await screen.findByRole('button', { name: /Reader delivered/ }));
    let dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Readback matched')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Learn systems' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('complementary').scrollTop).toBe(0);
    screen.getByRole('complementary').scrollTop = 850;
    fireEvent.click(screen.getByRole('button', { name: /Reader delivered/ }));
    dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('Readback matched');
    fireEvent.click(within(dialog).getByRole('button', { name: /Reader/ }));
    await screen.findByRole('heading', { name: 'Reader' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('complementary').scrollTop).toBe(0);
  });

  it('marks tasks whose parent project is in Trash with strikethrough and lets the user convert them to standalone', async () => {
    const trashedProject: WorkItem = { ...items[1], deleted_at: 500 };
    const original = execute.getMockImplementation()!;
    execute.mockImplementation((request: WorkManagementRequest, owner: WorkOwnerStamp) => {
      if (request.operation === 'list' && request.trashed) {
        return Promise.resolve({ ok: true, items: [trashedProject], next_after: null });
      }
      if (request.operation === 'list' && request.kind === 'project') {
        return Promise.resolve({ ok: true, items: [], next_after: null });
      }
      if (request.operation === 'list' && request.kind === 'task') {
        return Promise.resolve({
          ok: true,
          items: [{ ...items[2], trashed_parents: [{ id: trashedProject.id, kind: 'project', title: trashedProject.title, deleted_at: 500 }] }],
          next_after: null,
        });
      }
      return original(request, owner);
    });
    mount();
    expect(await screen.findByText('Read a chapter')).toBeTruthy();
    const standaloneBtn = await screen.findByRole('button', { name: 'Make standalone' });
    fireEvent.click(standaloneBtn);
    await waitFor(() => {
      expect(execute).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: 'update',
          changes: [expect.objectContaining({ id: 'task', project_ids: [], goal_ids: [] })],
        }),
        expect.anything(),
      );
    });
    // Switching to Trash tab shows the trashed project with Restore and Delete permanently actions.
    fireEvent.click(screen.getByRole('radio', { name: 'Trash' }));
    expect(await screen.findByRole('button', { name: 'Restore' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete permanently' })).toBeTruthy();
  });

  it('lets the user backfill progress with a custom date and time', async () => {
    mount();
    await screen.findByText('Read a chapter');
    fireEvent.click(screen.getByRole('radio', { name: 'Goals' }));
    fireEvent.click(await screen.findByRole('button', { name: /Learn systems.*In progress/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Set progress' }));

    fireEvent.click(await screen.findByLabelText('Progress time'));
    fireEvent.click(await screen.findByRole('button', { name: 'Yesterday' }));
    const hourInput = screen.getByLabelText('Hour');
    const minuteInput = screen.getByLabelText('Minute');
    fireEvent.change(hourInput, { target: { value: '18' } });
    fireEvent.change(minuteInput, { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));

    fireEvent.change(screen.getByLabelText('Progress (%)'), { target: { value: '25' } });
    fireEvent.change(screen.getByLabelText('Progress note (optional)'), { target: { value: 'Backfilled milestone' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    const yesterday = new Date(Date.now() - 86_400_000);
    const expectedTs = new Date(yesterday.getFullYear(), yesterday.getMonth(), yesterday.getDate(), 18, 30, 0, 0).getTime();
    await waitFor(() => {
      expect(execute).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: 'update',
          summary: 'Backfilled milestone',
          recorded_at: expectedTs,
          changes: [expect.objectContaining({ id: 'goal', progress: { percent: 25, basis: 'Backfilled milestone' } })],
        }),
        expect.anything(),
      );
    });
  });

  // Value: opening /work and switching tabs must avoid availability IPC waterfalls
  // and redundant 4-list reloads on every tab click while keeping scoped search accurate.
  // Existing tests only assert rendered results, not query counts or cached availability.
  // Minimal failures: switching tabs with an empty query refires 4 list calls; remounting
  // for the same owner blocks on an uncached available() promise before rendering tabs.
  // Tier: unit.
  it('avoids redundant list fetches on tab switches and reuses cached availability on remount', async () => {
    const view = mount();
    await screen.findByText('Read a chapter');
    const initialListCalls = execute.mock.calls.filter(([r]) => r.operation === 'list').length;
    expect(initialListCalls).toBe(4);

    // Switching tabs with an empty query renders cached catalogs with zero extra list IPCs.
    fireEvent.click(screen.getByRole('radio', { name: 'Projects' }));
    expect(screen.getByRole('button', { name: /Reader.*In progress/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Goals' }));
    expect(screen.getByRole('button', { name: /Learn systems.*In progress/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Trash' }));
    expect(execute.mock.calls.filter(([r]) => r.operation === 'list').length).toBe(initialListCalls);

    // Searching on Projects only queries kind:'project', and clearing/switching restores it.
    fireEvent.click(screen.getByRole('radio', { name: 'Projects' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Search by title' }), { target: { value: 'Read' } });
    await waitFor(() => {
      expect(execute.mock.calls.slice(initialListCalls).map(([r]) => r)).toEqual([
        { operation: 'list', kind: 'project', limit: 50, query: 'Read' },
      ]);
    });
    const afterSearchCalls = execute.mock.calls.length;
    fireEvent.click(screen.getByRole('radio', { name: 'To-dos' }));
    await waitFor(() => {
      expect(execute.mock.calls.slice(afterSearchCalls).map(([r]) => r)).toEqual([
        { operation: 'list', kind: 'project', limit: 50 },
      ]);
    });

    // Remounting for the same owner paints tabs immediately even while background available() is still pending.
    const api = window.electronAPI.workManagement;
    let resolveNextAvailable!: (ok: boolean) => void;
    api.available = vi.fn(() => new Promise<boolean>(resolve => { resolveNextAvailable = resolve; }));
    view.unmount();
    mount();
    expect(screen.getByRole('radio', { name: 'To-dos' })).toBeTruthy();
    await act(async () => { resolveNextAvailable(true); });
  });

  // 测试价值
  // - 生产入口与可观察结果：WorkPage 在自动保存触发 queued 同步与同对象后台刷新时，不弹出顶部整行 banner、
  //   不把关联待办清空再重挂，且静默保存期间不禁用详情栏的删除/状态等相邻控件。
  // - Bug／规则依据：工作管理写内容时自动保存触发 queued banner 反复显隐、详情关联列表清空重挂导致整页抖动。
  // - 现有覆盖缺口：既有测试未覆盖 syncStatus.queued > 0 与同对象 version 刷新的无跳变稳定行为。
  // - 最小失败输入：打开项目详情，syncStatus 返回 queued: 1（无冲突无错误），并触发同对象后台刷新与静默自动保存。
  // - tier：unit（jsdom + 内存 workManagement API stub）。
  it('keeps queued sync inline without mounting a page banner and preserves related lists during silent autosave refresh', async () => {
    let queued = 0;
    let resolveRelatedReload: ((value: WorkManagementResponse) => void) | null = null;
    let holdRelatedReload = false;
    let resolveUpdate: ((value: WorkManagementResponse) => void) | null = null;
    const original = execute.getMockImplementation()!;
    execute.mockImplementation((request: WorkManagementRequest, owner: WorkOwnerStamp) => {
      if (request.operation === 'list' && request.project_id === 'project' && holdRelatedReload) {
        return new Promise(resolve => { resolveRelatedReload = resolve; });
      }
      if (request.operation === 'update') {
        queued = 1;
        return new Promise(resolve => { resolveUpdate = resolve; });
      }
      return original(request, owner);
    });
    const api = window.electronAPI.workManagement as unknown as Record<string, unknown>;
    api.syncStatus = vi.fn(async () => ({ scope: 'relay', cursor: 1, queued, conflict_count: 0, conflicts: [] }));

    mount();
    await screen.findByText('Read a chapter');
    fireEvent.click(screen.getByRole('radio', { name: 'Projects' }));
    fireEvent.click(await screen.findByRole('button', { name: /Reader.*In progress/ }));
    const detailPane = await screen.findByRole('complementary');
    await within(detailPane).findByText('Read a chapter');

    // Trigger a silent text blur save while sync becomes queued=1 and related list reload is pending.
    holdRelatedReload = true;
    const titleField = within(detailPane).getByLabelText('Title') as HTMLTextAreaElement;
    fireEvent.change(titleField, { target: { value: 'Reader v2' } });
    fireEvent.blur(titleField);
    await waitFor(() => expect(resolveUpdate).toBeTruthy());

    // Silent autosave must not disable sibling controls like Trash while in flight.
    expect((within(detailPane).getByRole('button', { name: 'Move to Trash' }) as HTMLButtonElement).disabled).toBe(false);

    items[1] = { ...items[1], title: 'Reader v2', revision: 2 };
    await act(async () => {
      resolveUpdate!({ ok: true, items: [items[1]] });
    });

    // Queued sync status renders inline inside <header> rather than as a full-width sibling banner pushing content down.
    const header = document.querySelector('header')!;
    expect(await within(header).findByText(/1 change\(s\) waiting to sync/)).toBeTruthy();
    expect(header.nextElementSibling?.textContent ?? '').not.toContain('waiting to sync');

    // While the same-item related-tasks refresh is still in flight, the existing related task row stays mounted (no collapse/bounce).
    await waitFor(() => expect(resolveRelatedReload).toBeTruthy());
    expect(within(detailPane).getByText('Read a chapter')).toBeTruthy();

    await act(async () => {
      resolveRelatedReload!({ ok: true, items: [items[2]], next_after: null });
    });
    expect(within(detailPane).getByText('Read a chapter')).toBeTruthy();
  });
});
