import {
  nodeRect,
  pointInRect,
  type EdgeControlHandle,
  type Point,
  type Rect,
  type RoutedEdge,
  type SceneEdge,
  type SceneNode,
  type Side,
} from './types';

export function sideAnchorPoint(rect: Rect, side: Side, ratio = 0.5): Point {
  if (side === 'top') return { x: rect.x + rect.width * ratio, y: rect.y };
  if (side === 'bottom') return { x: rect.x + rect.width * ratio, y: rect.y + rect.height };
  if (side === 'left') return { x: rect.x, y: rect.y + rect.height * ratio };
  return { x: rect.x + rect.width, y: rect.y + rect.height * ratio };
}

export function sideNormal(side: Side): Point {
  if (side === 'top') return { x: 0, y: -1 };
  if (side === 'bottom') return { x: 0, y: 1 };
  if (side === 'left') return { x: -1, y: 0 };
  return { x: 1, y: 0 };
}

export function inferFacingSides(fromRect: Rect, toRect: Rect): { fromSide: Side; toSide: Side } {
  const fc = { x: fromRect.x + fromRect.width / 2, y: fromRect.y + fromRect.height / 2 };
  const tc = { x: toRect.x + toRect.width / 2, y: toRect.y + toRect.height / 2 };
  const dx = tc.x - fc.x;
  const dy = tc.y - fc.y;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? { fromSide: 'right', toSide: 'left' } : { fromSide: 'left', toSide: 'right' };
  }
  return dy >= 0 ? { fromSide: 'bottom', toSide: 'top' } : { fromSide: 'top', toSide: 'bottom' };
}

export function nearestSideOnRect(rect: Rect, point: Point): Side {
  const sides: Side[] = ['top', 'right', 'bottom', 'left'];
  let best: Side = 'right';
  let bestDist = Infinity;
  for (const side of sides) {
    const anchor = sideAnchorPoint(rect, side);
    const d = Math.hypot(point.x - anchor.x, point.y - anchor.y);
    if (d < bestDist) {
      bestDist = d;
      best = side;
    }
  }
  return best;
}

/**
 * Projects a world pointer onto a node's border for Feishu-style connector attachment:
 * - Within `snapTol` of any cardinal midpoint (or deep inside the node interior): snaps cleanly to `ratio = 0.5`.
 * - Along a border segment away from midpoints: slides continuously along `[0.08, 0.92]` so users can
 *   attach connectors anywhere on the border while all 4 midpoint ports remain visible.
 */
export function projectPointToNodePort(
  rect: Rect,
  world: Point,
  zoom: number,
): { side: Side; ratio: number; snappedMidpoint: boolean; point: Point } {
  const safeZoom = Math.max(0.25, zoom);
  const midSnapTol = 14 / safeZoom;
  const borderBandTol = 14 / safeZoom;

  // 1. Direct magnetic snap to any of the 4 cardinal midpoints first.
  const sides: Side[] = ['top', 'right', 'bottom', 'left'];
  let closestMidSide: Side = 'right';
  let closestMidDist = Infinity;
  for (const side of sides) {
    const mp = sideAnchorPoint(rect, side, 0.5);
    const d = Math.hypot(world.x - mp.x, world.y - mp.y);
    if (d < closestMidDist) {
      closestMidDist = d;
      closestMidSide = side;
    }
  }
  if (closestMidDist <= midSnapTol) {
    return {
      side: closestMidSide,
      ratio: 0.5,
      snappedMidpoint: true,
      point: sideAnchorPoint(rect, closestMidSide, 0.5),
    };
  }

  // 2. Project onto each of the 4 edge segments and find the nearest border point.
  const clampR = (r: number) => Math.max(0.08, Math.min(0.92, r));
  const rx = rect.width > 0 ? clampR((world.x - rect.x) / rect.width) : 0.5;
  const ry = rect.height > 0 ? clampR((world.y - rect.y) / rect.height) : 0.5;

  const candidates: Array<{ side: Side; ratio: number; point: Point; dist: number }> = [
    { side: 'top', ratio: rx, point: sideAnchorPoint(rect, 'top', rx), dist: 0 },
    { side: 'bottom', ratio: rx, point: sideAnchorPoint(rect, 'bottom', rx), dist: 0 },
    { side: 'left', ratio: ry, point: sideAnchorPoint(rect, 'left', ry), dist: 0 },
    { side: 'right', ratio: ry, point: sideAnchorPoint(rect, 'right', ry), dist: 0 },
  ];
  for (const c of candidates) c.dist = Math.hypot(world.x - c.point.x, world.y - c.point.y);
  candidates.sort((a, b) => a.dist - b.dist);
  const best = candidates[0];

  // If cursor is deep inside the interior (far from border), snap to nearest cardinal midpoint.
  if (best.dist > borderBandTol) {
    return {
      side: closestMidSide,
      ratio: 0.5,
      snappedMidpoint: true,
      point: sideAnchorPoint(rect, closestMidSide, 0.5),
    };
  }

  // Near a border segment: attach smoothly at the projected ratio along that side.
  const roundedRatio = Math.round(best.ratio * 100) / 100;
  return {
    side: best.side,
    ratio: roundedRatio,
    snappedMidpoint: false,
    point: sideAnchorPoint(rect, best.side, roundedRatio),
  };
}

