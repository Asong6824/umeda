import { quickAnchorWorldPoint, resizeHandlePoint, type WhiteboardEngine } from './engine';
import { routeConnectPreview, sideAnchorPoint } from './routing';
import {
  nodeRect,
  type Point,
  type Rect,
  type ResizeHandle,
  type RoutedEdge,
  type SceneNode,
  type Side,
  type Viewport,
} from './types';
import { getVisibleWorldRect, worldToScreen } from './viewport';

export interface ResolvedPalette {
  bg: string;
  surface: string;
  panel: string;
  line: string;
  lineStrong: string;
  dot: string;
  text: string;
  text2: string;
  muted: string;
  accent: string;
  accentSoft: string;
  colors: Record<string, string>;
}

const CORNER_HANDLES: readonly ResizeHandle[] = ['nw', 'ne', 'se', 'sw'];

function drawCornerSquareHandle(ctx: CanvasRenderingContext2D, x: number, y: number, palette: ResolvedPalette): void {
  const size = 8;
  const half = size / 2;
  ctx.save();
  ctx.fillStyle = palette.surface;
  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 1.5;
  traceRoundedRect(ctx, x - half, y - half, size, size, 1.8);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawDirectionalArrowGlyph(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  side: Side,
  color: string,
): void {
  ctx.save();
  ctx.translate(x, y);
  const angle = side === 'right' ? 0 : side === 'bottom' ? Math.PI / 2 : side === 'left' ? Math.PI : -Math.PI / 2;
  ctx.rotate(angle);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.65;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-3.4, 0);
  ctx.lineTo(3.4, 0);
  ctx.moveTo(0.8, -2.8);
  ctx.lineTo(3.6, 0);
  ctx.lineTo(0.8, 2.8);
  ctx.stroke();
  ctx.restore();
}

