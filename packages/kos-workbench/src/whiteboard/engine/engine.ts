import type { CanvasPassthrough, CardRef, Whiteboard } from '../../cards/model';
import { readEdgeStyle, readNodeStyle } from '../../ui/whiteboardStyle';
import { alignSceneNodes, computeSnapAndDistanceGuides, distributeSceneNodes } from './align';
import { boardToScene, sceneToBoard } from './codec';
import { cloneSceneSnapshot, HistoryStack, type SceneSnapshot } from './commands';
import {
  computeBezierCurveOffset,
  dragStepSegment,
  hitTestRoutedEdge,
  projectPointToNodePort,
  routeEdge,
  sideAnchorPoint,
} from './routing';
import { SpatialIndex } from './spatial';
import {
  nodeRect,
  nodeVisualHeight,
  oppositeSide,
  pointInRect,
  rectsIntersect,
  type AlignMode,
  type BoxCreateDraft,
  type ConnectDraft,
  type ConnectHoverPort,
  type DistanceGuide,
  type DistributeAxis,
  type EdgeControlHandle,
  type EdgeStyle,
  type EngineUiSnapshot,
  type HitTarget,
  type LayerAction,
  type NodeKind,
  type NodeStyle,
  type PenDraft,
  type Point,
  type QuickDropPrompt,
  type QuickGhost,
  type Rect,
  type ResizeHandle,
  type RoutedEdge,
  type SceneEdge,
  type SceneNode,
  type ShapeKind,
  type Side,
  type SnapGuide,
  type ToolMode,
  type Viewport,
} from './types';
import {
  clampZoom,
  computeCenterViewport,
  computeFitViewport,
  getVisibleWorldRect,
  MAX_ZOOM,
  MIN_FIT_ZOOM,
  MIN_ZOOM,
  screenToWorld,
  worldToScreen,
  zoomAroundScreenPoint,
} from './viewport';

export interface EngineCommitEvent {
  board: Whiteboard;
  reason: string;
}

export interface EngineOptions {
  generateId?: () => string;
  onCommit?: (event: EngineCommitEvent) => void;
}

type ActiveGesture =
  | { kind: 'none' }
  | { kind: 'pan'; startScreen: Point; startVp: Viewport }
  | { kind: 'marquee'; startWorld: Point; currentWorld: Point; additive: boolean; initialSelection: Set<string> }
  | {
      kind: 'dragNodes';
      startWorld: Point;
      startScreen: Point;
      moved: boolean;
      altDuplicate: boolean;
      dragIds: string[];
      origins: Map<string, Point>;
      bboxOrigin: Rect;
      before: SceneSnapshot;
    }
  | {
      kind: 'resizeNode';
      nodeId: string;
      handle: ResizeHandle;
      startWorld: Point;
      originRect: Rect;
      before: SceneSnapshot;
    }
  | {
      kind: 'resizeGroup';
      handle: ResizeHandle;
      startWorld: Point;
      bboxOrigin: Rect;
      memberOrigins: Map<string, Rect>;
      before: SceneSnapshot;
    }
  | {
      kind: 'drawBox';
      tool: 'text' | 'sticky' | 'shape' | 'section';
      shapeKind?: ShapeKind;
      startWorld: Point;
      currentWorld: Point;
      startScreen: Point;
      dragged: boolean;
    }
  | {
      kind: 'connect';
      draft: ConnectDraft;
      startScreen: Point;
      dragged: boolean;
      fromQuickHandle: boolean;
      reconnectEdgeId?: string;
      reconnectEnd?: 'from' | 'to';
    }
  | {
      kind: 'dragEdgeHandle';
      edgeId: string;
      edgeType: 'step' | 'bezier' | 'straight';
      handleKind: 'segment' | 'waypoint' | 'curve';
      activeIndex: number;
      basePoints: Point[];
      before: SceneSnapshot;
    }
  | {
      kind: 'pen';
      draft: PenDraft;
    };

const QUICK_ANCHOR_OFFSET_PX = 18;
const RESIZE_HANDLES: readonly ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const SIDES: readonly Side[] = ['top', 'right', 'bottom', 'left'];

let fallbackSeq = 1;
const defaultGenerateId = () => `n${Date.now().toString(36)}${(fallbackSeq++).toString(36)}`;

export function resizeHandlePoint(rect: Rect, handle: ResizeHandle): Point {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  switch (handle) {
    case 'nw': return { x: rect.x, y: rect.y };
    case 'n': return { x: cx, y: rect.y };
    case 'ne': return { x: right, y: rect.y };
    case 'e': return { x: right, y: cy };
    case 'se': return { x: right, y: bottom };
    case 's': return { x: cx, y: bottom };
    case 'sw': return { x: rect.x, y: bottom };
    case 'w': return { x: rect.x, y: cy };
  }
}

export function quickAnchorWorldPoint(rect: Rect, side: Side, zoom: number): Point {
  const offset = QUICK_ANCHOR_OFFSET_PX / Math.max(0.25, zoom);
  const base = sideAnchorPoint(rect, side);
  if (side === 'top') return { x: base.x, y: base.y - offset };
  if (side === 'bottom') return { x: base.x, y: base.y + offset };
  if (side === 'left') return { x: base.x - offset, y: base.y };
  return { x: base.x + offset, y: base.y };
}

export function cursorForHit(hit: HitTarget, toolMode: ToolMode, spacePan: boolean): string {
  if (spacePan || toolMode === 'hand') return 'grab';
  if (toolMode === 'pen' || toolMode === 'shape' || toolMode === 'sticky' || toolMode === 'section' || toolMode === 'text' || toolMode === 'connect') {
    return 'crosshair';
  }
  switch (hit.kind) {
    case 'resize':
    case 'resize-group': {
      const h = hit.handle;
      if (h === 'n' || h === 's') return 'ns-resize';
      if (h === 'e' || h === 'w') return 'ew-resize';
      if (h === 'nw' || h === 'se') return 'nwse-resize';
      return 'nesw-resize';
    }
    case 'quick-anchor':
    case 'edge-end':
      return 'crosshair';
    case 'edge-handle':
      if (hit.handle.orientation === 'horizontal') return 'ns-resize';
      if (hit.handle.orientation === 'vertical') return 'ew-resize';
      return 'grab';
    case 'edge':
      return 'pointer';
    case 'node':
    case 'section':
      return 'move';
    default:
      return 'default';
  }
}

/**
 * Pure TypeScript Hybrid Spatial Whiteboard Engine (zero React dependency).
 * Owns scene graph, spatial index, bidirectional link topology, viewport transforms,
 * detector stack, interaction FSM, snap/distance alignment, and coalesced Undo/Redo.
 */
export class WhiteboardEngine {
  private readonly generateId: () => string;
  private readonly onCommit?: (event: EngineCommitEvent) => void;

  readonly spatial = new SpatialIndex();
  readonly history = new HistoryStack();

  private nodeMap = new Map<string, SceneNode>();
  private edgeMap = new Map<string, SceneEdge>();
  private linkMap = new Map<string, { startNodeId: string; endNodeId: string }>();
  private nodeLinkMap = new Map<string, Set<string>>();
  private canvasPassthrough?: CanvasPassthrough;

  private orderedNodesCache: SceneNode[] = [];
  private edgesCache: SceneEdge[] = [];
  private routedEdgesCache = new Map<string, RoutedEdge>();
  private routesDirty = true;

  private viewport: Viewport = { x: 0, y: 0, zoom: 1 };
  private viewSize = { width: 1200, height: 800 };

  private selectedNodeIds = new Set<string>();
  private selectedEdgeId: string | null = null;
  private hoveredNodeId: string | null = null;
  private hoveredEdgeId: string | null = null;
  private hoveredEdgeHandle: { edgeId: string; kind: EdgeControlHandle['kind']; index: number } | null = null;
  private hoveredSectionDropId: string | null = null;
  private editingNodeId: string | null = null;
  private editingEdgeId: string | null = null;

  private toolMode: ToolMode = 'select';
  private activeShapeKind: ShapeKind = 'rect';
  private spacePan = false;
  private quickGhost: QuickGhost | null = null;
  private quickDrop: QuickDropPrompt | null = null;
  private connectHoverPort: ConnectHoverPort | null = null;
  private placementCursorWorld: Point | null = null;
  private snapGuides: SnapGuide[] = [];
  private distanceGuides: DistanceGuide[] = [];
  private gesture: ActiveGesture = { kind: 'none' };
  private currentCursor = 'default';
  private clipboard: { nodes: SceneNode[]; edges: SceneEdge[]; pasteCount: number } | null = null;

  private uiVersion = 0;
  private renderListeners = new Set<() => void>();
  private uiListeners = new Set<(snapshot: EngineUiSnapshot) => void>();
  private cursorListeners = new Set<(cursor: string) => void>();

  constructor(options?: EngineOptions) {
    this.generateId = options?.generateId ?? defaultGenerateId;
    this.onCommit = options?.onCommit;
  }

  // ---- Subscriptions ----

  subscribeRender(listener: () => void): () => void {
    this.renderListeners.add(listener);
    return () => { this.renderListeners.delete(listener); };
  }

  subscribeUi(listener: (snapshot: EngineUiSnapshot) => void): () => void {
    this.uiListeners.add(listener);
    return () => { this.uiListeners.delete(listener); };
  }

  subscribeCursor(listener: (cursor: string) => void): () => void {
    this.cursorListeners.add(listener);
    return () => { this.cursorListeners.delete(listener); };
  }

  private emitRender(): void {
    for (const fn of this.renderListeners) fn();
  }

  private emitUi(): void {
    this.uiVersion += 1;
    const snap = this.getUiSnapshot();
    for (const fn of this.uiListeners) fn(snap);
  }

  private setCursor(next: string): void {
    if (this.currentCursor === next) return;
    this.currentCursor = next;
    for (const fn of this.cursorListeners) fn(next);
  }

  // ---- Read-only Accessors (for Renderer & UI) ----

  getViewport(): Viewport { return this.viewport; }
  getViewSize(): { width: number; height: number } { return this.viewSize; }
  getNodes(): readonly SceneNode[] { return this.orderedNodesCache; }
  getEdges(): readonly SceneEdge[] { return this.edgesCache; }
  getNode(id: string): SceneNode | undefined { return this.nodeMap.get(id); }
  getEdge(id: string): SceneEdge | undefined { return this.edgeMap.get(id); }
  getSelectedNodeIds(): ReadonlySet<string> { return this.selectedNodeIds; }
  getSelectedEdgeId(): string | null { return this.selectedEdgeId; }
  getHoveredNodeId(): string | null { return this.hoveredNodeId; }
  getHoveredEdgeId(): string | null { return this.hoveredEdgeId; }
  getHoveredEdgeHandle(): { edgeId: string; kind: EdgeControlHandle['kind']; index: number } | null { return this.hoveredEdgeHandle; }
  getHoveredSectionDropId(): string | null { return this.hoveredSectionDropId; }
  getEditingNodeId(): string | null { return this.editingNodeId; }
  getEditingEdgeId(): string | null { return this.editingEdgeId; }
  getSnapGuides(): readonly SnapGuide[] { return this.snapGuides; }
  getDistanceGuides(): readonly DistanceGuide[] { return this.distanceGuides; }
  getQuickGhost(): QuickGhost | null { return this.quickGhost; }
  getQuickDrop(): QuickDropPrompt | null { return this.quickDrop; }
  getConnectHoverPort(): ConnectHoverPort | null { return this.connectHoverPort; }
  getToolMode(): ToolMode { return this.toolMode; }
  getActiveShapeKind(): ShapeKind { return this.activeShapeKind; }
  isInteracting(): boolean { return this.gesture.kind !== 'none'; }