/**
 * Computes a live preview polyline / bezier for an in-progress connector drag or endpoint reconnect,
 * matching the exact real routing engine (orthogonal rounded step, bezier, or straight).
 */
export function routeConnectPreview(params: {
  fromPoint: Point;
  fromSide: Side;
  fromRect: Rect;
  toPoint: Point;
  toSide?: Side;
  toRect?: Rect;
  edgeType: 'step' | 'bezier' | 'straight';
  obstacles?: readonly Rect[];
}): { points: Point[]; isBezier: boolean; startAngle: number; endAngle: number } {
  const { fromPoint, fromSide, fromRect, toPoint, edgeType } = params;
  const obstacles = params.obstacles ?? [];
  const dx = toPoint.x - fromPoint.x;
  const dy = toPoint.y - fromPoint.y;

  // Infer a natural entry side when dragging in empty space.
  const inferredToSide: Side = params.toSide ?? (
    Math.abs(dx) >= Math.abs(dy)
      ? (dx >= 0 ? 'left' : 'right')
      : (dy >= 0 ? 'top' : 'bottom')
  );
  const toRect: Rect = params.toRect ?? { x: toPoint.x - 1, y: toPoint.y - 1, width: 2, height: 2 };

  if (edgeType === 'straight') {
    return {
      points: [fromPoint, toPoint],
      isBezier: false,
      startAngle: Math.atan2(fromPoint.y - toPoint.y, fromPoint.x - toPoint.x),
      endAngle: Math.atan2(toPoint.y - fromPoint.y, toPoint.x - fromPoint.x),
    };
  }

  if (edgeType === 'bezier') {
    const dist = Math.hypot(dx, dy);
    const handleLen = Math.min(180, Math.max(36, dist * 0.38));
    const n1 = sideNormal(fromSide);
    const n2 = sideNormal(inferredToSide);
    const cp1: Point = { x: fromPoint.x + n1.x * handleLen, y: fromPoint.y + n1.y * handleLen };
    const cp2: Point = { x: toPoint.x + n2.x * handleLen, y: toPoint.y + n2.y * handleLen };
    return {
      points: [fromPoint, cp1, cp2, toPoint],
      isBezier: true,
      startAngle: Math.atan2(fromPoint.y - cp1.y, fromPoint.x - cp1.x),
      endAngle: Math.atan2(toPoint.y - cp2.y, toPoint.x - cp2.x),
    };
  }

  // Orthogonal step preview: when floating in empty space, use a clean 2-segment / 3-segment elbow
  // exiting perpendicularly from `fromSide`; when snapped to a target node, run full obstacle router.
  const points = params.toRect && params.toSide
    ? buildOrthogonalPath(fromPoint, toPoint, fromSide, params.toSide, fromRect, toRect, obstacles)
    : (() => {
        const margin = 22;
        const n1 = sideNormal(fromSide);
        const p1: Point = { x: fromPoint.x + n1.x * margin, y: fromPoint.y + n1.y * margin };
        const fromHoriz = fromSide === 'left' || fromSide === 'right';
        if (fromHoriz) {
          const goingForward = (fromSide === 'right' && toPoint.x >= p1.x) || (fromSide === 'left' && toPoint.x <= p1.x);
          const raw = goingForward
            ? [fromPoint, { x: (fromPoint.x + toPoint.x) / 2, y: fromPoint.y }, { x: (fromPoint.x + toPoint.x) / 2, y: toPoint.y }, toPoint]
            : [fromPoint, p1, { x: p1.x, y: toPoint.y }, toPoint];
          return simplifyOrtho(raw);
        }
        const goingForward = (fromSide === 'bottom' && toPoint.y >= p1.y) || (fromSide === 'top' && toPoint.y <= p1.y);
        const raw = goingForward
          ? [fromPoint, { x: fromPoint.x, y: toPoint.y }, toPoint]
          : [fromPoint, p1, { x: toPoint.x, y: p1.y }, toPoint];
        return simplifyOrtho(raw);
      })();

  const p1 = points[1] ?? toPoint;
  const pPrev = points.at(-2) ?? fromPoint;
  return {
    points,
    isBezier: false,
    startAngle: Math.atan2(fromPoint.y - p1.y, fromPoint.x - p1.x),
    endAngle: Math.atan2(toPoint.y - pPrev.y, toPoint.x - pPrev.x),
  };
}