function traceNodeScreenContour(ctx: CanvasRenderingContext2D, vp: Viewport, node: SceneNode): void {
  const r = nodeRect(node);
  const tl = worldToScreen(vp, r.x, r.y);
  const w = r.width * vp.zoom;
  const h = r.height * vp.zoom;
  if (node.kind === 'shape' && node.shapeKind === 'diamond') {
    ctx.beginPath();
    ctx.moveTo(tl.x + w / 2, tl.y);
    ctx.lineTo(tl.x + w, tl.y + h / 2);
    ctx.lineTo(tl.x + w / 2, tl.y + h);
    ctx.lineTo(tl.x, tl.y + h / 2);
    ctx.closePath();
  } else if (node.kind === 'shape' && node.shapeKind === 'ellipse') {
    ctx.beginPath();
    ctx.ellipse(tl.x + w / 2, tl.y + h / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
  } else {
    const rad = node.kind === 'section' ? 16 * vp.zoom : node.kind === 'card' ? 12 * vp.zoom : 10 * vp.zoom;
    traceRoundedRect(ctx, tl.x, tl.y, w, h, Math.min(rad, w / 2, h / 2));
  }
}

/**
 * Feishu-style connector port overlay:
 * - Highlights the node contour in accent color
 * - Shows 4 hollow white midpoint circles with soft accent borders
 * - Highlights the snapped midpoint as a solid accent circle with a crisp white outer halo,
 *   or slides a bold accent-bordered hollow circle along the border when attaching off-center.
 */
function drawNodeConnectPorts(
  ctx: CanvasRenderingContext2D,
  vp: Viewport,
  node: SceneNode,
  active: { side: Side; snappedMidpoint: boolean; point: Point },
  palette: ResolvedPalette,
): void {
  const r = nodeRect(node);
  ctx.save();
  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 1.5;
  traceNodeScreenContour(ctx, vp, node);
  ctx.stroke();
  ctx.restore();

  // 4 cardinal edge midpoints as hollow circles (white fill + soft accent stroke).
  for (const side of SIDES) {
    if (active.snappedMidpoint && active.side === side) continue;
    const mp = sideAnchorPoint(r, side, 0.5);
    const sp = worldToScreen(vp, mp.x, mp.y);
    ctx.save();
    ctx.beginPath();
    ctx.arc(sp.x, sp.y, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = palette.surface;
    ctx.fill();
    ctx.globalAlpha = 0.62;
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();
  }

  // Active / snapped port highlight.
  const ap = worldToScreen(vp, active.point.x, active.point.y);
  ctx.save();
  if (active.snappedMidpoint) {
    // Solid accent fill with crisp white outer halo (stands out cleanly over the node contour).
    ctx.beginPath();
    ctx.arc(ap.x, ap.y, 5.2, 0, Math.PI * 2);
    ctx.fillStyle = palette.accent;
    ctx.fill();
    ctx.strokeStyle = palette.surface;
    ctx.lineWidth = 2;
    ctx.stroke();
  } else {
    // Off-center border attachment: bold accent-ringed hollow circle sliding along the edge.
    ctx.beginPath();
    ctx.arc(ap.x, ap.y, 4.8, 0, Math.PI * 2);
    ctx.fillStyle = palette.surface;
    ctx.fill();
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 1.85;
    ctx.stroke();
  }
  ctx.restore();
}
const SIDES: readonly Side[] = ['top', 'right', 'bottom', 'left'];

export function resolvePaletteFromElement(el: Element | null): ResolvedPalette {
  const cs = el && typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
  const read = (name: string, fallback: string) => {
    const val = cs?.getPropertyValue(name).trim();
    return val || fallback;
  };
  const clay = read('--w-clay', '#B4502C');
  const brown = read('--w-cat-brown', '#693D2D');
  const amber = read('--w-cat-amber', '#7E5B34');
  const moss = read('--w-cat-moss', '#5C6947');
  const inkGreen = read('--w-cat-ink-green', '#3D503D');
  const teal = read('--w-cat-teal', '#33514D');
  const blue = read('--w-cat-blue', '#4A6586');
  const lotus = read('--w-cat-lotus', '#7F536C');
  const rose = read('--w-cat-rose', '#895059');

  return {
    bg: read('--w-bg', '#f8f8f6'),
    surface: read('--w-surface', '#ffffff'),
    panel: read('--w-panel', '#f3f3f0'),
    line: read('--w-line', '#d7d7d4'),
    lineStrong: read('--w-line-strong', '#b8b8b3'),
    dot: read('--w-dot', '#d0d0cb'),
    text: read('--w-text', '#262626'),
    text2: read('--w-text-2', '#525252'),
    muted: read('--w-muted', '#737373'),
    accent: clay,
    accentSoft: read('--w-clay-soft', 'rgba(180, 80, 44, 0.12)'),
    colors: {
      '1': clay,
      '2': amber,
      '3': amber,
      '4': moss,
      '5': blue,
      '6': lotus,
      brown,
      'ink-green': inkGreen,
      teal,
      rose,
    },
  };
}

function colorForId(palette: ResolvedPalette, colorId: string | undefined): string | undefined {
  return colorId ? palette.colors[colorId] : undefined;
}

function setDash(ctx: CanvasRenderingContext2D, style: 'solid' | 'dashed' | 'dotted', width: number): void {
  if (style === 'dashed') ctx.setLineDash([Math.max(5, width * 4), Math.max(4, width * 2.6)]);
  else if (style === 'dotted') ctx.setLineDash([Math.max(1.5, width * 1.1), Math.max(3, width * 2.6)]);
  else ctx.setLineDash([]);
}

function traceRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function traceRoundedPolyline(ctx: CanvasRenderingContext2D, pts: readonly Point[], radius = 10): void {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 2) {
    ctx.lineTo(pts[1].x, pts[1].y);
    return;
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1], cur = pts[i], next = pts[i + 1];
    const d1 = Math.hypot(cur.x - prev.x, cur.y - prev.y);
    const d2 = Math.hypot(next.x - cur.x, next.y - cur.y);
    const r = Math.min(radius, d1 / 2, d2 / 2);
    if (r < 0.5) {
      ctx.lineTo(cur.x, cur.y);
    } else {
      ctx.arcTo(cur.x, cur.y, next.x, next.y, r);
    }
  }
  const last = pts.at(-1)!;
  ctx.lineTo(last.x, last.y);
}

function drawArrowHead(ctx: CanvasRenderingContext2D, tip: Point, angle: number, size: number, color: string): void {
  ctx.save();
  ctx.translate(tip.x, tip.y);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-size, -size * 0.48);
  ctx.lineTo(-size * 0.78, 0);
  ctx.lineTo(-size, size * 0.48);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

