import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isVaultPath, type VaultSummary } from '@umeda/device-link';
import type { LibraryModel, StorageReport } from '../library/model';
import { displayTitle } from '../documents';
import { isLegacyNumberedPath, isNestedCardPath, isSystemPath } from '../library/paths';
import { t, tf } from '../messages';
import { formatBytes } from './formatBytes';
import { useModalDialog } from './useModalDialog';

export function DeleteFileDialog({ name, hint, deleteFile, onClose }: { name: string; hint?: string; deleteFile(): Promise<void>; onClose(): void }) {
  const id = useId(), dialog = useRef<HTMLDialogElement>(null), cancel = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState<'deleteFileNeedsSync' | 'deleteFileChanged' | 'deleteFileFailed' | ''>('');
  const deleting = useRef(false);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    cancel.current?.focus();
    return () => element.close();
  }, []);
  const close = () => {
    if (deleting.current) return;
    dialog.current?.close();
    onClose();
  };
  const submit = async () => {
    if (deleting.current) return;
    deleting.current = true;
    setBusy(true); setError('');
    try { await deleteFile(); }
    catch (error) {
      const status = (error as { status?: number })?.status;
      setError(status === 423 ? 'deleteFileNeedsSync' : status === 409 || status === 404 ? 'deleteFileChanged' : 'deleteFileFailed');
      requestAnimationFrame(() => cancel.current?.focus());
      return;
    } finally { deleting.current = false; setBusy(false); }
    close();
  };
  return <dialog ref={dialog} className="modal board-delete-dialog" role="alertdialog" aria-labelledby={id + '-title'} aria-describedby={id + '-hint'} onCancel={event => { event.preventDefault(); close(); }}>
    <h2 id={id + '-title'}>{tf('deleteFileTitle', { name })}</h2>
    <p id={id + '-hint'}>{hint ?? t('deleteFileHint')}</p>
    {busy && <p role="status">{t('deletingFile')}</p>}
    {error && <p role="alert">{t(error)}</p>}
    <footer>
      <button ref={cancel} type="button" disabled={busy} onClick={close}>{t('cancel')}</button>
      <button type="button" className="board-delete-confirm" disabled={busy || error === 'deleteFileChanged' || error === 'deleteFileNeedsSync'} onClick={() => void submit()}>{t('moveToTrash')}</button>
    </footer>
  </dialog>;
}

export function DeleteWhiteboard({ name, deleteBoard, onClose }: { name: string; deleteBoard(): Promise<void>; onClose(): void }) {
  const id = useId(), dialog = useRef<HTMLDialogElement>(null), cancel = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState<'deleteBoardNeedsSync' | 'deleteBoardChanged' | 'deleteBoardFailed' | ''>('');
  const deleting = useRef(false);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    cancel.current?.focus();
    return () => element.close();
  }, []);
  const close = () => {
    if (deleting.current) return;
    dialog.current?.close();
    onClose();
  };
  const submit = async () => {
    if (deleting.current) return;
    deleting.current = true;
    setBusy(true); setError('');
    try { await deleteBoard(); }
    catch (error) {
      const status = (error as { status?: number })?.status;
      setError(status === 423 ? 'deleteBoardNeedsSync' : status === 409 || status === 404 ? 'deleteBoardChanged' : 'deleteBoardFailed');
      requestAnimationFrame(() => cancel.current?.focus());
      return;
    } finally { deleting.current = false; setBusy(false); }
    close();
  };
  return <dialog ref={dialog} className="modal board-delete-dialog" role="alertdialog" aria-labelledby={id + '-title'} aria-describedby={id + '-hint'} onCancel={event => { event.preventDefault(); close(); }}>
    <h2 id={id + '-title'}>{tf('deleteBoardTitle', { name })}</h2>
    <p id={id + '-hint'}>{t('deleteBoardHint')}</p>
    {busy && <p role="status">{t('deletingBoard')}</p>}
    {error && <p role="alert">{t(error)}</p>}
    <footer>
      <button ref={cancel} type="button" disabled={busy} onClick={close}>{t('cancel')}</button>
      <button type="button" className="board-delete-confirm" disabled={busy || error === 'deleteBoardChanged' || error === 'deleteBoardNeedsSync'} onClick={() => void submit()}>{t('deleteBoard')}</button>
    </footer>
  </dialog>;
}

/** Folders that already hold owner content, excluding system, legacy numbered, and nested card folders. */
function foldersOf(files: VaultSummary[], current: string) {
  const folders = new Set<string>(current ? [current] : []);
  for (const file of files) {
    if (file.deleted || isSystemPath(file.path)) continue;
    const parts = file.path.split('/').slice(0, -1);
    for (let depth = 1; depth <= parts.length; depth++) {
      const candidate = parts.slice(0, depth).join('/');
      if (isLegacyNumberedPath(`${candidate}/`) || isNestedCardPath(`${candidate}/`)) continue;
      folders.add(candidate);
    }
  }
  return [...folders].sort((a, b) => a.localeCompare(b));
}

