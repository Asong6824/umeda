import type { WorkItemKind, WorkItemStatus, WorkTimeline, WorkTimelineEvent, WorkTimelineItem } from '@umeda/maker-shared/work-management';

export type WorkTimelineScale = 'day' | 'week' | 'month';
export const WORK_TIMELINE_SCALES: readonly WorkTimelineScale[] = ['day', 'week', 'month'];
export const WORK_TIMELINE_STATUSES: readonly WorkItemStatus[] = ['todo', 'doing', 'done', 'blocked', 'cancelled'];
export type WorkTimelineStatusFilter = 'all' | 'active' | WorkItemStatus;
export type WorkTimelineActorFilter = 'all' | 'user' | 'agent';
export type WorkTimelineViewMode = 'grouped' | 'status';
export type WorkProjectPaletteSlot = 1 | 2 | 3 | 4 | 5 | 'neutral';

export const PROJECT_SLOT_VAR: Record<WorkProjectPaletteSlot, string> = {
  1: 'var(--work-project-1)',
  2: 'var(--work-project-2)',
  3: 'var(--work-project-3)',
  4: 'var(--work-project-4)',
  5: 'var(--work-project-5)',
  neutral: 'var(--work-project-neutral)',
};

const DAY = 86_400_000;
const DEFAULT_WINDOW_DAYS = 90;
const FUTURE_EXTENSION_DAYS: Record<WorkTimelineScale, number> = { day: 30, week: 60, month: 180 };
const STATUS_ORDER: readonly WorkItemStatus[] = ['doing', 'blocked', 'todo', 'done', 'cancelled'];
const EMPTY_SET: ReadonlySet<string> = new Set();

export interface WorkTimelineTick { at: number; major: boolean }
export interface WorkTimelineDay {
  at: number;
  dateKey: string;
  day: number;
  month: number;
  year: number;
  weekday: number;
  isWeekend: boolean;
  isMonday: boolean;
  isFirstOfMonth: boolean;
  isToday: boolean;
}
export interface WorkTimelineMonthSpan {
  key: string;
  year: number;
  month: number;
  startIndex: number;
  count: number;
}
export interface WorkTimelineRow {
  item: WorkTimelineItem;
  projectId: string | null;
  projectTitle: string | null;
  slot: WorkProjectPaletteSlot;
  start: number;
  end: number;
  barVisible: boolean;
  sameDayFinished: boolean;
  events: WorkTimelineEvent[];
  childCount?: number;
  collapsed?: boolean;
}
export interface WorkTimelineGroup {
  key: string;
  header: WorkTimelineRow | null;
  ungrouped: boolean;
  sectionStatus?: WorkItemStatus;
  rows: WorkTimelineRow[];
}
export interface WorkTimelineProjectOption {
  id: string;
  title: string;
  slot: WorkProjectPaletteSlot;
  status: WorkItemStatus;
  progress: number | null;
  taskCount: number;
}
export interface WorkTimelineLayout {
  start: number;
  end: number;
  now: number;
  scale: WorkTimelineScale;
  tickStyle: 'day' | 'week' | 'month' | 'year';
  days: WorkTimelineDay[];
  monthSpans: WorkTimelineMonthSpan[];
  ticks: WorkTimelineTick[];
  groups: WorkTimelineGroup[];
  projects: WorkTimelineProjectOption[];
  rowCount: number;
  hasItemsInWindow: boolean;
}
export interface WorkCalendarCell {
  at: number;
  dateKey: string;
  day: number;
  isWeekend: boolean;
  isToday: boolean;
  projectSlots: WorkProjectPaletteSlot[];
  eventCount: number;
}

export const startOfDay = (value: number): number => {
  const date = new Date(value);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
};

