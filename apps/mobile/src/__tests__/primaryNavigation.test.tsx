// @vitest-environment jsdom
/** Production shell and WorkScreen: wide/narrow transitions must retain the
 * selected object, search, scroll and dirty draft (mobile-adaptive-layout §5).
 * Existing drawer tests cover only a modal lifecycle, not route/pane continuity.
 * Minimum: one work item, a width change and an unsaved title. Unit, native/data
 * ports replaced; no sockets, filesystem or real waits. Standalone run: 2.48s. */
import { act, createElement as el, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkItem } from '@umeda/maker-shared/work-management';
import type { WindowGeometry } from '@/platform/windowGeometry';

const h = vi.hoisted(() => ({
  window: { width: 1194, height: 834, insets: { top: 24, left: 0, right: 0, bottom: 20 }, regularWidth: true, regularHeight: true, barEdge: 'none', regions: [], reservedRegionsSupported: true } as WindowGeometry,
  path: '/work', owner: { accountKey: 'fixture', generation: 1 }, items: [] as WorkItem[],
  replace: vi.fn(), setParams: vi.fn(), push: vi.fn(), execute: vi.fn(), recent: vi.fn(), alerts: [] as any[], listeners: new Set<() => void>(),
}));
vi.mock('react-native', async () => {
  const { createElement } = await import('react');
  const View = ({ children, testID, accessibilityElementsHidden, accessibilityLabel, accessibilityState }: any) => createElement('div', {
    'data-testid': testID, 'aria-hidden': accessibilityElementsHidden, 'aria-label': accessibilityLabel, 'aria-selected': accessibilityState?.selected,
  }, children);
  return {
    View, ScrollView: View, KeyboardAvoidingView: View,
    Modal: ({ visible, children }: any) => (visible ? createElement('div', { role: 'dialog' }, children) : null),
    Image: () => null,
    Pressable: ({ children, onPress, disabled, testID, accessibilityLabel, accessibilityState }: any) => createElement('button', {
      onClick: onPress, disabled, 'data-testid': testID, 'aria-label': accessibilityLabel, 'aria-selected': accessibilityState?.selected,
    }, children),
    FlatList: ({ data, renderItem, ListEmptyComponent, ListFooterComponent, testID }: any) => createElement('div', { 'data-testid': testID },
      data.length ? data.map((item: WorkItem) => createElement('div', { key: item.id }, renderItem({ item }))) : ListEmptyComponent, ListFooterComponent),
    ActivityIndicator: () => createElement('span', { role: 'status' }, 'Loading'),
    Platform: { OS: 'ios' }, StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Alert: { alert: (...args: any[]) => h.alerts.push(args) },
  };
});
vi.mock('@/components/AppText', () => ({
  Text: ({ children }: any) => el('span', {}, children),
  TextInput: ({ value, onChangeText, accessibilityLabel }: any) => el('input', { value, 'aria-label': accessibilityLabel, onChange: (event: any) => onChangeText(event.target.value) }),
}));
vi.mock('react-native-svg', () => ({
  default: ({ children, testID, viewBox }: any) => el('svg', { 'data-testid': testID, viewBox }, children),
  Path: ({ d, fill, fillRule }: any) => el('path', { d, fill, fillRule }),
}));
vi.mock('@/components/MobilePrimitives', () => ({ MainWindowOptionButton: ({ label, onPress, disabled }: any) => el('button', { onClick: onPress, disabled }, label) }));
vi.mock('@/components/SwipeBackContainer', () => ({ SwipeBackContainer: ({ children, testID }: any) => el('div', { 'data-testid': testID }, children) }));
vi.mock('@/platform/chrome/showActionMenu', () => ({ showActionMenu: vi.fn(async () => ({ kind: 'cancel' })) }));
vi.mock('@/platform/chrome/SimpleStackHeader', () => ({ SimpleStackHeader: ({ title, leading, onBack }: any) => el('header', {}, leading, title, onBack ? el('button', { onClick: onBack }, 'Back') : null) }));
vi.mock('@/session/HomeHeaderGlassButton', () => ({ HomeHeaderGlassButton: ({ children, accessibilityLabel, onPress, testID }: any) => el('button', { onClick: onPress, 'aria-label': accessibilityLabel, 'data-testid': testID }, children) }));
vi.mock('@/session/HomeChromeDrawer', () => ({ HomeChromeDrawer: ({ open, onClosed, navigationContent }: any) => open
  ? el('aside', { role: 'dialog' }, navigationContent)
  : el('button', { 'data-testid': 'finish-drawer-close', onClick: onClosed }) }));