export function MoveDocument({ store, vaultId, file, onClose }: { store: LibraryModel; vaultId: string; file: VaultSummary; onClose(): void }) {
  const current = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
  const original = file.path.slice(file.path.lastIndexOf('/') + 1), extension = /\.[^.]+$/.exec(original)?.[0] ?? '';
  const folders = useMemo(() => foldersOf(store.files(vaultId), current), [store, vaultId, current]);
  const [folder, setFolder] = useState(current), [name, setName] = useState(original), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const saving = useRef(false), input = useRef<HTMLInputElement>(null);
  const close = async () => { if (!saving.current) onClose(); };
  const dialog = useModalDialog(close);
  // A rename never silently changes the format: a name typed without an extension keeps the original one.
  const destination = () => {
    const trimmed = name.trim();
    const base = extension && !/\.[^./]+$/.test(trimmed) ? trimmed + extension : trimmed;
    return folder ? `${folder}/${base}` : base;
  };
  const submit = async () => {
    if (saving.current) return;
    const to = destination();
    const targetFolderChanged = folder !== current;
    if (
      name.includes('/')
      || !isVaultPath(to)
      || to === file.path
      || isSystemPath(to)
      || (targetFolderChanged && (isLegacyNumberedPath(to) || isNestedCardPath(to)))
    ) { setError(t('moveInvalidPath')); input.current?.focus(); return; }
    saving.current = true; setBusy(true); setError('');
    try { await store.move(vaultId, file.path, to, file.revision); onClose(); }
    catch (error) { setError((error as { status?: number }).status === 409 ? t('moveChanged') : t('moveFailed')); }
    finally { saving.current = false; setBusy(false); }
  };
  return <div className="modal-backdrop modal-scrim"><section ref={dialog} className="composer modal library-tool" role="dialog" aria-modal="true" aria-labelledby="move-heading">
    <h2 id="move-heading">{t('moveDocument')}</h2><p>{displayTitle(file)}</p>
    <form onSubmit={event => { event.preventDefault(); void submit(); }} aria-busy={busy}>
      <label htmlFor="move-folder">{t('destinationFolder')}</label>
      <select id="move-folder" value={folder} disabled={busy} onChange={event => setFolder(event.target.value)}>
        <option value="">{t('moveRootFolder')}</option>
        {folders.map(item => <option key={item} value={item}>{item}</option>)}
      </select>
      <label htmlFor="move-name">{t('destinationName')}</label><input ref={input} id="move-name" value={name} disabled={busy} onChange={event => setName(event.target.value)} aria-invalid={!!error} aria-describedby="move-help move-error" />
      <p id="move-help">{t('moveHint')}</p><p id="move-error" role="alert">{error}</p>
      <footer><button type="button" disabled={busy} onClick={() => void close()}>{t('close')}</button><button className="primary" disabled={busy} type="submit">{busy ? t('processing') : t('moveDocument')}</button></footer>
    </form>
  </section></div>;
}

export function LibrarySpace({ store, onClose }: { store: LibraryModel; onClose(): void }) {
  const [report, setReport] = useState<StorageReport | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(true), [retry, setRetry] = useState(0);
  const [cleaning, setCleaning] = useState(false), [confirmClean, setConfirmClean] = useState(false), [cleanStatus, setCleanStatus] = useState('');
  const dialog = useModalDialog(async () => { if (!cleaning) onClose(); });
  useEffect(() => {
    let alive = true; setBusy(true); setError('');
    void store.storageReport().then(value => { if (alive) setReport(value); }, () => { if (alive) setError(t('readError')); }).finally(() => { if (alive) setBusy(false); });
    return () => { alive = false; };
  }, [store, retry]);
  const runCleanup = async () => {
    if (cleaning) return;
    setCleaning(true); setError(''); setCleanStatus('');
    try {
      const result = await store.cleanupStorage();
      setConfirmClean(false);
      if (!result || result.removedObjects === 0) setCleanStatus(t('cleanupLocalCacheEmpty'));
      else setCleanStatus(tf('cleanupLocalCacheDone', { n: result.removedObjects, size: formatBytes(result.removedBytes) }));
      setRetry(value => value + 1);
    } catch {
      setError(t('saveError'));
    } finally {
      setCleaning(false);
    }
  };
  return <div className="modal-backdrop modal-scrim"><section ref={dialog} className="composer modal library-tool" role="dialog" aria-modal="true" aria-labelledby="space-heading">
    <h2 id="space-heading">{t('storageSpace')}</h2><p>{t('storageScope')}</p>
    {busy && <p role="status">{t('processing')}</p>}{error && <p role="alert">{error}</p>}
    {cleanStatus && <p role="status">{cleanStatus}</p>}
    {report && <dl>{(['cacheBytes', 'pinnedBytes', 'pendingBytes', 'cacheOnlyBytes'] as const).map(key => <div key={key}><dt>{t(key)}</dt><dd>{formatBytes(report[key])}</dd></div>)}</dl>}
    {!busy && !report && !error && <p>{t('storageUnavailable')}</p>}
    <p>{confirmClean ? t('cleanupLocalCacheHint') : t('storageRetention')}</p>
    <footer>
      {report && report.cacheOnlyBytes > 0 && (confirmClean
        ? <><button type="button" disabled={cleaning} onClick={() => setConfirmClean(false)}>{t('cancel')}</button><button type="button" className="primary" disabled={cleaning} onClick={() => void runCleanup()}>{t('cleanupLocalCacheConfirm')}</button></>
        : <button type="button" disabled={busy || cleaning} onClick={() => setConfirmClean(true)}>{t('cleanupLocalCache')}</button>)}
      <button disabled={busy || cleaning} onClick={() => setRetry(value => value + 1)}>{t('refresh')}</button>
      <button disabled={cleaning} onClick={onClose}>{t('close')}</button>
    </footer>
  </section></div>;
}
