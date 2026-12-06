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

export function dashboardWorkRows(items: DashboardWorkItem[]) {
  const unfinished = items.filter(item => item.status !== 'done' && item.status !== 'cancelled');
  const rank = { blocked: 0, doing: 1, todo: 2, done: 3, cancelled: 4 };
  const active = unfinished.filter(item => item.status === 'doing' || item.status === 'blocked')
    .sort((a, b) => rank[a.status] - rank[b.status] || a.title.localeCompare(b.title));
  return { unfinished, active, blocked: unfinished.filter(item => item.status === 'blocked') };
}
