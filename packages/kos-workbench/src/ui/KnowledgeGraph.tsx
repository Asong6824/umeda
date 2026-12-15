import { useEffect, useMemo, useRef, useState } from 'react';
import type { VaultSummary } from '@cindy/device-link';
import type { Card } from '../cards/model';
import { isWhiteboard } from '../cards/model';
import { displayTitle, resolveReference } from '../documents';
import { stripWikiBrackets } from './LiveMarkdownEditor';

type NodeKind = 'note' | 'material' | 'excerpt' | 'whiteboard' | 'tag' | 'ghost';

interface GraphNode {
  id: string;
  label: string;
  kind: NodeKind;
  file?: VaultSummary;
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
}

interface GroupRule {
  id: string;
  query: string;
  colorVar: string;
  colorName: string;
}

const DEFAULT_GROUPS: GroupRule[] = [
  { id: 'g1', query: 'kind:note', colorVar: 'var(--w-cat-blue)', colorName: '编辑蓝' },
  { id: 'g2', query: 'kind:material', colorVar: 'var(--w-cat-brown)', colorName: '焦糖棕' },
  { id: 'g3', query: 'kind:excerpt', colorVar: 'var(--w-cat-moss)', colorName: '苔藓绿' },
  { id: 'g4', query: 'kind:tag', colorVar: 'var(--w-cat-lotus)', colorName: '藕荷粉' },
];

const GROUP_PALETTE = [
  { var: 'var(--w-cat-blue)', name: '编辑蓝' },
  { var: 'var(--w-cat-brown)', name: '焦糖棕' },
  { var: 'var(--w-cat-moss)', name: '苔藓绿' },
  { var: 'var(--w-cat-lotus)', name: '藕荷粉' },
  { var: 'var(--w-cat-teal)', name: '青黛' },
  { var: 'var(--w-cat-amber)', name: '琥珀' },
];