function segmentIntersectsRect(a: Point, b: Point, rect: Rect, pad = 6): boolean {
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);
  if (maxX < rect.x - pad || minX > rect.x + rect.width + pad) return false;
  if (maxY < rect.y - pad || minY > rect.y + rect.height + pad) return false;
  return true;
}

function simplifyOrtho(raw: Point[]): Point[] {
  const dedup: Point[] = [];
  for (const p of raw) {
    const prev = dedup.at(-1);
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 0.5) dedup.push(p);
  }
  if (dedup.length <= 2) return dedup;
  const out: Point[] = [dedup[0]];
  for (let i = 1; i < dedup.length - 1; i++) {
    const prev = out.at(-1)!;
    const cur = dedup[i];
    const next = dedup[i + 1];
    const sameX = Math.abs(prev.x - cur.x) < 0.5 && Math.abs(cur.x - next.x) < 0.5;
    const sameY = Math.abs(prev.y - cur.y) < 0.5 && Math.abs(cur.y - next.y) < 0.5;
    if (!sameX && !sameY) out.push(cur);
  }
  out.push(dedup.at(-1)!);
  return out;
}

/**
 * Orthogonal obstacle-avoiding router: exits and enters perpendicularly with margin,
 * routes cleanly around source/target hulls and nudges intermediate channels clear
 * of blocking cards when possible.
 */
