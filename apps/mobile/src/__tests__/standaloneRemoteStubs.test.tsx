// @vitest-environment jsdom
/**
 * 测试价值
 * - 生产入口与可观察结果：standalone 模式下远程任务链路涉及的 4 个生产 hook（useRemoteAgentCatalogsWithStatus、
 *   useBotGroupRoster、useBotGroupSettingsManagement、useGroupPersonalMask）在挂载、刷新与卸载时的运行时安全。
 * - Bug／规则依据：移除云端 chat 与 provider-share 后，文件顶部内联 stub 返回 null 或缺少数组/方法字段，导致点击远程任务
 *   进入列表、打开模型选择器或刷新群列表时立即抛出 TypeError 闪退。
 * - 现有覆盖缺口：旧单测仍 mock 已删除的 `@/chat/*` 或因 expo-sqlite 环境阻塞，未执行真实内联 stub 路径。
 * - 最小失败输入：online 状态挂载并卸载 useRemoteAgentCatalogsWithStatus(keepOnly: false)，调用 useBotGroupRoster.refresh()，
 *   挂载 useBotGroupSettingsManagement 与 useGroupPersonalMask。
 * - tier：unit（jsdom 挂载真实 hook，外部 device-link / auth 用最小内存 fake，无真实等待）。
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const link = vi.hoisted(() => ({
  status: 'online' as const,
  connectionEpoch: 1,
  presenceVersion: 1,
  rosterVersion: 0,
  providerShareCatalogVersions: {} as Record<string, number>,
  getPresenceAvailability: () => true,
  invoke: vi.fn(async () => ({})),
  openLink: vi.fn(async () => undefined),
  readDeviceList: vi.fn(async () => ({ devices: [] })),
}));

const stables = vi.hoisted(() => ({
  revoked: new Set<string>(),
  auth: { accountGeneration: 1, user: { id: 'local' } },
  i18n: { t: (key: string) => key, i18n: { language: 'zh-CN' } },
}));

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => undefined }) },
}));
vi.mock('expo-router', () => ({ useIsFocused: () => true }));
vi.mock('expo-crypto', () => ({ randomUUID: () => 'test-uuid' }));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => stables.i18n,
}));
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => stables.auth }));
vi.mock('@/device-link/DeviceLinkContext', () => ({ useDeviceLink: () => link }));
vi.mock('@/device-link/revokedDevicesStore', () => ({ useRevokedDevices: () => stables.revoked }));
vi.mock('@/device-link/deviceProvidersCache', () => ({
  fetchDeviceProviders: vi.fn(async () => undefined),
  fetchDeviceProvidersFresh: vi.fn(async () => undefined),
  getCachedDeviceProviders: () => undefined,
  subscribeDeviceProviders: () => () => undefined,
  subscribeDeviceProvidersError: () => () => undefined,
  subscribeDeviceProvidersGen: () => () => undefined,
}));
vi.mock('@/device-link/mobileMakerTransport', () => ({ createMobileMakerTransport: () => ({ listProviders: async () => ({ providers: [] }) }) }));
vi.mock('@/session/useRemoteResourceList', () => ({
  useRemoteResourceList: () => ({
    items: [], loading: false, refreshing: false, error: null,
    isOnline: () => true, refresh: vi.fn(async () => undefined),
  }),
}));

import { useRemoteAgentCatalogsWithStatus } from '@/session/useRemoteAgentCatalogs';
import { useBotGroupRoster } from '@/session/useBotGroupRoster';
import { useBotGroupSettingsManagement } from '@/session/useBotGroupSettingsManagement';
import { useGroupPersonalMask } from '@/session/useGroupPersonalMask';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement('div');
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
});

it('mounts, refreshes, and unmounts remote task hooks safely with standalone no-op stubs', async () => {
  let catalogsState: ReturnType<typeof useRemoteAgentCatalogsWithStatus> | undefined;
  let rosterState: ReturnType<typeof useBotGroupRoster> | undefined;
  let settingsState: ReturnType<typeof useBotGroupSettingsManagement> | undefined;
  let maskState: ReturnType<typeof useGroupPersonalMask> | undefined;

  const groupStub = {
    id: 'g1', name: 'Test', revision: 1, members: [], messages: [], plans: [],
    round: { status: 'idle', speakers: [], canContinue: false },
  } as any;

  function Probe() {
    catalogsState = useRemoteAgentCatalogsWithStatus({
      enabled: true, controlledDeviceId: 'mac-1', keepDeviceIds: [], keepOnly: false,
    });
    rosterState = useBotGroupRoster([], true);
    settingsState = useBotGroupSettingsManagement(groupStub, true);
    maskState = useGroupPersonalMask('g1', 'mac-1', false, async () => ({}), 0);
    return null;
  }

  await act(async () => root.render(createElement(Probe)));
  expect(catalogsState?.catalogs).toEqual([]);
  expect(catalogsState?.settled).toBe(true);
  expect(rosterState?.items).toEqual([]);
  expect(settingsState?.ready).toBe(false);
  expect(maskState?.state).toBeNull();
  await expect(rosterState!.refresh()).resolves.toBeUndefined();
});
