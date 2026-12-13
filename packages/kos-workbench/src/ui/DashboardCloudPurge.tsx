import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { VaultPurgeResult } from '@cindy/device-link';
import type { LibraryModel } from '../library/model';
import { dashboardCopy, dashboardDateLocale } from '../dashboard/copy';
import { t } from '../messages';
import { formatBytes } from './formatBytes';

/** Days of history a release keeps by default; the user may widen it to everything. */
const KEEP_DAYS = 30;
const fill = (value: string, values: Record<string, string | number>) =>
  value.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ''));
type Failure = 'unsupported' | 'incomplete' | 'failed' | '';
const failureOf = (error: unknown): Failure => {
  const status = (error as { status?: number })?.status;
  // 404 is an older relay without the route; 409 is a relay that could not read every reference.
  return status === 404 ? 'unsupported' : status === 409 ? 'incomplete' : 'failed';
};

/**
 * Manual cloud content release. The dialog always previews the exact outcome of the current
 * selection first, and nothing is removed until the user confirms; no timer ever opens it.
 */
export function DashboardCloudPurge({ store, vaultId, locale, onReleased, onClose }: {
  store: LibraryModel;
  vaultId: string;
  locale: string;
  /** Called after content was actually removed, so the card can read the new footprint. */
  onReleased(): void;
  onClose(): void;
}) {
  const copy = dashboardCopy(locale), id = useId();
  const dialog = useRef<HTMLDialogElement>(null), cancel = useRef<HTMLButtonElement>(null);
  const [deletedDocuments, setDeletedDocuments] = useState(true), [historyVersions, setHistoryVersions] = useState(true);
  const [keepDays, setKeepDays] = useState<number | null>(KEEP_DAYS);
  const [preview, setPreview] = useState<VaultPurgeResult | null>(null);
  const [error, setError] = useState<Failure>(''), [busy, setBusy] = useState(false), [done, setDone] = useState<VaultPurgeResult | null>(null);
  const releasing = useRef(false);
  const number = new Intl.NumberFormat(dashboardDateLocale(locale));
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    cancel.current?.focus();
    return () => element.close();
  }, []);
  useEffect(() => {
    let alive = true;
    setPreview(null); setError('');
    if (!deletedDocuments && !historyVersions) return;
    void store.purgeCloud(vaultId, { dryRun: true, deletedDocuments, historyVersions, keepDays })
      .then(result => { if (alive) setPreview(result); })
      .catch(failure => { if (alive) setError(failureOf(failure)); });
    return () => { alive = false; };
  }, [store, vaultId, deletedDocuments, historyVersions, keepDays]);
  const close = () => {
    if (releasing.current) return;
    dialog.current?.close();
    onClose();
  };
  const submit = async () => {
    if (releasing.current) return;
    releasing.current = true;
    setBusy(true); setError('');
    try {
      const result = await store.purgeCloud(vaultId, { dryRun: false, deletedDocuments, historyVersions, keepDays });
      setDone(result);
      onReleased();
    } catch (failure) {
      releasing.current = false;
      setError(failureOf(failure));
      requestAnimationFrame(() => cancel.current?.focus());
      return;
    } finally { setBusy(false); }
  };
  const selected = deletedDocuments || historyVersions;
  return <dialog ref={dialog} className="modal cloud-purge-dialog" aria-labelledby={`${id}-title`} aria-describedby={`${id}-hint`}
    onCancel={event => { event.preventDefault(); close(); }}>
    <h2 id={`${id}-title`}>{copy.purgeTitle}</h2>
    <p id={`${id}-hint`}>{copy.purgeHint}</p>
    {done ? <p role="status">{fill(copy.purgeDone, { size: formatBytes(done.bytes) })}</p> : <>
      <label><input type="checkbox" checked={deletedDocuments} onChange={event => setDeletedDocuments(event.target.checked)} />{copy.purgeDeleted}</label>
      <label><input type="checkbox" checked={historyVersions} onChange={event => setHistoryVersions(event.target.checked)} />{copy.purgeHistory}</label>
      <label>{copy.purgeKeep}
        <select value={keepDays === null ? 'all' : String(keepDays)} onChange={event => setKeepDays(event.target.value === 'all' ? null : Number(event.target.value))}>
          <option value={String(KEEP_DAYS)}>{copy.purgeKeep30}</option>
          <option value="all">{copy.purgeKeepAll}</option>
        </select>
      </label>
      {!selected && <p role="status">{copy.purgeNothing}</p>}
      {preview && preview.objects > 0 && <p role="status">{fill(copy.purgePreview, { size: formatBytes(preview.bytes), n: number.format(preview.objects) })}</p>}
      {preview && preview.objects === 0 && <p role="status">{copy.purgeNothing}</p>}
      {preview && preview.records > 0 && <p>{fill(copy.purgeRecords, { n: number.format(preview.records) })}</p>}
      {preview && preview.kept - preview.undated > 0 && <p>{fill(copy.purgeRecent, { n: number.format(preview.kept - preview.undated) })}</p>}
      {preview && preview.undated > 0 && <p>{fill(copy.purgeUndated, { n: number.format(preview.undated) })}</p>}
      {busy && <p role="status">{t('processing')}</p>}
    </>}
    {error && <p role="alert">{error === 'unsupported' ? copy.purgeUnsupported : error === 'incomplete' ? copy.purgeIncomplete : copy.purgeFailed}</p>}
    <footer>
      <button ref={cancel} type="button" disabled={busy} onClick={close}>{done ? t('close') : copy.purgeCancel}</button>
      {!done && <button type="button" className="cloud-purge-confirm" disabled={busy || !preview || preview.objects === 0} onClick={() => void submit()}>{copy.purgeConfirm}</button>}
    </footer>
  </dialog>;
}
