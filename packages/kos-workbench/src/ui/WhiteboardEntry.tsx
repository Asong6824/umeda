import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { VaultSummary } from '@umeda/device-link';
import { displayTitle } from '../documents';
import { t } from '../messages';
import { Icon } from './Icons';

type RenameError = 'renameBoardInvalid' | 'renameBoardNeedsSync' | 'renameBoardChanged' | 'renameBoardFailed';

/** One sidebar row: open the board, or manage it without selecting it first. */
export function WhiteboardEntry({ file, active, canManage, portalTarget, open, rename, remove }: {
  file: VaultSummary;
  active: boolean;
  canManage: boolean;
  portalTarget: HTMLElement | null;
  open(): void;
  rename(title: string): Promise<VaultSummary>;
  remove(): void;
}) {
  const row = useRef<HTMLDivElement>(null), main = useRef<HTMLButtonElement>(null), trigger = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null), renameForm = useRef<HTMLFormElement>(null);
  const [menuOpen, setMenuOpen] = useState(false), [renaming, setRenaming] = useState(false), [title, setTitle] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<RenameError | ''>('');
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const [compact, setCompact] = useState(() => typeof window !== 'undefined' && window.matchMedia?.('(max-width: 900px)').matches === true);
  const menuId = useId();

  useEffect(() => {
    const media = window.matchMedia?.('(max-width: 900px)');
    if (!media) return;
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const away = (event: PointerEvent) => {
      if (!row.current?.contains(event.target as globalThis.Node) && !menu.current?.contains(event.target as globalThis.Node)) setMenuOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setMenuOpen(false);
      requestAnimationFrame(() => trigger.current?.focus());
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', escape); };
  }, [menuOpen]);

  useLayoutEffect(() => {
    if (!menuOpen) return;
    const place = () => {
      const anchor = trigger.current?.getBoundingClientRect(), panel = menu.current?.getBoundingClientRect();
      if (!anchor || !panel) return;
      const margin = 8, gap = 6;
      const below = anchor.bottom + gap, above = anchor.top - panel.height - gap;
      const top = below + panel.height <= window.innerHeight - margin ? below : Math.max(margin, above);
      const left = Math.min(Math.max(margin, anchor.right - panel.width), window.innerWidth - panel.width - margin);
      setPosition({ top, left });
    };
    place();
    menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [menuOpen, portalTarget]);

  const beginRename = () => {
    setMenuOpen(false); setError(''); setTitle(displayTitle(file)); setRenaming(true);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.select(); });
  };
  const cancelRename = () => {
    if (busy) return;
    setRenaming(false); setError('');
    requestAnimationFrame(() => trigger.current?.focus());
  };
  const submitRename = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!title.trim() || title.trim() === displayTitle(file)) { cancelRename(); return; }
    setBusy(true); setError('');
    try { await rename(title); }
    catch (failure) {
      const status = (failure as { status?: number })?.status;
      setError((failure as Error)?.message === 'WHITEBOARD_NAME_INVALID' ? 'renameBoardInvalid' : status === 423 ? 'renameBoardNeedsSync' : status === 409 || status === 404 ? 'renameBoardChanged' : 'renameBoardFailed');
      requestAnimationFrame(() => input.current?.focus());
      return;
    } finally { setBusy(false); }
    setRenaming(false);
    requestAnimationFrame(() => main.current?.focus());
  };
  const menuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = [...(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'ArrowDown' ? (index + 1) % items.length : event.key === 'ArrowUp' ? (index - 1 + items.length) % items.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : -1;
    if (next >= 0) { event.preventDefault(); items[next].focus(); }
    else if (event.key === 'Tab') setMenuOpen(false);
  };

  return <div ref={row} className="whiteboard-entry" data-active={active || undefined} data-renaming={renaming || undefined} data-compact={compact || undefined}>
    {renaming ? <form ref={renameForm} className="whiteboard-rename" data-compact={compact || undefined} role={compact ? 'dialog' : undefined} aria-modal={compact ? true : undefined} aria-label={compact ? t('renameBoard') : undefined}
      onSubmit={event => void submitRename(event)} onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); cancelRename(); }
      else if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault();
      else if (compact && event.key === 'Tab') {
        const controls = [...(renameForm.current?.querySelectorAll<HTMLElement>('input:not(:disabled),button:not(:disabled)') ?? [])];
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    }}>
      <input ref={input} aria-label={t('boardTitle')} value={title} maxLength={80} disabled={busy} aria-invalid={!!error} aria-describedby={error ? menuId + '-error' : undefined} onChange={event => setTitle(event.target.value)} />
      <div className="whiteboard-rename-actions">
        <button type="button" disabled={busy} onClick={cancelRename}>{t('cancel')}</button>
        <button type="submit" className="primary" disabled={busy || !title.trim()}>{busy ? t('processing') : t('saveBoardName')}</button>
      </div>
      {error && <p id={menuId + '-error'} role="alert">{t(error)}</p>}
    </form> : <button ref={main} aria-current={active ? 'page' : undefined} title={displayTitle(file)} onClick={open}><span>{displayTitle(file)}</span>{file.path.includes('.sync-conflict-') && <span className="conflict-badge">{t('conflictCopy')}</span>}</button>}
    {canManage && !renaming && <div className="whiteboard-actions">
      <button ref={trigger} type="button" className="whiteboard-actions-trigger" aria-label={t('boardActions')} aria-haspopup="menu" aria-expanded={menuOpen} aria-controls={menuOpen ? menuId : undefined}
        onClick={() => setMenuOpen(value => !value)} onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); setMenuOpen(true); } }}><Icon name="more" width={16} height={16} /></button>
    </div>}
    {menuOpen && portalTarget && createPortal(<div ref={menu} id={menuId} className="whiteboard-actions-menu" role="menu" aria-label={t('boardActions')} style={position} onKeyDown={menuKeyDown}>
      <button type="button" role="menuitem" onClick={beginRename}><Icon name="edit" />{t('renameBoard')}</button>
      <button type="button" role="menuitem" className="danger" onClick={() => { setMenuOpen(false); remove(); }}><Icon name="trash" />{t('deleteBoard')}</button>
    </div>, portalTarget)}
  </div>;
}
