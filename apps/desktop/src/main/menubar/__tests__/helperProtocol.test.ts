import { describe, expect, it } from 'vitest';

import { DEFAULT_MENUBAR_SETTINGS, isMenubarSupportedPlatform, type MenubarUsage } from '../../../shared/menubarQuota';
import { parseHelperMessage } from '../MacMenubarNativeHost';
import { normalizeMenubarSettings, sanitizeMenubarSettingsPatch } from '../settingsStore';
import { buildUmedaSentinel, umedaProjectColorSlot } from '../umedaSentinel';

describe('parseHelperMessage', () => {
  it('accepts well-formed messages', () => {
    expect(parseHelperMessage({ type: 'panel', open: true })).toEqual({ type: 'panel', open: true });
    expect(parseHelperMessage({ type: 'open-session', sessionId: 's1' })).toEqual({ type: 'open-session', sessionId: 's1' });
    expect(parseHelperMessage({ type: 'refresh', extra: 1 })).toEqual({ type: 'refresh' });
    expect(parseHelperMessage({ type: 'open-remote-control-settings' })).toEqual({ type: 'open-remote-control-settings' });
    expect(parseHelperMessage({ type: 'open-new-task' })).toEqual({ type: 'open-new-task' });
    expect(parseHelperMessage({ type: 'toggle-keep-awake', enabled: true })).toEqual({ type: 'toggle-keep-awake', enabled: true });
    expect(parseHelperMessage({ type: 'open-umeda-page', page: 'work' })).toEqual({ type: 'open-umeda-page', page: 'work' });
    expect(parseHelperMessage({ type: 'open-umeda-page', page: 'work', itemId: 'item-1' })).toEqual({
      type: 'open-umeda-page',
      page: 'work',
      itemId: 'item-1',
    });
    expect(parseHelperMessage({ type: 'open-umeda-page', page: 'kos' })).toEqual({ type: 'open-umeda-page', page: 'kos' });
  });

  it('rejects malformed or unknown messages', () => {
    expect(parseHelperMessage(null)).toBeNull();
    expect(parseHelperMessage({ type: 'panel', open: 'yes' })).toBeNull();
    expect(parseHelperMessage({ type: 'open-session', sessionId: '' })).toBeNull();
    expect(parseHelperMessage({ type: 'toggle-keep-awake', enabled: 1 })).toBeNull();
    expect(parseHelperMessage({ type: 'open-umeda-page', page: 'settings' })).toBeNull();
    expect(parseHelperMessage({ type: 'open-umeda-page', page: 'kos', itemId: 'item-1' })).toBeNull();
    expect(parseHelperMessage({ type: 'open-umeda-page', page: 'work', itemId: '../evil' })).toBeNull();
    expect(parseHelperMessage({ type: 'open-umeda-page', page: 'work', itemId: 'id?x=1' })).toBeNull();
    expect(parseHelperMessage({ type: 'exec', command: 'rm' })).toBeNull();
    expect(parseHelperMessage({ type: 'quit' })).toBeNull();
  });

  it('keeps only valid settings keys from the helper', () => {
    expect(
      parseHelperMessage({ type: 'settings', patch: { privacy: true, statusText: 'bogus', enabled: false, order: ['a', 1] } }),
    ).toEqual({ type: 'settings', patch: { privacy: true, order: ['a'] } });
  });
});

describe('menu bar settings', () => {
  it('falls back to defaults for invalid stored values', () => {
    expect(normalizeMenubarSettings({ statusText: 'nope', scope: 'world', hidden: 'x' })).toEqual(DEFAULT_MENUBAR_SETTINGS);
  });

  it('dedupes and bounds id lists', () => {
    const ids = Array.from({ length: 300 }, (_, i) => `id-${i}`);
    const settings = normalizeMenubarSettings({ order: ['a', 'a', '', 'x'.repeat(201), ...ids] });
    expect(settings.order[0]).toBe('a');
    expect(settings.order).toHaveLength(200);
  });

  it('sanitizes patches to recognised keys', () => {
    expect(sanitizeMenubarSettingsPatch({ lowAlert: false, scope: 'local', junk: 1, statusText: 'x' })).toEqual({
      lowAlert: false,
      scope: 'local',
    });
  });
});

describe('isMenubarSupportedPlatform', () => {
  it('requires macOS 14 (Darwin 23) or later', () => {
    expect(isMenubarSupportedPlatform('darwin', '23.0.0')).toBe(true);
    expect(isMenubarSupportedPlatform('darwin', '22.6.0')).toBe(false);
    expect(isMenubarSupportedPlatform('win32', '10.0.22631')).toBe(false);
  });
});

