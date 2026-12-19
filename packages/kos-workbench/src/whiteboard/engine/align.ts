import { nodeRect, type AlignMode, type DistanceGuide, type DistributeAxis, type Rect, type SceneNode, type SnapGuide } from './types';

export interface SnapResult {
  dx: number;
  dy: number;
  snapGuides: SnapGuide[];
  distanceGuides: DistanceGuide[];
}

function overlapRange(a1: number, a2: number, b1: number, b2: number): [number, number] | null {
  const s = Math.max(a1, b1);
  const e = Math.min(a2, b2);
  return e > s ? [s, e] : null;
}

/**
 * Feishu-grade alignment + equal-spacing snap solver:
 * 1. Edge/center alignment against visible neighbors (works for single or multi-select bbox).
 * 2. Equal-gap horizontal & vertical spacing snap with pixel distance badges.
 */
export function computeSnapAndDistanceGuides(
  moving: Rect,
  others: readonly Rect[],
  threshold = 6,
): SnapResult {
  const mLeft = moving.x;
  const mCenterX = moving.x + moving.width / 2;
  const mRight = moving.x + moving.width;
  const mTop = moving.y;
  const mCenterY = moving.y + moving.height / 2;
  const mBottom = moving.y + moving.height;

  let bestDxAbs = threshold + 1;
  let snapDx = 0;
  let vGuide: SnapGuide | null = null;

  let bestDyAbs = threshold + 1;
  let snapDy = 0;
  let hGuide: SnapGuide | null = null;

  for (const other of others) {
    const oLeft = other.x;
    const oCenterX = other.x + other.width / 2;
    const oRight = other.x + other.width;
    const oTop = other.y;
    const oCenterY = other.y + other.height / 2;
    const oBottom = other.y + other.height;

    const xPairs: Array<[number, number]> = [
      [mLeft, oLeft], [mLeft, oRight],
      [mCenterX, oCenterX],
      [mRight, oLeft], [mRight, oRight],
    ];
    for (const [mv, ov] of xPairs) {
      const dist = Math.abs(ov - mv);
      if (dist <= threshold && dist < bestDxAbs) {
        bestDxAbs = dist;
        snapDx = ov - mv;
        vGuide = {
          orientation: 'vertical',
          pos: ov,
          start: Math.min(mTop, oTop) - 20,
          end: Math.max(mBottom, oBottom) + 20,
        };
      }
    }

    const yPairs: Array<[number, number]> = [
      [mTop, oTop], [mTop, oBottom],
      [mCenterY, oCenterY],
      [mBottom, oTop], [mBottom, oBottom],
    ];
    for (const [mv, ov] of yPairs) {
      const dist = Math.abs(ov - mv);
      if (dist <= threshold && dist < bestDyAbs) {
        bestDyAbs = dist;
        snapDy = ov - mv;
        hGuide = {
          orientation: 'horizontal',
          pos: ov,
          start: Math.min(mLeft, oLeft) - 20,
          end: Math.max(mRight, oRight) + 20,
        };
      }
    }
  }

  const distanceGuides: DistanceGuide[] = [];

  // Horizontal equal-spacing detection among vertically overlapping neighbors.
  const rowPeers = others
    .filter(r => overlapRange(moving.y, moving.y + moving.height, r.y, r.y + r.height) !== null)
    .sort((a, b) => a.x - b.x);

  if (rowPeers.length >= 2) {
    const candidateX = moving.x + snapDx;
    let bestGapSnap: { dx: number; guides: DistanceGuide[] } | null = null;
    let bestErr = threshold + 1;

    // Pattern 1: A - B - moving (moving to the right of B)
    for (let i = 0; i < rowPeers.length - 1; i++) {
      const a = rowPeers[i], b = rowPeers[i + 1];
      const gapAB = b.x - (a.x + a.width);
      if (gapAB <= 4) continue;
      const targetX = b.x + b.width + gapAB;
      const err = Math.abs(targetX - moving.x);
      if (err <= threshold && err < bestErr && (bestDxAbs > threshold || Math.abs(targetX - candidateX) <= 1)) {
        bestErr = err;
        const cross = moving.y + moving.height / 2;
        const gap = Math.round(gapAB);
        bestGapSnap = {
          dx: targetX - moving.x,
          guides: [
            { orientation: 'horizontal', from: a.x + a.width, to: b.x, cross, gap },
            { orientation: 'horizontal', from: b.x + b.width, to: targetX, cross, gap },
          ],
        };
      }
      // Pattern 2: moving - A - B (moving to the left of A)
      const targetLeftX = a.x - gapAB - moving.width;
      const errLeft = Math.abs(targetLeftX - moving.x);
      if (errLeft <= threshold && errLeft < bestErr && (bestDxAbs > threshold || Math.abs(targetLeftX - candidateX) <= 1)) {
        bestErr = errLeft;
        const cross = moving.y + moving.height / 2;
        const gap = Math.round(gapAB);
        bestGapSnap = {
          dx: targetLeftX - moving.x,
          guides: [
            { orientation: 'horizontal', from: targetLeftX + moving.width, to: a.x, cross, gap },
            { orientation: 'horizontal', from: a.x + a.width, to: b.x, cross, gap },
          ],
        };
      }
      // Pattern 3: A - moving - B (moving centered between A and B)
      const avail = b.x - (a.x + a.width) - moving.width;
      if (avail > 8) {
        const halfGap = avail / 2;
        const targetMidX = a.x + a.width + halfGap;
        const errMid = Math.abs(targetMidX - moving.x);
        if (errMid <= threshold && errMid < bestErr && (bestDxAbs > threshold || Math.abs(targetMidX - candidateX) <= 1)) {
          bestErr = errMid;
          const cross = moving.y + moving.height / 2;
          const gap = Math.round(halfGap);
          bestGapSnap = {
            dx: targetMidX - moving.x,
            guides: [
              { orientation: 'horizontal', from: a.x + a.width, to: targetMidX, cross, gap },
              { orientation: 'horizontal', from: targetMidX + moving.width, to: b.x, cross, gap },
            ],
          };
        }
      }
    }
    if (bestGapSnap) {
      if (bestDxAbs > threshold) snapDx = bestGapSnap.dx;
      distanceGuides.push(...bestGapSnap.guides);
    }
  }

  // Vertical equal-spacing detection among horizontally overlapping neighbors.
  const colPeers = others
    .filter(r => overlapRange(moving.x, moving.x + moving.width, r.x, r.x + r.width) !== null)
    .sort((a, b) => a.y - b.y);

  if (colPeers.length >= 2) {
    const candidateY = moving.y + snapDy;
    let bestGapSnap: { dy: number; guides: DistanceGuide[] } | null = null;
    let bestErr = threshold + 1;

    for (let i = 0; i < colPeers.length - 1; i++) {
      const a = colPeers[i], b = colPeers[i + 1];
      const gapAB = b.y - (a.y + a.height);
      if (gapAB <= 4) continue;
      const targetY = b.y + b.height + gapAB;
      const err = Math.abs(targetY - moving.y);
      if (err <= threshold && err < bestErr && (bestDyAbs > threshold || Math.abs(targetY - candidateY) <= 1)) {
        bestErr = err;
        const cross = moving.x + moving.width / 2;
        const gap = Math.round(gapAB);
        bestGapSnap = {
          dy: targetY - moving.y,
          guides: [
            { orientation: 'vertical', from: a.y + a.height, to: b.y, cross, gap },
            { orientation: 'vertical', from: b.y + b.height, to: targetY, cross, gap },
          ],
        };
      }
      const targetTopY = a.y - gapAB - moving.height;
      const errTop = Math.abs(targetTopY - moving.y);
      if (errTop <= threshold && errTop < bestErr && (bestDyAbs > threshold || Math.abs(targetTopY - candidateY) <= 1)) {
        bestErr = errTop;
        const cross = moving.x + moving.width / 2;
        const gap = Math.round(gapAB);
        bestGapSnap = {
          dy: targetTopY - moving.y,
          guides: [
            { orientation: 'vertical', from: targetTopY + moving.height, to: a.y, cross, gap },
            { orientation: 'vertical', from: a.y + a.height, to: b.y, cross, gap },
          ],
        };
      }
      const avail = b.y - (a.y + a.height) - moving.height;
      if (avail > 8) {
        const halfGap = avail / 2;
        const targetMidY = a.y + a.height + halfGap;
        const errMid = Math.abs(targetMidY - moving.y);
        if (errMid <= threshold && errMid < bestErr && (bestDyAbs > threshold || Math.abs(targetMidY - candidateY) <= 1)) {
          bestErr = errMid;
          const cross = moving.x + moving.width / 2;
          const gap = Math.round(halfGap);
          bestGapSnap = {
            dy: targetMidY - moving.y,
            guides: [
              { orientation: 'vertical', from: a.y + a.height, to: targetMidY, cross, gap },
              { orientation: 'vertical', from: targetMidY + moving.height, to: b.y, cross, gap },
            ],
          };
        }
      }
    }
    if (bestGapSnap) {
      if (bestDyAbs > threshold) snapDy = bestGapSnap.dy;
      distanceGuides.push(...bestGapSnap.guides);
    }
  }

  const snapGuides: SnapGuide[] = [];
  if (vGuide) snapGuides.push(vGuide);
  if (hGuide) snapGuides.push(hGuide);

  return {
    dx: Math.round(snapDx),
    dy: Math.round(snapDy),
    snapGuides,
    distanceGuides,
  };
}

