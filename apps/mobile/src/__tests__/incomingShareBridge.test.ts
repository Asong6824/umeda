// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IncomingShareBridge } from '@/session/IncomingShareBridge';
import { UMEDA_SHORTCUT_START_CAPABILITY } from '@cindy/device-link';
import type { DurableOutboxRecord } from '@/session/durableOutbox';

const mock = vi.hoisted(() => ({
  linkReceived: undefined as ((event: { url: string }) => void) | undefined,
  foreground: undefined as ((state: string) => void) | undefined,
  cleanup: vi.fn(), receive: vi.fn(), stop: vi.fn(),
  ownerChanged: undefined as (() => void) | undefined,
  switching: false, appState: 'active', unsubscribe: vi.fn(),
  batch: null as { id: string; destination?: string; source?: 'shortcut' | 'shortcut-run'; owner?: unknown; payloads?: { shareType: string; value: string }[] } | null,
  segments: [] as string[], navigate: vi.fn(), push: vi.fn(),
  readDevices: vi.fn(), preferences: vi.fn(), revoked: new Set<string>(), selectDestination: vi.fn(),
  presence: vi.fn(), openLink: vi.fn(), getRun: vi.fn(), activateOutbox: vi.fn(), saveOutbox: vi.fn(),
  outbox: [] as Array<Pick<DurableOutboxRecord, 'accountId' | 'deviceId' | 'creation'> & { item: { sessionId: string; clientId: string } }>,
  linkStatus: 'online',
  auth: { initialized: true, isAuthenticated: true, isLocalMode: false },
  callLibrary: vi.fn(), consume: vi.fn(), discard: vi.fn(), alert: vi.fn(),
}));
vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  Alert: { alert: mock.alert },
  AppState: {
    get currentState() { return mock.appState; },
    addEventListener: (_event: string, listener: (state: string) => void) => {
      mock.foreground = listener; return { remove: vi.fn() };
    },
  },
  Linking: { addEventListener: (_event: string, listener: (event: { url: string }) => void) => {
    mock.linkReceived = listener; return { remove: vi.fn() };
  } },
}));
vi.mock('expo-router', () => ({ useRouter: () => ({ navigate: mock.navigate, push: mock.push }), useSegments: () => mock.segments }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ i18n: { language: 'zh-CN', t: (key: string) => key } }),
}));
vi.mock('@/device-link/DeviceLinkContext', () => ({ useDeviceLink: () => ({
  readDeviceList: mock.readDevices, status: mock.linkStatus, getPresenceAvailability: mock.presence, openLink: mock.openLink,
}) }));
vi.mock('@/device-link/revokedDevicesStore', () => ({ useRevokedDevices: () => mock.revoked }));
vi.mock('@/device-link/devices', async () => import('@cindy/maker-shared/device-list'));
vi.mock('@/session/newSessionPreferenceStore', () => ({ readNewSessionPreferences: mock.preferences }));
vi.mock('@/vault/runtime', () => ({ mobileLibrary: () => ({ call: mock.callLibrary }) }));
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => mock.auth }));
vi.mock('@/auth/authOwnerGeneration', () => ({
  getMobileAuthOwner: () => ({ switching: mock.switching }),
  isMobileAuthOwnerCurrent: () => !mock.switching,
  subscribeMobileAuthOwner: (listener: () => void) => { mock.ownerChanged = listener; return mock.unsubscribe; },
}));
vi.mock('@/session/incomingShare', () => ({
  receiveIncomingShare: mock.receive, useIncomingShareBatch: () => mock.batch,
  watchIncomingShareAccount: () => mock.stop,
  consumeIncomingShareBatch: mock.consume, discardIncomingShareBatch: mock.discard,
  selectIncomingShareDestination: mock.selectDestination, shortcutRunDestination: (id: string) => 'shortcut-run:' + id,
  getShortcutRunBatch: mock.getRun,
  shortcutRunSessionId: (id: string) => /^shortcut:([a-f0-9-]{36})[.]json$/.exec(id)?.[1],
  incomingShareText: (payloads: { value: string }[]) => payloads.map(p => p.value).join('\n'),
}));
vi.mock('@/session/mobileDurableOutbox', () => ({ mobileDurableOutbox: {
  activate: mock.activateOutbox, add: mock.saveOutbox, getSnapshot: () => mock.outbox,
} }));
vi.mock('@/session/incomingShareNative', () => ({}));
vi.mock('@/session/incomingShareCleanup', () => ({ cleanupExpiredIncomingShares: mock.cleanup }));

