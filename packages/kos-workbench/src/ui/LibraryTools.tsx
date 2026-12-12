import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { isVaultPath, type VaultSummary } from '@cindy/device-link';
import type { LibraryModel, StorageReport } from '../library/model';
import { t, tf } from '../messages';
import { useModalDialog } from './useModalDialog';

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

export function MoveDocument({ store, vaultId, file, onClose }: { store: LibraryModel; vaultId: string; file: VaultSummary; onClose(): void }) {
  const [path, setPath] = useState(file.path), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const saving = useRef(false), input = useRef<HTMLInputElement>(null);
  const close = async () => { if (!saving.current) onClose(); };
  const dialog = useModalDialog(close);
  const submit = async () => {
    if (saving.current) return;
    if (!isVaultPath(path) || path === file.path) { setError(t('moveInvalidPath')); input.current?.focus(); return; }
    saving.current = true; setBusy(true); setError('');
    try { await store.move(vaultId, file.path, path, file.revision); onClose(); }
    catch (error) { setError((error as { status?: number }).status === 409 ? t('moveChanged') : t('moveFailed')); }
    finally { saving.current = false; setBusy(false); }
  };
  return <div className="modal-backdrop modal-scrim"><section ref={dialog} className="composer modal library-tool" role="dialog" aria-modal="true" aria-labelledby="move-heading">
    <h2 id="move-heading">{t('moveDocument')}</h2><p>{file.path}</p>
    <form onSubmit={event => { event.preventDefault(); void submit(); }} aria-busy={busy}>
      <label htmlFor="move-path">{t('destinationPath')}</label><input ref={input} id="move-path" value={path} disabled={busy} onChange={event => setPath(event.target.value)} aria-invalid={!!error} aria-describedby="move-help move-error" />
      <p id="move-help">{t('moveHint')}</p><p id="move-error" role="alert">{error}</p>
      <footer><button type="button" disabled={busy} onClick={() => void close()}>{t('close')}</button><button className="primary" disabled={busy} type="submit">{busy ? t('processing') : t('moveDocument')}</button></footer>
    </form>
  </section></div>;
}

const size = (bytes: number) => `${(bytes / (1024 * 1024)).toLocaleString(undefined, { maximumFractionDigits: 2 })} MiB`;
export function LibrarySpace({ store, onClose }: { store: LibraryModel; onClose(): void }) {
  const [report, setReport] = useState<StorageReport | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(true), [retry, setRetry] = useState(0);
  const dialog = useModalDialog(async () => onClose());
  useEffect(() => {
    let alive = true; setBusy(true); setError('');
    void store.storageReport().then(value => { if (alive) setReport(value); }, () => { if (alive) setError(t('readError')); }).finally(() => { if (alive) setBusy(false); });
    return () => { alive = false; };
  }, [store, retry]);
  return <div className="modal-backdrop modal-scrim"><section ref={dialog} className="composer modal library-tool" role="dialog" aria-modal="true" aria-labelledby="space-heading">
    <h2 id="space-heading">{t('storageSpace')}</h2><p>{t('storageScope')}</p>
    {busy && <p role="status">{t('processing')}</p>}{error && <p role="alert">{error}</p>}
    {report && <dl>{(['cacheBytes', 'pinnedBytes', 'pendingBytes', 'cacheOnlyBytes'] as const).map(key => <div key={key}><dt>{t(key)}</dt><dd>{size(report[key])}</dd></div>)}</dl>}
    {!busy && !report && !error && <p>{t('storageUnavailable')}</p>}<p>{t('storageRetention')}</p>
    <footer><button disabled={busy} onClick={() => setRetry(value => value + 1)}>{t('refresh')}</button><button onClick={onClose}>{t('close')}</button></footer>
  </section></div>;
}
