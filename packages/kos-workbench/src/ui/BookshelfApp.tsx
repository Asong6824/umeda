import { Suspense, lazy, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { VaultSummary } from '@umeda/device-link';
import type { LibraryModel } from '../library/model';
import { bookshelfBooks, bookshelfReading, bookshelfTrashBooks, type ShelfBook } from '../bookshelf/model';
import { loadReaders } from '../reader/load';
import { readerIdentity } from '../reader/identity';
import { t, tf } from '../messages';
import { flushBeforeLeave } from '../host';
import { BookCategoryEditor } from './BookCategoryEditor';
import { DeleteFileDialog } from './LibraryTools';
import { VersionHistory } from './VersionHistory';
import { Icon } from './Icons';
import { formatBytes } from './formatBytes';
import { BOOKSHELF_PATH, type BookshelfClassification, type ShelfEdit } from '../bookshelf/state';
import { uniqueId } from '../library/ports';
import type { BookFinderCall, DownloadedBook } from './BookFinder';
import type { CardAiReceipt } from '../cards/actions';

// Defer DocumentReader (and its markdown editor) and BookFinder until a book or finder is opened.
const DocumentReader = lazy(() =>
  import('./DocumentReader').then(m => ({ default: m.DocumentReader })),
);
const BookFinder = lazy(() =>
  import('./BookFinder').then(m => ({ default: m.BookFinder })),
);

type Reading = Awaited<ReturnType<typeof bookshelfReading>>;
type OpenBook = { vaultId: string; file: VaultSummary; location?: string };
type ShelfLayoutTier = 'desktop' | 'pad-wide' | 'pad-portrait' | 'phone';

export function cleanBookTitle(raw: string): string {
  return raw.replace(/\.(pdf|epub)$/i, '');
}

function bookMonogram(title: string): string {
  const cleaned = cleanBookTitle(title).trim();
  const match = /[A-Za-z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.exec(cleaned);
  return (match?.[0] ?? 'B').toUpperCase();
}

function resolveShelfLayout(): ShelfLayoutTier {
  if (typeof window === 'undefined') return 'desktop';
  const boot = window.__UMEDA_BOOT__;
  if (boot?.platform !== 'mobile') return 'desktop';
  const domTier = document.documentElement.dataset.mobileLayout;
  if (domTier === 'phone' || domTier === 'pad-portrait' || domTier === 'pad-wide') return domTier;
  if (boot.mobileLayoutTier) return boot.mobileLayoutTier;
  if (boot.mobileLayout === 'compact') return 'phone';
  return window.innerWidth <= 650 ? 'phone' : window.innerWidth >= 901 ? 'pad-wide' : 'pad-portrait';
}

/** A projection of the existing library. The host still owns all content and reading state. */
export function BookshelfApp({ store }: { store: LibraryModel }) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const books = useMemo(() => bookshelfBooks(store), [store, snapshot]);
  const trashBooks = useMemo(() => bookshelfTrashBooks(store), [store, snapshot]);
  const canTrash = snapshot.catalog.capabilities?.includes('vault-library-v1') === true;
  const multiVault = snapshot.catalog.vaults.length > 1;
  const [bookToDelete, setBookToDelete] = useState<ShelfBook | null>(null);
  const [restoringId, setRestoringId] = useState('');
  const [trashHistory, setTrashHistory] = useState<ShelfBook | null>(null);
  const [layoutTier, setLayoutTier] = useState<ShelfLayoutTier>(resolveShelfLayout);
  const [phoneSearchOpen, setPhoneSearchOpen] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(''), [tab, setTab] = useState('all'), [vaultId, setVaultId] = useState('all');
  const [classification, setClassification] = useState<BookshelfClassification | null>(null), [categoryError, setCategoryError] = useState('');
  const [categoryForm, setCategoryForm] = useState<'create' | 'manage' | null>(null), [categoryName, setCategoryName] = useState('');
  const [categoryBusy, setCategoryBusy] = useState(false), [confirmRemove, setConfirmRemove] = useState(false);
  const [classifying, setClassifying] = useState('');
  const [openMenuBookId, setOpenMenuBookId] = useState('');
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [importingLocal, setImportingLocal] = useState(false);
  const classifyOpener = useRef<HTMLButtonElement | null>(null), shelfScroll = useRef<HTMLDivElement>(null);
  const categoryInput = useRef<HTMLInputElement>(null), categoryOpener = useRef<HTMLElement | null>(null), categoryGeneration = useRef(0);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(18), [opened, setOpened] = useState<OpenBook[]>([]), [notice, setNotice] = useState('');
  const [initError, setInitError] = useState(false);
  const [finder, setFinder] = useState(false);
  const finderOpener = useRef<HTMLButtonElement | null>(null);
  const isDesktopHost = typeof window !== 'undefined' && window.__UMEDA_BOOT__?.platform === 'desktop';
  const findBooks = (isDesktopHost
    ? (request => store.host.call<Record<string, unknown>>('zlibrary', request)) : null) as BookFinderCall | null;
  const focusBook = useRef(''), shell = useRef<HTMLDivElement>(null);
  const lastOpened = opened.at(-1);
  const isPhone = layoutTier === 'phone';
  const isMobile = layoutTier !== 'desktop';
  const isReadingBook = !!lastOpened;
  const [readerZoomed, setReaderZoomed] = useState(false);

  useEffect(() => {
    if (!addMenuOpen && !openMenuBookId) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (addMenuOpen && addMenuRef.current && !addMenuRef.current.contains(target)) {
        setAddMenuOpen(false);
      }
      if (openMenuBookId && !target?.closest('[data-book-menu-root]')) {
        setOpenMenuBookId('');
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setAddMenuOpen(false);
        setOpenMenuBookId('');
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [addMenuOpen, openMenuBookId]);

  useEffect(() => {
    if (!isMobile) return;
    void store.host.call('bookshelfReading', { reading: isReadingBook, zoomed: isReadingBook && readerZoomed }).catch(() => undefined);
    return () => {
      if (isReadingBook) void store.host.call('bookshelfReading', { reading: false, zoomed: false }).catch(() => undefined);
    };
  }, [isMobile, isReadingBook, readerZoomed, store.host]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncLayout = () => setLayoutTier(resolveShelfLayout());
    const toggleSearch = () => {
      setPhoneSearchOpen(prev => {
        const next = !prev;
        if (next) setTimeout(() => searchInput.current?.focus(), 0);
        return next;
      });
    };
    const syncZoom = (event: Event) => {
      const detail = (event as CustomEvent<{ zoomed?: boolean }>).detail;
      setReaderZoomed(Boolean(detail?.zoomed));
    };
    window.addEventListener('umeda-layout-change', syncLayout);
    window.addEventListener('resize', syncLayout);
    window.addEventListener('umeda-bookshelf-toggle-search', toggleSearch);
    window.addEventListener('umeda-reader-zoom', syncZoom);
    return () => {
      window.removeEventListener('umeda-layout-change', syncLayout);
      window.removeEventListener('resize', syncLayout);
      window.removeEventListener('umeda-bookshelf-toggle-search', toggleSearch);
      window.removeEventListener('umeda-reader-zoom', syncZoom);
    };
  }, []);

  useEffect(() => { let alive = true; void store.initialize().catch(() => { if (alive) setInitError(true); }); return () => { alive = false; }; }, [store]);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 6000); return () => clearTimeout(timer); }, [notice]);
  useEffect(() => { setLimit(18); if (shelfScroll.current) shelfScroll.current.scrollTop = 0; }, [query, tab, vaultId]);
  const categoryVersion = JSON.stringify(snapshot.catalog.vaults.map(vault => [vault.id,
    store.files(vault.id).filter(file => file.path === BOOKSHELF_PATH).map(file => [file.hash, file.revision]),
    snapshot.pending.filter(edit => edit.vaultId === vault.id && edit.path === BOOKSHELF_PATH).map(edit => edit.text)])) + JSON.stringify(books.map(book => [book.id, book.file.path]));
  useEffect(() => {
    const generation = ++categoryGeneration.current;
    void store.readBookshelf().then(value => {
      if (generation !== categoryGeneration.current) return;
      setClassification(value); setCategoryError(value.unavailableVaultIds.length ? t('shelfCategoryReadError') : '');
    }).catch(() => { if (generation === categoryGeneration.current) setCategoryError(t('shelfCategoryReadError')); });
    return () => { if (categoryGeneration.current === generation) categoryGeneration.current++; };
  }, [store, categoryVersion]);
  useEffect(() => { if (categoryForm) categoryInput.current?.focus(); }, [categoryForm]);
  useEffect(() => {
    if (tab.startsWith('tab:') && classification && !classification.tabs.some(item => `tab:${item.id}` === tab)) { setTab('all'); setCategoryForm(null); }
  }, [classification, tab]);
  useEffect(() => { if (classifying && !books.some(book => book.id === classifying)) setClassifying(''); }, [books, classifying]);
  useEffect(() => {
    if (lastOpened || !focusBook.current) return;
    const button = [...(shell.current?.querySelectorAll<HTMLButtonElement>('[data-shelf-book]') ?? [])].find(item => item.dataset.shelfBook === focusBook.current);
    button?.focus({ preventScroll: true });
  }, [lastOpened]);
  const term = query.trim().toLocaleLowerCase();
  const categoryReady = !!classification && !classification.unavailableVaultIds.length;
  const selectedCategory = classification?.tabs.find(item => `tab:${item.id}` === tab);
  const scoped = books.filter(book => vaultId === 'all' || book.vaultId === vaultId);
  const scopedTrash = trashBooks.filter(book => vaultId === 'all' || book.vaultId === vaultId);
  const inTab = (book: ShelfBook, value: string) => value === 'all' || (value === 'unclassified'
    ? !(classification?.memberships[book.id]?.length) : classification?.memberships[book.id]?.includes(value.slice(4)));
  const shown = scoped.filter(book => inTab(book, tab)
    && (!term || `${book.title} ${book.author} ${book.file.path}`.toLocaleLowerCase().includes(term)));
  const shownTrash = scopedTrash.filter(book => !term || `${book.title} ${book.author} ${book.file.path}`.toLocaleLowerCase().includes(term));

  const deleteBook = async (book: ShelfBook) => {
    const current = store.getSnapshot();
    if (!book.file.revision || current.pending.some(edit => edit.vaultId === book.vaultId && edit.path === book.file.path)) {
      throw Object.assign(new Error('DOCUMENT_SYNC_REQUIRED'), { status: 423 });
    }
    try { await store.deleteFile(book.vaultId, book.file.path, book.file.revision); }
    catch (error) {
      const status = (error as { status?: number })?.status;
      if (status === 409 || status === 404) void store.refresh().catch(() => {});
      throw error;
    }
    setOpened(value => value.filter(item => !(item.vaultId === book.vaultId && item.file.path === book.file.path)));
    setNotice(t('bookDeleted'));
  };

  const restoreBook = async (book: ShelfBook) => {
    if (restoringId) return;
    setRestoringId(book.id);
    try {
      let before: number | undefined, targetRevision: number | null = null, sawPurged = false;
      for (let page = 0; page < 10; page++) {
        const result = await store.history(book.vaultId, book.file.path, before);
        const match = result.files.find(item => !item.deleted && !item.purged);
        if (match) { targetRevision = match.revision; break; }
        if (result.files.some(item => !item.deleted && item.purged)) sawPurged = true;
        if (!result.more || !result.files.length) break;
        before = result.files.at(-1)?.revision;
      }
      if (targetRevision === null) {
        setNotice(t(sawPurged ? 'bookRestorePurged' : 'bookRestoreFailed'));
        return;
      }
      await store.restore(book.vaultId, book.file.path, targetRevision, book.file.revision);
      setNotice(t('bookRestored'));
    } catch {
      setNotice(t('bookRestoreFailed'));
    } finally {
      setRestoringId('');
    }
  };

  const handleImportLocal = async () => {
    setAddMenuOpen(false);
    if (importingLocal) return;
    setImportingLocal(true);
    try {
      const res = await store.host.call<{
        cancelled?: boolean;
        imported?: number;
        deduped?: number;
        failed?: number;
        tooLarge?: number;
        error?: string;
      }>('bookResource', {
        action: 'import',
        ...(vaultId !== 'all' ? { vaultId } : {}),
      });
      if (!res || res.cancelled) return;
      if (res.error) { setNotice(t('bookImportFailed')); return; }
      if ((res.imported ?? 0) > 0) {
        setNotice(tf('booksImported', { n: res.imported! }));
        await refresh();
      } else if ((res.deduped ?? 0) > 0) {
        setNotice(t('booksAlreadyOnShelf'));
      } else if ((res.tooLarge ?? 0) > 0) {
        setNotice(t('bookImportTooLarge'));
      } else if ((res.failed ?? 0) > 0) {
        setNotice(t('bookImportFailed'));
      }
    } catch {
      setNotice(t('bookImportFailed'));
    } finally {
      setImportingLocal(false);
    }
  };

  const close = () => setOpened(value => value.slice(0, -1));
  const refresh = async () => { try { await store.refresh(); setInitError(false); const value = await store.readBookshelf(); setClassification(value); setCategoryError(value.unavailableVaultIds.length ? t('shelfCategoryReadError') : ''); } catch { setInitError(true); setNotice(t('readError')); } };
  const closeCategoryForm = () => { setCategoryForm(null); setConfirmRemove(false); if (categoryOpener.current?.isConnected) categoryOpener.current.focus(); else shell.current?.querySelector<HTMLButtonElement>('[role=tab][aria-selected=true]')?.focus(); };
  const closeClassification = () => { setClassifying(''); if (classifyOpener.current?.isConnected) classifyOpener.current.focus(); else shell.current?.querySelector<HTMLButtonElement>('[role=tab][aria-selected=true]')?.focus(); };
  const editCategory = async (edit: ShelfEdit, local = false) => {
    categoryGeneration.current++; setCategoryBusy(true); if (!local) setCategoryError('');
    try {
      const next = await store.editBookshelf(edit); setClassification(next); if (!local) setNotice(t('shelfCategorySaved')); return next;
    } catch (error) {
      if (local) throw error;
      const code = error instanceof Error ? error.message : '';
      setCategoryError(t(code === 'BOOKSHELF_TAB_EXISTS' ? 'shelfCategoryExists' : code === 'INVALID_BOOKSHELF_TAB' ? 'shelfCategoryInvalid' : 'shelfCategorySaveError'));
      return null;
    } finally { setCategoryBusy(false); }
  };
  const openCategoryForm = (mode: 'create' | 'manage', opener: HTMLElement) => {
    categoryOpener.current = opener; setCategoryName(mode === 'manage' ? selectedCategory?.name ?? '' : '');
    setCategoryForm(mode); setConfirmRemove(false); setCategoryError('');
  };
  const openRelated = (file: VaultSummary, location?: string) => {
    if (!lastOpened) return;
    setOpened(value => {
      const prior = value.findIndex(item => item.vaultId === lastOpened.vaultId && item.file.path === file.path);
      return [...(prior >= 0 ? value.slice(0, prior) : value), { vaultId: lastOpened.vaultId, file, location }];
    });
  };
  const leave = async () => {
    try { await flushBeforeLeave(); await store.host.call('navigateHome'); }
    catch { setNotice(t('saveError')); }
  };
  const closeFinder = () => { setFinder(false); finderOpener.current?.focus(); };
  const openImported = (result: DownloadedBook) => {
    const book = books.find(item => item.file.hash === result.hash);
    if (!book) { setNotice(t('zlibOpenMissing')); return; }
    setFinder(false);
    setOpened([{ vaultId: book.vaultId, file: book.file }]);
  };
  const askFinderAgent = async (prompt: string) => {
    await flushBeforeLeave();
    const receipt = await store.host.call<CardAiReceipt>('cardAi', { requestId: uniqueId(), title: t('zlibAgentTaskTitle'), prompt });
    setNotice(t(receipt.disposition === 'draft' ? 'aiDraftReady' : 'aiSubmitted'));
  };
  const [activeReadings, setActiveReadings] = useState<Record<string, Reading>>({});
  const reportReading = (bookId: string, value: Reading | null) => {
    setActiveReadings(prev => {
      if (!value?.started) {
        if (!(bookId in prev)) return prev;
        const copy = { ...prev }; delete copy[bookId]; return copy;
      }
      if (prev[bookId]?.progress === value.progress && prev[bookId]?.annotations === value.annotations && prev[bookId]?.updatedAt === value.updatedAt) return prev;
      return { ...prev, [bookId]: value };
    });
  };

  const readingHero = useMemo(() => {
    if (term || tab !== 'all' || vaultId !== 'all') return [];
    return shown
      .filter(b => activeReadings[b.id]?.started)
      .sort((a, b) => (activeReadings[b.id]?.updatedAt ?? '').localeCompare(activeReadings[a.id]?.updatedAt ?? ''))
      .slice(0, isPhone ? 1 : 2);
  }, [shown, activeReadings, term, tab, vaultId, isPhone]);

  const showPhoneSearch = !isPhone || phoneSearchOpen || query.length > 0;
  // 异常显性化：仅在离线、同步中、待同步或出错时露出同步状态，正常已同步时保持静默。
  const showSyncStatus = snapshot.loading || snapshot.offline || snapshot.pending.length > 0 || !!snapshot.error || initError;
  const syncAbnormal = snapshot.offline || snapshot.pending.length > 0 || !!snapshot.error || initError;
  const hasFilters = Boolean(term || tab !== 'all' || vaultId !== 'all');
  const showTrashTrigger = canTrash && (scopedTrash.length > 0 || tab === 'trash');

  return <div ref={shell} className={`bookshelf-shell${lastOpened ? ' bookshelf-reading' : ''}`} data-shelf-tier={layoutTier}>
    <div className="bookshelf-browser" hidden={!!lastOpened || finder}>
      <header className="bookshelf-header" data-phone-search-open={showPhoneSearch ? 'true' : 'false'}>
        <div className="bookshelf-header-title">
          <h1>{t('bookshelf')}</h1>
          {showSyncStatus && <button
            type="button"
            className={`bookshelf-sync-pill${syncAbnormal ? ' is-warn' : ''}`}
            role="status"
            aria-label={t('refresh')}
            title={t('refresh')}
            onClick={() => void refresh()}
          >
            <i className={`bookshelf-sync-dot${syncAbnormal ? ' warn' : ''}`} aria-hidden="true" />
            <span>{snapshot.loading ? t('syncing') : snapshot.offline ? t('offline') : snapshot.pending.length ? `${snapshot.pending.length} ${t('pending')}` : t('readError')}</span>
          </button>}
        </div>
        <div className="bookshelf-header-actions">
          <label className="bookshelf-search">
            <Icon name="search" width={15} height={15} />
            <input ref={searchInput} aria-label={t('bookshelfSearch')} placeholder={t('bookshelfSearch')} maxLength={200} value={query} onChange={event => setQuery(event.target.value)} />
            {query.length > 0 && <button type="button" className="bookshelf-search-clear" aria-label={t('close')} onClick={() => setQuery('')}><Icon name="close" width={14} height={14} /></button>}
          </label>
          {multiVault && <select aria-label={t('files')} value={vaultId} onChange={event => setVaultId(event.target.value)}><option value="all">{t('allLibraries')}</option>{snapshot.catalog.vaults.map(vault => <option key={vault.id} value={vault.id}>{vault.name}</option>)}</select>}
          {isDesktopHost && <div className="bookshelf-menu-anchor" ref={addMenuRef}>
            <button
              ref={finderOpener}
              type="button"
              className="bookshelf-add-btn"
              disabled={importingLocal}
              aria-haspopup="menu"
              aria-expanded={addMenuOpen}
              onClick={() => setAddMenuOpen(v => !v)}
            >
              <Icon name="plus" width={15} height={15} />
              <span>{t('addBook')}</span>
            </button>
            {addMenuOpen && <div className="bookshelf-popover-menu" role="menu">
              <button type="button" role="menuitem" disabled={importingLocal} onClick={() => void handleImportLocal()}>
                <Icon name="folder" width={15} height={15} />
                <span>{t('importLocalBooks')}</span>
              </button>
              {findBooks && <button type="button" role="menuitem" onClick={() => { setAddMenuOpen(false); setFinder(true); }}>
                <Icon name="search" width={15} height={15} />
                <span>{t('findBooksOnline')}</span>
              </button>}
            </div>}
          </div>}
          <button type="button" className="bookshelf-exit" aria-label={t('back')} title={t('back')} onClick={() => void leave()}><Icon name="back" width={16} height={16} /></button>
        </div>
      </header>
      <div className="bookshelf-category-bar">
        <div className="bookshelf-tabs" role="tablist" aria-label={t('shelfCategories')} onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
          const index = buttons.indexOf(event.target as HTMLButtonElement); if (index < 0) return;
          event.preventDefault(); const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next].focus(); buttons[next].click();
        }}>
          {[{ id: 'all', name: t('filterAll') }, { id: 'unclassified', name: t('shelfUnclassified') }, ...(classification?.tabs ?? []).map(item => ({ id: `tab:${item.id}`, name: item.name }))].map(item =>
            <button key={item.id} role="tab" aria-selected={tab === item.id} aria-controls="bookshelf-results" tabIndex={tab === item.id ? 0 : -1} disabled={item.id !== 'all' && (!categoryReady || categoryBusy)} title={item.name} onClick={() => { setTab(item.id); setCategoryForm(null); }}>
              <span>{item.name}</span>
            </button>)}
        </div>
        <button type="button" className="bookshelf-new-category" disabled={!categoryReady || categoryBusy || !snapshot.catalog.vaults.length} title={t('shelfNewCategory')} aria-label={t('shelfNewCategory')} onClick={event => openCategoryForm('create', event.currentTarget)}>
          <Icon name="plus" width={14} height={14} />
          <span>{t('shelfNewCategory')}</span>
        </button>
        {selectedCategory && <button type="button" className="bookshelf-manage-category" disabled={!categoryReady || categoryBusy} onClick={event => openCategoryForm('manage', event.currentTarget)}>{t('shelfManageCategory')}</button>}
        <span className="bookshelf-category-spacer" />
        {showTrashTrigger && <button
          type="button"
          className={`bookshelf-trash-trigger${tab === 'trash' ? ' is-active' : ''}`}
          aria-pressed={tab === 'trash'}
          onClick={() => { setTab(tab === 'trash' ? 'all' : 'trash'); setCategoryForm(null); }}
        >
          <Icon name="trash" width={14} height={14} />
          <span>{t('trash')}</span>
          {scopedTrash.length > 0 && <small>{scopedTrash.length}</small>}
        </button>}
      </div>
      {categoryForm && <form className="bookshelf-category-form" onSubmit={event => {
        event.preventDefault(); if (categoryBusy) return;
        void editCategory(categoryForm === 'create' ? { action: 'create', id: uniqueId(), name: categoryName, ...(vaultId !== 'all' ? { vaultId } : {}) } : { action: 'rename', id: selectedCategory!.id, name: categoryName }).then(saved => { if (saved) closeCategoryForm(); });
      }} onKeyDown={event => { if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) { event.preventDefault(); return; } if (event.key === 'Escape' && !event.nativeEvent.isComposing && !categoryBusy) { event.stopPropagation(); closeCategoryForm(); } }}>
        <label>{t('shelfCategoryName')}<input ref={categoryInput} maxLength={80} placeholder={t('shelfCategoryExample')} value={categoryName} disabled={categoryBusy} onChange={event => setCategoryName(event.target.value)} /></label>
        <button type="submit" disabled={categoryBusy || !categoryName.trim()}>{categoryForm === 'create' ? t('shelfNewCategory') : t('shelfRenameCategory')}</button>
        <button type="button" disabled={categoryBusy} onClick={closeCategoryForm}>{t('close')}</button>
        {categoryForm === 'manage' && <><button type="button" disabled={categoryBusy} onClick={() => {
          if (!confirmRemove) { setConfirmRemove(true); return; }
          void editCategory({ action: 'delete', id: selectedCategory!.id }).then(saved => { if (saved) { setTab('all'); closeCategoryForm(); } });
        }}>{t('shelfRemoveCategory')}</button>{confirmRemove && <p role="status">{t('shelfRemoveCategoryHint')}</p>}</>}
      </form>}
      {categoryError && <div className="bookshelf-category-error" role="alert"><span>{categoryError}</span><button onClick={() => void refresh()} disabled={categoryBusy}>{t('retry')}</button></div>}
      <div ref={shelfScroll} className="bookshelf-scroll" id="bookshelf-results" role="tabpanel" aria-label={tab === 'trash' ? t('trash') : selectedCategory?.name ?? (tab === 'unclassified' ? t('shelfUnclassified') : t('filterAll'))}>
        {(snapshot.error || initError) && !!books.length && <p className="error-notice" role="alert">{t('readError')}</p>}
        {tab === 'trash' ? (!shownTrash.length ? <div className="bookshelf-empty"><Icon name="trash" width={28} height={28} /><h2>{t(term ? 'noSearchResult' : 'shelfTrashEmpty')}</h2><p>{t(term ? 'bookshelfSearchHint' : 'shelfTrashEmptyHint')}</p></div> : <div className="bookshelf-trash-list">
          {shownTrash.map(book => <article key={`${book.id}:${book.file.revision}`} className="bookshelf-trash-row">
            <div className="bookshelf-trash-info">
              <strong title={cleanBookTitle(book.title)}>{cleanBookTitle(book.title)}</strong>
              <small>{[book.format.toUpperCase(), formatBytes(book.file.size), multiVault ? book.vaultName : '', book.file.modifiedAt > 0 ? new Date(book.file.modifiedAt).toLocaleDateString() : ''].filter(Boolean).join(' · ')}</small>
            </div>
            <div className="bookshelf-trash-actions">
              <button type="button" className="primary" disabled={restoringId === book.id} onClick={() => void restoreBook(book)}>{t(restoringId === book.id ? 'restoringBook' : 'restoreBook')}</button>
              <button type="button" disabled={restoringId === book.id} onClick={() => setTrashHistory(book)}>{t('versionHistory')}</button>
            </div>
          </article>)}
        </div>) : (snapshot.error || initError) && !books.length ? <div className="bookshelf-empty" role="alert"><h2>{t('readError')}</h2><button onClick={() => void refresh()}><Icon name="refresh" />{t('retry')}</button></div> : snapshot.loading && !books.length ? <p className="empty">{t('loading')}</p> : !shown.length ? <div className="bookshelf-empty">
          <Icon name="book" width={28} height={28} />
          <h2>{t(hasFilters ? 'noSearchResult' : 'bookshelfEmpty')}</h2>
          <p>{t(hasFilters ? 'bookshelfSearchHint' : 'bookshelfEmptyHint')}</p>
          {hasFilters ? <button type="button" onClick={() => { setQuery(''); setTab('all'); setVaultId('all'); }}>{t('clearFilters')}</button>
            : isDesktopHost && <div className="bookshelf-empty-actions">
              <button type="button" className="primary" disabled={importingLocal} onClick={() => void handleImportLocal()}><Icon name="folder" width={15} height={15} /><span>{t('importLocalBooks')}</span></button>
              {findBooks && <button type="button" onClick={() => setFinder(true)}><Icon name="search" width={15} height={15} /><span>{t('findBooksOnline')}</span></button>}
            </div>}
        </div> : <>
          {readingHero.length > 0 && <section className="bookshelf-hero-section" aria-label={t('currentlyReading')}>
            {!isPhone && <div className="bookshelf-section-head"><h2>{t('currentlyReading')}</h2></div>}
            <div className="bookshelf-hero-strip">
              {readingHero.map(book => {
                const rec = activeReadings[book.id];
                const pct = rec?.progress != null ? Math.round(rec.progress * 100) : 0;
                const tone = coverTone(book.id || book.title);
                const title = cleanBookTitle(book.title);
                return <button key={`hero:${book.id}`} className="bookshelf-hero-card" onClick={() => { focusBook.current = book.id; setOpened([{ vaultId: book.vaultId, file: book.file }]); }}>
                  <BookCover store={store} book={book} enabled={!lastOpened} progress={pct} compact />
                  <div className="bookshelf-hero-info">
                    <strong title={title}>{title}</strong>
                    {book.author && <span className="bookshelf-hero-author" title={book.author}>{book.author}</span>}
                    <div className="bookshelf-hero-meter" aria-hidden="true"><i className={`tone-${tone}`} style={{ width: `${pct}%` }} /></div>
                    <div className="bookshelf-hero-foot">
                      <span>{pct}%{rec?.annotations ? ` · ${tf('bookMarks', { n: rec.annotations })}` : ''}</span>
                    </div>
                  </div>
                </button>;
              })}
            </div>
          </section>}
          {readingHero.length > 0 && !isPhone && <div className="bookshelf-section-head">
            <h2>{t('allBooks')}</h2>
          </div>}
          <div className="bookshelf-grid">{shown.slice(0, limit).map(book => {
            const bookCats = (classification?.tabs ?? []).filter(item => classification?.memberships[book.id]?.includes(item.id)).map(item => item.name);
            const menuOpen = openMenuBookId === book.id;
            const metaLine = [book.format.toUpperCase(), formatBytes(book.file.size), multiVault ? book.vaultName : '', ...bookCats].filter(Boolean).join(' · ');
            return <BookTile
              key={`${book.id}:${book.file.hash}`}
              store={store}
              book={book}
              active={!lastOpened}
              multiVault={multiVault}
              onReading={value => reportReading(book.id, value)}
              actionMenu={<div className={`bookshelf-book-actions${menuOpen ? ' is-open' : ''}`} data-book-menu-root>
                <button
                  type="button"
                  className="bookshelf-book-more"
                  aria-label={`${t('moreActions')} · ${cleanBookTitle(book.title)}`}
                  title={t('moreActions')}
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onClick={event => {
                    event.stopPropagation();
                    setOpenMenuBookId(menuOpen ? '' : book.id);
                  }}
                >
                  <Icon name="more" width={15} height={15} />
                </button>
                {menuOpen && <div className="bookshelf-popover-menu bookshelf-tile-popover" role="menu">
                  <div className="bookshelf-popover-meta">{metaLine}</div>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!categoryReady || categoryBusy}
                    onClick={event => {
                      setOpenMenuBookId('');
                      classifyOpener.current = event.currentTarget;
                      setClassifying(book.id);
                    }}
                  >
                    <Icon name="tag" width={14} height={14} />
                    <span>{t('shelfClassifyBook')}</span>
                  </button>
                  {canTrash && book.file.revision > 0 && <button
                    type="button"
                    role="menuitem"
                    className="is-danger"
                    onClick={() => {
                      setOpenMenuBookId('');
                      setBookToDelete(book);
                    }}
                  >
                    <Icon name="trash" width={14} height={14} />
                    <span>{t('moveToTrash')}</span>
                  </button>}
                </div>}
              </div>}
              open={() => {
                setOpenMenuBookId('');
                focusBook.current = book.id;
                setOpened([{ vaultId: book.vaultId, file: book.file }]);
              }}
            />;
          })}</div>
          {limit < shown.length && <div className="bookshelf-pagination"><button onClick={() => setLimit(value => value + 18)}>{t('loadMore')}</button><span>{Math.min(limit, shown.length)} / {shown.length}</span></div>}
        </>}
      </div>
    </div>
    {finder && findBooks && <Suspense fallback={null}><BookFinder call={findBooks} close={closeFinder} downloaded={async () => { await refresh(); }} open={openImported} askAgent={askFinderAgent} /></Suspense>}
    {classifying && classification && books.some(book => book.id === classifying) && <BookCategoryEditor key={classifying} bookId={classifying} title={cleanBookTitle(books.find(book => book.id === classifying)!.title)} opener={classifyOpener.current} classification={classification}
      edit={async edit => (await editCategory(edit, true))!} readAgain={async () => { categoryGeneration.current++; await store.refresh(); const value = await store.readBookshelf(); setClassification(value); setCategoryError(value.unavailableVaultIds.length ? t('shelfCategoryReadError') : ''); return value; }} close={closeClassification} />}
    {lastOpened && <div className="bookshelf-reader"><Suspense fallback={null}><DocumentReader key={`${lastOpened.vaultId}:${lastOpened.file.path}:${lastOpened.location ?? ''}`} embedded store={store} vaultId={lastOpened.vaultId} file={lastOpened.file} files={store.files(lastOpened.vaultId)} startEditing={false} initialLocation={lastOpened.location} onClose={close} onOpen={openRelated} onClassify={categoryReady && !categoryBusy ? opener => { const target = books.find(item => item.vaultId === lastOpened.vaultId && item.file.path === lastOpened.file.path); if (target) { classifyOpener.current = opener ?? null; setClassifying(target.id); } } : undefined} onDelete={canTrash && lastOpened.file.revision > 0 ? file => { const target = books.find(item => item.vaultId === lastOpened.vaultId && item.file.path === file.path); if (target) setBookToDelete(target); } : undefined} notice={setNotice} /></Suspense></div>}
    {bookToDelete && <DeleteFileDialog name={cleanBookTitle(bookToDelete.title)} hint={t('deleteBookHint')} deleteFile={() => deleteBook(bookToDelete)} onClose={() => setBookToDelete(null)} />}
    {trashHistory && <div className="document-overlay"><article className="document-reader" role="dialog" aria-modal="true" aria-label={t('trash')}>
      <header className="reader-header"><div className="reader-title"><strong>{cleanBookTitle(trashHistory.title)}</strong></div><button type="button" className="icon-button" aria-label={t('close')} onClick={() => setTrashHistory(null)}><Icon name="close" /></button></header>
      <div className="trash-history"><VersionHistory store={store} vaultId={trashHistory.vaultId} file={trashHistory.file} onRestored={() => { setTrashHistory(null); setNotice(t('bookRestored')); }} /></div>
    </article></div>}
    {notice && <div className="toast" role="status">{notice}</div>}
  </div>;
}

