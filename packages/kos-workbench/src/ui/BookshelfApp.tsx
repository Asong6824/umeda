import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { VaultSummary } from '@cindy/device-link';
import type { LibraryModel } from '../library/model';
import { bookshelfBooks, bookshelfReading, type ShelfBook } from '../bookshelf/model';
import { loadReaders } from '../reader/load';
import { readerIdentity } from '../reader/identity';
import { t, tf } from '../messages';
import { flushBeforeLeave } from '../host';
import { DocumentReader } from './DocumentReader';
import { BookCategoryEditor } from './BookCategoryEditor';
import { Icon } from './Icons';
import { BOOKSHELF_PATH, type BookshelfClassification, type ShelfEdit } from '../bookshelf/state';
import { uniqueId } from '../library/ports';
import { BookFinder, type BookFinderCall, type DownloadedBook } from './BookFinder';
import type { CardAiReceipt } from '../cards/actions';

type Reading = Awaited<ReturnType<typeof bookshelfReading>>;
type OpenBook = { vaultId: string; file: VaultSummary; location?: string };

/** A projection of the existing library. The host still owns all content and reading state. */
export function BookshelfApp({ store }: { store: LibraryModel }) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const books = useMemo(() => bookshelfBooks(store), [store, snapshot]);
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
  const inTab = (book: ShelfBook, value: string) => value === 'all' || (value === 'unclassified'
    ? !(classification?.memberships[book.id]?.length) : classification?.memberships[book.id]?.includes(value.slice(4)));
  const shown = scoped.filter(book => inTab(book, tab)
    && (!term || `${book.title} ${book.author} ${book.file.path}`.toLocaleLowerCase().includes(term)));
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
  return <div ref={shell} className={`bookshelf-shell${lastOpened ? ' bookshelf-reading' : ''}`}>
    <div className="bookshelf-browser" hidden={!!lastOpened || finder}>
      <header className="bookshelf-header"><div><h1>{t('bookshelf')}</h1><p>{tf('bookshelfCount', { n: books.length })} · {t('bookshelfHint')}</p></div>
        <div className="bookshelf-header-actions"><span role="status">{snapshot.loading ? t('syncing') : snapshot.offline ? t('offline') : snapshot.pending.length ? `${snapshot.pending.length} ${t('pending')}` : t('synced')}</span>
          {findBooks && <button ref={finderOpener} onClick={() => setFinder(true)}><Icon name="search" />{t('zlibFind')}</button>}
          <button onClick={() => void refresh()}><Icon name="refresh" />{t('refresh')}</button>
          <button className="bookshelf-exit" onClick={() => void leave()}><Icon name="back" />{t('back')}</button></div>
      </header>
      <div className="bookshelf-toolbar"><label className="bookshelf-search"><Icon name="search" /><input aria-label={t('bookshelfSearch')} placeholder={t('bookshelfSearch')} maxLength={200} value={query} onChange={event => setQuery(event.target.value)} /></label>
        <button className="bookshelf-new-category" disabled={!categoryReady || categoryBusy || !snapshot.catalog.vaults.length} onClick={event => openCategoryForm('create', event.currentTarget)}><Icon name="plus" />{t('shelfNewCategory')}</button>
        {snapshot.catalog.vaults.length > 1 && <select aria-label={t('files')} value={vaultId} onChange={event => setVaultId(event.target.value)}><option value="all">{t('allLibraries')}</option>{snapshot.catalog.vaults.map(vault => <option key={vault.id} value={vault.id}>{vault.name}</option>)}</select>}
      </div>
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
              <span>{item.name}</span><small>{item.id === 'all' || categoryReady ? scoped.filter(book => inTab(book, item.id)).length : '—'}</small>
            </button>)}
        </div>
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
      <div ref={shelfScroll} className="bookshelf-scroll" id="bookshelf-results" role="tabpanel" aria-label={selectedCategory?.name ?? (tab === 'unclassified' ? t('shelfUnclassified') : t('filterAll'))}>
        {(snapshot.error || initError) && !!books.length && <p className="error-notice" role="alert">{t('readError')}</p>}
{(snapshot.error || initError) && !books.length ? <div className="bookshelf-empty" role="alert"><h2>{t('readError')}</h2><button onClick={() => void refresh()}><Icon name="refresh" />{t('retry')}</button></div> : snapshot.loading && !books.length ? <p className="empty">{t('loading')}</p> : !shown.length ? <div className="bookshelf-empty"><Icon name="book" width={32} height={32} /><h2>{t(term || tab !== 'all' || vaultId !== 'all' ? 'noSearchResult' : 'bookshelfEmpty')}</h2><p>{t(term || tab !== 'all' || vaultId !== 'all' ? 'bookshelfSearchHint' : 'bookshelfEmptyHint')}</p></div> : <>
          <div className="bookshelf-grid">{shown.slice(0, limit).map(book => <BookTile key={`${book.id}:${book.file.hash}`} store={store} book={book} active={!lastOpened} categories={(classification?.tabs ?? []).filter(item => classification?.memberships[book.id]?.includes(item.id)).map(item => item.name)} classify={<div className="bookshelf-book-categories">
            <button disabled={!categoryReady || categoryBusy} aria-expanded={classifying === book.id} onClick={event => {
              if (classifying === book.id) { closeClassification(); return; }
              classifyOpener.current = event.currentTarget; setClassifying(book.id);
            }}><Icon name="tag" />{t('shelfClassifyBook')}</button>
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
    {lastOpened && <div className="bookshelf-reader"><DocumentReader key={`${lastOpened.vaultId}:${lastOpened.file.path}:${lastOpened.location ?? ''}`} embedded store={store} vaultId={lastOpened.vaultId} file={lastOpened.file} files={store.files(lastOpened.vaultId)} startEditing={false} initialLocation={lastOpened.location} onClose={close} onOpen={openRelated} notice={setNotice} /></div>}
    {notice && <div className="toast" role="status">{notice}</div>}
  </div>;
}

function BookTile({ store, book, open, active, categories, classify }: { store: LibraryModel; book: ShelfBook; open(): void; active: boolean; categories: string[]; classify: React.ReactNode }) {
  const [reading, setReading] = useState<Reading | null>(null), [failed, setFailed] = useState(false);
  const readingId = useId();
  const identity = readerIdentity(book.vaultId, book.file);
  const paths = new Set([identity.readingPath, ...identity.legacyReadingPaths]);
  const recordVersion = JSON.stringify(store.files(book.vaultId).filter(file => paths.has(file.path)).map(file => [file.path, file.hash]));
  const aliases = JSON.stringify(book.file.aliases ?? []);
  useEffect(() => {
    if (!active) return;
    let alive = true; setFailed(false);
    void bookshelfReading(store, book).then(value => { if (alive) setReading(value); }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [store, book.id, book.file.hash, aliases, recordVersion, active]);
  const offline = store.getSnapshot().downloads?.some(item => item.vaultId === book.vaultId && item.status === 'ready' && item.hash === book.file.hash
    && (book.file.documentId ? item.documentId === book.file.documentId : item.path === book.file.path));
  const readingLabel = failed ? t('readingUnknown') : !reading ? t('readingRecordLoading') : reading.started ? t('continueReading') : t('readingNotRecorded');
  return <article className="bookshelf-book">
    <button className="bookshelf-open" data-shelf-book={book.id} onClick={open} aria-label={`${t(reading?.started && !failed ? 'continueReading' : 'openBook')} · ${book.title}`} aria-describedby={readingId}>
      <BookCover store={store} book={book} enabled={active} />
      <div className="bookshelf-book-copy"><strong title={book.title}>{book.title}</strong><span title={book.author || undefined}>{book.author || t('bookAuthorUnknown')}</span>
        <div className="bookshelf-book-reading" id={readingId}><span>{readingLabel}</span>{!failed && reading?.progress != null && <span>{Math.round(reading.progress * 100)}%</span>}</div>
        <div className="bookshelf-book-meta"><span>{book.format.toUpperCase()}</span><span title={book.vaultName}>{book.vaultName}</span></div>
        {reading && reading.annotations > 0 && <small>{tf('bookMarks', { n: reading.annotations })}</small>}
        <div className="bookshelf-book-status">
          {offline && <small className="bookshelf-book-offline">{t('availableOffline')}</small>}
          {offline && !!categories.length && <span aria-hidden="true">·</span>}
          {!!categories.length && <small className="bookshelf-category-names" title={categories.join(' · ')}>{categories.join(' · ')}</small>}
        </div>
      </div>
    </button>
    {classify}
  </article>;
}

/** Covers use cached bytes or the host's managed local mirror, never attachment downloads. */
function BookCover({ store, book, enabled }: { store: LibraryModel; book: ShelfBook; enabled: boolean }) {
  const target = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false), [ready, setReady] = useState(false), [image, setImage] = useState('');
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
  return <div ref={target} className={`bookshelf-cover${ready ? ' has-cover' : ''}`} aria-hidden="true">
    {book.format === 'pdf' && <canvas ref={canvas} />}{image && <img src={image} alt="" onLoad={() => setReady(true)} onError={() => { setReady(false); setImage(''); }} />}
    {!ready && <div className="bookshelf-cover-placeholder"><Icon name="book" width={32} height={32} /><span>{book.format.toUpperCase()}</span></div>}
  </div>;
}
