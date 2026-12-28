import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { VAULT_FILE_MAX_BYTES, type VaultSummary } from '@umeda/device-link';
import type { LibraryModel, SearchResults } from '../library/model';
import { displayTitle } from '../documents';
import { CARDS_ROOT, isNestedCardPath, isSystemPath } from '../library/paths';
import { t, tf } from '../messages';
import { Icon } from './Icons';
import { MoveDocument, LibrarySpace, DeleteFileDialog } from './LibraryTools';
import { indexBook } from '../reader/indexing';
import { WEB_CLIP_PREFIX, WEB_CLIP_TEXT_LIMIT, webClipFromClipboard, type WebClip } from '../library/webClip';
import { CARD_KIND_LABEL, metadataOf, type Card } from '../cards/model';
import { CardSummary } from './CardSummary';
import { useModalDialog } from './useModalDialog';

export function LibraryFiles({ store, vaultId, cards, inbox = false, onOpen, onCreate, onInbox, boards = [], onPlace }: {
  store: LibraryModel; vaultId: string; cards: Card[]; inbox?: boolean; onOpen(file: VaultSummary, location?: string): void; onCreate(): void; onInbox?(): void;
  boards?: VaultSummary[]; onPlace?(file: VaultSummary, board: VaultSummary): void;
}) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [query, setQuery] = useState(''), [filter, setFilter] = useState('all'), [page, setPage] = useState(1);
  const [reply, setReply] = useState<(SearchResults & { query: string }) | null>(null), [error, setError] = useState(''), [searching, setSearching] = useState(false);
  const result = reply?.query === query ? reply : null;
  const [busy, setBusy] = useState(false);
  const [importOpen, setImportOpen] = useState(false), [clipInput, setClipInput] = useState('');
  const [pastedClip, setPastedClip] = useState<WebClip | null>(null);
  const [clipNotice, setClipNotice] = useState(''), [clipError, setClipError] = useState(''), [clipSaving, setClipSaving] = useState(false);
  const clipLock = useRef(false), importButton = useRef<HTMLButtonElement>(null);
  const [moving, setMoving] = useState<VaultSummary | null>(null), [deleting, setDeleting] = useState<VaultSummary | null>(null), [space, setSpace] = useState(false);
  const [placing, setPlacing] = useState<VaultSummary | null>(null);
  const indexing = useRef<AbortController | null>(null), mounted = useRef(true);
  const [bookJob, setBookJob] = useState<{ title: string; count: number } | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; indexing.current?.abort(); }; }, []);
  useEffect(() => { if (clipNotice) importButton.current?.focus(); }, [clipNotice]);
  const extract = async (file: VaultSummary) => {
    if (indexing.current) return;
    const controller = new AbortController(); indexing.current = controller;
    setBookJob({ title: displayTitle(file), count: 0 }); setError('');
    try { await indexBook(store, vaultId, file, controller.signal, count => { if (mounted.current) setBookJob({ title: displayTitle(file), count }); }); }
    catch { if (mounted.current && !controller.signal.aborted) setError(t('indexBookError')); }
    finally { indexing.current = null; if (mounted.current) setBookJob(null); }
  };
  useEffect(() => {
    let alive = true;
    if (!query.trim() || filter === 'deleted') { setSearching(false); return; }
    setSearching(true);
    const timer = setTimeout(() => {
      void store.search(vaultId, query).then(value => { if (alive) { setReply({ ...value, query }); setError(''); } }, () => { if (alive) setError(t('readError')); }).finally(() => { if (alive) setSearching(false); });
    }, query ? 180 : 0);
    return () => { alive = false; clearTimeout(timer); };
  }, [store, vaultId, query, filter, snapshot.catalog, snapshot.pending, snapshot.downloads, snapshot.moves, snapshot.bookIndexes]);
  const snippets = useMemo(() => new Map(result?.hits.map(hit => [hit.file.path, hit.snippet]) ?? []), [result]);
  const rows = useMemo(() => cards.map(card => ({ file: card.file, title: card.title, kind: card.kind,
    entry: card.inbox, tags: card.tags })), [cards]);
  const trash = snapshot.catalog.trash?.[vaultId];
  const filtered = useMemo(() => {
    const input = filter === 'deleted' ? (trash ?? []).filter(file => !isSystemPath(file.path)).map(file => ({ file, title: displayTitle(file), kind: undefined, entry: null, tags: [] })) : rows;
    const keyword = query.trim().toLowerCase();
    return input.filter(row => (!inbox || row.entry) && (filter === 'all' || filter === 'deleted' || row.kind === filter)
      && (!keyword || snippets.has(row.file.path) || [row.title, row.entry?.domain, row.file.excerpt, ...row.tags].some(value => value?.toLowerCase().includes(keyword))))
      .sort((a, b) => (b.entry?.timestamp ?? b.file.modifiedAt) - (a.entry?.timestamp ?? a.file.modifiedAt) || a.title.localeCompare(b.title));
  }, [rows, trash, inbox, filter, query, snippets]);
  const pages = Math.max(1, Math.ceil(filtered.length / 60)), current = Math.min(page, pages);
  const jobs = (snapshot.downloads ?? []).filter(job => job.vaultId === vaultId);
  const ready = jobs.filter(job => job.status === 'ready' && cards.some(({ file }) => file.hash === job.hash && (job.documentId ? file.documentId === job.documentId : file.path === job.path))).length;
  const act = async (run: () => Promise<void>) => { setBusy(true); try { await run(); if (mounted.current) setError(''); } catch (error) { if (mounted.current) setError(error instanceof Error && error.message === 'LIBRARY_OFFLINE_SIZE_LIMIT' ? t('textTooLarge') : t('saveError')); } finally { if (mounted.current) setBusy(false); } };
  const saveClip = async () => {
    if (!vaultId || clipLock.current) return;
    let clip;
    try { clip = pastedClip ?? webClipFromClipboard(clipInput); }
    catch { setClipError(t('webClipInvalid')); return; }
    clipLock.current = true; setClipSaving(true); setClipError(''); setClipNotice('');
    try {
      const reply = await store.saveWebClip(clip, vaultId);
      if (!mounted.current) return;
      setClipInput(''); setPastedClip(null); setImportOpen(false); setQuery(''); setFilter('all'); setPage(1);
      setClipNotice(t(reply.outcome === 'existing' ? 'webClipExists' : reply.kind === 'text' ? 'webClipTextSaved' : reply.kind === 'excerpt' ? 'webClipExcerptSaved' : 'webClipLinkSaved'));
    } catch (error) {
      if (mounted.current) setClipError(t(error instanceof Error && error.message === 'WEB_CLIP_TOO_LARGE' ? 'textTooLarge' : 'webClipSaveFailed'));
    } finally { clipLock.current = false; if (mounted.current) setClipSaving(false); }
  };
  return <section className="file-browser">
    <header className="card-catalog-heading"><h1>{t(inbox ? 'inbox' : 'cardLibrary')}</h1></header>
    <div className="file-toolbar"><label className="search-field"><Icon name="search" /><input aria-label={t('fullTextSearch')} maxLength={200} value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} placeholder={t('fullTextSearch')} /></label>
      {!inbox && <select aria-label={t('type')} value={filter} onChange={event => { setFilter(event.target.value); setPage(1); }}><option value="all">{t('all')}</option>{(['material', 'note', 'excerpt'] as const).map(kind => <option key={kind} value={kind}>{t(CARD_KIND_LABEL[kind])}</option>)}{snapshot.catalog.capabilities?.includes('vault-library-v1') && <option value="deleted">{t('trash')}</option>}</select>}
      <button ref={importButton} aria-expanded={importOpen} disabled={clipSaving || !vaultId} onClick={() => { setImportOpen(!importOpen); setClipError(''); setClipNotice(''); }}>{t('importWebClip')}</button>
      {!inbox && <><button onClick={onCreate}><Icon name="plus" />{t('newCard')}</button><button onClick={() => setSpace(true)}>{t('storageSpace')}</button></>}</div>
    {importOpen && <form className="quick-note web-clip-import" onSubmit={event => { event.preventDefault(); void saveClip(); }}>
      {pastedClip ? <div className="web-clip-preview"><strong>{pastedClip.title}</strong>
        <small>{new URL(pastedClip.url).hostname} · {t(pastedClip.kind === 'link' ? 'webClipLink' : pastedClip.kind === 'excerpt' ? 'webClipExcerpt' : 'webClipText')}</small>
        <button type="button" disabled={clipSaving} onClick={() => { setPastedClip(null); setClipInput(''); setClipError(''); }}>{t('replaceWebClip')}</button>
      </div> : <textarea autoFocus rows={3} aria-label={t('webClipPaste')} placeholder={t('webClipPaste')} maxLength={WEB_CLIP_TEXT_LIMIT * 6 + 4096}
        value={clipInput} disabled={clipSaving} onChange={event => { setClipInput(event.target.value); setClipError(''); }} onPaste={event => {
          const input = event.clipboardData.getData('text/plain');
          if (!input.trimStart().startsWith(WEB_CLIP_PREFIX)) return;
          event.preventDefault();
          try { setPastedClip(webClipFromClipboard(input)); setClipError(''); }
          catch { setClipError(t('webClipInvalid')); }
        }} />}
      {clipError && <p role="alert" className="error-notice">{clipError}</p>}
      <button type="submit" className="primary" disabled={clipSaving || (!pastedClip && !clipInput.trim())}>{t(clipSaving ? 'processing' : 'saveWebClip')}</button>
    </form>}
    {clipNotice && <div className="library-operation"><p role="status">{clipNotice}</p>{!inbox && onInbox && <button onClick={onInbox}>{t('openInbox')}</button>}</div>}
    {!inbox && <details className="card-library-tools"><summary>{t('offlineReady')} {ready} / {jobs.length}</summary><div className="library-offline-toolbar"><p>{result && `${t('searchCoverage')} ${result.covered} / ${result.total}`}<small>{t('searchCoverageHint')}</small></p>
      <button disabled={busy || !vaultId} onClick={() => void act(() => store.pinOffline(vaultId))}>{t('downloadDocuments')}</button></div></details>}
    {error && <p className="error-notice" role="alert">{error}</p>}
    {bookJob && <div className="library-operation"><p role="status">{t('indexingBook')} · {bookJob.count}<small>{bookJob.title}</small></p><button onClick={() => indexing.current?.abort()}>{t('stopIndexing')}</button></div>}
    {(snapshot.moves ?? []).filter(move => move.vaultId === vaultId).map(move => <div className="library-operation" key={move.id}>
      <p role="status">{move.status === 'conflict' ? t('moveConflict') : t('movePending')}<small>{displayTitle(move.file)} → {move.to.slice(move.to.lastIndexOf('/') + 1)}</small></p>
      {move.status === 'conflict' && <button disabled={busy} onClick={() => void act(() => store.retryMove(vaultId, move.id))}>{t('retryMove')}</button>}
      <button disabled={busy} onClick={() => void act(() => store.cancelMove(vaultId, move.id))}>{t('cancelMove')}</button>
    </div>)}
    <div className="file-count" role="status">{searching && query ? t('processing') : tf('boardCount', { n: filtered.length })}{result?.more && query ? ` · ${t('narrowSearch')}` : ''}</div>
    {filtered.slice((current - 1) * 60, current * 60).map(({ file, title, kind, entry }) => {
      const job = jobs.find(item => file.documentId ? item.documentId === file.documentId : item.path === file.path);
      const status = job?.status === 'ready' && job.hash !== file.hash ? 'pending' : job?.status;
      const book = snapshot.bookIndexes?.[`${vaultId}:${file.hash}`], match = result?.hits.find(hit => hit.file.path === file.path);
      const isFlatManagedCard = file.path.startsWith(CARDS_ROOT) && !isNestedCardPath(file.path) && metadataOf(file).type === 'card';
      return <div className="object-row library-file" key={file.path}>
        <button className="document-row row-main knowledge-card-open" onClick={() => onOpen(file, query ? match?.location : undefined)}><Icon name={entry?.domain ? 'link' : kind === 'excerpt' ? 'quote' : kind === 'material' ? 'book' : 'note'} /><span className="row-main"><strong>{title}</strong><small className="card-row-meta">{[!inbox && kind && t(CARD_KIND_LABEL[kind]), entry?.domain, entry?.kind === 'link' ? t('webClipLink') : entry?.kind === 'excerpt' ? t('webClipExcerpt') : null, inbox && entry && entry.timestamp > 0 && Number.isFinite(entry.timestamp) && new Date(entry.timestamp).toLocaleDateString()].filter(Boolean).join(' · ')}</small>{job && <small role="status">{status === 'ready' ? t('availableOffline') : status === 'error' ? t('downloadPaused') : t('downloadPending')}</small>}{(snippets.get(file.path) || file.excerpt) && <CardSummary excerpt={snippets.get(file.path) ?? file.excerpt} title={title} inline />}</span></button>
        {!file.deleted && <details className="file-actions"><summary aria-label={`${t('moreActions')} · ${title}`}><Icon name="more" /></summary><div className="offline-actions">
          {!!boards.length && onPlace && <button onClick={() => setPlacing(file)}>{t('addToBoard')}</button>}
          {/\.(pdf|epub)$/i.test(file.path) && (book?.complete ? <small>{book.bytes ? t('bookIndexed') : t('bookNoText')}</small> : <button disabled={!!bookJob || file.size > VAULT_FILE_MAX_BYTES} onClick={() => void extract(file)}>{book?.count ? t('resumeIndexing') : t('indexBook')}</button>)}
          <button disabled={busy} onClick={() => void act(() => job && status !== 'error' ? store.cancelOffline(vaultId, job.path) : store.pinOffline(vaultId, file.path))}>{job && status !== 'error' ? t('unpinOffline') : status === 'error' ? t('retry') : t('keepOffline')}</button>
          {!isFlatManagedCard && file.revision > 0 && snapshot.catalog.capabilities?.includes('vault-library-v1') && <button disabled={busy} onClick={() => setMoving(file)}>{t('moveDocument')}</button>}
          {file.revision > 0 && snapshot.catalog.capabilities?.includes('vault-library-v1') && <button disabled={busy} onClick={() => setDeleting(file)}>{t('moveToTrash')}</button>}</div></details>}
      </div>;
    })}
    {!filtered.length && !searching && <p className="empty">{t(snapshot.loading ? 'loading' : query ? 'noSearchResult' : inbox ? 'inboxEmpty' : 'empty')}</p>}
    {pages > 1 && <div className="pagination"><button aria-label={t('previousPage')} disabled={current <= 1} onClick={() => setPage(current - 1)}>←</button><span>{current} / {pages}</span><button aria-label={t('nextPage')} disabled={current >= pages} onClick={() => setPage(current + 1)}>→</button></div>}
    {moving && <MoveDocument store={store} vaultId={vaultId} file={moving} onClose={() => setMoving(null)} />}
    {deleting && <DeleteFileDialog name={displayTitle(deleting)} deleteFile={async () => {
      const current = store.getSnapshot();
      if (!deleting.revision || current.pending.some(edit => edit.vaultId === vaultId && edit.path === deleting.path)) {
        throw Object.assign(new Error('DOCUMENT_SYNC_REQUIRED'), { status: 423 });
      }
      try { await store.deleteFile(vaultId, deleting.path, deleting.revision); }
      catch (failure) {
        const status = (failure as { status?: number })?.status;
        if (status === 409 || status === 404) void store.refresh().catch(() => {});
        throw failure;
      }
    }} onClose={() => setDeleting(null)} />}
    {placing && onPlace && <BoardPicker boards={boards} close={() => setPlacing(null)} place={board => { setPlacing(null); onPlace(placing, board); }} />}
    {space && <LibrarySpace store={store} onClose={() => setSpace(false)} />}
  </section>;
}

function BoardPicker({ boards, close, place }: { boards: VaultSummary[]; close(): void; place(board: VaultSummary): void }) {
  const dialog = useModalDialog(async () => close());
  return <div className="modal-backdrop modal-scrim"><section ref={dialog} className="composer modal library-tool" role="dialog" aria-modal="true" aria-labelledby="board-picker-heading">
    <h2 id="board-picker-heading">{t('addToBoard')}</h2>
    <div className="card-board-picker">{boards.map(board => <button key={board.path} onClick={() => place(board)}><Icon name="board" />{displayTitle(board)}</button>)}</div>
    <footer><button onClick={close}>{t('cancel')}</button></footer>
  </section></div>;
}