function drawSmoothStroke(ctx: CanvasRenderingContext2D, pts: readonly Point[], offsetX = 0, offsetY = 0): void {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x + offsetX, pts[0].y + offsetY);
  for (let i = 1; i < pts.length - 1; i++) {
    const midX = (pts[i].x + pts[i + 1].x) / 2 + offsetX;
    const midY = (pts[i].y + pts[i + 1].y) / 2 + offsetY;
    ctx.quadraticCurveTo(pts[i].x + offsetX, pts[i].y + offsetY, midX, midY);
  }
  const last = pts.at(-1)!;
  ctx.lineTo(last.x + offsetX, last.y + offsetY);
  ctx.stroke();
}

function drawShapeNode(
  ctx: CanvasRenderingContext2D,
  node: SceneNode,
  palette: ResolvedPalette,
  isEditing: boolean,
): void {
  const { x, y, width, height } = node;
  const accent = colorForId(palette, node.style.color);
  ctx.save();
  ctx.globalAlpha = node.style.opacity / 100;

  // Fill with subtle tint over surface.
  const shapeKind = node.shapeKind ?? 'rect';
  if (shapeKind === 'diamond') {
    ctx.beginPath();
    ctx.moveTo(x + width / 2, y);
    ctx.lineTo(x + width, y + height / 2);
    ctx.lineTo(x + width / 2, y + height);
    ctx.lineTo(x, y + height / 2);
    ctx.closePath();
  } else if (shapeKind === 'ellipse') {
    ctx.beginPath();
    ctx.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
  } else {
    traceRoundedRect(ctx, x, y, width, height, 10);
  }

  ctx.fillStyle = palette.surface;
  ctx.fill();
  if (accent) {
    ctx.save();
    ctx.globalAlpha = (node.style.opacity / 100) * 0.13;
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.restore();
  }

  ctx.lineWidth = Math.max(1.5, node.style.strokeWidth);
  ctx.strokeStyle = accent ?? palette.text2;
  setDash(ctx, node.style.strokeStyle, ctx.lineWidth);
  ctx.stroke();
  ctx.setLineDash([]);

  // Render centered wrapped text directly on Canvas when not in DOM edit mode.
  if (!isEditing && node.text?.trim()) {
    ctx.fillStyle = palette.text;
    ctx.font = '500 13.5px -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const maxW = Math.max(36, width - (shapeKind === 'diamond' ? 44 : 24));
    const lines = wrapCanvasText(ctx, node.text.trim(), maxW, 4);
    const lineH = 19;
    const startY = y + height / 2 - ((lines.length - 1) * lineH) / 2;
    lines.forEach((line, i) => {
      ctx.fillText(line, x + width / 2, startY + i * lineH, maxW);
    });
  }
  ctx.restore();
}

function wrapCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];
  for (const para of paragraphs) {
    let cur = '';
    for (const ch of para) {
      const test = cur + ch;
      if (ctx.measureText(test).width > maxWidth && cur) {
        lines.push(cur);
        cur = ch;
        if (lines.length >= maxLines) return lines;
      } else {
        cur = test;
      }
    }
    if (cur || para === '') lines.push(cur);
    if (lines.length >= maxLines) return lines.slice(0, maxLines);
  }
  return lines.slice(0, maxLines);
}

function drawRoutedEdge(
  ctx: CanvasRenderingContext2D,
  routed: RoutedEdge,
  palette: ResolvedPalette,
  selected: boolean,
  hovered: boolean,
): void {
  const { edge } = routed;
  const stroke = colorForId(palette, edge.style.color) ?? (selected || hovered ? palette.accent : palette.text2);
  const width = edge.style.strokeWidth + (selected ? 0.8 : hovered ? 0.4 : 0);

  ctx.save();
  ctx.globalAlpha = edge.style.opacity / 100;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  setDash(ctx, edge.style.strokeStyle, width);

  // Clip out the edge label pill so the stroke never crosses text.
  if (edge.label) {
    const approxW = Math.max(36, edge.label.length * 10 + 18);
    const approxH = 22;
    ctx.beginPath();
    ctx.rect(-1e6, -1e6, 2e6, 2e6);
    ctx.rect(
      routed.labelPoint.x - approxW / 2,
      routed.labelPoint.y - approxH / 2,
      approxW,
      approxH,
    );
    ctx.clip('evenodd');
  }

  if (routed.isBezier && routed.points.length === 4) {
    const [p0, p1, p2, p3] = routed.points;
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
    ctx.stroke();
  } else {
    traceRoundedPolyline(ctx, routed.points, 12);
    ctx.stroke();
  }

  ctx.restore();

  ctx.save();
  ctx.globalAlpha = edge.style.opacity / 100;
  const arrowSize = Math.max(9, width * 4.5);
  if (edge.style.fromEnd === 'arrow') {
    drawArrowHead(ctx, routed.start, routed.startAngle, arrowSize, stroke);
  }
  if (edge.style.toEnd === 'arrow') {
    drawArrowHead(ctx, routed.end, routed.endAngle, arrowSize, stroke);
  }
  ctx.restore();
}