vi.mock('@/session/MarkdownFileReader', () => ({ MarkdownFileReader: ({ markdown }: any) => el('article', {}, markdown) }));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaInsetsContext: (require('react') as typeof import('react')).createContext(null) }));
vi.mock('@/platform/AdaptiveWindowContext', async () => {
  const { createContext, useContext } = await import('react');
  const GeometryContext = createContext<WindowGeometry | null>(null), Pane = createContext(null);
  return { GeometryContext, PaneViewportProvider: Pane.Provider, useAdaptiveWindow: () => useContext(GeometryContext) ?? h.window };
});
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => ({ initialized: true, isLocalMode: true, user: null }) }));
vi.mock('@/auth/authOwnerGeneration', () => ({ subscribeMobileAuthOwner: () => () => {}, getMobileAuthOwner: () => h.owner }));
vi.mock('@/device-link/selfHostedRelay', () => ({ useSelfHostedRelayRouteGeneration: () => 0 }));
vi.mock('@/config/standalone', () => ({ UMEDA_STANDALONE: true }));
vi.mock('@/utils/useGuardedPush', () => ({ useGuardedPush: () => h.push }));
vi.mock('expo-router', () => ({ Stack: { Screen: () => null }, usePathname: () => h.path, useRouter: () => ({ replace: h.replace, setParams: h.setParams, canGoBack: () => false }), useLocalSearchParams: () => ({}), usePreventRemove: () => () => {} }));
vi.mock('expo-crypto', () => ({ randomUUID: vi.fn(() => 'fixture-command') }));
vi.mock('lucide-react-native', () => Object.fromEntries(['BookOpen', 'Calendar', 'Check', 'ChevronDown', 'ChevronLeft', 'ChevronRight', 'Feather', 'FileText', 'Home', 'Laptop', 'LayoutDashboard', 'Library', 'Link2', 'List', 'ListTodo', 'Monitor', 'Pencil', 'Plug', 'Plus', 'RotateCcw', 'Search', 'Settings', 'Menu', 'PanelLeftClose', 'PanelLeftOpen', 'Trash2', 'X'].map(name => [name, () => null])));
const translate = (key: string, options?: { kind?: string }) => key + (options?.kind ? ` ${options.kind}` : '');
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate }) }));
vi.mock('@/theme', async () => {
  const tokens = await import('@/theme/tokens');
  return { ...tokens, monoFont: 'Menlo', useTheme: () => ({ colors: tokens.lightColors }), useThemedStyles: (factory: any) => factory(tokens.lightColors) };
});
vi.mock('@/work-management/runtime', () => ({
  mobileWork: () => ({ execute: h.execute, recent: h.recent, replica: async () => ({ queued: 0, conflicts: [] }), wake: vi.fn() }),
  subscribeWorkChanges: (listener: () => void) => { h.listeners.add(listener); return () => h.listeners.delete(listener); },
}));
import { PrimaryNavigationShell } from '@/navigation/PrimaryNavigationShell';
import { primaryNavigationEntries } from '@/navigation/PrimaryNavigationMenu';
import { primaryNavigationScreenAnimation, primaryPathToRouteName } from '@/navigation/primaryNavigationLayout';
import { usePrimaryNavigation } from '@/navigation/PrimaryNavigationContext';
import { randomUUID } from 'expo-crypto';
import WorkScreen from '@/work-management/WorkScreen';

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  h.window = { ...h.window, width: 1194, height: 834, regularWidth: true }; h.path = '/work'; h.alerts = []; vi.clearAllMocks();
  h.items = [{ schema_version: 1, id: 'one', kind: 'task', title: 'Existing work', description: 'Body', status: 'doing', project_ids: [], goal_ids: [], progress: null, revision: 1, created_at: 1, updated_at: 2 }];
  h.execute.mockImplementation(async request => request.operation === 'get' ? { item: h.items.find(item => item.id === request.id), records: [] } : { items: h.items.filter(item => !request.kind || item.kind === request.kind) });
  h.recent.mockImplementation(async () => h.items);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const render = async (home = false) => { await act(async () => root.render(<PrimaryNavigationShell><WorkScreen home={home} /></PrimaryNavigationShell>)); };
const click = async (selector: string) => { await act(async () => host.querySelector<HTMLButtonElement>(selector)!.click()); };

