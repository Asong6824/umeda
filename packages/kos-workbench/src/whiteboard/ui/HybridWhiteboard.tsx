import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import type { VaultSummary } from '@cindy/device-link';
import type { LibraryModel } from '../../library/model';
import { prepareCardAiAction, type CardAiAction, type CardAiReceipt, type CardAiRequest } from '../../cards/actions';
import { selectedCards } from '../../cards/geometry';
import { cardRef, resolveCard, reviewPendingHint, serializeCanvas, type Whiteboard as Board } from '../../cards/model';
import { CardRepository } from '../../cards/repository';
import { displayTitle, EDIT_MAX_BYTES } from '../../documents';
import { beforeLeave, uniqueId } from '../../host';
import { t } from '../../messages';
import { Icon } from '../../ui/Icons';
import { getDraggingCardPath, setDraggingCardPath } from '../../ui/whiteboardStyle';
import { WhiteboardEngine } from '../engine/engine';
import { renderAuxCanvas, renderBaseCanvas, resolvePaletteFromElement, type ResolvedPalette } from '../engine/renderer';
import { type EngineUiSnapshot } from '../engine/types';
import { MIN_FIT_ZOOM, screenToWorld, worldToScreen } from '../engine/viewport';
import { BoardChrome } from './BoardChrome';
import { BoardMinimap } from './BoardMinimap';
import { CanvasSearch, type CanvasSearchMatch } from './CanvasSearch';
import { CardPickerModal } from './CardPickerModal';
import { FloatingToolbar, type ToolbarAnchor } from './FloatingToolbar';
import { QuickCreateMenu } from './QuickCreateMenu';
import { RichCardLayer } from './RichCardLayer';

export interface HybridWhiteboardProps {
  store: LibraryModel;
  vaultId: string;
  file: VaultSummary;
  files: VaultSummary[];
  addFile: VaultSummary | null;
  added(): void;
  open(file: VaultSummary, target?: string, editMode?: boolean): void;
  notice(message: string): void;
  focusCard?: string;
  editorRef?: Ref<{ flush(): Promise<void> }>;
  onBoardCardsChange?(placed: Map<string, string>): void;
}

const editableMarkdown = (file?: VaultSummary) => !!file && /\.(md|txt)$/i.test(file.path) && file.size <= EDIT_MAX_BYTES;
const isMacPlatform = () =>
  typeof navigator !== 'undefined' && /mac|iphone|ipad|ipod/i.test(`${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`);

function hasScrollableOverflow(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
}