let root: Root;
let container: HTMLDivElement;
let mounted: boolean;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  vi.clearAllMocks();
  mock.ownerChanged = undefined; mock.linkReceived = undefined; mock.foreground = undefined;
  mock.batch = null; mock.segments = []; mock.revoked.clear();
  mock.outbox = [];
  mock.readDevices.mockReset().mockResolvedValue({ devices: [] });
  mock.preferences.mockReset().mockResolvedValue({});
  mock.presence.mockReset().mockReturnValue(null);
  mock.openLink.mockReset().mockResolvedValue({});
  mock.getRun.mockReset();
  mock.activateOutbox.mockReset().mockResolvedValue(undefined);
  mock.saveOutbox.mockReset().mockResolvedValue(undefined);
  mock.selectDestination.mockReset().mockReturnValue(true);
  mock.auth = { initialized: true, isAuthenticated: true, isLocalMode: false };
  mock.callLibrary.mockReset(); mock.consume.mockReset().mockReturnValue(true);
  mock.switching = false; mock.appState = 'active'; mock.linkStatus = 'online';
  mock.cleanup.mockReset().mockResolvedValue(undefined);
  mock.receive.mockReset().mockResolvedValue(undefined);
  container = document.createElement('div'); document.body.append(container);
  root = createRoot(container); mounted = true;
});
afterEach(async () => {
  if (mounted) await act(() => root.unmount());
  container.remove();
});
async function render() {
  await act(async () => { root.render(createElement(IncomingShareBridge)); await vi.dynamicImportSettled(); });
}
async function flush() { await act(async () => { await vi.dynamicImportSettled(); }); }
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

// Bug: foreground and the delayed URL event reset the chosen share target.
// Exercise real React effects through the production bridge, at native/router boundaries.
it('does not reopen the chooser when the share URL arrives after selecting a target', async () => {
  mock.batch = { id: 'shared' };
  await render();
  expect(mock.navigate).toHaveBeenCalledExactlyOnceWith('/incoming-share');
  mock.segments = ['incoming-share']; await render();
  mock.batch = { id: 'shared', destination: 'companion' };
  mock.segments = ['sessions', '[sessionId]']; await render();
  mock.foreground!('active');
  mock.linkReceived!({ url: 'cindy://expo-sharing' });
  await flush(); await render();
  expect(mock.receive.mock.calls.length).toBeGreaterThan(1);
  expect(mock.navigate).toHaveBeenCalledTimes(1);
});

it('leaves a retained batch alone and opens the chooser for a new share', async () => {
  mock.batch = { id: 'first' }; await render();
  mock.segments = ['incoming-share']; await render();
  mock.segments = []; await render();
  mock.linkReceived!({ url: 'cindy://expo-sharing' }); await flush(); await render();
  expect(mock.navigate).toHaveBeenCalledTimes(1);
  mock.batch = { id: 'second' }; await render();
  expect(mock.navigate).toHaveBeenCalledTimes(2);
});

it('does not mark a batch presented until authentication is ready', async () => {
  mock.batch = { id: 'pending-login' }; mock.auth.initialized = false;
  mock.segments = ['incoming-share']; await render();
  expect(mock.navigate).not.toHaveBeenCalled();
  mock.segments = []; mock.auth.initialized = true; await render();
  expect(mock.navigate).toHaveBeenCalledExactlyOnceWith('/incoming-share');
});