// Search is a command on the existing task list (there is no /search route).
// Unit: exercise both shell presentations, including the native overlay close boundary.
it('opens task search from the sidebar and waits for the drawer to close before refocusing it', async () => {
  vi.mocked(randomUUID).mockReturnValueOnce('open-task-search').mockReturnValueOnce('refocus-task-search');
  h.path = '/bookshelf';
  function Content() { return <button onClick={usePrimaryNavigation()?.openMenu}>Menu</button>; }
  const paint = async () => act(async () => root.render(<PrimaryNavigationShell><Content /></PrimaryNavigationShell>));
  await paint();
  const search = '[data-testid="primaryNavigation./search"]';
  await click(search);
  expect(h.replace).toHaveBeenCalledExactlyOnceWith({ pathname: '/devices', params: { taskSearch: 'open-task-search' } });

  h.path = '/devices'; h.window = { ...h.window, width: 500, regularWidth: false }; await paint();
  await click('button:not([data-testid])');
  await click(search);
  expect(h.setParams).not.toHaveBeenCalled();
  await click('[data-testid="finish-drawer-close"]');
  expect(h.setParams).toHaveBeenCalledExactlyOnceWith({ taskSearch: 'refocus-task-search' });
  expect(h.replace).toHaveBeenCalledTimes(1);
});
const change = async (label: string, value: string) => {
  const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
};

it('keeps the content mounted through collapse, narrow window and restore', async () => {
  let mounts = 0;
  function Content() { useEffect(() => { mounts++; }, []); return el('article', {}, 'Content'); }
  const paint = async () => { await act(async () => root.render(<PrimaryNavigationShell><Content /></PrimaryNavigationShell>)); };
  await paint();
  await click('[data-testid="primaryNavigation.toggle"]');
  expect(host.querySelector('[aria-label="umedaWork.navigation.expand"]')).not.toBeNull();
  h.window = { ...h.window, width: 500, regularWidth: false }; await paint();
  expect(host.querySelector('[data-testid="primaryNavigation.toggle"]')).toBeNull();
  h.window = { ...h.window, width: 1194, regularWidth: true }; await paint();
  expect(host.querySelector('[aria-label="umedaWork.navigation.expand"]')).not.toBeNull();
  expect(mounts).toBe(1);
});

it('retains selected work, search and the live list across wide/narrow/wide without rereading the object', async () => {
  await render(); await change('umedaWork.search', 'Existing');
  await click('[data-testid="work.item.one"]');
  const list = host.querySelector('[data-testid="work.list"]')!; list.scrollTop = 147;
  const reads = h.execute.mock.calls.filter(([request]) => request.operation === 'get').length;
  h.window = { ...h.window, width: 500, regularWidth: false }; await render();
  expect(host.querySelector('[data-testid="work.listPane"]')!.getAttribute('aria-hidden')).toBe('true');
  expect(host.querySelector('[data-testid="work.detailPane"]')!.textContent).toContain('Existing work');
  h.window = { ...h.window, width: 1194, regularWidth: true }; await render();
  expect(host.querySelector('[data-testid="work.list"]')).toBe(list);
  expect(list.scrollTop).toBe(147);
  expect(host.querySelector<HTMLInputElement>('input[aria-label="umedaWork.search"]')!.value).toBe('Existing');
  expect(host.querySelector('[data-testid="work.item.one"]')!.getAttribute('aria-selected')).toBe('true');
  expect(h.execute.mock.calls.filter(([request]) => request.operation === 'get')).toHaveLength(reads);
});

it('keeps an unsaved form during resize and confirms a sidebar departure without saving', async () => {
  await render();
  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'umedaWork.newItem umedaWork.kind.task')!.click());
  await change('umedaWork.name', 'Unsaved title');
  h.window = { ...h.window, width: 500, regularWidth: false }; await render();
  h.window = { ...h.window, width: 1194, regularWidth: true }; await render();
  expect(host.querySelector<HTMLInputElement>('input[aria-label="umedaWork.name"]')!.value).toBe('Unsaved title');
  expect(host.querySelector<HTMLButtonElement>('[data-testid="work.item.one"]')!.disabled).toBe(true);
  await click('[data-testid="primaryNavigation./bookshelf"]');
  expect(h.alerts).toHaveLength(1); expect(h.replace).not.toHaveBeenCalled();
  await act(async () => h.alerts[0][2][1].onPress());
  expect(h.replace).toHaveBeenCalledWith('/bookshelf');
  expect(h.execute.mock.calls.some(([request]) => ['create', 'update'].includes(request.operation))).toBe(false);
});