export function HybridWhiteboard({
  store,
  vaultId,
  file,
  files,
  addFile,
  added,
  open,
  notice,
  focusCard,
  editorRef,
  onBoardCardsChange,
}: HybridWhiteboardProps) {
  const repository = useMemo(() => new CardRepository(store, vaultId), [store, vaultId]);

  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [dragOver, setDragOver] = useState(false);
  const [cardPickerOpen, setCardPickerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [minimapOpen, setMinimapOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; world: { x: number; y: number }; nodeId?: string; edgeId?: string } | null>(null);

  const rootRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);
  const setStageNode = useCallback((el: HTMLDivElement | null) => {
    stageRef.current = el;
    setStageEl(el);
  }, []);
  const baseCanvasRef = useRef<HTMLCanvasElement>(null);
  const auxCanvasRef = useRef<HTMLCanvasElement>(null);
  const domLayerRef = useRef<HTMLDivElement>(null);

  const currentBoardRef = useRef<Board | null>(null);
  const fileRef = useRef(file);
  fileRef.current = file;
  const repositoryRef = useRef(repository);
  repositoryRef.current = repository;
  const noticeRef = useRef(notice);
  noticeRef.current = notice;
  const addedRef = useRef(added);
  addedRef.current = added;
  const onBoardCardsChangeRef = useRef(onBoardCardsChange);
  onBoardCardsChangeRef.current = onBoardCardsChange;
  const lastPlacedKeyRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const savingChainRef = useRef(Promise.resolve());
  const aliveRef = useRef(true);
  const hasFittedRef = useRef(false);
  const actionLockRef = useRef(false);
  const dragDepthRef = useRef(0);
  const lastPaneClickRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const showGridRef = useRef(showGrid);
  showGridRef.current = showGrid;

  const paletteRef = useRef<ResolvedPalette>(resolvePaletteFromElement(null));
  const rafRef = useRef<number | null>(null);
  const pinchRef = useRef<{ dist: number; midX: number; midY: number } | null>(null);

  const flush = useCallback(() => {
    clearTimeout(saveTimerRef.current);
    if (!dirtyRef.current || !currentBoardRef.current) return savingChainRef.current;
    const next = currentBoardRef.current;
    const targetFile = fileRef.current;
    const repo = repositoryRef.current;
    const operation = savingChainRef.current.catch(() => {}).then(() => repo.saveBoard(targetFile, next));
    savingChainRef.current = operation;
    return operation
      .then(() => {
        if (currentBoardRef.current === next) dirtyRef.current = false;
        if (aliveRef.current) { setSaving(false); setSaveFailed(false); }
      })
      .catch(err => {
        if (aliveRef.current) { setSaving(false); setSaveFailed(true); noticeRef.current(t('boardSaveError')); }
        throw err;
      });
  }, []);

  const scheduleCommit = useCallback((next: Board) => {
    currentBoardRef.current = next;
    dirtyRef.current = true;
    setSaving(true);
    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => { void flush().catch(() => {}); }, 350);
  }, [flush]);

  // Single stable engine instance per mounted whiteboard — never recreated on file revision updates.
  const engine = useMemo(() => new WhiteboardEngine({
    generateId: uniqueId,
    onCommit: ({ board }) => scheduleCommit(board),
  }), [scheduleCommit]);

  const [ui, setUi] = useState<EngineUiSnapshot>(() => engine.getUiSnapshot());

  const paintNow = useCallback(() => {
    rafRef.current = null;
    const vp = engine.getViewport();
    const domLayer = domLayerRef.current;
    if (domLayer) {
      domLayer.style.transform = `translate3d(${vp.x}px, ${vp.y}px, 0) scale(${vp.zoom})`;
      // During 60fps drag/resize, sync mutated DOM node rects directly so zero React re-renders happen mid-gesture.
      if (engine.isInteracting()) {
        for (const el of domLayer.querySelectorAll<HTMLElement>('[data-node-id]')) {
          const id = el.dataset.nodeId;
          if (!id) continue;
          const n = engine.getNode(id);
          if (!n) continue;
          el.style.left = `${n.x}px`;
          el.style.top = `${n.y}px`;
          if (n.kind !== 'section') {
            el.style.width = `${n.width}px`;
            el.style.height = `${n.kind === 'card' && n.folded ? 72 : n.height}px`;
          } else {
            el.style.width = `${n.width}px`;
          }
        }
      }
    }
    const palette = paletteRef.current;
    if (baseCanvasRef.current) {
      renderBaseCanvas(baseCanvasRef.current, engine, palette, { showGrid: showGridRef.current });
    }
    if (auxCanvasRef.current) {
      renderAuxCanvas(auxCanvasRef.current, engine, palette);
    }
  }, [engine]);

  const schedulePaint = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(paintNow);
  }, [paintNow]);

  // Subscribe to engine render, UI, and cursor streams.
  useEffect(() => {
    const offRender = engine.subscribeRender(schedulePaint);
    const offUi = engine.subscribeUi(snap => setUi(snap));
    const offCursor = engine.subscribeCursor(cursor => {
      if (stageRef.current) stageRef.current.style.cursor = cursor;
    });
    return () => {
      offRender();
      offUi();
      offCursor();
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [engine, schedulePaint]);

  // Track theme & stage resize so Canvas palette & DPR stay exact across Light/Dark & window resizes.
  useEffect(() => {
    if (!stageEl) return;
    const refreshPalette = () => {
      paletteRef.current = resolvePaletteFromElement(stageEl ?? document.documentElement);
      schedulePaint();
    };
    refreshPalette();
    const themeObserver = new MutationObserver(refreshPalette);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] });

    const updateSize = () => {
      const rect = stageEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        engine.setViewSize(Math.round(rect.width), Math.round(rect.height));
      }
      schedulePaint();
    };
    updateSize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateSize) : null;
    ro?.observe(stageEl);
    return () => {
      themeObserver.disconnect();
      ro?.disconnect();
    };
  }, [stageEl, engine, schedulePaint]);

  // Repaint when grid toggles.
  useEffect(() => { schedulePaint(); }, [showGrid, schedulePaint]);

  // Initial board load & unmount flush (keyed strictly on repository + file.path, never file revision).
  useEffect(() => {
    aliveRef.current = true;
    hasFittedRef.current = false;
    lastPlacedKeyRef.current = null;
    setLoaded(false);
    setError(false);
    const targetFile = fileRef.current;
    void repository.readBoard(targetFile)
      .then(value => {
        if (!aliveRef.current) return;
        currentBoardRef.current = value;
        dirtyRef.current = false;
        engine.loadBoard(value, { clearHistory: true });
        // Only auto-fit when opening a non-empty board; empty boards stay centered so dropping the first card never jolts.
        if (value.items.length === 0) hasFittedRef.current = true;
        setLoaded(true);
      })
      .catch(() => { if (aliveRef.current) setError(true); });
    return () => {
      aliveRef.current = false;
      clearTimeout(saveTimerRef.current);
      void flush().catch(() => {});
    };
  }, [repository, file.path, engine, flush]);

  useEffect(() => beforeLeave(flush), [flush]);
  useImperativeHandle(editorRef, () => ({ flush }), [flush]);

  // Refresh board when synced from another device without clobbering local dirty edits.
  useEffect(() => {
    const before = currentBoardRef.current;
    if (!before || dirtyRef.current) return;
    let active = true;
    const targetFile = fileRef.current;
    void repository.readBoard(targetFile)
      .then(next => {
        if (active && !dirtyRef.current && currentBoardRef.current === before && serializeCanvas(next) !== serializeCanvas(before)) {
          currentBoardRef.current = next;
          engine.loadBoard(next, { clearHistory: true });
        }
      })
      .catch(() => { if (active) noticeRef.current(t('boardReadError')); });
    return () => { active = false; };
  }, [repository, file.revision, file.hash, engine]);

  // Initial auto-fit once a non-empty board has loaded and stage has valid bounds.
  useEffect(() => {
    if (!loaded || !stageEl || hasFittedRef.current || ui.nodes.length === 0) return;
    hasFittedRef.current = true;
    const frame = requestAnimationFrame(() => {
      engine.fitView({ maxZoom: 1, minZoom: MIN_FIT_ZOOM, padding: 0.18 });
    });
    return () => cancelAnimationFrame(frame);
  }, [loaded, stageEl, ui.nodes.length, engine]);

  // Report placed card IDs back to KnowledgeApp card shelf only when the placed set actually changes.
  useEffect(() => {
    const notify = onBoardCardsChangeRef.current;
    if (!notify) return;
    const placed = new Map<string, string>();
    for (const node of ui.nodes) {
      if (!node.card) continue;
      const resolved = resolveCard(node.card, files);
      if (resolved && !placed.has(resolved.path)) placed.set(resolved.path, node.card.id);
    }
    const key = [...placed.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([p, id]) => `${p}=${id}`).join('\n');
    if (key === lastPlacedKeyRef.current) return;
    lastPlacedKeyRef.current = key;
    notify(placed);
  }, [ui.nodes, files]);

  // Focus card when requested from shelf or backlinks.
  useEffect(() => {
    if (!loaded || !focusCard) return;
    const rawId = focusCard.replace(/:\d{13}$/, '');
    const target = engine.getNodes().find(n => n.card?.id === rawId);
    if (target) {
      engine.centerOnNode(target.id, 1);
      engine.selectNodes([target.id]);
    }
  }, [loaded, focusCard, engine]);

  // Add card triggered from shelf button.
  useEffect(() => {
    if (!loaded || !addFile) return;
    const id = engine.addNode({ kind: 'card', card: cardRef(addFile) });
    engine.selectNodes([id]);
    addedRef.current();
  }, [loaded, addFile, engine]);

  // Upgrade AI placeholder path refs to stable card refs once AI output lands.
  useEffect(() => {
    if (!loaded) return;
    for (const node of ui.nodes) {
      if (!node.aiRequest || !node.card?.id.startsWith('path:')) continue;
      const result = resolveCard(node.card, files);
      if (result) {
        engine.updateNode(node.id, { card: cardRef(result) }, { recordHistory: false });
      }
    }
  }, [loaded, ui.nodes, files, engine]);

  // Space-to-pan keyboard handling.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.repeat) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input,textarea,button,select,a,[contenteditable="true"],[role="button"],[role="menuitem"],[role="dialog"]')) return;
      if (document.querySelector('[role="dialog"],.floating-capture')) return;
      if (target && target !== document.body && target !== document.documentElement && !stageRef.current?.contains(target)) return;
      event.preventDefault();
      engine.setSpacePan(true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') engine.setSpacePan(false);
    };
    const onBlur = () => engine.setSpacePan(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [engine]);

  // Dismiss context menu on outside pointerdown / Escape.
  useEffect(() => {
    if (!contextMenu) return;
    const away = (event: PointerEvent) => {
      if (!(event.target as Element)?.closest('.board-context-menu')) setContextMenu(null);
    };
    const esc = (event: KeyboardEvent) => { if (event.key === 'Escape') setContextMenu(null); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [contextMenu]);

  // Native non-passive wheel & WebKit gesture listeners bound via callback-ref `stageEl`
  // so async board loads or error retries never leave trackpad pan/pinch unbound.
  useEffect(() => {
    if (!stageEl) return;
    const onWheel = (event: WheelEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const rect = stageEl.getBoundingClientRect();
      const sx = event.clientX - rect.left;
      const sy = event.clientY - rect.top;

      const unitScale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (rect.height || 400) : 1;
      const dx = event.deltaX * unitScale;
      const dy = event.deltaY * unitScale;
      const isPinchOrModZoom = event.ctrlKey || event.metaKey;
      const isZoom = isPinchOrModZoom || (!isMacPlatform() && !event.shiftKey && dx === 0);

      // Pinch-to-zoom (ctrlKey/metaKey) always zooms the canvas, even over cards or editors.
      if (isZoom) {
        event.preventDefault();
        const sensitivity = event.ctrlKey ? 0.01 : 0.0025;
        const factor = Math.exp(-dy * sensitivity);
        engine.zoomAtScreen(sx, sy, engine.getViewport().zoom * factor);
        return;
      }

      // Only yield pan gestures to an inner scrollable editor/card preview when it actually overflows.
      const editorHost = target?.closest('.hybrid-card-editor-wrap, .hybrid-editable');
      if (editorHost) return;
      const previewHost = target?.closest('.card-note-preview.nowheel, .card-rich-preview');
      if (previewHost && hasScrollableOverflow(previewHost)) return;

      event.preventDefault();
      engine.panBy(-dx, -dy);
    };

    // WebKit/Safari trackpad pinch fallback (no-op on Chromium where pinch fires wheel+ctrlKey).
    let gestureStartZoom = 1;
    const onGestureStart = (event: Event) => {
      event.preventDefault();
      gestureStartZoom = engine.getViewport().zoom;
    };
    const onGestureChange = (event: Event) => {
      event.preventDefault();
      const ge = event as Event & { scale?: number; clientX?: number; clientY?: number };
      if (typeof ge.scale !== 'number') return;
      const rect = stageEl.getBoundingClientRect();
      const sx = typeof ge.clientX === 'number' ? ge.clientX - rect.left : rect.width / 2;
      const sy = typeof ge.clientY === 'number' ? ge.clientY - rect.top : rect.height / 2;
      engine.zoomAtScreen(sx, sy, gestureStartZoom * ge.scale);
    };

    stageEl.addEventListener('wheel', onWheel, { passive: false });
    stageEl.addEventListener('gesturestart', onGestureStart, { passive: false });
    stageEl.addEventListener('gesturechange', onGestureChange, { passive: false });
    return () => {
      stageEl.removeEventListener('wheel', onWheel);
      stageEl.removeEventListener('gesturestart', onGestureStart);
      stageEl.removeEventListener('gesturechange', onGestureChange);
    };
  }, [stageEl, engine]);

  // Submit AI summarize / compare / challenge action.
  const submitAction = useCallback(async (kind?: CardAiAction, retryId?: string) => {
    if (actionLockRef.current) return;
    const snapshotBoard = engine.toBoard();
    actionLockRef.current = true;
    setActionBusy(true);
    try {
      let request: CardAiRequest;
      if (retryId) {
        const saved = await store.preference<CardAiRequest | null>(`board-ai:${vaultId}:${retryId}`, null);
        if (!saved) throw new Error('AI_REQUEST_MISSING');
        request = saved;
      } else {
        const id = uniqueId();
        const title = `${t(kind === 'compare' ? 'aiCompare' : kind === 'challenge' ? 'aiChallenge' : 'aiSummarize')} · ${displayTitle(file)}`.slice(0, 100);
        const prepared = await prepareCardAiAction(store, vaultId, snapshotBoard, [...engine.getSelectedNodeIds()], kind!, id, title);
        request = prepared.request;
        const all = engine.getNodes();
        const x = all.length ? Math.max(...all.map(n => n.x + n.width)) + 60 : 0;
        const y = all[0]?.y ?? 0;
        engine.addNode({
          kind: 'card',
          card: { id: `path:${prepared.targetPath}`, path: prepared.targetPath },
          aiRequest: id,
          position: { x: x + 160, y: y + 140 },
          width: 320,
          height: 280,
        });
        await store.savePreference(`board-ai:${vaultId}:${id}`, request);
        await flush();
      }
      const receipt = await store.host.call<CardAiReceipt>('cardAi', request);
      if (!receipt || !['submitted', 'draft'].includes(receipt.disposition)) throw new Error('AI_RECEIPT_UNKNOWN');
      notice(t(receipt.disposition === 'draft' ? 'aiDraftReady' : 'aiSubmitted'));
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      notice(t(code === 'AI_REQUIRES_EXCERPTS' ? 'aiRequiresExcerpts' : code === 'AI_SELECTION_EMPTY' ? 'aiSelectCards' : code === 'AI_CONTEXT_TOO_LARGE' ? 'aiContextTooLarge' : 'aiSubmitFailed'));
    } finally {
      actionLockRef.current = false;
      if (aliveRef.current) setActionBusy(false);
    }
  }, [engine, store, vaultId, file, flush, notice]);

  // Promote a freeform text or sticky node into a permanent KOS Markdown Knowledge Card.
  const promoteNodeToCard = useCallback(async (nodeId: string) => {
    const node = engine.getNode(nodeId);
    if (!node || (node.kind !== 'text' && node.kind !== 'sticky')) return;
    const raw = (node.text ?? '').trim();
    const lines = raw.split('\n');
    const firstLine = (lines[0] ?? '').trim();
    const title = (firstLine || '白板笔记').slice(0, 60);
    const body = lines.length > 1 ? lines.slice(1).join('\n').trim() : raw;
    try {
      const created = await repository.createNote(title, body);
      engine.promoteNodeToCard(nodeId, cardRef(created));
      notice('已转为正式知识卡片并保存到卡片库');
    } catch {
      notice(t('saveError'));
    }
  }, [engine, repository, notice]);

  // Create a new Knowledge Card directly from connector quick-drop menu.
  const handleQuickCreateNewCard = useCallback(async (title: string) => {
    const prompt = engine.getQuickDrop();
    if (!prompt) return;
    try {
      const created = await repository.createNote(title, '');
      const id = engine.quickCreateFrom(prompt.sourceId, prompt.sourceSide, {
        kind: 'card',
        card: cardRef(created),
        position: prompt.worldPos,
      });
      if (id) engine.selectNodes([id]);
      open(created, undefined, true);
    } catch {
      notice(t('saveError'));
    }
  }, [engine, repository, notice, open]);

  // Create a new Knowledge Card directly from the Quick Card Picker (`/`) at viewport center.
  const handlePickerCreateCard = useCallback(async (title: string) => {
    setCardPickerOpen(false);
    try {
      const created = await repository.createNote(title, '');
      const id = engine.addNode({ kind: 'card', card: cardRef(created) });
      engine.selectNodes([id]);
      open(created, undefined, true);
    } catch {
      notice(t('saveError'));
    }
  }, [engine, repository, notice, open]);

  // Stable callbacks for RichCardLayer so memo(RichNodeView) avoids re-rendering untouched cards.
  const handleStartEditNode = useCallback((id: string) => engine.setEditingNode(id), [engine]);
  const handleStopEditNode = useCallback(() => engine.setEditingNode(null), [engine]);
  const handleEditCard = useCallback((target: VaultSummary) => open(target, undefined, true), [open]);
  const handleToggleFold = useCallback((id: string) => {
    const n = engine.getNode(id);
    if (n) engine.updateNode(id, { folded: !n.folded });
  }, [engine]);
  const handleChangeText = useCallback((id: string, text: string, mergeKey: string) => {
    engine.updateNode(id, { text }, { mergeKey });
  }, [engine]);
  const handleChangePreviewPage = useCallback((id: string, page: number) => {
    engine.updateNode(id, { previewPage: page });
  }, [engine]);
  const handleSelectEdge = useCallback((id: string) => engine.selectEdge(id), [engine]);
  const handleStartEditEdge = useCallback((id: string) => engine.setEditingEdge(id), [engine]);
  const handleChangeEdgeLabel = useCallback((id: string, value: string) => {
    engine.patchEdge(id, { label: value }, `edge-label:${id}`);
  }, [engine]);
  const handleStopEditEdge = useCallback(() => engine.setEditingEdge(null), [engine]);

  const handleFocusSearchMatch = useCallback((match: CanvasSearchMatch) => {
    if (match.kind === 'node') {
      engine.selectNodes([match.id]);
      engine.centerOnNode(match.id, Math.max(0.85, engine.getViewport().zoom));
    } else {
      engine.selectEdge(match.id);
      engine.fitSelection();
    }
  }, [engine]);

  const placedPaths = useMemo(() => {
    const set = new Set<string>();
    for (const node of ui.nodes) {
      if (!node.card) continue;
      const resolved = resolveCard(node.card, files);
      if (resolved) set.add(resolved.path);
    }
    return set;
  }, [ui.nodes, files]);

  if (error) {
    return (
      <div className="empty">
        <p>{t('boardReadError')}</p>
        <button onClick={() => {
          setError(false);
          void repository.readBoard(file)
            .then(value => { currentBoardRef.current = value; engine.loadBoard(value, { clearHistory: true }); setLoaded(true); })
            .catch(() => setError(true));
        }}>{t('retry')}</button>
      </div>
    );
  }
  if (!loaded) return <p className="empty">{t('processing')}</p>;

  const isHand = ui.toolMode === 'hand' || ui.spacePan;
  const visibleNodes = engine.getVisibleNodes(220);
  const routedEdges = engine.getRoutedEdges();
  const selectedIdSet = new Set(ui.selectedNodeIds);
  const selectedNodes = ui.nodes.filter(n => selectedIdSet.has(n.id));
  const primaryNode = selectedNodes[0];
  const primaryFile = primaryNode?.card ? resolveCard(primaryNode.card, files) : undefined;
  const activeEdge = ui.selectedEdgeId ? ui.edges.find(e => e.id === ui.selectedEdgeId) : undefined;
  const cardCount = ui.nodes.filter(n => n.kind === 'card').length;
  const sectionCount = ui.nodes.filter(n => n.kind === 'section').length;
  const canAi = selectedCards(engine.toBoard(), [...ui.selectedNodeIds]).length > 0;
  const retryNode = ui.nodes.find(n => selectedIdSet.has(n.id) && n.aiRequest && n.card && !resolveCard(n.card, files));
  const contextNode = contextMenu?.nodeId ? engine.getNode(contextMenu.nodeId) : undefined;
  const contextEdge = contextMenu?.edgeId ? engine.getEdge(contextMenu.edgeId) : undefined;
  const contextFile = contextNode?.card ? resolveCard(contextNode.card, files) : undefined;

  // Compute floating toolbar anchor in screen coordinates.
  const viewSize = engine.getViewSize();
  const computeToolbarAnchor = (): ToolbarAnchor | null => {
    if (ui.interacting || ui.editingNodeId || ui.editingEdgeId || contextMenu || ui.quickDrop) return null;
    const stageSize = { width: viewSize.width, height: viewSize.height };
    if (activeEdge) {
      const routed = routedEdges.get(activeEdge.id);
      if (!routed) return null;
      const sp = worldToScreen(ui.viewport, routed.labelPoint.x, routed.labelPoint.y);
      const placedAbove = sp.y - 60 >= 58;
      const y = Math.min(Math.max(58, placedAbove ? sp.y - 58 : sp.y + 24), Math.max(58, viewSize.height - 64));
      const x = Math.min(Math.max(160, sp.x), Math.max(160, viewSize.width - 160));
      return { x: Math.round(x), y: Math.round(y), placedAbove, stageSize };
    }
    const selBox = engine.getSelectionBounds();
    if (!selBox) return null;
    const tl = worldToScreen(ui.viewport, selBox.x, selBox.y);
    const br = worldToScreen(ui.viewport, selBox.x + selBox.width, selBox.y + selBox.height);
    const cx = (tl.x + br.x) / 2;
    const barH = 40;
    const clearance = 26;
    const canPlaceAbove = tl.y - clearance - barH >= 58;
    const canPlaceBelow = br.y + clearance + barH <= viewSize.height - 20;
    const placedAbove = canPlaceAbove || !canPlaceBelow;
    const rawY = placedAbove ? tl.y - clearance - barH : br.y + clearance;
    const y = Math.min(Math.max(16, rawY), Math.max(16, viewSize.height - barH - 16));
    const x = Math.min(Math.max(170, cx), Math.max(170, viewSize.width - 170));
    return {
      x: Math.round(x),
      y: Math.round(y),
      placedAbove,
      targetRect: { left: tl.x, top: tl.y, right: br.x, bottom: br.y },
      stageSize,
    };
  };

  const toolbarAnchor = computeToolbarAnchor();

  const stageCoords = (clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    return {
      screenX: rect ? clientX - rect.left : clientX,
      screenY: rect ? clientY - rect.top : clientY,
    };
  };

  return (
    <section
      ref={rootRef}
      className={`whiteboard-editor hybrid-whiteboard${isHand ? ' is-hand-mode' : ''}`}
      tabIndex={0}
      onKeyDown={event => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest('input,textarea,select,[contenteditable="true"]')) return;
        const inOverlayMenu = !!target?.closest('[role="menu"],[role="listbox"],.board-card-picker,.board-quick-menu,.board-canvas-search');
        const onButton = !!target?.closest('button,a,[role="button"]');
        const mod = event.metaKey || event.ctrlKey;
        const key = event.key.toLowerCase();

        if (mod && key === 'f') {
          event.preventDefault();
          setCardPickerOpen(false);
          setContextMenu(null);
          setSearchOpen(true);
          return;
        }
        if (mod && key === 'z') {
          event.preventDefault();
          if (event.shiftKey) engine.redo();
          else engine.undo();
          return;
        }
        if (mod && key === 'c' && ui.selectedNodeIds.length > 0) {
          event.preventDefault();
          const count = engine.copySelected();
          if (count > 0) notice(`已复制 ${count} 个白板元素`);
          return;
        }
        if (mod && key === 'v') {
          const pasted = engine.pasteClipboard();
          if (pasted.length > 0) event.preventDefault();
          return;
        }
        if (mod && key === 'd' && ui.selectedNodeIds.length > 0) {
          event.preventDefault();
          engine.duplicateNodes(ui.selectedNodeIds);
          return;
        }
        if (mod && key === 'a') {
          event.preventDefault();
          engine.selectNodes(ui.nodes.filter(n => n.kind !== 'section').map(n => n.id));
          return;
        }
        if (mod && key === '0') { event.preventDefault(); engine.fitView(); return; }
        if (mod && key === '1') { event.preventDefault(); engine.resetZoom(); return; }
        if (mod && (event.key === '=' || event.key === '+')) { event.preventDefault(); engine.zoomByFactor(1.18); return; }
        if (mod && event.key === '-') { event.preventDefault(); engine.zoomByFactor(1 / 1.18); return; }
        if (event.key === 'Escape') {
          setContextMenu(null);
          setCardPickerOpen(false);
          setSearchOpen(false);
          engine.dismissQuickDrop();
          if (ui.editingNodeId || ui.editingEdgeId) {
            engine.setEditingNode(null);
            engine.setEditingEdge(null);
          } else if (ui.toolMode !== 'select') {
            engine.setToolMode('select');
          } else {
            engine.clearSelection();
          }
          rootRef.current?.focus({ preventScroll: true });
          return;
        }
        if (inOverlayMenu) return;

        if (event.key === 'Backspace' || event.key === 'Delete') {
          if (ui.selectedEdgeId) { event.preventDefault(); engine.removeEdge(ui.selectedEdgeId); return; }
          if (ui.selectedNodeIds.length > 0) { event.preventDefault(); engine.removeNodes(ui.selectedNodeIds); return; }
        }
        if (!mod && !event.altKey && ui.selectedNodeIds.length > 0 && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
          event.preventDefault();
          const step = event.shiftKey ? 10 : 1;
          if (event.key === 'ArrowUp') engine.nudgeSelected(0, -step);
          else if (event.key === 'ArrowDown') engine.nudgeSelected(0, step);
          else if (event.key === 'ArrowLeft') engine.nudgeSelected(-step, 0);
          else engine.nudgeSelected(step, 0);
          return;
        }

        // Feishu-style type-to-edit: when a single unlocked text / sticky / shape is selected,
        // typing any printable character (or starting IME composition) enters inline editing directly.
        const canDirectType =
          !mod && !event.altKey && !ui.editingNodeId && !ui.editingEdgeId && !cardPickerOpen && !searchOpen
          && selectedNodes.length === 1 && !!primaryNode && !primaryNode.locked
          && (primaryNode.kind === 'text' || primaryNode.kind === 'sticky' || primaryNode.kind === 'shape');
        if (canDirectType && (event.key === 'Process' || event.nativeEvent.isComposing)) {
          engine.setEditingNode(primaryNode.id);
          return;
        }
        if (canDirectType && event.key.length === 1 && event.key !== ' ' && !(onButton && event.key === 'Enter')) {
          event.preventDefault();
          const prev = primaryNode.text ?? '';
          engine.updateNode(primaryNode.id, { text: prev + event.key }, { mergeKey: `text:${primaryNode.id}` });
          engine.setEditingNode(primaryNode.id);
          return;
        }

        if (!mod && !event.altKey) {
          if (event.key === '/') { event.preventDefault(); setSearchOpen(false); setCardPickerOpen(true); return; }
          if (key === 'v') { engine.setToolMode('select'); return; }
          if (key === 'h') { engine.setToolMode('hand'); return; }
          if (key === 't') { event.preventDefault(); engine.setToolMode(ui.toolMode === 'text' ? 'select' : 'text'); return; }
          if (key === 's') { event.preventDefault(); engine.setToolMode(ui.toolMode === 'sticky' ? 'select' : 'sticky'); return; }
          if (key === 'r') { event.preventDefault(); engine.setToolMode(ui.toolMode === 'shape' ? 'select' : 'shape'); return; }
          if (key === 'l') { event.preventDefault(); engine.setToolMode(ui.toolMode === 'connect' ? 'select' : 'connect'); return; }
          if (key === 'p') { event.preventDefault(); engine.setToolMode(ui.toolMode === 'pen' ? 'select' : 'pen'); return; }
          if (key === 'f') {
            event.preventDefault();
            if (ui.selectedNodeIds.length > 0) engine.addNode({ kind: 'section', wrapSelected: true });
            else engine.setToolMode(ui.toolMode === 'section' ? 'select' : 'section');
            return;
          }
          if (event.shiftKey && key === 'g') { event.preventDefault(); setShowGrid(v => !v); return; }
        }
        if (event.key === 'Enter' && !onButton) {
          if (ui.selectedEdgeId) { event.preventDefault(); engine.setEditingEdge(ui.selectedEdgeId); return; }
          if (primaryNode) {
            event.preventDefault();
            if (primaryNode.kind === 'card') {
              if (primaryFile) open(primaryFile, undefined, true);
            } else if (primaryNode.kind !== 'pen') {
              engine.setEditingNode(primaryNode.id);
            }
          }
        }
      }}
    >
      <BoardChrome
        title={displayTitle(file)}
        cardCount={cardCount}
        sectionCount={sectionCount}
        saving={saving}
        saveFailed={saveFailed}
        toolMode={ui.toolMode}
        activeShapeKind={ui.activeShapeKind}
        isHand={isHand}
        zoom={ui.viewport.zoom}
        showGrid={showGrid}
        hasSelection={ui.selectedNodeIds.length > 0 || !!ui.selectedEdgeId}
        searchOpen={searchOpen}
        minimapOpen={minimapOpen}
        canUndo={ui.canUndo}
        canRedo={ui.canRedo}
        canAi={canAi}
        aiBusy={actionBusy}
        hasRetryAi={!!retryNode}
        onSelectTool={mode => { engine.setToolMode(mode); rootRef.current?.focus({ preventScroll: true }); }}
        onSelectShapeKind={shape => { engine.setActiveShapeKind(shape); rootRef.current?.focus({ preventScroll: true }); }}
        onOpenCardPicker={() => { setSearchOpen(false); setCardPickerOpen(true); }}
        onQuickAddSection={() => {
          if (ui.selectedNodeIds.length > 0) engine.addNode({ kind: 'section', wrapSelected: true });
          else engine.setToolMode(ui.toolMode === 'section' ? 'select' : 'section');
          rootRef.current?.focus({ preventScroll: true });
        }}
        onAiAction={kind => { void submitAction(kind); }}
        onRetryAi={() => { if (retryNode?.aiRequest) void submitAction(undefined, retryNode.aiRequest); }}
        onUndo={() => { engine.undo(); rootRef.current?.focus({ preventScroll: true }); }}
        onRedo={() => { engine.redo(); rootRef.current?.focus({ preventScroll: true }); }}
        onZoomIn={() => engine.zoomByFactor(1.2)}
        onZoomOut={() => engine.zoomByFactor(1 / 1.2)}
        onSetZoom={preset => engine.setZoom(preset)}
        onFitView={() => engine.fitView()}
        onFitSelection={() => engine.fitSelection()}
        onToggleGrid={() => setShowGrid(v => !v)}
        onToggleSearch={() => { setCardPickerOpen(false); setSearchOpen(v => !v); }}
        onToggleMinimap={() => setMinimapOpen(v => !v)}
      />

      <div
        ref={setStageNode}
        className={`whiteboard-canvas hybrid-stage${dragOver ? ' is-drop-target' : ''}`}
        onPointerLeave={() => engine.clearPointerHover()}
        onPointerDown={event => {
          setContextMenu(null);
          const { screenX, screenY } = stageCoords(event.clientX, event.clientY);
          if (event.button === 0 || event.button === 1) {
            try { (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId); } catch {}
          }
          const hit = engine.handlePointerDown({
            screenX,
            screenY,
            button: event.button,
            shiftKey: event.shiftKey,
            altKey: event.altKey,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
          });

          // Double-click empty pane in select mode creates a quick text idea right at cursor.
          if (event.button === 0 && hit.kind === 'pane' && !isHand && ui.toolMode === 'select') {
            const now = Date.now(), prev = lastPaneClickRef.current;
            if (prev && now - prev.time < 320 && Math.hypot(event.clientX - prev.x, event.clientY - prev.y) < 12) {
              lastPaneClickRef.current = null;
              const world = screenToWorld(engine.getViewport(), screenX, screenY);
              const id = engine.addNode({ kind: 'text', position: world });
              engine.setEditingNode(id);
            } else {
              lastPaneClickRef.current = { time: now, x: event.clientX, y: event.clientY };
            }
          } else {
            lastPaneClickRef.current = null;
          }
        }}
        onPointerMove={event => {
          const { screenX, screenY } = stageCoords(event.clientX, event.clientY);
          engine.handlePointerMove({
            screenX,
            screenY,
            shiftKey: event.shiftKey,
            altKey: event.altKey,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
          });
        }}
        onPointerUp={event => {
          const { screenX, screenY } = stageCoords(event.clientX, event.clientY);
          engine.handlePointerUp({ screenX, screenY });
        }}
        onPointerCancel={event => {
          const { screenX, screenY } = stageCoords(event.clientX, event.clientY);
          engine.handlePointerUp({ screenX, screenY });
        }}
        onDoubleClick={event => {
          const { screenX, screenY } = stageCoords(event.clientX, event.clientY);
          const hit = engine.hitTest(screenX, screenY);
          if (hit.kind === 'edge-handle') {
            engine.resetEdgePath(hit.edgeId);
          } else if (hit.kind === 'edge') {
            engine.setEditingEdge(hit.edgeId);
          } else if (hit.kind === 'node' || hit.kind === 'section') {
            const node = engine.getNode(hit.nodeId);
            if (!node) return;
            if (node.kind === 'card') {
              const targetFile = node.card ? resolveCard(node.card, files) : undefined;
              if (targetFile) open(targetFile, undefined, true);
            } else if (node.kind !== 'pen') {
              engine.setEditingNode(node.id);
            }
          }
        }}
        onContextMenu={event => {
          event.preventDefault();
          const { screenX, screenY } = stageCoords(event.clientX, event.clientY);
          const hit = engine.hitTest(screenX, screenY);
          const nodeId = hit.kind === 'node' || hit.kind === 'section' ? hit.nodeId : undefined;
          const edgeId = hit.kind === 'edge' ? hit.edgeId : undefined;
          if (nodeId && !engine.getSelectedNodeIds().has(nodeId)) {
            engine.selectNodes([nodeId]);
          } else if (edgeId) {
            engine.selectEdge(edgeId);
          }
          setContextMenu({
            x: Math.min(Math.max(8, screenX), Math.max(8, viewSize.width - 190)),
            y: Math.min(Math.max(8, screenY), Math.max(8, viewSize.height - 220)),
            world: screenToWorld(engine.getViewport(), screenX, screenY),
            nodeId,
            edgeId,
          });
        }}
        onTouchStart={event => {
          if (event.touches.length === 2) {
            const [a, b] = [event.touches[0], event.touches[1]];
            pinchRef.current = {
              dist: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY),
              midX: (a.clientX + b.clientX) / 2,
              midY: (a.clientY + b.clientY) / 2,
            };
          }
        }}
        onTouchMove={event => {
          if (event.touches.length === 2 && pinchRef.current) {
            const [a, b] = [event.touches[0], event.touches[1]];
            const dist = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
            const midX = (a.clientX + b.clientX) / 2;
            const midY = (a.clientY + b.clientY) / 2;
            const { screenX, screenY } = stageCoords(midX, midY);
            const factor = dist / Math.max(1, pinchRef.current.dist);
            engine.panBy(midX - pinchRef.current.midX, midY - pinchRef.current.midY);
            engine.zoomAtScreen(screenX, screenY, engine.getViewport().zoom * factor);
            pinchRef.current = { dist, midX, midY };
          }
        }}
        onTouchEnd={() => { pinchRef.current = null; }}
        onDragEnter={event => {
          if (!getDraggingCardPath() && !Array.from(event.dataTransfer.types).includes('application/x-kos-card')) return;
          event.preventDefault();
          dragDepthRef.current += 1;
          setDragOver(true);
        }}
        onDragOver={event => {
          if (!getDraggingCardPath() && !Array.from(event.dataTransfer.types).includes('application/x-kos-card')) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
        }}
        onDragLeave={event => {
          if (!getDraggingCardPath() && !Array.from(event.dataTransfer.types).includes('application/x-kos-card')) return;
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setDragOver(false);
        }}
        onDrop={event => {
          event.preventDefault();
          dragDepthRef.current = 0;
          setDragOver(false);
          const path = event.dataTransfer.getData('application/x-kos-card') || getDraggingCardPath() || event.dataTransfer.getData('text/plain');
          setDraggingCardPath(null);
          const source = files.find(item => !item.deleted && item.path === path);
          if (source) {
            const { screenX, screenY } = stageCoords(event.clientX, event.clientY);
            const id = engine.addNode({
              kind: 'card',
              card: cardRef(source),
              position: screenToWorld(engine.getViewport(), screenX, screenY),
            });
            engine.selectNodes([id]);
          }
        }}
      >
        {/* Layer 1: Base Canvas (grid, sections, shapes, freehand pen, routed edges) */}
        <canvas ref={baseCanvasRef} className="hybrid-canvas hybrid-base-canvas" aria-hidden="true" />

        {/* Layer 2: Virtualized Rich DOM Cards & Inline Editors */}
        <div
          ref={domLayerRef}
          className="hybrid-dom-layer"
          style={{ transform: `translate3d(${ui.viewport.x}px, ${ui.viewport.y}px, 0) scale(${ui.viewport.zoom})` }}
        >
          <RichCardLayer
            visibleNodes={visibleNodes}
            routedEdges={routedEdges}
            files={files}
            store={store}
            vaultId={vaultId}
            selectedNodeIds={selectedIdSet}
            selectedEdgeId={ui.selectedEdgeId}
            editingNodeId={ui.editingNodeId}
            editingEdgeId={ui.editingEdgeId}
            zoom={ui.viewport.zoom}
            onStartEditNode={handleStartEditNode}
            onStopEditNode={handleStopEditNode}
            onEditCard={handleEditCard}
            onOpenFile={open}
            onToggleFold={handleToggleFold}
            onChangeText={handleChangeText}
            onChangePreviewPage={handleChangePreviewPage}
            onSelectEdge={handleSelectEdge}
            onStartEditEdge={handleStartEditEdge}
            onChangeEdgeLabel={handleChangeEdgeLabel}
            onStopEditEdge={handleStopEditEdge}
          />
        </div>

        {/* Layer 3: Aux Canvas (selection boxes, handles, quick anchors & hover ghost, snap/distance guides, marquee) */}
        <canvas ref={auxCanvasRef} className="hybrid-canvas hybrid-aux-canvas" aria-hidden="true" />

        {/* Layer 4: Contextual Floating Toolbar */}
        {toolbarAnchor && activeEdge && (
          <FloatingToolbar
            kind="edge"
            style={activeEdge.style}
            hasCustomPath={!!(activeEdge.waypoints?.length || activeEdge.curveOffset)}
            anchor={toolbarAnchor}
            onPatchStyle={(patch, mergeKey) => engine.patchEdge(activeEdge.id, { style: patch }, mergeKey)}
            onReverse={() => engine.reverseEdge(activeEdge.id)}
            onResetPath={() => engine.resetEdgePath(activeEdge.id)}
            onEditLabel={() => engine.setEditingEdge(activeEdge.id)}
            onRemove={() => engine.removeEdge(activeEdge.id)}
          />
        )}

        {toolbarAnchor && !activeEdge && primaryNode && (
          <FloatingToolbar
            kind="nodes"
            count={selectedNodes.length}
            primaryKind={primaryNode.kind}
            style={primaryNode.style}
            locked={selectedNodes.every(n => n.locked)}
            folded={primaryNode.folded}
            shapeKind={primaryNode.shapeKind}
            canEditCard={primaryNode.kind === 'card' && editableMarkdown(primaryFile) && !reviewPendingHint(primaryFile!)}
            canOpenCard={primaryNode.kind === 'card' && !!primaryFile}
            canPromoteToCard={primaryNode.kind === 'text' || primaryNode.kind === 'sticky'}
            canAi={canAi}
            aiBusy={actionBusy}
            canTidySection={primaryNode.kind === 'section' && engine.getSectionMembers(primaryNode).length >= 2}
            anchor={toolbarAnchor}
            onPatchStyle={(patch, mergeKey) => engine.patchNodesStyle(ui.selectedNodeIds, patch, mergeKey)}
            onChangeShape={shape => engine.updateNode(primaryNode.id, { shapeKind: shape })}
            onEditCard={() => { if (primaryFile) open(primaryFile, undefined, true); }}
            onOpenCard={() => { if (primaryFile) open(primaryFile); }}
            onToggleFold={() => engine.updateNode(primaryNode.id, { folded: !primaryNode.folded })}
            onPromoteToCard={() => { void promoteNodeToCard(primaryNode.id); }}
            onAiAction={kind => { void submitAction(kind); }}
            onTidySection={() => engine.tidySection(primaryNode.id)}
            onToggleLock={() => engine.toggleLockNodes(ui.selectedNodeIds)}
            onLayer={selectedNodes.length === 1 ? action => engine.reorderNode(primaryNode.id, action) : undefined}
            onAlign={selectedNodes.length >= 2 ? mode => engine.alignSelected(mode) : undefined}
            onDistribute={selectedNodes.length >= 3 ? axis => engine.distributeSelected(axis) : undefined}
            onWrapSection={selectedNodes.length >= 2 ? () => { engine.addNode({ kind: 'section', wrapSelected: true }); } : undefined}
            onDuplicate={() => engine.duplicateNodes(ui.selectedNodeIds)}
            onRemove={() => engine.removeNodes(ui.selectedNodeIds)}
          />
        )}

        {/* Drag-connector-to-empty-canvas KOS Semantic Quick Create Menu */}
        {ui.quickDrop && (
          <QuickCreateMenu
            prompt={ui.quickDrop}
            files={files}
            bounds={viewSize}
            onCreateText={() => {
              engine.quickCreateFrom(ui.quickDrop!.sourceId, ui.quickDrop!.sourceSide, { kind: 'text', position: ui.quickDrop!.worldPos });
            }}
            onCreateSticky={() => {
              engine.quickCreateFrom(ui.quickDrop!.sourceId, ui.quickDrop!.sourceSide, { kind: 'sticky', position: ui.quickDrop!.worldPos });
            }}
            onCreateShape={() => {
              engine.quickCreateFrom(ui.quickDrop!.sourceId, ui.quickDrop!.sourceSide, { kind: 'shape', position: ui.quickDrop!.worldPos });
            }}
            onCreateNewCard={title => { void handleQuickCreateNewCard(title); }}
            onLinkExistingCard={targetFile => {
              engine.quickCreateFrom(ui.quickDrop!.sourceId, ui.quickDrop!.sourceSide, {
                kind: 'card',
                card: cardRef(targetFile),
                position: ui.quickDrop!.worldPos,
              });
            }}
            onDismiss={() => engine.dismissQuickDrop()}
          />
        )}

        {/* Quick Card Picker (`/` or left tool dock card button) */}
        {cardPickerOpen && (
          <CardPickerModal
            files={files}
            placedPaths={placedPaths}
            onPickCard={picked => {
              setCardPickerOpen(false);
              const id = engine.addNode({ kind: 'card', card: cardRef(picked) });
              engine.selectNodes([id]);
              rootRef.current?.focus({ preventScroll: true });
            }}
            onCreateCard={title => { void handlePickerCreateCard(title); }}
            onClose={() => { setCardPickerOpen(false); rootRef.current?.focus({ preventScroll: true }); }}
          />
        )}

        {/* In-Canvas Search (`⌘F`) */}
        {searchOpen && (
          <CanvasSearch
            nodes={ui.nodes}
            edges={ui.edges}
            files={files}
            onFocusMatch={handleFocusSearchMatch}
            onClose={() => { setSearchOpen(false); rootRef.current?.focus({ preventScroll: true }); }}
          />
        )}

        {/* Collapsible Minimap (bottom-right, above zoom dock) */}
        {minimapOpen && <BoardMinimap engine={engine} />}

        {/* Right-click context menu */}
        {contextMenu && (
          <div className="board-context-menu" role="menu" style={{ left: contextMenu.x, top: contextMenu.y }} onPointerDown={event => event.stopPropagation()}>
            {contextEdge ? <>
              <button type="button" role="menuitem" onClick={() => { engine.setEditingEdge(contextEdge.id); setContextMenu(null); }}>
                <Icon name="edit" width={14} height={14} />编辑连线说明
              </button>
              <button type="button" role="menuitem" onClick={() => { engine.reverseEdge(contextEdge.id); setContextMenu(null); }}>
                <Icon name="refresh" width={14} height={14} />反转连线方向
              </button>
              <button type="button" role="menuitem" onClick={() => { engine.patchEdge(contextEdge.id, { style: { edgeType: contextEdge.style.edgeType === 'step' ? 'bezier' : 'step' } }); setContextMenu(null); }}>
                <Icon name="frame" width={14} height={14} />{contextEdge.style.edgeType === 'step' ? '切换为曲线' : '切换为正交避障折线'}
              </button>
              {!!(contextEdge.waypoints?.length || contextEdge.curveOffset) && (
                <button type="button" role="menuitem" onClick={() => { engine.resetEdgePath(contextEdge.id); setContextMenu(null); }}>
                  <Icon name="refresh" width={14} height={14} />重置连线形态
                </button>
              )}
              <button type="button" role="menuitem" className="danger" onClick={() => { engine.removeEdge(contextEdge.id); setContextMenu(null); }}>
                <Icon name="trash" width={14} height={14} />删除连线
              </button>
            </> : contextNode ? <>
              {contextNode.kind === 'card' && contextFile && editableMarkdown(contextFile) && !reviewPendingHint(contextFile) && (
                <button type="button" role="menuitem" onClick={() => { open(contextFile, undefined, true); setContextMenu(null); }}>
                  <Icon name="edit" width={14} height={14} />{t('edit')}
                </button>
              )}
              {contextNode.kind === 'card' && contextFile && (
                <button type="button" role="menuitem" onClick={() => { open(contextFile); setContextMenu(null); }}>
                  <Icon name="open" width={14} height={14} />{t('open')}
                </button>
              )}
              {contextNode.kind === 'card' && (
                <button type="button" role="menuitem" onClick={() => { engine.updateNode(contextNode.id, { folded: !contextNode.folded }); setContextMenu(null); }}>
                  <Icon name={contextNode.folded ? 'plus' : 'minus'} width={14} height={14} />{t(contextNode.folded ? 'expandCard' : 'foldCard')}
                </button>
              )}
              {(contextNode.kind === 'text' || contextNode.kind === 'sticky') && (
                <button type="button" role="menuitem" onClick={() => { void promoteNodeToCard(contextNode.id); setContextMenu(null); }}>
                  <Icon name="cards" width={14} height={14} />转为知识卡片
                </button>
              )}
              {contextNode.kind === 'section' && engine.getSectionMembers(contextNode).length >= 2 && (
                <button type="button" role="menuitem" onClick={() => { engine.tidySection(contextNode.id); setContextMenu(null); }}>
                  <Icon name="grid" width={14} height={14} />整理分区内卡片
                </button>
              )}
              <button type="button" role="menuitem" onClick={() => { engine.duplicateNodes([contextNode.id]); setContextMenu(null); }}>
                <Icon name="cards" width={14} height={14} />复制
              </button>
              <button type="button" role="menuitem" className="danger" onClick={() => { engine.removeNodes([contextNode.id]); setContextMenu(null); }}>
                <Icon name="trash" width={14} height={14} />{t('removeFromBoard')}
              </button>
            </> : <>
              <button type="button" role="menuitem" onClick={() => { const id = engine.addNode({ kind: 'text', position: contextMenu.world }); engine.setEditingNode(id); setContextMenu(null); }}>
                <Icon name="note" width={14} height={14} />{t('addText')}
              </button>
              <button type="button" role="menuitem" onClick={() => { const id = engine.addNode({ kind: 'sticky', position: contextMenu.world }); engine.setEditingNode(id); setContextMenu(null); }}>
                <Icon name="edit" width={14} height={14} />添加便签
              </button>
              <button type="button" role="menuitem" onClick={() => { const id = engine.addNode({ kind: 'shape', position: contextMenu.world, shapeKind: ui.activeShapeKind }); engine.setEditingNode(id); setContextMenu(null); }}>
                <Icon name="frame" width={14} height={14} />添加图形
              </button>
              <button type="button" role="menuitem" onClick={() => { engine.addNode({ kind: 'section', position: contextMenu.world }); setContextMenu(null); }}>
                <Icon name="frame" width={14} height={14} />{t('addSection')}
              </button>
              <button type="button" role="menuitem" onClick={() => { engine.fitView(); setContextMenu(null); }}>
                <Icon name="search" width={14} height={14} />{t('fitCanvas')}
              </button>
            </>}
          </div>
        )}

        {ui.nodes.length === 0 && <p className="board-empty">{t('boardEmpty')}</p>}
      </div>
    </section>
  );
}