function buildOrthogonalPath(
  start: Point,
  end: Point,
  fromSide: Side,
  toSide: Side,
  fromRect: Rect,
  toRect: Rect,
  obstacles: readonly Rect[],
): Point[] {
  const margin = 24;
  const n1 = sideNormal(fromSide);
  const n2 = sideNormal(toSide);
  const p1: Point = { x: start.x + n1.x * margin, y: start.y + n1.y * margin };
  const p2: Point = { x: end.x + n2.x * margin, y: end.y + n2.y * margin };

  const fromHoriz = fromSide === 'left' || fromSide === 'right';
  const toHoriz = toSide === 'left' || toSide === 'right';

  const candidates: Point[][] = [];

  if (fromHoriz && toHoriz) {
    const midX = (p1.x + p2.x) / 2;
    candidates.push([start, p1, { x: midX, y: p1.y }, { x: midX, y: p2.y }, p2, end]);
    const topY = Math.min(fromRect.y, toRect.y) - margin;
    const botY = Math.max(fromRect.y + fromRect.height, toRect.y + toRect.height) + margin;
    candidates.push([start, p1, { x: p1.x, y: topY }, { x: p2.x, y: topY }, p2, end]);
    candidates.push([start, p1, { x: p1.x, y: botY }, { x: p2.x, y: botY }, p2, end]);
    if (obstacles.length > 0) {
      const obsTopY = Math.min(topY, ...obstacles.map(o => o.y - margin));
      const obsBotY = Math.max(botY, ...obstacles.map(o => o.y + o.height + margin));
      candidates.push([start, p1, { x: p1.x, y: obsTopY }, { x: p2.x, y: obsTopY }, p2, end]);
      candidates.push([start, p1, { x: p1.x, y: obsBotY }, { x: p2.x, y: obsBotY }, p2, end]);
    }
  } else if (!fromHoriz && !toHoriz) {
    const midY = (p1.y + p2.y) / 2;
    candidates.push([start, p1, { x: p1.x, y: midY }, { x: p2.x, y: midY }, p2, end]);
    const leftX = Math.min(fromRect.x, toRect.x) - margin;
    const rightX = Math.max(fromRect.x + fromRect.width, toRect.x + toRect.width) + margin;
    candidates.push([start, p1, { x: leftX, y: p1.y }, { x: leftX, y: p2.y }, p2, end]);
    candidates.push([start, p1, { x: rightX, y: p1.y }, { x: rightX, y: p2.y }, p2, end]);
    if (obstacles.length > 0) {
      const obsLeftX = Math.min(leftX, ...obstacles.map(o => o.x - margin));
      const obsRightX = Math.max(rightX, ...obstacles.map(o => o.x + o.width + margin));
      candidates.push([start, p1, { x: obsLeftX, y: p1.y }, { x: obsLeftX, y: p2.y }, p2, end]);
      candidates.push([start, p1, { x: obsRightX, y: p1.y }, { x: obsRightX, y: p2.y }, p2, end]);
    }
  } else if (fromHoriz && !toHoriz) {
    candidates.push([start, p1, { x: p2.x, y: p1.y }, p2, end]);
    candidates.push([start, p1, { x: p1.x, y: p2.y }, p2, end]);
    const midX = (p1.x + p2.x) / 2;
    candidates.push([start, p1, { x: midX, y: p1.y }, { x: midX, y: p2.y }, p2, end]);
  } else {
    candidates.push([start, p1, { x: p1.x, y: p2.y }, p2, end]);
    candidates.push([start, p1, { x: p2.x, y: p1.y }, p2, end]);
    const midY = (p1.y + p2.y) / 2;
    candidates.push([start, p1, { x: p1.x, y: midY }, { x: p2.x, y: midY }, p2, end]);
  }

  // Score candidate routes by obstacle collisions first, then total length and turn count.
  const allBoxes = [fromRect, toRect, ...obstacles];
  let bestPath = simplifyOrtho(candidates[0]);
  let bestScore = Infinity;

  for (const raw of candidates) {
    const pts = simplifyOrtho(raw);
    let collisions = 0;
    let length = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      length += Math.hypot(b.x - a.x, b.y - a.y);
      // Skip the immediate departure/arrival stubs when testing source/target hulls.
      const startBox = i === 0 ? 1 : 0;
      const endBox = i === pts.length - 2 ? 1 : 0;
      for (let bi = 0; bi < allBoxes.length; bi++) {
        if (bi === 0 && startBox) continue;
        if (bi === 1 && endBox) continue;
        if (segmentIntersectsRect(a, b, allBoxes[bi], 4)) {
          collisions += bi < 2 ? 4 : 2;
        }
      }
    }
    const turns = Math.max(0, pts.length - 2);
    const score = collisions * 10000 + length + turns * 32;
    if (score < bestScore) {
      bestScore = score;
      bestPath = pts;
    }
  }

  return bestPath;
}

function polylineMidpoint(points: readonly Point[]): Point {
  if (points.length === 0) return { x: 0, y: 0 };
  if (points.length === 1) return points[0];
  let total = 0;
  for (let i = 0; i < points.length - 1; i++) {
    total += Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
  }
  const target = total / 2;
  let acc = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (acc + len >= target && len > 0) {
      const t = (target - acc) / len;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    acc += len;
  }
  return points[Math.floor(points.length / 2)];
}

export function evalCubicBezier(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return {
    x: mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x,
    y: mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y,
  };
}

/**
 * Keeps user-edited orthogonal waypoints cleanly attached to `start` and `end`
 * when either connected card moves or resizes.
 */
function reattachStepWaypoints(
  start: Point,
  end: Point,
  fromSide: Side,
  toSide: Side,
  rawWaypoints: readonly Point[],
): Point[] {
  const pts: Point[] = [
    { x: start.x, y: start.y },
    ...rawWaypoints.map(p => ({ x: p.x, y: p.y })),
    { x: end.x, y: end.y },
  ];
  if (pts.length >= 3) {
    const fromHoriz = fromSide === 'left' || fromSide === 'right';
    if (fromHoriz) pts[1].y = start.y;
    else pts[1].x = start.x;

    const toHoriz = toSide === 'left' || toSide === 'right';
    const lastIdx = pts.length - 2;
    if (toHoriz) pts[lastIdx].y = end.y;
    else pts[lastIdx].x = end.x;
  }
  return simplifyOrtho(pts);
}

