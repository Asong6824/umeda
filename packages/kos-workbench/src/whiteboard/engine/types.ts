import type { CardRef, CanvasPassthrough } from '../../cards/model';
import type { AlignMode, EdgeStyle, LayerAction, NodeStyle } from '../../ui/whiteboardStyle';

export type Side = 'top' | 'right' | 'bottom' | 'left';
export type ResizeHandle = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';
export type ShapeKind = 'rect' | 'diamond' | 'ellipse';
export type NodeKind = 'card' | 'text' | 'section' | 'sticky' | 'shape' | 'pen';
export type ToolMode = 'select' | 'hand' | 'connect' | 'text' | 'sticky' | 'shape' | 'pen' | 'section';
export type DistributeAxis = 'horizontal' | 'vertical';

export type { AlignMode, EdgeStyle, LayerAction, NodeStyle };

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export interface SceneNode {
  id: string;
  kind: NodeKind;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  card?: CardRef;
  text?: string;
  folded?: boolean;
  previewPage?: number;
  aiRequest?: string;
  shapeKind?: ShapeKind;
  /** Normalized freehand polyline points relative to (x, y) in world units. */
  points?: Point[];
  locked?: boolean;
  style: NodeStyle;
  /** Unmanaged JSON Canvas fields preserved losslessly across saves. */
  extra?: Record<string, unknown>;
}

export interface SceneEdge {
  id: string;
  from: string;
  to: string;
  fromSide?: Side;
  toSide?: Side;
  /** Normalized 0..1 anchor position along `fromSide` (undefined / 0.5 = cardinal midpoint). */
  fromAnchor?: number;
  /** Normalized 0..1 anchor position along `toSide` (undefined / 0.5 = cardinal midpoint). */
  toAnchor?: number;
  label?: string;
  /** User-edited interior polyline vertices (excluding start/end anchors) for step/straight edges. */
  waypoints?: Point[];
  /** User-edited midpoint bend offset for bezier edges. */
  curveOffset?: Point;
  style: EdgeStyle;
  extra?: Record<string, unknown>;
}

export interface SceneData {
  nodes: SceneNode[];
  edges: SceneEdge[];
  canvas?: CanvasPassthrough;
}

export interface SnapGuide {
  orientation: 'vertical' | 'horizontal';
  pos: number;
  start: number;
  end: number;
}

export interface DistanceGuide {
  orientation: 'horizontal' | 'vertical';
  from: number;
  to: number;
  cross: number;
  gap: number;
}

export interface EdgeControlHandle {
  kind: 'segment' | 'waypoint' | 'curve';
  /** Index of segment (p[index] -> p[index+1]) or interior waypoint index. */
  index: number;
  point: Point;
  orientation: 'horizontal' | 'vertical' | 'free';
}

export interface RoutedEdge {
  edge: SceneEdge;
  fromSide: Side;
  toSide: Side;
  start: Point;
  end: Point;
  /** Polyline vertices for straight/step, or [start, cp1, cp2, end] for bezier. */
  points: Point[];
  isBezier: boolean;
  labelPoint: Point;
  startAngle: number;
  endAngle: number;
  handles: EdgeControlHandle[];
}

export interface QuickGhost {
  sourceId: string;
  side: Side;
  rect: Rect;
  fromPoint: Point;
  toPoint: Point;
}

export interface ConnectHoverPort {
  nodeId: string;
  side: Side;
  /** Normalized 0..1 position along `side` (0.5 = exact midpoint). */
  ratio: number;
  /** True when snapped magnetically to one of the 4 edge midpoints. */
  snappedMidpoint: boolean;
  point: Point;
}

export interface ConnectDraft {
  sourceId: string;
  sourceSide: Side;
  sourceAnchor?: number;
  fromPoint: Point;
  currentPoint: Point;
  targetId?: string;
  targetSide?: Side;
  targetAnchor?: number;
  targetSnappedMidpoint?: boolean;
  snappedPoint?: Point;
  /** When reconnecting an existing edge, tracks its id, which end is moving, and its style. */
  reconnectEdgeId?: string;
  reconnectEnd?: 'from' | 'to';
  edgeStyle?: EdgeStyle;
}

export interface PenDraft {
  points: Point[];
  color?: string;
  strokeWidth: number;
}

export interface BoxCreateDraft {
  kind: 'text' | 'sticky' | 'shape' | 'section';
  shapeKind?: ShapeKind;
  rect: Rect;
}

export type HitTarget =
  | { kind: 'resize'; nodeId: string; handle: ResizeHandle }
  | { kind: 'resize-group'; handle: ResizeHandle }
  | { kind: 'quick-anchor'; nodeId: string; side: Side }
  | { kind: 'edge-end'; edgeId: string; end: 'from' | 'to' }
  | { kind: 'edge-handle'; edgeId: string; handle: EdgeControlHandle }
  | { kind: 'edge'; edgeId: string }
  | { kind: 'node'; nodeId: string }
  | { kind: 'section'; nodeId: string }
  | { kind: 'pane' };

export interface QuickDropPrompt {
  sourceId: string;
  sourceSide: Side;
  worldPos: Point;
  screenPos: Point;
}

export interface EngineUiSnapshot {
  version: number;
  nodes: readonly SceneNode[];
  edges: readonly SceneEdge[];
  selectedNodeIds: readonly string[];
  selectedEdgeId: string | null;
  hoveredNodeId: string | null;
  editingNodeId: string | null;
  editingEdgeId: string | null;
  toolMode: ToolMode;
  activeShapeKind: ShapeKind;
  spacePan: boolean;
  viewport: Viewport;
  interacting: boolean;
  canUndo: boolean;
  canRedo: boolean;
  quickDrop: QuickDropPrompt | null;
}

export function nodeVisualHeight(node: Pick<SceneNode, 'height' | 'folded' | 'kind'>): number {
  return node.kind === 'card' && node.folded ? 72 : node.height;
}

export function nodeRect(node: Pick<SceneNode, 'x' | 'y' | 'width' | 'height' | 'folded' | 'kind'>): Rect {
  return { x: node.x, y: node.y, width: node.width, height: nodeVisualHeight(node) };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y;
}

export function pointInRect(px: number, py: number, r: Rect, pad = 0): boolean {
  return px >= r.x - pad && px <= r.x + r.width + pad && py >= r.y - pad && py <= r.y + r.height + pad;
}

export function oppositeSide(side?: Side): Side | undefined {
  if (side === 'left') return 'right';
  if (side === 'right') return 'left';
  if (side === 'top') return 'bottom';
  if (side === 'bottom') return 'top';
  return undefined;
}
