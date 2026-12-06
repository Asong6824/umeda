import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { BookshelfClassification, ShelfEdit } from '../bookshelf/state';
import { uniqueId } from '../library/ports';
import { t, tf } from '../messages';
import { Icon } from './Icons';

/** A protected membership draft. Creating a Tab is a separate, explicit library edit. */
export function BookCategoryEditor({ bookId, title, opener, classification, edit, readAgain, close }: {
  bookId: string; title: string; opener: HTMLElement | null; classification: BookshelfClassification;
  edit(value: ShelfEdit): Promise<BookshelfClassification>;
  readAgain(): Promise<BookshelfClassification>;
  close(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), panel = useRef<HTMLFormElement>(null);
  const baseline = useRef(classification.memberships[bookId] ?? []);
  const [draft, setDraft] = useState(baseline.current), [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false), [name, setName] = useState('');
  const [busy, setBusy] = useState<'create' | 'save' | 'read' | null>(null);
  const [error, setError] = useState(''), [uncertain, setUncertain] = useState(false), [info, setInfo] = useState('');
  const pendingCreate = useRef<{ id: string; name: string } | null>(null), pendingSave = useRef<ShelfEdit & { action: 'classify' } | null>(null);
  const locked = useRef(false), composing = useRef(false), nameInput = useRef<HTMLInputElement>(null), newButton = useRef<HTMLButtonElement>(null);
  const wasCreating = useRef(false);
  const id = useId(), ready = !classification.unavailableVaultIds.length;
  const existing = new Set(classification.tabs.map(item => item.id));
  const selected = draft.filter(item => existing.has(item)), original = baseline.current.filter(item => existing.has(item));
  const add = selected.filter(item => !original.includes(item)), remove = original.filter(item => !selected.includes(item));
  const changed = !!(add.length || remove.length);
  const visible = classification.tabs.filter(item => item.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const dismiss = () => { if (locked.current || composing.current) return; dialog.current?.close(); close(); };

  // Native top-layer dialog retains the shared theme ancestry, protects the unsaved
  // draft and supplies focus trapping/restoration without a portal or UI dependency.
  useLayoutEffect(() => {
    const layer = dialog.current!, pane = panel.current!;
    layer.showModal();
    const place = () => {
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? window.innerWidth, height = viewport?.height ?? window.innerHeight;
      layer.style.setProperty('--category-viewport-height', `${height}px`);
      if (window.innerWidth <= 650) {
        pane.style.left = `${left}px`; pane.style.top = 'auto';
        pane.style.bottom = `${Math.max(0, window.innerHeight - top - height)}px`;
        pane.style.width = `${width}px`; return;
      }
      pane.style.width = `${Math.min(360, width - 24)}px`; pane.style.bottom = 'auto';
      const anchor = opener?.getBoundingClientRect(), rect = pane.getBoundingClientRect();
      const x = Math.max(left + 12, Math.min(anchor?.left ?? left + 12, left + width - rect.width - 12));
      const below = (anchor?.bottom ?? top + 12) + 8;
      const y = below + rect.height <= top + height - 12 ? below : (anchor?.top ?? top + height) - rect.height - 8;
      pane.style.left = `${x}px`; pane.style.top = `${Math.max(top + 12, Math.min(y, top + height - rect.height - 12))}px`;
    };
    place();
    const observer = new ResizeObserver(place); observer.observe(pane);
    window.addEventListener('resize', place); window.visualViewport?.addEventListener('resize', place); window.visualViewport?.addEventListener('scroll', place);
    return () => { observer.disconnect(); window.removeEventListener('resize', place); window.visualViewport?.removeEventListener('resize', place); window.visualViewport?.removeEventListener('scroll', place); layer.close(); };
  }, [opener]);
  useLayoutEffect(() => {
    if (creating) nameInput.current?.focus(); else if (wasCreating.current) newButton.current?.focus();
    wasCreating.current = creating;
  }, [creating]);

  const acceptCreated = (value: BookshelfClassification, pending: { id: string; name: string }) => {
    const created = value.tabs.find(item => item.id === pending.id);
    if (!created) return false;
    setDraft(current => current.includes(created.id) ? current : [...current, created.id]);
    setQuery(''); setName(''); setCreating(false); pendingCreate.current = null;
    setInfo(tf('shelfCategoryCreatedForBook', { name: created.name })); return true;
  };
  const create = async () => {
    if (locked.current || uncertain || !ready || !name.trim() || composing.current) return;
    const pending = pendingCreate.current?.name === name.trim() ? pendingCreate.current : { id: uniqueId(), name: name.trim() };
    pendingCreate.current = pending; locked.current = true; setBusy('create'); setError('');
    try { acceptCreated(await edit({ action: 'create', ...pending }), pending); }
    catch (failure) {
      const code = failure instanceof Error ? failure.message : '';
      if (code === 'BOOKSHELF_TAB_EXISTS' || code === 'INVALID_BOOKSHELF_TAB') {
        pendingCreate.current = null; setError(t(code === 'BOOKSHELF_TAB_EXISTS' ? 'shelfCategoryExists' : 'shelfCategoryInvalid'));
      } else { setUncertain(true); setError(t('shelfCategorySaveError')); }
    } finally { locked.current = false; setBusy(null); }
  };
  const save = async () => {
    if (locked.current || uncertain || !ready || !changed || composing.current) return;
    const command = { action: 'classify' as const, bookId, add, remove };
    pendingSave.current = command; locked.current = true; setBusy('save'); setError('');
    try { await edit(command); dialog.current?.close(); close(); }
    catch { setUncertain(true); setError(t('shelfCategorySaveError')); }
    finally { locked.current = false; setBusy(null); }
  };
  const reload = async () => {
    if (locked.current) return;
    locked.current = true; setBusy('read');
    try {
      const value = await readAgain();
      if (value.unavailableVaultIds.length) { setError(t('shelfCategoryReadError')); return; }
      if (pendingCreate.current) acceptCreated(value, pendingCreate.current);
      const command = pendingSave.current, memberships = value.memberships[bookId] ?? [];
      if (command && command.add.every(item => memberships.includes(item)) && command.remove.every(item => !memberships.includes(item))) { dialog.current?.close(); close(); return; }
      pendingSave.current = null; setUncertain(false); setError('');
    } catch { setError(t('shelfCategoryReadError')); }
    finally { locked.current = false; setBusy(null); }
  };

  return <dialog ref={dialog} className="bookshelf-category-layer" aria-labelledby={`${id}-title`} aria-describedby={`${id}-book`}
    onCancel={event => { event.preventDefault(); dismiss(); }}>
    <form ref={panel} className="bookshelf-category-editor" aria-busy={!!busy} onSubmit={event => { event.preventDefault(); void save(); }}
      onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
      onKeyDown={event => { if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) event.preventDefault(); }}>
      <header><h2 id={`${id}-title`}>{t('shelfClassifyBook')}</h2><p id={`${id}-book`} title={title}>{title}</p></header>
      <div className="bookshelf-category-body">
      <div className="bookshelf-category-selection"><span>{t('shelfMultipleCategories')}</span><span role="status">{tf('shelfSelectedCategories', { n: selected.length })}</span></div>
      {classification.tabs.length > 5 && <label className="bookshelf-category-search"><Icon name="search" /><input autoFocus aria-label={t('shelfSearchCategories')} placeholder={t('shelfSearchCategories')} value={query} maxLength={80} disabled={!!busy} onChange={event => setQuery(event.target.value)} /></label>}
      <div className="bookshelf-category-options" role="group" aria-label={t('shelfCategories')} aria-disabled={!!busy || !ready || uncertain}>
        {visible.length ? visible.map(item => <label key={item.id}><input type="checkbox" disabled={!!busy || !ready || uncertain} checked={draft.includes(item.id)} onChange={event => setDraft(current => event.target.checked ? [...current, item.id] : current.filter(value => value !== item.id))} /><span>{item.name}</span></label>) : <p>{t(classification.tabs.length ? 'noSearchResult' : 'shelfNoCategories')}</p>}
      </div>
      <div className="bookshelf-category-create">
        <button ref={newButton} type="button" className="bookshelf-category-new" disabled={!!busy || !ready || uncertain} aria-expanded={creating} onClick={() => { setCreating(current => !current); setError(''); }}><Icon name="plus" />{t('shelfNewCategory')}</button>
        {creating && <div className="bookshelf-category-create-form"><label htmlFor={`${id}-name`}>{t('shelfCategoryName')}</label><div><input id={`${id}-name`} ref={nameInput} value={name} maxLength={80} placeholder={t('shelfCategoryExample')} disabled={!!busy || uncertain} aria-describedby={`${id}-scope`} onChange={event => { setName(event.target.value); setError(''); }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); if (!event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) void create(); } }} /><button type="button" disabled={!!busy || uncertain || !name.trim()} aria-busy={busy === 'create'} onClick={() => void create()}>{t('shelfCreateCategory')}</button></div><p id={`${id}-scope`}>{t('shelfNewCategoryScope')}</p></div>}
      </div>
      {info && <p className="bookshelf-category-info" role="status">{info}</p>}
      {busy && <p className="bookshelf-category-info" role="status">{t('processing')}</p>}
      {(error || !ready) && <div className="bookshelf-category-local-error" role="alert"><p>{error || t('shelfCategoryReadError')}</p>{(uncertain || !ready) && <button type="button" disabled={!!busy} aria-busy={busy === 'read'} onClick={() => void reload()}>{t('retry')}</button>}</div>}
      </div>
      <footer><button type="submit" className="bookshelf-category-save" aria-busy={busy === 'save'} disabled={!!busy || !ready || uncertain || !changed}>{t('save')}</button><button type="button" disabled={!!busy} onClick={dismiss}>{t('cancel')}</button></footer>
    </form>
  </dialog>;
}
