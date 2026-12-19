import type { Placement } from '../cards/model';

/** In-app drag channel complementing HTML5 dataTransfer so Chromium/Electron never drops custom MIME payloads. */
let activeDraggedCardPath: string | null = null;
export const setDraggingCardPath = (path: string | null) => { activeDraggedCardPath = path; };
export const getDraggingCardPath = () => activeDraggedCardPath;

export type StrokeStyle = 'solid' | 'dashed' | 'dotted';
export type EdgeKind = 'straight' | 'bezier' | 'step';
export type ArrowEnd = 'none' | 'arrow';
export type LayerAction = 'back' | 'backward' | 'forward' | 'front';
export type AlignMode = 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom';

export interface ColorSwatch {
  id: string | undefined;
  label: string;
  token: string;
}

/**
 * JSON Canvas 1.0 preset color IDs ('1'..'6') plus Umeda shared low-saturation
 * palette tokens so cards, sections, shapes, and edges adapt automatically to
 * Light & Dark themes while staying interoperable with external `.canvas` tools.
 */
export const BOARD_COLORS: readonly ColorSwatch[] = [
  { id: undefined, label: '默认', token: 'var(--w-line-strong)' },
  { id: '1', label: '陶红', token: 'var(--w-clay)' },
  { id: 'brown', label: '栗棕', token: 'var(--w-cat-brown)' },
  { id: '2', label: '琥珀', token: 'var(--w-cat-amber)' },
  { id: '4', label: '苔绿', token: 'var(--w-cat-moss)' },
  { id: 'ink-green', label: '墨绿', token: 'var(--w-cat-ink-green)' },
  { id: 'teal', label: '青黛', token: 'var(--w-cat-teal)' },
  { id: '5', label: '岩蓝', token: 'var(--w-cat-blue)' },
  { id: '6', label: '藕紫', token: 'var(--w-cat-lotus)' },
  { id: 'rose', label: '莓粉', token: 'var(--w-cat-rose)' },
];

export function boardColorToken(color: unknown): string | undefined {
  if (typeof color !== 'string' || !color) return undefined;
  if (color === '3') return 'var(--w-cat-amber)';
  return BOARD_COLORS.find(entry => entry.id === color)?.token;
}

export interface NodeStyle {
  color?: string;
  strokeStyle: StrokeStyle;
  strokeWidth: 1 | 2 | 3;
  opacity: number;
}

export interface EdgeStyle {
  color?: string;
  strokeStyle: StrokeStyle;
  strokeWidth: 1.5 | 2.5 | 3.5;
  edgeType: EdgeKind;
  fromEnd: ArrowEnd;
  toEnd: ArrowEnd;
  opacity: number;
}

const isStrokeStyle = (value: unknown): value is StrokeStyle => value === 'solid' || value === 'dashed' || value === 'dotted';
const isEdgeKind = (value: unknown): value is EdgeKind => value === 'straight' || value === 'bezier' || value === 'step';
const isArrowEnd = (value: unknown): value is ArrowEnd => value === 'none' || value === 'arrow';
const clampOpacity = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? Math.min(100, Math.max(20, Math.round(value))) : 100);

export function readNodeStyle(extra?: Record<string, unknown>): NodeStyle {
  const strokeWidth = extra?.strokeWidth === 2 || extra?.strokeWidth === 3 ? extra.strokeWidth : 1;
  return {
    color: typeof extra?.color === 'string' && extra.color ? extra.color : undefined,
    strokeStyle: isStrokeStyle(extra?.strokeStyle) ? extra.strokeStyle : 'solid',
    strokeWidth,
    opacity: clampOpacity(extra?.opacity),
  };
}

export function patchNodeStyle(extra: Record<string, unknown> | undefined, patch: Partial<NodeStyle>): Record<string, unknown> | undefined {
  const current = readNodeStyle(extra);
  const next: NodeStyle = { ...current, ...patch };
  const out: Record<string, unknown> = { ...(extra ?? {}) };
  if (next.color) out.color = next.color; else delete out.color;
  if (next.strokeStyle !== 'solid') out.strokeStyle = next.strokeStyle; else delete out.strokeStyle;
  if (next.strokeWidth !== 1) out.strokeWidth = next.strokeWidth; else delete out.strokeWidth;
  if (next.opacity !== 100) out.opacity = next.opacity; else delete out.opacity;
  return Object.keys(out).length ? out : undefined;
}

export function readEdgeStyle(extra?: Record<string, unknown>): EdgeStyle {
  const strokeWidth = extra?.strokeWidth === 2.5 || extra?.strokeWidth === 3.5 ? extra.strokeWidth : 1.5;
  return {
    color: typeof extra?.color === 'string' && extra.color ? extra.color : undefined,
    strokeStyle: isStrokeStyle(extra?.strokeStyle) ? extra.strokeStyle : 'solid',
    strokeWidth,
    edgeType: isEdgeKind(extra?.edgeType) ? extra.edgeType : 'bezier',
    fromEnd: isArrowEnd(extra?.fromEnd) ? extra.fromEnd : 'none',
    toEnd: isArrowEnd(extra?.toEnd) ? extra.toEnd : 'arrow',
    opacity: clampOpacity(extra?.opacity),
  };
}

export function patchEdgeStyle(extra: Record<string, unknown> | undefined, patch: Partial<EdgeStyle>): Record<string, unknown> | undefined {
  const current = readEdgeStyle(extra);
  const next: EdgeStyle = { ...current, ...patch };
  const out: Record<string, unknown> = { ...(extra ?? {}) };
  if (next.color) out.color = next.color; else delete out.color;
  if (next.strokeStyle !== 'solid') out.strokeStyle = next.strokeStyle; else delete out.strokeStyle;
  if (next.strokeWidth !== 1.5) out.strokeWidth = next.strokeWidth; else delete out.strokeWidth;
  if (next.edgeType !== 'bezier') out.edgeType = next.edgeType; else delete out.edgeType;
  if (next.fromEnd !== 'none') out.fromEnd = next.fromEnd; else delete out.fromEnd;
  if (next.toEnd !== 'arrow') out.toEnd = next.toEnd; else delete out.toEnd;
  if (next.opacity !== 100) out.opacity = next.opacity; else delete out.opacity;
  return Object.keys(out).length ? out : undefined;
}

