import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { VaultSummary } from '@umeda/device-link';
import type { LibraryModel } from '../library/model';
import { bookshelfBooks, bookshelfReading, bookshelfTrashBooks, type ShelfBook } from '../bookshelf/model';
import { loadReaders } from '../reader/load';
import { readerIdentity } from '../reader/identity';
import { t, tf } from '../messages';
import { flushBeforeLeave } from '../host';
import { DocumentReader } from './DocumentReader';
import { BookCategoryEditor } from './BookCategoryEditor';
import { DeleteFileDialog } from './LibraryTools';
import { VersionHistory } from './VersionHistory';
import { Icon } from './Icons';
import { BOOKSHELF_PATH, type BookshelfClassification, type ShelfEdit } from '../bookshelf/state';
import { uniqueId } from '../library/ports';
import { BookFinder, type BookFinderCall, type DownloadedBook } from './BookFinder';
import type { CardAiReceipt } from '../cards/actions';

type Reading = Awaited<ReturnType<typeof bookshelfReading>>;
type OpenBook = { vaultId: string; file: VaultSummary; location?: string };
type ShelfLayoutTier = 'desktop' | 'pad-wide' | 'pad-portrait' | 'phone';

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
  const classifyOpener = useRef<HTMLButtonElement | null>(null), shelfScroll = useRef<HTMLDivElement>(null);
  const categoryInput = useRef<HTMLInputElement>(null), categoryOpener = useRef<HTMLElement | null>(null), categoryGeneration = useRef(0);
  const [limit, setLimit] = useState(18), [opened, setOpened] = useState<OpenBook[]>([]), [notice, setNotice] = useState('');
  const [initError, setInitError] = useState(false);
  const [finder, setFinder] = useState(false);
  const finderOpener = useRef<HTMLButtonElement | null>(null);
  // 只有桌面宿主实现了 Z-Library；手机端没有这个入口，书籍仍随资料库同步过来。
  const findBooks = (typeof window !== 'undefined' && window.__UMEDA_BOOT__?.platform === 'desktop'
    ? (request => store.host.call<Record<string, unknown>>('zlibrary', request)) : null) as BookFinderCall | null;
  const focusBook = useRef(''), shell = useRef<HTMLDivElement>(null);
  const lastOpened = opened.at(-1);
  const isPhone = layoutTier === 'phone';
  const isMobile = layoutTier !== 'desktop';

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
    window.addEventListener('umeda-layout-change', syncLayout);
    window.addEventListener('resize', syncLayout);
    window.addEventListener('umeda-bookshelf-toggle-search', toggleSearch);
    return () => {
      window.removeEventListener('umeda-layout-change', syncLayout);
      window.removeEventListener('resize', syncLayout);
      window.removeEventListener('umeda-bookshelf-toggle-search', toggleSearch);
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
  // 找书是独立界面：入口仍在书架，返回时把焦点交还给入口按钮。
  const closeFinder = () => { setFinder(false); finderOpener.current?.focus(); };
  const openImported = (result: DownloadedBook) => {
    const book = books.find(item => item.file.hash === result.hash);
    if (!book) { setNotice(t('zlibOpenMissing')); return; }
    setFinder(false);
    setOpened([{ vaultId: book.vaultId, file: book.file }]);
  };
  // 只填普通任务草稿：引擎、模型与执行位置由主人在任务页选择后发送。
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
  const isBookOffline = (book: ShelfBook) => !!snapshot.downloads?.some(item => item.vaultId === book.vaultId && item.status === 'ready' && item.hash === book.file.hash
    && (book.file.documentId ? item.documentId === book.file.documentId : item.path === book.file.path));

  const readingHero = useMemo(() => {
    if (term || tab !== 'all' || vaultId !== 'all') return [];
    return shown
      .filter(b => activeReadings[b.id]?.started)
      .sort((a, b) => (activeReadings[b.id]?.updatedAt ?? '').localeCompare(activeReadings[a.id]?.updatedAt ?? ''))
      .slice(0, isPhone ? 1 : 2);
  }, [shown, activeReadings, term, tab, vaultId, isPhone]);

  const showPhoneSearch = !isPhone || phoneSearchOpen || query.length > 0;

  return <div ref={shell} className={`bookshelf-shell${lastOpened ? ' bookshelf-reading' : ''}`} data-shelf-tier={layoutTier}>
    <div className="bookshelf-browser" hidden={!!lastOpened || finder}>
      <header className="bookshelf-header" data-phone-search-open={showPhoneSearch ? 'true' : 'false'}>
        <div className="bookshelf-header-title">
          <h1>{t('bookshelf')}</h1>
          <p>{isMobile ? tf('bookshelfCount', { n: books.length }) : `${tf('bookshelfCount', { n: books.length })} · ${t('bookshelfHint')}`}</p>
        </div>
        <div className="bookshelf-header-actions">
          <label className="bookshelf-search">
            <Icon name="search" />
            <input ref={searchInput} aria-label={t('bookshelfSearch')} placeholder={t('bookshelfSearch')} maxLength={200} value={query} onChange={event => setQuery(event.target.value)} />
            {query.length > 0 && <button type="button" className="bookshelf-search-clear" aria-label={t('close')} onClick={() => setQuery('')}><Icon name="close" width={14} height={14} /></button>}
          </label>
          {snapshot.catalog.vaults.length > 1 && <select aria-label={t('files')} value={vaultId} onChange={event => setVaultId(event.target.value)}><option value="all">{t('allLibraries')}</option>{snapshot.catalog.vaults.map(vault => <option key={vault.id} value={vault.id}>{vault.name}</option>)}</select>}
          {findBooks && <button ref={finderOpener} className="bookshelf-find-btn" onClick={() => setFinder(true)}><Icon name="search" />{t('zlibFind')}</button>}
          <button type="button" className="bookshelf-sync-btn" role="status" aria-label={t('refresh')} title={t('refresh')} onClick={() => void refresh()}><i className={`bookshelf-sync-dot${snapshot.offline || snapshot.pending.length ? ' warn' : ''}`} aria-hidden="true" /><span>{snapshot.loading ? t('syncing') : snapshot.offline ? t('offline') : snapshot.pending.length ? `${snapshot.pending.length} ${t('pending')}` : t('synced')}</span></button>
          <button className="bookshelf-exit" onClick={() => void leave()}><Icon name="back" />{t('back')}</button>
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
          {[{ id: 'all', name: t('filterAll') }, { id: 'unclassified', name: t('shelfUnclassified') }, ...(classification?.tabs ?? []).map(item => ({ id: `tab:${item.id}`, name: item.name })), ...(canTrash ? [{ id: 'trash', name: t('trash') }] : [])].map(item =>
            <button key={item.id} role="tab" aria-selected={tab === item.id} aria-controls="bookshelf-results" tabIndex={tab === item.id ? 0 : -1} disabled={item.id !== 'all' && item.id !== 'trash' && (!categoryReady || categoryBusy)} title={item.name} onClick={() => { setTab(item.id); setCategoryForm(null); }}>
              <span>{item.name}</span><small>{item.id === 'trash' ? scopedTrash.length : item.id === 'all' || categoryReady ? scoped.filter(book => inTab(book, item.id)).length : '—'}</small>
            </button>)}
        </div>
        <button className="bookshelf-new-category" disabled={!categoryReady || categoryBusy || !snapshot.catalog.vaults.length} onClick={event => openCategoryForm('create', event.currentTarget)}><Icon name="plus" />{t('shelfNewCategory')}</button>
        {selectedCategory && <button disabled={!categoryReady || categoryBusy} onClick={event => openCategoryForm('manage', event.currentTarget)}>{t('shelfManageCategory')}</button>}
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
        {tab === 'trash' ? (!shownTrash.length ? <div className="bookshelf-empty"><Icon name="trash" width={32} height={32} /><h2>{t(term ? 'noSearchResult' : 'shelfTrashEmpty')}</h2><p>{t(term ? 'bookshelfSearchHint' : 'shelfTrashEmptyHint')}</p></div> : <div className="bookshelf-trash-list">
          {shownTrash.map(book => <article key={`${book.id}:${book.file.revision}`} className="bookshelf-trash-row">
            <div className="bookshelf-trash-info">
              <strong title={book.title}>{book.title}</strong>
              <small>{[book.format.toUpperCase(), book.vaultName, book.file.modifiedAt > 0 ? new Date(book.file.modifiedAt).toLocaleString() : ''].filter(Boolean).join(' · ')}</small>
            </div>
            <div className="bookshelf-trash-actions">
              <button type="button" className="primary" disabled={restoringId === book.id} onClick={() => void restoreBook(book)}>{t(restoringId === book.id ? 'restoringBook' : 'restoreBook')}</button>
              <button type="button" disabled={restoringId === book.id} onClick={() => setTrashHistory(book)}>{t('versionHistory')}</button>
            </div>
          </article>)}
        </div>) : (snapshot.error || initError) && !books.length ? <div className="bookshelf-empty" role="alert"><h2>{t('readError')}</h2><button onClick={() => void refresh()}><Icon name="refresh" />{t('retry')}</button></div> : snapshot.loading && !books.length ? <p className="empty">{t('loading')}</p> : !shown.length ? <div className="bookshelf-empty"><Icon name="book" width={32} height={32} /><h2>{t(term || tab !== 'all' || vaultId !== 'all' ? 'noSearchResult' : 'bookshelfEmpty')}</h2><p>{t(term || tab !== 'all' || vaultId !== 'all' ? 'bookshelfSearchHint' : 'bookshelfEmptyHint')}</p></div> : <>
          {readingHero.length > 0 && <section className="bookshelf-hero-section" aria-label={t('currentlyReading')}>
            {!isPhone && <div className="bookshelf-section-head"><h2>{t('currentlyReading')}</h2></div>}
            <div className="bookshelf-hero-strip">
              {readingHero.map(book => {
                const rec = activeReadings[book.id];
                const pct = rec?.progress != null ? Math.round(rec.progress * 100) : 0;
                const tone = coverTone(book.id || book.title);
                const offline = isBookOffline(book);
                return <button key={`hero:${book.id}`} className="bookshelf-hero-card" onClick={() => { focusBook.current = book.id; setOpened([{ vaultId: book.vaultId, file: book.file }]); }}>
                  <BookCover store={store} book={book} enabled={!lastOpened} progress={pct} compact />
                  <div className="bookshelf-hero-info">
                    <div className="bookshelf-hero-top">
                      <span className="bookshelf-hero-eyebrow">{t('currentlyReading')}</span>
                      {offline && !isPhone && <span className="bookshelf-hero-offline">{t('availableOffline')}</span>}
                    </div>
                    <strong>{book.title}</strong>
                    <span className="bookshelf-hero-author">{book.author || t('bookAuthorUnknown')}</span>
                    <div className="bookshelf-hero-meter" aria-hidden="true"><i className={`tone-${tone}`} style={{ width: `${pct}%` }} /></div>
                    <div className="bookshelf-hero-foot">
                      <span>{pct}%{rec?.annotations ? ` · ${tf('bookMarks', { n: rec.annotations })}` : ''}</span>
                      <span className="bookshelf-hero-cta">{t('continueReading')} →</span>
                    </div>
                  </div>
                </button>;
              })}
            </div>
          </section>}
          {readingHero.length > 0 && !isPhone && <div className="bookshelf-section-head">
            <h2>{t('allBooks')}</h2>
            <span>{tf('bookshelfCount', { n: shown.length })}</span>
          </div>}
          <div className="bookshelf-grid">{shown.slice(0, limit).map(book => <BookTile key={`${book.id}:${book.file.hash}`} store={store} book={book} active={!lastOpened} onReading={value => reportReading(book.id, value)} categories={(classification?.tabs ?? []).filter(item => classification?.memberships[book.id]?.includes(item.id)).map(item => item.name)} classify={<div className="bookshelf-book-categories">
            <button disabled={!categoryReady || categoryBusy} aria-label={t('shelfClassifyBook')} title={t('shelfClassifyBook')} aria-expanded={classifying === book.id} onClick={event => {
              if (classifying === book.id) { closeClassification(); return; }
              classifyOpener.current = event.currentTarget; setClassifying(book.id);
            }}><Icon name="tag" width={14} height={14} /></button>
            {canTrash && book.file.revision > 0 && <button type="button" aria-label={`${t('moveToTrash')} · ${book.title}`} title={t('moveToTrash')} onClick={() => setBookToDelete(book)}><Icon name="trash" width={14} height={14} /></button>}
          </div>} open={() => {
            focusBook.current = book.id; setOpened([{ vaultId: book.vaultId, file: book.file }]);
          }} />)}</div>
          {limit < shown.length && <div className="bookshelf-pagination"><button onClick={() => setLimit(value => value + 18)}>{t('loadMore')}</button><span>{Math.min(limit, shown.length)} / {shown.length}</span></div>}
        </>}
      </div>
    </div>
    {finder && findBooks && <BookFinder call={findBooks} close={closeFinder} downloaded={async () => { await refresh(); }} open={openImported} askAgent={askFinderAgent} />}
    {classifying && classification && books.some(book => book.id === classifying) && <BookCategoryEditor key={classifying} bookId={classifying} title={books.find(book => book.id === classifying)!.title} opener={classifyOpener.current} classification={classification}
      edit={async edit => (await editCategory(edit, true))!} readAgain={async () => { categoryGeneration.current++; await store.refresh(); const value = await store.readBookshelf(); setClassification(value); setCategoryError(value.unavailableVaultIds.length ? t('shelfCategoryReadError') : ''); return value; }} close={closeClassification} />}
    {lastOpened && <div className="bookshelf-reader"><DocumentReader key={`${lastOpened.vaultId}:${lastOpened.file.path}:${lastOpened.location ?? ''}`} embedded store={store} vaultId={lastOpened.vaultId} file={lastOpened.file} files={store.files(lastOpened.vaultId)} startEditing={false} initialLocation={lastOpened.location} onClose={close} onOpen={openRelated} onDelete={canTrash && lastOpened.file.revision > 0 ? file => { const target = books.find(item => item.vaultId === lastOpened.vaultId && item.file.path === file.path); if (target) setBookToDelete(target); } : undefined} notice={setNotice} /></div>}
    {bookToDelete && <DeleteFileDialog name={bookToDelete.title} hint={t('deleteBookHint')} deleteFile={() => deleteBook(bookToDelete)} onClose={() => setBookToDelete(null)} />}
    {trashHistory && <div className="document-overlay"><article className="document-reader" role="dialog" aria-modal="true" aria-label={t('trash')}>
      <header className="reader-header"><div className="reader-title"><strong>{trashHistory.title}</strong></div><button type="button" className="icon-button" aria-label={t('close')} onClick={() => setTrashHistory(null)}><Icon name="close" /></button></header>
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

function BookTile({ store, book, open, active, categories, classify, onReading }: { store: LibraryModel; book: ShelfBook; open(): void; active: boolean; categories: string[]; classify: React.ReactNode; onReading(value: Reading | null): void }) {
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
  const offline = store.getSnapshot().downloads?.some(item => item.vaultId === book.vaultId && item.status === 'ready' && item.hash === book.file.hash
    && (book.file.documentId ? item.documentId === book.file.documentId : item.path === book.file.path));
  const readingLabel = failed ? t('readingUnknown') : !reading ? t('readingRecordLoading') : reading.started ? t('continueReading') : t('readingNotRecorded');
  const pct = !failed && reading?.progress != null ? Math.round(reading.progress * 100) : null;
  return <article className="bookshelf-book">
    <button className="bookshelf-open" data-shelf-book={book.id} onClick={open} aria-label={`${t(reading?.started && !failed ? 'continueReading' : 'openBook')} · ${book.title}`} aria-describedby={readingId}>
      <BookCover store={store} book={book} enabled={active} progress={pct} />
      <div className="bookshelf-book-copy">
        <strong title={book.title}>{book.title}</strong>
        <span title={book.author || undefined}>{book.author || t('bookAuthorUnknown')}</span>
        <div className="bookshelf-book-reading" id={readingId}><span>{readingLabel}</span>{pct != null && <span>{pct}%</span>}</div>
        <div className="bookshelf-book-meta">
          <span>{book.format.toUpperCase()}</span>
          <span>{book.vaultName}</span>
          {offline && <em className="bookshelf-book-offline">{t('availableOffline')}</em>}
          {!!categories.length && <em className="bookshelf-category-names" title={categories.join(' · ')}>{categories.join(' · ')}</em>}
        </div>
      </div>
    </button>
    {classify}
  </article>;
}

/** Covers use cached bytes or the host's managed local mirror, never attachment downloads. */
function BookCover({ store, book, enabled, progress = null, compact = false }: { store: LibraryModel; book: ShelfBook; enabled: boolean; progress?: number | null; compact?: boolean }) {
  const target = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false), [ready, setReady] = useState(false), [image, setImage] = useState('');
  const tone = coverTone(book.id || book.title);
  useEffect(() => {
    if (!enabled || !target.current) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); } });
    observer.observe(target.current); return () => observer.disconnect();
  }, [enabled]);
  useEffect(() => {
    if (!enabled || !visible) return;
    let alive = true, dispose = () => {}; setReady(false); setImage('');
    void (async () => {
      const bytes = await store.readBytes(book.vaultId, book.file, () => alive, { localOnly: true }); if (!alive) return;
      const readers = await loadReaders(); if (!alive) return;
      if (book.format === 'pdf' && canvas.current) {
        const release = await readers.mountPdfPreview(bytes, canvas.current, 1, () => alive);
        if (alive) { dispose = release; setReady(true); } else release();
      } else if (book.format === 'epub') {
        const cover = await readers.epubCover(bytes);
        if (alive) { dispose = cover.release; setImage(cover.url); } else cover.release();
      }
    })().catch(() => { /* Missing cover is not a missing book. Keep its genuine title. */ });
    return () => { alive = false; dispose(); setReady(false); setImage(''); };
  }, [store, enabled, visible, book.id, book.file.hash]);
  return <div ref={target} className={`${compact ? 'bookshelf-hero-cover' : 'bookshelf-cover'}${ready ? ' has-cover' : ` tone-${tone}`}${compact ? ' is-compact' : ''}`} aria-hidden="true">
    {book.format === 'pdf' && <canvas ref={canvas} />}{image && <img src={image} alt="" onLoad={() => setReady(true)} onError={() => { setReady(false); setImage(''); }} />}
    {!ready && <div className={`bookshelf-cover-placeholder${compact ? '' : ' bookshelf-cover-title'}`} data-cover-title={book.title} data-cover-author={book.author || ''} data-cover-format={book.format.toUpperCase()} />}
    {progress != null && progress > 0 && <span className="bookshelf-cover-progress"><i style={{ width: `${progress}%` }} /></span>}
  </div>;
}