/**
 * Generates Feishu-style draggable handles for an orthogonal step polyline:
 * - On a 2-point straight step line, exposes 1 midpoint handle (dragging splits into a U-bridge).
 * - On a 3-point L-bend, exposes handles on both segments if long enough.
 * - On 4+ point polylines, exposes a rounded bar handle on every interior segment (1 .. n-3).
 */
function computeStepHandles(points: readonly Point[]): EdgeControlHandle[] {
  const handles: EdgeControlHandle[] = [];
  if (points.length === 2) {
    const [a, b] = points;
    const isHoriz = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
    handles.push({
      kind: 'segment',
      index: 0,
      point: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      orientation: isHoriz ? 'horizontal' : 'vertical',
    });
    return handles;
  }
  if (points.length === 3) {
    for (let i = 0; i < 2; i++) {
      const a = points[i], b = points[i + 1];
      if (Math.hypot(b.x - a.x, b.y - a.y) < 20) continue;
      const isHoriz = Math.abs(b.y - a.y) <= Math.abs(b.x - a.x);
      handles.push({
        kind: 'segment',
        index: i,
        point: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        orientation: isHoriz ? 'horizontal' : 'vertical',
      });
    }
    return handles;
  }
  for (let i = 1; i <= points.length - 3; i++) {
    const a = points[i], b = points[i + 1];
    if (Math.hypot(b.x - a.x, b.y - a.y) < 14) continue;
    const isHoriz = Math.abs(b.y - a.y) <= Math.abs(b.x - a.x);
    handles.push({
      kind: 'segment',
      index: i,
      point: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      orientation: isHoriz ? 'horizontal' : 'vertical',
    });
  }
  return handles;
}

/**
 * Applies a pointer drag on an orthogonal step segment handle, returning the new
 * interior waypoints (excluding start and end) and the active segment index.
 */
export function dragStepSegment(
  points: readonly Point[],
  segmentIndex: number,
  target: Point,
  snapTolerance = 6,
): { waypoints: Point[]; activeSegmentIndex: number } {
  const pts = points.map(p => ({ x: p.x, y: p.y }));

  // Case 1: 2-point flat line -> split into a 6-point Feishu-style U-bridge!
  if (pts.length === 2) {
    const [start, end] = pts;
    const isHoriz = Math.abs(end.x - start.x) >= Math.abs(end.y - start.y);
    if (isHoriz) {
      if (Math.abs(target.y - start.y) <= snapTolerance) {
        return { waypoints: [], activeSegmentIndex: 0 };
      }
      const span = end.x - start.x;
      const stub = Math.sign(span || 1) * Math.min(Math.abs(span) * 0.25, Math.max(20, Math.abs(span) * 0.22));
      const x1 = Math.round(start.x + stub);
      const x2 = Math.round(end.x - stub);
      const yMid = Math.round(target.y);
      return {
        waypoints: [
          { x: x1, y: start.y },
          { x: x1, y: yMid },
          { x: x2, y: yMid },
          { x: x2, y: end.y },
        ],
        activeSegmentIndex: 2,
      };
    }
    if (Math.abs(target.x - start.x) <= snapTolerance) {
      return { waypoints: [], activeSegmentIndex: 0 };
    }
    const span = end.y - start.y;
    const stub = Math.sign(span || 1) * Math.min(Math.abs(span) * 0.25, Math.max(20, Math.abs(span) * 0.22));
    const y1 = Math.round(start.y + stub);
    const y2 = Math.round(end.y - stub);
    const xMid = Math.round(target.x);
    return {
      waypoints: [
        { x: start.x, y: y1 },
        { x: xMid, y: y1 },
        { x: xMid, y: y2 },
        { x: end.x, y: y2 },
      ],
      activeSegmentIndex: 2,
    };
  }

  // Case 2: 3-point L-bend -> split dragged arm into a clean 4-point Z-bend so endpoints stay glued.
  if (pts.length === 3 && (segmentIndex === 0 || segmentIndex === 1)) {
    const [start, corner, end] = pts;
    if (segmentIndex === 0) {
      const isHoriz = Math.abs(corner.y - start.y) <= Math.abs(corner.x - start.x);
      if (isHoriz) {
        const midX = Math.round((start.x + corner.x) / 2);
        const ny = Math.round(target.y);
        return {
          waypoints: [
            { x: midX, y: start.y },
            { x: midX, y: ny },
            { x: corner.x, y: ny },
          ],
          activeSegmentIndex: 2,
        };
      }
      const midY = Math.round((start.y + corner.y) / 2);
      const nx = Math.round(target.x);
      return {
        waypoints: [
          { x: start.x, y: midY },
          { x: nx, y: midY },
          { x: nx, y: corner.y },
        ],
        activeSegmentIndex: 2,
      };
    }
    const isHoriz = Math.abs(end.y - corner.y) <= Math.abs(end.x - corner.x);
    if (isHoriz) {
      const midX = Math.round((corner.x + end.x) / 2);
      const ny = Math.round(target.y);
      return {
        waypoints: [
          { x: corner.x, y: ny },
          { x: midX, y: ny },
          { x: midX, y: end.y },
        ],
        activeSegmentIndex: 1,
      };
    }
    const midY = Math.round((corner.y + end.y) / 2);
    const nx = Math.round(target.x);
    return {
      waypoints: [
        { x: nx, y: corner.y },
        { x: nx, y: midY },
        { x: end.x, y: midY },
      ],
      activeSegmentIndex: 1,
    };
  }

  // Case 3: 4+ point orthogonal polyline -> slide interior segment perpendicular to its axis.
  if (segmentIndex >= 1 && segmentIndex <= pts.length - 3) {
    const a = pts[segmentIndex];
    const b = pts[segmentIndex + 1];
    const isHoriz = Math.abs(b.y - a.y) <= Math.abs(b.x - a.x);

    if (isHoriz) {
      let nextY = Math.round(target.y);
      // Snap cleanly to start/end Y if within tolerance so user can straighten back easily.
      if (Math.abs(nextY - pts[0].y) <= snapTolerance) nextY = pts[0].y;
      else if (Math.abs(nextY - pts.at(-1)!.y) <= snapTolerance) nextY = pts.at(-1)!.y;
      a.y = nextY;
      b.y = nextY;
    } else {
      let nextX = Math.round(target.x);
      if (Math.abs(nextX - pts[0].x) <= snapTolerance) nextX = pts[0].x;
      else if (Math.abs(nextX - pts.at(-1)!.x) <= snapTolerance) nextX = pts.at(-1)!.x;
      a.x = nextX;
      b.x = nextX;
    }
  }

  return {
    waypoints: pts.slice(1, -1),
    activeSegmentIndex: segmentIndex,
  };
}