export function edgeStrokeDasharray(style: StrokeStyle, width: number): string | undefined {
  if (style === 'dashed') return `${Math.round(width * 4.5)} ${Math.round(width * 3)}`;
  if (style === 'dotted') return `${Math.max(1.5, Math.round(width * 1.1 * 10) / 10)} ${Math.round(width * 2.8)}`;
  return undefined;
}

export interface SnapRect {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SnapGuide {
  orientation: 'vertical' | 'horizontal';
  pos: number;
  start: number;
  end: number;
}

/** Computes closest vertical/horizontal alignment guides and snapped position for a dragged node. */
export function computeSnapGuides(
  moving: SnapRect,
  others: readonly SnapRect[],
  threshold = 6,
): { x: number; y: number; guides: SnapGuide[] } {
  const mLeft = moving.x, mCenterX = moving.x + moving.width / 2, mRight = moving.x + moving.width;
  const mTop = moving.y, mCenterY = moving.y + moving.height / 2, mBottom = moving.y + moving.height;

  let bestDx = threshold + 1;
  let snapX = moving.x;
  let vGuide: SnapGuide | null = null;

  let bestDy = threshold + 1;
  let snapY = moving.y;
  let hGuide: SnapGuide | null = null;

  for (const other of others) {
    if (other.id === moving.id) continue;
    const oLeft = other.x, oCenterX = other.x + other.width / 2, oRight = other.x + other.width;
    const oTop = other.y, oCenterY = other.y + other.height / 2, oBottom = other.y + other.height;

    const xPairs: Array<[number, number]> = [
      [mLeft, oLeft], [mLeft, oRight],
      [mCenterX, oCenterX],
      [mRight, oLeft], [mRight, oRight],
    ];
    for (const [mVal, oVal] of xPairs) {
      const dist = Math.abs(mVal - oVal);
      if (dist <= threshold && dist < bestDx) {
        bestDx = dist;
        snapX = moving.x + (oVal - mVal);
        vGuide = {
          orientation: 'vertical',
          pos: oVal,
          start: Math.min(mTop, oTop) - 18,
          end: Math.max(mBottom, oBottom) + 18,
        };
      }
    }

    const yPairs: Array<[number, number]> = [
      [mTop, oTop], [mTop, oBottom],
      [mCenterY, oCenterY],
      [mBottom, oTop], [mBottom, oBottom],
    ];
    for (const [mVal, oVal] of yPairs) {
      const dist = Math.abs(mVal - oVal);
      if (dist <= threshold && dist < bestDy) {
        bestDy = dist;
        snapY = moving.y + (oVal - mVal);
        hGuide = {
          orientation: 'horizontal',
          pos: oVal,
          start: Math.min(mLeft, oLeft) - 18,
          end: Math.max(mRight, oRight) + 18,
        };
      }
    }
  }

  const guides: SnapGuide[] = [];
  if (vGuide) guides.push(vGuide);
  if (hGuide) guides.push(hGuide);
  return { x: Math.round(snapX), y: Math.round(snapY), guides };
}

/** Reorders an item within its stacking tier (sections stay behind cards/text). */
export function reorderPlacement(items: readonly Placement[], id: string, action: LayerAction): Placement[] {
  const target = items.find(item => item.id === id);
  if (!target) return [...items];
  const isSection = target.kind === 'section';
  const sameTier = items.filter(item => (item.kind === 'section') === isSection);
  const otherTier = items.filter(item => (item.kind === 'section') !== isSection);
  const idx = sameTier.findIndex(item => item.id === id);
  if (idx < 0) return [...items];

  const reordered = [...sameTier];
  const [moved] = reordered.splice(idx, 1);
  if (action === 'back') reordered.unshift(moved);
  else if (action === 'front') reordered.push(moved);
  else if (action === 'backward') reordered.splice(Math.max(0, idx - 1), 0, moved);
  else reordered.splice(Math.min(reordered.length, idx + 1), 0, moved);

  return isSection ? [...reordered, ...otherTier] : [...otherTier, ...reordered];
}

/** Aligns selected items along the chosen axis. */
export function alignPlacements(items: readonly Placement[], ids: readonly string[], mode: AlignMode): Placement[] {
  const chosen = items.filter(item => ids.includes(item.id));
  if (chosen.length < 2) return [...items];
  const minX = Math.min(...chosen.map(item => item.x));
  const maxX = Math.max(...chosen.map(item => item.x + item.width));
  const midX = (minX + maxX) / 2;
  const minY = Math.min(...chosen.map(item => item.y));
  const maxY = Math.max(...chosen.map(item => item.y + item.height));
  const midY = (minY + maxY) / 2;
  const idSet = new Set(ids);

  return items.map(item => {
    if (!idSet.has(item.id)) return item;
    if (mode === 'left') return { ...item, x: Math.round(minX) };
    if (mode === 'right') return { ...item, x: Math.round(maxX - item.width) };
    if (mode === 'centerX') return { ...item, x: Math.round(midX - item.width / 2) };
    if (mode === 'top') return { ...item, y: Math.round(minY) };
    if (mode === 'bottom') return { ...item, y: Math.round(maxY - item.height) };
    return { ...item, y: Math.round(midY - item.height / 2) };
  });
}