function coverTone(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  return Math.abs(h) % 8;
}

function BookTile({ store, book, open, active, multiVault, actionMenu, onReading }: {
  store: LibraryModel;
  book: ShelfBook;
  open(): void;
  active: boolean;
  multiVault: boolean;
  actionMenu: React.ReactNode;
  onReading(value: Reading | null): void;
}) {
  const [reading, setReading] = useState<Reading | null>(null), [failed, setFailed] = useState(false);
  const readingId = useId();
  const identity = readerIdentity(book.vaultId, book.file);
  const paths = new Set([identity.readingPath, ...identity.legacyReadingPaths]);
  const recordVersion = JSON.stringify(store.files(book.vaultId).filter(file => paths.has(file.path)).map(file => [file.path, file.hash]));
  const aliases = JSON.stringify(book.file.aliases ?? []);
  useEffect(() => {
    if (!active) return;
    let alive = true; setFailed(false);
    void bookshelfReading(store, book).then(value => { if (alive) { setReading(value); onReading(value); } }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [store, book.id, book.file.hash, aliases, recordVersion, active]);
  const title = cleanBookTitle(book.title);
  const pct = !failed && reading?.progress != null ? Math.round(reading.progress * 100) : null;
  const subItems: string[] = [];
  if (failed) subItems.push(t('readingUnknown'));
  else if (pct != null && pct > 0) subItems.push(`${pct}%`);
  if (multiVault && book.vaultName) subItems.push(book.vaultName);

  return <article className="bookshelf-book">
    <button
      className="bookshelf-open"
      data-shelf-book={book.id}
      onClick={open}
      aria-label={`${t(reading?.started && !failed ? 'continueReading' : 'openBook')} · ${title}`}
      aria-describedby={subItems.length ? readingId : undefined}
    >
      <BookCover store={store} book={book} enabled={active} progress={pct} />
      <div className="bookshelf-book-copy">
        <strong title={title}>{title}</strong>
        {book.author && <span className="bookshelf-book-author" title={book.author}>{book.author}</span>}
        {subItems.length > 0 && <div className="bookshelf-book-reading" id={readingId}><span>{subItems.join(' · ')}</span></div>}
      </div>
    </button>
    {actionMenu}
  </article>;
}

/** Covers use cached bytes or the host's managed local mirror, never attachment downloads. */
function BookCover({ store, book, enabled, progress = null, compact = false }: { store: LibraryModel; book: ShelfBook; enabled: boolean; progress?: number | null; compact?: boolean }) {
  const target = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false), [ready, setReady] = useState(false), [image, setImage] = useState('');
  const tone = coverTone(book.id || book.title);
  const monogram = bookMonogram(book.title);
  useEffect(() => {
    if (!enabled || !target.current) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); } });
    observer.observe(target.current); return () => observer.disconnect();
  }, [enabled]);
  useEffect(() => {
    if (!enabled || !visible) return;
    let alive = true, dispose = () => {}; setReady(false); setImage('');
    void (async () => {
      const hostCover = await store.host.call<{ coverUrl?: string | null; fileUrl?: string | null }>('bookResource', {
        action: 'cover',
        vaultId: book.vaultId,
        file: book.file,
      }).catch(() => null);
      if (!alive) return;
      if (hostCover?.coverUrl) {
        setImage(hostCover.coverUrl);
        return;
      }
      if (book.format === 'pdf' && hostCover?.fileUrl && canvas.current) {
        const readers = await loadReaders(); if (!alive || !canvas.current) return;
        const release = await readers.mountPdfPreview({ url: hostCover.fileUrl, length: book.file.size }, canvas.current, 1, () => alive);
        if (alive) {
          dispose = release;
          setReady(true);
          try {
            const dataUrl = canvas.current.toDataURL('image/jpeg', 0.82);
            if (book.file.hash && dataUrl.startsWith('data:image/jpeg;base64,')) {
              void store.host.call('bookResource', { action: 'saveCover', vaultId: book.vaultId, hash: book.file.hash, dataUrl }).catch(() => undefined);
            }
          } catch { /* Canvas export is best-effort. */ }
        } else release();
        return;
      }
      const bytes = await store.readBytes(book.vaultId, book.file, () => alive, { localOnly: true }); if (!alive) return;
      const readers = await loadReaders(); if (!alive) return;
      if (book.format === 'pdf' && canvas.current) {
        const release = await readers.mountPdfPreview(bytes, canvas.current, 1, () => alive);
        if (alive) { dispose = release; setReady(true); } else release();
      } else if (book.format === 'epub') {
        const cover = await readers.epubCover(bytes);
        if (alive) { dispose = cover.release; setImage(cover.url); } else cover.release();
      }
    })().catch(() => { /* Missing cover is not a missing book. */ });
    return () => { alive = false; dispose(); setReady(false); setImage(''); };
  }, [store, enabled, visible, book.id, book.file.hash]);
  return <div ref={target} className={`${compact ? 'bookshelf-hero-cover' : 'bookshelf-cover'}${ready ? ' has-cover' : ` tone-${tone}`}${compact ? ' is-compact' : ''}`} aria-hidden="true">
    {book.format === 'pdf' && !image && <canvas ref={canvas} />}
    {image && <img src={image} alt="" onLoad={() => setReady(true)} onError={() => { setReady(false); setImage(''); }} />}
    {!ready && <div className="bookshelf-cover-placeholder" data-cover-monogram={monogram} />}
    {progress != null && progress > 0 && <span className="bookshelf-cover-progress"><i style={{ width: `${progress}%` }} /></span>}
  </div>;
}
