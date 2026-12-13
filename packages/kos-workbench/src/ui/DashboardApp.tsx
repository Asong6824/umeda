import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { VaultSummary, VaultUsage } from '@cindy/device-link';
import type { LibraryModel } from '../library/model';
import { displayTitle, localDay } from '../documents';
import { dashboardActivityWeeks, dashboardKnowledge, dashboardWorkRows, WORK_KINDS, type DashboardWorkActivity, type DashboardWorkItem, type DashboardWorkKind } from '../dashboard/model';
import { dashboardCopy, dashboardDateLocale } from '../dashboard/copy';
import { emptyWorkPages, type DashboardSync, type DashboardWorkSource } from '../dashboard/work';
import { yearProgressSnapshot } from '../core/metrics';
import { DashboardGrid, type DashboardGridCardId } from './DashboardGrid';
import { DashboardCloudUsage } from './DashboardCloudUsage';
import { DashboardHeatmap } from './DashboardHeatmap';
import { KnowledgeApp, type KnowledgeView } from './KnowledgeApp';
import { DocumentReader } from './DocumentReader';
import { t } from '../messages';
import { Icon } from './Icons';

export function DashboardApp({ store, work, locale = 'en' }: { store: LibraryModel; work: DashboardWorkSource; locale?: string }) {
  const copy = dashboardCopy(locale), snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [vaultId, setVaultId] = useState(''), [now, setNow] = useState(() => new Date()), [notice, setNotice] = useState('');
  const [view, setView] = useState<KnowledgeView | null>(null), [selected, setSelected] = useState<VaultSummary | null>(null);
  const files = useMemo(() => store.files(vaultId), [store, snapshot, vaultId]), dayKey = localDay(now);
  const knowledge = useMemo(() => dashboardKnowledge(files, now), [files, dayKey]);
  const [pages, setPages] = useState(emptyWorkPages);
  const [version, setVersion] = useState(0), [loading, setLoading] = useState(true), [workError, setWorkError] = useState(false), [sync, setSync] = useState<DashboardSync | null>(null), [syncError, setSyncError] = useState(false);
  const [activity, setActivity] = useState<DashboardWorkActivity | null>(null), [activityError, setActivityError] = useState(false);
  // Cloud usage is a billing-shaped read: asked for when the card is on screen and when the
  // reader asks again, never on a timer and never because work items changed.
  const [cloud, setCloud] = useState<{ vaultId: string; usage: VaultUsage | null | undefined; loading: boolean; failed: boolean } | null>(null);
  const [cloudVersion, setCloudVersion] = useState(0);
  const reload = useCallback(() => setVersion(v => v + 1), []);
  useEffect(() => { void store.initialize().catch(() => setNotice(copy.failed)); }, [store]);
  useEffect(() => { if (!snapshot.catalog.vaults.some(vault => vault.id === vaultId)) setVaultId(snapshot.catalog.vaults[0]?.id ?? ''); }, [snapshot.catalog.vaults, vaultId]);
  useEffect(() => { const timer = setInterval(() => { if (document.visibilityState !== 'hidden') setNow(new Date()); }, 1000); return () => clearInterval(timer); }, []);
  useEffect(() => {
    if (view) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const invalidated = () => { if (!timer) timer = setTimeout(() => { timer = undefined; if (document.visibilityState !== 'hidden') reload(); }, 80); };
    const unsubscribe = work.subscribe(invalidated);
    const resume = () => { if (document.visibilityState !== 'hidden') reload(); };
    document.addEventListener('visibilitychange', resume); window.addEventListener('umeda-resume', resume);
    return () => { unsubscribe(); clearTimeout(timer); document.removeEventListener('visibilitychange', resume); window.removeEventListener('umeda-resume', resume); };
  }, [work, reload, view]);
  useEffect(() => {
    if (view) return;
    let current = true; setLoading(true); setWorkError(false);
    void Promise.all(WORK_KINDS.map(async kind => [kind, await work.read(kind)] as const))
      .then(values => { if (current) setPages(Object.fromEntries(values) as typeof pages); })
      .catch(() => { if (current) setWorkError(true); }).finally(() => { if (current) setLoading(false); });
    void work.status().then(value => { if (current) { setSync(value); setSyncError(false); } }).catch(() => { if (current) { setSync(null); setSyncError(true); } });
    void work.activity({ since: Date.now() - 84 * 86400e3 }).then(value => { if (current) { setActivity(value); setActivityError(false); } }).catch(() => { if (current) { setActivity(null); setActivityError(true); } });
    return () => { current = false; };
  }, [work, version, view]);
  const openWork = (id?: string) => { void work.open(id).catch(() => setNotice(copy.failed)); };
  useEffect(() => {
    if (view || !vaultId) return;
    let current = true;
    setCloud(previous => ({ vaultId, usage: previous?.vaultId === vaultId ? previous.usage : undefined, loading: true, failed: false }));
    void store.cloudUsage(vaultId).then(entries => {
      if (current) setCloud({ vaultId, usage: entries.find(entry => entry.id === vaultId)?.usage ?? null, loading: false, failed: false });
    }).catch(() => { if (current) setCloud({ vaultId, usage: null, loading: false, failed: true }); });
    return () => { current = false; };
  }, [store, vaultId, cloudVersion, view]);
  const workList = (kind: DashboardWorkKind, rows: DashboardWorkItem[], limit = 3, showAll = true) => <>
    {workError ? <p className="dashboard-empty" role="alert">{copy.failed}</p> : !rows.length ? <p className="dashboard-empty">{loading ? copy.loading : pages[kind].next_after && showAll ? copy.partial : copy.empty}</p> : <div className={`dashboard-rows dashboard-work-rows dashboard-work-${kind}`}>{rows.slice(0, limit).map(item => <button key={item.id} onClick={() => openWork(item.id)}>
      <span className="dashboard-row-heading"><span className="dashboard-row-title">{item.title}</span><span className={`dashboard-state ${item.status}`}>{copy[item.status]}</span></span>
      {showAll && (item.progress ? <span className="dashboard-row-progress" aria-label={`${item.progress.percent}% · ${copy.reported.split(' · ')[0]}`}>{item.progress.percent}%</span> : kind !== 'task' && <small>{copy.unreported}</small>)}
    </button>)}</div>}
    {showAll && (rows.length > limit || pages[kind].next_after) && <div className="dashboard-card-actions"><button onClick={() => openWork()}>{copy.viewAll}</button></div>}
  </>;
  const documents = (values: VaultSummary[]) => values.length ? <div className="dashboard-rows dashboard-document-rows">{values.slice(0,3).map(file => <button key={file.path} onClick={() => setSelected(file)}><Icon name="note" /><span className="dashboard-document-copy"><span className="dashboard-row-title">{displayTitle(file)}</span><small>{file.modifiedAt > 0 ? new Date(file.modifiedAt).toLocaleDateString(dashboardDateLocale(locale)) : copy.unknown}</small></span><Icon name="back" className="dashboard-open-icon" /></button>)}</div> : <p className="dashboard-empty">{snapshot.loading ? copy.loading : copy.empty}</p>;
  const time = yearProgressSnapshot(now), tasks = dashboardWorkRows(pages.task.items);
  const clock = now.toLocaleTimeString('en-GB', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const currentSlot = now.getHours() * 2 + Math.floor(now.getMinutes() / 30);
  const render = (id: DashboardGridCardId) => {
    switch (id) {
      case 'schedule': return <><time className="dashboard-clock" dateTime={now.toISOString()} aria-label={clock}><span aria-hidden="true">{clock.slice(0,5)}</span><span className="dashboard-seconds" aria-hidden="true">{clock.slice(-2)}</span></time><p className="dashboard-date">{new Intl.DateTimeFormat(dashboardDateLocale(locale), { dateStyle: 'full' }).format(now)}</p><div className="dashboard-day-scale" aria-hidden="true"><span>00:00</span><span>12:00</span><span>24:00</span></div><div className="dashboard-day-rail" aria-hidden="true">{Array.from({ length: 48 }, (_, index) => <i key={index} className={index === currentSlot ? 'current' : index < currentSlot ? 'past' : undefined} />)}</div><div className="dashboard-active-work">{workList('task', tasks.active, 1, false)}</div></>;
      case 'goals': return workList('goal', dashboardWorkRows(pages.goal.items).unfinished, 2);
      case 'progress': return <>{(['year','month','week','day'] as const).map(period => <div className="dashboard-period" data-period={period} key={period}><span>{copy[period]}<strong>{(time.progress[period] * 100).toFixed(1)}%</strong></span><div className="dashboard-segments" aria-hidden="true">{Array.from({ length: 20 }, (_, index) => <i key={index} className={index < time.progress[period] * 20 ? 'on' : undefined} />)}</div></div>)}<p className="dashboard-note">{copy.elapsed}</p></>;
      case 'heatmap': return vaultId && Object.hasOwn(snapshot.catalog.files, vaultId)
        ? <DashboardHeatmap key={vaultId} days={knowledge.days} locale={locale} />
        : <p className="dashboard-empty">{snapshot.error ? copy.failed : snapshot.loading || snapshot.catalog.vaults.length ? copy.loading : copy.empty}</p>;
      case 'today': return workList('task', tasks.unfinished);
      case 'action': return workList('project', dashboardWorkRows(pages.project.items).unfinished, 2);
      case 'input': return <>{documents(knowledge.recentMaterials)}<div className="dashboard-card-actions"><button onClick={() => setView('inbox')}>{t('openInbox')}</button></div></>;
      case 'knowledge': return <><dl className="dashboard-counts">{[[copy.cards,knowledge.cards.length],[copy.boards,knowledge.boards.length],[copy.materials,knowledge.materials.length],[copy.notes,knowledge.notes.length]].map(([label,count]) => <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}</dl><button onClick={() => setView('cardLibrary')}>{copy.library}</button><button onClick={() => setView('whiteboards')}>{copy.boards}</button></>;
      case 'review': return <><dl className="dashboard-counts"><div><dt>AI</dt><dd>{knowledge.pendingReview.length}</dd></div><div><dt>{copy.conflicts}</dt><dd>{snapshot.conflicts.length + (sync?.conflict_count ?? 0)}</dd></div></dl><button onClick={() => setView('reviewQueue')}>{copy.reviewQueue}</button><button onClick={() => openWork()}>{copy.work}</button></>;
      case 'pulse': {
        if (activityError) return <p className="dashboard-empty" role="alert">{copy.failed}</p>;
        if (!activity) return <p className="dashboard-empty">{copy.loading}</p>;
        if (!activity.records.length && !activity.stagnation.length) return <p className="dashboard-empty">{copy.pulseEmpty}</p>;
        const weeks = dashboardActivityWeeks(activity.records, now);
        const metrics = [
          { key: 'created', label: copy.pulseCreated },
          { key: 'completed', label: copy.pulseCompleted },
          { key: 'updated', label: copy.pulseUpdated },
        ] as const;
        // Cancelled items are not part of the three displayed series or their scale.
        const total = (week: (typeof weeks)[number]) => metrics.reduce((sum, { key }) => sum + week[key], 0);
        const peak = Math.max(1, ...weeks.map(total));
        const date = new Intl.DateTimeFormat(dashboardDateLocale(locale), { month: 'numeric', day: 'numeric' });
        const number = new Intl.NumberFormat(dashboardDateLocale(locale));
        const describe = weeks.map(week => [week.start, ...metrics.map(({ key, label }) => label + ' ' + number.format(week[key]))].join(' · '));
        return <>
          <dl className="dashboard-counts dashboard-pulse-counts">{metrics.map(({ key, label }) => <div key={key}>
            <dt><i className={'dashboard-pulse-key ' + key} aria-hidden="true" />{label}</dt>
            <dd>{number.format(weeks.reduce((sum, week) => sum + week[key], 0))}</dd>
          </div>)}</dl>
          <div className="dashboard-pulse-chart" role="img" aria-label={[copy.pulseHint, ...describe].join('; ')}>
            <div className="dashboard-pulse-bars" aria-hidden="true">{weeks.map((week, index) => <div key={week.start} className="dashboard-pulse-week" title={describe[index]}>
              <div className="dashboard-pulse-bar">
                {metrics.map(({ key }) => week[key] > 0 && <i key={key} className={key} style={{ height: week[key] / peak * 100 + '%' }} />)}
                {total(week) === 0 && <span className="dashboard-pulse-zero" />}
              </div>
            </div>)}</div>
            <div className="dashboard-pulse-axis" aria-hidden="true">{[0, 5, 11].map(index => <time key={weeks[index].start} dateTime={weeks[index].start}>
              {date.format(new Date(weeks[index].start + 'T12:00:00'))}
            </time>)}</div>
          </div>
          {activity.stagnation.length > 0 && <><h3 className="dashboard-pulse-stale">{copy.pulseStale}</h3>
            <div className="dashboard-rows dashboard-work-rows">{activity.stagnation.slice(0, 1).map(item => <button key={item.id} onClick={() => openWork(item.id)}>
              <span className="dashboard-row-heading"><span className="dashboard-row-title">{item.title}</span><span className={`dashboard-state ${item.status}`}>{copy[item.status]}</span></span>
              <small>{Math.max(0, Math.floor((now.getTime() - item.updated_at) / 86400000))}{copy.pulseIdleSuffix}</small>
            </button>)}</div>{activity.stagnation.length > 1 && <div className="dashboard-card-actions"><button onClick={() => openWork()}>{copy.work}</button></div>}</>}
          <p className="dashboard-note">{copy.pulseHint}{activity.truncated ? ` ${copy.pulseTruncated}` : ''}</p>
        </>;
      }
      case 'system': {
        const pending = snapshot.pending.length + (snapshot.moves?.length ?? 0);
        const conflicts = snapshot.conflicts.length;
        return <div className="dashboard-service-status">
          <div><h3>{copy.library}</h3><p>{snapshot.loading ? copy.syncing : snapshot.offline ? copy.offline : copy.local}</p>
            {pending > 0 && <p>{copy.pending}: {pending}</p>}{conflicts > 0 && <p>{copy.conflicts}: {conflicts}</p>}
          </div>
          <div><h3>{copy.work}</h3>{sync ? <>
            <p>{copy.contact}: {sync.last_contact ? new Date(sync.last_contact).toLocaleString(dashboardDateLocale(locale)) : copy.unknown}</p>
            {sync.queued > 0 && <p>{copy.pending}: {sync.queued}</p>}{sync.conflict_count > 0 && <p>{copy.conflicts}: {sync.conflict_count}</p>}
            {sync.error && <p role="alert">{copy.failed}</p>}
          </> : <p>{syncError ? copy.failed : copy.loading}</p>}</div>
        </div>;
      }
      case 'cloud': return <DashboardCloudUsage store={store} vaultId={vaultId} usage={cloud?.vaultId === vaultId ? cloud.usage : undefined} loading={!cloud || cloud.vaultId !== vaultId || cloud.loading}
        failed={!!cloud && cloud.vaultId === vaultId && cloud.failed} locale={locale} onRefresh={() => setCloudVersion(version => version + 1)} />;
    }
  };
  return <div className="dashboard-shell">
    <header className="dashboard-toolbar"><h1>{copy.title}</h1><nav aria-label={copy.title}>
      {view ? <button onClick={() => { setView(null); reload(); }}><Icon name="back" />{copy.title}</button> : <>
        <button onClick={() => openWork()}>{copy.work}</button><button onClick={() => setView('whiteboards')}>{copy.library}</button>
        {snapshot.catalog.vaults.length > 1 && <select aria-label={copy.library} value={vaultId} onChange={event => { setVaultId(event.target.value); setSelected(null); }}>{snapshot.catalog.vaults.map(vault => <option key={vault.id} value={vault.id}>{vault.name}</option>)}</select>}
        <button onClick={() => { reload(); void store.refresh().catch(() => setNotice(copy.failed)); }} disabled={loading}><Icon name="refresh" />{copy.refresh}</button>
      </>}
    </nav></header>
    {notice && <div className="dashboard-alert" role="alert">{notice}<button aria-label={t('close')} onClick={() => setNotice('')}><Icon name="close" /></button></div>}
    {snapshot.error && <p className="dashboard-alert" role="alert">{copy.failed}</p>}
    {view ? <KnowledgeApp key={view} store={store} initialView={view} initialVaultId={vaultId} /> : <main className="dashboard-scroll">
      <DashboardGrid render={render} copy={copy} />
    </main>}
    {selected && !view && <div className="document-overlay"><DocumentReader key={`${vaultId}:${selected.path}`} store={store} vaultId={vaultId} file={selected} files={files} startEditing={false} onClose={() => setSelected(null)} onOpen={setSelected} notice={setNotice} /></div>}
  </div>;
}