function kindColor(kind: NodeKind): string {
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

function hashFloat(seed: string, salt = 1): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

function matchesGroup(node: GraphNode, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return false;
  if (q.startsWith('tag:')) {
    const t = q.slice(4).replace(/^#/, '');
    return node.tags.some(tag => tag.toLowerCase().includes(t)) || (node.kind === 'tag' && node.label.toLowerCase().includes(t));
  }
  if (q.startsWith('kind:')) return node.kind === q.slice(5);
  return node.label.toLowerCase().includes(q) || (node.file?.path.toLowerCase().includes(q) ?? false);
}

function extractWikiRefs(text: string): string[] {
  const refs: string[] = [];
  const re = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const ref = m[1].trim();
    if (ref) refs.push(ref);
  }
  return refs;
}

function simulateLayout(nodes: GraphNode[], edges: GraphEdge[], repulsion: number, linkDist: number): Map<string, { x: number; y: number }> {
  const W = 920, H = 640, cx = W / 2, cy = H / 2;
  const pos = new Map<string, { x: number; y: number; vx: number; vy: number }>();
  const sorted = [...nodes].sort((a, b) => b.degree - a.degree);
  sorted.forEach((node, idx) => {
    const angle = (idx * 2.39996) + hashFloat(node.id, 3) * 0.4;
    const radius = node.degree > 2 ? 40 + idx * 11 : 120 + Math.sqrt(idx + 1) * 44;
    pos.set(node.id, {
      x: cx + Math.cos(angle) * Math.min(340, radius),
      y: cy + Math.sin(angle) * Math.min(240, radius * 0.78),
      vx: 0,
      vy: 0,
    });
  });

  const ids = nodes.map(n => n.id);
  const kRepel = 1400 * repulsion;
  const kSpring = 0.032;
  const kGravity = 0.014;
  const iters = Math.min(72, nodes.length > 90 ? 40 : 72);

  for (let iter = 0; iter < iters; iter++) {
    for (let i = 0; i < ids.length; i++) {
      const a = pos.get(ids[i])!;
      for (let j = i + 1; j < ids.length; j++) {
        const b = pos.get(ids[j])!;
        const dx = b.x - a.x || 0.01;
        const dy = b.y - a.y || 0.01;
        const distSq = Math.max(64, dx * dx + dy * dy);
        const dist = Math.sqrt(distSq);
        const f = kRepel / distSq;
        const fx = (dx / dist) * f;
        const fy = (dy / dist) * f;
        a.vx -= fx; a.vy -= fy;
        b.vx += fx; b.vy += fy;
      }
    }
    for (const edge of edges) {
      const a = pos.get(edge.source), b = pos.get(edge.target);
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      const f = (dist - linkDist) * kSpring;
      const fx = (dx / dist) * f;
      const fy = (dy / dist) * f;
      a.vx += fx; a.vy += fy;
      b.vx -= fx; b.vy -= fy;
    }
    for (const id of ids) {
      const p = pos.get(id)!;
      p.vx += (cx - p.x) * kGravity;
      p.vy += (cy - p.y) * kGravity;
      p.vx *= 0.82;
      p.vy *= 0.82;
      p.x = Math.max(48, Math.min(W - 48, p.x + p.vx));
      p.y = Math.max(48, Math.min(H - 48, p.y + p.vy));
    }
  }
  const out = new Map<string, { x: number; y: number }>();
  for (const [id, p] of pos) out.set(id, { x: p.x, y: p.y });
  return out;
}

export function KnowledgeGraph({
  files,
  cards,
  selectedFile,
  onOpen,
}: {
  files: VaultSummary[];
  cards: Card[];
  selectedFile: VaultSummary | null;
  onOpen(file: VaultSummary): void;
}) {
  const [scope, setScope] = useState<'global' | 'local'>('global');
  const [drawerOpen, setDrawerOpen] = useState(() => typeof window === 'undefined' ? true : window.innerWidth >= 960);
  const [mobileSheetTab, setMobileSheetTab] = useState<'node' | 'filters' | 'display'>('node');
  const [search, setSearch] = useState('');
  const [showTags, setShowTags] = useState(true);
  const [showAttachments, setShowAttachments] = useState(true);
  const [existingOnly, setExistingOnly] = useState(false);
  const [showOrphans, setShowOrphans] = useState(true);
  const [showArrows, setShowArrows] = useState(false);
  const [textFade, setTextFade] = useState(65);
  const [nodeScale, setNodeScale] = useState(100);
  const [linkWidth, setLinkWidth] = useState(12);
  const [forcesOpen, setForcesOpen] = useState(false);
  const [repulsion, setRepulsion] = useState(100);
  const [linkDist, setLinkDist] = useState(96);
  const [groups, setGroups] = useState<GroupRule[]>(DEFAULT_GROUPS);
  const [newGroupQuery, setNewGroupQuery] = useState('');
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(selectedFile?.path ?? null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragState = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const [growthLimit, setGrowthLimit] = useState<number | null>(null);

  const rawGraph = useMemo(() => {
    const nodeMap = new Map<string, GraphNode>();
    const edges: GraphEdge[] = [];
    const edgeSet = new Set<string>();
    const addEdge = (source: string, target: string) => {
      if (source === target) return;
      const key = `${source}->${target}`;
      if (edgeSet.has(key)) return;
      edgeSet.add(key);
      edges.push({ source, target });
    };

    for (const card of cards) {
      if (!showAttachments && /\.(pdf|epub|png|jpe?g|gif|webp|avif|svg)$/i.test(card.file.path)) continue;
      nodeMap.set(card.file.path, {
        id: card.file.path,
        label: card.title,
        kind: card.kind,
        file: card.file,
        excerpt: card.file.excerpt.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, p, a) => stripWikiBrackets(p, a)).replace(/[#*_>`]/g, '').trim().slice(0, 110),
        tags: card.tags,
        degree: 0,
        outLinks: 0,
        inLinks: 0,
        modifiedAt: card.file.modifiedAt,
      });
    }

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

    for (const card of cards) {
      if (!nodeMap.has(card.file.path)) continue;
      const refs = extractWikiRefs(`${card.file.frontmatter}\n${card.file.excerpt}`);
      for (const ref of refs) {
        const targetFile = resolveReference(ref, card.file.path, files);
        if (targetFile && nodeMap.has(targetFile.path)) {
          addEdge(card.file.path, targetFile.path);
        } else if (!existingOnly) {
          const ghostLabel = stripWikiBrackets(ref);
          const ghostId = `ghost:${ghostLabel}`;
          if (!nodeMap.has(ghostId)) {
            nodeMap.set(ghostId, {
              id: ghostId,
              label: ghostLabel,
              kind: 'ghost',
              excerpt: '尚未创建的双链目标节点',
              tags: [],
              degree: 0,
              outLinks: 0,
              inLinks: 0,
              modifiedAt: card.file.modifiedAt,
            });
          }
          addEdge(card.file.path, ghostId);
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
          addEdge(card.file.path, tagId);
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
      const center = (selectedNodeId && allowed.has(selectedNodeId)) ? selectedNodeId : [...nodes].sort((a, b) => b.degree - a.degree)[0].id;
      const localSet = new Set<string>([center]);
      for (const e of filteredEdges) {
        if (e.source === center) localSet.add(e.target);
        if (e.target === center) localSet.add(e.source);
      }
      nodes = nodes.filter(n => localSet.has(n.id));
      filteredEdges = filteredEdges.filter(e => localSet.has(e.source) && localSet.has(e.target));
    }

    return { nodes, edges: filteredEdges };
  }, [cards, files, showTags, showAttachments, existingOnly, showOrphans, search, scope, selectedNodeId]);

  const positions = useMemo(() => simulateLayout(rawGraph.nodes, rawGraph.edges, repulsion / 100, linkDist), [rawGraph, repulsion, linkDist]);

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

  const activeId = hoveredId ?? (selectedNodeId && rawGraph.nodes.some(n => n.id === selectedNodeId) ? selectedNodeId : rawGraph.nodes[0]?.id ?? null);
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
    return rawGraph.nodes.filter(n => n.id !== activeNode.id && neighborSet.has(n.id)).slice(0, 6);
  }, [activeNode, rawGraph.nodes, neighborSet]);

  const nodeColor = (node: GraphNode) => {
    for (const rule of groups) {
      if (matchesGroup(node, rule.query)) return rule.colorVar;
    }
    return kindColor(node.kind);
  };

  const resetAll = () => {
    setSearch(''); setShowTags(true); setShowAttachments(true); setExistingOnly(false); setShowOrphans(true);
    setShowArrows(false); setTextFade(65); setNodeScale(100); setLinkWidth(12); setRepulsion(100); setLinkDist(96);
    setGroups(DEFAULT_GROUPS); setZoom(1); setPan({ x: 0, y: 0 });
  };

  const renderSettingsContent = (section: 'all' | 'filters' | 'display') => <>
    {(section === 'all' || section === 'filters') && <>
      <div className="graph-drawer-section">
        <div className="graph-section-title">筛选</div>
        <input className="graph-search-input" type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="筛选文件、路径或 #标签…" aria-label="筛选节点" />
        <label className="graph-toggle-row"><span>标签</span><input type="checkbox" checked={showTags} onChange={e => setShowTags(e.target.checked)} /></label>
        <label className="graph-toggle-row"><span>附件</span><input type="checkbox" checked={showAttachments} onChange={e => setShowAttachments(e.target.checked)} /></label>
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
          <input value={newGroupQuery} onChange={e => setNewGroupQuery(e.target.value)} placeholder="+ tag:#标签 或 kind:note" />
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
            <span>节点斥力 <em>{repulsion}%</em></span>
            <input type="range" min={40} max={200} value={repulsion} onChange={e => setRepulsion(Number(e.target.value))} />
          </label>
          <label className="graph-slider-row">
            <span>连线距离 <em>{linkDist}px</em></span>
            <input type="range" min={56} max={160} value={linkDist} onChange={e => setLinkDist(Number(e.target.value))} />
          </label>
        </div>}
      </div>
    </>}
  </>;

  const showLabelFor = (node: GraphNode, isNeighbor: boolean) => {
    if (isNeighbor) return true;
    const minZoom = textFade / 100;
    return zoom >= minZoom && (node.degree >= 2 || rawGraph.nodes.length <= 24);
  };

  return <section className="kos-graph-shell" aria-label="知识图谱">
    {/* Subheader bar: Global/Local + stats + settings drawer toggle */}
    <div className="kos-graph-bar">
      <div className="kos-graph-scope" role="tablist" aria-label="图谱范围">
        <button type="button" role="tab" aria-selected={scope === 'global'} onClick={() => setScope('global')}>全局图谱</button>
        <button type="button" role="tab" aria-selected={scope === 'local'} onClick={() => setScope('local')}>局部图谱</button>
      </div>
      <span className="kos-graph-stats">{rawGraph.nodes.length} 节点 · {rawGraph.edges.length} 连线</span>
      <button type="button" className={`kos-graph-settings-btn${drawerOpen ? ' active' : ''}`} aria-pressed={drawerOpen} onClick={() => setDrawerOpen(v => !v)}>
        图谱设置
      </button>
    </div>

    <div className="kos-graph-stage">
      {/* Force-directed star graph canvas */}
      <div className="kos-graph-canvas"
        onWheel={e => { e.preventDefault(); setZoom(z => Math.max(0.45, Math.min(2.4, Number((z - e.deltaY * 0.0012).toFixed(2))))); }}
        onPointerDown={e => {
          if ((e.target as Element).closest('.kos-graph-node, .kos-graph-preview, .kos-graph-controls')) return;
          dragState.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
        }}
        onPointerMove={e => {
          if (!dragState.current) return;
          setPan({ x: dragState.current.px + (e.clientX - dragState.current.x), y: dragState.current.py + (e.clientY - dragState.current.y) });
        }}
        onPointerUp={() => { dragState.current = null; }}
        onPointerLeave={() => { dragState.current = null; }}>
        {rawGraph.nodes.length === 0 ? <div className="kos-graph-empty">当前筛选条件下没有可展示的知识节点</div> : (
          <svg className="kos-graph-svg" viewBox="0 0 920 640" role="img" aria-label="Umeda 个人知识图谱力导向网络">
            <defs>
              <marker id="kos-graph-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto">
                <path d="M 0 1 L 7 4 L 0 7 z" fill="currentColor" />
              </marker>
            </defs>
            <g transform={`translate(${460 + pan.x}, ${320 + pan.y}) scale(${zoom}) translate(-460, -320)`}>
              {rawGraph.edges.map((edge, i) => {
                if (visibleNodeIds && (!visibleNodeIds.has(edge.source) || !visibleNodeIds.has(edge.target))) return null;
                const a = positions.get(edge.source), b = positions.get(edge.target);
                if (!a || !b) return null;
                const highlighted = activeId ? (edge.source === activeId || edge.target === activeId) : true;
                return <line key={i}
                  x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                  className={`kos-graph-edge${highlighted ? ' is-focus' : ' is-dim'}`}
                  strokeWidth={linkWidth / 10}
                  markerEnd={showArrows ? 'url(#kos-graph-arrow)' : undefined}
                />;
              })}
              {rawGraph.nodes.map(node => {
                if (visibleNodeIds && !visibleNodeIds.has(node.id)) return null;
                const p = positions.get(node.id);
                if (!p) return null;
                const isFocus = node.id === activeId;
                const isNeighbor = !activeId || neighborSet.has(node.id);
                const r = (5.2 + Math.min(7, Math.sqrt(node.degree + 1) * 2.1)) * (nodeScale / 100);
                const fill = nodeColor(node);
                const isGhost = node.kind === 'ghost';
                return <g key={node.id} className={`kos-graph-node${isFocus ? ' is-focus' : isNeighbor ? ' is-neighbor' : ' is-dim'}`}
                  transform={`translate(${p.x}, ${p.y})`}
                  onPointerEnter={() => setHoveredId(node.id)}
                  onPointerLeave={() => setHoveredId(null)}
                  onClick={() => setSelectedNodeId(node.id)}
                  onDoubleClick={() => { if (node.file) onOpen(node.file); }}>
                  {isFocus && <circle r={r + 5.5} className="kos-graph-focus-ring" />}
                  <circle r={r} fill={isGhost ? 'var(--w-surface)' : fill} stroke={isGhost ? 'var(--w-muted)' : isFocus ? 'var(--w-nothing-red)' : 'var(--w-surface)'} strokeWidth={isGhost ? 1.5 : 1.5} strokeDasharray={isGhost ? '2.5 2' : undefined} />
                  {showLabelFor(node, isNeighbor) && (
                    <text y={r + 13} textAnchor="middle" className={`kos-graph-label${isFocus ? ' is-focus' : ''}`}>
                      {node.label.length > 22 ? `${node.label.slice(0, 21)}…` : node.label}
                    </text>
                  )}
                </g>;
              })}
            </g>
          </svg>
        )}

        {/* Desktop/iPad floating read-only node preview card */}
        {activeNode && <aside className="kos-graph-preview" aria-label="节点微预览">
          <div className="kos-graph-preview-head">
            <span className="kos-graph-kind-pill"><i style={{ background: nodeColor(activeNode) }} aria-hidden="true" />{kindLabel(activeNode.kind)}</span>
            <span className="kos-graph-link-counts">{activeNode.outLinks} 出链 · {activeNode.inLinks} 反链</span>
          </div>
          <h3>{activeNode.label}</h3>
          {activeNode.excerpt && <p>{activeNode.excerpt}</p>}
          {activeNode.file && <button type="button" className="kos-graph-open-btn" onClick={() => onOpen(activeNode.file!)}>打开文档 →</button>}
        </aside>}

        {/* Bottom-left zoom controls & legend */}
        <div className="kos-graph-controls">
          <div className="kos-graph-zoom">
            <button type="button" aria-label="缩小" onClick={() => setZoom(z => Math.max(0.45, Number((z - 0.15).toFixed(2))))}>−</button>
            <span>{Math.round(zoom * 100)}%</span>
            <button type="button" aria-label="放大" onClick={() => setZoom(z => Math.min(2.4, Number((z + 0.15).toFixed(2))))}>+</button>
            <button type="button" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}>适应全部</button>
          </div>
          <div className="kos-graph-legend" aria-hidden="true">
            <span><i style={{ background: 'var(--w-cat-blue)' }} />笔记</span>
            <span><i style={{ background: 'var(--w-cat-brown)' }} />资料</span>
            <span><i style={{ background: 'var(--w-cat-moss)' }} />摘录</span>
            <span><i style={{ background: 'var(--w-cat-lotus)' }} />标签</span>
            <span><i className="ghost" />未创建</span>
          </div>
        </div>
      </div>

      {/* Desktop / iPad floating Obsidian Settings drawer */}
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

      {/* iOS compact native-style bottom half-sheet (shown on narrow screens via CSS) */}
      <aside className="kos-graph-mobile-sheet" aria-label="节点详情与图谱设置">
        <div className="kos-sheet-grabber" aria-hidden="true" />
        <div className="kos-sheet-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={mobileSheetTab === 'node'} onClick={() => setMobileSheetTab('node')}>当前节点</button>
          <button type="button" role="tab" aria-selected={mobileSheetTab === 'filters'} onClick={() => setMobileSheetTab('filters')}>筛选与分组</button>
          <button type="button" role="tab" aria-selected={mobileSheetTab === 'display'} onClick={() => setMobileSheetTab('display')}>显示</button>
        </div>
        <div className="kos-sheet-body">
          {mobileSheetTab === 'node' ? (activeNode ? <>
            <div className="kos-graph-preview-head">
              <span className="kos-graph-kind-pill"><i style={{ background: nodeColor(activeNode) }} aria-hidden="true" />{kindLabel(activeNode.kind)}</span>
              <span className="kos-graph-link-counts">{activeNode.outLinks} 出链 · {activeNode.inLinks} 反链</span>
            </div>
            <h3>{activeNode.label}</h3>
            {activeNode.excerpt && <p>{activeNode.excerpt}</p>}
            {activeNeighbors.length > 0 && <div className="kos-sheet-neighbors">
              {activeNeighbors.map(n => <button key={n.id} type="button" onClick={() => setSelectedNodeId(n.id)}>{n.label}</button>)}
            </div>}
            {activeNode.file && <button type="button" className="kos-sheet-primary" onClick={() => onOpen(activeNode.file!)}>打开文档</button>}
          </> : <p>点击星图中的任意节点查看详情</p>) : renderSettingsContent(mobileSheetTab)}
        </div>
      </aside>
    </div>
  </section>;
}
