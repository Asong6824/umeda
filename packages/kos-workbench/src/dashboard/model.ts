import type { VaultSummary } from '@cindy/device-link';
import { cardsFromFiles, isWhiteboard, reviewPendingHint } from '../cards/model';
import { localDay } from '../documents';

/** A read-only view projection, not a second work-management schema or writer. */
export type DashboardWorkKind = 'task' | 'project' | 'goal';
export interface DashboardWorkItem {
  id: string;
  kind: DashboardWorkKind;
  title: string;
  status: 'todo' | 'doing' | 'done' | 'blocked' | 'cancelled';
  revision: number;
  progress: { percent: number; basis: string } | null;
}
export interface DashboardWorkPage { items: DashboardWorkItem[]; next_after: string | null }
export interface DashboardWorkRead { kind: DashboardWorkKind; after?: string }
export const WORK_KINDS: DashboardWorkKind[] = ['task', 'project', 'goal'];
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Mobile's embedded content can request a bounded list, never an arbitrary work command. */
export function parseDashboardWorkRead(value: unknown): DashboardWorkRead {
  if (!object(value) || Object.keys(value).some(key => !['kind', 'after'].includes(key)) ||
    !WORK_KINDS.includes(value.kind as DashboardWorkKind) ||
    (value.after !== undefined && (typeof value.after !== 'string' || !value.after || value.after.length > 1024))) {
    throw new Error('INVALID_DASHBOARD_WORK_READ');
  }
  return { kind: value.kind as DashboardWorkKind, ...(typeof value.after === 'string' ? { after: value.after } : {}) };
}

export function parseDashboardWorkPage(value: unknown): DashboardWorkPage {
  if (!object(value) || value.ok === false || !Array.isArray(value.items) || value.items.length > 50 ||
    (value.next_after != null && (typeof value.next_after !== 'string' || value.next_after.length > 1024))) throw new Error('INVALID_DASHBOARD_WORK_PAGE');
  const items = value.items.map(item => {
    if (!object(item) || typeof item.id !== 'string' || !item.id || typeof item.title !== 'string' ||
      !WORK_KINDS.includes(item.kind as DashboardWorkKind) || !['todo', 'doing', 'done', 'blocked', 'cancelled'].includes(String(item.status)) ||
      !Number.isSafeInteger(item.revision) || (item.revision as number) < 1) throw new Error('INVALID_DASHBOARD_WORK_PAGE');
    const progress = item.progress;
    if (progress != null && (!object(progress) || typeof progress.percent !== 'number' || !Number.isFinite(progress.percent) ||
      progress.percent < 0 || progress.percent > 100 || typeof progress.basis !== 'string' || !progress.basis.trim())) throw new Error('INVALID_DASHBOARD_WORK_PAGE');
    return { id: item.id, kind: item.kind as DashboardWorkKind, title: item.title,
      status: item.status as DashboardWorkItem['status'], revision: item.revision as number,
      progress: progress == null ? null : { percent: progress.percent as number, basis: progress.basis as string } };
  });
  return { items, next_after: typeof value.next_after === 'string' && value.next_after ? value.next_after : null };
}

export function dashboardKnowledge(files: VaultSummary[], now = new Date()) {
  const cards = cardsFromFiles(files);
  const boards = files.filter(file => !file.deleted && isWhiteboard(file));
  const materials = cards.filter(card => card.kind === 'material');
  const notes = cards.filter(card => card.kind !== 'material');
  const pendingReview = cards.filter(card => reviewPendingHint(card.file));
  const recent = [...cards.map(card => card.file), ...boards].sort((a, b) => b.modifiedAt - a.modifiedAt);
  const materialPaths = new Set(materials.map(card => card.file.path));
  const recentMaterials = recent.filter(file => materialPaths.has(file.path));
  const counts = new Map<string, number>();
  // The catalog has each document's *latest* modification, not an activity event log.
  for (const file of recent) if (Number.isFinite(file.modifiedAt) && file.modifiedAt > 0 && file.modifiedAt <= now.getTime()) {
    const date = localDay(new Date(file.modifiedAt)); counts.set(date, (counts.get(date) ?? 0) + 1);
  }
  const days = Array.from({ length: 365 }, (_, index) => {
    const date = new Date(now); date.setDate(date.getDate() - (364 - index));
    const day = localDay(date); return { date: day, count: counts.get(day) ?? 0 };
  });
  return { cards, boards, materials, notes, pendingReview, recent, recentMaterials, days };
}

/** Bounded activity read: a time window plus a record cap, never an arbitrary query. */
export interface DashboardWorkActivityRead { since: number; until?: number; limit?: number }
export interface DashboardWorkActivityEntry {
  sequence: number;
  created_at: number;
  operation: 'create' | 'update';
  actor: 'user' | 'agent';
  changed_items: number;
  created_items: number;
  completed: number;
  cancelled: number;
  verification: Record<'reported_passed' | 'reported_failed' | 'not_run' | 'unknown', number>;
}
export interface DashboardWorkStagnantItem { id: string; kind: DashboardWorkKind; title: string; status: 'doing' | 'blocked'; updated_at: number }
export interface DashboardWorkActivity { records: DashboardWorkActivityEntry[]; truncated: boolean; stagnation: DashboardWorkStagnantItem[] }