export function renderBaseCanvas(
  canvas: HTMLCanvasElement,
  engine: WhiteboardEngine,
  palette: ResolvedPalette,
  options: { showGrid: boolean },
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const { width: viewW, height: viewH } = engine.getViewSize();
  const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
  const targetW = Math.max(1, Math.round(viewW * dpr));
  const targetH = Math.max(1, Math.round(viewH * dpr));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, viewW, viewH);

  const vp = engine.getViewport();

  // 1. Optional dot grid in screen space (aligned to world 24px step).
  if (options.showGrid && vp.zoom >= 0.3) {
    const step = 24 * vp.zoom;
    const startX = ((vp.x % step) + step) % step;
    const startY = ((vp.y % step) + step) % step;
    const dotR = Math.max(0.8, Math.min(1.5, vp.zoom * 1.1));
    ctx.fillStyle = palette.dot;
    ctx.beginPath();
    for (let x = startX; x <= viewW; x += step) {
      for (let y = startY; y <= viewH; y += step) {
        ctx.moveTo(x + dotR, y);
        ctx.arc(x, y, dotR, 0, Math.PI * 2);
      }
    }
    ctx.fill();
  }

  // World-space pass.
  ctx.save();
  ctx.translate(vp.x, vp.y);
  ctx.scale(vp.zoom, vp.zoom);

  const visibleArea = getVisibleWorldRect(vp, viewW, viewH, 160);
  const visibleIds = new Set(engine.spatial.queryRect(visibleArea));
  const nodes = engine.getNodes();
  const dropSectionId = engine.getHoveredSectionDropId();
  const editingId = engine.getEditingNodeId();

  // 2. Section backgrounds.
  for (const node of nodes) {
    if (node.kind !== 'section' || !visibleIds.has(node.id)) continue;
    const accent = colorForId(palette, node.style.color);
    const isDropTarget = dropSectionId === node.id;
    ctx.save();
    ctx.globalAlpha = node.style.opacity / 100;
    traceRoundedRect(ctx, node.x, node.y, node.width, node.height, 16);
    ctx.fillStyle = accent ?? palette.panel;
    ctx.globalAlpha = (node.style.opacity / 100) * (accent ? 0.09 : 0.48);
    ctx.fill();
    ctx.globalAlpha = node.style.opacity / 100;
    ctx.lineWidth = isDropTarget ? 2 : Math.max(1, node.style.strokeWidth);
    ctx.strokeStyle = isDropTarget ? palette.accent : (accent ?? palette.line);
    setDash(ctx, node.style.strokeStyle, ctx.lineWidth);
    ctx.stroke();
    ctx.restore();
  }

  // 3. All routed edges (hide the old copy of an edge while its endpoint is actively being reconnected).
  const selectedEdgeId = engine.getSelectedEdgeId();
  const hoveredEdgeId = engine.getHoveredEdgeId();
  const reconnectingEdgeId = engine.getConnectDraft()?.reconnectEdgeId;
  for (const [edgeId, routed] of engine.getRoutedEdges()) {
    if (edgeId === reconnectingEdgeId) continue;
    drawRoutedEdge(ctx, routed, palette, edgeId === selectedEdgeId, edgeId === hoveredEdgeId);
  }

  // 4. Light shapes (rect / diamond / ellipse).
  for (const node of nodes) {
    if (node.kind !== 'shape' || !visibleIds.has(node.id)) continue;
    drawShapeNode(ctx, node, palette, node.id === editingId);
  }

  // 5. Committed freehand pen strokes.
  for (const node of nodes) {
    if (node.kind !== 'pen' || !node.points || !visibleIds.has(node.id)) continue;
    ctx.save();
    ctx.globalAlpha = node.style.opacity / 100;
    ctx.strokeStyle = colorForId(palette, node.style.color) ?? palette.text;
    ctx.lineWidth = Math.max(1.5, node.style.strokeWidth);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    drawSmoothStroke(ctx, node.points, node.x, node.y);
    ctx.restore();
  }

  // 6. Live pen stroke draft.
  const penDraft = engine.getPenDraft();
  if (penDraft && penDraft.points.length >= 2) {
    ctx.save();
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = penDraft.strokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    drawSmoothStroke(ctx, penDraft.points);
    ctx.restore();
  }

  ctx.restore();
}