it('serializes overlapping foreground and URL reads after expiry cleanup', async () => {
  const cleanup = deferred(); const read = deferred();
  mock.cleanup.mockReturnValueOnce(cleanup.promise);
  mock.receive.mockReturnValueOnce(read.promise);
  await render();
  mock.foreground!('active'); mock.linkReceived!({ url: 'cindy://expo-sharing' });
  expect(mock.cleanup).toHaveBeenCalledOnce(); expect(mock.receive).not.toHaveBeenCalled();
  cleanup.resolve(); await flush();
  expect(mock.receive).toHaveBeenCalledOnce();
  mock.foreground!('active'); await flush();
  expect(mock.receive).toHaveBeenCalledOnce();
  read.resolve(); await flush();
  expect(mock.receive).toHaveBeenCalledTimes(2);
  expect(mock.cleanup).toHaveBeenCalledTimes(2);
});

it('does not stage after the bridge unmounts during cleanup', async () => {
  const cleanup = deferred(); mock.cleanup.mockReturnValueOnce(cleanup.promise);
  await render();
  await act(() => root.unmount()); mounted = false;
  cleanup.resolve(); await flush();
  expect(mock.receive).not.toHaveBeenCalled();
  expect(mock.stop).toHaveBeenCalledOnce();
  expect(mock.unsubscribe).toHaveBeenCalledOnce();
});

it('keeps receiving if cleanup is unavailable in an older binary', async () => {
  mock.cleanup.mockRejectedValue(new Error('unavailable'));
  await render();
  expect(mock.receive).toHaveBeenCalledOnce();
});

it('refreshes only when an account switch settles in foreground', async () => {
  await render();
  mock.switching = true; mock.ownerChanged!(); await flush();
  expect(mock.cleanup).toHaveBeenCalledOnce();
  mock.switching = false; mock.appState = 'background'; mock.ownerChanged!(); await flush();
  expect(mock.cleanup).toHaveBeenCalledOnce();
  mock.appState = 'active'; mock.ownerChanged!(); await flush();
  expect(mock.receive).toHaveBeenCalledTimes(2);
});

it('ignores unrelated links and retries a native read on a later share notification', async () => {
  mock.receive.mockRejectedValueOnce(new Error('temporarily unavailable'));
  await render();
  mock.linkReceived!({ url: 'cindy://auth?code=example' }); await flush();
  expect(mock.receive).toHaveBeenCalledOnce();
  mock.linkReceived!({ url: 'cindy://expo-sharing' }); await flush();
  expect(mock.receive).toHaveBeenCalledTimes(2);
});

// Unit: local mode is not authenticated, and native acknowledgement would lose
// the only copy on write failure. Minimal input: one URL and one failed commit.
it('retains a local share until the library saves it, then acknowledges a retry without opening the cloud chooser', async () => {
  mock.auth = { initialized: true, isAuthenticated: false, isLocalMode: true };
  mock.batch = { id: 'web', owner: {}, payloads: [{ shareType: 'url', value: 'https://x.com/i/web/status/83?s=20' }] };
  const saving = deferred();
  mock.callLibrary.mockRejectedValueOnce(new Error('SQLITE_WRITE_FAILED')).mockReturnValueOnce(saving.promise.then(() => ({ result: { kind: 'link', outcome: 'saved' } })));
  await render();
  expect(mock.callLibrary).toHaveBeenCalledExactlyOnceWith({ command: 'saveWebClip', args: { clip: expect.objectContaining({ url: 'https://x.com/i/web/status/83', kind: 'link' }) } });
  expect(mock.consume).not.toHaveBeenCalled();
  expect(mock.navigate).not.toHaveBeenCalled();
  expect(mock.alert).toHaveBeenCalledOnce();
  const retry = mock.alert.mock.calls[0]![2][1].onPress;
  await act(async () => { retry(); });
  expect(mock.consume).not.toHaveBeenCalled();
  saving.resolve(); await flush();
  expect(mock.consume).toHaveBeenCalledExactlyOnceWith('web');
  await render();
  expect(mock.callLibrary).toHaveBeenCalledTimes(2);
});

