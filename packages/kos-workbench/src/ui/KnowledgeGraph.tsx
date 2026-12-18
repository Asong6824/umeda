import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Simulation } from 'd3-force';
import type { VaultSummary } from '@cindy/device-link';
import type { Card } from '../cards/model';
import { isWhiteboard } from '../cards/model';
import type { CardRepository } from '../cards/repository';
import type { LibraryModel, VaultLinkIndex } from '../library/model';
import { displayTitle, resolveReference } from '../documents';
import { extractLinks, wikilinkLabel } from '../cards/links';
import {
  createGraphSimulation,
  nodeVisualRadius,
  selectVisibleLabels,
  type LabelCandidate,
  type NodeObstacle,
  type SimGraphLink,
  type SimGraphNode,
} from '../cards/graphLayout';
import { t, tf } from '../messages';
import type { KosLayoutTier } from './KnowledgeApp';
import { stripWikiBrackets } from './LiveMarkdownEditor';

type NodeKind = 'note' | 'material' | 'excerpt' | 'whiteboard' | 'tag' | 'ghost';
type LocalDirection = 'both' | 'out' | 'in';

interface GraphNode {
  id: string;
  label: string;
  kind: NodeKind;
  file?: VaultSummary;
  ghostRef?: string;
  excerpt: string;
  tags: string[];
  degree: number;
  outLinks: number;
  inLinks: number;
  modifiedAt: number;
}

interface GraphEdge {
  source: string;
  target: string;
  kind: 'wikilink' | 'tag' | 'board-contains' | 'board-link';
  label?: string;
}

interface GroupRule {
  id: string;
  query: string;
  colorVar: string;
  colorName: string;
}

interface PersistedGraphSettings {
  version: 1;
  scope: 'global' | 'local';
  localDepth: number;
  localDirection: LocalDirection;
  showTags: boolean;
  showAttachments: boolean;
  showBoards: boolean;
  existingOnly: boolean;
  showOrphans: boolean;
  showArrows: boolean;
  textFade: number;
  nodeScale: number;
  linkWidth: number;
  centerForce: number;
  repulsion: number;
  linkForce: number;
  linkDist: number;
  groups: GroupRule[];
}

const DEFAULT_GROUPS: GroupRule[] = [
  { id: 'g1', query: 'kind:note', colorVar: 'var(--w-cat-blue)', colorName: '编辑蓝' },
  { id: 'g2', query: 'kind:material', colorVar: 'var(--w-cat-brown)', colorName: '焦糖棕' },
  { id: 'g3', query: 'kind:excerpt', colorVar: 'var(--w-cat-moss)', colorName: '苔藓绿' },
  { id: 'g4', query: 'kind:tag', colorVar: 'var(--w-cat-lotus)', colorName: '藕荷粉' },
  { id: 'g5', query: 'kind:whiteboard', colorVar: 'var(--w-cat-teal)', colorName: '青黛' },
];

const DEFAULT_SETTINGS: PersistedGraphSettings = {
  version: 1,
  scope: 'global',
  localDepth: 1,
  localDirection: 'both',
  showTags: true,
  showAttachments: true,
  showBoards: true,
  existingOnly: false,
  showOrphans: true,
  showArrows: false,
  textFade: 62,
  nodeScale: 100,
  linkWidth: 12,
  centerForce: 100,
  repulsion: 100,
  linkForce: 100,
  linkDist: 112,
  groups: DEFAULT_GROUPS,
};

const GROUP_PALETTE = [
  { var: 'var(--w-cat-blue)', name: '编辑蓝' },
  { var: 'var(--w-cat-brown)', name: '焦糖棕' },
  { var: 'var(--w-cat-moss)', name: '苔藓绿' },
  { var: 'var(--w-cat-lotus)', name: '藕荷粉' },
  { var: 'var(--w-cat-teal)', name: '青黛' },
  { var: 'var(--w-cat-amber)', name: '琥珀' },
];

function kindColorVar(kind: NodeKind): string {
  switch (kind) {
    case 'note': return 'var(--w-cat-blue)';
    case 'material': return 'var(--w-cat-brown)';
    case 'excerpt': return 'var(--w-cat-moss)';
    case 'whiteboard': return 'var(--w-cat-teal)';
    case 'tag': return 'var(--w-cat-lotus)';
    case 'ghost': return 'var(--w-muted)';
  }
}

function kindLabel(kind: NodeKind): string {
  switch (kind) {
    case 'note': return '笔记卡';
    case 'material': return '资料';
    case 'excerpt': return '摘录';
    case 'whiteboard': return '白板';
    case 'tag': return '标签';
    case 'ghost': return '未创建';
  }
}

