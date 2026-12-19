import type { BoardLink, Placement, Whiteboard } from '../../cards/model';
import { patchEdgeStyle, patchNodeStyle, readEdgeStyle, readNodeStyle } from '../../ui/whiteboardStyle';
import type { NodeKind, Point, SceneData, SceneEdge, SceneNode, ShapeKind, Side } from './types';

const isSide = (value: unknown): value is Side =>
  value === 'top' || value === 'right' || value === 'bottom' || value === 'left';

const isShapeKind = (value: unknown): value is ShapeKind =>
  value === 'rect' || value === 'diamond' || value === 'ellipse';

const parseAnchor = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0.05 && value <= 0.95 && Math.abs(value - 0.5) > 0.005
    ? Math.round(value * 100) / 100
    : undefined;

function parsePoint(raw: unknown): Point | undefined {
  if (Array.isArray(raw) && raw.length >= 2 && typeof raw[0] === 'number' && typeof raw[1] === 'number') {
    return { x: raw[0], y: raw[1] };
  }
  if (raw && typeof raw === 'object' && typeof (raw as Point).x === 'number' && typeof (raw as Point).y === 'number') {
    return { x: (raw as Point).x, y: (raw as Point).y };
  }
  return undefined;
}

function parsePoints(raw: unknown, minLen = 2): Point[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const pts: Point[] = [];
  for (const item of raw) {
    const p = parsePoint(item);
    if (p) pts.push(p);
  }
  return pts.length >= minLen ? pts : undefined;
}

function inferSceneKind(item: Placement): NodeKind {
  if (item.kind === 'card') return 'card';
  if (item.kind === 'section') return 'section';
  const kosKind = item.extra?.kosKind;
  if (kosKind === 'sticky') return 'sticky';
  if (kosKind === 'shape') return 'shape';
  if (kosKind === 'pen') return 'pen';
  return 'text';
}

/** Losslessly converts a JSON Canvas `Whiteboard` into an engine `SceneData`. */
export function boardToScene(board: Whiteboard): SceneData {
  const nodes: SceneNode[] = board.items.map((item, index) => {
    const kind = inferSceneKind(item);
    const style = readNodeStyle(item.extra);
    const shapeKind = kind === 'shape' ? (isShapeKind(item.extra?.shapeKind) ? item.extra.shapeKind : 'rect') : undefined;
    const points = kind === 'pen' ? parsePoints(item.extra?.points) : undefined;
    const locked = item.extra?.locked === true;

    return {
      id: item.id,
      kind,
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
      zIndex: kind === 'section' ? index : 100 + index,
      ...(item.card ? { card: { ...item.card } } : {}),
      ...(item.text !== undefined ? { text: item.text } : {}),
      ...(item.folded ? { folded: true } : {}),
      ...(item.previewPage !== undefined ? { previewPage: item.previewPage } : {}),
      ...(item.aiRequest ? { aiRequest: item.aiRequest } : {}),
      ...(shapeKind ? { shapeKind } : {}),
      ...(points ? { points } : {}),
      ...(locked ? { locked: true } : {}),
      style,
      ...(item.extra ? { extra: { ...item.extra } } : {}),
    };
  });

  const edges: SceneEdge[] = board.links.map(link => {
    const waypoints = parsePoints(link.extra?.waypoints, 1);
    const curveOffset = parsePoint(link.extra?.curveOffset);
    const fromAnchor = parseAnchor(link.extra?.kosFromAnchor);
    const toAnchor = parseAnchor(link.extra?.kosToAnchor);
    return {
      id: link.id,
      from: link.from,
      to: link.to,
      fromSide: isSide(link.extra?.fromSide) ? link.extra.fromSide : undefined,
      toSide: isSide(link.extra?.toSide) ? link.extra.toSide : undefined,
      ...(fromAnchor !== undefined ? { fromAnchor } : {}),
      ...(toAnchor !== undefined ? { toAnchor } : {}),
      ...(link.label !== undefined ? { label: link.label } : {}),
      ...(waypoints ? { waypoints } : {}),
      ...(curveOffset ? { curveOffset } : {}),
      style: readEdgeStyle(link.extra),
      ...(link.extra ? { extra: { ...link.extra } } : {}),
    };
  });

  return {
    nodes,
    edges,
    ...(board.canvas ? { canvas: board.canvas } : {}),
  };
}