/** Computes exact bezier curveOffset so the curve midpoint passes 1:1 through `target`. */
export function computeBezierCurveOffset(
  start: Point,
  end: Point,
  fromSide: Side,
  toSide: Side,
  target: Point,
  snapTolerance = 8,
): Point | undefined {
  const dist = Math.hypot(end.x - start.x, end.y - start.y);
  const handleLen = Math.min(180, Math.max(40, dist * 0.38));
  const n1 = sideNormal(fromSide);
  const n2 = sideNormal(toSide);
  const baseCp1: Point = { x: start.x + n1.x * handleLen, y: start.y + n1.y * handleLen };
  const baseCp2: Point = { x: end.x + n2.x * handleLen, y: end.y + n2.y * handleLen };
  const baseMid = evalCubicBezier(start, baseCp1, baseCp2, end, 0.5);
  const dx = target.x - baseMid.x;
  const dy = target.y - baseMid.y;
  if (Math.hypot(dx, dy) <= snapTolerance) return undefined;
  // Shifting both control points by Δ shifts B(0.5) by 0.75 * Δ.
  return { x: Math.round(dx / 0.75), y: Math.round(dy / 0.75) };
}

export function routeEdge(
  edge: SceneEdge,
  fromNode: SceneNode,
  toNode: SceneNode,
  obstacles: readonly Rect[] = [],
): RoutedEdge {
  const fromRect = nodeRect(fromNode);
  const toRect = nodeRect(toNode);
  const inferred = inferFacingSides(fromRect, toRect);
  const fromSide = edge.fromSide ?? inferred.fromSide;
  const toSide = edge.toSide ?? inferred.toSide;
  const start = sideAnchorPoint(fromRect, fromSide, edge.fromAnchor ?? 0.5);
  const end = sideAnchorPoint(toRect, toSide, edge.toAnchor ?? 0.5);

  if (edge.style.edgeType === 'straight') {
    const waypoints = edge.waypoints ?? [];
    const points: Point[] = [start, ...waypoints, end];
    const handles: EdgeControlHandle[] = [];
    // Existing interior waypoints are directly draggable; segment midpoints split into new waypoints.
    for (let i = 0; i < waypoints.length; i++) {
      handles.push({ kind: 'waypoint', index: i, point: waypoints[i], orientation: 'free' });
    }
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i], b = points[i + 1];
      if (Math.hypot(b.x - a.x, b.y - a.y) < 28 && waypoints.length > 0) continue;
      handles.push({
        kind: 'segment',
        index: i,
        point: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        orientation: 'free',
      });
    }
    const p1 = points[1] ?? end;
    const pPrev = points.at(-2) ?? start;
    return {
      edge,
      fromSide,
      toSide,
      start,
      end,
      points,
      isBezier: false,
      labelPoint: polylineMidpoint(points),
      startAngle: Math.atan2(start.y - p1.y, start.x - p1.x),
      endAngle: Math.atan2(end.y - pPrev.y, end.x - pPrev.x),
      handles,
    };
  }

  if (edge.style.edgeType === 'step') {
    const points = edge.waypoints && edge.waypoints.length > 0
      ? reattachStepWaypoints(start, end, fromSide, toSide, edge.waypoints)
      : buildOrthogonalPath(start, end, fromSide, toSide, fromRect, toRect, obstacles);
    const p1 = points[1] ?? end;
    const pPrev = points.at(-2) ?? start;
    return {
      edge,
      fromSide,
      toSide,
      start,
      end,
      points,
      isBezier: false,
      labelPoint: polylineMidpoint(points),
      startAngle: Math.atan2(start.y - p1.y, start.x - p1.x),
      endAngle: Math.atan2(end.y - pPrev.y, end.x - pPrev.x),
      handles: computeStepHandles(points),
    };
  }

  // Smooth cubic bezier with optional user midpoint bend offset.
  const dist = Math.hypot(end.x - start.x, end.y - start.y);
  const handleLen = Math.min(180, Math.max(40, dist * 0.38));
  const n1 = sideNormal(fromSide);
  const n2 = sideNormal(toSide);
  const off = edge.curveOffset ?? { x: 0, y: 0 };
  const cp1: Point = { x: start.x + n1.x * handleLen + off.x, y: start.y + n1.y * handleLen + off.y };
  const cp2: Point = { x: end.x + n2.x * handleLen + off.x, y: end.y + n2.y * handleLen + off.y };
  const labelPoint = evalCubicBezier(start, cp1, cp2, end, 0.5);
  return {
    edge,
    fromSide,
    toSide,
    start,
    end,
    points: [start, cp1, cp2, end],
    isBezier: true,
    labelPoint,
    startAngle: Math.atan2(start.y - cp1.y, start.x - cp1.x),
    endAngle: Math.atan2(end.y - cp2.y, end.x - cp2.x),
    handles: [{ kind: 'curve', index: 0, point: labelPoint, orientation: 'free' }],
  };
}

