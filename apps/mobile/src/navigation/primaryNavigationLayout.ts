import { safeWindowRect, windowDivision, type WindowGeometry } from '@/platform/windowGeometry';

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

/** The list and a readable detail must fit inside the actual content column. */
export function workPaneLayout(window: WindowGeometry) {
  const safe = safeWindowRect(window);
  const division = windowDivision(window);
  const persistent = !division && window.regularWidth && safe.width >= 320 + 400;
  return { persistent, listWidth: persistent ? Math.min(360, Math.max(320, safe.width * 0.38)) : 0 };
}