/** Losslessly converts engine `SceneData` back to JSON Canvas 1.0 `Whiteboard`. */
export function sceneToBoard(scene: SceneData): Whiteboard {
  const ordered = [...scene.nodes].sort((a, b) => a.zIndex - b.zIndex);

  const items: Placement[] = ordered.map(node => {
    let extra = patchNodeStyle(node.extra, node.style);
    const ensureExtra = () => {
      if (!extra) extra = {};
      return extra;
    };

    if (node.kind === 'sticky' || node.kind === 'shape' || node.kind === 'pen') {
      ensureExtra().kosKind = node.kind;
    } else if (extra && 'kosKind' in extra) {
      delete extra.kosKind;
    }

    if (node.kind === 'shape') {
      ensureExtra().shapeKind = node.shapeKind ?? 'rect';
    } else if (extra && 'shapeKind' in extra) {
      delete extra.shapeKind;
    }

    if (node.kind === 'pen' && node.points) {
      ensureExtra().points = node.points.map(p => [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]);
    } else if (extra && 'points' in extra) {
      delete extra.points;
    }

    if (node.locked) {
      ensureExtra().locked = true;
    } else if (extra && 'locked' in extra) {
      delete extra.locked;
    }

    if (extra && Object.keys(extra).length === 0) extra = undefined;

    const placementKind: Placement['kind'] =
      node.kind === 'card' ? 'card' : node.kind === 'section' ? 'section' : 'text';

    return {
      id: node.id,
      kind: placementKind,
      x: Math.round(node.x),
      y: Math.round(node.y),
      width: Math.max(20, Math.round(node.width)),
      height: Math.max(20, Math.round(node.height)),
      ...(node.card ? { card: { ...node.card } } : {}),
      ...(placementKind !== 'card' ? { text: node.text ?? '' } : {}),
      ...(node.folded ? { folded: true } : {}),
      ...(node.previewPage !== undefined ? { previewPage: node.previewPage } : {}),
      ...(node.aiRequest ? { aiRequest: node.aiRequest } : {}),
      ...(extra ? { extra } : {}),
    };
  });

  const links: BoardLink[] = scene.edges.map(edge => {
    let extra = patchEdgeStyle(edge.extra, edge.style);
    const ensureExtra = () => {
      if (!extra) extra = {};
      return extra;
    };
    if (edge.fromSide) ensureExtra().fromSide = edge.fromSide;
    else if (extra && 'fromSide' in extra) delete extra.fromSide;

    if (edge.toSide) ensureExtra().toSide = edge.toSide;
    else if (extra && 'toSide' in extra) delete extra.toSide;

    if (edge.fromAnchor !== undefined && Math.abs(edge.fromAnchor - 0.5) > 0.005) {
      ensureExtra().kosFromAnchor = Math.round(edge.fromAnchor * 100) / 100;
    } else if (extra && 'kosFromAnchor' in extra) {
      delete extra.kosFromAnchor;
    }

    if (edge.toAnchor !== undefined && Math.abs(edge.toAnchor - 0.5) > 0.005) {
      ensureExtra().kosToAnchor = Math.round(edge.toAnchor * 100) / 100;
    } else if (extra && 'kosToAnchor' in extra) {
      delete extra.kosToAnchor;
    }

    if (edge.waypoints && edge.waypoints.length > 0) {
      ensureExtra().waypoints = edge.waypoints.map(p => [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]);
    } else if (extra && 'waypoints' in extra) {
      delete extra.waypoints;
    }

    if (edge.curveOffset && (Math.abs(edge.curveOffset.x) > 0.5 || Math.abs(edge.curveOffset.y) > 0.5)) {
      ensureExtra().curveOffset = [Math.round(edge.curveOffset.x * 10) / 10, Math.round(edge.curveOffset.y * 10) / 10];
    } else if (extra && 'curveOffset' in extra) {
      delete extra.curveOffset;
    }

    if (extra && Object.keys(extra).length === 0) extra = undefined;

    return {
      id: edge.id,
      from: edge.from,
      to: edge.to,
      ...(edge.label ? { label: edge.label } : {}),
      ...(extra ? { extra } : {}),
    };
  });

  return {
    version: 1,
    items,
    links,
    ...(scene.canvas ? { canvas: scene.canvas } : {}),
  };
}
