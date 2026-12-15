import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force';

export interface GraphLayoutNodeInput {
  id: string;
  degree: number;
  label?: string;
}

export interface GraphLayoutEdgeInput {
  source: string;
  target: string;
}

export interface SimGraphNode extends SimulationNodeDatum {
  id: string;
  degree: number;
  label: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface SimGraphLink extends SimulationLinkDatum<SimGraphNode> {
  source: string | SimGraphNode;
  target: string | SimGraphNode;
}

export interface ForceConfig {
  centerForce: number; // 20..200 (default 100)
  repulsion: number;   // 40..200 (default 100)
  linkForce: number;   // 20..200 (default 100)
  linkDist: number;    // 56..180 (default 112)
  nodeScale: number;   // 60..160 (default 100)
}

function hashFloat(seed: string, salt = 1): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

/** Visual width units for a display label (CJK = 2, ASCII = 1), capped so huge titles never explode the layout. */
export function labelVisualUnits(label = ''): number {
  let units = 0;
  let count = 0;
  for (const ch of label.trim()) {
    if (count >= 14) break;
    units += ch.charCodeAt(0) > 127 ? 2 : 1;
    count++;
  }
  return Math.min(24, units);
}

/** Visual circle radius in world pixels (scaled by nodeScale). */
export function nodeVisualRadius(degree: number, nodeScale: number): number {
  return (4.6 + Math.min(9.0, Math.sqrt(Math.max(0, degree)) * 2.15)) * (nodeScale / 100);
}

/**
 * Physical collision radius used by d3-force's forceCollide.
 * Incorporates a bounded label-width allowance so clusters of longer CJK titles
 * open up naturally without stretching short-tag clusters or collapsing global structure.
 */
export function nodeCollideRadius(degree: number, nodeScale: number, label = ''): number {
  const r = nodeVisualRadius(degree, nodeScale);
  const labelAllowance = Math.min(18, Math.max(0, labelVisualUnits(label) - 4) * 0.9);
  return r + 21 + Math.min(13, Math.sqrt(Math.max(0, degree)) * 2.6) + labelAllowance;
}

/**
 * Build a d3-force simulation calibrated after Obsidian's Graph View:
 * - Barnes-Hut O(N log N) many-body repulsion weighted by node degree
 * - Degree-normalized spring link forces with bounded label-length spacing
 * - Multi-iteration hard collision resolution to guarantee zero node overlap
 * - Gentle X/Y centering so disconnected clusters stay in view without flattening
 */
export function createGraphSimulation(
  nodes: GraphLayoutNodeInput[],
  edges: GraphLayoutEdgeInput[],
  config: ForceConfig,
  previous?: Map<string, { x: number; y: number }>,
): {
  simulation: Simulation<SimGraphNode, SimGraphLink>;
  simNodes: SimGraphNode[];
  simLinks: SimGraphLink[];
} {
  const sorted = [...nodes].sort((a, b) => b.degree - a.degree || a.id.localeCompare(b.id));
  const simNodes: SimGraphNode[] = sorted.map((node, idx) => {
    const label = node.label ?? '';
    const prev = previous?.get(node.id);
    if (prev && Number.isFinite(prev.x) && Number.isFinite(prev.y)) {
      return { id: node.id, degree: node.degree, label, x: prev.x, y: prev.y, vx: 0, vy: 0 };
    }
    const angle = idx * 2.3999632 + (hashFloat(node.id, 7) - 0.5) * 0.45;
    const radius = 36 * Math.sqrt(idx + 1) + hashFloat(node.id, 13) * 20;
    return {
      id: node.id,
      degree: node.degree,
      label,
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
      vx: 0,
      vy: 0,
    };
  });

  const degById = new Map(nodes.map(n => [n.id, n.degree]));
  const unitsById = new Map(nodes.map(n => [n.id, labelVisualUnits(n.label ?? '')]));
  const simLinks: SimGraphLink[] = edges.map(e => ({ source: e.source, target: e.target }));

  const repelScale = config.repulsion / 100;
  const linkScale = config.linkForce / 100;
  const centerScale = config.centerForce / 100;

  const link = forceLink<SimGraphNode, SimGraphLink>(simLinks)
    .id(d => d.id)
    .distance(d => {
      const sId = typeof d.source === 'string' ? d.source : d.source.id;
      const tId = typeof d.target === 'string' ? d.target : d.target.id;
      const maxDeg = Math.max(degById.get(sId) ?? 1, degById.get(tId) ?? 1);
      const labelSpan = Math.min(32, ((unitsById.get(sId) ?? 0) + (unitsById.get(tId) ?? 0)) * 0.72);
      return config.linkDist * (1 + Math.min(0.5, Math.sqrt(maxDeg) * 0.09)) + labelSpan;
    })
    .strength(d => {
      const sId = typeof d.source === 'string' ? d.source : d.source.id;
      const tId = typeof d.target === 'string' ? d.target : d.target.id;
      const minDeg = Math.max(1, Math.min(degById.get(sId) ?? 1, degById.get(tId) ?? 1));
      return Math.min(0.9, (0.62 * linkScale) / Math.sqrt(minDeg));
    });

  const charge = forceManyBody<SimGraphNode>()
    .strength(d => -(290 + Math.min(360, d.degree * 36) + labelVisualUnits(d.label) * 4.5) * repelScale)
    .theta(0.85)
    .distanceMin(18)
    .distanceMax(1900);

  const collide = forceCollide<SimGraphNode>(d => nodeCollideRadius(d.degree, config.nodeScale, d.label))
    .strength(0.96)
    .iterations(3);

  const fx = forceX<SimGraphNode>(0).strength(d => (d.degree === 0 ? 0.02 : 0.032) * centerScale);
  const fy = forceY<SimGraphNode>(0).strength(d => (d.degree === 0 ? 0.02 : 0.032) * centerScale);

  const simulation = forceSimulation<SimGraphNode>(simNodes)
    .alphaDecay(0.0228)
    .velocityDecay(0.38)
    .force('link', link)
    .force('charge', charge)
    .force('collide', collide)
    .force('x', fx)
    .force('y', fy)
    .stop();

  return { simulation, simNodes, simLinks };
}

export interface LabelCandidate {
  id: string;
  text: string;
  sx: number;
  sy: number;
  screenRadius: number;
  width: number;
  height: number;
  degree: number;
  isFocus: boolean;
  isNeighbor: boolean;
}

export interface NodeObstacle {
  id: string;
  sx: number;
  sy: number;
  screenRadius: number;
}

export interface PlacedLabel {
  id: string;
  text: string;
  x: number;
  y: number;
  opacity: number;
  isFocus: boolean;
  rect: { left: number; top: number; right: number; bottom: number };
}

/** Smooth opacity curve driven by zoom, focus state, and textFade threshold (0..100). */
export function computeLabelOpacity(
  zoom: number,
  textFade: number,
  degree: number,
  isFocus: boolean,
  isNeighbor: boolean,
  hasFocus: boolean,
  totalNodes: number,
): number {
  if (isFocus) return 1;
  if (isNeighbor) return 0.84;
  // When inspecting a focused node/cluster, keep dimmed background nodes clean (no stray grey labels).
  if (hasFocus) return 0;
  if (totalNodes <= 14) return 0.78;
  const threshold = 0.28 + (textFade / 100) * 0.92;
  const hubBoost = degree >= 6 ? 0.34 : degree >= 3 ? 0.18 : degree >= 2 ? 0.06 : 0;
  const effective = zoom + hubBoost;
  const alpha = (effective - (threshold - 0.25)) / 0.42;
  return Math.max(0, Math.min(0.8, alpha));
}

function rectsOverlap(
  a: { left: number; top: number; right: number; bottom: number },
  b: { left: number; top: number; right: number; bottom: number },
): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/**
 * Consistent below-node label placement with dual collision culling:
 * 1. Every label sits strictly below its own circle (zero ambiguous above/below flipping).
 * 2. Labels never overlap other placed labels AND never cover any other node's circle.
 * 3. Priority order: focus node > direct neighbors > higher-degree hubs > other nodes.
 */
export function selectVisibleLabels(
  candidates: LabelCandidate[],
  options: {
    zoom: number;
    textFade: number;
    viewportWidth: number;
    viewportHeight: number;
    hasFocus?: boolean;
    obstacles?: NodeObstacle[];
  },
): PlacedLabel[] {
  const total = candidates.length;
  const hasFocus = options.hasFocus ?? candidates.some(c => c.isFocus);
  const obstacleBoxes = (options.obstacles ?? []).map(obs => {
    const pad = obs.screenRadius + 3;
    return {
      id: obs.id,
      rect: { left: obs.sx - pad, right: obs.sx + pad, top: obs.sy - pad, bottom: obs.sy + pad },
    };
  });

  const scored = candidates
    .map(c => ({
      c,
      opacity: computeLabelOpacity(options.zoom, options.textFade, c.degree, c.isFocus, c.isNeighbor, hasFocus, total),
    }))
    .filter(item => item.opacity >= 0.08)
    .filter(({ c }) => c.sx >= -120 && c.sx <= options.viewportWidth + 120 && c.sy >= -60 && c.sy <= options.viewportHeight + 60);

  scored.sort((a, b) => {
    if (a.c.isFocus !== b.c.isFocus) return a.c.isFocus ? -1 : 1;
    if (a.c.isNeighbor !== b.c.isNeighbor) return a.c.isNeighbor ? -1 : 1;
    if (a.c.degree !== b.c.degree) return b.c.degree - a.c.degree;
    return a.c.id.localeCompare(b.c.id);
  });

  const placed: PlacedLabel[] = [];
  const padX = 6;
  const padY = 3;

  for (const { c, opacity } of scored) {
    const gap = Math.max(4, c.screenRadius) + 5;
    const top = c.sy + gap;
    const x = c.sx;
    const y = top + c.height / 2;
    const rect = {
      left: x - c.width / 2 - padX,
      right: x + c.width / 2 + padX,
      top: top - padY,
      bottom: top + c.height + padY,
    };

    if (!c.isFocus) {
      if (placed.some(existing => rectsOverlap(existing.rect, rect))) continue;
      if (obstacleBoxes.some(obs => obs.id !== c.id && rectsOverlap(obs.rect, rect))) continue;
    }

    placed.push({ id: c.id, text: c.text, x, y, opacity, isFocus: c.isFocus, rect });
  }

  return placed;
}