export function alignSceneNodes(
  nodes: readonly SceneNode[],
  selectedIds: readonly string[],
  mode: AlignMode,
): Array<{ id: string; x: number; y: number }> {
  const chosen = nodes.filter(n => selectedIds.includes(n.id));
  if (chosen.length < 2) return [];
  const rects = chosen.map(n => ({ id: n.id, rect: nodeRect(n) }));
  const minX = Math.min(...rects.map(r => r.rect.x));
  const maxX = Math.max(...rects.map(r => r.rect.x + r.rect.width));
  const midX = (minX + maxX) / 2;
  const minY = Math.min(...rects.map(r => r.rect.y));
  const maxY = Math.max(...rects.map(r => r.rect.y + r.rect.height));
  const midY = (minY + maxY) / 2;

  return rects.map(({ id, rect }) => {
    if (mode === 'left') return { id, x: Math.round(minX), y: rect.y };
    if (mode === 'right') return { id, x: Math.round(maxX - rect.width), y: rect.y };
    if (mode === 'centerX') return { id, x: Math.round(midX - rect.width / 2), y: rect.y };
    if (mode === 'top') return { id, x: rect.x, y: Math.round(minY) };
    if (mode === 'bottom') return { id, x: rect.x, y: Math.round(maxY - rect.height) };
    return { id, x: rect.x, y: Math.round(midY - rect.height / 2) };
  });
}