export function renderAuxCanvas(
  canvas: HTMLCanvasElement,
  engine: WhiteboardEngine,
  palette: ResolvedPalette,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const { width: viewW, height: viewH } = engine.getViewSize();
  const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
  const targetW = Math.max(1, Math.round(viewW * dpr));
  const targetH = Math.max(1, Math.round(viewH * dpr));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, viewW, viewH);

  const vp = engine.getViewport();
  const selectedIds = engine.getSelectedNodeIds();
  const editingId = engine.getEditingNodeId();
  const interacting = engine.isInteracting();

  // 0. Subtle hover contour on unselected node in Select mode (quiet — no stray quick dots).
  if (!interacting && engine.getToolMode() === 'select') {
    const hoveredId = engine.getHoveredNodeId();
    if (hoveredId && hoveredId !== editingId && !selectedIds.has(hoveredId)) {
      const hoveredNode = engine.getNode(hoveredId);
      if (hoveredNode && hoveredNode.kind !== 'section' && hoveredNode.kind !== 'pen') {
        ctx.save();
        ctx.strokeStyle = palette.accent;
        ctx.globalAlpha = 0.48;
        ctx.lineWidth = 1.25;
        traceNodeScreenContour(ctx, vp, hoveredNode);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  // 1. Selection boxes & unified multi-select bounding box (drawn crisp in screen px).
  if (selectedIds.size > 0) {
    for (const id of selectedIds) {
      const node = engine.getNode(id);
      if (!node) continue;
      const r = nodeRect(node);
      const tl = worldToScreen(vp, r.x, r.y);
      const w = r.width * vp.zoom;
      const h = r.height * vp.zoom;
      ctx.save();
      ctx.strokeStyle = palette.accent;
      ctx.lineWidth = selectedIds.size === 1 ? 1.5 : 1.15;
      ctx.strokeRect(tl.x - 0.5, tl.y - 0.5, w + 1, h + 1);
      ctx.restore();
    }

    if (selectedIds.size > 1) {
      const groupBox = engine.getSelectionBounds();
      if (groupBox) {
        const tl = worldToScreen(vp, groupBox.x, groupBox.y);
        const w = groupBox.width * vp.zoom;
        const h = groupBox.height * vp.zoom;
        ctx.save();
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([5, 4]);
        ctx.strokeRect(tl.x - 4, tl.y - 4, w + 8, h + 8);
        ctx.restore();

        const hasResizable = [...selectedIds].some(id => {
          const n = engine.getNode(id);
          return !!n && !n.locked && n.kind !== 'pen';
        });
        if (hasResizable && !editingId) {
          const corners: Point[] = [
            { x: tl.x - 4, y: tl.y - 4 },
            { x: tl.x + w + 4, y: tl.y - 4 },
            { x: tl.x + w + 4, y: tl.y + h + 4 },
            { x: tl.x - 4, y: tl.y + h + 4 },
          ];
          for (const sp of corners) drawCornerSquareHandle(ctx, sp.x, sp.y, palette);
        }
      }
    } else if (!editingId) {
      // Single-selected unlocked node: 4 crisp hollow square corner handles (sides stay edge-draggable).
      const [selId] = selectedIds;
      const node = engine.getNode(selId);
      if (node && !node.locked && node.kind !== 'pen') {
        const r = nodeRect(node);
        for (const handle of CORNER_HANDLES) {
          const hp = resizeHandlePoint(r, handle);
          const sp = worldToScreen(vp, hp.x, hp.y);
          drawCornerSquareHandle(ctx, sp.x, sp.y, palette);
        }
      }
    }
  }

  // 2. Feishu-style Quick-Create Anchors on single-selected connectable node only:
  //    solid soft-tinted circles at rest, expanded solid circle with outward arrow on hover.
  if (!interacting && engine.getToolMode() === 'select' && selectedIds.size === 1) {
    const [selId] = selectedIds;
    const ghost = engine.getQuickGhost();
    const node = selId !== editingId ? engine.getNode(selId) : undefined;
    if (node && node.kind !== 'section' && node.kind !== 'pen') {
      const r = nodeRect(node);
      for (const side of SIDES) {
        const wp = quickAnchorWorldPoint(r, side, vp.zoom);
        const sp = worldToScreen(vp, wp.x, wp.y);
        const active = ghost?.sourceId === selId && ghost.side === side;
        const rad = active ? 9.5 : 4.8;
        ctx.save();
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, rad, 0, Math.PI * 2);
        ctx.fillStyle = palette.accent;
        ctx.globalAlpha = active ? 1 : 0.45;
        ctx.fill();
        if (active) {
          drawDirectionalArrowGlyph(ctx, sp.x, sp.y, side, palette.surface);
        }
        ctx.restore();
      }
    }

    // Quick-create hover ghost preview (shows where the next node + connector will land).
    if (ghost) {
      const tl = worldToScreen(vp, ghost.rect.x, ghost.rect.y);
      const w = ghost.rect.width * vp.zoom;
      const h = ghost.rect.height * vp.zoom;
      const fp = worldToScreen(vp, ghost.fromPoint.x, ghost.fromPoint.y);
      const tp = worldToScreen(vp, ghost.toPoint.x, ghost.toPoint.y);

      ctx.save();
      ctx.globalAlpha = 0.55;
      ctx.strokeStyle = palette.muted;
      ctx.fillStyle = palette.accentSoft;
      ctx.lineWidth = 1.4;
      traceRoundedRect(ctx, tl.x, tl.y, w, h, 10 * vp.zoom);
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(fp.x, fp.y);
      ctx.lineTo(tp.x, tp.y);
      ctx.stroke();
      drawArrowHead(ctx, tp, Math.atan2(tp.y - fp.y, tp.x - fp.x), 8, palette.muted);
      ctx.restore();
    }
  }

  // 2.5. Connect-tool idle hover ports (4 hollow midpoint circles + snapped solid highlight / sliding border port).
  if (!interacting) {
    const hoverPort = engine.getConnectHoverPort();
    if (hoverPort) {
      const targetNode = engine.getNode(hoverPort.nodeId);
      if (targetNode) {
        drawNodeConnectPorts(ctx, vp, targetNode, hoverPort, palette);
      }
    }
  }

  // 3. Reconnect endpoints + Feishu-style draggable path control handles on selected edge.
  const selectedEdgeId = engine.getSelectedEdgeId();
  if (selectedEdgeId && (!interacting || !engine.getConnectDraft())) {
    const routed = engine.getRoutedEdges().get(selectedEdgeId);
    if (routed) {
      const hoveredHandle = engine.getHoveredEdgeHandle();

      // Interior segment pill handles & curve/waypoint dots.
      for (const handle of routed.handles) {
        const sp = worldToScreen(vp, handle.point.x, handle.point.y);
        const isHovered = hoveredHandle?.edgeId === selectedEdgeId
          && hoveredHandle.kind === handle.kind
          && hoveredHandle.index === handle.index;

        ctx.save();
        if (handle.kind === 'segment' && handle.orientation !== 'free') {
          // Feishu-style rounded capsule along the segment direction (horizontal or vertical).
          const pillLong = isHovered ? 16 : 13;
          const pillShort = isHovered ? 6 : 4.8;
          const pw = handle.orientation === 'horizontal' ? pillLong : pillShort;
          const ph = handle.orientation === 'horizontal' ? pillShort : pillLong;
          traceRoundedRect(ctx, sp.x - pw / 2, sp.y - ph / 2, pw, ph, Math.min(pw, ph) / 2);
          ctx.lineWidth = 3;
          ctx.strokeStyle = palette.surface;
          ctx.stroke();
          ctx.fillStyle = palette.accent;
          ctx.fill();
        } else {
          // Draggable curve midpoint or polyline bend handle.
          const isSubtleSplit = handle.kind === 'segment' && handle.orientation === 'free' && (routed.edge.waypoints?.length ?? 0) > 0;
          const rad = isHovered ? 6 : isSubtleSplit ? 4 : 5;
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, rad, 0, Math.PI * 2);
          ctx.fillStyle = isSubtleSplit && !isHovered ? palette.surface : palette.accent;
          ctx.strokeStyle = isSubtleSplit && !isHovered ? palette.accent : palette.surface;
          ctx.lineWidth = 2;
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }

      // Endpoint reconnect circles (white fill + accent ring).
      for (const pt of [routed.start, routed.end]) {
        const sp = worldToScreen(vp, pt.x, pt.y);
        ctx.save();
        ctx.fillStyle = palette.surface;
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  // 4. Live connecting / reconnecting draft line (real routed path + Feishu target port highlight).
  const connect = engine.getConnectDraft();
  if (connect) {
    const sourceNode = engine.getNode(connect.sourceId);
    const targetNode = connect.targetId ? engine.getNode(connect.targetId) : undefined;
    const fromRect = sourceNode ? nodeRect(sourceNode) : { x: connect.fromPoint.x - 1, y: connect.fromPoint.y - 1, width: 2, height: 2 };
    const toWorld = connect.snappedPoint ?? connect.currentPoint;
    const toRect = targetNode ? nodeRect(targetNode) : undefined;
    const edgeType = connect.edgeStyle?.edgeType ?? 'step';
    const previewColor = colorForId(palette, connect.edgeStyle?.color) ?? palette.text;
    const lineW = connect.edgeStyle?.strokeWidth ?? 1.8;

    const obstacles = engine.getNodes()
      .filter(n => n.kind !== 'section' && n.kind !== 'pen' && n.id !== connect.sourceId && n.id !== connect.targetId)
      .map(nodeRect);

    const routedPreview = routeConnectPreview({
      fromPoint: connect.fromPoint,
      fromSide: connect.sourceSide,
      fromRect,
      toPoint: toWorld,
      toSide: connect.targetSide,
      toRect,
      edgeType,
      obstacles,
    });

    const screenPts = routedPreview.points.map(p => worldToScreen(vp, p.x, p.y));
    ctx.save();
    ctx.strokeStyle = previewColor;
    ctx.lineWidth = Math.max(1.5, lineW * vp.zoom);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (connect.edgeStyle) setDash(ctx, connect.edgeStyle.strokeStyle, ctx.lineWidth);
    if (routedPreview.isBezier && screenPts.length === 4) {
      const [p0, p1, p2, p3] = screenPts;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
      ctx.stroke();
    } else {
      traceRoundedPolyline(ctx, screenPts, 12 * vp.zoom);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    const arrowSize = Math.max(9, ctx.lineWidth * 4.5);
    const isReconnectingFrom = connect.reconnectEnd === 'from';
    const showOriginArrow = isReconnectingFrom
      ? (connect.edgeStyle?.toEnd ?? 'arrow') === 'arrow'
      : (connect.edgeStyle?.fromEnd ?? 'none') === 'arrow';
    const showMovingArrow = isReconnectingFrom
      ? (connect.edgeStyle?.fromEnd ?? 'none') === 'arrow'
      : (connect.edgeStyle?.toEnd ?? 'arrow') === 'arrow';

    const fp = screenPts[0];
    const tp = screenPts.at(-1)!;
    if (showOriginArrow) drawArrowHead(ctx, fp, routedPreview.startAngle, arrowSize, previewColor);
    if (showMovingArrow) drawArrowHead(ctx, tp, routedPreview.endAngle, arrowSize, previewColor);
    ctx.restore();

    // Origin endpoint hollow circle (white fill + accent ring).
    ctx.save();
    ctx.beginPath();
    ctx.arc(fp.x, fp.y, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = palette.surface;
    ctx.fill();
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 1.65;
    ctx.stroke();
    ctx.restore();

    if (targetNode && connect.targetSide && connect.snappedPoint) {
      drawNodeConnectPorts(
        ctx,
        vp,
        targetNode,
        {
          side: connect.targetSide,
          snappedMidpoint: connect.targetSnappedMidpoint ?? true,
          point: connect.snappedPoint,
        },
        palette,
      );
    } else {
      // Moving free tip hollow circle.
      ctx.save();
      ctx.beginPath();
      ctx.arc(tp.x, tp.y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = palette.surface;
      ctx.fill();
      ctx.strokeStyle = palette.accent;
      ctx.lineWidth = 1.65;
      ctx.stroke();
      ctx.restore();
    }
  }

  // 5. Smart alignment guides.
  const snapGuides = engine.getSnapGuides();
  if (snapGuides.length > 0) {
    ctx.save();
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    for (const g of snapGuides) {
      ctx.beginPath();
      if (g.orientation === 'vertical') {
        const a = worldToScreen(vp, g.pos, g.start);
        const b = worldToScreen(vp, g.pos, g.end);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      } else {
        const a = worldToScreen(vp, g.start, g.pos);
        const b = worldToScreen(vp, g.end, g.pos);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  // 6. Equal-spacing distance guides with pixel gap badges.
  const distGuides = engine.getDistanceGuides();
  if (distGuides.length > 0) {
    ctx.save();
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 1.2;
    ctx.font = '600 10.5px ui-monospace, "SF Mono", Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (const dg of distGuides) {
      const a = dg.orientation === 'horizontal'
        ? worldToScreen(vp, dg.from, dg.cross)
        : worldToScreen(vp, dg.cross, dg.from);
      const b = dg.orientation === 'horizontal'
        ? worldToScreen(vp, dg.to, dg.cross)
        : worldToScreen(vp, dg.cross, dg.to);

      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      if (dg.orientation === 'horizontal') {
        ctx.moveTo(a.x, a.y - 4); ctx.lineTo(a.x, a.y + 4);
        ctx.moveTo(b.x, b.y - 4); ctx.lineTo(b.x, b.y + 4);
      } else {
        ctx.moveTo(a.x - 4, a.y); ctx.lineTo(a.x + 4, a.y);
        ctx.moveTo(b.x - 4, b.y); ctx.lineTo(b.x + 4, b.y);
      }
      ctx.stroke();

      const label = `${dg.gap}`;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const badgeW = Math.max(24, label.length * 7 + 10);
      const badgeH = 16;
      traceRoundedRect(ctx, mx - badgeW / 2, my - badgeH / 2, badgeW, badgeH, 4);
      ctx.fillStyle = palette.accent;
      ctx.fill();
      ctx.fillStyle = palette.surface;
      ctx.fillText(label, mx, my + 0.5);
    }
    ctx.restore();
  }

  // 7. Marquee selection rectangle.
  const marquee = engine.getMarqueeRect();
  if (marquee && (marquee.width > 2 || marquee.height > 2)) {
    const tl = worldToScreen(vp, marquee.x, marquee.y);
    const w = marquee.width * vp.zoom;
    const h = marquee.height * vp.zoom;
    ctx.save();
    ctx.fillStyle = palette.accentSoft;
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 1;
    ctx.fillRect(tl.x, tl.y, w, h);
    ctx.strokeRect(tl.x, tl.y, w, h);
    ctx.restore();
  }

  // 8. Live drag-to-create preview box + dimension badge (or cursor-following placement ghost).
  const boxDraft = engine.getBoxCreateDraft();
  const placementGhost = boxDraft ? null : engine.getPlacementPreview();
  const previewBox = boxDraft ?? placementGhost;
  if (previewBox) {
    const { rect, kind, shapeKind } = previewBox;
    const isGhost = !boxDraft;
    const tl = worldToScreen(vp, rect.x, rect.y);
    const w = rect.width * vp.zoom;
    const h = rect.height * vp.zoom;
    ctx.save();
    ctx.globalAlpha = isGhost ? 0.65 : 1;
    ctx.fillStyle = palette.accentSoft;
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = isGhost ? 1.35 : 1.6;
    ctx.setLineDash([5, 4]);
    if (kind === 'shape' && shapeKind === 'diamond') {
      ctx.beginPath();
      ctx.moveTo(tl.x + w / 2, tl.y);
      ctx.lineTo(tl.x + w, tl.y + h / 2);
      ctx.lineTo(tl.x + w / 2, tl.y + h);
      ctx.lineTo(tl.x, tl.y + h / 2);
      ctx.closePath();
    } else if (kind === 'shape' && shapeKind === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(tl.x + w / 2, tl.y + h / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
    } else {
      traceRoundedRect(ctx, tl.x, tl.y, Math.max(2, w), Math.max(2, h), kind === 'section' ? 16 * vp.zoom : 10 * vp.zoom);
    }
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);

    if (!isGhost) {
      const dimText = `${Math.round(rect.width)} × ${Math.round(rect.height)}`;
      ctx.font = '600 10.5px ui-monospace, "SF Mono", Menlo, monospace';
      const badgeW = Math.max(58, dimText.length * 6.8 + 12);
      const badgeH = 18;
      const bx = tl.x + w / 2 - badgeW / 2;
      const by = tl.y + h + 8;
      traceRoundedRect(ctx, bx, by, badgeW, badgeH, 5);
      ctx.fillStyle = palette.accent;
      ctx.fill();
      ctx.fillStyle = palette.surface;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(dimText, bx + badgeW / 2, by + badgeH / 2 + 0.5);
    }
    ctx.restore();
  }
}

export function drawRectOutline(ctx: CanvasRenderingContext2D, r: Rect): void {
  ctx.strokeRect(r.x, r.y, r.width, r.height);
}
