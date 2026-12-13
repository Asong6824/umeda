import type { WorkItemKind, WorkItemStatus, WorkTimeline, WorkTimelineEvent, WorkTimelineItem } from '@cindy/maker-shared/work-management';

export type WorkTimelineRange = 'month' | 'quarter' | 'all';
export const WORK_TIMELINE_RANGES: readonly WorkTimelineRange[] = ['month', 'quarter', 'all'];
export const WORK_TIMELINE_STATUSES: readonly WorkItemStatus[] = ['todo', 'doing', 'done', 'blocked', 'cancelled'];

const DAY = 86_400_000;
const RANGE_DAYS: Record<Exclude<WorkTimelineRange, 'all'>, number> = { month: 30, quarter: 90 };

export interface WorkTimelineTick { at: number; major: boolean }
export interface WorkTimelineRow { item: WorkTimelineItem; start: number; end: number; events: WorkTimelineEvent[] }
export interface WorkTimelineGroup { key: string; header: WorkTimelineRow | null; ungrouped: boolean; rows: WorkTimelineRow[] }
export interface WorkTimelineLayout { start: number; end: number; now: number; tickStyle: 'week' | 'month' | 'year'; ticks: WorkTimelineTick[]; groups: WorkTimelineGroup[]; rowCount: number }

const startOfDay = (value: number): number => { const date = new Date(value); date.setHours(0, 0, 0, 0); return date.getTime(); };

export function isFinishedWork(status: WorkItemStatus): boolean { return status === 'done' || status === 'cancelled'; }

/** Calendar-day window that ends with today; `all` asks the host for every item instead of a window. */
export function workTimelineSince(range: WorkTimelineRange, now: number): number {
  return range === 'all' ? 0 : startOfDay(now - (RANGE_DAYS[range] - 1) * DAY);
}

/** Fraction of the axis width, clamped to the visible window. */
export function workTimelinePosition(axis: { start: number; end: number }, at: number): number {
  const span = axis.end - axis.start;
  return span > 0 ? Math.min(1, Math.max(0, (at - axis.start) / span)) : 0;
}

/**
 * Lays the host projection out on a calendar axis. A bar runs from creation to the latest
 * progress for finished work and to now for open work; dots are the records that touched the
 * item. Nothing here reads a plan: the model has no planned dates.
 */
export function buildWorkTimeline(input: { timeline: WorkTimeline; kind: WorkItemKind; query: string; range: WorkTimelineRange; now: number }): WorkTimelineLayout {
  const { timeline, kind, range, now } = input, needle = input.query.trim().toLowerCase(), since = workTimelineSince(range, now);
  const byId = new Map(timeline.items.map(item => [item.id, item]));
  const eventsByItem = new Map<string, WorkTimelineEvent[]>();
  for (const event of [...timeline.events].sort((a, b) => a.created_at - b.created_at || a.sequence - b.sequence)) {
    for (const id of event.item_ids) {
      if (!byId.has(id)) continue;
      const known = eventsByItem.get(id);
      if (known) known.push(event); else eventsByItem.set(id, [event]);
    }
  }
  const rowOf = (item: WorkTimelineItem): WorkTimelineRow => ({ item, start: item.created_at, end: isFinishedWork(item.status) ? item.updated_at : now, events: eventsByItem.get(item.id) ?? [] });
  // The host also returns linked projects and goals kept for context; only work inside the window becomes a row.
  const inWindow = (item: WorkTimelineItem): boolean => item.created_at <= now && (item.updated_at >= since || !isFinishedWork(item.status));
  const items = timeline.items
    .filter(item => item.kind === kind && inWindow(item) && (!needle || item.title.toLowerCase().includes(needle)))
    .sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const groups: WorkTimelineGroup[] = [];
  if (kind === 'task') {
    const grouped = new Map<string, WorkTimelineRow[]>();
    for (const item of items) {
      const project = item.project_ids.map(id => byId.get(id)).find(value => value?.kind === 'project');
      const key = project?.id ?? '', rows = grouped.get(key);
      if (rows) rows.push(rowOf(item)); else grouped.set(key, [rowOf(item)]);
    }
    const ordered = [...grouped.entries()].sort(([a], [b]) => a === '' ? 1 : b === '' ? -1 : byId.get(a)!.created_at - byId.get(b)!.created_at || (a < b ? -1 : 1));
    for (const [key, rows] of ordered) {
      const project = key ? byId.get(key) : undefined;
      groups.push({ key: key || 'ungrouped', header: project ? rowOf(project) : null, ungrouped: !project, rows });
    }
  } else if (items.length) groups.push({ key: kind, header: null, ungrouped: false, rows: items.map(rowOf) });

  // Two days of room after today keep the today line and the end of open bars inside the track.
  const end = startOfDay(now) + 3 * DAY;
  const earliest = items.length ? items[0].created_at : now - (RANGE_DAYS.month - 1) * DAY;
  const start = range === 'all' ? startOfDay(Math.min(earliest, now - (RANGE_DAYS.month - 1) * DAY)) : since;
  const spanDays = Math.round((end - start) / DAY), ticks: WorkTimelineTick[] = [], cursor = new Date(start);
  let tickStyle: WorkTimelineLayout['tickStyle'] = 'week';
  if (spanDays <= 120) {
    // Weekly Monday ticks; the first tick of each month carries the month label.
    let tickMonth = -1;
    for (let day = 0; day < spanDays; day++) {
      if (cursor.getDay() === 1) { const month = cursor.getMonth(); ticks.push({ at: cursor.getTime(), major: month !== tickMonth }); tickMonth = month; }
      cursor.setDate(cursor.getDate() + 1);
    }
  } else {
    // Long ranges thin out to whole months, quarters, half-years or years so labels never pile up.
    const months = Math.ceil(spanDays / 30.5);
    const step = months <= 24 ? 1 : months <= 48 ? 2 : months <= 72 ? 3 : months <= 96 ? 4 : months <= 144 ? 6 : 12;
    tickStyle = step === 12 ? 'year' : 'month';
    cursor.setDate(1);
    while (cursor.getTime() < end) {
      if (cursor.getTime() >= start && cursor.getMonth() % step === 0) ticks.push({ at: cursor.getTime(), major: true });
      cursor.setMonth(cursor.getMonth() + 1);
    }
  }
  return { start, end, now, tickStyle, ticks, groups, rowCount: items.length };
}