// Until the user returns, closing a transient error must not present it again
// on unrelated renders. One foreground event reoffers the retained share.
it('reoffers a pending local share on foreground after closing a write error', async () => {
  mock.auth = { initialized: true, isAuthenticated: false, isLocalMode: true };
  mock.batch = { id: 'retained-web', owner: {}, payloads: [{ shareType: 'url', value: 'https://example.org/' }] };
  mock.callLibrary.mockRejectedValueOnce(new Error('OFFLINE')).mockResolvedValueOnce({ result: { kind: 'link', outcome: 'saved' } });
  await render(); mock.alert.mock.calls[0]![2][0].onPress(); await render();
  expect(mock.callLibrary).toHaveBeenCalledOnce();
  await act(async () => { mock.foreground!('active'); });
  expect(mock.consume).toHaveBeenCalledExactlyOnceWith('retained-web');
});

// Unit: a standalone Shortcuts recording opens the task chooser without a cloud account.
// The ordinary local-share tests above only exercise the library path.
it('routes a local shortcut recording to the chooser, even when the text is a URL', async () => {
  mock.auth = { initialized: true, isAuthenticated: false, isLocalMode: true };
  mock.batch = { id: 'shortcut:example', source: 'shortcut', owner: {},
    payloads: [{ shareType: 'text', value: 'https://example.org/' }] };
  await render();
  expect(mock.navigate).toHaveBeenCalledExactlyOnceWith('/incoming-share');
  expect(mock.callLibrary).not.toHaveBeenCalled();
  expect(mock.consume).not.toHaveBeenCalled();
});

const mac = (deviceId: string) => ({ deviceId, name: deviceId, platform: 'darwin', online: true, remoteControlEnabled: true });

// Unit: on iPhone the recording can arrive before relay startup. Existing
// routing cases start online and miss this temporary empty-directory window.
it('starts the pending recording when relay startup completes', async () => {
  mock.auth = { initialized: true, isAuthenticated: false, isLocalMode: true };
  mock.batch = { id: 'shortcut:run', source: 'shortcut-run', owner: {},
    payloads: [{ shareType: 'text', value: 'check today' }] };
  mock.linkStatus = 'connecting';
  await render();
  expect(mock.navigate).not.toHaveBeenCalled();
  mock.readDevices.mockResolvedValue({ devices: [mac('mac')] });
  mock.linkStatus = 'online';
  await render();
  expect(mock.push).toHaveBeenCalledExactlyOnceWith({ pathname: '/sessions/new', params: {
    deviceId: 'mac', deviceName: 'mac', shortcutRunId: 'shortcut:run',
  } });
});

// Unit: an execution recording pins a usable host without putting its contents in navigation.
it.each([
  { preferred: 'mac-b', devices: [mac('mac-a'), mac('mac-b')], result: 'mac-b' },
  { preferred: undefined, devices: [mac('mac-a')], result: 'mac-a' },
  { preferred: undefined, devices: [mac('mac-a'), mac('mac-b')], result: null },
  { preferred: 'mac-a', devices: [{ ...mac('mac-a'), remoteControlEnabled: false }], result: null },
])('starts on a known available computer or keeps the recording for selection (%#)', async ({ preferred, devices, result }) => {
  mock.auth = { initialized: true, isAuthenticated: false, isLocalMode: true };
  mock.batch = { id: 'shortcut:run', source: 'shortcut-run', owner: {}, payloads: [{ shareType: 'text', value: 'run these checks' }] };
  mock.preferences.mockResolvedValue({ device: { deviceId: preferred } });
  mock.readDevices.mockResolvedValue({ devices });
  await render();
  if (result) {
    expect(mock.selectDestination).toHaveBeenCalledExactlyOnceWith('shortcut:run', 'shortcut-run:' + result);
    expect(mock.push).toHaveBeenCalledExactlyOnceWith({ pathname: '/sessions/new', params: {
      deviceId: result, deviceName: result, shortcutRunId: 'shortcut:run',
    } });
    expect(mock.navigate).not.toHaveBeenCalled();
  } else {
    expect(mock.push).not.toHaveBeenCalled();
    expect(mock.navigate).toHaveBeenCalledExactlyOnceWith('/incoming-share');
  }
  expect(mock.consume).not.toHaveBeenCalled();
  expect(mock.callLibrary).not.toHaveBeenCalled();
});

