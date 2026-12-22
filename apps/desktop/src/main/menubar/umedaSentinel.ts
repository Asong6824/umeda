/**
 * Pure projection for the personal Umeda macOS menu bar minimal status sentinel (Plan B).
 *
 * No Electron, no I/O, no model calls: converts local read-only snapshots (keep-awake,
 * sync health, active work items, and today/30d spend) into the view model consumed by the
 * native Swift helper.
 */

import type { WorkItemSummary } from '@umeda/maker-shared/work-management';
import type { WorkSyncStatus } from '@umeda/maker-shared/work-replication';

import type {
  MenubarTask,
  MenubarUmedaNotice,
  MenubarUmedaSentinel,
  MenubarUmedaWorkItem,
  MenubarUsage,
  MenubarUsageScope,
} from '../../shared/menubarQuota.js';
import type { VaultSyncHealthSnapshot } from '../vault-sync/runtime.js';
import type { MenubarTranslate } from './snapshot.js';

export interface UmedaSentinelInput {
  keepAwake: boolean;
  moneySymbol: string;
  tasks: readonly MenubarTask[];
  usage: MenubarUsage;
  scope: MenubarUsageScope;
  privacy: boolean;
  workAvailable: boolean;
  kosAvailable: boolean;
  workItems: readonly WorkItemSummary[];
  workSync: WorkSyncStatus | null;
  vaultSync: VaultSyncHealthSnapshot | null;
  t: MenubarTranslate;
}

const MAX_FOCUS_ITEMS = 3;

const KIND_ORDER: Record<WorkItemSummary['kind'], number> = {
  task: 0,
  project: 1,
  goal: 2,
};

/** Same deterministic 1..5 palette hash used by Desktop `/work` timeline (`workProjectPaletteSlot`). */
export function umedaProjectColorSlot(projectId: string | null | undefined): number | null {
  if (!projectId) return null;
  let hash = 2166136261;
  for (let i = 0; i < projectId.length; i += 1) {
    hash ^= projectId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 5) + 1;
}

export function formatSentinelMoney(symbol: string, value: number): string {
  const safe = Number.isFinite(value) && value > 0 ? value : 0;
  if (safe >= 1000) return `${symbol}${(safe / 1000).toFixed(1)}k`;
  return `${symbol}${safe.toFixed(2)}`;
}

export function formatSentinelTokens(value: number): string {
  const safe = Number.isFinite(value) && value > 0 ? value : 0;
  if (safe >= 1e9) return `${(safe / 1e9).toFixed(1)}B`;
  if (safe >= 1e6) return `${safe >= 10e6 ? Math.round(safe / 1e6) : (safe / 1e6).toFixed(1)}M`;
  if (safe >= 1e3) return `${safe >= 10e3 ? Math.round(safe / 1e3) : (safe / 1e3).toFixed(1)}K`;
  return String(Math.round(safe));
}

export function buildUmedaSentinel(input: UmedaSentinelInput): MenubarUmedaSentinel {
  const todayTotal = input.tasks.reduce((sum, task) => sum + (Number.isFinite(task.value) ? task.value : 0), 0);
  const todayTokens = input.tasks.reduce((sum, task) => sum + (Number.isFinite(task.tokens) ? task.tokens : 0), 0);
  const scopeData = input.usage.scopes[input.scope] ?? input.usage.scopes.all;
  const last30 = (scopeData?.daily ?? []).slice(-30);
  const monthTotal = last30.reduce(
    (sum, day) => sum + day.money.reduce((daySum, part) => daySum + (Number.isFinite(part) ? part : 0), 0),
    0,
  );
  const monthTokens = last30.reduce(
    (sum, day) => sum + day.tokens.reduce((daySum, part) => daySum + (Number.isFinite(part) ? part : 0), 0),
    0,
  );

  const notices = buildSyncNotices(input);
  const { focusItems, activeWorkCount } = buildFocusItems(input);

  return {
    enabled: true,
    keepAwake: input.keepAwake,
    todaySpend:
      todayTotal > 0 || todayTokens <= 0
        ? formatSentinelMoney(input.moneySymbol, todayTotal)
        : `${formatSentinelTokens(todayTokens)} tok`,
    monthSpend:
      monthTotal > 0 || monthTokens <= 0
        ? formatSentinelMoney(input.moneySymbol, monthTotal)
        : `${formatSentinelTokens(monthTokens)} tok`,
    notices,
    focusItems,
    activeWorkCount,
    workAvailable: input.workAvailable,
    kosAvailable: input.kosAvailable,
  };
}