export function workTimelineDateKey(value: number): string {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function isWeekendDay(value: number): boolean {
  const day = new Date(value).getDay();
  return day === 0 || day === 6;
}

export function isFinishedWork(status: WorkItemStatus): boolean {
  return status === 'done' || status === 'cancelled';
}

function buildKindSlotMap(
  items: readonly (Pick<WorkTimelineItem, 'id' | 'kind'> & { created_at?: number })[],
  kind: 'project' | 'goal',
): Map<string, WorkProjectPaletteSlot> {
  const matched = items
    .filter(item => item.kind === kind)
    .sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const map = new Map<string, WorkProjectPaletteSlot>();
  matched.forEach((item, index) => {
    map.set(item.id, ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5);
  });
  return map;
}

/**
 * Deterministic project color-family assignment over the 5 registered shared-palette slots.
 * When given the full list of known projects, assigns slots in immutable `(created_at, id)`
 * order so the first 5 projects are guaranteed distinct colors and stay stable across filters.
 */
export function buildProjectSlotMap(
  items: readonly (Pick<WorkTimelineItem, 'id' | 'kind'> & { created_at?: number })[],
): Map<string, WorkProjectPaletteSlot> {
  return buildKindSlotMap(items, 'project');
}

export function buildGoalSlotMap(
  items: readonly (Pick<WorkTimelineItem, 'id' | 'kind'> & { created_at?: number })[],
): Map<string, WorkProjectPaletteSlot> {
  return buildKindSlotMap(items, 'goal');
}

/** Deterministic fallback hash for standalone IDs (such as goals) not in a project table. */
export function workProjectPaletteSlot(projectId: string | null | undefined, slotMap?: ReadonlyMap<string, WorkProjectPaletteSlot>): WorkProjectPaletteSlot {
  if (!projectId) return 'neutral';
  const mapped = slotMap?.get(projectId);
  if (mapped) return mapped;
  let hash = 2166136261;
  for (let i = 0; i < projectId.length; i++) {
    hash ^= projectId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (((hash >>> 0) % 5) + 1) as 1 | 2 | 3 | 4 | 5;
}

/**
 * Host fetch window decoupled from zoom granularity:
 * - `day` / `week` load the recent 90 days by default, widening automatically if the user
 *   browses an earlier month in the left mini-calendar.
 * - `month` asks the host for the full history (`since = 0`).
 */
export function workTimelineSince(scale: WorkTimelineScale, now: number, anchorYear?: number, anchorMonth?: number): number {
  if (scale === 'month') return 0;
  const recent = startOfDay(now - (DEFAULT_WINDOW_DAYS - 1) * DAY);
  if (anchorYear === undefined || anchorMonth === undefined) return recent;
  const anchorStart = new Date(anchorYear, anchorMonth, 1).getTime();
  return Number.isFinite(anchorStart) ? Math.min(recent, anchorStart) : recent;
}

/** Fraction of the axis width, clamped to the visible window. */
export function workTimelinePosition(axis: { start: number; end: number }, at: number): number {
  const span = axis.end - axis.start;
  return span > 0 ? Math.min(1, Math.max(0, (at - axis.start) / span)) : 0;
}

export function buildWorkCalendarMonth(input: {
  year: number;
  month: number;
  now: number;
  timeline: WorkTimeline;
  selectedProjectIds?: ReadonlySet<string>;
}): (WorkCalendarCell | null)[] {
  const { year, month, now, timeline } = input;
  const selectedProjects = input.selectedProjectIds ?? EMPTY_SET;
  const byId = new Map(timeline.items.map(item => [item.id, item]));
  const projectSlotMap = buildProjectSlotMap(timeline.items);
  const goalSlotMap = buildKindSlotMap(timeline.items, 'goal');
  const todayKey = workTimelineDateKey(now);
  const first = new Date(year, month, 1);
  const last = new Date(year, month + 1, 0);
  const startOffset = first.getDay(); // Sunday = 0 .. Saturday = 6
  const totalDays = last.getDate();

  const daySlots = new Map<string, Set<WorkProjectPaletteSlot>>();
  const dayCounts = new Map<string, number>();

  for (const event of timeline.events) {
    const d = new Date(event.created_at);
    if (d.getFullYear() !== year || d.getMonth() !== month) continue;
    const key = workTimelineDateKey(event.created_at);
    let matched = false;
    for (const id of event.item_ids) {
      const item = byId.get(id);
      if (!item) continue;
      const projectId = item.kind === 'project'
        ? item.id
        : item.kind === 'task'
          ? item.project_ids.find(pid => byId.get(pid)?.kind === 'project') ?? null
          : null;
      if (selectedProjects.size > 0 && (!projectId || !selectedProjects.has(projectId))) continue;
      matched = true;
      const slot = projectId ? workProjectPaletteSlot(projectId, projectSlotMap) : (item.kind === 'goal' ? workProjectPaletteSlot(item.id, goalSlotMap) : 'neutral');
      let set = daySlots.get(key);
      if (!set) { set = new Set(); daySlots.set(key, set); }
      set.add(slot);
    }
    if (matched) dayCounts.set(key, (dayCounts.get(key) ?? 0) + 1);
  }

  const cells: (WorkCalendarCell | null)[] = Array.from({ length: startOffset }, () => null);
  for (let day = 1; day <= totalDays; day++) {
    const at = new Date(year, month, day, 12, 0, 0, 0).getTime();
    const key = workTimelineDateKey(at);
    const slots = daySlots.get(key);
    cells.push({
      at,
      dateKey: key,
      day,
      isWeekend: isWeekendDay(at),
      isToday: key === todayKey,
      projectSlots: slots ? [...slots].slice(0, 3) : [],
      eventCount: dayCounts.get(key) ?? 0,
    });
  }
  return cells;
}

/**
 * Lays the host projection out on a calendar axis. A bar runs from creation to the latest
 * progress for finished work and to now for open work; dots are the records that touched the
 * item. Hue encodes the project family (deterministic over the shared palette); shape encodes
 * status. Nothing here reads a plan: the model has no planned dates.
 */
export function buildWorkTimeline(input: {
  timeline: WorkTimeline;
  kind: WorkItemKind;
  query: string;
  scale: WorkTimelineScale;
  now: number;
  since?: number;
  anchorYear?: number;
  anchorMonth?: number;
  statusFilter?: WorkTimelineStatusFilter;
  actorFilter?: WorkTimelineActorFilter;
  selectedProjectIds?: ReadonlySet<string>;
  collapsedProjectIds?: ReadonlySet<string>;
  viewMode?: WorkTimelineViewMode;
}): WorkTimelineLayout {
  const { timeline, kind, scale, now } = input;
  const needle = input.query.trim().toLowerCase();
  const statusFilter = input.statusFilter ?? 'all';
  const actorFilter = input.actorFilter ?? 'all';
  const selectedProjects = input.selectedProjectIds ?? EMPTY_SET;
  const collapsedProjects = input.collapsedProjectIds ?? EMPTY_SET;
  const viewMode: WorkTimelineViewMode = kind === 'task' ? (input.viewMode ?? 'grouped') : 'grouped';
  const since = input.since ?? workTimelineSince(scale, now);

  const byId = new Map(timeline.items.map(item => [item.id, item]));
  const projectSlotMap = buildProjectSlotMap(timeline.items);
  const goalSlotMap = buildKindSlotMap(timeline.items, 'goal');
  const eventsByItem = new Map<string, WorkTimelineEvent[]>();
  for (const event of [...timeline.events].sort((a, b) => a.created_at - b.created_at || a.sequence - b.sequence)) {
    for (const id of event.item_ids) {
      if (!byId.has(id)) continue;
      const known = eventsByItem.get(id);
      if (known) known.push(event); else eventsByItem.set(id, [event]);
    }
  }

  // Only work inside the active window becomes a row; context projects/goals are kept for titles.
  const inWindow = (item: WorkTimelineItem): boolean =>
    (item.created_at <= now && (item.updated_at >= since || !isFinishedWork(item.status)))
    || (eventsByItem.get(item.id)?.length ?? 0) > 0;

  const primaryProjectOf = (item: WorkTimelineItem): WorkTimelineItem | undefined => {
    if (item.kind === 'project') return item;
    if (item.kind !== 'task') return undefined;
    return item.project_ids.map(id => byId.get(id)).find(value => value?.kind === 'project');
  };

  const matchesStatus = (item: WorkTimelineItem): boolean => {
    if (statusFilter === 'all') return true;
    if (statusFilter === 'active') return !isFinishedWork(item.status);
    return item.status === statusFilter;
  };
  const matchesActor = (item: WorkTimelineItem): boolean => {
    if (actorFilter === 'all') return true;
    return (eventsByItem.get(item.id) ?? []).some(event => event.actor === actorFilter);
  };
  const matchesQuery = (item: WorkTimelineItem): boolean =>
    !needle || item.title.toLowerCase().includes(needle);
  const matchesFilters = (item: WorkTimelineItem): boolean =>
    matchesStatus(item) && matchesActor(item) && matchesQuery(item);

  const windowItemsByKind = timeline.items
    .filter(item => item.kind === kind && inWindow(item))
    .sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // Build project options list for the left sidebar legend-as-filter.
  const projectTaskCounts = new Map<string, number>();
  for (const item of timeline.items) {
    if (item.kind === 'task' && inWindow(item)) {
      const proj = primaryProjectOf(item);
      if (proj) projectTaskCounts.set(proj.id, (projectTaskCounts.get(proj.id) ?? 0) + 1);
    }
  }
  const projectItems = timeline.items
    .filter(item => item.kind === 'project' && (inWindow(item) || projectTaskCounts.has(item.id)))
    .sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const projects: WorkTimelineProjectOption[] = projectItems.map(project => ({
    id: project.id,
    title: project.title,
    slot: workProjectPaletteSlot(project.id, projectSlotMap),
    status: project.status,
    progress: project.progress?.percent ?? null,
    taskCount: projectTaskCounts.get(project.id) ?? 0,
  }));

  // Extend the calendar axis past today so the user can freely pan into future weeks/months,
  // and widen further if the user browses an even later month in the mini-calendar.
  const defaultEnd = startOfDay(now) + (FUTURE_EXTENSION_DAYS[scale] + 1) * DAY;
  const anchorEnd = input.anchorYear !== undefined && input.anchorMonth !== undefined
    ? startOfDay(new Date(input.anchorYear, input.anchorMonth + 1, 1).getTime()) + DAY
    : 0;
  const end = Math.max(defaultEnd, Number.isFinite(anchorEnd) ? anchorEnd : 0);
  const allWindowCandidates = windowItemsByKind;
  const earliestEvent = timeline.events.reduce((min, event) => Math.min(min, event.created_at), Infinity);
  const earliestItem = allWindowCandidates.length ? allWindowCandidates[0].created_at : now - (DEFAULT_WINDOW_DAYS - 1) * DAY;
  const earliest = Math.min(earliestItem, earliestEvent);
  const start = scale === 'month'
    ? startOfDay(Math.min(earliest, now - (DEFAULT_WINDOW_DAYS - 1) * DAY))
    : since;

  const rowOf = (item: WorkTimelineItem, extra?: { childCount?: number; collapsed?: boolean }): WorkTimelineRow => {
    const project = primaryProjectOf(item);
    const itemEvents = eventsByItem.get(item.id) ?? [];
    const earliestItemEvent = itemEvents.length ? itemEvents[0].created_at : item.created_at;
    const latestItemEvent = itemEvents.length ? itemEvents[itemEvents.length - 1].created_at : item.updated_at;
    const rowStart = Math.min(item.created_at, earliestItemEvent);
    const rowEnd = isFinishedWork(item.status) ? Math.max(item.updated_at, latestItemEvent) : Math.max(now, latestItemEvent);
    const slot = project
      ? workProjectPaletteSlot(project.id, projectSlotMap)
      : item.kind === 'goal'
        ? workProjectPaletteSlot(item.id, goalSlotMap)
        : 'neutral';
    return {
      item,
      projectId: project?.id ?? null,
      projectTitle: project && project.id !== item.id ? project.title : null,
      slot,
      start: rowStart,
      end: rowEnd,
      barVisible: rowEnd >= start,
      sameDayFinished: isFinishedWork(item.status) && startOfDay(rowStart) === startOfDay(rowEnd),
      events: itemEvents,
      ...extra,
    };
  };

  const groups: WorkTimelineGroup[] = [];
  let rowCount = 0;

  if (kind === 'task' && viewMode === 'status') {
    const matchedTasks = windowItemsByKind.filter(item => {
      const project = primaryProjectOf(item);
      if (selectedProjects.size > 0 && (!project || !selectedProjects.has(project.id))) return false;
      return matchesFilters(item);
    });
    for (const status of STATUS_ORDER) {
      const rows = matchedTasks.filter(item => item.status === status).map(item => rowOf(item));
      if (rows.length) {
        groups.push({ key: `status-${status}`, header: null, ungrouped: false, sectionStatus: status, rows });
        rowCount += rows.length;
      }
    }
  } else if (kind === 'task') {
    const grouped = new Map<string, WorkTimelineItem[]>();
    for (const item of windowItemsByKind) {
      const project = primaryProjectOf(item);
      const key = project?.id ?? '';
      if (selectedProjects.size > 0 && (!key || !selectedProjects.has(key))) continue;
      const list = grouped.get(key);
      if (list) list.push(item); else grouped.set(key, [item]);
    }
    // Also surface projects that match a direct query/filter even if they currently have 0 tasks.
    for (const project of projectItems) {
      if (selectedProjects.size > 0 && !selectedProjects.has(project.id)) continue;
      if (!grouped.has(project.id) && inWindow(project) && matchesFilters(project)) {
        grouped.set(project.id, []);
      }
    }
    const ordered = [...grouped.entries()].sort(([a], [b]) =>
      a === '' ? 1 : b === '' ? -1 : byId.get(a)!.created_at - byId.get(b)!.created_at || (a < b ? -1 : 1),
    );
    for (const [key, groupTasks] of ordered) {
      const project = key ? byId.get(key) : undefined;
      const matchedChildren = groupTasks.filter(matchesFilters);
      if (!project) {
        if (matchedChildren.length) {
          groups.push({ key: 'ungrouped', header: null, ungrouped: true, rows: matchedChildren.map(item => rowOf(item)) });
          rowCount += matchedChildren.length;
        }
        continue;
      }
      const projectMatchesSelf = matchesFilters(project);
      if (!matchedChildren.length && !projectMatchesSelf) continue;
      const collapsed = collapsedProjects.has(project.id);
      const visibleRows = collapsed ? [] : matchedChildren.map(item => rowOf(item));
      groups.push({
        key: project.id,
        header: rowOf(project, { childCount: matchedChildren.length, collapsed }),
        ungrouped: false,
        rows: visibleRows,
      });
      rowCount += 1 + visibleRows.length;
    }
  } else {
    const matched = windowItemsByKind.filter(item => {
      if (kind === 'project' && selectedProjects.size > 0 && !selectedProjects.has(item.id)) return false;
      return matchesFilters(item);
    });
    if (matched.length) {
      groups.push({ key: kind, header: null, ungrouped: false, rows: matched.map(item => rowOf(item)) });
      rowCount = matched.length;
    }
  }

  const spanDays = Math.max(1, Math.round((end - start) / DAY));
  const days: WorkTimelineDay[] = [];
  const monthSpans: WorkTimelineMonthSpan[] = [];
  const ticks: WorkTimelineTick[] = [];
  const todayKey = workTimelineDateKey(now);
  let tickStyle: WorkTimelineLayout['tickStyle'] = scale === 'day' ? 'day' : scale === 'week' ? 'week' : 'month';

  if (scale !== 'month') {
    const cursor = new Date(start);
    let tickMonth = -1;
    for (let i = 0; i < spanDays; i++) {
      const at = cursor.getTime();
      const year = cursor.getFullYear();
      const month = cursor.getMonth();
      const day = cursor.getDate();
      const weekday = cursor.getDay();
      const isMonday = weekday === 1;
      const isFirstOfMonth = day === 1;
      const dateKey = workTimelineDateKey(at);
      days.push({
        at,
        dateKey,
        day,
        month,
        year,
        weekday,
        isWeekend: weekday === 0 || weekday === 6,
        isMonday,
        isFirstOfMonth,
        isToday: dateKey === todayKey,
      });
      const lastSpan = monthSpans[monthSpans.length - 1];
      if (!lastSpan || lastSpan.year !== year || lastSpan.month !== month) {
        monthSpans.push({ key: `${year}-${month}`, year, month, startIndex: i, count: 1 });
      } else {
        lastSpan.count++;
      }
      if (scale === 'day') {
        ticks.push({ at, major: isMonday || isFirstOfMonth });
      } else if (isMonday) {
        ticks.push({ at, major: month !== tickMonth });
        tickMonth = month;
      }
      cursor.setDate(cursor.getDate() + 1);
    }
  } else {
    // Full-history bird's-eye view thins out to months, quarters, half-years or years.
    const months = Math.ceil(spanDays / 30.5);
    const step = months <= 24 ? 1 : months <= 48 ? 2 : months <= 72 ? 3 : months <= 96 ? 4 : months <= 144 ? 6 : 12;
    tickStyle = step === 12 ? 'year' : 'month';
    const cursor = new Date(start);
    cursor.setDate(1);
    while (cursor.getTime() < end) {
      if (cursor.getTime() >= start && cursor.getMonth() % step === 0) {
        ticks.push({ at: cursor.getTime(), major: true });
      }
      cursor.setMonth(cursor.getMonth() + 1);
    }
  }

  return {
    start,
    end,
    now,
    scale,
    tickStyle,
    days,
    monthSpans,
    ticks,
    groups,
    projects,
    rowCount,
    hasItemsInWindow: allWindowCandidates.length > 0,
  };
}