  getMarqueeRect(): Rect | null {
    if (this.gesture.kind !== 'marquee') return null;
    const { startWorld, currentWorld } = this.gesture;
    return {
      x: Math.min(startWorld.x, currentWorld.x),
      y: Math.min(startWorld.y, currentWorld.y),
      width: Math.abs(currentWorld.x - startWorld.x),
      height: Math.abs(currentWorld.y - startWorld.y),
    };
  }

  getConnectDraft(): ConnectDraft | null {
    return this.gesture.kind === 'connect' ? this.gesture.draft : null;
  }

  getPenDraft(): PenDraft | null {
    return this.gesture.kind === 'pen' ? this.gesture.draft : null;
  }

  getBoxCreateDraft(): BoxCreateDraft | null {
    if (this.gesture.kind !== 'drawBox' || !this.gesture.dragged) return null;
    const { startWorld, currentWorld, tool, shapeKind } = this.gesture;
    return {
      kind: tool,
      shapeKind,
      rect: {
        x: Math.min(startWorld.x, currentWorld.x),
        y: Math.min(startWorld.y, currentWorld.y),
        width: Math.max(1, Math.abs(currentWorld.x - startWorld.x)),
        height: Math.max(1, Math.abs(currentWorld.y - startWorld.y)),
      },
    };
  }

  /** Hover preview ghost when a box-creation tool (`text`/`sticky`/`shape`/`section`) is armed. */
  getPlacementPreview(): BoxCreateDraft | null {
    if (this.gesture.kind !== 'none' || this.spacePan || !this.placementCursorWorld) return null;
    const mode = this.toolMode;
    if (mode !== 'text' && mode !== 'sticky' && mode !== 'shape' && mode !== 'section') return null;
    const width = mode === 'section' ? 420 : mode === 'sticky' ? 210 : mode === 'shape' ? 160 : 240;
    const height = mode === 'section' ? 280 : mode === 'sticky' ? 180 : mode === 'shape' ? 88 : 110;
    return {
      kind: mode,
      ...(mode === 'shape' ? { shapeKind: this.activeShapeKind } : {}),
      rect: {
        x: this.placementCursorWorld.x - width / 2,
        y: this.placementCursorWorld.y - height / 2,
        width,
        height,
      },
    };
  }

  clearPointerHover(): void {
    const hadAny = this.placementCursorWorld !== null || this.connectHoverPort !== null || this.hoveredNodeId !== null || this.hoveredEdgeId !== null || this.quickGhost !== null;
    this.placementCursorWorld = null;
    this.connectHoverPort = null;
    this.hoveredNodeId = null;
    this.hoveredEdgeId = null;
    this.hoveredEdgeHandle = null;
    this.quickGhost = null;
    if (hadAny) this.emitRender();
  }

  getConnectedEdgeIds(nodeId: string): ReadonlySet<string> {
    return this.nodeLinkMap.get(nodeId) ?? new Set();
  }

  getSelectionBounds(): Rect | null {
    if (this.selectedNodeIds.size === 0) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const id of this.selectedNodeIds) {
      const node = this.nodeMap.get(id);
      if (!node) continue;
      const r = nodeRect(node);
      if (r.x < minX) minX = r.x;
      if (r.y < minY) minY = r.y;
      if (r.x + r.width > maxX) maxX = r.x + r.width;
      if (r.y + r.height > maxY) maxY = r.y + r.height;
    }
    if (!Number.isFinite(minX)) return null;
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  getVisibleNodes(overscanPx = 220): SceneNode[] {
    const area = getVisibleWorldRect(this.viewport, this.viewSize.width, this.viewSize.height, overscanPx);
    const ids = new Set(this.spatial.queryRect(area));
    // Always keep selected or editing nodes mounted so focus & drag continuity never drops.
    for (const id of this.selectedNodeIds) ids.add(id);
    if (this.editingNodeId) ids.add(this.editingNodeId);
    return this.orderedNodesCache.filter(n => ids.has(n.id));
  }

  getRoutedEdges(): ReadonlyMap<string, RoutedEdge> {
    if (this.routesDirty) {
      this.routedEdgesCache.clear();
      const nonSectionRects = this.orderedNodesCache
        .filter(n => n.kind !== 'section' && n.kind !== 'pen')
        .map(n => ({ id: n.id, rect: nodeRect(n) }));

      for (const edge of this.edgesCache) {
        const fromNode = this.nodeMap.get(edge.from);
        const toNode = this.nodeMap.get(edge.to);
        if (!fromNode || !toNode) continue;
        const obstacles = edge.style.edgeType === 'step'
          ? nonSectionRects.filter(o => o.id !== edge.from && o.id !== edge.to).map(o => o.rect)
          : [];
        this.routedEdgesCache.set(edge.id, routeEdge(edge, fromNode, toNode, obstacles));
      }
      this.routesDirty = false;
    }
    return this.routedEdgesCache;
  }

  getUiSnapshot(): EngineUiSnapshot {
    return {
      version: this.uiVersion,
      nodes: this.orderedNodesCache,
      edges: this.edgesCache,
      selectedNodeIds: [...this.selectedNodeIds],
      selectedEdgeId: this.selectedEdgeId,
      hoveredNodeId: this.hoveredNodeId,
      editingNodeId: this.editingNodeId,
      editingEdgeId: this.editingEdgeId,
      toolMode: this.toolMode,
      activeShapeKind: this.activeShapeKind,
      spacePan: this.spacePan,
      viewport: { ...this.viewport },
      interacting: this.gesture.kind !== 'none',
      canUndo: this.history.canUndo,
      canRedo: this.history.canRedo,
      quickDrop: this.quickDrop,
    };
  }

  // ---- Loading & Serialization ----

  loadBoard(board: Whiteboard, options?: { clearHistory?: boolean }): void {
    const scene = boardToScene(board);
    this.canvasPassthrough = scene.canvas;
    this.replaceScene(scene.nodes, scene.edges);
    if (options?.clearHistory !== false) this.history.clear();
    // Prune stale selection IDs that no longer exist.
    for (const id of [...this.selectedNodeIds]) {
      if (!this.nodeMap.has(id)) this.selectedNodeIds.delete(id);
    }
    if (this.selectedEdgeId && !this.edgeMap.has(this.selectedEdgeId)) this.selectedEdgeId = null;
    if (this.editingNodeId && !this.nodeMap.has(this.editingNodeId)) this.editingNodeId = null;
    if (this.editingEdgeId && !this.edgeMap.has(this.editingEdgeId)) this.editingEdgeId = null;
    this.emitRender();
    this.emitUi();
  }

  toBoard(): Whiteboard {
    return sceneToBoard({
      nodes: this.orderedNodesCache,
      edges: this.edgesCache,
      canvas: this.canvasPassthrough,
    });
  }

  private replaceScene(nodes: readonly SceneNode[], edges: readonly SceneEdge[]): void {
    this.nodeMap.clear();
    this.edgeMap.clear();
    this.linkMap.clear();
    this.nodeLinkMap.clear();

    for (const node of nodes) this.nodeMap.set(node.id, node);
    for (const edge of edges) {
      if (!this.nodeMap.has(edge.from) || !this.nodeMap.has(edge.to)) continue;
      this.edgeMap.set(edge.id, edge);
      this.linkMap.set(edge.id, { startNodeId: edge.from, endNodeId: edge.to });
      this.addNodeLinkIndex(edge.from, edge.id);
      this.addNodeLinkIndex(edge.to, edge.id);
    }
    this.rebuildDerivedCaches();
  }

  private addNodeLinkIndex(nodeId: string, edgeId: string): void {
    let set = this.nodeLinkMap.get(nodeId);
    if (!set) {
      set = new Set();
      this.nodeLinkMap.set(nodeId, set);
    }
    set.add(edgeId);
  }

  private rebuildDerivedCaches(): void {
    this.orderedNodesCache = [...this.nodeMap.values()].sort((a, b) => a.zIndex - b.zIndex);
    this.edgesCache = [...this.edgeMap.values()];
    this.spatial.rebuild(this.orderedNodesCache.map(n => [n.id, nodeRect(n)] as const));
    this.routesDirty = true;
  }

  private commitSnapshot(
    reason: string,
    before: SceneSnapshot,
    options?: { recordHistory?: boolean; mergeKey?: string; emitCommit?: boolean },
  ): void {
    this.rebuildDerivedCaches();
    const after = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    if (options?.recordHistory !== false) {
      this.history.record(reason, before, after, { mergeKey: options?.mergeKey });
    }
    this.emitRender();
    this.emitUi();
    if (options?.emitCommit !== false) {
      this.onCommit?.({ board: this.toBoard(), reason });
    }
  }

  // ---- Viewport Controls ----