function buildSyncNotices(input: UmedaSentinelInput): MenubarUmedaNotice[] {
  const notices: MenubarUmedaNotice[] = [];
  const { workSync, vaultSync, t } = input;

  if (input.workAvailable && workSync) {
    if (workSync.conflict_count > 0) {
      notices.push({
        id: 'work-sync-conflict',
        level: 'error',
        title: t('sentinel.workConflictTitle', { count: workSync.conflict_count }),
        detail: t('sentinel.workConflictDetail'),
        target: 'work',
      });
    } else if (workSync.error) {
      notices.push({
        id: 'work-sync-error',
        level: 'warn',
        title: t('sentinel.workSyncPausedTitle'),
        detail: workSync.queued > 0
          ? t('sentinel.workSyncQueuedDetail', { count: workSync.queued })
          : t('sentinel.workSyncPausedDetail'),
        target: 'work',
      });
    }
  }

  if (input.kosAvailable && vaultSync) {
    if (vaultSync.conflictCount > 0) {
      notices.push({
        id: 'kos-sync-conflict',
        level: 'warn',
        title: t('sentinel.kosConflictTitle', { count: vaultSync.conflictCount }),
        detail: t('sentinel.kosConflictDetail'),
        target: 'kos',
      });
    } else if (vaultSync.paused) {
      notices.push({
        id: 'kos-sync-paused',
        level: 'warn',
        title: t('sentinel.kosSyncPausedTitle'),
        detail: t('sentinel.kosSyncPausedDetail'),
        target: 'kos',
      });
    }
  }

  return notices;
}

function buildFocusItems(input: UmedaSentinelInput): { focusItems: MenubarUmedaWorkItem[]; activeWorkCount: number } {
  if (!input.workAvailable || input.workItems.length === 0) {
    return { focusItems: [], activeWorkCount: 0 };
  }

  const projectTitles = new Map<string, string>();
  for (const item of input.workItems) {
    if (item.kind === 'project') projectTitles.set(item.id, item.title);
  }

  const active = input.workItems.filter(
    (item): item is WorkItemSummary & { status: 'doing' | 'blocked' } =>
      item.status === 'blocked' || item.status === 'doing',
  );

  active.sort((a, b) => {
    const statusDiff = (a.status === 'blocked' ? 0 : 1) - (b.status === 'blocked' ? 0 : 1);
    if (statusDiff !== 0) return statusDiff;
    const kindDiff = KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
    if (kindDiff !== 0) return kindDiff;
    return a.id.localeCompare(b.id);
  });

  const focusItems: MenubarUmedaWorkItem[] = active.slice(0, MAX_FOCUS_ITEMS).map((item) => {
    const primaryProjectId = item.kind === 'project'
      ? item.id
      : (item.project_ids?.[0] ?? null);
    const projectTitle = item.kind === 'task' && primaryProjectId
      ? (projectTitles.get(primaryProjectId) ?? null)
      : null;

    if (input.privacy) {
      return {
        id: item.id,
        kind: item.kind,
        title: input.t(item.status === 'blocked' ? 'sentinel.privateBlockedItem' : 'sentinel.privateDoingItem'),
        status: item.status,
        meta: null,
        projectColorSlot: umedaProjectColorSlot(primaryProjectId),
      };
    }

    let meta: string | null = null;
    if (item.status === 'blocked') {
      meta = projectTitle ? `${input.t('sentinel.statusBlocked')} · ${projectTitle}` : input.t('sentinel.statusBlocked');
    } else if (projectTitle) {
      meta = projectTitle;
    } else if (item.progress && Number.isFinite(item.progress.percent)) {
      meta = `${Math.round(item.progress.percent)}%`;
    }

    return {
      id: item.id,
      kind: item.kind,
      title: item.title,
      status: item.status,
      meta,
      projectColorSlot: umedaProjectColorSlot(primaryProjectId),
    };
  });

  return { focusItems, activeWorkCount: active.length };
}
