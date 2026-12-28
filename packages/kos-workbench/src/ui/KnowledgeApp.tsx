import { Suspense, lazy, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import type { VaultSummary } from '@umeda/device-link';
import type { LibraryModel } from '../library/model';
import { CardRepository } from '../cards/repository';
import { CARD_KIND_LABEL, cardsFromFiles, isWhiteboard, needsReview, resolveCard, reviewPendingHint, type Card } from '../cards/model';
import { displayTitle } from '../documents';
import { beforeLeave } from '../host';
import { t, tf } from '../messages';
import { Icon } from './Icons';
import { setDraggingCardPath } from './whiteboardStyle';
import { LibraryFiles } from './LibraryFiles';
import { VersionHistory } from './VersionHistory';
import { MentionTextarea } from './MentionTextarea';
import { HighlightsView } from './HighlightsView';
import { CardSummary } from './CardSummary';
import { TagFilter } from './TagFilter';
import { DeleteFileDialog, DeleteWhiteboard } from './LibraryTools';
import { WhiteboardEntry } from './WhiteboardEntry';
import { BacklinksPanel, OutgoingLinksPanel } from './LinkPanels';

// Code-split heavy sub-engines (Whiteboard canvas, d3-force Graph, DocumentReader/CodeMirror)
// so opening /kos does not evaluate every engine upfront.
const DocumentReader = lazy(() =>
  import('./DocumentReader').then(m => ({ default: m.DocumentReader })),
);
const Whiteboard = lazy(() =>
  import('../whiteboard/ui/HybridWhiteboard').then(m => ({ default: m.HybridWhiteboard })),
);
const KnowledgeGraph = lazy(() =>
  import('./KnowledgeGraph').then(m => ({ default: m.KnowledgeGraph })),
);

export type KnowledgeView = 'whiteboards' | 'cardLibrary' | 'graph' | 'journal' | 'highlights' | 'tagsView' | 'reviewQueue' | 'inbox';
export type KosLayoutTier = 'desktop' | 'pad-wide' | 'pad-portrait' | 'phone';
type View = KnowledgeView;
type KindFilter = 'all' | Card['kind'] | 'ai';

function resolveKosTier(): KosLayoutTier {
  if (typeof document !== 'undefined') {
    const mobileHost = document.documentElement.dataset.platform === 'mobile' || window.__UMEDA_BOOT__?.platform === 'mobile';
    if (!mobileHost) return 'desktop';
    const explicit = document.documentElement.dataset.mobileLayout ?? window.__UMEDA_BOOT__?.mobileLayoutTier;
    if (explicit === 'phone' || explicit === 'pad-portrait' || explicit === 'pad-wide') return explicit;
  }
  if (typeof window === 'undefined') return 'desktop';
  if (window.innerWidth >= 901) return 'pad-wide';
  if (window.innerWidth >= 651) return 'pad-portrait';
  return 'phone';
}
const PRIMARY_NAV: Array<[View, string, string]> = [
  ['cardLibrary', 'cards', '卡片与资料'],
  ['whiteboards', 'board', '白板'],
  ['graph', 'link', '图谱'],
  ['journal', 'note', '速记流'],
];
const SECONDARY_NAV: Array<[View, string]> = [
  ['inbox', 'folder'],
  ['highlights', 'quote'],
  ['tagsView', 'tag'],
  ['reviewQueue', 'review'],
];

const DAY = 86_400_000;
export function KnowledgeApp({ store, initialView = 'whiteboards', initialVaultId = '' }: { store: LibraryModel; initialView?: KnowledgeView; initialVaultId?: string }) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [layoutTier, setLayoutTier] = useState<KosLayoutTier>(resolveKosTier);
  const [vaultId, setVaultId] = useState(initialVaultId), [view, setView] = useState<View>(initialView);
  const [boardReady, setBoardReady] = useState(false);
  const [boardPath, setBoardPath] = useState(''), [selected, setSelected] = useState<VaultSummary | null>(null);
  const [location, setLocation] = useState<string | undefined>(), [focusCard, setFocusCard] = useState<string>();
  const [openEditMode, setOpenEditMode] = useState(false), [openEditNonce, setOpenEditNonce] = useState(0);
  const [notice, setNotice] = useState(''), [query, setQuery] = useState(''), [tag, setTag] = useState('');
  const [createBoard, setCreateBoard] = useState(false), [boardTitle, setBoardTitle] = useState(''), [creating, setCreating] = useState(false);
  const [boardToDelete, setBoardToDelete] = useState<VaultSummary | null>(null);
  const [fileToDelete, setFileToDelete] = useState<VaultSummary | null>(null);
  const [shell, setShell] = useState<HTMLDivElement | null>(null);
  const boardEditor = useRef<{ flush(): Promise<void> }>(null), boardDirectory = useRef<HTMLDivElement>(null), newBoardButton = useRef<HTMLButtonElement>(null);
  const [compose, setCompose] = useState(false), [addFile, setAddFile] = useState<VaultSummary | null>(null);
  const [shelfOpen, setShelfOpen] = useState(true);
  const [boardCardIds, setBoardCardIds] = useState<Map<string, string>>(new Map());
  const [reviewPaths, setReviewPaths] = useState<Set<string>>(new Set()), [reviewLoading, setReviewLoading] = useState(false);
  const [reviewAttempt, setReviewAttempt] = useState(0), [reviewProgress, setReviewProgress] = useState({ checked: 0, total: 0, unread: 0 });
  const reviewCache = useRef(new Map<string, { version: string; pending: boolean }>());
  const [searchPaths, setSearchPaths] = useState<Set<string> | null>(null), [kind, setKind] = useState<KindFilter>('all');
  const files = useMemo(() => store.files(vaultId), [store, vaultId, snapshot]);
  const cards = useMemo(() => cardsFromFiles(files), [files]);
  // Download/progress snapshots do not change content. Keep full-text checks
  // tied to versions and pending-edit identities, not every service notification.
  const reviewFiles = cards.filter(card => card.ai).map(card => card.file);
  const reviewVersion = JSON.stringify(reviewFiles.map(file => [file.path, file.documentId, file.revision, file.hash, file.modifiedAt, file.frontmatter,
    snapshot.pending.filter(edit => edit.vaultId === vaultId && edit.path === file.path).map(edit => edit.id)]));
  const boards = useMemo(() => files.filter(file => !file.deleted && isWhiteboard(file)), [files]);
  const activeBoard = boardReady ? boards.find(file => file.path === boardPath) ?? boards[0] : undefined;
  const activePath = activeBoard?.path;
  const repository = useMemo(() => new CardRepository(store, vaultId), [store, vaultId]);
  const boardLock = useRef(false);
  const isMobile = layoutTier !== 'desktop';
  const kosReaderOpen = !!selected;
  useEffect(() => {
    if (!isMobile) return;
    void store.host.call('workbenchSubview', {
      layer: 'reader',
      active: kosReaderOpen,
      edgeOnly: false,
    }).catch(() => undefined);
    return () => {
      if (kosReaderOpen) void store.host.call('workbenchSubview', { layer: 'reader', active: false, edgeOnly: false }).catch(() => undefined);
    };
  }, [isMobile, kosReaderOpen, store.host]);
  useEffect(() => {
    if (typeof window === 'undefined' || !selected?.deleted) return;
    const closeDeleted = () => setSelected(null);
    window.addEventListener('umeda-reader-close', closeDeleted);
    return () => window.removeEventListener('umeda-reader-close', closeDeleted);
  }, [selected?.deleted]);
  useEffect(() => {
    const syncLayout = () => setLayoutTier(resolveKosTier());
    syncLayout();
    window.addEventListener('umeda-layout-change', syncLayout);
    window.addEventListener('resize', syncLayout);
    return () => {
      window.removeEventListener('umeda-layout-change', syncLayout);
      window.removeEventListener('resize', syncLayout);
    };
  }, []);
  useEffect(() => {
    void store.initialize().catch(() => setNotice(t('readError')));
    if (window.__UMEDA_BOOT__?.hostLibrary) return;
    const resume = () => { if (document.visibilityState !== 'hidden') void store.refresh().catch(() => setNotice(t('readError'))); };
    document.addEventListener('visibilitychange', resume); window.addEventListener('umeda-resume', resume);
    const timer = setInterval(resume, 60_000);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', resume); window.removeEventListener('umeda-resume', resume); };
  }, [store]);
  useEffect(() => { if (!vaultId && snapshot.catalog.vaults.length) setVaultId((snapshot.catalog.vaults.find(vault => vault.id === 'umeda-default') ?? snapshot.catalog.vaults[0]).id); }, [snapshot.catalog.vaults, vaultId]);
  useEffect(() => {
    let alive = true; setBoardReady(false); setSelected(null); setBoardPath(''); setBoardToDelete(null); setFileToDelete(null); setAddFile(null); setCompose(false); setFocusCard(undefined);
    if (vaultId) void store.preference(`active-whiteboard:${vaultId}`, '').then(path => { if (alive) { setBoardPath(path); setBoardReady(true); } }).catch(() => { if (alive) { setBoardReady(true); setNotice(t('readError')); } });
    return () => { alive = false; };
  }, [store, vaultId]);
  useEffect(() => { if (activePath) void store.savePreference(`active-whiteboard:${vaultId}`, activePath).catch(() => setNotice(t('saveError'))); }, [store, vaultId, activePath]);
  useEffect(() => {
    if (view !== 'whiteboards' || !activePath) return;
    boardDirectory.current?.querySelector<HTMLElement>('.whiteboard-entry[data-active]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [view, activePath]);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 6000); return () => clearTimeout(timer); }, [notice]);
  useEffect(() => {
    setSearchPaths(null); if (!query.trim()) return;
    let alive = true;
    const timer = setTimeout(() => { void store.search(vaultId, query.slice(0, 200)).then(result => { if (alive) setSearchPaths(new Set(result.hits.map(hit => hit.file.path))); }).catch(() => { if (alive) setNotice(t('readError')); }); }, 250);
    return () => { alive = false; clearTimeout(timer); };
  }, [store, vaultId, query]);
  // Only inspect AI content when the owner opens the review view, never inject it into an Agent.
  useEffect(() => {
    if (view !== 'reviewQueue') { setReviewLoading(false); return; }
    let alive = true; setReviewLoading(true);
    const pending = new Set<string>();
    const versions = JSON.parse(reviewVersion) as unknown[][];
    const entries = reviewFiles.map((file, index) => ({ file, version: JSON.stringify([vaultId, versions[index]]) }));
    for (const [path, cached] of reviewCache.current) {
      if (!entries.some(entry => entry.file.path === path && entry.version === cached.version)) reviewCache.current.delete(path);
      else if (cached.pending) pending.add(path);
    }
    setReviewPaths(new Set(pending));
    let checked = 0, unread = 0;
    setReviewProgress({ checked, unread, total: entries.length });
    void (async () => {
      for (const { file, version } of entries) {
        if (!alive) return;
        if (!reviewCache.current.has(file.path)) {
          try {
            const value = needsReview(await store.readText(vaultId, file));
            if (!alive) return;
            reviewCache.current.set(file.path, { version, pending: value });
            if (value) pending.add(file.path);
            setReviewPaths(new Set(pending));
          } catch { if (!alive) return; unread += 1; }
        }
        checked += 1;
        setReviewProgress({ checked, unread, total: entries.length });
      }
      if (alive) setReviewLoading(false);
    })();
    return () => { alive = false; };
  }, [view, reviewVersion, store, vaultId, reviewAttempt]);
  const open = (file: VaultSummary, target?: string, editMode = false) => {
    setLocation(target);
    setOpenEditMode(editMode);
    if (editMode) {
      setOpenEditNonce(n => n + 1);
      if (view === 'whiteboards') setShelfOpen(false);
    }
    setSelected(file);
  };
  const visibleCards = cards.filter(card => (!tag || card.tags.includes(tag)) && (!query || `${card.title} ${card.tags.join(' ')} ${card.file.excerpt}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()) || searchPaths?.has(card.file.path)) && (view !== 'reviewQueue' || reviewPaths.has(card.file.path)));
  const tags = [...new Set(cards.flatMap(card => card.tags))].sort();
  const pendingHints = cards.filter(card => card.ai && reviewPendingHint(card.file)).length;
  const shelfCards = kind === 'all' ? visibleCards : visibleCards.filter(card => kind === 'ai' ? card.ai : card.kind === kind);
  const syncLabel = snapshot.loading ? t('syncing') : snapshot.offline ? t('offline') : snapshot.pending.length ? `${snapshot.pending.length} ${t('pending')}` : t('synced');
  const syncWarn = snapshot.offline || snapshot.pending.length > 0 || snapshot.conflicts.length > 0;
  const saveNewBoard = async (event: FormEvent) => {
    event.preventDefault(); if (!boardTitle.trim() || boardLock.current) return;
    boardLock.current = true; setCreating(true);
    try { const file = await repository.createBoard(boardTitle.trim()); setBoardPath(file.path); setCreateBoard(false); setBoardTitle(''); setView('whiteboards'); }
    catch { setNotice(t('saveError')); } finally { boardLock.current = false; setCreating(false); }
  };
  const deleteBoard = async (file: VaultSummary) => {
    if (activePath === file.path) await boardEditor.current?.flush();
    const current = store.getSnapshot();
    if (!file.revision || current.pending.some(edit => edit.vaultId === vaultId && edit.path === file.path)) {
      throw Object.assign(new Error('WHITEBOARD_SYNC_REQUIRED'), { status: 423 });
    }
    try { await store.deleteWhiteboard(vaultId, file.path, file.revision); }
    catch (error) {
      const status = (error as { status?: number })?.status;
      if (status === 409 || status === 404) void store.refresh().catch(() => {});
      throw error;
    }
    setBoardPath(path => path === file.path ? '' : path);
    setFocusCard(undefined);
    setAddFile(null);
    setNotice(t('boardDeleted'));
    requestAnimationFrame(() => (boardDirectory.current?.querySelector<HTMLButtonElement>('button[aria-current="page"]') ?? newBoardButton.current)?.focus());
  };
  const renameBoard = async (file: VaultSummary, title: string) => {
    if (activePath === file.path) await boardEditor.current?.flush();
    try {
      const renamed = await repository.renameBoard(file, title);
      if (activePath === file.path) { setBoardPath(renamed.path); setFocusCard(undefined); setAddFile(null); }
      setNotice(t('boardRenamed'));
      return renamed;
    } catch (error) {
      const status = (error as { status?: number })?.status;
      if (status === 409 || status === 404) void store.refresh().catch(() => {});
      throw error;
    }
  };
  const deleteSelectedFile = async (file: VaultSummary) => {
    const current = store.getSnapshot();
    if (!file.revision || current.pending.some(edit => edit.vaultId === vaultId && edit.path === file.path)) {
      throw Object.assign(new Error('DOCUMENT_SYNC_REQUIRED'), { status: 423 });
    }
    try { await store.deleteFile(vaultId, file.path, file.revision); }
    catch (error) {
      const status = (error as { status?: number })?.status;
      if (status === 409 || status === 404) void store.refresh().catch(() => {});
      throw error;
    }
    if (selected?.path === file.path) setSelected(null);
    setNotice(t('fileDeleted'));
  };
  const canManageBoards = snapshot.catalog.capabilities?.includes('vault-library-v1') === true;
  return <div ref={setShell} className="knowledge-shell knowledge-topbar-layout" data-view={view} data-kos-tier={layoutTier} data-reading={selected ? 'true' : undefined}>
    <header className="knowledge-topbar">
      <div className="knowledge-topbar-left">
        <span className="kos-brand"><strong aria-label="KOS">知识库</strong></span>
        <nav className="knowledge-space-tabs" aria-label="知识库核心空间">
          {PRIMARY_NAV.map(([id, , label]) => (
            <button key={id} className="knowledge-space-tab" aria-current={view === id ? 'page' : undefined}
              onClick={() => { setView(id); setTag(''); setQuery(''); }}>
              {id === 'graph' ? label : t(id)}
            </button>
          ))}
        </nav>
      </div>
      <div className="knowledge-topbar-right">
        {snapshot.catalog.vaults.length > 1 && (
          <select className="knowledge-vault-select" aria-label={t('files')} value={vaultId} onChange={event => setVaultId(event.target.value)}>
            {snapshot.catalog.vaults.map(vault => <option key={vault.id} value={vault.id}>{vault.name}</option>)}
          </select>
        )}
        <button type="button" className="knowledge-sync-btn" role="status" aria-label={t('refresh')} title={t('refresh')} onClick={() => void store.refresh().catch(() => setNotice(t('readError')))}>
          <i className={`knowledge-sync-dot${snapshot.loading ? ' live' : syncWarn ? ' warn' : ''}`} aria-hidden="true" />
          <span>{syncLabel}</span>
        </button>
        {view === 'whiteboards' && (
          <button className={`knowledge-shelf-toggle${shelfOpen ? ' active' : ''}`} aria-pressed={shelfOpen} onClick={() => setShelfOpen(v => !v)}>
            {t('cardLibrary')}
          </button>
        )}
        <button className="primary knowledge-new-card-btn" onClick={() => setCompose(true)}>
          <Icon name="plus" width={15} height={15} />
          <span>{t('newCard')}</span>
        </button>
      </div>
    </header>

    {view !== 'whiteboards' && view !== 'graph' && (
      <div className="knowledge-subbar">
        <nav className="knowledge-sub-nav" aria-label="知识库快捷过滤">
          {SECONDARY_NAV.map(([id, icon]) => (
            <button key={id} className="knowledge-sub-pill" aria-current={view === id ? 'page' : undefined}
              onClick={() => { setView(id); setTag(''); setQuery(''); }}>
              <Icon name={icon} width={14} height={14} />
              <span>{t(id)}</span>
              {id === 'reviewQueue' && pendingHints > 0 && <span className="nav-count" aria-hidden="true">{pendingHints}</span>}
            </button>
          ))}
        </nav>
      </div>
    )}

    {/* Compact single-row Whiteboard Switcher Strip when on Whiteboards view */}
    <div ref={boardDirectory} className="whiteboard-directory whiteboard-strip" hidden={view !== 'whiteboards' && !createBoard}>
      <div className="whiteboard-strip-list" onWheel={event => {
        const list = event.currentTarget;
        if (list.scrollWidth <= list.clientWidth || Math.abs(event.deltaX) >= Math.abs(event.deltaY) || !event.deltaY) return;
        list.scrollLeft += event.deltaY;
      }}>
        {boards.map(file => {
          const active = view === 'whiteboards' && file.path === activePath;
          return <WhiteboardEntry key={file.documentId ?? file.path} file={file} active={active} canManage={canManageBoards} portalTarget={shell}
            open={() => { setBoardPath(file.path); setView('whiteboards'); setFocusCard(undefined); }}
            rename={title => renameBoard(file, title)} remove={() => setBoardToDelete(file)} />;
        })}
      </div>
      {createBoard ? <form className="whiteboard-create-inline" onSubmit={event => void saveNewBoard(event)} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); setCreateBoard(false); setBoardTitle(''); } }}>
        <input autoFocus aria-label={t('boardTitle')} placeholder={t('boardTitle')} value={boardTitle} maxLength={160} onChange={event => setBoardTitle(event.target.value)} />
        <button className="primary" disabled={creating || !boardTitle.trim()}>{t('save')}</button>
        <button type="button" className="icon-button" aria-label={t('close')} disabled={creating} onClick={() => { setCreateBoard(false); setBoardTitle(''); }}><Icon name="close" width={14} height={14} /></button>
      </form> : <button ref={newBoardButton} className="whiteboard-new-btn" aria-label={t('newBoard')} onClick={() => setCreateBoard(true)}>
        <Icon name="plus" width={14} height={14} />
        <span>{t('newBoard')}</span>
      </button>}
    </div>

    <div className="knowledge-workspace-body">
    <main className="knowledge-main">
      {snapshot.error && <div className="error-notice" role="alert">{snapshot.error}</div>}
      {!snapshot.loading && !snapshot.catalog.vaults.length ? <div className="empty"><h1>{t('noVault')}</h1><p>{t('noVaultHint')}</p></div> : <>
      {view === 'graph' ? (
        <Suspense fallback={null}>
          <KnowledgeGraph store={store} vaultId={vaultId} repository={repository} files={files} cards={cards} selectedFile={selected} layoutTier={layoutTier} onOpen={open} notice={setNotice} />
        </Suspense>
      ) : view === 'whiteboards' ? <div className="whiteboard-workspace">
        {activeBoard ? <Suspense fallback={null}><Whiteboard key={`${vaultId}:${activeBoard.path}`} store={store} vaultId={vaultId} file={activeBoard} files={files} addFile={addFile} added={() => setAddFile(null)} open={open} notice={setNotice} focusCard={focusCard} editorRef={boardEditor} onBoardCardsChange={setBoardCardIds} /></Suspense> : <div className="empty"><h1>{t('selectBoard')}</h1><p>{t('selectBoardHint')}</p><button className="primary" onClick={() => setCreateBoard(true)}><Icon name="plus" width={16} height={16} />{t('newBoard')}</button></div>}
        {shelfOpen && <aside className="card-shelf floating-card-shelf"><header><div><strong>{t('cardLibrary')}</strong><span className="shelf-count">{shelfCards.length}</span></div><button type="button" className="icon-button shelf-close-btn" aria-label={t('close')} onClick={() => setShelfOpen(false)}><Icon name="close" width={15} height={15} /></button></header><div className="shelf-search-wrap"><Icon name="search" width={14} height={14} /><input aria-label={t('searchCards')} placeholder={t('searchCards')} value={query} onChange={event => setQuery(event.target.value)} /></div>
          <div className="shelf-filters" role="group" aria-label={t('type')}>{(['all', 'excerpt', 'note', 'material', 'ai'] as const).map(value => <button key={value} aria-pressed={kind === value} onClick={() => setKind(value)}>{value === 'all' ? t('filterAll') : value === 'ai' ? 'AI' : t(CARD_KIND_LABEL[value])}</button>)}</div>
          {activeBoard && <p className="shelf-drag-hint">拖拽卡片到画布</p>}
          {shelfCards.length ? <CardList compact cards={shelfCards} open={open} placedIds={boardCardIds} onFocusPlaced={id => setFocusCard(`${id}:${Date.now()}`)} onPlace={activeBoard ? file => setAddFile(file) : undefined} /> : <p className="empty">{t(query ? 'noSearchResult' : 'empty')}</p>}</aside>}
      </div> : (view === 'cardLibrary' || view === 'inbox') ? <LibraryFiles key={view + vaultId} store={store} vaultId={vaultId} cards={cards} inbox={view === 'inbox'} onOpen={open} onCreate={() => setCompose(true)} onInbox={() => setView('inbox')} boards={boards} onPlace={(file, board) => { setSelected(null); setBoardPath(board.path); setFocusCard(undefined); setAddFile(file); setView('whiteboards'); }} /> : <section className="knowledge-library"><header><div><h1>{t(view)}</h1>{view === 'journal' && <p className="muted">{t('journalHint')}</p>}</div><button onClick={() => setCompose(true)}>{t('newCard')}</button></header>
        {view === 'journal' && <JournalWidgets cards={cards} pending={pendingHints} review={() => { setView('reviewQueue'); setQuery(''); setTag(''); }} />}
        {(compose || view === 'journal') && <QuickNote key={vaultId} store={store} vaultId={vaultId} saved={file => { setCompose(false); open(file); }} notice={setNotice} />}
        {view !== 'tagsView' && <input aria-label={t('searchCards')} placeholder={t('searchCards')} value={query} onChange={event => setQuery(event.target.value)} />}
        {view === 'tagsView' && <TagFilter key={vaultId} tags={tags} selected={tag} choose={setTag} />}
        {view === 'tagsView' && <input aria-label={t('searchCardContent')} placeholder={t('searchCardContent')} value={query} onChange={event => setQuery(event.target.value)} />}
        {view === 'reviewQueue' && reviewLoading && <p className="review-loading" role="status">{t('reviewChecking')} {reviewProgress.checked} / {reviewProgress.total}</p>}
        {view === 'reviewQueue' && reviewProgress.unread > 0 && <div className="error-notice" role="alert"><span>{tf('reviewUnread', { n: reviewProgress.unread })}</span><button disabled={reviewLoading} onClick={() => setReviewAttempt(value => value + 1)}>{t('retry')}</button></div>}
        {view === 'highlights' ? <HighlightsView store={store} vaultId={vaultId} open={open} query={query} /> : !visibleCards.length ? (view === 'reviewQueue' && (reviewLoading || reviewProgress.unread > 0) ? null : <p className="empty">{t(view === 'reviewQueue' ? 'reviewEmpty' : query ? 'noSearchResult' : 'empty')}</p>) : <CardList cards={view === 'journal' ? visibleCards.filter(card => card.kind === 'note').sort((a, b) => b.file.modifiedAt - a.file.modifiedAt) : visibleCards} open={open} />}
      </section>}
      {compose && (view === 'whiteboards' || view === 'cardLibrary' || view === 'graph') && <section className="floating-capture"><header><strong>{t('newCard')}</strong><button onClick={() => setCompose(false)}>{t('close')}</button></header><QuickNote key={vaultId} store={store} vaultId={vaultId} saved={file => { setCompose(false); if (view === 'whiteboards' && activeBoard) setAddFile(file); else open(file); }} notice={setNotice} /></section>}
      </>}
    </main>
    {selected && <aside className="knowledge-reader">{selected.deleted ? <div className="trash-history"><header><h2>{displayTitle(selected)}</h2><button onClick={() => setSelected(null)}>{t('close')}</button></header><VersionHistory store={store} vaultId={vaultId} file={selected} onRestored={() => setSelected(null)} /></div> : <Suspense fallback={null}><DocumentReader key={`${vaultId}:${selected.path}:${selected.revision}:${location ?? ''}`} embedded layoutTier={layoutTier} store={store} vaultId={vaultId} file={selected} files={files} startEditing={openEditMode} focusEditKey={openEditMode ? openEditNonce : 0} initialLocation={location} onClose={() => setSelected(null)} onOpen={open} onDelete={canManageBoards && selected.revision > 0 ? file => setFileToDelete(file) : undefined} notice={setNotice} /></Suspense>}
      {!selected.deleted && <div className="knowledge-reader-links">
        <BacklinksPanel key={`bl:${selected.path}`} repository={repository} selected={selected} open={open} notice={setNotice} />
        {/\.md$/i.test(selected.path) && <OutgoingLinksPanel key={`ol:${selected.path}`} repository={repository} selected={selected} open={open} notice={setNotice} />}
        <CardLocations repository={repository} boards={boards} selected={selected} files={files} choose={(board, id) => { setSelected(null); setBoardPath(board.path); setFocusCard(id); setView('whiteboards'); }} />
        <RelatedWorkItems key={`wl:${vaultId}:${selected.documentId ?? selected.path}`} store={store} vaultId={vaultId} selected={selected} />
      </div>}
    </aside>}
    </div>
    {boardToDelete && <DeleteWhiteboard name={displayTitle(boardToDelete)} deleteBoard={() => deleteBoard(boardToDelete)} onClose={() => setBoardToDelete(null)} />}
    {fileToDelete && <DeleteFileDialog name={displayTitle(fileToDelete)} deleteFile={() => deleteSelectedFile(fileToDelete)} onClose={() => setFileToDelete(null)} />}
    {notice && <div className="toast" role="status">{notice}</div>}
  </div>;
}
function CardList({ cards, open, compact = false, placedIds, onFocusPlaced, onPlace }: { cards: Card[]; open(file: VaultSummary): void; compact?: boolean; placedIds?: Map<string, string>; onFocusPlaced?(cardId: string): void; onPlace?(file: VaultSummary): void }) {
  const [limit, setLimit] = useState(40);
  useEffect(() => setLimit(40), [cards.length]);
  return <div className={`knowledge-card-list${compact ? ' is-compact' : ''}`}>{cards.slice(0, limit).map(card => {
    const pending = card.ai && reviewPendingHint(card.file);
    const placedCardId = placedIds?.get(card.file.path);
    return <article key={card.file.path} className={`${pending ? 'ai' : ''}${placedCardId ? ' is-placed' : ''}`.trim() || undefined} title={compact ? '拖拽到画布放入，点击预览' : undefined} draggable onDragStart={event => {
      event.dataTransfer.setData('application/x-kos-card', card.file.path);
      event.dataTransfer.effectAllowed = 'copy';
      setDraggingCardPath(card.file.path);
      const el = event.currentTarget;
      requestAnimationFrame(() => el.classList.add('is-dragging'));
    }} onDragEnd={event => {
      event.currentTarget.classList.remove('is-dragging');
      setDraggingCardPath(null);
    }}>
      {compact && <span className="shelf-drag-grip" aria-hidden="true"><Icon name="grip" width={12} height={12} /></span>}
      {compact ? (
        <div className="shelf-card-main">
          <div role="button" tabIndex={0} className="knowledge-card-open" onClick={() => open(card.file)} onKeyDown={event => {
            if (event.shiftKey && event.key === 'Enter' && onPlace) { event.preventDefault(); onPlace(card.file); return; }
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(card.file); }
          }}>
            <strong>{card.title}</strong>
          </div>
          <div className="shelf-card-meta">
            <span className="meta">{pending && <span className="lamp" />}{pending ? t('aiReviewHint') : t(CARD_KIND_LABEL[card.kind])}</span>
            {placedCardId && onFocusPlaced ? (
              <button type="button" className="shelf-placed-link" title="定位到画布上的卡片" onClick={() => onFocusPlaced(placedCardId)}>
                <i className="shelf-placed-dot" aria-hidden="true" />已在画布
              </button>
            ) : onPlace ? (
              <button type="button" className="shelf-mobile-add" aria-label={`${t('addToBoard')} · ${card.title}`} onClick={() => onPlace(card.file)}>+ {t('addToBoardShort')}</button>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          <button className="knowledge-card-open" onClick={() => open(card.file)}>
            <span className="meta">{pending && <span className="lamp" />}{pending ? t('aiReviewHint') : t(CARD_KIND_LABEL[card.kind])}</span>
            <strong>{card.title}</strong>
            <CardSummary excerpt={card.file.excerpt} title={card.title} />
          </button>
          {card.tags.length > 0 && <small className="knowledge-card-tags" title={card.tags.join(' · ')}>{card.tags.join(' · ')}</small>}
        </>
      )}
    </article>;
  })}{limit < cards.length && <button onClick={() => setLimit(value => value + 40)}>{t('loadMore')}</button>}</div>;
}
function JournalWidgets({ cards, pending, review }: { cards: Card[]; pending: number; review(): void }) {
  const now = new Date(), start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const today = cards.filter(card => card.kind === 'note' && card.file.modifiedAt >= start).length;
  const week = cards.filter(card => card.file.modifiedAt >= start - 6 * DAY);
  const day = new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(now), month = new Intl.DateTimeFormat('en', { month: 'short' }).format(now).toLowerCase();
  return <section className="journal-widgets" aria-label={t('journal')}>
    <div className="journal-widget"><span className="meta"><span>{t('widgetToday')}</span><span>{day}</span></span><span className="big">{String(now.getDate()).padStart(2, '0')}<small>{month}</small></span><span>{tf('widgetNotes', { n: today })}</span></div>
    <div className="journal-widget"><span className="meta"><span>{t('widgetWeek')}</span></span><span className="big">{String(week.length).padStart(2, '0')}</span><span>{tf('widgetExcerpts', { n: week.filter(card => card.kind === 'excerpt').length })}</span></div>
    {pending > 0 ? <button className="journal-widget clay" onClick={review}><span className="meta"><span>{t('widgetReview')}</span><span>AI</span></span><span className="big">{String(pending).padStart(2, '0')}</span><span>{t('widgetReviewHint')}</span></button>
      : <div className="journal-widget"><span className="meta"><span>{t('widgetReview')}</span><span>AI</span></span><span className="big">00</span><span>{t('widgetReviewNone')}</span></div>}
  </section>;
}
function QuickNote({ store, vaultId, saved, notice }: { store: LibraryModel; vaultId: string; saved(file: VaultSummary): void; notice(message: string): void }) {
  const [title, setTitle] = useState(''), [body, setBody] = useState(''), [ready, setReady] = useState(false), [busy, setBusy] = useState(false);
  const current = useRef({ title, body }), lock = useRef(false), restored = useRef(false), chain = useRef(Promise.resolve()); current.current = { title, body };
  const key = `card-composer:${vaultId}`;
  const persist = () => { if (!restored.current) return Promise.resolve(); const value = { ...current.current }; const next = chain.current.catch(() => {}).then(() => store.savePreference(key, value)); chain.current = next; return next; };
  useEffect(() => { let alive = true; void store.preference(key, { title: '', body: '' }).then(value => { if (alive) { setTitle(value.title); setBody(value.body); restored.current = true; setReady(true); } }).catch(() => notice(t('readError'))); return () => { alive = false; if (current.current.title || current.current.body) void persist().catch(() => notice(t('saveError'))); }; }, [store, key]);
  useEffect(() => beforeLeave(persist), [store, key]);
  useEffect(() => { if (!ready) return; const timer = setTimeout(() => void persist().catch(() => notice(t('saveError'))), 300); return () => clearTimeout(timer); }, [title, body, ready]);
  return <form className="quick-note" onSubmit={event => {
    event.preventDefault(); if (lock.current || !ready || !title.trim()) return; lock.current = true; setBusy(true);
    void (async () => { try { await persist(); const file = await new CardRepository(store, vaultId).createNote(title.trim(), body); current.current = { title: '', body: '' }; setTitle(''); setBody(''); await persist(); notice(t('saved')); saved(file); } catch { notice(t('saveError')); } finally { lock.current = false; setBusy(false); } })();
  }}><input aria-label={t('title')} placeholder={t('title')} value={title} maxLength={160} disabled={!ready || busy} onChange={event => setTitle(event.target.value)} /><MentionTextarea aria-label={t('content')} placeholder={t('captureHint')} files={() => store.files(vaultId)} value={body} disabled={!ready || busy} rows={5} onValueChange={setBody} /><button className="primary" disabled={!ready || busy || !title.trim()}>{t('save')}</button></form>;
}
function CardLocations({ repository, boards, selected, files, choose }: { repository: CardRepository; boards: VaultSummary[]; selected: VaultSummary; files: VaultSummary[]; choose(board: VaultSummary, id: string): void }) {
  const [locations, setLocations] = useState<Array<{ board: VaultSummary; id: string }>>([]), [failed, setFailed] = useState(false);
  const loadedPathRef = useRef<string | null>(null);
  const boardsRef = useRef(boards);
  boardsRef.current = boards;
  const filesRef = useRef(files);
  filesRef.current = files;
  const boardsKey = useMemo(
    () => boards.map(board => `${board.path}\0${board.revision}\0${board.hash}`).join('\n'),
    [boards],
  );
  useEffect(() => {
    let alive = true;
    if (loadedPathRef.current !== selected.path) {
      loadedPathRef.current = selected.path;
      setLocations([]);
    }
    setFailed(false);
    void (async () => {
      const result: typeof locations = [];
      for (const board of boardsRef.current) {
        if (!alive) return;
        try {
          const value = await repository.readBoard(board);
          const item = value.items.find(item => item.card && resolveCard(item.card, filesRef.current)?.path === selected.path);
          if (item?.card) result.push({ board, id: item.card.id });
        } catch {
          if (alive) setFailed(true);
        }
      }
      if (alive) setLocations(result);
    })();
    return () => { alive = false; };
  }, [repository, boardsKey, selected.path]);
  return <details className="card-locations"><summary>{t('cardLocations')}</summary>{failed && <p>{t('readError')}</p>}{!locations.length && !failed && <p>{t('noBoardLocations')}</p>}{locations.map(value => <button key={value.board.path} onClick={() => choose(value.board, value.id)}>{displayTitle(value.board)}</button>)}</details>;
}
function RelatedWorkItems({ store, vaultId, selected }: { store: LibraryModel; vaultId: string; selected: VaultSummary }) {
  const [items, setItems] = useState<Array<{ id: string; kind: string; title: string; status: string }> | null>(null);
  useEffect(() => {
    let alive = true;
    setItems(null);
    void store.host.call<{ items?: Array<{ id: string; kind: string; title: string; status: string }> }>('workByKnowledge', {
      vaultId,
      ...(selected.documentId ? { documentId: selected.documentId } : {}),
      path: selected.path,
    }).then(reply => {
      if (alive) setItems(Array.isArray(reply?.items) ? reply.items : []);
    }).catch(() => {
      if (alive) setItems(null);
    });
    return () => { alive = false; };
  }, [store, vaultId, selected.documentId, selected.path]);
  if (items === null) return null;
  return <details className="card-locations" open={items.length > 0}>
    <summary>{t('relatedWorkItems')}{items.length > 0 ? ` · ${items.length}` : ''}</summary>
    {!items.length && <p>{t('noRelatedWorkItems')}</p>}
    {items.map(entry => <button key={entry.id} type="button" onClick={() => void store.host.call('workOpen', { id: entry.id }).catch(() => {})}>{entry.title}</button>)}
  </details>;
}