function matchesGroup(node: GraphNode, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return false;
  if (q.startsWith('tag:')) {
    const tg = q.slice(4).replace(/^#/, '');
    return node.tags.some(tag => tag.toLowerCase().includes(tg)) || (node.kind === 'tag' && node.label.toLowerCase().includes(tg));
  }
  if (q.startsWith('kind:')) return node.kind === q.slice(5);
  if (q.startsWith('path:')) return node.file?.path.toLowerCase().includes(q.slice(5)) ?? false;
  return node.label.toLowerCase().includes(q) || (node.file?.path.toLowerCase().includes(q) ?? false);
}

interface ResolvedPalette {
  bg: string;
  surface: string;
  text: string;
  text2: string;
  muted: string;
  line: string;
  accent: string;
  focusRing: string;
  fontFamily: string;
  vars: Record<string, string>;
}

function readPalette(el: HTMLElement | null): ResolvedPalette {
  const style = el && typeof window !== 'undefined' ? getComputedStyle(el) : null;
  const pick = (name: string, fallback: string) => style?.getPropertyValue(name).trim() || fallback;
  const vars: Record<string, string> = {
    'var(--w-cat-blue)': pick('--w-cat-blue', '#4e6f93'),
    'var(--w-cat-brown)': pick('--w-cat-brown', '#8c6244'),
    'var(--w-cat-moss)': pick('--w-cat-moss', '#5d7b5d'),
    'var(--w-cat-lotus)': pick('--w-cat-lotus', '#9b677c'),
    'var(--w-cat-teal)': pick('--w-cat-teal', '#4c7b7d'),
    'var(--w-cat-amber)': pick('--w-cat-amber', '#b5843b'),
    'var(--w-muted)': pick('--w-muted', '#8c8780'),
  };
  return {
    bg: pick('--w-bg', '#f7f4ee'),
    surface: pick('--w-surface', '#ffffff'),
    text: pick('--w-text', '#24211e'),
    text2: pick('--w-text-2', '#5d5750'),
    muted: pick('--w-muted', '#8c8780'),
    line: pick('--w-line-strong', '#cfc9be'),
    accent: pick('--w-accent', '#b75c3e'),
    focusRing: pick('--w-nothing-red', '#c93a2b'),
    fontFamily: pick('--font-text', '-apple-system, BlinkMacSystemFont, sans-serif'),
    vars,
  };
}

function truncateLabel(text: string, maxChars = 14): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

function resolveGraphTier(explicit?: KosLayoutTier): KosLayoutTier {
  if (explicit) return explicit;
  if (typeof document !== 'undefined') {
    const mobileHost = document.documentElement.dataset.platform === 'mobile' || window.__UMEDA_BOOT__?.platform === 'mobile';
    if (mobileHost) {
      const mobileLayout = document.documentElement.dataset.mobileLayout ?? window.__UMEDA_BOOT__?.mobileLayoutTier;
      if (mobileLayout === 'phone' || mobileLayout === 'pad-portrait' || mobileLayout === 'pad-wide') return mobileLayout;
      return typeof window !== 'undefined' && window.innerWidth < 651 ? 'phone' : 'pad-wide';
    }
  }
  return typeof window !== 'undefined' && window.innerWidth < 680 ? 'phone' : 'desktop';
}

export function KnowledgeGraph({
  store,
  vaultId,
  repository,
  files,
  cards,
  selectedFile,
  layoutTier,
  onOpen,
  notice,
}: {
  store: LibraryModel;
  vaultId: string;
  repository: CardRepository;
  files: VaultSummary[];
  cards: Card[];
  selectedFile: VaultSummary | null;
  layoutTier?: KosLayoutTier;
  onOpen(file: VaultSummary): void;
  notice(message: string): void;
}) {
  const effectiveTier = resolveGraphTier(layoutTier);
  const isPhone = effectiveTier === 'phone';
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [scope, setScope] = useState<'global' | 'local'>(DEFAULT_SETTINGS.scope);
  const [localDepth, setLocalDepth] = useState(DEFAULT_SETTINGS.localDepth);
  const [localDirection, setLocalDirection] = useState<LocalDirection>(DEFAULT_SETTINGS.localDirection);
  const [drawerOpen, setDrawerOpen] = useState(() => effectiveTier === 'desktop' || effectiveTier === 'pad-wide');
  const [mobileSheetTab, setMobileSheetTab] = useState<'node' | 'filters' | 'display'>('node');
  const [mobileSheetExpanded, setMobileSheetExpanded] = useState(true);
  const [search, setSearch] = useState('');
  const [showTags, setShowTags] = useState(DEFAULT_SETTINGS.showTags);
  const [showAttachments, setShowAttachments] = useState(DEFAULT_SETTINGS.showAttachments);
  const [showBoards, setShowBoards] = useState(DEFAULT_SETTINGS.showBoards);
  const [existingOnly, setExistingOnly] = useState(DEFAULT_SETTINGS.existingOnly);
  const [showOrphans, setShowOrphans] = useState(DEFAULT_SETTINGS.showOrphans);
  const [showArrows, setShowArrows] = useState(DEFAULT_SETTINGS.showArrows);
  const [textFade, setTextFade] = useState(DEFAULT_SETTINGS.textFade);
  const [nodeScale, setNodeScale] = useState(DEFAULT_SETTINGS.nodeScale);
  const [linkWidth, setLinkWidth] = useState(DEFAULT_SETTINGS.linkWidth);
  const [forcesOpen, setForcesOpen] = useState(false);
  const [centerForce, setCenterForce] = useState(DEFAULT_SETTINGS.centerForce);
  const [repulsion, setRepulsion] = useState(DEFAULT_SETTINGS.repulsion);
  const [linkForce, setLinkForce] = useState(DEFAULT_SETTINGS.linkForce);
  const [linkDist, setLinkDist] = useState(DEFAULT_SETTINGS.linkDist);
  const [groups, setGroups] = useState<GroupRule[]>(DEFAULT_GROUPS);
  const [newGroupQuery, setNewGroupQuery] = useState('');
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(selectedFile?.path ?? null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [growthLimit, setGrowthLimit] = useState<number | null>(null);
  const [linkIndex, setLinkIndex] = useState<VaultLinkIndex | null>(null);
  const [creatingGhost, setCreatingGhost] = useState(false);
  const [viewport, setViewport] = useState({ width: 920, height: 640 });
  const [themeTick, setThemeTick] = useState(0);

  useEffect(() => {
    if (isPhone) setDrawerOpen(false);
  }, [isPhone]);

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const simRef = useRef<Simulation<SimGraphNode, SimGraphLink> | null>(null);
  const simNodesRef = useRef<SimGraphNode[]>([]);
  const simNodeByIdRef = useRef<Map<string, SimGraphNode>>(new Map());
  const rafRef = useRef<number | null>(null);
  const userMovedCameraRef = useRef(false);

  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const panRef = useRef(pan);
  panRef.current = pan;
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;

  const panDrag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const nodeDrag = useRef<{ id: string; startX: number; startY: number; moved: boolean } | null>(null);
  const activeTouchesRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartRef = useRef<{ dist: number; cx: number; cy: number; zoom: number; panX: number; panY: number } | null>(null);
  const lastClickRef = useRef<{ id: string; time: number } | null>(null);

  // Track container resize for crisp Retina canvas.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewport(prev => (Math.abs(prev.width - rect.width) < 1 && Math.abs(prev.height - rect.height) < 1)
          ? prev : { width: Math.round(rect.width), height: Math.round(rect.height) });
      }
    };
    updateSize();
    if (typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(updateSize);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  // Re-read CSS variables if Light / Dark theme toggles while graph is open.
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return;
    const obs = new MutationObserver(() => setThemeTick(v => v + 1));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
    return () => obs.disconnect();
  }, []);

  // Restore persisted graph settings per vault.
  useEffect(() => {
    if (!vaultId) return;
    let alive = true;
    setSettingsLoaded(false);
    void store.preference<PersistedGraphSettings | null>(`graph-settings:${vaultId}`, null).then(saved => {
      if (!alive) return;
      if (saved && saved.version === 1) {
        setScope(saved.scope === 'local' ? 'local' : 'global');
        setLocalDepth(Math.max(1, Math.min(3, Number(saved.localDepth) || 1)));
        setLocalDirection(saved.localDirection === 'out' || saved.localDirection === 'in' ? saved.localDirection : 'both');
        setShowTags(Boolean(saved.showTags));
        setShowAttachments(Boolean(saved.showAttachments));
        setShowBoards(saved.showBoards !== false);
        setExistingOnly(Boolean(saved.existingOnly));
        setShowOrphans(saved.showOrphans !== false);
        setShowArrows(Boolean(saved.showArrows));
        setTextFade(Math.max(0, Math.min(100, Number(saved.textFade) ?? 62)));
        setNodeScale(Math.max(60, Math.min(160, Number(saved.nodeScale) || 100)));
        setLinkWidth(Math.max(6, Math.min(24, Number(saved.linkWidth) || 12)));
        setCenterForce(Math.max(20, Math.min(200, Number(saved.centerForce) || 100)));
        setRepulsion(Math.max(40, Math.min(200, Number(saved.repulsion) || 100)));
        setLinkForce(Math.max(20, Math.min(200, Number(saved.linkForce) || 100)));
        setLinkDist(Math.max(56, Math.min(180, Number(saved.linkDist) || 112)));
        if (Array.isArray(saved.groups)) setGroups(saved.groups);
      }
      setSettingsLoaded(true);
    }).catch(() => { if (alive) setSettingsLoaded(true); });
    return () => { alive = false; };
  }, [store, vaultId]);

  useEffect(() => {
    if (!vaultId || !settingsLoaded) return;
    const timer = setTimeout(() => {
      const next: PersistedGraphSettings = {
        version: 1, scope, localDepth, localDirection, showTags, showAttachments, showBoards,
        existingOnly, showOrphans, showArrows, textFade, nodeScale, linkWidth,
        centerForce, repulsion, linkForce, linkDist, groups,
      };
      void store.savePreference(`graph-settings:${vaultId}`, next).catch(() => undefined);
    }, 350);
    return () => clearTimeout(timer);
  }, [store, vaultId, settingsLoaded, scope, localDepth, localDirection, showTags, showAttachments, showBoards, existingOnly, showOrphans, showArrows, textFade, nodeScale, linkWidth, centerForce, repulsion, linkForce, linkDist, groups]);

  // Load full-text link index + whiteboard edges from LibraryService.
  const indexVersion = useMemo(
    () => `${vaultId}:${files.length}:${files.map(f => `${f.path}:${f.hash ?? f.revision}`).join('|')}`,
    [vaultId, files],
  );
  useEffect(() => {
    if (!vaultId) return;
    let alive = true;
    void store.linkIndex(vaultId).then(idx => {
      if (alive) setLinkIndex(idx);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [store, vaultId, indexVersion]);

  const rawGraph = useMemo(() => {
    const nodeMap = new Map<string, GraphNode>();
    const edges: GraphEdge[] = [];
    const edgeSet = new Set<string>();
    const addEdge = (source: string, target: string, kind: GraphEdge['kind'], label?: string) => {
      if (source === target) return;
      const key = `${source}->${target}:${kind}`;
      if (edgeSet.has(key)) return;
      edgeSet.add(key);
      edges.push({ source, target, kind, ...(label ? { label } : {}) });
    };

    for (const card of cards) {
      if (!showAttachments && /\.(pdf|epub|png|jpe?g|gif|webp|avif|svg)$/i.test(card.file.path)) continue;
      nodeMap.set(card.file.path, {
        id: card.file.path,
        label: card.title,
        kind: card.kind,
        file: card.file,
        excerpt: card.file.excerpt.replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, p, a) => stripWikiBrackets(p, a)).replace(/[#*_>`]/g, '').trim().slice(0, 120),
        tags: card.tags,
        degree: 0,
        outLinks: 0,
        inLinks: 0,
        modifiedAt: card.file.modifiedAt,
      });
    }

    if (showBoards) {
      for (const file of files) {
        if (file.deleted || !isWhiteboard(file)) continue;
        nodeMap.set(file.path, {
          id: file.path,
          label: displayTitle(file),
          kind: 'whiteboard',
          file,
          excerpt: '白板画布工作区',
          tags: [],
          degree: 0,
          outLinks: 0,
          inLinks: 0,
          modifiedAt: file.modifiedAt,
        });
      }
    }

    const indexedByPath = new Map((linkIndex?.documents ?? []).map(doc => [doc.path, doc.links]));

    for (const card of cards) {
      if (!nodeMap.has(card.file.path)) continue;
      const indexed = indexedByPath.get(card.file.path);
      const refs = indexed
        ? indexed.map(item => ({ reference: item.reference, path: item.path, label: item.label }))
        : extractLinks(card.file.frontmatter ? `---\n${card.file.frontmatter}\n---\n${card.file.excerpt}` : card.file.excerpt, { includeEmbeds: true, includeFrontmatter: true })
            .map(item => ({ reference: item.reference, path: item.path, label: item.label }));

      for (const ref of refs) {
        const targetFile = resolveReference(ref.reference, card.file.path, files);
        if (targetFile && nodeMap.has(targetFile.path)) {
          addEdge(card.file.path, targetFile.path, 'wikilink');
        } else if (!targetFile && !existingOnly && ref.path) {
          const ghostLabel = wikilinkLabel(ref.path, ref.label);
          const ghostId = `ghost:${ghostLabel.toLocaleLowerCase()}`;
          if (!nodeMap.has(ghostId)) {
            nodeMap.set(ghostId, {
              id: ghostId,
              label: ghostLabel,
              kind: 'ghost',
              ghostRef: ref.path,
              excerpt: t('linkUnresolvedHint'),
              tags: [],
              degree: 0,
              outLinks: 0,
              inLinks: 0,
              modifiedAt: card.file.modifiedAt,
            });
          }
          addEdge(card.file.path, ghostId, 'wikilink');
        }
      }
      if (showTags) {
        for (const tag of card.tags) {
          const tagId = `tag:${tag}`;
          if (!nodeMap.has(tagId)) {
            nodeMap.set(tagId, {
              id: tagId,
              label: `#${tag.replace(/^#/, '')}`,
              kind: 'tag',
              excerpt: `包含标签 #${tag.replace(/^#/, '')} 的关联聚类`,
              tags: [tag],
              degree: 0,
              outLinks: 0,
              inLinks: 0,
              modifiedAt: card.file.modifiedAt,
            });
          }
          addEdge(card.file.path, tagId, 'tag');
        }
      }
    }

    if (showBoards && linkIndex) {
      for (const edge of linkIndex.boardEdges) {
        if (nodeMap.has(edge.source) && nodeMap.has(edge.target)) {
          addEdge(edge.source, edge.target, edge.kind, edge.label);
        }
      }
    }

    for (const edge of edges) {
      const s = nodeMap.get(edge.source), tNode = nodeMap.get(edge.target);
      if (s && tNode) {
        s.outLinks++; s.degree++;
        tNode.inLinks++; tNode.degree++;
      }
    }

    let nodes = [...nodeMap.values()];
    if (!showOrphans) nodes = nodes.filter(n => n.degree > 0);
    const term = search.trim().toLowerCase();
    if (term) {
      nodes = nodes.filter(n => n.label.toLowerCase().includes(term) || n.tags.some(tg => tg.toLowerCase().includes(term)) || (n.file?.path.toLowerCase().includes(term) ?? false));
    }
    const allowed = new Set(nodes.map(n => n.id));
    let filteredEdges = edges.filter(e => allowed.has(e.source) && allowed.has(e.target));

    if (scope === 'local' && nodes.length > 0) {
      const center = (selectedNodeId && allowed.has(selectedNodeId))
        ? selectedNodeId
        : (selectedFile?.path && allowed.has(selectedFile.path) ? selectedFile.path : [...nodes].sort((a, b) => b.degree - a.degree)[0].id);
      const localSet = new Set<string>([center]);
      let frontier = new Set<string>([center]);
      for (let hop = 0; hop < localDepth; hop++) {
        const nextFrontier = new Set<string>();
        for (const e of filteredEdges) {
          if ((localDirection === 'both' || localDirection === 'out') && frontier.has(e.source) && !localSet.has(e.target)) {
            localSet.add(e.target); nextFrontier.add(e.target);
          }
          if ((localDirection === 'both' || localDirection === 'in') && frontier.has(e.target) && !localSet.has(e.source)) {
            localSet.add(e.source); nextFrontier.add(e.source);
          }
        }
        frontier = nextFrontier;
        if (!frontier.size) break;
      }
      nodes = nodes.filter(n => localSet.has(n.id));
      filteredEdges = filteredEdges.filter(e => localSet.has(e.source) && localSet.has(e.target));
    }

    return { nodes, edges: filteredEdges };
  }, [cards, files, linkIndex, showTags, showAttachments, showBoards, existingOnly, showOrphans, search, scope, localDepth, localDirection, selectedNodeId, selectedFile?.path]);

  const orderedForGrowth = useMemo(() => [...rawGraph.nodes].sort((a, b) => a.modifiedAt - b.modifiedAt).map(n => n.id), [rawGraph.nodes]);
  const visibleNodeIds = useMemo(() => {
    if (growthLimit === null) return null;
    return new Set(orderedForGrowth.slice(0, growthLimit));
  }, [growthLimit, orderedForGrowth]);

  useEffect(() => {
    if (growthLimit === null) return;
    if (growthLimit >= rawGraph.nodes.length) {
      const done = setTimeout(() => setGrowthLimit(null), 500);
      return () => clearTimeout(done);
    }
    const timer = setTimeout(() => setGrowthLimit(n => (n ?? 0) + Math.max(1, Math.ceil(rawGraph.nodes.length / 24))), 90);
    return () => clearTimeout(timer);
  }, [growthLimit, rawGraph.nodes.length]);

  const activeId = hoveredId ?? (selectedNodeId && rawGraph.nodes.some(n => n.id === selectedNodeId) ? selectedNodeId : null);
  const neighborSet = useMemo(() => {
    const set = new Set<string>();
    if (!activeId) return set;
    set.add(activeId);
    for (const e of rawGraph.edges) {
      if (e.source === activeId) set.add(e.target);
      if (e.target === activeId) set.add(e.source);
    }
    return set;
  }, [activeId, rawGraph.edges]);

  const activeNode = rawGraph.nodes.find(n => n.id === activeId) ?? null;
  const activeNeighbors = useMemo(() => {
    if (!activeNode) return [];
    return rawGraph.nodes.filter(n => n.id !== activeNode.id && neighborSet.has(n.id)).slice(0, 8);
  }, [activeNode, rawGraph.nodes, neighborSet]);

  const nodeColorVar = useCallback((node: GraphNode) => {
    for (const rule of groups) {
      if (matchesGroup(node, rule.query)) return rule.colorVar;
    }
    return kindColorVar(node.kind);
  }, [groups]);

  const palette = useMemo(() => readPalette(stageRef.current), [themeTick, viewport.width]);

  const drawStateRef = useRef({
    rawGraph, activeId, neighborSet, visibleNodeIds, showArrows, textFade, nodeScale, linkWidth, palette, nodeColorVar,
  });
  drawStateRef.current = {
    rawGraph, activeId, neighborSet, visibleNodeIds, showArrows, textFade, nodeScale, linkWidth, palette, nodeColorVar,
  };

  const renderCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { width, height } = viewportRef.current;
    if (width <= 0 || height <= 0) return;
    const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const {
      rawGraph: g, activeId: focusId, neighborSet: neighbors, visibleNodeIds: visibleSet,
      showArrows: arrows, textFade: fade, nodeScale: scale, linkWidth: lw, palette: pal, nodeColorVar: colorOf,
    } = drawStateRef.current;
    const z = zoomRef.current;
    const p = panRef.current;
    const cx = width / 2 + p.x;
    const cy = height / 2 + p.y;
    const toScreenX = (wx: number) => cx + wx * z;
    const toScreenY = (wy: number) => cy + wy * z;
    const simMap = simNodeByIdRef.current;
    const nodeById = new Map(g.nodes.map(n => [n.id, n]));

    // Visual radius scales gently with zoom so nodes stay legible at both extremes.
    const rFactor = Math.min(1.55, Math.max(0.55, Math.pow(z, 0.72)));
    const screenRadiusOf = (deg: number) => Math.max(2.6, nodeVisualRadius(deg, scale) * rFactor);

    // 1. Edges (dimmed first, focused on top)
    const baseLineW = Math.max(0.6, (lw / 10) * Math.min(1.3, Math.max(0.65, z)));
    const drawEdge = (edge: GraphEdge, highlighted: boolean) => {
      if (visibleSet && (!visibleSet.has(edge.source) || !visibleSet.has(edge.target))) return;
      const a = simMap.get(edge.source), b = simMap.get(edge.target);
      if (!a || !b) return;
      const x1 = toScreenX(a.x), y1 = toScreenY(a.y);
      const x2 = toScreenX(b.x), y2 = toScreenY(b.y);
      if (Math.max(x1, x2) < -40 || Math.min(x1, x2) > width + 40 || Math.max(y1, y2) < -40 || Math.min(y1, y2) > height + 40) return;

      const isBoard = edge.kind === 'board-contains' || edge.kind === 'board-link';
      ctx.save();
      ctx.beginPath();
      if (isBoard) ctx.setLineDash([4, 3]);
      ctx.lineWidth = highlighted ? baseLineW * 1.25 : baseLineW;
      ctx.strokeStyle = highlighted
        ? (isBoard ? pal.vars['var(--w-cat-teal)'] : pal.accent)
        : (isBoard ? pal.vars['var(--w-cat-teal)'] : pal.line);
      ctx.globalAlpha = highlighted ? 0.82 : (focusId ? 0.18 : 0.45);
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      if (arrows) {
        const dx = x2 - x1, dy = y2 - y1;
        const len = Math.hypot(dx, dy);
        const targetNode = nodeById.get(edge.target);
        const targetR = targetNode ? screenRadiusOf(targetNode.degree) : 6;
        if (len > targetR + 8) {
          const ux = dx / len, uy = dy / len;
          const tipX = x2 - ux * (targetR + 2.5);
          const tipY = y2 - uy * (targetR + 2.5);
          const size = Math.max(4.5, Math.min(8, baseLineW * 4.2));
          ctx.setLineDash([]);
          ctx.fillStyle = ctx.strokeStyle;
          ctx.beginPath();
          ctx.moveTo(tipX, tipY);
          ctx.lineTo(tipX - ux * size - uy * size * 0.55, tipY - uy * size + ux * size * 0.55);
          ctx.lineTo(tipX - ux * size + uy * size * 0.55, tipY - uy * size - ux * size * 0.55);
          ctx.closePath();
          ctx.fill();
        }
      }
      ctx.restore();
    };

    for (const edge of g.edges) {
      const highlighted = focusId ? (edge.source === focusId || edge.target === focusId) : false;
      if (!highlighted) drawEdge(edge, false);
    }
    if (focusId) {
      for (const edge of g.edges) {
        if (edge.source === focusId || edge.target === focusId) drawEdge(edge, true);
      }
    }

    // 2. Nodes + gather label candidates & circle obstacles
    const labelCandidates: LabelCandidate[] = [];
    const nodeObstacles: NodeObstacle[] = [];
    const fontNormal = `400 10.5px ${pal.fontFamily}`;
    const fontFocus = `500 12px ${pal.fontFamily}`;

    const drawNode = (node: GraphNode) => {
      if (visibleSet && !visibleSet.has(node.id)) return;
      const body = simMap.get(node.id);
      if (!body) return;
      const sx = toScreenX(body.x), sy = toScreenY(body.y);
      const r = screenRadiusOf(node.degree);
      if (sx + r < -20 || sx - r > width + 20 || sy + r < -20 || sy - r > height + 20) return;

      const isFocus = node.id === focusId;
      const isNeighbor = !focusId || neighbors.has(node.id);
      const isGhost = node.kind === 'ghost';
      const fill = pal.vars[colorOf(node)] ?? pal.vars['var(--w-cat-blue)'];

      ctx.save();
      ctx.globalAlpha = isFocus || isNeighbor ? 1 : 0.2;

      if (isFocus) {
        ctx.beginPath();
        ctx.arc(sx, sy, r + 4.5, 0, Math.PI * 2);
        ctx.strokeStyle = pal.focusRing;
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle = isGhost ? pal.surface : fill;
      ctx.fill();
      if (isGhost) ctx.setLineDash([2.5, 2]);
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = isGhost ? pal.muted : isFocus ? pal.focusRing : pal.surface;
      ctx.stroke();
      ctx.restore();

      if (isFocus || isNeighbor) {
        nodeObstacles.push({ id: node.id, sx, sy, screenRadius: r });
      }

      const shortText = truncateLabel(node.label, isFocus ? 20 : 14);
      ctx.font = isFocus ? fontFocus : fontNormal;
      const measuredW = ctx.measureText(shortText).width;
      labelCandidates.push({
        id: node.id,
        text: shortText,
        sx,
        sy,
        screenRadius: r,
        width: measuredW,
        height: isFocus ? 15 : 13,
        degree: node.degree,
        isFocus,
        isNeighbor: Boolean(focusId && neighbors.has(node.id) && !isFocus),
      });
    };

    for (const node of g.nodes) {
      if (node.id !== focusId && (!focusId || !neighbors.has(node.id))) drawNode(node);
    }
    for (const node of g.nodes) {
      if (node.id !== focusId && focusId && neighbors.has(node.id)) drawNode(node);
    }
    if (focusId) {
      const f = nodeById.get(focusId);
      if (f) drawNode(f);
    }

    // 3. Screen-space below-node labels with label-label AND label-node collision culling
    const placedLabels = selectVisibleLabels(labelCandidates, {
      zoom: z,
      textFade: fade,
      viewportWidth: width,
      viewportHeight: height,
      hasFocus: Boolean(focusId),
      obstacles: nodeObstacles,
    });

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (const label of placedLabels) {
      ctx.save();
      ctx.font = label.isFocus ? fontFocus : fontNormal;
      ctx.globalAlpha = label.opacity;
      ctx.lineWidth = label.isFocus ? 3 : 2.2;
      ctx.strokeStyle = pal.bg;
      ctx.strokeText(label.text, label.x, label.y);
      ctx.fillStyle = label.isFocus ? pal.text : pal.text2;
      ctx.fillText(label.text, label.x, label.y);
      ctx.restore();
    }
  }, []);

  const fitAll = useCallback(() => {
    const nodes = simNodesRef.current;
    const { width, height } = viewportRef.current;
    if (!nodes.length || width <= 0 || height <= 0) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      return;
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of nodes) {
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    }
    const pad = 110;
    const spanX = Math.max(160, maxX - minX + pad * 2);
    const spanY = Math.max(160, maxY - minY + pad * 2);
    const nextZoom = Math.max(0.32, Math.min(1.5, Number(Math.min(width / spanX, height / spanY).toFixed(2))));
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;
    setZoom(nextZoom);
    setPan({ x: -midX * nextZoom, y: -midY * nextZoom });
  }, []);

  // Build / rebuild d3-force simulation when graph topology or force parameters change.
  useEffect(() => {
    const prevPos = new Map<string, { x: number; y: number }>();
    for (const n of simNodesRef.current) prevPos.set(n.id, { x: n.x, y: n.y });

    const { simulation, simNodes } = createGraphSimulation(
      rawGraph.nodes.map(n => ({ id: n.id, degree: n.degree, label: n.label })),
      rawGraph.edges.map(e => ({ source: e.source, target: e.target })),
      { centerForce, repulsion, linkForce, linkDist, nodeScale },
      prevPos,
    );

    // Pre-settle synchronously so the very first rendered frame is already spread out with zero overlap.
    const warmupTicks = rawGraph.nodes.length > 400 ? 110 : 180;
    simulation.tick(warmupTicks);
    simulation.alpha(0.18);

    simRef.current = simulation;
    simNodesRef.current = simNodes;
    simNodeByIdRef.current = new Map(simNodes.map(n => [n.id, n]));

    if (!userMovedCameraRef.current && simNodes.length > 0) {
      fitAll();
    }

    const startLoop = () => {
      if (rafRef.current !== null) return;
      const loop = () => {
        const sim = simRef.current;
        if (!sim) { rafRef.current = null; return; }
        sim.tick();
        renderCanvas();
        if (sim.alpha() > 0.006 || nodeDrag.current) {
          rafRef.current = requestAnimationFrame(loop);
        } else {
          rafRef.current = null;
        }
      };
      rafRef.current = requestAnimationFrame(loop);
    };

    renderCanvas();
    startLoop();
    return () => {
      simulation.stop();
      if (rafRef.current !== null) { cancelAnimationFrame(rafRef.current); rafRef.current = null; }
    };
  }, [rawGraph, centerForce, repulsion, linkForce, linkDist, nodeScale, renderCanvas, fitAll]);

  // Re-fit when switching between global and local scope.
  useEffect(() => {
    if (simNodesRef.current.length > 0) fitAll();
  }, [scope, localDepth, localDirection, fitAll]);

  // Redraw immediately when view/visual states change without restarting physics.
  useEffect(() => {
    renderCanvas();
  }, [zoom, pan, viewport, activeId, showArrows, textFade, linkWidth, visibleNodeIds, palette, groups, renderCanvas]);

  // Non-passive wheel listener: macOS trackpad two-finger scroll pans smoothly,
  // two-finger pinch (ctrlKey) / Cmd+scroll zooms around pointer, discrete mouse wheel zooms.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const isMac = typeof navigator !== 'undefined' && /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      userMovedCameraRef.current = true;
      const shouldZoom = e.ctrlKey || e.metaKey || e.deltaMode !== 0 || !isMac;
      if (!shouldZoom) {
        const nextPan = { x: panRef.current.x - e.deltaX, y: panRef.current.y - e.deltaY };
        panRef.current = nextPan;
        renderCanvas();
        setPan(nextPan);
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const oldZ = zoomRef.current;
      const clampedDelta = Math.max(-80, Math.min(80, e.deltaY));
      const sensitivity = e.ctrlKey ? 0.01 : 0.0018;
      const nextZ = Math.max(0.25, Math.min(3.2, Number((oldZ * Math.exp(-clampedDelta * sensitivity)).toFixed(3))));
      if (nextZ === oldZ) return;
      const oldP = panRef.current;
      const wx = (sx - (rect.width / 2 + oldP.x)) / oldZ;
      const wy = (sy - (rect.height / 2 + oldP.y)) / oldZ;
      const nextPan = {
        x: sx - rect.width / 2 - wx * nextZ,
        y: sy - rect.height / 2 - wy * nextZ,
      };
      zoomRef.current = nextZ;
      panRef.current = nextPan;
      renderCanvas();
      setZoom(nextZ);
      setPan(nextPan);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [rawGraph.nodes.length > 0, renderCanvas]);

  const ensureSimLoop = useCallback(() => {
    if (rafRef.current !== null) return;
    const loop = () => {
      const sim = simRef.current;
      if (!sim) { rafRef.current = null; return; }
      sim.tick();
      renderCanvas();
      if (sim.alpha() > 0.006 || nodeDrag.current) {
        rafRef.current = requestAnimationFrame(loop);
      } else {
        rafRef.current = null;
      }
    };
    rafRef.current = requestAnimationFrame(loop);
  }, [renderCanvas]);

  const clientToWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0, sx: 0, sy: 0 };
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const z = zoomRef.current;
    const p = panRef.current;
    return {
      x: (sx - (rect.width / 2 + p.x)) / z,
      y: (sy - (rect.height / 2 + p.y)) / z,
      sx,
      sy,
    };
  };

  const hitTestNode = (clientX: number, clientY: number): GraphNode | null => {
    const { sx, sy } = clientToWorld(clientX, clientY);
    const { width, height } = viewportRef.current;
    const z = zoomRef.current;
    const p = panRef.current;
    const cx = width / 2 + p.x;
    const cy = height / 2 + p.y;
    const rFactor = Math.min(1.55, Math.max(0.55, Math.pow(z, 0.72)));

    let best: GraphNode | null = null;
    let bestDist = Infinity;
    for (const node of rawGraph.nodes) {
      if (visibleNodeIds && !visibleNodeIds.has(node.id)) continue;
      const body = simNodeByIdRef.current.get(node.id);
      if (!body) continue;
      const nx = cx + body.x * z;
      const ny = cy + body.y * z;
      const hitR = Math.max(10, nodeVisualRadius(node.degree, nodeScale) * rFactor + 6);
      const d = Math.hypot(sx - nx, sy - ny);
      if (d <= hitR && d < bestDist) {
        best = node;
        bestDist = d;
      }
    }
    return best;
  };

  const createGhostCard = async (node: GraphNode) => {
    if (creatingGhost || !node.ghostRef) return;
    setCreatingGhost(true);
    try {
      const created = await repository.createLinkedNote(node.ghostRef, node.label);
      notice(t('linkedCardCreated'));
      setSelectedNodeId(created.path);
      onOpen(created);
    } catch {
      notice(t('saveError'));
    } finally {
      setCreatingGhost(false);
    }
  };

  const resetAll = () => {
    setSearch('');
    setScope(DEFAULT_SETTINGS.scope);
    setLocalDepth(DEFAULT_SETTINGS.localDepth);
    setLocalDirection(DEFAULT_SETTINGS.localDirection);
    setShowTags(DEFAULT_SETTINGS.showTags);
    setShowAttachments(DEFAULT_SETTINGS.showAttachments);
    setShowBoards(DEFAULT_SETTINGS.showBoards);
    setExistingOnly(DEFAULT_SETTINGS.existingOnly);
    setShowOrphans(DEFAULT_SETTINGS.showOrphans);
    setShowArrows(DEFAULT_SETTINGS.showArrows);
    setTextFade(DEFAULT_SETTINGS.textFade);
    setNodeScale(DEFAULT_SETTINGS.nodeScale);
    setLinkWidth(DEFAULT_SETTINGS.linkWidth);
    setCenterForce(DEFAULT_SETTINGS.centerForce);
    setRepulsion(DEFAULT_SETTINGS.repulsion);
    setLinkForce(DEFAULT_SETTINGS.linkForce);
    setLinkDist(DEFAULT_SETTINGS.linkDist);
    setGroups(DEFAULT_GROUPS);
    fitAll();
  };

  const renderSettingsContent = (section: 'all' | 'filters' | 'display') => <>
    {(section === 'all' || section === 'filters') && <>
      {scope === 'local' && <div className="graph-drawer-section">
        <div className="graph-section-title">局部图谱</div>
        <label className="graph-slider-row">
          <span>{t('graphDepth')} <em>{localDepth} 跳</em></span>
          <input type="range" min={1} max={3} step={1} value={localDepth} onChange={e => setLocalDepth(Number(e.target.value))} />
        </label>
        <div className="graph-dir-row" role="group" aria-label={t('graphDirection')}>
          {(['both', 'out', 'in'] as const).map(dir => (
            <button key={dir} type="button" aria-pressed={localDirection === dir} onClick={() => setLocalDirection(dir)}>
              {t(dir === 'both' ? 'graphDirBoth' : dir === 'out' ? 'graphDirOut' : 'graphDirIn')}
            </button>
          ))}
        </div>
      </div>}
      <div className="graph-drawer-section">
        <div className="graph-section-title">筛选</div>
        <input className="graph-search-input" type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="筛选文件、路径或 #标签…" aria-label="筛选节点" />
        <label className="graph-toggle-row"><span>标签</span><input type="checkbox" checked={showTags} onChange={e => setShowTags(e.target.checked)} /></label>
        <label className="graph-toggle-row"><span>附件</span><input type="checkbox" checked={showAttachments} onChange={e => setShowAttachments(e.target.checked)} /></label>
        <label className="graph-toggle-row"><span>{t('graphShowBoards')}</span><input type="checkbox" checked={showBoards} onChange={e => setShowBoards(e.target.checked)} /></label>
        <label className="graph-toggle-row"><span>仅已有文件</span><input type="checkbox" checked={existingOnly} onChange={e => setExistingOnly(e.target.checked)} /></label>
        <label className="graph-toggle-row"><span>孤立节点</span><input type="checkbox" checked={showOrphans} onChange={e => setShowOrphans(e.target.checked)} /></label>
      </div>
      <div className="graph-drawer-section">
        <div className="graph-section-title">分组</div>
        <div className="graph-group-list">
          {groups.map(group => (
            <div key={group.id} className="graph-group-row">
              <code>{group.query}</code>
              <i className="graph-color-dot" style={{ background: group.colorVar }} title={group.colorName} aria-hidden="true" />
              <button type="button" className="graph-group-remove" aria-label="删除分组规则" onClick={() => setGroups(list => list.filter(g => g.id !== group.id))}>×</button>
            </div>
          ))}
        </div>
        <form className="graph-group-add" onSubmit={e => {
          e.preventDefault();
          const q = newGroupQuery.trim();
          if (!q) return;
          const pick = GROUP_PALETTE[groups.length % GROUP_PALETTE.length];
          setGroups(list => [...list, { id: `g-${Date.now()}`, query: q, colorVar: pick.var, colorName: pick.name }]);
          setNewGroupQuery('');
        }}>
          <input value={newGroupQuery} onChange={e => setNewGroupQuery(e.target.value)} placeholder="+ tag:#标签 / kind:note / path:" />
          <button type="submit" disabled={!newGroupQuery.trim()}>添加</button>
        </form>
      </div>
    </>}
    {(section === 'all' || section === 'display') && <>
      <div className="graph-drawer-section">
        <div className="graph-section-title">显示</div>
        <label className="graph-toggle-row"><span>连线箭头</span><input type="checkbox" checked={showArrows} onChange={e => setShowArrows(e.target.checked)} /></label>
        <label className="graph-slider-row">
          <span>文字淡出阈值 <em>{textFade}%</em></span>
          <input type="range" min={0} max={100} value={textFade} onChange={e => setTextFade(Number(e.target.value))} />
        </label>
        <label className="graph-slider-row">
          <span>节点大小 <em>{(nodeScale / 100).toFixed(1)}×</em></span>
          <input type="range" min={60} max={160} value={nodeScale} onChange={e => setNodeScale(Number(e.target.value))} />
        </label>
        <label className="graph-slider-row">
          <span>连线粗细 <em>{(linkWidth / 10).toFixed(1)}px</em></span>
          <input type="range" min={6} max={24} value={linkWidth} onChange={e => setLinkWidth(Number(e.target.value))} />
        </label>
        <button type="button" className="graph-growth-btn" onClick={() => setGrowthLimit(1)}>
          ▶ {growthLimit !== null ? '正在播放生长动画…' : '播放生长动画'}
        </button>
      </div>
      <div className="graph-drawer-section">
        <button type="button" className="graph-forces-toggle" aria-expanded={forcesOpen} onClick={() => setForcesOpen(v => !v)}>
          <span>{forcesOpen ? '▾' : '▸'} 力学参数</span>
        </button>
        {forcesOpen && <div className="graph-forces-body">
          <label className="graph-slider-row">
            <span>{t('graphCenterForce')} <em>{centerForce}%</em></span>
            <input type="range" min={20} max={200} value={centerForce} onChange={e => setCenterForce(Number(e.target.value))} />
          </label>
          <label className="graph-slider-row">
            <span>节点斥力 <em>{repulsion}%</em></span>
            <input type="range" min={40} max={200} value={repulsion} onChange={e => setRepulsion(Number(e.target.value))} />
          </label>
          <label className="graph-slider-row">
            <span>{t('graphLinkForce')} <em>{linkForce}%</em></span>
            <input type="range" min={20} max={200} value={linkForce} onChange={e => setLinkForce(Number(e.target.value))} />
          </label>
          <label className="graph-slider-row">
            <span>连线距离 <em>{linkDist}px</em></span>
            <input type="range" min={56} max={180} value={linkDist} onChange={e => setLinkDist(Number(e.target.value))} />
          </label>
        </div>}
      </div>
    </>}
  </>;

  const coverageText = linkIndex && linkIndex.total > 0
    ? tf(linkIndex.covered >= linkIndex.total ? 'graphFullCoverage' : 'graphPartialCoverage', { covered: linkIndex.covered, total: linkIndex.total })
    : '';

  return <section className="kos-graph-shell" data-graph-tier={effectiveTier} aria-label="知识图谱">
    <div className="kos-graph-bar">
      <div className="kos-graph-scope" role="tablist" aria-label="图谱范围">
        <button type="button" role="tab" aria-label="全局图谱" aria-selected={scope === 'global'} onClick={() => setScope('global')}>{isPhone ? '全局' : '全局图谱'}</button>
        <button type="button" role="tab" aria-label="局部图谱" aria-selected={scope === 'local'} onClick={() => setScope('local')}>{isPhone ? '局部' : '局部图谱'}</button>
      </div>
      <span className="kos-graph-stats">{rawGraph.nodes.length} 节点 · {rawGraph.edges.length} 连线{!isPhone && coverageText ? ` · ${coverageText}` : ''}</span>
      {isPhone ? (
        <div className="kos-graph-bar-actions">
          <button
            type="button"
            className={`kos-graph-settings-btn${mobileSheetExpanded && mobileSheetTab === 'filters' ? ' active' : ''}`}
            aria-pressed={mobileSheetExpanded && mobileSheetTab === 'filters'}
            onClick={() => { setMobileSheetTab('filters'); setMobileSheetExpanded(true); }}
          >
            筛选
          </button>
          <button
            type="button"
            className={`kos-graph-settings-btn${mobileSheetExpanded && mobileSheetTab === 'display' ? ' active' : ''}`}
            aria-pressed={mobileSheetExpanded && mobileSheetTab === 'display'}
            onClick={() => { setMobileSheetTab('display'); setMobileSheetExpanded(true); }}
          >
            显示
          </button>
        </div>
      ) : (
        <button type="button" className={`kos-graph-settings-btn${drawerOpen ? ' active' : ''}`} aria-pressed={drawerOpen} onClick={() => setDrawerOpen(v => !v)}>
          图谱设置
        </button>
      )}
    </div>

    <div className="kos-graph-stage">
      <div ref={stageRef} className={`kos-graph-canvas${hoveredId ? ' is-pointer' : ''}`}>
        {rawGraph.nodes.length === 0 ? <div className="kos-graph-empty">当前筛选条件下没有可展示的知识节点</div> : (
          <canvas
            ref={canvasRef}
            className="kos-graph-canvas-el"
            role="img"
            aria-label="Umeda 个人知识图谱力导向网络"
            onPointerDown={e => {
              e.currentTarget.setPointerCapture(e.pointerId);
              if (e.pointerType === 'touch') {
                activeTouchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
                if (activeTouchesRef.current.size === 2) {
                  // Switch cleanly into two-finger touch pinch/pan.
                  if (nodeDrag.current) {
                    const b = simNodeByIdRef.current.get(nodeDrag.current.id);
                    if (b) { b.fx = null; b.fy = null; }
                    nodeDrag.current = null;
                    simRef.current?.alphaTarget(0);
                  }
                  panDrag.current = null;
                  const [p1, p2] = [...activeTouchesRef.current.values()];
                  pinchStartRef.current = {
                    dist: Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
                    cx: (p1.x + p2.x) / 2,
                    cy: (p1.y + p2.y) / 2,
                    zoom: zoomRef.current,
                    panX: panRef.current.x,
                    panY: panRef.current.y,
                  };
                  return;
                }
              }
              const hit = hitTestNode(e.clientX, e.clientY);
              if (hit) {
                const body = simNodeByIdRef.current.get(hit.id);
                if (body) { body.fx = body.x; body.fy = body.y; }
                nodeDrag.current = { id: hit.id, startX: e.clientX, startY: e.clientY, moved: false };
                return;
              }
              panDrag.current = { x: e.clientX, y: e.clientY, px: panRef.current.x, py: panRef.current.y };
            }}
            onPointerMove={e => {
              if (e.pointerType === 'touch' && activeTouchesRef.current.has(e.pointerId)) {
                activeTouchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
                if (activeTouchesRef.current.size === 2 && pinchStartRef.current) {
                  const [p1, p2] = [...activeTouchesRef.current.values()];
                  const start = pinchStartRef.current;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const curDist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y));
                  const curCx = (p1.x + p2.x) / 2 - rect.left;
                  const curCy = (p1.y + p2.y) / 2 - rect.top;
                  const startCx = start.cx - rect.left;
                  const startCy = start.cy - rect.top;
                  const nextZ = Math.max(0.25, Math.min(3.2, Number((start.zoom * (curDist / start.dist)).toFixed(3))));
                  const wx = (startCx - (rect.width / 2 + start.panX)) / start.zoom;
                  const wy = (startCy - (rect.height / 2 + start.panY)) / start.zoom;
                  const nextPan = { x: curCx - rect.width / 2 - wx * nextZ, y: curCy - rect.height / 2 - wy * nextZ };
                  userMovedCameraRef.current = true;
                  zoomRef.current = nextZ;
                  panRef.current = nextPan;
                  renderCanvas();
                  setZoom(nextZ);
                  setPan(nextPan);
                  return;
                }
              }
              if (nodeDrag.current) {
                const dx = e.clientX - nodeDrag.current.startX;
                const dy = e.clientY - nodeDrag.current.startY;
                if (!nodeDrag.current.moved && Math.hypot(dx, dy) > 4) {
                  nodeDrag.current.moved = true;
                  simRef.current?.alphaTarget(0.26).restart();
                  ensureSimLoop();
                }
                if (nodeDrag.current.moved) {
                  const pt = clientToWorld(e.clientX, e.clientY);
                  const body = simNodeByIdRef.current.get(nodeDrag.current.id);
                  if (body) { body.fx = pt.x; body.fy = pt.y; body.x = pt.x; body.y = pt.y; }
                  renderCanvas();
                }
                return;
              }
              if (panDrag.current) {
                userMovedCameraRef.current = true;
                const nextPan = { x: panDrag.current.px + (e.clientX - panDrag.current.x), y: panDrag.current.py + (e.clientY - panDrag.current.y) };
                panRef.current = nextPan;
                renderCanvas();
                setPan(nextPan);
                return;
              }
              const hit = hitTestNode(e.clientX, e.clientY);
              setHoveredId(prev => (prev === (hit?.id ?? null) ? prev : (hit?.id ?? null)));
            }}
            onPointerUp={e => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
              if (e.pointerType === 'touch') {
                activeTouchesRef.current.delete(e.pointerId);
                if (activeTouchesRef.current.size < 2) pinchStartRef.current = null;
              }
              if (nodeDrag.current) {
                const { id, moved } = nodeDrag.current;
                const body = simNodeByIdRef.current.get(id);
                if (body) { body.fx = null; body.fy = null; }
                nodeDrag.current = null;
                if (moved) {
                  simRef.current?.alphaTarget(0);
                  ensureSimLoop();
                } else {
                  setSelectedNodeId(id);
                  if (isPhone) { setMobileSheetTab('node'); setMobileSheetExpanded(true); }
                  const now = Date.now();
                  if (lastClickRef.current && lastClickRef.current.id === id && now - lastClickRef.current.time < 320) {
                    lastClickRef.current = null;
                    const clicked = rawGraph.nodes.find(n => n.id === id);
                    if (clicked?.file) onOpen(clicked.file);
                    else if (clicked?.kind === 'ghost') void createGhostCard(clicked);
                  } else {
                    lastClickRef.current = { id, time: now };
                  }
                }
              }
              if (panDrag.current) {
                const moved = Math.hypot(e.clientX - panDrag.current.x, e.clientY - panDrag.current.y) > 4;
                if (!moved) setSelectedNodeId(null);
              }
              panDrag.current = null;
            }}
            onPointerCancel={e => {
              if (e.pointerType === 'touch') {
                activeTouchesRef.current.delete(e.pointerId);
                if (activeTouchesRef.current.size < 2) pinchStartRef.current = null;
              }
              if (nodeDrag.current) {
                const body = simNodeByIdRef.current.get(nodeDrag.current.id);
                if (body) { body.fx = null; body.fy = null; }
                nodeDrag.current = null;
                simRef.current?.alphaTarget(0);
              }
              panDrag.current = null;
            }}
            onPointerLeave={() => {
              if (!nodeDrag.current && !panDrag.current) setHoveredId(null);
            }}
          />
        )}

        {activeNode && <aside className="kos-graph-preview" aria-label="节点微预览">
          <div className="kos-graph-preview-head">
            <span className="kos-graph-kind-pill"><i style={{ background: nodeColorVar(activeNode) }} aria-hidden="true" />{kindLabel(activeNode.kind)}</span>
            <span className="kos-graph-link-counts">{activeNode.outLinks} 出链 · {activeNode.inLinks} 反链</span>
          </div>
          <h3>{activeNode.label}</h3>
          {activeNode.excerpt && <p>{activeNode.excerpt}</p>}
          <div className="kos-graph-preview-actions">
            {activeNode.file && <button type="button" className="kos-graph-open-btn" onClick={() => onOpen(activeNode.file!)}>打开文档 →</button>}
            {activeNode.kind === 'ghost' && activeNode.ghostRef && (
              <button type="button" className="kos-graph-open-btn" disabled={creatingGhost} onClick={() => void createGhostCard(activeNode)}>
                {creatingGhost ? '…' : `+ ${t('graphCreateGhost')}`}
              </button>
            )}
            {scope === 'global' && <button type="button" className="kos-graph-local-btn" onClick={() => { setSelectedNodeId(activeNode.id); setScope('local'); }}>局部图谱</button>}
          </div>
        </aside>}

        <div className="kos-graph-controls">
          <div className="kos-graph-zoom">
            <button type="button" aria-label="缩小" onClick={() => setZoom(z => Math.max(0.25, Number((z * 0.85).toFixed(2))))}>−</button>
            <span>{Math.round(zoom * 100)}%</span>
            <button type="button" aria-label="放大" onClick={() => setZoom(z => Math.min(3.2, Number((z * 1.18).toFixed(2))))}>+</button>
            <button type="button" onClick={() => { userMovedCameraRef.current = false; fitAll(); }}>适应全部</button>
          </div>
          <div className="kos-graph-legend" aria-hidden="true">
            <span><i style={{ background: 'var(--w-cat-blue)' }} />笔记</span>
            <span><i style={{ background: 'var(--w-cat-brown)' }} />资料</span>
            <span><i style={{ background: 'var(--w-cat-moss)' }} />摘录</span>
            <span><i style={{ background: 'var(--w-cat-teal)' }} />白板</span>
            <span><i style={{ background: 'var(--w-cat-lotus)' }} />标签</span>
            <span><i className="ghost" />未创建</span>
          </div>
        </div>
      </div>

      {drawerOpen && <aside className="kos-graph-drawer" aria-label="图谱设置">
        <header>
          <h2>图谱设置</h2>
          <div className="kos-graph-drawer-actions">
            <button type="button" aria-label="重置图谱设置" title="重置" onClick={resetAll}>↺</button>
            <button type="button" aria-label="收起设置面板" title="收起" onClick={() => setDrawerOpen(false)}>×</button>
          </div>
        </header>
        <div className="kos-graph-drawer-body">{renderSettingsContent('all')}</div>
      </aside>}

      <aside className={`kos-graph-mobile-sheet${mobileSheetExpanded ? '' : ' is-collapsed'}`} aria-label="节点详情与图谱设置">
        <button
          type="button"
          className="kos-sheet-grabber-btn"
          aria-expanded={mobileSheetExpanded}
          aria-label={mobileSheetExpanded ? '收起图谱面板' : '展开图谱面板'}
          onClick={() => setMobileSheetExpanded(v => !v)}
        >
          <span className="kos-sheet-grabber" aria-hidden="true" />
        </button>
        <div className="kos-sheet-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={mobileSheetTab === 'node'} onClick={() => { setMobileSheetTab('node'); setMobileSheetExpanded(true); }}>当前节点</button>
          <button type="button" role="tab" aria-selected={mobileSheetTab === 'filters'} onClick={() => { setMobileSheetTab('filters'); setMobileSheetExpanded(true); }}>筛选与分组</button>
          <button type="button" role="tab" aria-selected={mobileSheetTab === 'display'} onClick={() => { setMobileSheetTab('display'); setMobileSheetExpanded(true); }}>显示</button>
        </div>
        {mobileSheetExpanded && <div className="kos-sheet-body">
          {mobileSheetTab === 'node' ? (activeNode ? <>
            <div className="kos-graph-preview-head">
              <span className="kos-graph-kind-pill"><i style={{ background: nodeColorVar(activeNode) }} aria-hidden="true" />{kindLabel(activeNode.kind)}</span>
              <span className="kos-graph-link-counts">{activeNode.outLinks} 出链 · {activeNode.inLinks} 反链</span>
            </div>
            <h3>{activeNode.label}</h3>
            {activeNode.excerpt && <p>{activeNode.excerpt}</p>}
            {activeNeighbors.length > 0 && <div className="kos-sheet-neighbors">
              {activeNeighbors.map(n => <button key={n.id} type="button" onClick={() => setSelectedNodeId(n.id)}>{n.label}</button>)}
            </div>}
            {activeNode.file && <button type="button" className="kos-sheet-primary" onClick={() => onOpen(activeNode.file!)}>打开文档</button>}
            {activeNode.kind === 'ghost' && activeNode.ghostRef && (
              <button type="button" className="kos-sheet-primary" disabled={creatingGhost} onClick={() => void createGhostCard(activeNode)}>
                {creatingGhost ? '…' : t('graphCreateGhost')}
              </button>
            )}
          </> : <p>点击星图中的任意节点查看详情</p>) : renderSettingsContent(mobileSheetTab)}
        </div>}
      </aside>
    </div>
  </section>;
}