// The native input must survive until the existing outbox owns both IDs.
it.each([true, false])('uses the remembered online Mac and checks support before saving (%s)', async (supported) => {
  const sessionId = '12345678-1234-4123-8123-123456789012';
  const batchId = 'shortcut:' + sessionId + '.json';
  mock.auth = { initialized: true, isAuthenticated: false, isLocalMode: true };
  mock.batch = { id: batchId, source: 'shortcut-run', owner: { accountKey: 'local' },
    payloads: [{ shareType: 'text', value: 'check today' }] };
  mock.preferences.mockResolvedValue({ device: { deviceId: 'mac', name: 'Mac' } });
  mock.presence.mockReturnValue(true);
  mock.openLink.mockResolvedValue({ capabilities: supported ? [UMEDA_SHORTCUT_START_CAPABILITY] : [] });
  mock.getRun.mockReturnValue({ batch: mock.batch, sessionId });
  const write = deferred();
  mock.saveOutbox.mockReturnValue(write.promise);
  await render();
  expect(mock.readDevices).not.toHaveBeenCalled();
  expect(mock.openLink).toHaveBeenCalledExactlyOnceWith('mac');
  expect(mock.consume).not.toHaveBeenCalled();
  if (supported) {
    expect(mock.push).not.toHaveBeenCalled();
    expect(mock.saveOutbox).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      deviceId: 'mac', accountId: 'local', enqueueStarted: false, shortcutStart: {},
      item: expect.objectContaining({ sessionId, clientId: sessionId, text: 'check today' }),
    }));
    write.resolve(); await flush();
    expect(mock.consume).toHaveBeenCalledExactlyOnceWith(batchId);
    expect(mock.push).toHaveBeenCalledExactlyOnceWith({ pathname: '/sessions/[sessionId]', params: { sessionId, deviceId: 'mac', deviceName: 'Mac' } });
  } else {
    expect(mock.saveOutbox).not.toHaveBeenCalled();
    expect(mock.push).toHaveBeenCalledExactlyOnceWith({ pathname: '/sessions/new', params: { shortcutRunId: batchId, deviceId: 'mac', deviceName: 'Mac' } });
  }
});

// A crash can leave the native handoff alongside its committed row. Reopening must
// follow the existing owner even if another computer is now the default. Unit tier.
it('reopens an already-owned recording without contacting a different computer', async () => {
  const sessionId = '12345678-1234-4123-8123-123456789012';
  const batchId = 'shortcut:' + sessionId + '.json';
  mock.auth = { initialized: true, isAuthenticated: false, isLocalMode: true };
  mock.batch = { id: batchId, source: 'shortcut-run', owner: { accountKey: 'local' } };
  mock.outbox = [{ accountId: 'local', deviceId: 'original-mac', item: { sessionId, clientId: sessionId } }];
  mock.preferences.mockResolvedValue({ device: { deviceId: 'another-mac' } });
  await render();
  expect(mock.openLink).not.toHaveBeenCalled();
  expect(mock.readDevices).not.toHaveBeenCalled();
  expect(mock.saveOutbox).not.toHaveBeenCalled();
  expect(mock.consume).toHaveBeenCalledExactlyOnceWith(batchId);
  expect(mock.push).toHaveBeenCalledExactlyOnceWith({ pathname: '/sessions/[sessionId]', params: {
    sessionId, deviceId: 'original-mac', deviceName: undefined,
  } });
});
