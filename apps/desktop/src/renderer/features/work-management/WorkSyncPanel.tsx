import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkSyncStatus, WorkConflict } from '@umeda/maker-shared/work-replication';
import { Button } from '@/components/ui/button';
import { useWorkOwner } from './client';

// Only load react-markdown + KaTeX when a user actually expands a sync conflict diff.
const WorkMarkdown = lazy(() =>
  import('./WorkMarkdown').then(m => ({ default: m.WorkMarkdown })),
);

export interface WorkSyncController {
  status: WorkSyncStatus | null;
  busy: boolean;
  error: boolean;
  details: Record<string, WorkConflict>;
  loadConflict(requestId: string): void;
  resolve(requestId: string, choice: 'local' | 'remote'): Promise<void>;
}

export function useWorkSync(version: number, enabled: boolean): WorkSyncController {
  const owner = useWorkOwner();
  const [status, setStatus] = useState<WorkSyncStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [details, setDetails] = useState<Record<string, WorkConflict>>({});
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (!enabled) { setStatus(null); return; }
    let live = true;
    const api = window.electronAPI?.workManagement;
    if (api?.syncStatus) {
      void api.syncStatus(owner).then(value => { if (live) setStatus(value); }).catch(() => { if (live) setError(true); });
    }
    return () => { live = false; };
  }, [enabled, version, refresh, owner.dataOwnerId, owner.ownerGeneration]);

  const loadConflict = useCallback((requestId: string) => {
    void window.electronAPI.workManagement.syncConflict?.(requestId, owner)
      .then(value => setDetails(current => ({ ...current, [requestId]: value })))
      .catch(() => setError(true));
  }, [owner]);

  const resolve = useCallback(async (id: string, choice: 'local' | 'remote') => {
    if (busy) return;
    setBusy(true); setError(false);
    try { await window.electronAPI.workManagement.resolveSync?.(id, choice, owner); setRefresh(v => v + 1); }
    catch { setError(true); }
    finally { setBusy(false); }
  }, [busy, owner]);

  return { status, busy, error, details, loadConflict, resolve };
}

/** Quiet inline sync caption placed in the header when healthy or draining queued local edits; avoids mounting a full-width banner on every autosave. */
export function WorkSyncInlineStatus({ sync }: { sync: WorkSyncController }) {
  const { t } = useTranslation();
  const { status, error } = sync;
  if (!status || status.conflicts.length > 0 || status.error || error) return null;
  const isQueued = status.queued > 0;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-12 text-[var(--text-secondary)]" aria-live="polite">
      <span
        className={isQueued ? 'h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--text-tertiary)]' : 'h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-success)]'}
        aria-hidden="true"
      />
      <span className="truncate tabular-nums">
        {isQueued
          ? t('umedaWork.sync.queued', { count: status.queued })
          : status.scope ? t('umedaWork.sync.saved') : t('umedaWork.sync.local')}
      </span>
    </span>
  );
}

/** Full-width banner rendered only when sync actually needs attention (conflicts or errors), never for transient queued autosaves. */
export function WorkSyncBanner({ sync }: { sync: WorkSyncController }) {
  const { t } = useTranslation();
  const { status, busy, error, details, loadConflict, resolve } = sync;
  if (!status && !error) return null;
  const needsBanner = error || Boolean(status && (status.conflicts.length > 0 || status.error));
  if (!needsBanner) return null;

  return (
    <div className="max-h-[40vh] shrink-0 overflow-y-auto border-b border-[var(--border-default)] px-5 py-2.5 text-sm text-[var(--text-secondary)]" aria-live="polite">
      {status?.error && <p className="mb-2">{t('umedaWork.sync.paused')}</p>}
      {status && (
        <p>
          {status.conflicts.length
            ? t('umedaWork.sync.conflicts', { count: status.conflicts.length })
            : status.queued
              ? t('umedaWork.sync.queued', { count: status.queued })
              : status.scope ? t('umedaWork.sync.saved') : t('umedaWork.sync.local')}
        </p>
      )}
      {status?.conflicts.map(conflict => (
        <details
          key={conflict.request_id}
          className="mt-3"
          onToggle={event => { if (event.currentTarget.open) loadConflict(conflict.request_id); }}
        >
          <summary className="cursor-pointer py-2 text-[var(--text-primary)]">
            <span>{conflict.summary}</span>
            {conflict.error ? (
              <span className="ml-2 rounded bg-[var(--surface-chip)] px-1.5 py-0.5 font-mono text-11 text-[var(--text-tertiary)]">
                {conflict.error}
              </span>
            ) : null}
          </summary>
          <p className="my-2">{t('umedaWork.sync.explanation')}</p>
          <div className="my-2.5 flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void resolve(conflict.request_id, 'local')}>{t('umedaWork.sync.keepLocal')}</Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void resolve(conflict.request_id, 'remote')}>{t('umedaWork.sync.useRemote')}</Button>
          </div>
          <div className="grid gap-4 pb-2 md:grid-cols-2">
            {(['local', 'remote'] as const).map(side => (
              <div key={side} className="min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3">
                <h3 className="mb-2 text-13 font-medium text-[var(--text-primary)]">{t(`umedaWork.sync.${side}Version`)}</h3>
                <div className="max-h-48 overflow-y-auto pr-1">
                  {(details[conflict.request_id]?.[side] ?? []).map(value => {
                    const isTrashed = typeof value.deleted_at === 'number' && Number.isFinite(value.deleted_at);
                    return (
                      <section key={value.id} className="mb-3 last:mb-0">
                        <p className="mb-1.5 flex flex-wrap items-center gap-1.5 text-13 text-[var(--text-primary)]">
                          <span className={isTrashed ? 'line-through text-[var(--text-tertiary)]' : 'font-medium'}>{value.title}</span>
                          <span className="text-[var(--text-secondary)]">· {t(`umedaWork.state.${value.status}`)}{value.progress ? ` · ${value.progress.percent}%` : ''}</span>
                          {isTrashed && (
                            <span className="rounded bg-[var(--surface-chip)] px-1.5 py-0.5 text-11 text-[var(--text-tertiary)]">
                              {t('umedaWork.trash.parentTrashedBadge')}
                            </span>
                          )}
                        </p>
                        <Suspense fallback={null}>
                          <WorkMarkdown content={value.description} title={value.title} />
                        </Suspense>
                      </section>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </details>
      ))}
      {error && <p role="alert" className="mt-2">{t('umedaWork.sync.failed')}</p>}
    </div>
  );
}

/** Backwards-compatible wrapper if rendered standalone. */
export function WorkSyncPanel({ version }: { version: number }) {
  const sync = useWorkSync(version, true);
  return <WorkSyncBanner sync={sync} />;
}