function pointToSegmentDist(px: number, py: number, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - a.x, py - a.y);
  const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / lenSq));
  return Math.hypot(px - (a.x + dx * t), py - (a.y + dy * t));
}

export function hitTestRoutedEdge(routed: RoutedEdge, worldX: number, worldY: number, tolerance = 8): boolean {
  if (routed.isBezier && routed.points.length === 4) {
    const [p0, p1, p2, p3] = routed.points;
    let prev = p0;
    const steps = 20;
    for (let i = 1; i <= steps; i++) {
      const cur = evalCubicBezier(p0, p1, p2, p3, i / steps);
      if (pointToSegmentDist(worldX, worldY, prev, cur) <= tolerance) return true;
      prev = cur;
    }
    return false;
  }
  for (let i = 0; i < routed.points.length - 1; i++) {
    if (pointToSegmentDist(worldX, worldY, routed.points[i], routed.points[i + 1]) <= tolerance) return true;
  }
  return false;
}

export function edgeBounds(routed: RoutedEdge): Rect {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of routed.points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

export function pointNearLabel(routed: RoutedEdge, worldX: number, worldY: number): boolean {
  if (!routed.edge.label) return false;
  const approxW = Math.max(48, routed.edge.label.length * 10 + 20);
  return pointInRect(worldX, worldY, {
    x: routed.labelPoint.x - approxW / 2,
    y: routed.labelPoint.y - 14,
    width: approxW,
    height: 28,
  });
}
