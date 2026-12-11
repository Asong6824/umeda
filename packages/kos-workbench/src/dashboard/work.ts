import type { WorkbenchHost } from '../host';
import { parseDashboardWorkActivity, parseDashboardWorkPage, type DashboardWorkActivity, type DashboardWorkActivityRead, type DashboardWorkKind, type DashboardWorkPage } from './model';

export interface DashboardSync { queued: number; conflict_count: number; last_contact: number | null; error: boolean }
export interface DashboardWorkSource {
  read(kind: DashboardWorkKind, after?: string): Promise<DashboardWorkPage>;
  activity(input: DashboardWorkActivityRead): Promise<DashboardWorkActivity>;
  status(): Promise<DashboardSync>;
  subscribe(listener: () => void): () => void;
  open(id?: string): Promise<void>;
}
export function dashboardWorkSource(host: WorkbenchHost, subscribe: DashboardWorkSource['subscribe']): DashboardWorkSource {
  return {
    activity: async input => parseDashboardWorkActivity(await host.call('workActivity', input)),
    read: async (kind, after) => {
      const page = parseDashboardWorkPage(await host.call('workRead', { kind, ...(after ? { after } : {}) }));
      if (page.items.some(item => item.kind !== kind)) throw new Error('INVALID_DASHBOARD_WORK_PAGE');
      return page;
    },
    status: async () => {
      const value = await host.call<Record<string, unknown>>('workStatus');
      if (!value || !Number.isSafeInteger(value.queued) || Number(value.queued) < 0 || !Number.isSafeInteger(value.conflict_count) || Number(value.conflict_count) < 0 ||
        (value.last_contact != null && (typeof value.last_contact !== 'number' || !Number.isFinite(value.last_contact)))) throw new Error('INVALID_DASHBOARD_WORK_STATUS');
      return { queued: Number(value.queued), conflict_count: Number(value.conflict_count), last_contact: typeof value.last_contact === 'number' ? value.last_contact : null, error: !!value.error };
    },
    subscribe,
    open: id => host.call('workOpen', id ? { id } : {}),
  };
}
export const emptyWorkPages = (): Record<DashboardWorkKind, DashboardWorkPage> => ({ task: { items: [], next_after: null }, project: { items: [], next_after: null }, goal: { items: [], next_after: null } });
export function dashboardOpenId(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => key !== 'id')) throw new Error('INVALID_DASHBOARD_WORK_OPEN');
  const id = (value as { id?: unknown }).id;
  if (id !== undefined && (typeof id !== 'string' || !id || id.length > 200)) throw new Error('INVALID_DASHBOARD_WORK_OPEN');
  return id as string | undefined;
}