it('shows recent open work on home without fetching the ID-sorted work list or gating it on remote control', async () => {
  h.path = '/'; await render(true);
  expect(h.recent).toHaveBeenCalledWith(20);
  expect(h.execute.mock.calls.some(([request]) => request.operation === 'list')).toBe(false);
  expect(host.textContent).toContain('umedaWork.home.recent');
  expect(host.querySelector('[data-testid="work.detailPane"]')!.textContent).toContain('Existing work');
});

it('offers recovery instead of an empty-work message when the home read fails', async () => {
  h.path = '/'; h.recent.mockRejectedValueOnce(new Error('Read failed'));
  await render(true);
  expect(host.textContent).toContain('umedaWork.loadFailed');
  expect(host.textContent).not.toContain('umedaWork.home.empty');
  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'umedaWork.retry')!.click());
  expect(host.querySelector('[data-testid="work.item.one"]')).not.toBeNull();
});

it.each([
  ['/devices/manage', '/devices/manage'],
  ['/devices/manage/laptop', '/devices/manage'],
  ['/settings/developer', '/settings'],
])('marks the matching destination as the only selected entry on %s', async (path, destination) => {
  h.path = path; await render();
  const selected = host.querySelectorAll('[data-testid^="primaryNavigation."][aria-selected="true"]');
  expect(selected).toHaveLength(1);
  expect(selected[0].getAttribute('data-testid')).toBe(`primaryNavigation.${destination}`);
});

// Unit: 56pt collapsed iPad icon rail must keep active highlight and direct
// destination / settings navigation without unmounting content.
it('keeps active highlight and destination navigation in the 56pt collapsed icon rail', async () => {
  h.path = '/work';
  await render();
  await click('[data-testid="primaryNavigation.toggle"]');
  expect(host.querySelector('[aria-label="umedaWork.navigation.expand"]')).not.toBeNull();
  const selected = host.querySelectorAll('[data-testid^="primaryNavigation."][aria-selected="true"]');
  expect(selected).toHaveLength(1);
  expect(selected[0].getAttribute('data-testid')).toBe('primaryNavigation./work');
  await click('[data-testid="primaryNavigation./settings"]');
  expect(h.replace).toHaveBeenCalledWith('/settings');
});

// Unit: WorkScreen groups tasks by project without raw [[wikilinks]], shows
// iOS single-hand FAB on compact width, and distinguishes user vs agent records.
it('groups tasks by project without raw wikilinks, renders compact FAB and shows user/agent timeline', async () => {
  h.items = [
    { schema_version: 1, id: 'proj-1', kind: 'project', title: '[[Reading companion]]', description: '', status: 'doing', project_ids: [], goal_ids: [], progress: { percent: 55, basis: 'Halfway' }, revision: 1, created_at: 1, updated_at: 2 },
    { schema_version: 1, id: 'task-1', kind: 'task', title: 'Index excerpts', description: '### Notes\nSee [[Context Note]]\n- [x] Migrate schema\n- [ ] Build resolver', status: 'doing', project_ids: ['proj-1'], goal_ids: [], progress: { percent: 55, basis: 'FTS5 ready' }, revision: 1, created_at: 1, updated_at: 3 },
    { schema_version: 1, id: 'task-2', kind: 'task', title: 'Fix timeout', description: '', status: 'blocked', project_ids: ['proj-1'], goal_ids: [], progress: null, revision: 1, created_at: 1, updated_at: 4 },
  ];
  h.execute.mockImplementation(async request => request.operation === 'get'
    ? {
        item: h.items.find(item => item.id === request.id),
        records: [
          { sequence: 2, request_id: 'r2', summary: 'Ran unit tests', created_at: 1700000000000, actor: { kind: 'agent_report', session_id: 's1', epoch: 1, agent_kind: 'Claude Code' }, verification_count: 1 },
          { sequence: 1, request_id: 'r1', summary: 'Started schema work', created_at: 1699990000000, actor: { kind: 'user' }, verification_count: 0 },
        ],
      }
    : { items: h.items.filter(item => !request.kind || item.kind === request.kind) });

  await render();
  expect(host.textContent).toContain('Reading companion');
  expect(host.textContent).not.toContain('[[Reading companion]]');
  expect(host.querySelector('[data-testid="work.fabCreate"]')).toBeNull();

  await click('[data-testid="work.item.task-1"]');
  const detail = host.querySelector('[data-testid="work.detailPane"]')!.textContent ?? '';
  expect(detail).toContain('Context Note');
  expect(detail).not.toContain('[[Context Note]]');
  expect(detail).toContain('Migrate schema');
  expect(detail).toContain('Claude Code');
  expect(detail).toContain('umedaWork.byYou');

  // Compact iOS single-hand view shows bottom-right FAB when on list view.
  h.window = { ...h.window, width: 390, regularWidth: false };
  await render();
  // Return to list from detail on compact width
  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Back')!.click());
  expect(host.querySelector('[data-testid="work.fabCreate"]')).not.toBeNull();
});

