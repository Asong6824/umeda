// @vitest-environment jsdom
/** Unit: mount the production native KOS screen and deliver actual bridge messages.
 * A cold deep link has no prior route, so router.back() silently did nothing.
 * vaultReader.test.ts is node-only and cannot cover the native header/bridge.
 * Minimal input: mounted screen, no navigation history, then a leave message.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { parseDashboardWorkActivity } from '../../../../packages/kos-workbench/src/dashboard/model';

const h = vi.hoisted(() => ({
  owner: { accountId: 'owner', accountKey: 'owner', generation: 1 },
  route: { authMode: 'none' as const, baseUrl: 'https://relay.invalid', relayId: 'relay' },
  props: {} as Record<string, any>,
  onBack: undefined as undefined | (() => void),
  leaveGuard: undefined as undefined | ((leave: () => void) => void),
  hasHistory: false,
  back: vi.fn(), push: vi.fn(), replace: vi.fn(), inject: vi.fn(), storage: new Map<string, string>(),
  reload: vi.fn(), library: null as null | { call: (input: unknown) => Promise<unknown>; service: { subscribe: (listener: () => void) => () => void } },
  width: 390,
  navPersistent: false,
  openMenu: vi.fn(),
  stackHeaderMounted: false,
  stackHeaderTitle: undefined as string | undefined,
  workExecute: vi.fn(), workReplica: vi.fn(), workChanged: undefined as undefined | (() => void),
  swipeBackProps: null as null | { enabled: boolean; edgeWidth?: number; onSwipeBack: () => void },
}));
vi.mock('react-native', async () => {
  const { createElement: hEl } = await import('react');
  return {
    View: ({ children, testID }: { children?: any; testID?: string }) => hEl('div', { 'data-testid': testID }, children),
    StyleSheet: { create: (value: unknown) => value },
    Linking: { openURL: vi.fn() },
    AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
    useWindowDimensions: () => ({ width: 1194, height: 812, scale: 1, fontScale: 1 }),
  };
});
vi.mock('@/platform/AdaptiveWindowContext', () => ({ useAdaptiveWindow: () => ({ width: h.width }) }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
vi.mock('react-native-webview', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return { default: forwardRef((props, ref) => {
    h.props = props as Record<string, any>;
    useImperativeHandle(ref, () => ({ injectJavaScript: h.inject, reload: h.reload }));
    return null;
  }) };
});
vi.mock('expo-router', () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ canGoBack: () => h.hasHistory, back: h.back, push: h.push, replace: h.replace }),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }) }));
vi.mock('@/platform/chrome/SimpleStackHeader', () => ({ SimpleStackHeader: ({ onBack, title }: { onBack: () => void; title?: string }) => { h.stackHeaderMounted = true; h.stackHeaderTitle = title; h.onBack = onBack; return null; } }));
vi.mock('@/session/HomeHeaderGlassButton', async () => {
  const { createElement: hEl } = await import('react');
  return { HomeHeaderGlassButton: ({ children, onPress, testID, accessibilityLabel }: any) => hEl('button', { onClick: onPress, 'data-testid': testID, 'aria-label': accessibilityLabel }, children) };
});
vi.mock('lucide-react-native', () => Object.fromEntries(['ChevronLeft', 'Menu', 'RefreshCw', 'Search'].map(name => [name, () => null])));
vi.mock('@/navigation/PrimaryNavigationContext', () => ({ usePrimaryNavigation: () => ({
  persistent: h.navPersistent,
  openMenu: h.openMenu,
  registerLeaveGuard: (guard: (leave: () => void) => void) => {
    h.leaveGuard = guard; return () => { if (h.leaveGuard === guard) h.leaveGuard = undefined; };
  },
}) }));
vi.mock('@/theme', async () => {
  const tokens = await import('@/theme/tokens');
  const colors = {
    ...tokens.lightColors,
    surface: 'white', surfaceElevated: 'white', surfaceChip: '#eee', border: '#ccc',
    textPrimary: '#111', textSecondary: '#555', textTertiary: '#777', textPlaceholder: '#999',
    cta: '#111', ctaText: '#fff', activeGlyph: '#b45', statusAccent: '#e76', surfaceTranslucentSidebar: '#fafafa',
  };
  return { ...tokens, useTheme: () => ({ colors, mode: 'light' }), useThemedStyles: (factory: any) => factory(colors) };
});
vi.mock('@/components/AppText', () => ({ Text: () => null }));
vi.mock('@/components/SwipeBackContainer', async () => {
  const { createElement: hEl } = await import('react');
  return {
    SwipeBackContainer: ({ children, enabled, edgeWidth, onSwipeBack, testID }: any) => {
      h.swipeBackProps = { enabled, edgeWidth, onSwipeBack };
      return hEl('div', { 'data-testid': testID, 'data-swipe-enabled': String(enabled), 'data-swipe-edge': edgeWidth ? String(edgeWidth) : 'full' }, children);
    },
  };
});
vi.mock('@/platform/chrome/showActionMenu', () => ({ showActionMenu: vi.fn(async () => ({ kind: 'cancel' })) }));
vi.mock('@/device-link/selfHostedRelayRouting', () => ({ getActiveSelfHostedRelay: () => h.route }));
vi.mock('@/device-link/selfHostedRelay', () => ({ useSelfHostedRelayRouteGeneration: () => 1 }));
vi.mock('@/vault/runtime', () => ({ mobileLibrary: () => h.library }));
vi.mock('@/work-management/runtime', () => ({
  mobileWork: () => ({ execute: h.workExecute, replica: h.workReplica }),
  subscribeWorkChanges: (listener: () => void) => { h.workChanged = listener; return () => { h.workChanged = undefined; }; },
}));
vi.mock('@/auth/authOwnerGeneration', () => ({
  getMobileAuthOwner: () => h.owner,
  isMobileAuthOwnerCurrent: (owner: unknown) => owner === h.owner,
  subscribeMobileAuthOwner: () => () => {},
}));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {
  getItem: async (key: string) => h.storage.get(key) ?? null,
  setItem: async (key: string, value: string) => { h.storage.set(key, value); },
  removeItem: async (key: string) => { h.storage.delete(key); },
} }));
// This test exercises the native screen, not the separately tested browser bundle.
vi.mock('../../../../packages/kos-workbench/generated/mobile', () => ({ KOS_WORKBENCH_HTML: '<html></html>' }));
import WorkbenchScreen from '@/vault/WorkbenchScreen';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement, root: Root;
beforeEach(async () => {
  h.push.mockClear(); h.hasHistory = false; h.back.mockClear(); h.replace.mockClear(); h.inject.mockClear(); h.storage.clear();
  h.library = null; h.reload.mockClear();
  h.width = 390; h.navPersistent = false; h.openMenu.mockClear(); h.stackHeaderMounted = false; h.stackHeaderTitle = undefined;
  h.workExecute.mockReset(); h.workReplica.mockReset(); h.workChanged = undefined; h.swipeBackProps = null;
  h.route = { authMode: 'none', baseUrl: 'https://relay.invalid', relayId: 'relay' };
  host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root.render(createElement(WorkbenchScreen)));
});
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals(); });
const message = async (operation: string, payload?: unknown) => {
  await act(async () => h.props.onMessage({ nativeEvent: { data: JSON.stringify({ id: 'test', operation, payload }) } }));
};

it('returns to the home route after a flushed cold deep-link screen requests leave', async () => {
  act(() => h.props.onLoad());
  act(() => h.onBack?.());
  expect(h.inject).toHaveBeenLastCalledWith(expect.stringContaining('umedaWorkbenchClose'));
  await message('navigateHome');
  expect(h.replace).toHaveBeenCalledWith('/');
  expect(h.back).not.toHaveBeenCalled();
});
it('uses the existing previous route after a normally pushed screen requests leave', async () => {
  h.hasHistory = true;
  await message('navigateHome');
  expect(h.back).toHaveBeenCalledOnce(); expect(h.replace).not.toHaveBeenCalled();
});
// Unit: the new persistent navigation must wait for the existing KOS flush,
// just like its native back button. Previous tests had no external destination.
// Minimum: a ready WebView, sidebar departure and one flush acknowledgement.
it('waits for the existing save acknowledgement before navigating from the sidebar', async () => {
  act(() => h.props.onLoad());
  const leave = vi.fn();
  act(() => h.leaveGuard?.(leave));
  expect(leave).not.toHaveBeenCalled();
  expect(h.inject).toHaveBeenLastCalledWith(expect.stringContaining('umedaWorkbenchClose'));
  await message('navigateHome'); await message('navigateHome');
  expect(leave).toHaveBeenCalledOnce();
  expect(h.replace).not.toHaveBeenCalled(); expect(h.back).not.toHaveBeenCalled();
});
it('can leave an unloaded cold screen without waiting for JavaScript', () => {
  act(() => h.onBack?.());
  expect(h.replace).toHaveBeenCalledWith('/');
});
// Unit: the production WebView receives the Mobile semantic palette and the iPad
// layout hint before its first render. This protects the cross-platform theme contract
// and the smallest failing input for the new iPad split layout is a 768pt viewport.
it('boots the embedded workbench with mobile colors and the iPad layout hint', async () => {
  h.width = 768;
  await act(async () => root.render(createElement(WorkbenchScreen)));
  expect(h.props.injectedJavaScriptBeforeContentLoaded).toContain('"platform":"mobile"');
  expect(h.props.injectedJavaScriptBeforeContentLoaded).toContain('"surface":"white"');
  expect(h.props.injectedJavaScriptBeforeContentLoaded).toContain('"hostLibrary":true');
  expect(h.props.injectedJavaScriptBeforeContentLoaded).toContain('"colors"');
  expect(h.props.injectedJavaScriptBeforeContentLoaded).toContain('"mobileLayout":"regular"');
  expect(h.inject).toHaveBeenLastCalledWith(expect.stringContaining('pad-portrait'));
  expect(h.inject).toHaveBeenLastCalledWith(expect.stringContaining('mobileSizeClass="regular"'));
  for (const cssVar of [
    '--mobile-surface:white',
    '--mobile-surface-elevated:white',
    '--mobile-surface-chip:#eee',
    '--mobile-sidebar-surface:#fafafa',
    '--mobile-border:#ccc',
    '--mobile-text-primary:#111',
    '--mobile-text-secondary:#555',
    '--mobile-text-tertiary:#777',
    '--mobile-text-placeholder:#999',
    '--mobile-cta:#111',
    '--mobile-cta-text:#fff',
    '--mobile-status-accent:#b45',
  ]) {
    expect(h.inject).toHaveBeenLastCalledWith(expect.stringContaining(cssVar));
  }
  // The content column, not the physical iPad width, owns the embedded layout.
  h.width = 600;
  await act(async () => root.render(createElement(WorkbenchScreen)));
  expect(h.props.injectedJavaScriptBeforeContentLoaded).toContain('"mobileLayout":"compact"');
  expect(h.inject).toHaveBeenLastCalledWith(expect.stringContaining('phone'));
  expect(h.inject).toHaveBeenLastCalledWith(expect.stringContaining('mobileSizeClass="compact"'));
  expect(h.reload).not.toHaveBeenCalled();
});
// Unit / U02,U05: the new domain bridge must call the app-owned service, not a view KV queue;
// a killed WebKit process reloads the view while the service remains owned by the app.
it('dispatches domain edits to the host and reloads a terminated content process', async () => {
  const saved = { saved: '# 中文 <tag>\\u003c' }, call = vi.fn(async () => saved);
  h.library = { call, service: { subscribe: () => () => {} } };
  const command = { command: 'saveText', args: { vaultId: 'notes', path: 'note.md', text: saved.saved, baseRevision: 1 } };
  await message('library', command);
  expect(call).toHaveBeenCalledWith(command);
  const reply = vi.fn(); Function('window', h.inject.mock.lastCall![0])({ umedaWorkbenchReply: reply });
  expect(reply).toHaveBeenCalledWith({ id: 'test', result: saved });
  act(() => h.props.onContentProcessDidTerminate());
  expect(h.reload).toHaveBeenCalledOnce();
});
// Unit / bookshelf integration: a cold shelf must share the existing library bridge
// and prepare an ordinary task, without gaining the dashboard's work query slot.
// Earlier tests only boot the default KOS and dashboard; one shelf draft is sufficient.
it('boots the bookshelf and forwards an explicit reading draft without work privileges', async () => {
  await act(async () => root.render(createElement(WorkbenchScreen, { screen: 'bookshelf' })));
  expect(h.props.injectedJavaScriptBeforeContentLoaded).toContain('"screen":"bookshelf"');
  const prompt = 'Selected passage with source and page';
  await message('cardAi', { requestId: 'read-one', title: 'A book', prompt });
  expect(h.push).toHaveBeenCalledWith({ pathname: '/sessions/new', params: { draft: prompt } });
  const reply = vi.fn(); Function('window', h.inject.mock.lastCall![0])({ umedaWorkbenchReply: reply });
  expect(reply).toHaveBeenCalledWith({ id: 'test', result: { disposition: 'draft' } });
  await message('workRead', { kind: 'task' });
  expect(h.workExecute).not.toHaveBeenCalled();
});
it('passes exact Markdown through the native HTTP reply and discards an old-route response', async () => {
  const body = '# Example\n<div>HTML</div>\n\\u003c';
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body)));
  await message('http', { path: '/api/vaults/notes/file?path=note.md' });
  const reply = vi.fn();
  Function('window', h.inject.mock.lastCall![0])({ umedaWorkbenchReply: reply });
  expect(reply).toHaveBeenCalledWith({ id: 'test', result: { status: 200, body } });
  let release!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { release = resolve; })));
  h.inject.mockClear(); await message('http', { path: '/api/vaults' });
  h.route = { authMode: 'none', baseUrl: 'https://different.invalid', relayId: 'other' };
  await act(async () => release(Response.json({ vaults: [] })));
  expect(h.inject).not.toHaveBeenCalled();
});

// Unit: a whiteboard action prepares the existing task composer; it must not start
// a paid model request, choose a device, or submit invalid/oversized content.
it('hands selected knowledge to the normal task composer after acknowledging the bridge', async () => {
  await message('cardAi', { requestId: 'whiteboard-action', title: 'Summary', prompt: 'Summarize my selected notes' });
  expect(h.inject).toHaveBeenLastCalledWith(expect.stringContaining('"disposition":"draft"'));
  expect(h.push).toHaveBeenCalledWith({ pathname: '/sessions/new', params: { draft: 'Summarize my selected notes' } });
  h.push.mockClear();
  await message('cardAi', { requestId: '../invalid', title: 'Bad', prompt: 'Do not send' });
  expect(h.push).not.toHaveBeenCalled();
});

// Unit / native read bridge: one list command verifies the production screen's
// narrow read surface and unchanged navigation. No old test exercises work queries.
it('bounds dashboard work reads, strips non-summary data and rejects mutation payloads', async () => {
  await act(async () => root.render(createElement(WorkbenchScreen, { screen: 'dashboard' })));
  h.workExecute.mockResolvedValue({ items: [{ id: 'one', kind: 'task', title: 'Current to-do', status: 'doing', revision: 1, progress: null, description: 'private body' }], next_after: 'next' });
  await message('workRead', { kind: 'task' });
  expect(h.workExecute).toHaveBeenCalledWith({ operation: 'list', kind: 'task', limit: 50 });
  const reply = vi.fn(); Function('window', h.inject.mock.lastCall![0])({ umedaWorkbenchReply: reply });
  expect(reply.mock.lastCall![0].result.items[0]).not.toHaveProperty('description');
  expect(reply.mock.lastCall![0].result.next_after).toBe('next');
  h.workExecute.mockClear(); await message('workRead', { kind: 'task', operation: 'update' });
  expect(h.workExecute).not.toHaveBeenCalled();
  await message('workOpen', { id: 'one' });
  expect(h.push).toHaveBeenCalledWith({ pathname: '/work', params: { item: 'one' } });
  await act(async () => root.render(createElement(WorkbenchScreen)));
  h.workExecute.mockClear(); await message('workRead', { kind: 'task' }); expect(h.workExecute).not.toHaveBeenCalled();
});
// Unit / native read bridge: the activity query is the dashboard's bounded trend
// source; it stays validated and read-only like workRead, and record blobs are
// stripped by the production parser before reaching the WebView.
it('bounds dashboard activity reads and rejects invalid windows', async () => {
  await act(async () => root.render(createElement(WorkbenchScreen, { screen: 'dashboard' })));
  h.workExecute.mockResolvedValue({ activity: { records: [{ sequence: 3, created_at: 1700000000000, operation: 'update', actor: 'agent',
    changed_items: 2, created_items: 0, completed: 1, cancelled: 0,
    verification: { reported_passed: 1, reported_failed: 0, not_run: 0, unknown: 0 },
    changes: [{ before: { title: 'private' }, after: { title: 'private' } }] }], truncated: false,
    stagnation: [{ id: 'one', kind: 'task', title: 'Stale to-do', status: 'doing', updated_at: 1690000000000 }] } });
  await message('workActivity', { since: 1690000000000, limit: 500 });
  expect(h.workExecute).toHaveBeenCalledWith({ operation: 'activity', since: 1690000000000, limit: 500 });
  const reply = vi.fn(); Function('window', h.inject.mock.lastCall![0])({ umedaWorkbenchReply: reply });
  // A valid activity transaction previously lost the envelope and failed in the dashboard.
  const result = parseDashboardWorkActivity(reply.mock.lastCall![0].result);
  expect(reply.mock.lastCall![0].result.activity.records[0]).not.toHaveProperty('changes');
  expect(result.records[0]).toMatchObject({ actor: 'agent', completed: 1 });
  expect(result.stagnation[0].title).toBe('Stale to-do');
  h.workExecute.mockClear(); await message('workActivity', { since: 'recent' });
  expect(h.workExecute).not.toHaveBeenCalled();
  h.workExecute.mockClear(); await message('workActivity', { since: 1690000000000, limit: 5000 });
  expect(h.workExecute).not.toHaveBeenCalled();
  await act(async () => root.render(createElement(WorkbenchScreen)));
  h.workExecute.mockClear(); await message('workActivity', { since: 1690000000000 });
  expect(h.workExecute).not.toHaveBeenCalled();
});
// Unit / owner lifecycle: a queued native read may finish after relay replacement;
// the old screen must neither publish its data nor redirect the new owner.
it('invalidates current work without content and discards a late old-route work reply', async () => {
  await act(async () => root.render(createElement(WorkbenchScreen, { screen: 'dashboard' })));
  act(() => h.props.onLoad()); h.inject.mockClear();
  act(() => h.workChanged?.());
  expect(h.inject).toHaveBeenCalledWith("window.dispatchEvent(new Event('umeda-work-change'));true;");
  let resolve!: (value: unknown) => void;
  h.workExecute.mockImplementation(() => new Promise(r => { resolve = r; }));
  h.inject.mockClear(); await message('workRead', { kind: 'task' });
  h.route = { authMode: 'none', baseUrl: 'https://other.invalid', relayId: 'other' };
  await act(async () => resolve({ items: [], next_after: null }));
  expect(h.inject).not.toHaveBeenCalled(); expect(h.push).not.toHaveBeenCalled();
});

// Unit / Stitch Bookshelf chrome: iPhone renders single-row native menu + search toggle bar
// dispatching collapsible search into the WebView; iPad with persistent sidebar omits duplicate stack header.
it('renders single-row native menu/search header on iPhone bookshelf and omits outer stack header on persistent iPad', async () => {
  h.width = 390; h.navPersistent = false; h.stackHeaderMounted = false; h.inject.mockClear();
  await act(async () => root.render(createElement(WorkbenchScreen, { screen: 'bookshelf' })));
  expect(h.stackHeaderMounted).toBe(false);
  expect(host.querySelector('[data-testid="bookshelf.phoneHeader"]')).not.toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="home.primaryMenu"]')!.click());
  expect(h.openMenu).toHaveBeenCalledOnce();
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="bookshelf.phoneSearchToggle"]')!.click());
  expect(h.inject).toHaveBeenLastCalledWith(expect.stringContaining('umeda-bookshelf-toggle-search'));
  // Opening a book switches iPhone bookshelf into full-bleed immersive reading by hiding the outer shelf header
  // and enabling full-screen swipe-back that dispatches umeda-reader-close into the WebView.
  await message('bookshelfReading', { reading: true, zoomed: false });
  expect(host.querySelector('[data-testid="bookshelf.phoneHeader"]')).toBeNull();
  expect(h.swipeBackProps?.enabled).toBe(true);
  expect(h.swipeBackProps?.edgeWidth).toBeUndefined();
  act(() => h.swipeBackProps?.onSwipeBack());
  expect(h.inject).toHaveBeenLastCalledWith(expect.stringContaining('umeda-reader-close'));
  // When zoomed in, swipe-back narrows to the left edge so mid-screen PDF pan stays unobstructed.
  await message('bookshelfReading', { reading: true, zoomed: true });
  expect(h.swipeBackProps?.edgeWidth).toBe(28);
  await message('bookshelfReading', { reading: false, zoomed: false });
  expect(host.querySelector('[data-testid="bookshelf.phoneHeader"]')).not.toBeNull();

  h.width = 1024; h.navPersistent = true; h.stackHeaderMounted = false;
  await act(async () => root.render(createElement(WorkbenchScreen, { screen: 'bookshelf' })));
  expect(h.stackHeaderMounted).toBe(false);
  expect(host.querySelector('[data-testid="bookshelf.phoneHeader"]')).toBeNull();
  expect(h.props.injectedJavaScriptBeforeContentLoaded).toContain('"mobileLayoutTier":"pad-wide"');
});

// Unit / Stitch Dashboard chrome: iPhone renders native menu + refresh header dispatching
// umeda-dashboard-refresh; iPad with persistent sidebar omits outer stack header.
it('renders native menu/refresh header on iPhone dashboard and omits outer stack header on persistent iPad', async () => {
  h.width = 390; h.navPersistent = false; h.stackHeaderMounted = false; h.inject.mockClear();
  await act(async () => root.render(createElement(WorkbenchScreen, { screen: 'dashboard' })));
  expect(h.stackHeaderMounted).toBe(false);
  expect(host.querySelector('[data-testid="dashboard.phoneHeader"]')).not.toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="home.primaryMenu"]')!.click());
  expect(h.openMenu).toHaveBeenCalledOnce();
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="dashboard.phoneRefresh"]')!.click());
  expect(h.inject).toHaveBeenLastCalledWith(expect.stringContaining('umeda-dashboard-refresh'));

  h.width = 1024; h.navPersistent = true; h.stackHeaderMounted = false;
  await act(async () => root.render(createElement(WorkbenchScreen, { screen: 'dashboard' })));
  expect(h.stackHeaderMounted).toBe(false);
  expect(host.querySelector('[data-testid="dashboard.phoneHeader"]')).toBeNull();
  expect(h.props.injectedJavaScriptBeforeContentLoaded).toContain('"mobileLayoutTier":"pad-wide"');
});

// Unit / Stitch KOS chrome: persistent iPad sidebar omits the duplicate outer stack header
// so KOS topbar renders edge-to-edge alongside the sidebar, while iPhone retains SimpleStackHeader.
it('omits outer stack header for KOS on persistent iPad while keeping stack header on compact iPhone', async () => {
  h.width = 1024; h.navPersistent = true; h.stackHeaderMounted = false;
  await act(async () => root.render(createElement(WorkbenchScreen)));
  expect(h.stackHeaderMounted).toBe(false);
  expect(h.props.injectedJavaScriptBeforeContentLoaded).toContain('"mobileLayoutTier":"pad-wide"');

  h.width = 390; h.navPersistent = false; h.stackHeaderMounted = false; h.stackHeaderTitle = undefined;
  await act(async () => root.render(createElement(WorkbenchScreen)));
  expect(h.stackHeaderMounted).toBe(true);
  expect(h.stackHeaderTitle).toBe('umedaWork.kos');
  expect(h.props.injectedJavaScriptBeforeContentLoaded).toContain('"mobileLayoutTier":"phone"');
});