const timestamp = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function parseDashboardWorkActivityRead(value: unknown): DashboardWorkActivityRead {
  if (!object(value) || Object.keys(value).some(key => !['since', 'until', 'limit'].includes(key)) || !timestamp(value.since)) throw new Error('INVALID_DASHBOARD_ACTIVITY_READ');
  const until = value.until, limit = value.limit;
  if ((until !== undefined && (!timestamp(until) || until < (value.since as number))) ||
    (limit !== undefined && (!count(limit) || limit < 1 || limit > 1000))) throw new Error('INVALID_DASHBOARD_ACTIVITY_READ');
  return { since: value.since as number, ...(typeof until === 'number' ? { until } : {}), ...(typeof limit === 'number' ? { limit } : {}) };
}

/** Validates the store response: anything malformed fails the whole card instead of rendering partial facts. */
export function parseDashboardWorkActivity(value: unknown): DashboardWorkActivity {
  if (!object(value) || !object(value.activity)) throw new Error('INVALID_DASHBOARD_ACTIVITY');
  const activity = value.activity;
  if (!Array.isArray(activity.records) || activity.records.length > 1000 || typeof activity.truncated !== 'boolean' ||
    !Array.isArray(activity.stagnation) || activity.stagnation.length > 20) throw new Error('INVALID_DASHBOARD_ACTIVITY');
  const records = activity.records.map(entry => {
    if (!object(entry) || !count(entry.sequence) || !timestamp(entry.created_at) ||
      !['create', 'update'].includes(String(entry.operation)) || !['user', 'agent'].includes(String(entry.actor)) ||
      !count(entry.changed_items) || !count(entry.created_items) || !count(entry.completed) || !count(entry.cancelled) ||
      (entry.created_items as number) > (entry.changed_items as number) || (entry.completed as number) + (entry.cancelled as number) > (entry.changed_items as number)) throw new Error('INVALID_DASHBOARD_ACTIVITY');
    const raw = entry.verification;
    if (!object(raw) || !count(raw.reported_passed) || !count(raw.reported_failed) || !count(raw.not_run) || !count(raw.unknown)) throw new Error('INVALID_DASHBOARD_ACTIVITY');
    return { sequence: entry.sequence as number, created_at: entry.created_at as number, operation: entry.operation as 'create' | 'update',
      actor: entry.actor as 'user' | 'agent', changed_items: entry.changed_items as number, created_items: entry.created_items as number,
      completed: entry.completed as number, cancelled: entry.cancelled as number,
      verification: { reported_passed: raw.reported_passed as number, reported_failed: raw.reported_failed as number, not_run: raw.not_run as number, unknown: raw.unknown as number } };
  });
  const stagnation = activity.stagnation.map(item => {
    if (!object(item) || typeof item.id !== 'string' || !item.id || typeof item.title !== 'string' ||
      !WORK_KINDS.includes(item.kind as DashboardWorkKind) || !['doing', 'blocked'].includes(String(item.status)) || !timestamp(item.updated_at)) throw new Error('INVALID_DASHBOARD_ACTIVITY');
    return { id: item.id as string, kind: item.kind as DashboardWorkKind, title: item.title as string, status: item.status as 'doing' | 'blocked', updated_at: item.updated_at as number };
  });
  return { records, truncated: activity.truncated as boolean, stagnation };
}

export interface DashboardActivityWeek { start: string; created: number; completed: number; cancelled: number; updated: number }
/** Monday-start weekly buckets, oldest first; records older than the window are dropped, not folded into the first week. */
export function dashboardActivityWeeks(records: DashboardWorkActivityEntry[], now = new Date(), weeks = 12): DashboardActivityWeek[] {
  const startOfWeek = (value: Date) => { const day = new Date(value.getFullYear(), value.getMonth(), value.getDate()); day.setDate(day.getDate() - ((day.getDay() + 6) % 7)); return day; };
  const current = startOfWeek(now), buckets = new Map<string, DashboardActivityWeek>(), ordered: DashboardActivityWeek[] = [];
  for (let index = weeks - 1; index >= 0; index--) {
    const start = new Date(current); start.setDate(start.getDate() - index * 7);
    const bucket: DashboardActivityWeek = { start: localDay(start), created: 0, completed: 0, cancelled: 0, updated: 0 };
    buckets.set(bucket.start, bucket); ordered.push(bucket);
  }
  const oldest = ordered[0]?.start ?? '';
  for (const record of records) {
    const key = localDay(startOfWeek(new Date(record.created_at)));
    if (key < oldest) continue;
    const bucket = buckets.get(key);
    if (!bucket) continue;
    bucket.created += record.created_items;
    bucket.completed += record.completed;
    bucket.cancelled += record.cancelled;
    bucket.updated += Math.max(0, record.changed_items - record.created_items - record.completed - record.cancelled);
  }
  return ordered;
}

export function dashboardWorkRows(items: DashboardWorkItem[]) {
  const unfinished = items.filter(item => item.status !== 'done' && item.status !== 'cancelled');
  const rank = { blocked: 0, doing: 1, todo: 2, done: 3, cancelled: 4 };
  const active = unfinished.filter(item => item.status === 'doing' || item.status === 'blocked')
    .sort((a, b) => rank[a.status] - rank[b.status] || a.title.localeCompare(b.title));
  return { unfinished, active, blocked: unfinished.filter(item => item.status === 'blocked') };
}
