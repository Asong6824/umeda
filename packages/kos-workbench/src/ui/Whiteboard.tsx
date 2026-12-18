import { memo, useEffect, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import {
  ReactFlow, ReactFlowProvider, Handle, Position, NodeResizer, Background, BaseEdge, EdgeLabelRenderer,
  MarkerType, PanOnScrollMode, ConnectionMode, SelectionMode,
  getBezierPath, getSmoothStepPath, getStraightPath,
  applyNodeChanges, useReactFlow, useViewport,
  type Node, type NodeProps, type Edge, type EdgeProps, type Connection,
} from '@xyflow/react';
import '@xyflow/react/dist/base.css';
import type { VaultSummary } from '@cindy/device-link';
import type { LibraryModel } from '../library/model';
import { prepareCardAiAction, type CardAiAction, type CardAiReceipt, type CardAiRequest } from '../cards/actions';
import { movePlacements, selectedCards } from '../cards/geometry';
import { CardPreview } from './CardPreview';
import { CardEditor } from './CardEditor';
import { CardRepository } from '../cards/repository';
import { cardRef, metadataOf, resolveCard, reviewPendingHint, type BoardLink, type Whiteboard as Board, type Placement } from '../cards/model';
import { displayTitle, EDIT_MAX_BYTES } from '../documents';
import { uniqueId, beforeLeave } from '../host';
import { t, tf } from '../messages';
import { Icon } from './Icons';
import { WhiteboardInspector } from './WhiteboardInspector';
import {
  alignPlacements, boardColorToken, computeSnapGuides, edgeStrokeDasharray,
  getDraggingCardPath, patchEdgeStyle, patchNodeStyle, readEdgeStyle, readNodeStyle, reorderPlacement, setDraggingCardPath,
  type AlignMode, type EdgeStyle, type LayerAction, type NodeStyle, type SnapGuide,
} from './whiteboardStyle';

type CanvasNode = Node<{
  item: Placement;
  file?: VaultSummary;
  store: LibraryModel;
  vaultId: string;
  editing: boolean;
  edit(id: string | null): void;
  notice(message: string): void;
  open(file: VaultSummary): void;
  update(item: Placement): void;
}, 'card'>;

type StyledEdgeData = {
  link: BoardLink;
  edgeStyle: EdgeStyle;
  editing: boolean;
  startEdit(id: string): void;
  changeLabel(id: string, value: string): void;
  stopEdit(): void;
};

type CanvasEdge = Edge<StyledEdgeData, 'styled'>;

const editable = (file?: VaultSummary) => !!file && /\.(md|txt)$/i.test(file.path) && file.size <= EDIT_MAX_BYTES;
const fileKind = (file: VaultSummary) => { const meta = metadataOf(file); return meta.card_kind === 'resource-note' ? 'resourceCard' : meta.card_kind === 'excerpt' || meta.type === 'extract' || typeof meta.source_card === 'object' ? 'excerptCard' : /\.(md|txt)$/i.test(file.path) && meta.type !== 'source' ? 'noteCard' : 'materialCard'; };
const fileFormat = (file: VaultSummary) => /\.(md|txt)$/i.test(file.path) ? '' : file.path.split('.').at(-1)?.toUpperCase() ?? '';
function cardSource(file: VaultSummary) {
  const meta = metadataOf(file), label = typeof meta.source_label === 'string' ? meta.source_label : '';
  const ref = meta.source_card as { path?: unknown } | undefined;
  const name = typeof ref?.path === 'string' ? ref.path.split('/').at(-1)!.replace(/\.[^.]+$/, '') : '';
  return name || label ? [name, label].filter(Boolean).join(' · ') : '';
}

const oppositeSide = (side?: string | null): string | undefined =>
  side === 'left' ? 'right' : side === 'right' ? 'left' : side === 'top' ? 'bottom' : side === 'bottom' ? 'top' : undefined;

const CardNode = memo(function CardNode({ data, selected }: NodeProps<CanvasNode>) {
  const { item, file, update, editing } = data;
  const pending = !!file && reviewPendingHint(file), source = file ? cardSource(file) : '';
  const showHandles = item.kind !== 'section' && !editing;
  const style = readNodeStyle(item.extra);
  const accent = boardColorToken(style.color);
  const nodeCss: CSSProperties = {
    ...(accent ? { '--node-accent': accent } as CSSProperties : {}),
    ...(style.strokeStyle !== 'solid' ? { borderStyle: style.strokeStyle } : {}),
    ...(style.strokeWidth > 1 ? { borderWidth: `${style.strokeWidth}px` } : {}),
    ...(style.opacity < 100 ? { opacity: style.opacity / 100 } : {}),
  };

  return <div className={`knowledge-node ${item.kind}${item.folded ? ' folded' : ''}${editing ? ' editing' : ''}${pending || (!file && item.aiRequest) ? ' ai' : ''}${accent ? ' is-tinted' : ''}`} style={nodeCss}>
    <NodeResizer isVisible={selected} minWidth={item.kind === 'section' ? 240 : 200} minHeight={item.folded ? 68 : item.kind === 'section' ? 140 : 110} />
    {showHandles && <>
      <Handle id="top" type="source" position={Position.Top} />
      <Handle id="right" type="source" position={Position.Right} />
      <Handle id="bottom" type="source" position={Position.Bottom} />
      <Handle id="left" type="source" position={Position.Left} />
    </>}
    {item.kind === 'card' ? <>
      <header>
        <div className="node-meta">
          <span className="meta">{pending || (!file && item.aiRequest) ? <><span className="lamp" />{t(pending ? 'aiReviewHint' : 'waitingForAi')}</> : file ? `${t(fileKind(file))}${fileFormat(file) ? ` · ${fileFormat(file)}` : ''}` : ''}</span>
          {!editing && <span className="node-hover-actions">
            {pending && file && <button type="button" className="nodrag node-review-pill" onClick={() => data.open(file)}>{t('reviewOpen')}</button>}
            {editable(file) && !pending && <button type="button" className="nodrag" aria-label={t('edit')} title={t('edit')} onClick={() => data.edit(item.id)}><Icon name="edit" width={13} height={13} /></button>}
            {file && <button type="button" className="nodrag" aria-label={t('open')} title={t('open')} onClick={() => data.open(file)}><Icon name="open" width={13} height={13} /></button>}
            <button type="button" className="nodrag" aria-label={t(item.folded ? 'expandCard' : 'foldCard')} title={t(item.folded ? 'expandCard' : 'foldCard')} onClick={() => update({ ...item, folded: !item.folded })}><Icon name={item.folded ? 'plus' : 'minus'} width={13} height={13} /></button>
          </span>}
        </div>
        <strong>{file ? displayTitle(file) : t(item.aiRequest ? 'waitingForAi' : 'missingCard')}</strong>
      </header>
      {editing && file ? <CardEditor store={data.store} vaultId={data.vaultId} file={file} notice={data.notice} done={() => data.edit(null)} review={() => { data.edit(null); data.open(file); }} />
        : !item.folded && <>{!file && item.aiRequest && <p>{t('waitingAiHint')}</p>}{file && <CardPreview store={data.store} vaultId={data.vaultId} file={file} page={item.previewPage} scrollable={selected} />}{file && /\.pdf$/i.test(file.path) && <label className="pdf-preview-page nodrag">{t('pagePreview')}<input className="nodrag" type="number" min="1" aria-label={t('previewPage')} value={item.previewPage ?? 1} onChange={event => { const page = Number(event.target.value); if (Number.isSafeInteger(page) && page > 0) update({ ...item, previewPage: page }); }} /></label>}
          {source && <div className="node-source"><Icon name="book" width={13} height={13} /><span>{source}</span></div>}</>}
    </> : item.kind === 'section' ? (
      <div className="section-head">
        <input className="nodrag section-title-input" aria-label={t('sectionElement')} placeholder={t('sectionElement')} value={item.text ?? ''} onChange={event => update({ ...item, text: event.target.value })} />
      </div>
    ) : (
      <textarea className={`nodrag${selected ? ' nowheel' : ''}`} aria-label={t('textElement')} placeholder={t('textElement')} value={item.text ?? ''} onChange={event => update({ ...item, text: event.target.value })} />
    )}
  </div>;
});

const StyledEdge = memo(function StyledEdge({
  id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, selected, markerStart, markerEnd, data,
}: EdgeProps<CanvasEdge>) {
  const edgeStyle = data?.edgeStyle ?? readEdgeStyle();
  const [path, labelX, labelY] = edgeStyle.edgeType === 'straight'
    ? getStraightPath({ sourceX, sourceY, targetX, targetY })
    : edgeStyle.edgeType === 'step'
      ? getSmoothStepPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, borderRadius: 12 })
      : getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });

  const stroke = boardColorToken(edgeStyle.color) ?? (selected ? 'var(--w-clay)' : 'var(--w-muted)');
  const dash = edgeStrokeDasharray(edgeStyle.strokeStyle, edgeStyle.strokeWidth);
  const label = data?.link.label ?? '';
  const editing = !!data?.editing;

  return <>
    <BaseEdge
      id={id}
      path={path}
      markerStart={markerStart}
      markerEnd={markerEnd}
      interactionWidth={18}
      style={{
        stroke,
        strokeWidth: edgeStyle.strokeWidth + (selected ? 0.5 : 0),
        strokeDasharray: dash,
        opacity: edgeStyle.opacity / 100,
      }}
    />
    {(editing || label) && (
      <EdgeLabelRenderer>
        <div
          className="edge-inline-wrap nodrag nopan"
          style={{ transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)` }}
          onDoubleClick={event => { event.stopPropagation(); data?.startEdit(id); }}
        >
          {editing ? (
            <input
              autoFocus
              className="edge-inline-input"
              aria-label={t('relationLabel')}
              placeholder={t('relationLabel')}
              value={label}
              onChange={event => data?.changeLabel(id, event.target.value)}
              onBlur={() => data?.stopEdit()}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === 'Escape') {
                  event.preventDefault();
                  data?.stopEdit();
                }
              }}
            />
          ) : (
            <span className={`edge-inline-label${selected ? ' is-selected' : ''}`}>{label}</span>
          )}
        </div>
      </EdgeLabelRenderer>
    )}
  </>;
});

function SnapGuidesOverlay({ guides }: { guides: readonly SnapGuide[] }) {
  const { x, y, zoom } = useViewport();
  if (!guides.length) return null;
  return (
    <svg className="board-snap-guides" aria-hidden="true">
      {guides.map((guide, index) => guide.orientation === 'vertical' ? (
        <line key={index} x1={guide.pos * zoom + x} y1={guide.start * zoom + y} x2={guide.pos * zoom + x} y2={guide.end * zoom + y} />
      ) : (
        <line key={index} x1={guide.start * zoom + x} y1={guide.pos * zoom + y} x2={guide.end * zoom + x} y2={guide.pos * zoom + y} />
      ))}
    </svg>
  );
}

function BoardZoomControls({ showGrid, onToggleGrid, onFit }: { showGrid: boolean; onToggleGrid(): void; onFit(): void }) {
  const { zoom } = useViewport();
  const { zoomIn, zoomOut, zoomTo } = useReactFlow();
  const pct = Math.round(zoom * 100);
  return (
    <div className="board-zoom-bar" role="group" aria-label="视图缩放">
      <button type="button" className="icon-button" aria-label={t('zoomOut')} title={`${t('zoomOut')} ⌘-`} onClick={() => void zoomOut({ duration: 150 })}>
        <Icon name="minus" width={14} height={14} />
      </button>
      <button type="button" className="board-zoom-pct" title="重置为 100% (⌘1)" onClick={() => void zoomTo(1, { duration: 150 })}>
        {pct}%
      </button>
      <button type="button" className="icon-button" aria-label={t('zoomIn')} title={`${t('zoomIn')} ⌘+`} onClick={() => void zoomIn({ duration: 150 })}>
        <Icon name="plus" width={14} height={14} />
      </button>
      <span className="tool-sep" />
      <button type="button" className="icon-button" aria-label={t('fitCanvas')} title={`${t('fitCanvas')} ⌘0`} onClick={onFit}>
        <Icon name="frame" width={14} height={14} />
      </button>
      <button type="button" className="icon-button" aria-label="点阵网格" title="切换点阵网格 ⇧G" aria-pressed={showGrid} onClick={onToggleGrid}>
        <Icon name="grid" width={14} height={14} />
      </button>
    </div>
  );
}

const nodeTypes = { card: CardNode };
const edgeTypes = { styled: StyledEdge };
/** Keeps card text readable when fitting many cards; the owner can still zoom out manually. */
const MIN_FIT_ZOOM = 0.6;
const IS_MAC = typeof navigator !== 'undefined' && /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);

export function Whiteboard(props: { store: LibraryModel; vaultId: string; file: VaultSummary; files: VaultSummary[]; addFile: VaultSummary | null; added(): void; open(file: VaultSummary): void; notice(message: string): void; focusCard?: string; editorRef?: Ref<{ flush(): Promise<void> }>; onBoardCardsChange?(placed: Map<string, string>): void }) {
  return <ReactFlowProvider><Canvas key={`${props.vaultId}:${props.file.path}`} {...props} /></ReactFlowProvider>;
}

function Canvas({ store, vaultId, file, files, addFile, added, open, notice, focusCard, editorRef, onBoardCardsChange }: Parameters<typeof Whiteboard>[0]) {
  const repository = useMemo(() => new CardRepository(store, vaultId), [store, vaultId]);
  const [board, setBoard] = useState<Board | null>(null), [error, setError] = useState(false), [saving, setSaving] = useState(false), [saveFailed, setSaveFailed] = useState(false);
  const [nodes, setNodes] = useState<CanvasNode[]>([]), [selectedEdge, setSelectedEdge] = useState<string | null>(null), [editingEdge, setEditingEdge] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false), [editingId, setEditingId] = useState<string | null>(null);
  const [toolMode, setToolMode] = useState<'select' | 'hand'>('select');
  const [spacePan, setSpacePan] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([]);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; flow: { x: number; y: number }; nodeId?: string } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const dragDepth = useRef(0);
  const lastPaneClick = useRef<{ time: number; x: number; y: number } | null>(null);
  const actionLock = useRef(false);
  const hasFitted = useRef(false);
  const connectOrigin = useRef<{ nodeId: string | null; handleId: string | null } | null>(null);
  const connectCompleted = useRef(false);
  const altDragOrigin = useRef<Board | null>(null);
  const modifierNoSnap = useRef(false);
  const snappedDragPositions = useRef<Map<string, { x: number; y: number }>>(new Map());
  const [undo, setUndo] = useState<Board[]>([]), [redo, setRedo] = useState<Board[]>([]);
  const current = useRef<Board | null>(null), dirty = useRef(false), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dragStart = useRef<Board | null>(null);
  const savingChain = useRef(Promise.resolve()), alive = useRef(true), canvasRef = useRef<HTMLDivElement>(null);
  const { screenToFlowPosition, fitView, setCenter, zoomIn, zoomOut, zoomTo, getZoom } = useReactFlow<CanvasNode>();

  const flush = () => {
    clearTimeout(timer.current);
    if (!dirty.current || !current.current) return savingChain.current;
    const next = current.current;
    // Serial local commits; the existing host queue owns network delivery and recovery.
    const operation = savingChain.current.catch(() => {}).then(() => repository.saveBoard(file, next));
    savingChain.current = operation;
    return operation.then(() => { if (current.current === next) dirty.current = false; if (alive.current) { setSaving(false); setSaveFailed(false); } })
      .catch(error => { if (alive.current) { setSaving(false); setSaveFailed(true); notice(t('boardSaveError')); } throw error; });
  };
  useEffect(() => {
    alive.current = true;
    hasFitted.current = false;
    void repository.readBoard(file).then(value => { if (alive.current) { current.current = value; setBoard(value); } }).catch(() => { if (alive.current) setError(true); });
    return () => { alive.current = false; clearTimeout(timer.current); void flush().catch(() => {}); };
  }, [repository, file.path]);
  useEffect(() => beforeLeave(flush), [repository, file.path]);
  useImperativeHandle(editorRef, () => ({ flush }));
  useEffect(() => {
    // Returning to an already-open board after using another device must show the
    // newly synchronized layout. Never replace edits still waiting for local save.
    const before = current.current;
    if (!before || dirty.current) return;
    let active = true;
    void repository.readBoard(file).then(next => {
      if (active && !dirty.current && current.current === before && JSON.stringify(next) !== JSON.stringify(before)) {
        current.current = next; setBoard(next); setUndo([]); setRedo([]);
      }
    }).catch(() => { if (active) notice(t('boardReadError')); });
    return () => { active = false; };
  }, [repository, file.revision, file.hash]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) modifierNoSnap.current = true;
      if (event.code !== 'Space' || event.repeat) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input,textarea,button,select,a,[contenteditable="true"],[role="button"],[role="menuitem"],[role="dialog"]')) return;
      if (document.querySelector('[role="dialog"],.floating-capture')) return;
      if (target && target !== document.body && target !== document.documentElement && !canvasRef.current?.contains(target)) return;
      event.preventDefault();
      setSpacePan(true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (!event.metaKey && !event.ctrlKey && !event.altKey) modifierNoSnap.current = false;
      if (event.code === 'Space') setSpacePan(false);
    };
    const onBlur = () => { setSpacePan(false); modifierNoSnap.current = false; };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  const commit = (next: Board, history = true) => {
    if (!current.current) return;
    if (history) { setUndo(previous => [...previous.slice(-49), current.current!]); setRedo([]); }
    current.current = next; dirty.current = true; setBoard(next); setSaving(true);
    clearTimeout(timer.current); timer.current = setTimeout(() => { void flush().catch(() => {}); }, 350);
  };
  const update = (item: Placement) => { if (current.current) commit({ ...current.current, items: current.current.items.map(value => value.id === item.id ? item : value) }); };
  const updateLinkLabel = (id: string, label: string) => {
    if (!current.current) return;
    commit({ ...current.current, links: current.current.links.map(link => link.id === id ? { ...link, label } : link) });
  };

  useEffect(() => {
    if (!board || dragStart.current) return;
    setNodes(previous => board.items.map((item, index) => ({
      ...previous.find(node => node.id === item.id),
      id: item.id,
      type: 'card',
      position: { x: item.x, y: item.y },
      style: { width: item.width, height: item.folded && item.id !== editingId ? 72 : item.height },
      zIndex: item.kind === 'section' ? index : 100 + index,
      data: { item, file: item.card ? resolveCard(item.card, files) : undefined, store, vaultId, editing: item.id === editingId, edit: setEditingId, notice, open, update },
    })));
  }, [board, files, editingId]);

  useEffect(() => {
    if (!onBoardCardsChange) return;
    const placed = new Map<string, string>();
    if (board) {
      for (const item of board.items) {
        if (!item.card) continue;
        const resolved = resolveCard(item.card, files);
        if (resolved && !placed.has(resolved.path)) placed.set(resolved.path, item.card.id);
      }
    }
    onBoardCardsChange(placed);
  }, [board, files, onBoardCardsChange]);

  useEffect(() => {
    if (!board || !focusCard) return;
    const rawId = focusCard.replace(/:\d{13}$/, '');
    const item = board.items.find(value => value.card?.id === rawId);
    if (item) void setCenter(item.x + item.width / 2, item.y + item.height / 2, { zoom: 1, duration: 220 });
  }, [!!board, focusCard]);

  useEffect(() => {
    if (!board?.items.length || hasFitted.current) return;
    hasFitted.current = true;
    const frame = requestAnimationFrame(() => { void fitView({ maxZoom: 1, minZoom: MIN_FIT_ZOOM, padding: 0.2 }); });
    return () => cancelAnimationFrame(frame);
  }, [!!board?.items.length]);

  const add = (kind: Placement['kind'], reference?: VaultSummary, position?: { x: number; y: number }) => {
    const value = current.current; if (!value) return;
    const bounds = canvasRef.current?.getBoundingClientRect();
    const center = position ?? screenToFlowPosition({ x: bounds ? bounds.left + bounds.width / 2 : window.innerWidth / 2, y: bounds ? bounds.top + bounds.height / 2 : window.innerHeight / 2 });
    let width = kind === 'section' ? 640 : 280, height = kind === 'section' ? 420 : kind === 'text' ? 140 : 240;
    let x = center.x - width / 2, y = center.y - height / 2;
    const chosen = new Set(nodes.filter(node => node.selected).map(node => node.id));
    const content = value.items.filter(item => item.kind !== 'section' && (kind !== 'section' || !chosen.size || chosen.has(item.id)));
    if (!position && content.length) {
      if (kind === 'section') {
        x = Math.min(...content.map(item => item.x)) - 32; y = Math.min(...content.map(item => item.y)) - 70;
        width = Math.max(...content.map(item => item.x + item.width)) - x + 32;
        height = Math.max(...content.map(item => item.y + item.height)) - y + 32;
      } else {
        for (let step = 0; step < 12; step++) {
          const overlaps = content.some(item => Math.abs(item.x - x) < 28 && Math.abs(item.y - y) < 28);
          if (!overlaps) break;
          x += 36; y += 36;
        }
      }
    }
    const id = uniqueId();
    commit({ ...value, items: [...value.items, { id, kind, x, y, width, height,
      ...(reference ? { card: cardRef(reference) } : { text: '' }) }] });
    return id;
  };

  useEffect(() => { if (board && addFile) { add('card', addFile); added(); } }, [!!board, addFile]);
  useEffect(() => {
    if (!board) return;
    let changed = false;
    const items = board.items.map(item => {
      if (!item.aiRequest || !item.card?.id.startsWith('path:')) return item;
      const result = resolveCard(item.card, files);
      if (!result) return item;
      changed = true; return { ...item, card: cardRef(result) };
    });
    if (changed) commit({ ...board, items }, false);
  }, [board, files]);

  useEffect(() => {
    if (!contextMenu) return;
    const away = (event: PointerEvent) => { if (!(event.target as Element)?.closest('.board-context-menu')) setContextMenu(null); };
    const esc = (event: KeyboardEvent) => { if (event.key === 'Escape') setContextMenu(null); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [contextMenu]);

  const submitAction = async (kind?: CardAiAction, retryId?: string) => {
    if (actionLock.current || !current.current) return;
    actionLock.current = true; setActionBusy(true);
    try {
      let request: CardAiRequest;
      if (retryId) {
        const saved = await store.preference<CardAiRequest | null>(`board-ai:${vaultId}:${retryId}`, null);
        if (!saved) throw new Error('AI_REQUEST_MISSING');
        request = saved;
      } else {
        const id = uniqueId();
        const title = `${t(kind === 'compare' ? 'aiCompare' : kind === 'challenge' ? 'aiChallenge' : 'aiSummarize')} · ${displayTitle(file)}`.slice(0, 100);
        const prepared = await prepareCardAiAction(store, vaultId, current.current, nodes.filter(node => node.selected).map(node => node.id), kind!, id, title);
        request = prepared.request;
        const all = current.current.items;
        const x = all.length ? Math.max(...all.map(item => item.x + item.width)) + 60 : 0;
        commit({ ...current.current, items: [...all, { id: uniqueId(), kind: 'card', card: { id: `path:${prepared.targetPath}`, path: prepared.targetPath }, aiRequest: id, x, y: all[0]?.y ?? 0, width: 320, height: 280 }] });
        await store.savePreference(`board-ai:${vaultId}:${id}`, request);
        await flush();
      }
      const receipt = await store.host.call<CardAiReceipt>('cardAi', request);
      if (!receipt || !['submitted', 'draft'].includes(receipt.disposition)) throw new Error('AI_RECEIPT_UNKNOWN');
      notice(t(receipt.disposition === 'draft' ? 'aiDraftReady' : 'aiSubmitted'));
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      notice(t(code === 'AI_REQUIRES_EXCERPTS' ? 'aiRequiresExcerpts' : code === 'AI_SELECTION_EMPTY' ? 'aiSelectCards' : code === 'AI_CONTEXT_TOO_LARGE' ? 'aiContextTooLarge' : 'aiSubmitFailed'));
    } finally { actionLock.current = false; if (alive.current) setActionBusy(false); }
  };

  const selected = nodes.filter(node => node.selected).map(node => node.id);
  const canAct = !!board && selectedCards(board, selected).length > 0;
  const retryItem = board?.items.find(item => selected.includes(item.id) && item.aiRequest && item.card && !resolveCard(item.card, files));

  const edges: CanvasEdge[] = board?.links.map(link => {
    const fromSide = typeof link.extra?.fromSide === 'string' ? link.extra.fromSide : undefined;
    const toSide = typeof link.extra?.toSide === 'string' ? link.extra.toSide : undefined;
    const edgeStyle = readEdgeStyle(link.extra);
    const isSel = link.id === selectedEdge;
    const stroke = boardColorToken(edgeStyle.color) ?? (isSel ? 'var(--w-clay)' : 'var(--w-muted)');
    return {
      id: link.id,
      type: 'styled',
      source: link.from,
      target: link.to,
      ...(fromSide ? { sourceHandle: fromSide } : {}),
      ...(toSide ? { targetHandle: toSide } : {}),
      zIndex: 50,
      selected: isSel,
      ...(edgeStyle.fromEnd === 'arrow' ? { markerStart: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: stroke } } : {}),
      ...(edgeStyle.toEnd === 'arrow' ? { markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: stroke } } : {}),
      data: {
        link,
        edgeStyle,
        editing: editingEdge === link.id,
        startEdit: id => { setSelectedEdge(id); setEditingEdge(id); },
        changeLabel: updateLinkLabel,
        stopEdit: () => setEditingEdge(null),
      },
    };
  }) ?? [];

  if (error) return <div className="empty"><p>{t('boardReadError')}</p><button onClick={() => { setError(false); void repository.readBoard(file).then(value => { current.current = value; setBoard(value); }).catch(() => setError(true)); }}>{t('retry')}</button></div>;
  if (!board) return <p className="empty">{t('processing')}</p>;

  const isHand = toolMode === 'hand' || spacePan;
  const undoStep = () => { const value = undo.at(-1); if (!value) return; setRedo(previous => [...previous, current.current!]); setUndo(previous => previous.slice(0, -1)); commit(value, false); };
  const redoStep = () => { const value = redo.at(-1); if (!value) return; setUndo(previous => [...previous, current.current!]); setRedo(previous => previous.slice(0, -1)); commit(value, false); };
  const cardCount = board.items.filter(item => item.kind === 'card').length, sectionCount = board.items.filter(item => item.kind === 'section').length;
  const removeSelected = () => { const ids = nodes.filter(node => node.selected).map(node => node.id); if (ids.length) commit({ ...board, items: board.items.filter(item => !ids.includes(item.id)), links: board.links.filter(link => !ids.includes(link.from) && !ids.includes(link.to)) }); };
  const removeEdge = (id: string) => {
    commit({ ...board, links: board.links.filter(link => link.id !== id) });
    setSelectedEdge(null); setEditingEdge(null);
  };
  const removeNodeById = (id: string) => {
    commit({ ...board, items: board.items.filter(item => item.id !== id), links: board.links.filter(link => link.from !== id && link.to !== id) });
  };
  const duplicateSelected = () => {
    const ids = new Set(selected);
    if (!ids.size) return;
    const copies: Placement[] = board.items.filter(item => ids.has(item.id)).map(item => ({
      ...item,
      id: uniqueId(),
      x: item.x + 28,
      y: item.y + 28,
      ...(item.extra ? { extra: { ...item.extra } } : {}),
    }));
    if (!copies.length) return;
    commit({ ...board, items: [...board.items, ...copies] });
    const copyIds = new Set(copies.map(item => item.id));
    requestAnimationFrame(() => setNodes(prev => prev.map(node => ({ ...node, selected: copyIds.has(node.id) }))));
  };
  const patchSelectedNodes = (patch: Partial<NodeStyle>) => {
    const ids = new Set(selected);
    if (!ids.size) return;
    commit({
      ...board,
      items: board.items.map(item => ids.has(item.id) ? { ...item, extra: patchNodeStyle(item.extra, patch) } : item),
    });
  };
  const patchSelectedEdge = (patch: Partial<EdgeStyle>) => {
    if (!selectedEdge) return;
    commit({
      ...board,
      links: board.links.map(link => link.id === selectedEdge ? { ...link, extra: patchEdgeStyle(link.extra, patch) } : link),
    });
  };
  const reorderSelected = (action: LayerAction) => {
    if (selected.length !== 1) return;
    commit({ ...board, items: reorderPlacement(board.items, selected[0], action) });
  };
  const alignSelected = (mode: AlignMode) => {
    if (selected.length < 2) return;
    commit({ ...board, items: alignPlacements(board.items, selected, mode) });
  };
  const fitCanvas = () => { void fitView({ maxZoom: 1, minZoom: MIN_FIT_ZOOM, padding: 0.2, duration: 180 }); };

  const selectedItems = board.items.filter(item => selected.includes(item.id));
  const activeLink = selectedEdge ? board.links.find(link => link.id === selectedEdge) : undefined;
  const contextNode = contextMenu?.nodeId ? nodes.find(node => node.id === contextMenu.nodeId) : undefined;

  return <section className={`whiteboard-editor${isHand ? ' is-hand-mode' : ''}`} onKeyDown={event => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('input,textarea,[contenteditable="true"]')) return;
    const inControl = !!target?.closest('button,select,a,[role="button"],[role="menuitem"]');
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (mod && key === 'z') {
      event.preventDefault(); if (event.shiftKey) redoStep(); else undoStep(); return;
    }
    if (mod && key === 'd' && selected.length) {
      event.preventDefault(); duplicateSelected(); return;
    }
    if (mod && key === '0') {
      event.preventDefault(); fitCanvas(); return;
    }
    if (mod && key === '1') {
      event.preventDefault(); void zoomTo(1, { duration: 150 }); return;
    }
    if (mod && (event.key === '=' || event.key === '+')) {
      event.preventDefault(); void zoomIn({ duration: 150 }); return;
    }
    if (mod && event.key === '-') {
      event.preventDefault(); void zoomOut({ duration: 150 }); return;
    }
    if (event.key === 'Escape') {
      setSelectedEdge(null); setEditingEdge(null); setContextMenu(null); setEditingId(null); setToolMode('select'); return;
    }
    if (inControl) return;
    if (!mod && !event.altKey) {
      if (key === 'v') { setToolMode('select'); return; }
      if (key === 'h') { setToolMode('hand'); return; }
      if (key === 't') { event.preventDefault(); add('text'); return; }
      if (key === 'f') { event.preventDefault(); add('section'); return; }
      if (event.shiftKey && key === 'g') { event.preventDefault(); setShowGrid(v => !v); return; }
    }
    if (event.key === 'Enter') {
      if (selectedEdge) { event.preventDefault(); setEditingEdge(selectedEdge); return; }
      if (selected.length === 1) {
        const targetNode = nodes.find(node => node.id === selected[0]);
        if (targetNode?.data.file) {
          event.preventDefault();
          if (editable(targetNode.data.file)) setEditingId(targetNode.id);
          else open(targetNode.data.file);
        }
      }
    }
  }}>
    <header className="board-head">
      <h1>{displayTitle(file)}</h1>
      <div className="meta">
        <span>{tf('boardCount', { n: cardCount })}</span>
        {sectionCount > 0 && <span>{tf('sectionCount', { n: sectionCount })}</span>}
        <span role="status" className={saveFailed ? 'error' : undefined}>
          <i className={`board-status-dot${saveFailed ? ' warn' : saving ? ' live' : ''}`} aria-hidden="true" />
          {saveFailed ? t('boardSaveError') : saving ? t('processing') : t('boardSaved')}
        </span>
      </div>
    </header>

    {!editingId && activeLink ? (
      <WhiteboardInspector
        kind="edge"
        style={readEdgeStyle(activeLink.extra)}
        label={activeLink.label ?? ''}
        onLabelChange={value => updateLinkLabel(activeLink.id, value)}
        onPatchStyle={patchSelectedEdge}
        onRemove={() => removeEdge(activeLink.id)}
      />
    ) : !editingId && selectedItems.length > 0 ? (
      <WhiteboardInspector
        kind="nodes"
        count={selectedItems.length}
        style={readNodeStyle(selectedItems[0].extra)}
        onPatchStyle={patchSelectedNodes}
        onLayer={selectedItems.length === 1 ? reorderSelected : undefined}
        onAlign={selectedItems.length >= 2 ? alignSelected : undefined}
        onWrapSection={selectedItems.length >= 2 ? () => add('section') : undefined}
        onDuplicate={duplicateSelected}
        onRemove={removeSelected}
      />
    ) : null}

    <div className="whiteboard-tools" role="toolbar" aria-label={t('whiteboards')}>
      <button type="button" className="icon-button" aria-label="选择模式" title="选择 / 框选 (V)" aria-pressed={!isHand} onClick={() => setToolMode('select')}>
        <Icon name="pointer" width={15} height={15} />
      </button>
      <button type="button" className="icon-button" aria-label="抓手模式" title="抓手平移 (H / 按住 Space)" aria-pressed={isHand} onClick={() => setToolMode('hand')}>
        <Icon name="hand" width={15} height={15} />
      </button>
      <span className="tool-sep" />
      <ToolMenu label={t('addMenu')} icon="plus" nativeMenu={{ store, items: [{ key: 'text', label: t('addText') }, { key: 'section', label: t('addSection') }], choose: key => add(key === 'section' ? 'section' : 'text') }}>{close => <><button role="menuitem" onClick={() => { close(); add('text'); }}><Icon name="note" />{t('addText')} <kbd>T</kbd></button><button role="menuitem" onClick={() => { close(); add('section'); }}><Icon name="frame" />{t('addSection')} <kbd>F</kbd></button></>}</ToolMenu>
      <ToolMenu label={t('aiMenu')} icon="spark" className="clay" disabled={actionBusy} nativeMenu={{ store, items: (['summarize', 'compare', 'challenge'] as const).map(kind => ({ key: kind, label: t(kind === 'compare' ? 'aiCompare' : kind === 'challenge' ? 'aiChallenge' : 'aiSummarize'), disabled: !canAct || actionBusy })), choose: key => { if (key === 'summarize' || key === 'compare' || key === 'challenge') void submitAction(key); } }}>{close => <>{!canAct && <small>{t('aiNeedsSelection')}</small>}{(['summarize', 'compare', 'challenge'] as const).map(kind => <button key={kind} role="menuitem" disabled={!canAct || actionBusy} onClick={() => { close(); void submitAction(kind); }}>{t(kind === 'compare' ? 'aiCompare' : kind === 'challenge' ? 'aiChallenge' : 'aiSummarize')}</button>)}</>}</ToolMenu>
      {retryItem && <button disabled={actionBusy} onClick={() => void submitAction(undefined, retryItem.aiRequest)}>{t('retryAiSubmit')}</button>}
      <span className="tool-sep" />
      <button className="icon-button" aria-label={t('undo')} title={`${t('undo')} ⌘Z`} disabled={!undo.length} onClick={undoStep}><Icon name="undo" /></button>
      <button className="icon-button" aria-label={t('redo')} title={`${t('redo')} ⇧⌘Z`} disabled={!redo.length} onClick={redoStep}><Icon name="redo" /></button>
    </div>

    <div ref={canvasRef} className={`whiteboard-canvas${dragOver ? ' is-drop-target' : ''}`}
      onDragEnter={event => {
        if (!getDraggingCardPath() && !Array.from(event.dataTransfer.types).includes('application/x-kos-card')) return;
        event.preventDefault();
        dragDepth.current += 1;
        setDragOver(true);
      }}
      onDragOver={event => {
        if (!getDraggingCardPath() && !Array.from(event.dataTransfer.types).includes('application/x-kos-card')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={event => {
        if (!getDraggingCardPath() && !Array.from(event.dataTransfer.types).includes('application/x-kos-card')) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragOver(false);
      }}
      onDrop={event => {
        event.preventDefault();
        dragDepth.current = 0;
        setDragOver(false);
        const path = event.dataTransfer.getData('application/x-kos-card') || getDraggingCardPath() || event.dataTransfer.getData('text/plain');
        setDraggingCardPath(null);
        const source = files.find(item => !item.deleted && item.path === path);
        if (source) {
          add('card', source, screenToFlowPosition({ x: event.clientX, y: event.clientY }));
        }
      }}>
      <ReactFlow<CanvasNode, CanvasEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        proOptions={{ hideAttribution: true }}
        connectionMode={ConnectionMode.Loose}
        elevateNodesOnSelect={false}
        edgesReconnectable
        selectionOnDrag={!isHand}
        selectionMode={SelectionMode.Partial}
        panOnDrag={isHand ? true : [1]}
        panOnScroll={IS_MAC}
        panOnScrollSpeed={1}
        panOnScrollMode={PanOnScrollMode.Free}
        zoomOnPinch
        zoomActivationKeyCode={['Meta', 'Control']}
        fitView
        fitViewOptions={{ maxZoom: 1, minZoom: MIN_FIT_ZOOM }}
        minZoom={0.15}
        maxZoom={2.5}
        ariaLabelConfig={{ 'controls.zoomIn.ariaLabel': t('zoomIn'), 'controls.zoomOut.ariaLabel': t('zoomOut'), 'controls.fitView.ariaLabel': t('fitCanvas') }}
        onNodesChange={changes => {
          const positions = changes.flatMap(change => change.type === 'position' && change.position ? [{ id: change.id, ...change.position }] : []);
          let movingBoard: Board | null = null;
          if (positions.length && dragStart.current) {
            let adjusted = positions;
            if (positions.length === 1 && !modifierNoSnap.current) {
              const target = dragStart.current.items.find(item => item.id === positions[0].id);
              if (target) {
                const others = dragStart.current.items
                  .filter(item => item.id !== target.id)
                  .map(item => ({ id: item.id, x: item.x, y: item.y, width: item.width, height: item.folded ? 72 : item.height }));
                const zoom = getZoom() || 1;
                const threshold = Math.min(12, Math.max(4, 6 / zoom));
                const snapped = computeSnapGuides(
                  { id: target.id, x: positions[0].x, y: positions[0].y, width: target.width, height: target.folded ? 72 : target.height },
                  others,
                  threshold,
                );
                adjusted = [{ id: target.id, x: snapped.x, y: snapped.y }];
                snappedDragPositions.current.set(target.id, { x: snapped.x, y: snapped.y });
                setSnapGuides(snapped.guides);
              }
            } else {
              snappedDragPositions.current.clear();
              setSnapGuides([]);
            }
            movingBoard = movePlacements(dragStart.current, adjusted);
          }
          setNodes(previous => {
            const next = applyNodeChanges(changes, previous);
            if (!movingBoard) return next;
            return next.map(node => { const item = movingBoard!.items.find(item => item.id === node.id); return item ? { ...node, position: { x: item.x, y: item.y } } : node; });
          });
          const value = current.current; if (!value) return;
          let next = value;
          for (const change of changes) {
            if (change.type === 'remove') next = { ...next, items: next.items.filter(item => item.id !== change.id), links: next.links.filter(link => link.from !== change.id && link.to !== change.id) };
            if (change.type === 'dimensions' && change.resizing === false && change.dimensions) next = { ...next, items: next.items.map(item => item.id === change.id ? { ...item, width: change.dimensions!.width, height: change.dimensions!.height } : item) };
          }
          if (next !== value) commit(next);
        }}
        onNodeDragStart={event => {
          dragStart.current = current.current;
          altDragOrigin.current = event.altKey ? current.current : null;
          snappedDragPositions.current.clear();
        }}
        onNodeDragStop={(_, node, dragged) => {
          setSnapGuides([]);
          const moved = dragged.length ? dragged : [node];
          const snappedMap = snappedDragPositions.current;
          const resolvedMoved = moved.map(value => {
            const snapped = snappedMap.get(value.id);
            return { id: value.id, x: snapped ? snapped.x : value.position.x, y: snapped ? snapped.y : value.position.y };
          });
          const origin = dragStart.current ?? current.current!;
          const altOrigin = altDragOrigin.current;
          dragStart.current = null;
          altDragOrigin.current = null;
          snappedDragPositions.current.clear();

          if (altOrigin) {
            const copies: Placement[] = [];
            for (const entry of resolvedMoved) {
              const source = altOrigin.items.find(item => item.id === entry.id);
              if (source) {
                copies.push({
                  ...source,
                  id: uniqueId(),
                  x: Math.round(entry.x),
                  y: Math.round(entry.y),
                  ...(source.extra ? { extra: { ...source.extra } } : {}),
                });
              }
            }
            if (copies.length) {
              commit({ ...altOrigin, items: [...altOrigin.items, ...copies] });
              const copyIds = new Set(copies.map(item => item.id));
              requestAnimationFrame(() => setNodes(prev => prev.map(item => ({ ...item, selected: copyIds.has(item.id) }))));
              return;
            }
          }
          commit(movePlacements(origin, resolvedMoved));
        }}
        onEdgesChange={changes => {
          for (const change of changes) {
            if (change.type === 'select') {
              if (change.selected) setSelectedEdge(change.id);
              else if (change.id === selectedEdge) { setSelectedEdge(null); setEditingEdge(null); }
            }
          }
          const removed = changes.filter(change => change.type === 'remove').map(change => change.id);
          if (removed.length) {
            commit({ ...current.current!, links: current.current!.links.filter(link => !removed.includes(link.id)) });
            if (selectedEdge && removed.includes(selectedEdge)) { setSelectedEdge(null); setEditingEdge(null); }
          }
        }}
        onConnectStart={(_, params) => {
          connectCompleted.current = false;
          connectOrigin.current = { nodeId: params.nodeId, handleId: params.handleId };
        }}
        onConnect={connection => {
          if (!connection.source || !connection.target || connection.source === connection.target) return;
          connectCompleted.current = true;
          const extra: Record<string, unknown> = {};
          if (connection.sourceHandle) extra.fromSide = connection.sourceHandle;
          if (connection.targetHandle) extra.toSide = connection.targetHandle;
          commit({ ...current.current!, links: [...current.current!.links, { id: uniqueId(), from: connection.source, to: connection.target, ...(Object.keys(extra).length ? { extra } : {}) }] });
        }}
        onConnectEnd={event => {
          const origin = connectOrigin.current;
          connectOrigin.current = null;
          if (connectCompleted.current || !origin?.nodeId || !current.current) return;
          const target = event.target as Element | null;
          if (!target?.classList.contains('react-flow__pane')) return;
          const point = 'changedTouches' in event && event.changedTouches.length
            ? { x: event.changedTouches[0].clientX, y: event.changedTouches[0].clientY }
            : 'clientX' in event ? { x: event.clientX, y: event.clientY } : null;
          if (!point) return;
          const flowPos = screenToFlowPosition(point);
          const id = uniqueId();
          const width = 240, height = 120;
          const newItem: Placement = { id, kind: 'text', x: Math.round(flowPos.x - width / 2), y: Math.round(flowPos.y - height / 2), width, height, text: '' };
          const extra: Record<string, unknown> = {};
          if (origin.handleId) extra.fromSide = origin.handleId;
          const toSide = oppositeSide(origin.handleId);
          if (toSide) extra.toSide = toSide;
          const newLink: BoardLink = { id: uniqueId(), from: origin.nodeId, to: id, ...(Object.keys(extra).length ? { extra } : {}) };
          commit({ ...current.current, items: [...current.current.items, newItem], links: [...current.current.links, newLink] });
        }}
        onReconnect={(oldEdge, newConnection: Connection) => {
          if (!current.current || !newConnection.source || !newConnection.target || newConnection.source === newConnection.target) return;
          commit({
            ...current.current,
            links: current.current.links.map(link => {
              if (link.id !== oldEdge.id) return link;
              const nextExtra: Record<string, unknown> = { ...(link.extra ?? {}) };
              if (newConnection.sourceHandle) nextExtra.fromSide = newConnection.sourceHandle; else delete nextExtra.fromSide;
              if (newConnection.targetHandle) nextExtra.toSide = newConnection.targetHandle; else delete nextExtra.toSide;
              return { ...link, from: newConnection.source!, to: newConnection.target!, ...(Object.keys(nextExtra).length ? { extra: nextExtra } : { extra: undefined }) };
            }),
          });
        }}
        onEdgeClick={(_, edge) => { setSelectedEdge(edge.id); setContextMenu(null); }}
        onEdgeDoubleClick={(_, edge) => { setSelectedEdge(edge.id); setEditingEdge(edge.id); setContextMenu(null); }}
        onPaneClick={event => {
          setSelectedEdge(null); setEditingEdge(null); setContextMenu(null);
          if (isHand) return;
          const now = Date.now(), prev = lastPaneClick.current;
          if (prev && now - prev.time < 320 && Math.hypot(event.clientX - prev.x, event.clientY - prev.y) < 12) {
            lastPaneClick.current = null;
            add('text', undefined, screenToFlowPosition({ x: event.clientX, y: event.clientY }));
          } else {
            lastPaneClick.current = { time: now, x: event.clientX, y: event.clientY };
          }
        }}
        onPaneContextMenu={event => {
          event.preventDefault();
          const rect = canvasRef.current?.getBoundingClientRect();
          const x = rect ? Math.min(Math.max(8, event.clientX - rect.left), rect.width - 180) : event.clientX;
          const y = rect ? Math.min(Math.max(8, event.clientY - rect.top), rect.height - 160) : event.clientY;
          setContextMenu({ x, y, flow: screenToFlowPosition({ x: event.clientX, y: event.clientY }) });
        }}
        onNodeClick={() => { setSelectedEdge(null); setEditingEdge(null); setContextMenu(null); }}
        onNodeDoubleClick={(_, node) => { if (node.data.file) { if (editable(node.data.file)) setEditingId(node.id); else open(node.data.file); } }}
        onNodeContextMenu={(event, node) => {
          event.preventDefault();
          const rect = canvasRef.current?.getBoundingClientRect();
          const x = rect ? Math.min(Math.max(8, event.clientX - rect.left), rect.width - 180) : event.clientX;
          const y = rect ? Math.min(Math.max(8, event.clientY - rect.top), rect.height - 180) : event.clientY;
          setContextMenu({ x, y, flow: screenToFlowPosition({ x: event.clientX, y: event.clientY }), nodeId: node.id });
        }}>
        {showGrid && <Background gap={22} size={1.2} color="var(--w-line-strong)" />}
        <SnapGuidesOverlay guides={snapGuides} />
        <BoardZoomControls showGrid={showGrid} onToggleGrid={() => setShowGrid(v => !v)} onFit={fitCanvas} />
      </ReactFlow>
      {contextMenu && <div className="board-context-menu" role="menu" style={{ left: contextMenu.x, top: contextMenu.y }}>
        {contextNode ? <>
          {contextNode.data.file && editable(contextNode.data.file) && <button type="button" role="menuitem" onClick={() => { setEditingId(contextNode.id); setContextMenu(null); }}><Icon name="edit" width={14} height={14} />{t('edit')}</button>}
          {contextNode.data.file && <button type="button" role="menuitem" onClick={() => { open(contextNode.data.file!); setContextMenu(null); }}><Icon name="open" width={14} height={14} />{t('open')}</button>}
          {contextNode.data.item.kind === 'card' && <button type="button" role="menuitem" onClick={() => { update({ ...contextNode.data.item, folded: !contextNode.data.item.folded }); setContextMenu(null); }}><Icon name={contextNode.data.item.folded ? 'plus' : 'minus'} width={14} height={14} />{t(contextNode.data.item.folded ? 'expandCard' : 'foldCard')}</button>}
          <button type="button" role="menuitem" onClick={() => {
            const src = contextNode.data.item;
            commit({ ...board, items: [...board.items, { ...src, id: uniqueId(), x: src.x + 28, y: src.y + 28, ...(src.extra ? { extra: { ...src.extra } } : {}) }] });
            setContextMenu(null);
          }}><Icon name="cards" width={14} height={14} />复制</button>
          <button type="button" role="menuitem" className="danger" onClick={() => { removeNodeById(contextNode.id); setContextMenu(null); }}><Icon name="trash" width={14} height={14} />{t('removeFromBoard')}</button>
        </> : <>
          <button type="button" role="menuitem" onClick={() => { add('text', undefined, contextMenu.flow); setContextMenu(null); }}><Icon name="note" width={14} height={14} />{t('addText')}</button>
          <button type="button" role="menuitem" onClick={() => { add('section', undefined, contextMenu.flow); setContextMenu(null); }}><Icon name="frame" width={14} height={14} />{t('addSection')}</button>
          <button type="button" role="menuitem" onClick={() => { fitCanvas(); setContextMenu(null); }}><Icon name="search" width={14} height={14} />{t('fitCanvas')}</button>
        </>}
      </div>}
      {!board.items.length && <p className="board-empty">{t('boardEmpty')}</p>}
    </div>
  </section>;
}

function ToolMenu({ label, icon, className, disabled, nativeMenu, children }: { label: string; icon: string; className?: string; disabled?: boolean; nativeMenu?: { store: LibraryModel; items: Array<{ key: string; label: string; disabled?: boolean }>; choose(key: string): void }; children(close: () => void): ReactNode }) {
  const [open, setOpen] = useState(false), ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (!ref.current?.contains(event.target as globalThis.Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', escape); };
  }, [open]);
  const openMenu = async () => {
    if (nativeMenu && window.__UMEDA_BOOT__?.platform === 'mobile') {
      const result = await nativeMenu.store.host.call<{ kind: 'action'; key: string } | { kind: 'cancel' } | { kind: 'fallback' }>('actionMenu', { title: label, cancelLabel: t('close'), items: nativeMenu.items });
      if (result.kind === 'action') {
        nativeMenu.choose(result.key);
        return;
      }
      if (result.kind === 'cancel') return;
    }
    setOpen(value => !value);
  };
  return <div ref={ref} className="tool-menu">
    <button className={className} aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => { void openMenu(); }}><Icon name={icon} />{label}<Icon name="chevron" width={14} height={14} /></button>
    {open && <div role="menu" aria-label={label}>{children(() => setOpen(false))}</div>}
  </div>;
}
