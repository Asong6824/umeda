import { safeWindowRect, windowDivision, type WindowGeometry } from '@/platform/windowGeometry';
import { taskListScreenAnimation } from '@/session/taskListNavigationPolicy';

// Top-level destinations replaced by PrimaryNavigationShell are peer tabs, not
// push/pop stack drills; running UIKit's default horizontal slide on replace
// makes every iPad tab switch slide and flash across the content pane.
const PRIMARY_NAVIGATION_ROUTE_NAMES: ReadonlySet<string> = new Set([
  'index',
  'work',
  'workbench',
  'creation',
  'vault',
  'bookshelf',
  'devices/index',
  'plugins',
  'devices/manage',
  'settings',
]);

export function primaryPathToRouteName(path: string): string {
  if (path === '/') return 'index';
  if (path === '/devices') return 'devices/index';
  return path.replace(/^\//, '');
}

export function isPrimaryNavigationRouteName(routeName: string): boolean {
  return PRIMARY_NAVIGATION_ROUTE_NAMES.has(routeName);
}

export function primaryNavigationScreenAnimation(
  routeName: string,
  params: unknown,
  preparing = false,
  primaryNavigationEnabled = false,
): 'none' | 'default' {
  if (primaryNavigationEnabled && isPrimaryNavigationRouteName(routeName)) {
    return 'none';
  }
  return taskListScreenAnimation(params, preparing);
}

// A labelled navigation column plus a useful work/read surface must both fit.
const NAVIGATION_WIDTH = 248;
const CONTENT_MIN_WIDTH = 500;
const COLLAPSED_WIDTH = 56;

export function primaryNavigationLayout(window: WindowGeometry, collapsed: boolean, enabled = true) {
  const safe = safeWindowRect(window);
  const persistent = enabled && window.regularWidth && !windowDivision(window)
    && safe.width >= NAVIGATION_WIDTH + CONTENT_MIN_WIDTH;
  const width = persistent ? (collapsed ? COLLAPSED_WIDTH : NAVIGATION_WIDTH) + window.insets.left : 0;
  const content: WindowGeometry = width ? {
    ...window, width: window.width - width,
    insets: { ...window.insets, left: 0 },
    regularWidth: window.regularWidth && window.width - width - window.insets.right >= 600,
    regions: window.regions.map(region => ({ ...region, x: region.x - width })),
  } : window;
  return { persistent, width, content };
}

export type WorkViewportTier = 'phone' | 'tablet-regular' | 'tablet-wide';

/**
 * Adaptive layout tiers for Work Management, driven strictly by actual content
 * window geometry rather than device model names (mobile-adaptive-layout §2):
 * - `phone`: compact single-column flow (`10-ios-work.html`)
 * - `tablet-regular`: iPad portrait / 2/3 split dual-pane (`15-ipad-work.html`)
 * - `tablet-wide`: iPad landscape / wide canvas with docked timeline mini-calendar (`03-desktop-work-timeline.html`)
 */
export function workPaneLayout(window: WindowGeometry) {
  const safe = safeWindowRect(window);
  const division = windowDivision(window);
  const canSplit = !division && window.regularWidth && safe.width >= 320 + 400;
  const tier: WorkViewportTier = !canSplit
    ? 'phone'
    : safe.width >= 920
      ? 'tablet-wide'
      : 'tablet-regular';
  const listWidth = tier === 'tablet-wide'
    ? Math.min(350, Math.max(320, Math.round(safe.width * 0.34)))
    : tier === 'tablet-regular'
      ? Math.min(330, Math.max(300, Math.round(safe.width * 0.4)))
      : 0;
  return {
    tier,
    persistent: canSplit,
    listWidth,
    timelineSidebarDocked: tier === 'tablet-wide',
    timelineLabelWidth: tier === 'phone' ? 118 : tier === 'tablet-regular' ? 176 : 210,
    contentWidth: safe.width,
  };
}