// Regression: WorkScreen supports switching to the native Timeline view backed by operation: 'timeline'.
it('switches between list and timeline view and renders timeline items', async () => {
  h.items = [
    { schema_version: 1, id: 'proj-1', kind: 'project', title: 'Alpha Project', description: '', status: 'doing', project_ids: [], goal_ids: [], progress: null, revision: 1, created_at: 1700000000000, updated_at: 1700100000000 },
    { schema_version: 1, id: 'task-1', kind: 'task', title: 'Ship timeline', description: '', status: 'doing', project_ids: ['proj-1'], goal_ids: [], progress: null, revision: 1, created_at: 1700000000000, updated_at: 1700100000000 },
  ];
  h.execute.mockImplementation(async request => {
    if (request.operation === 'timeline') {
      return {
        timeline: {
          items: h.items,
          events: [{ sequence: 1, created_at: 1700050000000, actor: 'user', item_ids: ['task-1'] }],
          truncated: false,
        },
      };
    }
    if (request.operation === 'get') return { item: h.items.find(item => item.id === request.id), records: [] };
    return { items: h.items.filter(item => !request.kind || item.kind === request.kind) };
  });

  await render();
  await click('[data-testid="work.viewMode.timeline"]');
  expect(h.execute).toHaveBeenCalledWith(expect.objectContaining({ operation: 'timeline' }));
  expect(host.querySelector('[data-testid="work.timelineWorkspace"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="work.timeline"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="work.timeline.vertical"]')).toBeNull();
  expect(host.querySelector('[data-testid="work.timeline.sidebar"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="work.timeline.item.task-1"]')).not.toBeNull();

  // Clicking a timeline item opens the preview inspector; opening detail shows the side drawer.
  await click('[data-testid="work.timeline.item.task-1"]');
  expect(host.querySelector('[data-testid="work.timeline.inspector"]')!.textContent).toContain('Ship timeline');
  await click('[data-testid="work.timeline.openDetail"]');
  expect(host.querySelector('[data-testid="work.timeline.detailDrawer"]')).not.toBeNull();
  await click('[data-testid="work.timeline.closeDrawer"]');
  expect(host.querySelector('[data-testid="work.timeline.detailDrawer"]')).toBeNull();
});