  setViewSize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    if (this.viewSize.width === width && this.viewSize.height === height) return;
    this.viewSize = { width, height };
    this.emitRender();
    this.emitUi();
  }

  setViewport(next: Viewport, notifyUi = true): void {
    this.viewport = {
      x: next.x,
      y: next.y,
      zoom: clampZoom(next.zoom, MIN_ZOOM, MAX_ZOOM),
    };
    this.emitRender();
    if (notifyUi) this.emitUi();
  }

  panBy(dx: number, dy: number): void {
    this.viewport = { ...this.viewport, x: this.viewport.x + dx, y: this.viewport.y + dy };
    this.emitRender();
    this.emitUi();
  }

  zoomAtScreen(screenX: number, screenY: number, nextZoom: number): void {
    this.viewport = zoomAroundScreenPoint(this.viewport, screenX, screenY, nextZoom, MIN_ZOOM, MAX_ZOOM);
    this.emitRender();
    this.emitUi();
  }

  zoomByFactor(factor: number): void {
    this.zoomAtScreen(this.viewSize.width / 2, this.viewSize.height / 2, this.viewport.zoom * factor);
  }

  resetZoom(): void {
    this.zoomAtScreen(this.viewSize.width / 2, this.viewSize.height / 2, 1);
  }

  setZoom(nextZoom: number): void {
    this.zoomAtScreen(this.viewSize.width / 2, this.viewSize.height / 2, nextZoom);
  }

  panToWorldCenter(worldCenter: Point, notifyUi = true): void {
    this.setViewport({
      x: this.viewSize.width / 2 - worldCenter.x * this.viewport.zoom,
      y: this.viewSize.height / 2 - worldCenter.y * this.viewport.zoom,
      zoom: this.viewport.zoom,
    }, notifyUi);
  }

  fitView(options?: { padding?: number; minZoom?: number; maxZoom?: number }): void {
    const rects = this.orderedNodesCache.map(n => nodeRect(n));
    this.viewport = computeFitViewport(rects, this.viewSize.width, this.viewSize.height, {
      padding: options?.padding ?? 0.16,
      minZoom: options?.minZoom ?? MIN_FIT_ZOOM,
      maxZoom: options?.maxZoom ?? 1,
    });
    this.emitRender();
    this.emitUi();
  }

  fitSelection(options?: { padding?: number; minZoom?: number; maxZoom?: number }): void {
    const rects: Rect[] = [];
    for (const id of this.selectedNodeIds) {
      const n = this.nodeMap.get(id);
      if (n) rects.push(nodeRect(n));
    }
    if (rects.length === 0 && this.selectedEdgeId) {
      const routed = this.getRoutedEdges().get(this.selectedEdgeId);
      if (routed) {
        const from = this.nodeMap.get(routed.edge.from);
        const to = this.nodeMap.get(routed.edge.to);
        if (from) rects.push(nodeRect(from));
        if (to) rects.push(nodeRect(to));
      }
    }
    if (rects.length === 0) {
      this.fitView(options);
      return;
    }
    this.viewport = computeFitViewport(rects, this.viewSize.width, this.viewSize.height, {
      padding: options?.padding ?? 0.22,
      minZoom: options?.minZoom ?? MIN_FIT_ZOOM,
      maxZoom: options?.maxZoom ?? 1.25,
    });
    this.emitRender();
    this.emitUi();
  }

  centerOnNode(nodeId: string, zoom = 1): void {
    const node = this.nodeMap.get(nodeId);
    if (!node) return;
    const r = nodeRect(node);
    this.viewport = computeCenterViewport(
      { x: r.x + r.width / 2, y: r.y + r.height / 2 },
      this.viewSize.width,
      this.viewSize.height,
      zoom,
    );
    this.emitRender();
    this.emitUi();
  }

  // ---- Tool, Selection & Editing State ----

  setToolMode(mode: ToolMode): void {
    this.toolMode = mode;
    this.quickDrop = null;
    this.quickGhost = null;
    if (mode !== 'connect') this.connectHoverPort = null;
    if (mode !== 'text' && mode !== 'sticky' && mode !== 'shape' && mode !== 'section') {
      this.placementCursorWorld = null;
    }
    this.setCursor(cursorForHit({ kind: 'pane' }, mode, this.spacePan));
    this.emitRender();
    this.emitUi();
  }

  setActiveShapeKind(shape: ShapeKind): void {
    this.activeShapeKind = shape;
    this.toolMode = 'shape';
    this.emitUi();
  }

  setSpacePan(active: boolean): void {
    if (this.spacePan === active) return;
    this.spacePan = active;
    this.setCursor(cursorForHit({ kind: 'pane' }, this.toolMode, active));
    this.emitUi();
  }

  selectNodes(ids: readonly string[]): void {
    this.selectedNodeIds = new Set(ids.filter(id => this.nodeMap.has(id)));
    if (this.selectedNodeIds.size > 0) {
      this.selectedEdgeId = null;
      this.editingEdgeId = null;
    }
    this.quickDrop = null;
    this.emitRender();
    this.emitUi();
  }

  selectEdge(edgeId: string | null): void {
    this.selectedEdgeId = edgeId && this.edgeMap.has(edgeId) ? edgeId : null;
    if (this.selectedEdgeId) {
      this.selectedNodeIds.clear();
      this.editingNodeId = null;
    }
    this.quickDrop = null;
    this.emitRender();
    this.emitUi();
  }

  clearSelection(): void {
    const hadAny = this.selectedNodeIds.size > 0 || this.selectedEdgeId !== null || this.editingNodeId !== null || this.editingEdgeId !== null || this.quickDrop !== null;
    this.selectedNodeIds.clear();
    this.selectedEdgeId = null;
    this.editingNodeId = null;
    this.editingEdgeId = null;
    this.quickDrop = null;
    if (hadAny) {
      this.emitRender();
      this.emitUi();
    }
  }

  setEditingNode(nodeId: string | null): void {
    this.editingNodeId = nodeId && this.nodeMap.has(nodeId) ? nodeId : null;
    if (this.editingNodeId) {
      this.selectedNodeIds = new Set([this.editingNodeId]);
      this.selectedEdgeId = null;
      this.editingEdgeId = null;
      this.quickGhost = null;
    }
    this.emitRender();
    this.emitUi();
  }

  setEditingEdge(edgeId: string | null): void {
    this.editingEdgeId = edgeId && this.edgeMap.has(edgeId) ? edgeId : null;
    if (this.editingEdgeId) {
      this.selectedEdgeId = this.editingEdgeId;
      this.selectedNodeIds.clear();
      this.editingNodeId = null;
    }
    this.emitRender();
    this.emitUi();
  }

  dismissQuickDrop(): void {
    if (!this.quickDrop) return;
    this.quickDrop = null;
    this.emitRender();
    this.emitUi();
  }

  // ---- Detector Stack (Hit Testing) ----

  hitTest(screenX: number, screenY: number): HitTarget {
    const world = screenToWorld(this.viewport, screenX, screenY);
    const zoom = this.viewport.zoom;

    // 1. Resize handles (4 corner squares + invisible border-edge grab) on single or multi-select.
    const hitResizeBox = (rect: Rect, cornerTol: number, edgeTol: number): ResizeHandle | null => {
      for (const handle of ['nw', 'ne', 'se', 'sw'] as const) {
        const hp = resizeHandlePoint(rect, handle);
        if (Math.hypot(world.x - hp.x, world.y - hp.y) <= cornerTol) return handle;
      }
      if (world.x >= rect.x + cornerTol && world.x <= rect.x + rect.width - cornerTol) {
        if (Math.abs(world.y - rect.y) <= edgeTol) return 'n';
        if (Math.abs(world.y - (rect.y + rect.height)) <= edgeTol) return 's';
      }
      if (world.y >= rect.y + cornerTol && world.y <= rect.y + rect.height - cornerTol) {
        if (Math.abs(world.x - rect.x) <= edgeTol) return 'w';
        if (Math.abs(world.x - (rect.x + rect.width)) <= edgeTol) return 'e';
      }
      return null;
    };

    if (this.selectedNodeIds.size === 1 && !this.editingNodeId) {
      const [selId] = this.selectedNodeIds;
      const node = this.nodeMap.get(selId);
      if (node && !node.locked && node.kind !== 'pen') {
        const handle = hitResizeBox(nodeRect(node), 8 / zoom, 5 / zoom);
        if (handle) return { kind: 'resize', nodeId: selId, handle };
      }
    } else if (this.selectedNodeIds.size > 1 && !this.editingNodeId) {
      const hasResizable = [...this.selectedNodeIds].some(id => {
        const n = this.nodeMap.get(id);
        return !!n && !n.locked && n.kind !== 'pen';
      });
      const groupBox = hasResizable ? this.getSelectionBounds() : null;
      if (groupBox) {
        const pad = 4 / zoom;
        const expanded: Rect = {
          x: groupBox.x - pad,
          y: groupBox.y - pad,
          width: groupBox.width + pad * 2,
          height: groupBox.height + pad * 2,
        };
        const handle = hitResizeBox(expanded, 9 / zoom, 5 / zoom);
        if (handle) return { kind: 'resize-group', handle };
      }
    }

    // 2. Quick-create anchors on single-selected connectable node only (keeps unselected hover quiet).
    if (this.selectedNodeIds.size === 1 && !this.editingNodeId) {
      const [selId] = this.selectedNodeIds;
      const node = this.nodeMap.get(selId);
      if (node && node.kind !== 'section' && node.kind !== 'pen') {
        const rect = nodeRect(node);
        const anchorTol = 12 / zoom;
        for (const side of SIDES) {
          const ap = quickAnchorWorldPoint(rect, side, zoom);
          if (Math.hypot(world.x - ap.x, world.y - ap.y) <= anchorTol) {
            return { kind: 'quick-anchor', nodeId: selId, side };
          }
        }
      }
    }

    // 3. Reconnect endpoints & Feishu-style path control handles on currently selected edge.
    if (this.selectedEdgeId) {
      const routed = this.getRoutedEdges().get(this.selectedEdgeId);
      if (routed) {
        const endTol = 10 / zoom;
        if (Math.hypot(world.x - routed.start.x, world.y - routed.start.y) <= endTol) {
          return { kind: 'edge-end', edgeId: this.selectedEdgeId, end: 'from' };
        }
        if (Math.hypot(world.x - routed.end.x, world.y - routed.end.y) <= endTol) {
          return { kind: 'edge-end', edgeId: this.selectedEdgeId, end: 'to' };
        }
        const handleTol = 12 / zoom;
        for (const handle of routed.handles) {
          if (Math.hypot(world.x - handle.point.x, world.y - handle.point.y) <= handleTol) {
            return { kind: 'edge-handle', edgeId: this.selectedEdgeId, handle };
          }
        }
      }
    }

    // 4. Foreground nodes (reverse zIndex, via spatial index).
    const candidateIds = this.spatial.queryPoint(world.x, world.y, 4 / zoom);
    const hitNodes = candidateIds
      .map(id => this.nodeMap.get(id))
      .filter((n): n is SceneNode => !!n && n.kind !== 'section')
      .sort((a, b) => b.zIndex - a.zIndex);

    for (const node of hitNodes) {
      if (pointInRect(world.x, world.y, nodeRect(node), 0)) {
        return { kind: 'node', nodeId: node.id };
      }
    }

    // 5. Edges.
    const edgeTol = Math.max(6, 9 / zoom);
    for (const [edgeId, routed] of this.getRoutedEdges()) {
      if (hitTestRoutedEdge(routed, world.x, world.y, edgeTol)) {
        return { kind: 'edge', edgeId };
      }
    }

    // 6. Sections (reverse zIndex).
    const hitSections = candidateIds
      .map(id => this.nodeMap.get(id))
      .filter((n): n is SceneNode => !!n && n.kind === 'section')
      .sort((a, b) => b.zIndex - a.zIndex);

    for (const sec of hitSections) {
      if (pointInRect(world.x, world.y, nodeRect(sec), 0)) {
        return { kind: 'section', nodeId: sec.id };
      }
    }

    return { kind: 'pane' };
  }

  // ---- Section Membership ----

  getSectionMembers(section: SceneNode): SceneNode[] {
    const sRect = nodeRect(section);
    return this.orderedNodesCache.filter(item => {
      if (item.id === section.id || item.kind === 'section') return false;
      const r = nodeRect(item);
      return r.x >= sRect.x && r.y >= sRect.y && r.x + r.width <= sRect.x + sRect.width && r.y + r.height <= sRect.y + sRect.height;
    });
  }

  // ---- Quick-Create Ghost Placement ----

  computeQuickCreateRect(source: SceneNode, side: Side): Rect {
    const sRect = nodeRect(source);
    const isShapeLike = source.kind === 'shape' || source.kind === 'sticky';
    const width = isShapeLike ? source.width : 240;
    const height = isShapeLike ? source.height : 120;
    const gapX = isShapeLike ? 120 : 88;
    const gapY = isShapeLike ? 96 : 76;

    let x = side === 'right' ? sRect.x + sRect.width + gapX : side === 'left' ? sRect.x - width - gapX : sRect.x + (sRect.width - width) / 2;
    let y = side === 'bottom' ? sRect.y + sRect.height + gapY : side === 'top' ? sRect.y - height - gapY : sRect.y + (sRect.height - height) / 2;

    const siblings = this.orderedNodesCache.filter(item => item.kind !== 'section' && item.kind !== 'pen');
    const horizontal = side === 'left' || side === 'right';
    for (let step = 0; step < 12; step++) {
      const overlaps = siblings.some(item => Math.abs(item.x - x) < 36 && Math.abs(item.y - y) < 36);
      if (!overlaps) break;
      if (horizontal) y += height + 24;
      else x += width + 24;
    }
    return { x: Math.round(x), y: Math.round(y), width, height };
  }

  // ---- Pointer / Wheel FSM ----

  handlePointerDown(input: {
    screenX: number;
    screenY: number;
    button: number;
    shiftKey: boolean;
    altKey: boolean;
    metaKey: boolean;
    ctrlKey: boolean;
  }): HitTarget {
    const { screenX, screenY, button, shiftKey, altKey } = input;
    const world = screenToWorld(this.viewport, screenX, screenY);
    this.quickDrop = null;

    // Middle mouse, Space+drag, or Hand tool → Pan.
    if (button === 1 || this.spacePan || this.toolMode === 'hand') {
      this.gesture = { kind: 'pan', startScreen: { x: screenX, y: screenY }, startVp: { ...this.viewport } };
      this.setCursor('grabbing');
      this.emitUi();
      return { kind: 'pane' };
    }

    if (button !== 0) return this.hitTest(screenX, screenY);

    // Freehand pen tool.
    if (this.toolMode === 'pen') {
      this.gesture = {
        kind: 'pen',
        draft: { points: [world], strokeWidth: 2 },
      };
      this.emitRender();
      this.emitUi();
      return { kind: 'pane' };
    }

    // Placement tools: supports both quick click (default size) and drag-to-create custom box.
    if (this.toolMode === 'text' || this.toolMode === 'sticky' || this.toolMode === 'shape' || this.toolMode === 'section') {
      this.gesture = {
        kind: 'drawBox',
        tool: this.toolMode,
        shapeKind: this.toolMode === 'shape' ? this.activeShapeKind : undefined,
        startWorld: world,
        currentWorld: world,
        startScreen: { x: screenX, y: screenY },
        dragged: false,
      };
      this.emitRender();
      this.emitUi();
      return { kind: 'pane' };
    }

    const hit = this.hitTest(screenX, screenY);

    // Connect tool (`L`): start dragging an edge from any hovered/clicked node port (cardinal midpoint or border).
    if (this.toolMode === 'connect') {
      const port = this.resolveConnectPortAt(world);
      if (port) {
        this.connectHoverPort = null;
        this.gesture = {
          kind: 'connect',
          startScreen: { x: screenX, y: screenY },
          dragged: true,
          fromQuickHandle: false,
          draft: {
            sourceId: port.nodeId,
            sourceSide: port.side,
            sourceAnchor: port.snappedMidpoint ? undefined : port.ratio,
            fromPoint: port.point,
            currentPoint: world,
          },
        };
        this.setCursor('crosshair');
        this.emitRender();
        this.emitUi();
        return { kind: 'node', nodeId: port.nodeId };
      }
      this.connectHoverPort = null;
      this.toolMode = 'select';
      this.setCursor(cursorForHit({ kind: 'pane' }, 'select', this.spacePan));
      this.emitRender();
      this.emitUi();
      return hit;
    }

    // Select mode FSM dispatch.
    if (hit.kind === 'resize') {
      const node = this.nodeMap.get(hit.nodeId)!;
      this.gesture = {
        kind: 'resizeNode',
        nodeId: hit.nodeId,
        handle: hit.handle,
        startWorld: world,
        originRect: nodeRect(node),
        before: cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache),
      };
      this.emitUi();
      return hit;
    }

    if (hit.kind === 'resize-group') {
      const bboxOrigin = this.getSelectionBounds();
      if (bboxOrigin && bboxOrigin.width > 0 && bboxOrigin.height > 0) {
        const memberOrigins = new Map<string, Rect>();
        for (const id of this.selectedNodeIds) {
          const n = this.nodeMap.get(id);
          if (n && !n.locked && n.kind !== 'pen') memberOrigins.set(id, nodeRect(n));
        }
        if (memberOrigins.size > 0) {
          this.gesture = {
            kind: 'resizeGroup',
            handle: hit.handle,
            startWorld: world,
            bboxOrigin,
            memberOrigins,
            before: cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache),
          };
          this.emitUi();
        }
      }
      return hit;
    }

    if (hit.kind === 'quick-anchor') {
      const src = this.nodeMap.get(hit.nodeId)!;
      const fromPoint = sideAnchorPoint(nodeRect(src), hit.side);
      this.quickGhost = null;
      this.gesture = {
        kind: 'connect',
        startScreen: { x: screenX, y: screenY },
        dragged: false,
        fromQuickHandle: true,
        draft: { sourceId: hit.nodeId, sourceSide: hit.side, fromPoint, currentPoint: world },
      };
      this.emitRender();
      this.emitUi();
      return hit;
    }

    if (hit.kind === 'edge-end') {
      const edge = this.edgeMap.get(hit.edgeId);
      const routed = this.getRoutedEdges().get(hit.edgeId);
      if (edge && routed) {
        const anchorNodeId = hit.end === 'from' ? edge.to : edge.from;
        const anchorSide = hit.end === 'from' ? routed.toSide : routed.fromSide;
        const anchorRatio = hit.end === 'from' ? edge.toAnchor : edge.fromAnchor;
        const anchorNode = this.nodeMap.get(anchorNodeId);
        if (anchorNode) {
          this.gesture = {
            kind: 'connect',
            startScreen: { x: screenX, y: screenY },
            dragged: true,
            fromQuickHandle: false,
            reconnectEdgeId: edge.id,
            reconnectEnd: hit.end,
            draft: {
              sourceId: anchorNodeId,
              sourceSide: anchorSide,
              sourceAnchor: anchorRatio,
              fromPoint: sideAnchorPoint(nodeRect(anchorNode), anchorSide, anchorRatio ?? 0.5),
              currentPoint: world,
              reconnectEdgeId: edge.id,
              reconnectEnd: hit.end,
              edgeStyle: { ...edge.style },
            },
          };
          this.setCursor('crosshair');
          this.emitRender();
          this.emitUi();
        }
      }
      return hit;
    }

    if (hit.kind === 'edge-handle') {
      const edge = this.edgeMap.get(hit.edgeId);
      const routed = this.getRoutedEdges().get(hit.edgeId);
      if (edge && routed) {
        this.gesture = {
          kind: 'dragEdgeHandle',
          edgeId: edge.id,
          edgeType: edge.style.edgeType,
          handleKind: hit.handle.kind,
          activeIndex: hit.handle.index,
          basePoints: routed.points.map(p => ({ x: p.x, y: p.y })),
          before: cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache),
        };
        this.setCursor(cursorForHit(hit, this.toolMode, this.spacePan));
        this.emitRender();
        this.emitUi();
      }
      return hit;
    }

    if (hit.kind === 'edge') {
      this.selectEdge(hit.edgeId);
      return hit;
    }

    if (hit.kind === 'node' || hit.kind === 'section') {
      const nodeId = hit.nodeId;
      if (this.editingNodeId && this.editingNodeId !== nodeId) {
        this.editingNodeId = null;
      }
      if (shiftKey) {
        if (this.selectedNodeIds.has(nodeId)) this.selectedNodeIds.delete(nodeId);
        else this.selectedNodeIds.add(nodeId);
      } else if (!this.selectedNodeIds.has(nodeId)) {
        this.selectedNodeIds = new Set([nodeId]);
      }
      this.selectedEdgeId = null;
      this.editingEdgeId = null;

      // Locked nodes stay selectable for inspection/unlocking, but do not drag.
      const clicked = this.nodeMap.get(nodeId)!;
      if (clicked.locked) {
        this.emitRender();
        this.emitUi();
        return hit;
      }

      // Collect all moving nodes (including section members when a section is dragged).
      const dragSet = new Set<string>();
      for (const id of this.selectedNodeIds) {
        const n = this.nodeMap.get(id);
        if (!n || n.locked) continue;
        dragSet.add(id);
        if (n.kind === 'section') {
          for (const member of this.getSectionMembers(n)) {
            if (!member.locked) dragSet.add(member.id);
          }
        }
      }

      const origins = new Map<string, Point>();
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const id of dragSet) {
        const n = this.nodeMap.get(id)!;
        origins.set(id, { x: n.x, y: n.y });
        if (this.selectedNodeIds.has(id)) {
          const r = nodeRect(n);
          if (r.x < minX) minX = r.x;
          if (r.y < minY) minY = r.y;
          if (r.x + r.width > maxX) maxX = r.x + r.width;
          if (r.y + r.height > maxY) maxY = r.y + r.height;
        }
      }

      this.gesture = {
        kind: 'dragNodes',
        startWorld: world,
        startScreen: { x: screenX, y: screenY },
        moved: false,
        altDuplicate: altKey,
        dragIds: [...dragSet],
        origins,
        bboxOrigin: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
        before: cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache),
      };
      this.emitRender();
      this.emitUi();
      return hit;
    }

    // Clicked empty pane → start marquee selection box.
    if (!shiftKey) {
      this.selectedNodeIds.clear();
      this.selectedEdgeId = null;
      this.editingNodeId = null;
      this.editingEdgeId = null;
    }
    this.gesture = {
      kind: 'marquee',
      startWorld: world,
      currentWorld: world,
      additive: shiftKey,
      initialSelection: new Set(this.selectedNodeIds),
    };
    this.emitRender();
    this.emitUi();
    return hit;
  }

  handlePointerMove(input: {
    screenX: number;
    screenY: number;
    shiftKey: boolean;
    altKey: boolean;
    metaKey: boolean;
    ctrlKey: boolean;
  }): void {
    const { screenX, screenY, shiftKey, altKey, metaKey, ctrlKey } = input;
    const world = screenToWorld(this.viewport, screenX, screenY);

    if (this.gesture.kind === 'pan') {
      this.viewport = {
        ...this.gesture.startVp,
        x: this.gesture.startVp.x + (screenX - this.gesture.startScreen.x),
        y: this.gesture.startVp.y + (screenY - this.gesture.startScreen.y),
      };
      this.emitRender();
      return;
    }

    if (this.gesture.kind === 'marquee') {
      this.gesture.currentWorld = world;
      const box = this.getMarqueeRect()!;
      const nextSel = this.gesture.additive ? new Set(this.gesture.initialSelection) : new Set<string>();
      for (const id of this.spatial.queryRect(box)) {
        const node = this.nodeMap.get(id);
        if (node && node.kind !== 'section' && rectsIntersect(nodeRect(node), box)) {
          nextSel.add(id);
        }
      }
      this.selectedNodeIds = nextSel;
      this.emitRender();
      return;
    }

    if (this.gesture.kind === 'dragNodes') {
      const distScreen = Math.hypot(screenX - this.gesture.startScreen.x, screenY - this.gesture.startScreen.y);
      if (!this.gesture.moved && distScreen < 3) return;
      this.gesture.moved = true;

      let dx = world.x - this.gesture.startWorld.x;
      let dy = world.y - this.gesture.startWorld.y;

      // Shift locks drag to primary horizontal or vertical axis.
      if (shiftKey) {
        if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
        else dx = 0;
      }

      const disableSnap = metaKey || ctrlKey || altKey;
      if (!disableSnap) {
        const movingSet = new Set(this.gesture.dragIds);
        const others = this.orderedNodesCache
          .filter(n => !movingSet.has(n.id) && n.kind !== 'section' && n.kind !== 'pen')
          .map(n => nodeRect(n));
        const movingBox: Rect = {
          x: this.gesture.bboxOrigin.x + dx,
          y: this.gesture.bboxOrigin.y + dy,
          width: this.gesture.bboxOrigin.width,
          height: this.gesture.bboxOrigin.height,
        };
        const threshold = Math.min(12, Math.max(4, 6 / this.viewport.zoom));
        const snap = computeSnapAndDistanceGuides(movingBox, others, threshold);
        dx += snap.dx;
        dy += snap.dy;
        this.snapGuides = snap.snapGuides;
        this.distanceGuides = snap.distanceGuides;
      } else {
        this.snapGuides = [];
        this.distanceGuides = [];
      }

      for (const id of this.gesture.dragIds) {
        const node = this.nodeMap.get(id);
        const origin = this.gesture.origins.get(id);
        if (!node || !origin) continue;
        node.x = Math.round(origin.x + dx);
        node.y = Math.round(origin.y + dy);
        this.spatial.upsert(id, nodeRect(node));
      }

      // Highlight section underneath when dragging non-section nodes.
      const dragOrigins = this.gesture.origins;
      const draggingNonSection = this.gesture.dragIds.some(id => this.nodeMap.get(id)?.kind !== 'section');
      if (draggingNonSection) {
        const sections = this.orderedNodesCache.filter(n => n.kind === 'section' && !dragOrigins.has(n.id));
        const under = sections.reverse().find(sec => pointInRect(world.x, world.y, nodeRect(sec)));
        this.hoveredSectionDropId = under?.id ?? null;
      } else {
        this.hoveredSectionDropId = null;
      }

      this.routesDirty = true;
      this.emitRender();
      return;
    }

    if (this.gesture.kind === 'drawBox') {
      if (!this.gesture.dragged && Math.hypot(screenX - this.gesture.startScreen.x, screenY - this.gesture.startScreen.y) >= 8) {
        this.gesture.dragged = true;
      }
      this.gesture.currentWorld = world;
      this.emitRender();
      return;
    }

    if (this.gesture.kind === 'resizeNode') {
      const node = this.nodeMap.get(this.gesture.nodeId);
      if (!node) return;
      const { originRect, handle, startWorld } = this.gesture;
      const dx = world.x - startWorld.x;
      const dy = world.y - startWorld.y;
      const minW = node.kind === 'section' ? 220 : node.kind === 'card' ? 200 : 80;
      const minH = node.kind === 'section' ? 140 : node.kind === 'card' ? (node.folded ? 72 : 110) : 48;

      let { x, y, width, height } = originRect;
      if (handle.includes('e')) width = Math.max(minW, originRect.width + dx);
      if (handle.includes('s')) height = Math.max(minH, originRect.height + dy);
      if (handle.includes('w')) {
        const nextW = Math.max(minW, originRect.width - dx);
        x = originRect.x + (originRect.width - nextW);
        width = nextW;
      }
      if (handle.includes('n')) {
        const nextH = Math.max(minH, originRect.height - dy);
        y = originRect.y + (originRect.height - nextH);
        height = nextH;
      }

      // Shift locks aspect ratio on corner resize handles while keeping the opposite corner anchored.
      const isCorner = (handle === 'nw' || handle === 'ne' || handle === 'se' || handle === 'sw') && !(node.kind === 'card' && node.folded);
      if (shiftKey && isCorner && originRect.width > 0 && originRect.height > 0) {
        const aspect = originRect.width / originRect.height;
        const scaleW = width / originRect.width;
        const scaleH = height / originRect.height;
        if (Math.abs(scaleW - 1) >= Math.abs(scaleH - 1)) {
          height = Math.max(minH, width / aspect);
          width = height * aspect;
        } else {
          width = Math.max(minW, height * aspect);
          height = width / aspect;
        }
        if (handle.includes('w')) x = originRect.x + originRect.width - width;
        if (handle.includes('n')) y = originRect.y + originRect.height - height;
      }

      // Snap resized edge to nearby sibling edges unless modifier disables snap.
      const guides: SnapGuide[] = [];
      if (!(metaKey || ctrlKey || altKey)) {
        const tol = Math.min(10, Math.max(4, 6 / this.viewport.zoom));
        const others = this.orderedNodesCache.filter(n => n.id !== node.id && n.kind !== 'section' && n.kind !== 'pen');
        if (handle.includes('e') || handle.includes('w')) {
          const movingEdgeX = handle.includes('e') ? x + width : x;
          let bestDist = tol + 1;
          let snapTarget: { val: number; oTop: number; oBot: number } | null = null;
          for (const other of others) {
            const or = nodeRect(other);
            for (const candidate of [or.x, or.x + or.width]) {
              const dist = Math.abs(candidate - movingEdgeX);
              if (dist <= tol && dist < bestDist) {
                bestDist = dist;
                snapTarget = { val: candidate, oTop: or.y, oBot: or.y + or.height };
              }
            }
          }
          if (snapTarget) {
            if (handle.includes('e')) width = Math.max(minW, snapTarget.val - x);
            else {
              const rightEdge = x + width;
              const nextW = Math.max(minW, rightEdge - snapTarget.val);
              x = rightEdge - nextW;
              width = nextW;
            }
            guides.push({
              orientation: 'vertical',
              pos: snapTarget.val,
              start: Math.min(y, snapTarget.oTop) - 18,
              end: Math.max(y + height, snapTarget.oBot) + 18,
            });
          }
        }
        if (handle.includes('s') || handle.includes('n')) {
          const movingEdgeY = handle.includes('s') ? y + height : y;
          let bestDist = tol + 1;
          let snapTarget: { val: number; oLeft: number; oRight: number } | null = null;
          for (const other of others) {
            const or = nodeRect(other);
            for (const candidate of [or.y, or.y + or.height]) {
              const dist = Math.abs(candidate - movingEdgeY);
              if (dist <= tol && dist < bestDist) {
                bestDist = dist;
                snapTarget = { val: candidate, oLeft: or.x, oRight: or.x + or.width };
              }
            }
          }
          if (snapTarget) {
            if (handle.includes('s')) height = Math.max(minH, snapTarget.val - y);
            else {
              const bottomEdge = y + height;
              const nextH = Math.max(minH, bottomEdge - snapTarget.val);
              y = bottomEdge - nextH;
              height = nextH;
            }
            guides.push({
              orientation: 'horizontal',
              pos: snapTarget.val,
              start: Math.min(x, snapTarget.oLeft) - 18,
              end: Math.max(x + width, snapTarget.oRight) + 18,
            });
          }
        }
      }
      this.snapGuides = guides;
      this.distanceGuides = [];

      node.x = Math.round(x);
      node.y = Math.round(y);
      node.width = Math.round(width);
      if (!(node.kind === 'card' && node.folded)) {
        node.height = Math.round(height);
      }
      this.spatial.upsert(node.id, nodeRect(node));
      this.routesDirty = true;
      this.emitRender();
      return;
    }

    if (this.gesture.kind === 'resizeGroup') {
      const { bboxOrigin, memberOrigins, handle, startWorld } = this.gesture;
      const dx = world.x - startWorld.x;
      const dy = world.y - startWorld.y;
      const minGroupW = 120;
      const minGroupH = 80;

      let { x, y, width, height } = bboxOrigin;
      if (handle.includes('e')) width = Math.max(minGroupW, bboxOrigin.width + dx);
      if (handle.includes('s')) height = Math.max(minGroupH, bboxOrigin.height + dy);
      if (handle.includes('w')) {
        const nextW = Math.max(minGroupW, bboxOrigin.width - dx);
        x = bboxOrigin.x + (bboxOrigin.width - nextW);
        width = nextW;
      }
      if (handle.includes('n')) {
        const nextH = Math.max(minGroupH, bboxOrigin.height - dy);
        y = bboxOrigin.y + (bboxOrigin.height - nextH);
        height = nextH;
      }

      const isCornerGroup = handle === 'nw' || handle === 'ne' || handle === 'se' || handle === 'sw';
      if (shiftKey && isCornerGroup && bboxOrigin.width > 0 && bboxOrigin.height > 0) {
        const aspect = bboxOrigin.width / bboxOrigin.height;
        const scaleW = width / bboxOrigin.width;
        const scaleH = height / bboxOrigin.height;
        const uniform = Math.abs(scaleW - 1) >= Math.abs(scaleH - 1) ? scaleW : scaleH;
        const minScale = Math.max(minGroupW / bboxOrigin.width, minGroupH / bboxOrigin.height);
        const s = Math.max(minScale, uniform);
        width = bboxOrigin.width * s;
        height = width / aspect;
        if (handle.includes('w')) x = bboxOrigin.x + bboxOrigin.width - width;
        if (handle.includes('n')) y = bboxOrigin.y + bboxOrigin.height - height;
      }

      const scaleX = width / Math.max(1, bboxOrigin.width);
      const scaleY = height / Math.max(1, bboxOrigin.height);
      for (const [id, orig] of memberOrigins) {
        const node = this.nodeMap.get(id);
        if (!node) continue;
        const minW = node.kind === 'section' ? 220 : node.kind === 'card' ? 180 : 64;
        const minH = node.kind === 'section' ? 140 : node.kind === 'card' ? (node.folded ? 72 : 100) : 44;
        node.x = Math.round(x + (orig.x - bboxOrigin.x) * scaleX);
        node.y = Math.round(y + (orig.y - bboxOrigin.y) * scaleY);
        node.width = Math.max(minW, Math.round(orig.width * scaleX));
        if (!(node.kind === 'card' && node.folded)) {
          node.height = Math.max(minH, Math.round(orig.height * scaleY));
        }
        this.spatial.upsert(id, nodeRect(node));
      }
      this.routesDirty = true;
      this.emitRender();
      return;
    }

    if (this.gesture.kind === 'connect') {
      if (!this.gesture.dragged && Math.hypot(screenX - this.gesture.startScreen.x, screenY - this.gesture.startScreen.y) >= 6) {
        this.gesture.dragged = true;
      }
      const draft = this.gesture.draft;
      draft.currentPoint = world;

      // Detect magnetic target node port under pointer (cardinal midpoint snap + continuous border slide).
      const targetPort = this.resolveConnectPortAt(world, draft.sourceId);
      if (targetPort) {
        draft.targetId = targetPort.nodeId;
        draft.targetSide = targetPort.side;
        draft.targetAnchor = targetPort.snappedMidpoint ? undefined : targetPort.ratio;
        draft.targetSnappedMidpoint = targetPort.snappedMidpoint;
        draft.snappedPoint = targetPort.point;
      } else {
        draft.targetId = undefined;
        draft.targetSide = undefined;
        draft.targetAnchor = undefined;
        draft.targetSnappedMidpoint = undefined;
        draft.snappedPoint = undefined;
      }
      this.emitRender();
      return;
    }

    if (this.gesture.kind === 'dragEdgeHandle') {
      const edge = this.edgeMap.get(this.gesture.edgeId);
      if (!edge) return;
      const fromNode = this.nodeMap.get(edge.from);
      const toNode = this.nodeMap.get(edge.to);
      if (!fromNode || !toNode) return;
      const snapTol = Math.max(4, 6 / this.viewport.zoom);

      if (this.gesture.edgeType === 'step') {
        const res = dragStepSegment(this.gesture.basePoints, this.gesture.activeIndex, world, snapTol);
        edge.waypoints = res.waypoints.length > 0 ? res.waypoints : undefined;
        // Once a 2-point/3-point line splits into a multi-segment bridge, track the split geometry for smooth continuous dragging.
        if (this.gesture.basePoints.length <= 3 && res.waypoints.length > 0) {
          this.gesture.basePoints = [this.gesture.basePoints[0], ...res.waypoints, this.gesture.basePoints.at(-1)!];
          this.gesture.activeIndex = res.activeSegmentIndex;
        } else if (res.waypoints.length > 0) {
          this.gesture.basePoints = [this.gesture.basePoints[0], ...res.waypoints, this.gesture.basePoints.at(-1)!];
        }
      } else if (this.gesture.edgeType === 'bezier') {
        const routed = this.getRoutedEdges().get(edge.id);
        if (routed) {
          edge.curveOffset = computeBezierCurveOffset(routed.start, routed.end, routed.fromSide, routed.toSide, world, snapTol);
        }
      } else if (this.gesture.edgeType === 'straight') {
        const currentWaypoints = edge.waypoints ? edge.waypoints.map(p => ({ ...p })) : [];
        if (this.gesture.handleKind === 'segment') {
          currentWaypoints.splice(this.gesture.activeIndex, 0, { x: Math.round(world.x), y: Math.round(world.y) });
          this.gesture.handleKind = 'waypoint';
          edge.waypoints = currentWaypoints;
        } else if (this.gesture.activeIndex >= 0 && this.gesture.activeIndex < currentWaypoints.length) {
          currentWaypoints[this.gesture.activeIndex] = { x: Math.round(world.x), y: Math.round(world.y) };
          edge.waypoints = currentWaypoints;
        }
      }

      this.routesDirty = true;
      this.emitRender();
      return;
    }

    if (this.gesture.kind === 'pen') {
      const pts = this.gesture.draft.points;
      const last = pts.at(-1);
      if (!last || Math.hypot(world.x - last.x, world.y - last.y) >= 3 / this.viewport.zoom) {
        pts.push(world);
        this.emitRender();
      }
      return;
    }

    // Idle hover tracking: box-creation tools follow cursor with a live placement ghost.
    if (!this.spacePan && (this.toolMode === 'text' || this.toolMode === 'sticky' || this.toolMode === 'shape' || this.toolMode === 'section')) {
      this.setCursor('crosshair');
      this.placementCursorWorld = world;
      this.connectHoverPort = null;
      this.hoveredNodeId = null;
      this.hoveredEdgeId = null;
      this.hoveredEdgeHandle = null;
      this.quickGhost = null;
      this.emitRender();
      return;
    }

    const hadPlacement = this.placementCursorWorld !== null;
    this.placementCursorWorld = null;

    // In Connect mode track magnetic node ports; otherwise track cursor, hover contour & quick ghost.
    if (this.toolMode === 'connect' && !this.spacePan) {
      this.setCursor('crosshair');
      const prevPort = this.connectHoverPort;
      const nextPort = this.resolveConnectPortAt(world);
      this.connectHoverPort = nextPort;
      this.hoveredNodeId = nextPort?.nodeId ?? null;
      this.hoveredEdgeId = null;
      this.hoveredEdgeHandle = null;
      this.quickGhost = null;
      const portChanged =
        prevPort?.nodeId !== nextPort?.nodeId
        || prevPort?.side !== nextPort?.side
        || prevPort?.snappedMidpoint !== nextPort?.snappedMidpoint
        || prevPort?.ratio !== nextPort?.ratio;
      if (portChanged) this.emitRender();
      return;
    }

    const prevPort = this.connectHoverPort;
    this.connectHoverPort = null;

    const hit = this.hitTest(screenX, screenY);
    this.setCursor(cursorForHit(hit, this.toolMode, this.spacePan));

    const prevHoveredNode = this.hoveredNodeId;
    const prevHoveredEdge = this.hoveredEdgeId;
    const prevHoveredHandle = this.hoveredEdgeHandle;
    const prevGhost = this.quickGhost;

    if (hit.kind === 'edge-handle') {
      this.hoveredNodeId = null;
      this.hoveredEdgeId = hit.edgeId;
      this.hoveredEdgeHandle = { edgeId: hit.edgeId, kind: hit.handle.kind, index: hit.handle.index };
      this.quickGhost = null;
    } else if (hit.kind === 'quick-anchor') {
      this.hoveredNodeId = hit.nodeId;
      this.hoveredEdgeId = null;
      this.hoveredEdgeHandle = null;
      const src = this.nodeMap.get(hit.nodeId)!;
      const rect = this.computeQuickCreateRect(src, hit.side);
      const opp = oppositeSide(hit.side) ?? 'left';
      this.quickGhost = {
        sourceId: hit.nodeId,
        side: hit.side,
        rect,
        fromPoint: sideAnchorPoint(nodeRect(src), hit.side),
        toPoint: sideAnchorPoint(rect, opp),
      };
    } else if (hit.kind === 'node') {
      this.hoveredNodeId = hit.nodeId;
      this.hoveredEdgeId = null;
      this.hoveredEdgeHandle = null;
      this.quickGhost = null;
    } else if (hit.kind === 'edge') {
      this.hoveredNodeId = null;
      this.hoveredEdgeId = hit.edgeId;
      this.hoveredEdgeHandle = null;
      this.quickGhost = null;
    } else {
      this.hoveredNodeId = null;
      this.hoveredEdgeId = null;
      this.hoveredEdgeHandle = null;
      this.quickGhost = null;
    }

    const handleChanged =
      prevHoveredHandle?.edgeId !== this.hoveredEdgeHandle?.edgeId
      || prevHoveredHandle?.kind !== this.hoveredEdgeHandle?.kind
      || prevHoveredHandle?.index !== this.hoveredEdgeHandle?.index;

    if (hadPlacement || prevPort !== null || prevHoveredNode !== this.hoveredNodeId || prevHoveredEdge !== this.hoveredEdgeId || handleChanged || prevGhost !== this.quickGhost) {
      this.emitRender();
    }
  }

  handlePointerUp(input: { screenX: number; screenY: number }): void {
    const g = this.gesture;
    this.gesture = { kind: 'none' };
    this.snapGuides = [];
    this.distanceGuides = [];
    this.hoveredSectionDropId = null;

    if (g.kind === 'none') return;

    if (g.kind === 'pan') {
      this.setCursor(cursorForHit({ kind: 'pane' }, this.toolMode, this.spacePan));
      this.emitUi();
      return;
    }

    if (g.kind === 'marquee') {
      this.emitRender();
      this.emitUi();
      return;
    }

    if (g.kind === 'dragNodes') {
      if (!g.moved) {
        this.emitRender();
        this.emitUi();
        return;
      }
      if (g.altDuplicate) {
        // Restore originals and create duplicates at the dropped positions.
        const droppedPositions = new Map<string, Point>();
        for (const id of g.dragIds) {
          const n = this.nodeMap.get(id);
          if (n) droppedPositions.set(id, { x: n.x, y: n.y });
        }
        this.replaceScene(g.before.nodes, g.before.edges);
        const newIds: string[] = [];
        let maxZ = this.nextForegroundZ();
        for (const id of g.dragIds) {
          const src = this.nodeMap.get(id);
          const pos = droppedPositions.get(id);
          if (!src || !pos) continue;
          const copyId = this.generateId();
          const copy: SceneNode = {
            ...src,
            id: copyId,
            x: pos.x,
            y: pos.y,
            zIndex: src.kind === 'section' ? this.nextSectionZ() : maxZ++,
            style: { ...src.style },
            ...(src.card ? { card: { ...src.card } } : {}),
            ...(src.points ? { points: src.points.map(p => ({ ...p })) } : {}),
            ...(src.extra ? { extra: { ...src.extra } } : {}),
          };
          this.nodeMap.set(copyId, copy);
          newIds.push(copyId);
        }
        this.selectedNodeIds = new Set(newIds);
        this.commitSnapshot('duplicate-drag', g.before);
        return;
      }
      for (const id of g.dragIds) {
        const n = this.nodeMap.get(id);
        if (n) this.nodeMap.set(id, { ...n });
      }
      this.commitSnapshot('move', g.before);
      return;
    }

    if (g.kind === 'resizeNode') {
      const n = this.nodeMap.get(g.nodeId);
      if (n) this.nodeMap.set(g.nodeId, { ...n });
      this.commitSnapshot('resize', g.before);
      return;
    }

    if (g.kind === 'resizeGroup') {
      for (const id of g.memberOrigins.keys()) {
        const n = this.nodeMap.get(id);
        if (n) this.nodeMap.set(id, { ...n });
      }
      this.commitSnapshot('resize-group', g.before);
      return;
    }

    if (g.kind === 'drawBox') {
      const minW = g.tool === 'section' ? 220 : 80;
      const minH = g.tool === 'section' ? 140 : 48;
      let id: string;
      if (g.dragged) {
        const x = Math.min(g.startWorld.x, g.currentWorld.x);
        const y = Math.min(g.startWorld.y, g.currentWorld.y);
        const w = Math.max(minW, Math.abs(g.currentWorld.x - g.startWorld.x));
        const h = Math.max(minH, Math.abs(g.currentWorld.y - g.startWorld.y));
        id = this.addNode({
          kind: g.tool,
          position: { x: x + w / 2, y: y + h / 2 },
          width: w,
          height: h,
          shapeKind: g.shapeKind,
        });
      } else {
        id = this.addNode({
          kind: g.tool,
          position: g.startWorld,
          shapeKind: g.shapeKind,
        });
      }
      this.toolMode = 'select';
      this.selectNodes([id]);
      if (g.tool === 'text' || g.tool === 'sticky' || g.tool === 'shape') {
        this.setEditingNode(id);
      }
      return;
    }

    if (g.kind === 'connect') {
      const { draft, dragged, fromQuickHandle, reconnectEdgeId, reconnectEnd } = g;
      if (fromQuickHandle && !dragged) {
        // Clean click on quick-create handle → instant connected node!
        this.quickCreateFrom(draft.sourceId, draft.sourceSide);
        return;
      }

      if (reconnectEdgeId && reconnectEnd) {
        if (draft.targetId && draft.targetId !== draft.sourceId) {
          const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
          const edge = this.edgeMap.get(reconnectEdgeId);
          if (edge) {
            const nextEdge: SceneEdge = reconnectEnd === 'from'
              ? {
                  ...edge,
                  from: draft.targetId,
                  fromSide: draft.targetSide,
                  fromAnchor: draft.targetAnchor,
                  waypoints: undefined,
                }
              : {
                  ...edge,
                  to: draft.targetId,
                  toSide: draft.targetSide,
                  toAnchor: draft.targetAnchor,
                  waypoints: undefined,
                };
            this.edgeMap.set(reconnectEdgeId, nextEdge);
            this.replaceScene([...this.nodeMap.values()], [...this.edgeMap.values()]);
            this.selectedEdgeId = reconnectEdgeId;
            this.selectedNodeIds.clear();
            this.setCursor(cursorForHit({ kind: 'pane' }, this.toolMode, this.spacePan));
            this.commitSnapshot('reconnect-edge', before);
            return;
          }
        }
        this.setCursor(cursorForHit({ kind: 'pane' }, this.toolMode, this.spacePan));
        this.emitRender();
        this.emitUi();
        return;
      }

      if (draft.targetId) {
        const createdId = this.addEdge(
          draft.sourceId,
          draft.targetId,
          draft.sourceSide,
          draft.targetSide,
          draft.sourceAnchor,
          draft.targetAnchor,
        );
        if (this.toolMode === 'connect') this.toolMode = 'select';
        if (createdId) {
          this.selectedEdgeId = createdId;
          this.selectedNodeIds.clear();
          this.editingNodeId = null;
        }
        this.setCursor(cursorForHit({ kind: 'pane' }, this.toolMode, this.spacePan));
        this.emitRender();
        this.emitUi();
        return;
      }

      // Dropped connector onto empty canvas → pop up KOS semantic Quick-Create menu!
      if (dragged) {
        const worldPos = screenToWorld(this.viewport, input.screenX, input.screenY);
        this.quickDrop = {
          sourceId: draft.sourceId,
          sourceSide: draft.sourceSide,
          worldPos,
          screenPos: { x: input.screenX, y: input.screenY },
        };
        if (this.toolMode === 'connect') this.toolMode = 'select';
        this.setCursor(cursorForHit({ kind: 'pane' }, this.toolMode, this.spacePan));
        this.emitRender();
        this.emitUi();
        return;
      }

      this.emitRender();
      this.emitUi();
      return;
    }

    if (g.kind === 'dragEdgeHandle') {
      this.commitSnapshot('reshape-edge', g.before);
      return;
    }

    if (g.kind === 'pen') {
      const pts = g.draft.points;
      if (pts.length >= 2) {
        const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
        const minX = Math.min(...pts.map(p => p.x));
        const minY = Math.min(...pts.map(p => p.y));
        const maxX = Math.max(...pts.map(p => p.x));
        const maxY = Math.max(...pts.map(p => p.y));
        const pad = 8;
        const x = Math.round(minX - pad);
        const y = Math.round(minY - pad);
        const width = Math.max(24, Math.round(maxX - minX + pad * 2));
        const height = Math.max(24, Math.round(maxY - minY + pad * 2));
        const normalized = pts.map(p => ({ x: p.x - x, y: p.y - y }));
        const id = this.generateId();
        this.nodeMap.set(id, {
          id,
          kind: 'pen',
          x,
          y,
          width,
          height,
          zIndex: this.nextForegroundZ(),
          points: normalized,
          style: { color: undefined, strokeStyle: 'solid', strokeWidth: 2, opacity: 100 },
        });
        this.commitSnapshot('pen-stroke', before);
      } else {
        this.emitRender();
        this.emitUi();
      }
    }
  }

  // ---- High-Level Scene Commands ----

  private nextSectionZ(): number {
    let max = -1;
    for (const n of this.nodeMap.values()) if (n.kind === 'section' && n.zIndex > max) max = n.zIndex;
    return max + 1;
  }

  private nextForegroundZ(): number {
    let max = 99;
    for (const n of this.nodeMap.values()) if (n.kind !== 'section' && n.zIndex > max) max = n.zIndex;
    return max + 1;
  }

  addNode(params: {
    kind: NodeKind;
    position?: Point;
    card?: CardRef;
    text?: string;
    shapeKind?: ShapeKind;
    width?: number;
    height?: number;
    color?: string;
    aiRequest?: string;
    wrapSelected?: boolean;
  }): string {
    const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    const kind = params.kind;
    const center = params.position ?? screenToWorld(this.viewport, this.viewSize.width / 2, this.viewSize.height / 2);

    let width = params.width ?? (
      kind === 'section' ? 620
      : kind === 'card' ? 280
      : kind === 'sticky' ? 210
      : kind === 'shape' ? 160
      : 240
    );
    let height = params.height ?? (
      kind === 'section' ? 400
      : kind === 'card' ? 240
      : kind === 'sticky' ? 180
      : kind === 'shape' ? 88
      : 120
    );
    let x = center.x - width / 2;
    let y = center.y - height / 2;

    if (!params.position) {
      const chosen = this.selectedNodeIds;
      const content = this.orderedNodesCache.filter(item =>
        item.kind !== 'section' && (kind !== 'section' || !params.wrapSelected || !chosen.size || chosen.has(item.id)),
      );
      if (kind === 'section' && params.wrapSelected && content.length > 0) {
        x = Math.min(...content.map(item => item.x)) - 32;
        y = Math.min(...content.map(item => item.y)) - 64;
        width = Math.max(...content.map(item => item.x + item.width)) - x + 32;
        height = Math.max(...content.map(item => item.y + nodeVisualHeight(item))) - y + 32;
      } else if (content.length > 0) {
        for (let step = 0; step < 12; step++) {
          const overlaps = content.some(item => Math.abs(item.x - x) < 28 && Math.abs(item.y - y) < 28);
          if (!overlaps) break;
          x += 36;
          y += 36;
        }
      }
    }

    const id = this.generateId();
    const defaultColor = params.color ?? (kind === 'sticky' ? '2' : kind === 'shape' ? '5' : undefined);
    const node: SceneNode = {
      id,
      kind,
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(width),
      height: Math.round(height),
      zIndex: kind === 'section' ? this.nextSectionZ() : this.nextForegroundZ(),
      ...(params.card ? { card: { ...params.card } } : {}),
      ...(kind !== 'card' ? { text: params.text ?? '' } : {}),
      ...(kind === 'shape' ? { shapeKind: params.shapeKind ?? 'rect' } : {}),
      ...(params.aiRequest ? { aiRequest: params.aiRequest } : {}),
      style: {
        color: defaultColor,
        strokeStyle: 'solid',
        strokeWidth: kind === 'shape' ? 2 : 1,
        opacity: 100,
      },
    };

    this.nodeMap.set(id, node);
    this.commitSnapshot(`add-${kind}`, before);
    return id;
  }

  private resolveConnectPortAt(world: Point, excludeNodeId?: string): ConnectHoverPort | null {
    const pad = 14 / Math.max(0.25, this.viewport.zoom);
    const candidates = this.spatial.queryPoint(world.x, world.y, pad)
      .map(id => this.nodeMap.get(id))
      .filter((n): n is SceneNode => !!n && n.id !== excludeNodeId && n.kind !== 'section' && n.kind !== 'pen')
      .sort((a, b) => b.zIndex - a.zIndex);

    const target = candidates.find(n => pointInRect(world.x, world.y, nodeRect(n), pad));
    if (!target) return null;
    const projected = projectPointToNodePort(nodeRect(target), world, this.viewport.zoom);
    return {
      nodeId: target.id,
      side: projected.side,
      ratio: projected.ratio,
      snappedMidpoint: projected.snappedMidpoint,
      point: projected.point,
    };
  }

  addEdge(
    from: string,
    to: string,
    fromSide?: Side,
    toSide?: Side,
    fromAnchor?: number,
    toAnchor?: number,
  ): string | null {
    if (from === to || !this.nodeMap.has(from) || !this.nodeMap.has(to)) return null;
    const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    const id = this.generateId();
    const edge: SceneEdge = {
      id,
      from,
      to,
      fromSide,
      toSide,
      ...(fromAnchor !== undefined ? { fromAnchor } : {}),
      ...(toAnchor !== undefined ? { toAnchor } : {}),
      style: readEdgeStyle(),
    };
    this.edgeMap.set(id, edge);
    this.linkMap.set(id, { startNodeId: from, endNodeId: to });
    this.addNodeLinkIndex(from, id);
    this.addNodeLinkIndex(to, id);
    this.commitSnapshot('add-edge', before);
    return id;
  }

  quickCreateFrom(sourceId: string, side: Side, options?: { kind?: NodeKind; card?: CardRef; position?: Point }): string | null {
    const src = this.nodeMap.get(sourceId);
    if (!src) return null;
    const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    const kind: NodeKind = options?.kind ?? (src.kind === 'shape' ? 'shape' : src.kind === 'sticky' ? 'sticky' : 'text');
    const rect = options?.position
      ? {
          x: Math.round(options.position.x - (kind === 'card' ? 140 : kind === 'shape' ? 80 : 120)),
          y: Math.round(options.position.y - (kind === 'card' ? 120 : kind === 'shape' ? 44 : 60)),
          width: kind === 'card' ? 280 : kind === 'shape' ? 160 : kind === 'sticky' ? 210 : 240,
          height: kind === 'card' ? 240 : kind === 'shape' ? 88 : kind === 'sticky' ? 180 : 120,
        }
      : this.computeQuickCreateRect(src, side);

    const newId = this.generateId();
    const newNode: SceneNode = {
      id: newId,
      kind,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      zIndex: this.nextForegroundZ(),
      ...(options?.card ? { card: { ...options.card } } : {}),
      ...(kind !== 'card' ? { text: '' } : {}),
      ...(kind === 'shape' ? { shapeKind: src.shapeKind ?? 'rect' } : {}),
      style: {
        color: kind === 'sticky' ? (src.style.color ?? '2') : kind === 'shape' ? (src.style.color ?? '5') : src.style.color,
        strokeStyle: src.style.strokeStyle,
        strokeWidth: kind === 'shape' ? 2 : 1,
        opacity: 100,
      },
    };
    this.nodeMap.set(newId, newNode);

    const edgeId = this.generateId();
    const edge: SceneEdge = {
      id: edgeId,
      from: sourceId,
      to: newId,
      fromSide: side,
      toSide: oppositeSide(side),
      style: readEdgeStyle(),
    };
    this.edgeMap.set(edgeId, edge);
    this.linkMap.set(edgeId, { startNodeId: sourceId, endNodeId: newId });
    this.addNodeLinkIndex(sourceId, edgeId);
    this.addNodeLinkIndex(newId, edgeId);

    this.selectedNodeIds = new Set([newId]);
    this.selectedEdgeId = null;
    this.quickDrop = null;
    this.quickGhost = null;
    if (kind !== 'card') this.editingNodeId = newId;

    this.commitSnapshot('quick-create', before);
    return newId;
  }

  updateNode(id: string, patch: Partial<Pick<SceneNode, 'text' | 'folded' | 'previewPage' | 'card' | 'locked' | 'shapeKind'>>, options?: { mergeKey?: string; recordHistory?: boolean }): void {
    const node = this.nodeMap.get(id);
    if (!node) return;
    const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    this.nodeMap.set(id, { ...node, ...patch });
    this.commitSnapshot('update-node', before, options);
  }

  toggleLockNodes(ids: readonly string[]): boolean {
    const nodes = ids.map(id => this.nodeMap.get(id)).filter((n): n is SceneNode => !!n);
    if (!nodes.length) return false;
    const nextLocked = nodes.some(n => !n.locked);
    const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    for (const node of nodes) {
      this.nodeMap.set(node.id, { ...node, locked: nextLocked });
    }
    this.commitSnapshot(nextLocked ? 'lock-nodes' : 'unlock-nodes', before);
    return nextLocked;
  }

  patchNodesStyle(ids: readonly string[], patch: Partial<NodeStyle>, mergeKey?: string): void {
    const valid = ids.filter(id => this.nodeMap.has(id));
    if (!valid.length) return;
    const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    for (const id of valid) {
      const node = this.nodeMap.get(id)!;
      this.nodeMap.set(id, { ...node, style: { ...node.style, ...patch } });
    }
    this.commitSnapshot('style-nodes', before, { mergeKey });
  }

  patchEdge(edgeId: string, patch: { style?: Partial<EdgeStyle>; label?: string }, mergeKey?: string): void {
    const edge = this.edgeMap.get(edgeId);
    if (!edge) return;
    const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    let nextEdge: SceneEdge = { ...edge };
    if (patch.style) {
      const typeChanged = patch.style.edgeType && patch.style.edgeType !== edge.style.edgeType;
      nextEdge = {
        ...nextEdge,
        style: { ...edge.style, ...patch.style },
        ...(typeChanged ? { waypoints: undefined, curveOffset: undefined } : {}),
      };
    }
    if (patch.label !== undefined) nextEdge = { ...nextEdge, label: patch.label };
    this.edgeMap.set(edgeId, nextEdge);
    this.commitSnapshot('update-edge', before, { mergeKey });
  }

  /** Resets user-edited waypoints / curve bend back to automatic routing. */
  resetEdgePath(edgeId: string): void {
    const edge = this.edgeMap.get(edgeId);
    if (!edge || (!edge.waypoints?.length && !edge.curveOffset)) return;
    const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    this.edgeMap.set(edgeId, { ...edge, waypoints: undefined, curveOffset: undefined });
    this.commitSnapshot('reset-edge-path', before);
  }

  reverseEdge(edgeId: string): void {
    const edge = this.edgeMap.get(edgeId);
    if (!edge) return;
    const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    if (edge.style.fromEnd !== edge.style.toEnd) {
      this.edgeMap.set(edgeId, {
        ...edge,
        style: { ...edge.style, fromEnd: edge.style.toEnd, toEnd: edge.style.fromEnd },
      });
    } else {
      const { from, to, fromSide, toSide, fromAnchor, toAnchor } = edge;
      this.edgeMap.set(edgeId, {
        ...edge,
        from: to,
        to: from,
        fromSide: toSide,
        toSide: fromSide,
        fromAnchor: toAnchor,
        toAnchor: fromAnchor,
      });
      this.replaceScene([...this.nodeMap.values()], [...this.edgeMap.values()]);
    }
    this.commitSnapshot('reverse-edge', before);
  }

  removeNodes(ids: readonly string[]): void {
    const idSet = new Set(ids.filter(id => this.nodeMap.has(id)));
    if (!idSet.size) return;
    const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    for (const id of idSet) this.nodeMap.delete(id);
    for (const [edgeId, edge] of [...this.edgeMap.entries()]) {
      if (idSet.has(edge.from) || idSet.has(edge.to)) this.edgeMap.delete(edgeId);
    }
    for (const id of idSet) this.selectedNodeIds.delete(id);
    if (this.editingNodeId && idSet.has(this.editingNodeId)) this.editingNodeId = null;
    if (this.selectedEdgeId && !this.edgeMap.has(this.selectedEdgeId)) this.selectedEdgeId = null;
    this.replaceScene([...this.nodeMap.values()], [...this.edgeMap.values()]);
    this.commitSnapshot('remove-nodes', before);
  }

  removeEdge(edgeId: string): void {
    if (!this.edgeMap.has(edgeId)) return;
    const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    this.edgeMap.delete(edgeId);
    if (this.selectedEdgeId === edgeId) this.selectedEdgeId = null;
    if (this.editingEdgeId === edgeId) this.editingEdgeId = null;
    this.replaceScene([...this.nodeMap.values()], [...this.edgeMap.values()]);
    this.commitSnapshot('remove-edge', before);
  }

  duplicateNodes(ids: readonly string[]): string[] {
    const sources = ids.map(id => this.nodeMap.get(id)).filter((n): n is SceneNode => !!n);
    if (!sources.length) return [];
    const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    const created: string[] = [];
    let fgZ = this.nextForegroundZ();
    let secZ = this.nextSectionZ();
    for (const src of sources) {
      const id = this.generateId();
      this.nodeMap.set(id, {
        ...src,
        id,
        x: src.x + 28,
        y: src.y + 28,
        zIndex: src.kind === 'section' ? secZ++ : fgZ++,
        locked: false,
        style: { ...src.style },
        ...(src.card ? { card: { ...src.card } } : {}),
        ...(src.points ? { points: src.points.map(p => ({ ...p })) } : {}),
        ...(src.extra ? { extra: { ...src.extra } } : {}),
      });
      created.push(id);
    }
    this.selectedNodeIds = new Set(created);
    this.commitSnapshot('duplicate', before);
    return created;
  }

  reorderNode(id: string, action: LayerAction): void {
    const target = this.nodeMap.get(id);
    if (!target) return;
    const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    const isSec = target.kind === 'section';
    const tier = this.orderedNodesCache.filter(n => (n.kind === 'section') === isSec);
    const idx = tier.findIndex(n => n.id === id);
    if (idx < 0) return;
    const [moved] = tier.splice(idx, 1);
    if (action === 'back') tier.unshift(moved);
    else if (action === 'front') tier.push(moved);
    else if (action === 'backward') tier.splice(Math.max(0, idx - 1), 0, moved);
    else tier.splice(Math.min(tier.length, idx + 1), 0, moved);

    const base = isSec ? 0 : 100;
    tier.forEach((n, i) => {
      const nextZ = base + i;
      if (n.zIndex !== nextZ) this.nodeMap.set(n.id, { ...n, zIndex: nextZ });
    });
    this.commitSnapshot(`layer-${action}`, before);
  }

  alignSelected(mode: AlignMode): void {
    const ids = [...this.selectedNodeIds];
    const updates = alignSceneNodes(this.orderedNodesCache, ids, mode);
    if (!updates.length) return;
    const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    for (const u of updates) {
      const node = this.nodeMap.get(u.id);
      if (node && !node.locked) {
        this.nodeMap.set(u.id, { ...node, x: u.x, y: u.y });
      }
    }
    this.commitSnapshot(`align-${mode}`, before);
  }

  distributeSelected(axis: DistributeAxis): void {
    const ids = [...this.selectedNodeIds];
    const updates = distributeSceneNodes(this.orderedNodesCache, ids, axis);
    if (!updates.length) return;
    const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    for (const u of updates) {
      const node = this.nodeMap.get(u.id);
      if (node && !node.locked) {
        this.nodeMap.set(u.id, { ...node, x: u.x, y: u.y });
      }
    }
    this.commitSnapshot(`distribute-${axis}`, before);
  }

  /** Tidy all member nodes inside a section into a clean 2-column or 3-column grid. */
  tidySection(sectionId: string): void {
    const section = this.nodeMap.get(sectionId);
    if (!section || section.kind !== 'section') return;
    const members = this.getSectionMembers(section).filter(m => !m.locked);
    if (members.length < 2) return;
    const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    members.sort((a, b) => (Math.abs(a.y - b.y) > 40 ? a.y - b.y : a.x - b.x));
    const cols = members.length <= 2 ? members.length : Math.min(3, Math.ceil(Math.sqrt(members.length)));
    const padX = 28;
    const padTop = 58;
    const gap = 24;
    let curY = section.y + padTop;
    let maxRight = section.x + section.width;

    for (let rowStart = 0; rowStart < members.length; rowStart += cols) {
      const row = members.slice(rowStart, rowStart + cols);
      let curX = section.x + padX;
      let rowH = 0;
      for (const item of row) {
        this.nodeMap.set(item.id, { ...item, x: Math.round(curX), y: Math.round(curY) });
        curX += item.width + gap;
        rowH = Math.max(rowH, nodeVisualHeight(item));
      }
      maxRight = Math.max(maxRight, curX - gap + padX);
      curY += rowH + gap;
    }

    this.nodeMap.set(section.id, {
      ...section,
      width: Math.max(section.width, Math.round(maxRight - section.x)),
      height: Math.max(section.height, Math.round(curY - gap + 28 - section.y)),
    });
    this.commitSnapshot('tidy-section', before);
  }

  /** Converts a freeform text or sticky node in-place into a linked Knowledge Card. */
  promoteNodeToCard(nodeId: string, card: CardRef): void {
    const node = this.nodeMap.get(nodeId);
    if (!node || node.kind === 'card' || node.kind === 'section') return;
    const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    this.nodeMap.set(nodeId, {
      ...node,
      kind: 'card',
      card: { ...card },
      text: undefined,
      shapeKind: undefined,
      width: Math.max(node.width, 280),
      height: Math.max(node.height, 220),
    });
    this.editingNodeId = null;
    this.commitSnapshot('promote-to-card', before);
  }

  /** Nudges selected unlocked nodes by (dx, dy) with transaction coalescing for smooth arrow-key movement. */
  nudgeSelected(dx: number, dy: number): void {
    if (this.selectedNodeIds.size === 0 || (dx === 0 && dy === 0)) return;
    const moveIds = new Set<string>();
    for (const id of this.selectedNodeIds) {
      const n = this.nodeMap.get(id);
      if (!n || n.locked) continue;
      moveIds.add(id);
      if (n.kind === 'section') {
        for (const member of this.getSectionMembers(n)) {
          if (!member.locked) moveIds.add(member.id);
        }
      }
    }
    if (moveIds.size === 0) return;
    const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    for (const id of moveIds) {
      const n = this.nodeMap.get(id)!;
      this.nodeMap.set(id, { ...n, x: Math.round(n.x + dx), y: Math.round(n.y + dy) });
    }
    this.commitSnapshot('nudge', before, { mergeKey: `nudge:${[...moveIds].sort().join(',')}` });
  }

  /** Copies selected nodes and all internal edges between them into the engine clipboard. */
  copySelected(): number {
    if (this.selectedNodeIds.size === 0) return 0;
    const idSet = new Set(this.selectedNodeIds);
    // Include members of any copied section.
    for (const id of [...idSet]) {
      const n = this.nodeMap.get(id);
      if (n?.kind === 'section') {
        for (const member of this.getSectionMembers(n)) idSet.add(member.id);
      }
    }
    const nodes = this.orderedNodesCache
      .filter(n => idSet.has(n.id))
      .map(n => ({
        ...n,
        style: { ...n.style },
        ...(n.card ? { card: { ...n.card } } : {}),
        ...(n.points ? { points: n.points.map(p => ({ ...p })) } : {}),
        ...(n.extra ? { extra: { ...n.extra } } : {}),
      }));
    const edges = this.edgesCache
      .filter(e => idSet.has(e.from) && idSet.has(e.to))
      .map(e => ({
        ...e,
        style: { ...e.style },
        ...(e.extra ? { extra: { ...e.extra } } : {}),
      }));
    if (!nodes.length) return 0;
    this.clipboard = { nodes, edges, pasteCount: 0 };
    return nodes.length;
  }

  /** Pastes clipboard nodes and remaps internal edges, selecting the newly created subgraph. */
  pasteClipboard(offsetStep = 32): string[] {
    if (!this.clipboard || this.clipboard.nodes.length === 0) return [];
    const before = cloneSceneSnapshot(this.orderedNodesCache, this.edgesCache);
    this.clipboard.pasteCount += 1;
    const shift = offsetStep * this.clipboard.pasteCount;
    const idMap = new Map<string, string>();
    const created: string[] = [];
    let fgZ = this.nextForegroundZ();
    let secZ = this.nextSectionZ();

    for (const src of this.clipboard.nodes) {
      const newId = this.generateId();
      idMap.set(src.id, newId);
      this.nodeMap.set(newId, {
        ...src,
        id: newId,
        x: Math.round(src.x + shift),
        y: Math.round(src.y + shift),
        zIndex: src.kind === 'section' ? secZ++ : fgZ++,
        locked: false,
        style: { ...src.style },
        ...(src.card ? { card: { ...src.card } } : {}),
        ...(src.points ? { points: src.points.map(p => ({ ...p })) } : {}),
        ...(src.extra ? { extra: { ...src.extra } } : {}),
      });
      created.push(newId);
    }

    for (const srcEdge of this.clipboard.edges) {
      const from = idMap.get(srcEdge.from);
      const to = idMap.get(srcEdge.to);
      if (!from || !to) continue;
      const edgeId = this.generateId();
      this.edgeMap.set(edgeId, {
        ...srcEdge,
        id: edgeId,
        from,
        to,
        style: { ...srcEdge.style },
        ...(srcEdge.extra ? { extra: { ...srcEdge.extra } } : {}),
      });
    }

    this.replaceScene([...this.nodeMap.values()], [...this.edgeMap.values()]);
    this.selectedNodeIds = new Set(created);
    this.selectedEdgeId = null;
    this.commitSnapshot('paste', before);
    return created;
  }

  undo(): boolean {
    const prev = this.history.undo();
    if (!prev) return false;
    this.replaceScene(prev.nodes, prev.edges);
    this.editingNodeId = null;
    this.editingEdgeId = null;
    this.emitRender();
    this.emitUi();
    this.onCommit?.({ board: this.toBoard(), reason: 'undo' });
    return true;
  }

  redo(): boolean {
    const next = this.history.redo();
    if (!next) return false;
    this.replaceScene(next.nodes, next.edges);
    this.editingNodeId = null;
    this.editingEdgeId = null;
    this.emitRender();
    this.emitUi();
    this.onCommit?.({ board: this.toBoard(), reason: 'redo' });
    return true;
  }
}
