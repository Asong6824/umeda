import type { Point, Rect, Viewport } from './types';

export const MIN_ZOOM = 0.15;
export const MAX_ZOOM = 2.5;
export const MIN_FIT_ZOOM = 0.6;
export const LOD_ZOOM_THRESHOLD = 0.35;

export function clampZoom(zoom: number, min = MIN_ZOOM, max = MAX_ZOOM): number {
  return Math.min(max, Math.max(min, zoom));
}

export function screenToWorld(viewport: Viewport, screenX: number, screenY: number): Point {
  return {
    x: (screenX - viewport.x) / viewport.zoom,
    y: (screenY - viewport.y) / viewport.zoom,
  };
}

export function worldToScreen(viewport: Viewport, worldX: number, worldY: number): Point {
  return {
    x: worldX * viewport.zoom + viewport.x,
    y: worldY * viewport.zoom + viewport.y,
  };
}

export function zoomAroundScreenPoint(
  viewport: Viewport,
  screenX: number,
  screenY: number,
  nextZoom: number,
  min = MIN_ZOOM,
  max = MAX_ZOOM,
): Viewport {
  const zoom = clampZoom(nextZoom, min, max);
  const world = screenToWorld(viewport, screenX, screenY);
  return {
    zoom,
    x: screenX - world.x * zoom,
    y: screenY - world.y * zoom,
  };
}

export function getVisibleWorldRect(
  viewport: Viewport,
  viewWidth: number,
  viewHeight: number,
  overscanPx = 180,
): Rect {
  const tl = screenToWorld(viewport, -overscanPx, -overscanPx);
  const br = screenToWorld(viewport, viewWidth + overscanPx, viewHeight + overscanPx);
  return {
    x: tl.x,
    y: tl.y,
    width: Math.max(1, br.x - tl.x),
    height: Math.max(1, br.y - tl.y),
  };
}

export function computeFitViewport(
  rects: readonly Rect[],
  viewWidth: number,
  viewHeight: number,
  options?: { padding?: number; minZoom?: number; maxZoom?: number },
): Viewport {
  if (!rects.length || viewWidth <= 0 || viewHeight <= 0) {
    return { x: 0, y: 0, zoom: 1 };
  }
  const padding = options?.padding ?? 0.16;
  const minZoom = options?.minZoom ?? MIN_FIT_ZOOM;
  const maxZoom = options?.maxZoom ?? 1;

  const minX = Math.min(...rects.map(r => r.x));
  const minY = Math.min(...rects.map(r => r.y));
  const maxX = Math.max(...rects.map(r => r.x + r.width));
  const maxY = Math.max(...rects.map(r => r.y + r.height));
  const contentW = Math.max(1, maxX - minX);
  const contentH = Math.max(1, maxY - minY);

  const availW = Math.max(60, viewWidth * (1 - padding * 2));
  const availH = Math.max(60, viewHeight * (1 - padding * 2));
  const zoom = clampZoom(Math.min(availW / contentW, availH / contentH), minZoom, maxZoom);
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;

  return {
    zoom,
    x: viewWidth / 2 - centerX * zoom,
    y: viewHeight / 2 - centerY * zoom,
  };
}

export function computeCenterViewport(
  target: Point,
  viewWidth: number,
  viewHeight: number,
  zoom = 1,
): Viewport {
  const clamped = clampZoom(zoom);
  return {
    zoom: clamped,
    x: viewWidth / 2 - target.x * clamped,
    y: viewHeight / 2 - target.y * clamped,
  };
}