// Unit: iPad detail allows direct Markdown checklist toggling, while iPad portrait collapses
// the timeline calendar sidebar by default and iPhone uses single-row collapsible search + bottom inspector.
it('differentiates iPad wide, iPad portrait, and iPhone Work Management presentations and interactive checklist', async () => {
  h.items = [
    { schema_version: 1, id: 'proj-1', kind: 'project', title: 'Alpha Project', description: '', status: 'doing', project_ids: [], goal_ids: [], progress: null, revision: 1, created_at: 1700000000000, updated_at: 1700100000000 },
    { schema_version: 1, id: 'task-1', kind: 'task', title: 'Checklist task', description: '- [ ] First step\n- [x] Done step', status: 'doing', project_ids: ['proj-1'], goal_ids: [], progress: null, revision: 3, created_at: 1700000000000, updated_at: 1700100000000 },
  ];
  h.execute.mockImplementation(async request => {
    if (request.operation === 'timeline') {
      return {
        timeline: {
          items: h.items,
          events: [{ sequence: 1, created_at: 1700050000000, actor: 'agent', agent_kind: 'Claude Code', summary: 'Checked step', item_ids: ['task-1'] }],
          truncated: false,
        },
      };
    }
    if (request.operation === 'get') return { item: h.items.find(item => item.id === request.id), records: [] };
    if (request.operation === 'update') return { items: h.items };
    return { items: h.items.filter(item => !request.kind || item.kind === request.kind) };
  });

  // 1. iPad wide (1194): no outer stack header in list mode, interactive checklist toggles markdown directly.
  await render();
  expect(host.querySelector('header')).toBeNull();
  await click('[data-testid="work.item.task-1"]');
  await click('[data-testid="work.checklist.0"]');
  expect(h.execute).toHaveBeenCalledWith(expect.objectContaining({
    operation: 'update',
    changes: [expect.objectContaining({
      id: 'task-1',
      expected_revision: 3,
      description: '- [x] First step\n- [x] Done step',
    })],
  }));

  // 2. iPad portrait (768x1024): timeline starts with collapsed mini-calendar that toggles open on demand.
  h.window = { ...h.window, width: 768, height: 1024, regularWidth: true };
  await render();
  await click('[data-testid="work.viewMode.timeline"]');
  expect(host.querySelector('[data-testid="work.timeline.sidebar"]')).toBeNull();
  await click('[data-testid="work.timeline.toggleSidebar"]');
  expect(host.querySelector('[data-testid="work.timeline.sidebar"]')).not.toBeNull();
  await click('[data-testid="work.timeline.closeSidebarModal"]');
  expect(host.querySelector('[data-testid="work.timeline.sidebar"]')).toBeNull();

  // 3. iPhone compact (390x844): single-row phone header, search collapsed until toggled, timeline inspector drills into detail.
  h.window = { ...h.window, width: 390, height: 844, regularWidth: false };
  await render();
  // Return to phone list/timeline surface from previously selected detail
  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Back')!.click());
  expect(host.querySelector('[data-testid="work.phoneHeader"]')).not.toBeNull();
  expect(host.querySelector('input[aria-label="umedaWork.search"]')).toBeNull();
  await click('[data-testid="work.phoneSearchToggle"]');
  expect(host.querySelector('input[aria-label="umedaWork.search"]')).not.toBeNull();
  // Currently on phone timeline: uses vertical timeline layout; tap item shows bottom inspector, openDetail drills into detail.
  expect(host.querySelector('[data-testid="work.timeline.vertical"]')).not.toBeNull();
  // Phone timeline collapses grouping into a single picker pill and opens Calendar in a Modal sheet.
  expect(host.querySelector('[data-testid="work.timeline.groupPicker"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="work.timeline.sidebar"]')).toBeNull();
  await click('[data-testid="work.timeline.toggleSidebar"]');
  expect(host.querySelector('[data-testid="work.timeline.sidebar"]')).not.toBeNull();
  await click('[data-testid="work.timeline.closeSidebarModal"]');
  expect(host.querySelector('[data-testid="work.timeline.sidebar"]')).toBeNull();
  await click('[data-testid="work.timeline.item.task-1"]');
  expect(host.querySelector('[data-testid="work.timeline.inspector"]')!.textContent).toContain('Claude Code');
  await click('[data-testid="work.timeline.openDetail"]');
  expect(host.querySelector('[data-testid="work.detailPane"]')!.getAttribute('aria-hidden')).toBe('false');
});

// Regression: top-level PrimaryNavigationShell tab switches replace routes on the
// root native Stack; default push/slide animation made iPad tab switches slide and flash.
// Unit: verify every entry in primaryNavigationEntries uses instant switching when
// primary navigation is enabled, while drill-down routes and legacy Cindy keep default.
it('uses instant screen transitions for every primary navigation destination without affecting drill-downs', () => {
  const paths = primaryNavigationEntries
    .filter((entry): entry is Extract<typeof primaryNavigationEntries[number], { path: string }> => 'path' in entry)
    .map(entry => entry.path);
  expect(paths.length).toBeGreaterThan(0);
  expect(primaryNavigationEntries.find(entry => 'path' in entry && entry.path === '/vault')?.label).toBe('umedaWork.kos');
  for (const path of paths) {
    const routeName = primaryPathToRouteName(path);
    expect(primaryNavigationScreenAnimation(routeName, undefined, false, true)).toBe('none');
  }
  expect(primaryNavigationScreenAnimation('sessions/[sessionId]', { sessionId: 's1' }, false, true)).toBe('default');
  expect(primaryNavigationScreenAnimation('settings/developer', undefined, false, true)).toBe('default');
  expect(primaryNavigationScreenAnimation('devices/manage/[deviceId]', { deviceId: 'd1' }, false, true)).toBe('default');
  expect(primaryNavigationScreenAnimation('sessions/[sessionId]', { taskListEntry: 'sidebar' }, false, true)).toBe('none');
  expect(primaryNavigationScreenAnimation('settings', undefined, false, false)).toBe('default');
  expect(primaryNavigationScreenAnimation('plugins', undefined, false, false)).toBe('default');
});
