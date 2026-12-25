import { Suspense, lazy, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { VaultSummary, VaultUsage } from '@umeda/device-link';
import type { LibraryModel } from '../library/model';
import { displayTitle, localDay } from '../documents';
import { dashboardActivityWeeks, dashboardKnowledge, dashboardWorkRows, WORK_KINDS, type DashboardWorkActivity, type DashboardWorkItem, type DashboardWorkKind } from '../dashboard/model';
import { dashboardCopy, dashboardDateLocale } from '../dashboard/copy';
import { emptyWorkPages, type DashboardSync, type DashboardWorkSource } from '../dashboard/work';
import { yearProgressSnapshot } from '../core/metrics';
import { DashboardGrid, type DashboardGridCardId, type DashboardLayoutTier } from './DashboardGrid';
import { DashboardCloudUsage } from './DashboardCloudUsage';
import { DashboardHeatmap } from './DashboardHeatmap';
import type { KnowledgeView } from './KnowledgeApp';
import { t } from '../messages';
import { Icon } from './Icons';

// Keep Dashboard initial load lightweight: never pull KnowledgeApp (whiteboard/d3-force)
// or DocumentReader (CodeMirror 6) until the user drills into a library view or document.
const KnowledgeApp = lazy(() =>
  import('./KnowledgeApp').then(m => ({ default: m.KnowledgeApp })),
);
const DocumentReader = lazy(() =>
  import('./DocumentReader').then(m => ({ default: m.DocumentReader })),
);

function resolveDashboardTier(): DashboardLayoutTier {
  if (typeof window === 'undefined') return 'desktop';
  const boot = window.__UMEDA_BOOT__;
  if (boot?.platform !== 'mobile') return 'desktop';
  const domTier = document.documentElement.dataset.mobileLayout;
  if (domTier === 'phone' || domTier === 'pad-portrait' || domTier === 'pad-wide') return domTier;
  if (boot.mobileLayoutTier) return boot.mobileLayoutTier;
  if (boot.mobileLayout === 'compact') return 'phone';
  return window.innerWidth <= 650 ? 'phone' : window.innerWidth >= 901 ? 'pad-wide' : 'pad-portrait';
}

function padTwo(value: number): string {
  return value >= 0 && value < 10 ? `0${value}` : String(value);
}

export function DashboardApp({ store, work, locale = 'en' }: { store: LibraryModel; work: DashboardWorkSource; locale?: string }) {
  const copy = dashboardCopy(locale), snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [layoutTier, setLayoutTier] = useState<DashboardLayoutTier>(resolveDashboardTier);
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
  const isPhone = layoutTier === 'phone';
  const isPad = layoutTier === 'pad-wide' || layoutTier === 'pad-portrait';
  const isMobile = layoutTier !== 'desktop';
  const hasDirectReader = !!selected && !view;
  const hasKnowledgeSubview = !!view;

  useEffect(() => {
    if (!isMobile) return;
    void store.host.call('workbenchSubview', {
      layer: 'reader',
      active: hasDirectReader,
      edgeOnly: false,
    }).catch(() => undefined);
    return () => {
      if (hasDirectReader) void store.host.call('workbenchSubview', { layer: 'reader', active: false, edgeOnly: false }).catch(() => undefined);
    };
  }, [isMobile, hasDirectReader, store.host]);

  useEffect(() => {
    if (!isMobile) return;
    void store.host.call('workbenchSubview', {
      layer: 'subview',
      active: hasKnowledgeSubview,
      edgeOnly: view === 'whiteboards' || view === 'graph',
    }).catch(() => undefined);
    return () => {
      if (hasKnowledgeSubview) void store.host.call('workbenchSubview', { layer: 'subview', active: false, edgeOnly: false }).catch(() => undefined);
    };
  }, [isMobile, hasKnowledgeSubview, view, store.host]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncLayout = () => setLayoutTier(resolveDashboardTier());
    const triggerRefresh = () => {
      reload();
      void store.refresh().catch(() => setNotice(copy.failed));
    };
    const closeSubview = () => {
      setView(prev => {
        if (!prev) return prev;
        reload();
        return null;
      });
    };
    window.addEventListener('umeda-layout-change', syncLayout);
    window.addEventListener('resize', syncLayout);
    window.addEventListener('umeda-dashboard-refresh', triggerRefresh);
    window.addEventListener('umeda-dashboard-close-subview', closeSubview);
    return () => {
      window.removeEventListener('umeda-layout-change', syncLayout);
      window.removeEventListener('resize', syncLayout);
      window.removeEventListener('umeda-dashboard-refresh', triggerRefresh);
      window.removeEventListener('umeda-dashboard-close-subview', closeSubview);
    };
  }, [reload, store, copy.failed]);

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
  const projectSlot = (key: string) => {
    let hash = 0;
    for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) | 0;
    return Math.abs(hash) % 5;
  };
  const workList = (kind: DashboardWorkKind, rows: DashboardWorkItem[], limit = 4, showAll = true) => <>
    {workError ? <p className="dashboard-empty" role="alert">{copy.failed}</p> : !rows.length ? <p className="dashboard-empty">{loading ? copy.loading : pages[kind].next_after && showAll ? copy.partial : copy.empty}</p> : <div className={`dashboard-rows dashboard-work-rows dashboard-work-${kind}`}>{rows.slice(0, limit).map((item, idx) => {
      const slot = projectSlot(item.id ?? String(idx));
      const pct = item.progress?.percent;
      if (kind === 'goal' || kind === 'project') {
        return <button key={item.id} className="dashboard-progress-row" onClick={() => openWork(item.id)}>
          <span className="dashboard-row-heading">
            <span className="dashboard-row-lead">
              {kind === 'project' && <i className={`dashboard-proj-bar cat-${slot}`} aria-hidden="true" />}
              <span className="dashboard-row-title">{item.title}</span>
            </span>
            {kind === 'goal' ? <span className={`dashboard-state ${item.status}`}>{copy[item.status]}</span>
              : pct != null ? <span className="dashboard-row-progress" aria-label={`${pct}% · ${copy.reported.split(' · ')[0]}`}>{pct}%</span>
              : <small className="dashboard-unreported">{copy.unreported}</small>}
          </span>
          <span className="dashboard-meter-row">
            <span className="dashboard-meter-track" aria-hidden="true">
              {pct != null && <i className={`dashboard-meter-fill cat-${slot}`} style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />}
            </span>
            {kind === 'goal' && (pct != null ? <span className="dashboard-row-progress" aria-label={`${pct}% · ${copy.reported.split(' · ')[0]}`}>{pct}%</span> : <small className="dashboard-unreported">{copy.unreported}</small>)}
          </span>
        </button>;
      }
      return <button key={item.id} onClick={() => openWork(item.id)}>
        <span className="dashboard-row-heading">
          <span className="dashboard-row-lead">
            <i className={`dashboard-cat-dot cat-${slot}`} aria-hidden="true" />
            <span className="dashboard-row-title">{item.title}</span>
          </span>
          <span className={`dashboard-state ${item.status}`}>{copy[item.status]}</span>
        </span>
        {showAll && pct != null && <span className="dashboard-row-progress" aria-label={`${pct}% · ${copy.reported.split(' · ')[0]}`}>{pct}%</span>}
      </button>;
    })}</div>}
    {showAll && kind !== 'task' && (rows.length > limit || pages[kind].next_after) && <div className="dashboard-card-actions"><button onClick={() => openWork()}>{copy.viewAll}</button></div>}
  </>;
  const documents = (values: VaultSummary[]) => values.length ? <div className="dashboard-rows dashboard-document-rows">{values.slice(0,3).map((file, idx) => <button key={file.path} onClick={() => setSelected(file)}><Icon name={file.path.endsWith('.pdf') || file.path.endsWith('.epub') ? 'book' : 'note'} className={`dashboard-doc-icon cat-${idx % 4}`} /><span className="dashboard-document-copy"><span className="dashboard-row-title">{displayTitle(file)}</span></span><small className="dashboard-doc-date">{file.modifiedAt > 0 ? new Date(file.modifiedAt).toLocaleDateString(dashboardDateLocale(locale), { month: 'short', day: 'numeric' }) : copy.unknown}</small><Icon name="back" className="dashboard-open-icon" /></button>)}</div> : <p className="dashboard-empty">{snapshot.loading ? copy.loading : copy.empty}</p>;
  const time = yearProgressSnapshot(now), tasks = dashboardWorkRows(pages.task.items);
  const unfinishedGoals = dashboardWorkRows(pages.goal.items).unfinished;
  const unfinishedProjects = dashboardWorkRows(pages.project.items).unfinished;
  const clock = now.toLocaleTimeString('en-GB', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const currentSlot = now.getHours() * 2 + Math.floor(now.getMinutes() / 30);
  const formattedDate = new Intl.DateTimeFormat(dashboardDateLocale(locale), isPhone ? { month: 'short', day: 'numeric', weekday: 'short' } : { dateStyle: 'full' }).format(now);
  const isZh = locale.toLowerCase().startsWith('zh');
  const signalBars = (healthy: boolean, warn: boolean) => {
    const lit = healthy ? 5 : warn ? 3 : 1;
    const tone = healthy ? 'ok' : 'warn';
    return <span className={`dashboard-signal ${tone}`} role="img" aria-label={`${lit}/5`}>
      {Array.from({ length: 5 }, (_, i) => <i key={i} className={i < lit ? 'on' : undefined} />)}
    </span>;
  };
  const headerExtra = (id: DashboardGridCardId) => {
    switch (id) {
      case 'schedule': return <span className="dashboard-head-meta">{formattedDate}</span>;
      case 'today': return <span className="dashboard-head-right">
        <span className="dashboard-head-meta">{tasks.unfinished.length}</span>
        <button type="button" className="dashboard-head-link" onClick={() => openWork()}>{copy.viewAll} →</button>
      </span>;
      case 'action': return unfinishedProjects.length > 0 ? <span className="dashboard-head-meta">{unfinishedProjects.length}</span> : null;
      case 'heatmap': return <span className="dashboard-head-meta">{isPhone ? (isZh ? '近 18 周' : '18w') : isPad ? (isZh ? '近 24 周' : '24w') : (isZh ? '365 天 · 52 周' : '365d · 52w')}</span>;
      case 'input': return <button type="button" className="dashboard-head-link" onClick={() => setView('inbox')}>{t('openInbox')} →</button>;
      default: return null;
    }
  };
  const render = (id: DashboardGridCardId) => {
    switch (id) {
      case 'schedule': return <>
        <time className="dashboard-clock" dateTime={now.toISOString()} aria-label={clock}><span aria-hidden="true">{clock.slice(0,5)}</span><span className="dashboard-seconds" aria-hidden="true">{clock.slice(-2)}</span></time>
        <p className="dashboard-date sr-only">{formattedDate}</p>
        <div className={`dashboard-day-rail${isMobile ? ' is-two-row' : ''}`} aria-hidden="true">{Array.from({ length: 48 }, (_, index) => <i key={index} className={index === currentSlot ? 'current' : index < currentSlot ? 'past' : undefined} />)}</div>
        {!isMobile && <div className="dashboard-day-scale" aria-hidden="true"><span>00:00</span><span className="mid">12:00</span><span>24:00</span></div>}
        <div className="dashboard-active-work">{workList('task', tasks.active, 1, false)}</div>
      </>;
      case 'goals': return workList('goal', unfinishedGoals, 2);
      case 'progress': {
        const slots = isPhone ? 12 : isPad ? 16 : 20;
        const beadMode = isMobile;
        return <>
          <div className={`dashboard-periods${beadMode ? ' is-beads' : ''}`}>
            {(['year','month','week','day'] as const).map(period => {
              const filled = Math.max(0, Math.min(slots, Math.round(time.progress[period] * slots)));
              return <div className="dashboard-period" data-period={period} key={period}>
                {beadMode ? <>
                  <span className="dashboard-period-label">{copy[period]}</span>
                  <div className="dashboard-beads" style={{ gridTemplateColumns: `repeat(${slots}, minmax(0, 1fr))` }} aria-hidden="true">
                    {Array.from({ length: slots }, (_, index) => <i key={index} className={index === filled - 1 && filled > 0 ? 'on tip' : index < filled ? 'on' : undefined} />)}
                  </div>
                  <strong className="dashboard-period-pct">{Math.round(time.progress[period] * 100)}%</strong>
                </> : <>
                  <span>{copy[period]}<strong>{(time.progress[period] * 100).toFixed(1)}%</strong></span>
                  <div className="dashboard-segments" aria-hidden="true">{Array.from({ length: slots }, (_, index) => <i key={index} className={index === filled - 1 && filled > 0 ? 'on tip' : index < filled ? 'on' : undefined} />)}</div>
                </>}
              </div>;
            })}
          </div>
          {!isPhone && <p className="dashboard-note">{copy.elapsed}</p>}
        </>;
      }
      case 'heatmap': return vaultId && Object.hasOwn(snapshot.catalog.files, vaultId)
        ? <DashboardHeatmap key={vaultId} days={knowledge.days} locale={locale} />
        : <p className="dashboard-empty">{snapshot.error ? copy.failed : snapshot.loading || snapshot.catalog.vaults.length ? copy.loading : copy.empty}</p>;
      case 'today': return workList('task', tasks.unfinished, isPhone || layoutTier === 'pad-portrait' ? 3 : 4);
      case 'action': return workList('project', unfinishedProjects, isPhone ? 2 : 3);
      case 'input': return <>{documents(knowledge.recentMaterials)}</>;
      case 'knowledge': return <>
        <dl className="dashboard-counts dashboard-tile-grid">{[[copy.cards,knowledge.cards.length],[copy.boards,knowledge.boards.length],[copy.materials,knowledge.materials.length],[copy.notes,knowledge.notes.length]].map(([label,count]) => <div key={label} className="dashboard-subpanel"><dt>{label}</dt><dd>{count}</dd></div>)}</dl>
        {!isPhone && <div className="dashboard-btn-pair"><button onClick={() => setView('cardLibrary')}>{copy.library}</button><button onClick={() => setView('whiteboards')}>{copy.boards}</button></div>}
      </>;
      case 'review': {
        const aiCount = knowledge.pendingReview.length;
        const conflictCount = snapshot.conflicts.length + (sync?.conflict_count ?? 0);
        return <>
          <dl className="dashboard-counts dashboard-tile-grid dashboard-review-grid">
            <div className="dashboard-subpanel"><dt><span>AI</span>{aiCount > 0 && <i className="dashboard-dot-alert" aria-hidden="true" />}</dt><dd className={aiCount > 0 ? 'accent' : 'muted'}>{padTwo(aiCount)}</dd></div>
            <div className="dashboard-subpanel"><dt><span>{copy.conflicts}</span>{conflictCount > 0 && <i className="dashboard-dot-alert" aria-hidden="true" />}</dt><dd className={conflictCount > 0 ? 'accent' : 'muted'}>{padTwo(conflictCount)}</dd></div>
          </dl>
          <div className={isPhone ? 'dashboard-btn-single' : 'dashboard-btn-pair'}>
            <button onClick={() => setView('reviewQueue')}>{copy.reviewQueue}</button>
            {!isPhone && <button onClick={() => openWork()}>{copy.work}</button>}
          </div>
        </>;
      }
      case 'pulse': {
        if (activityError) return <p className="dashboard-empty" role="alert">{copy.failed}</p>;
        if (!activity) return <p className="dashboard-empty">{copy.loading}</p>;
        if (!activity.records.length && !activity.stagnation.length) return <p className="dashboard-empty">{copy.pulseEmpty}</p>;
        const allWeeks = dashboardActivityWeeks(activity.records, now);
        const visibleCount = isPhone ? 8 : isPad ? 10 : 12;
        const weeks = allWeeks.slice(-visibleCount);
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
        const axisIndices = visibleCount === 8 ? [0, 3, 5, 7] : visibleCount === 10 ? [0, 3, 6, 9] : [0, 4, 8, 11];
        return <>
          <dl className={`dashboard-counts dashboard-pulse-counts${isMobile ? ' is-pills' : ''}`}>{metrics.map(({ key, label }) => <div key={key} className={isMobile ? 'dashboard-subpanel' : undefined}>
            <dt><i className={'dashboard-pulse-key ' + key} aria-hidden="true" />{label}</dt>
            <dd className={isMobile ? key : undefined}>{number.format(weeks.reduce((sum, week) => sum + week[key], 0))}</dd>
          </div>)}</dl>
          <div className="dashboard-pulse-chart" role="img" aria-label={[copy.pulseHint, ...describe].join('; ')}>
            <div className="dashboard-pulse-bars" style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))` }} aria-hidden="true">{weeks.map((week, index) => <div key={week.start} className="dashboard-pulse-week" title={describe[index]}>
              <div className="dashboard-pulse-bar">
                {metrics.map(({ key }) => week[key] > 0 && <i key={key} className={key} style={{ height: week[key] / peak * 100 + '%' }} />)}
                {total(week) === 0 && <span className="dashboard-pulse-zero" />}
              </div>
            </div>)}</div>
            <div className="dashboard-pulse-axis" aria-hidden="true">{axisIndices.map((index, pos) => weeks[index] ? <time key={weeks[index].start} dateTime={weeks[index].start} className={pos === axisIndices.length - 1 ? 'latest' : undefined}>
              {date.format(new Date(weeks[index].start + 'T12:00:00'))}
            </time> : null)}</div>
          </div>
          {activity.stagnation.length > 0 && <button type="button" className="dashboard-subpanel dashboard-stale-pill" onClick={() => openWork(activity.stagnation[0].id)}>
            <i className="dashboard-dot-alert" aria-hidden="true" />
            <span>{copy.pulseStale} · {activity.stagnation[0].title} · {Math.max(0, Math.floor((now.getTime() - activity.stagnation[0].updated_at) / 86400000))}{copy.pulseIdleSuffix}</span>
          </button>}
          {activity.truncated && <p className="dashboard-note">{copy.pulseTruncated}</p>}
        </>;
      }
      case 'system': {
        const pending = snapshot.pending.length + (snapshot.moves?.length ?? 0);
        const conflicts = snapshot.conflicts.length;
        const libHealthy = !snapshot.offline && !snapshot.error && conflicts === 0 && pending === 0;
        const workHealthy = !!sync && !syncError && !sync.error && sync.conflict_count === 0 && sync.queued === 0;
        return <div className="dashboard-service-status">
          <div className="dashboard-subpanel dashboard-service-slot">
            <div className="dashboard-service-head">
              <h3>{copy.library}</h3>
              {signalBars(libHealthy, snapshot.loading || pending > 0)}
            </div>
            <p className="dashboard-service-meta">
              {snapshot.loading ? copy.syncing : snapshot.offline ? copy.offline : copy.local}
              {' · '}{copy.pending} {pending}{' · '}{copy.conflicts} {conflicts}
            </p>
          </div>
          <div className="dashboard-subpanel dashboard-service-slot">
            <div className="dashboard-service-head">
              <h3>{copy.work}</h3>
              {signalBars(workHealthy, !sync && !syncError)}
            </div>
            {sync ? <p className="dashboard-service-meta">
              {copy.contact} {sync.last_contact ? new Date(sync.last_contact).toLocaleTimeString(dashboardDateLocale(locale), { hour: '2-digit', minute: '2-digit' }) : copy.unknown}
              {' · '}{copy.pending} {sync.queued}{' · '}{copy.conflicts} {sync.conflict_count}
              {sync.error ? ` · ${copy.failed}` : ''}
            </p> : <p className="dashboard-service-meta">{syncError ? copy.failed : copy.loading}</p>}
          </div>
        </div>;
      }
      case 'cloud': return <DashboardCloudUsage store={store} vaultId={vaultId} usage={cloud?.vaultId === vaultId ? cloud.usage : undefined} loading={!cloud || cloud.vaultId !== vaultId || cloud.loading}
        failed={!!cloud && cloud.vaultId === vaultId && cloud.failed} locale={locale} compact={layoutTier === 'phone'} onRefresh={() => setCloudVersion(version => version + 1)} />;
    }
  };

  // On Mobile (iPhone & iPad), native shell owns top-level navigation; keep WebView toolbar
  // visible only when drilled into a Knowledge subview or selecting among multiple vaults.
  const showToolbar = !isMobile || !!view || snapshot.catalog.vaults.length > 1;

  return <div className="dashboard-shell" data-dashboard-tier={layoutTier}>
    {showToolbar && <header className="dashboard-toolbar">
      <div className="dashboard-brand">
        <span className="dashboard-brand-dot" aria-hidden="true" />
        <div className="dashboard-brand-copy">
          <h1>{copy.title}</h1>
          {!isMobile && <span className="dashboard-subtitle">{copy.subtitle}</span>}
        </div>
      </div>
      <nav aria-label={copy.title}>
        {view ? <button onClick={() => { setView(null); reload(); }}><Icon name="back" />{copy.title}</button> : <>
          {!isMobile && <><button onClick={() => openWork()}>{copy.work}</button><button onClick={() => setView('whiteboards')}>{copy.library}</button></>}
          {snapshot.catalog.vaults.length > 1 && <select aria-label={copy.library} value={vaultId} onChange={event => { setVaultId(event.target.value); setSelected(null); }}>{snapshot.catalog.vaults.map(vault => <option key={vault.id} value={vault.id}>{vault.name}</option>)}</select>}
          <button className="dashboard-icon-btn" aria-label={copy.refresh} title={copy.refresh} onClick={() => { reload(); void store.refresh().catch(() => setNotice(copy.failed)); }} disabled={loading}><Icon name="refresh" /></button>
        </>}
      </nav>
    </header>}
    {notice && <div className="dashboard-alert" role="alert">{notice}<button aria-label={t('close')} onClick={() => setNotice('')}><Icon name="close" /></button></div>}
    {snapshot.error && <p className="dashboard-alert" role="alert">{copy.failed}</p>}
    {view ? <Suspense fallback={null}><KnowledgeApp key={view} store={store} initialView={view} initialVaultId={vaultId} /></Suspense> : <main className="dashboard-scroll">
      <DashboardGrid render={render} headerExtra={headerExtra} copy={copy} tier={layoutTier} />
    </main>}
    {selected && !view && <div className="document-overlay"><Suspense fallback={null}><DocumentReader key={`${vaultId}:${selected.path}`} store={store} vaultId={vaultId} file={selected} files={files} startEditing={false} onClose={() => setSelected(null)} onOpen={setSelected} notice={setNotice} /></Suspense></div>}
  </div>;
}
