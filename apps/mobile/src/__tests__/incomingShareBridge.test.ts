// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IncomingShareBridge } from '@/session/IncomingShareBridge';

const mock = vi.hoisted(() => ({
  linkReceived: undefined as ((event: { url: string }) => void) | undefined,
  foreground: undefined as ((state: string) => void) | undefined,
  cleanup: vi.fn(), receive: vi.fn(), stop: vi.fn(),
  ownerChanged: undefined as (() => void) | undefined,
  switching: false, appState: 'active', unsubscribe: vi.fn(),
  batch: null as { id: string; destination?: string; owner?: unknown; payloads?: { shareType: string; value: string }[] } | null,
  segments: [] as string[], navigate: vi.fn(),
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
vi.mock('expo-router', () => ({ useRouter: () => ({ navigate: mock.navigate }), useSegments: () => mock.segments }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'zh-CN' } }) }));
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
}));
vi.mock('@/session/incomingShareNative', () => ({}));
vi.mock('@/session/incomingShareCleanup', () => ({ cleanupExpiredIncomingShares: mock.cleanup }));

let root: Root;
let container: HTMLDivElement;
let mounted: boolean;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  vi.clearAllMocks();
  mock.ownerChanged = undefined; mock.linkReceived = undefined; mock.foreground = undefined;
  mock.batch = null; mock.segments = [];
  mock.auth = { initialized: true, isAuthenticated: true, isLocalMode: false };
  mock.callLibrary.mockReset(); mock.consume.mockReset().mockReturnValue(true);
  mock.switching = false; mock.appState = 'active';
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