export function distributeSceneNodes(
  nodes: readonly SceneNode[],
  selectedIds: readonly string[],
  axis: DistributeAxis,
): Array<{ id: string; x: number; y: number }> {
  const chosen = nodes.filter(n => selectedIds.includes(n.id));
  if (chosen.length < 3) return [];
  const items = chosen.map(n => ({ id: n.id, rect: nodeRect(n) }));

  if (axis === 'horizontal') {
    items.sort((a, b) => a.rect.x - b.rect.x);
    const first = items[0], last = items.at(-1)!;
    const totalW = items.reduce((sum, item) => sum + item.rect.width, 0);
    const span = (last.rect.x + last.rect.width) - first.rect.x;
    const gap = (span - totalW) / (items.length - 1);
    let cursor = first.rect.x;
    return items.map(item => {
      const pos = { id: item.id, x: Math.round(cursor), y: item.rect.y };
      cursor += item.rect.width + gap;
      return pos;
    });
  }

  items.sort((a, b) => a.rect.y - b.rect.y);
  const first = items[0], last = items.at(-1)!;
  const totalH = items.reduce((sum, item) => sum + item.rect.height, 0);
  const span = (last.rect.y + last.rect.height) - first.rect.y;
  const gap = (span - totalH) / (items.length - 1);
  let cursor = first.rect.y;
  return items.map(item => {
    const pos = { id: item.id, x: item.rect.x, y: Math.round(cursor) };
    cursor += item.rect.height + gap;
    return pos;
  });
}