// Unit: Plan B Umeda minimal status sentinel projection (pure local snapshot -> panel view).
describe('buildUmedaSentinel', () => {
  const emptyUsage: MenubarUsage = {
    days: ['2026-12-18', '2026-12-19'],
    scopes: {
      local: {
        daily: [
          { money: [1, 2, 0], paid: 3, tokens: [10, 20, 0] },
          { money: [0.5, 0.25, 0], paid: 0.75, tokens: [5, 5, 0] },
        ],
        models: { '7': [], '30': [], '90': [] },
        note: '',
      },
      all: {
        daily: [
          { money: [5, 5, 0], paid: 10, tokens: [50, 50, 0] },
          { money: [2.5, 1.33, 0], paid: 3.83, tokens: [25, 13, 0] },
        ],
        models: { '7': [], '30': [], '90': [] },
        note: '',
      },
    },
  };
  const t = (key: string, vars?: Record<string, string | number>) =>
    vars && 'count' in vars ? `${key}:${vars.count}` : key;

  it('keeps notices empty when healthy and prioritizes blocked items over doing items', () => {
    const sentinel = buildUmedaSentinel({
      keepAwake: true,
      moneySymbol: '$',
      tasks: [
        { sessionId: 's1', title: 't', harness: 'codex', logoSvg: '', value: 1.5, tokens: 10, running: false, startedAtMs: null, idleStatus: '', meta: '' },
      ],
      usage: emptyUsage,
      scope: 'all',
      privacy: false,
      workAvailable: true,
      kosAvailable: true,
      workItems: [
        { id: 'proj-1', kind: 'project', title: 'Alpha', status: 'doing', revision: 1, progress: { percent: 40, basis: 'x' } },
        { id: 'task-doing-1', kind: 'task', title: 'Doing 1', status: 'doing', revision: 1, progress: null, project_ids: ['proj-1'] },
        { id: 'task-doing-2', kind: 'task', title: 'Doing 2', status: 'doing', revision: 1, progress: null, project_ids: ['proj-1'] },
        { id: 'task-blocked', kind: 'task', title: 'Blocked 1', status: 'blocked', revision: 2, progress: null, project_ids: ['proj-1'] },
        { id: 'task-done', kind: 'task', title: 'Done', status: 'done', revision: 3, progress: null },
      ],
      workSync: { scope: 's', cursor: 5, queued: 0, error: null, last_contact: 1, conflict_count: 0, conflicts: [] },
      vaultSync: { conflictCount: 0, paused: false, lastUpdatedAtMs: 1 },
      t,
    });

    expect(sentinel.keepAwake).toBe(true);
    expect(sentinel.todaySpend).toBe('$1.50');
    expect(sentinel.monthSpend).toBe('$13.83');
    expect(sentinel.notices).toEqual([]);
    expect(sentinel.activeWorkCount).toBe(4);
    expect(sentinel.focusItems.map((i) => i.id)).toEqual(['task-blocked', 'task-doing-1', 'task-doing-2']);
    expect(sentinel.focusItems[0]).toMatchObject({
      title: 'Blocked 1',
      status: 'blocked',
      meta: 'sentinel.statusBlocked · Alpha',
      projectColorSlot: umedaProjectColorSlot('proj-1'),
    });
  });

  it('masks work item titles in privacy mode and surfaces work/KOS sync issues only when degraded', () => {
    const sentinel = buildUmedaSentinel({
      keepAwake: false,
      moneySymbol: '¥',
      tasks: [],
      usage: emptyUsage,
      scope: 'local',
      privacy: true,
      workAvailable: true,
      kosAvailable: true,
      workItems: [
        { id: 'task-b', kind: 'task', title: 'Secret launch', status: 'blocked', revision: 1, progress: null, project_ids: ['p1'] },
      ],
      workSync: { scope: 's', cursor: 1, queued: 2, error: 'WORK_SYNC_UNAVAILABLE', last_contact: null, conflict_count: 1, conflicts: [] },
      vaultSync: { conflictCount: 0, paused: true, lastUpdatedAtMs: 10 },
      t,
    });

    expect(sentinel.focusItems[0]).toMatchObject({
      title: 'sentinel.privateBlockedItem',
      meta: null,
    });
    expect(sentinel.notices).toEqual([
      {
        id: 'work-sync-conflict',
        level: 'error',
        title: 'sentinel.workConflictTitle:1',
        detail: 'sentinel.workConflictDetail',
        target: 'work',
      },
      {
        id: 'kos-sync-paused',
        level: 'warn',
        title: 'sentinel.kosSyncPausedTitle',
        detail: 'sentinel.kosSyncPausedDetail',
        target: 'kos',
      },
    ]);
  });

  it('falls back to compact token totals when all usage comes from unpriced models', () => {
    const tokenOnlyUsage: MenubarUsage = {
      days: ['2026-12-21', '2026-12-22'],
      scopes: {
        all: {
          daily: [
            { money: [0, 0, 0, 0], paid: 0, tokens: [0, 7_000_000, 0, 18_000_000] },
            { money: [0, 0, 0, 0], paid: 0, tokens: [0, 0, 0, 143_200] },
          ],
          models: { '7': [], '30': [], '90': [] },
          note: '',
        },
      },
    };
    const sentinel = buildUmedaSentinel({
      keepAwake: false,
      moneySymbol: '$',
      tasks: [
        { sessionId: 's1', title: 'agy task', harness: 'antigravity', logoSvg: '', value: 0, tokens: 143_200, running: false, startedAtMs: null, idleStatus: '', meta: '' },
      ],
      usage: tokenOnlyUsage,
      scope: 'all',
      privacy: false,
      workAvailable: false,
      kosAvailable: false,
      workItems: [],
      workSync: null,
      vaultSync: null,
      t,
    });

    expect(sentinel.todaySpend).toBe('143K tok');
    expect(sentinel.monthSpend).toBe('25M tok');
  });
});
