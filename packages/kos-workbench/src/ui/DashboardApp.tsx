import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { VaultSummary } from '@cindy/device-link';
import type { LibraryModel } from '../library/model';
import { beforeLeave } from '../host';
import { displayTitle, localDay } from '../documents';
import { dashboardKnowledge, dashboardWorkRows, WORK_KINDS, type DashboardWorkItem, type DashboardWorkKind } from '../dashboard/model';
import { dashboardCopy, dashboardDateLocale } from '../dashboard/copy';
import { emptyWorkPages, type DashboardSync, type DashboardWorkSource } from '../dashboard/work';
import { DEFAULT_BENTO_LAYOUT, normalizeBentoLayout, resolveBentoLayout, type BentoLayoutItem, type DashboardCardId } from '../core/bento-layout';
import { yearProgressSnapshot } from '../core/metrics';
import { DashboardGrid } from './DashboardGrid';
import { KnowledgeApp, type KnowledgeView } from './KnowledgeApp';
import { DocumentReader } from './DocumentReader';
import { Icon } from './Icons';

const LAYOUT_KEY = 'native-dashboard-layout:v1';
export function DashboardApp({ store, work, locale = 'en' }: { store: LibraryModel; work: DashboardWorkSource; locale?: string }) {
  const copy = dashboardCopy(locale), snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [vaultId, setVaultId] = useState(''), [now, setNow] = useState(() => new Date()), [notice, setNotice] = useState('');
  const [view, setView] = useState<KnowledgeView | null>(null), [selected, setSelected] = useState<VaultSummary | null>(null);
  const files = useMemo(() => store.files(vaultId), [store, snapshot, vaultId]), dayKey = localDay(now);
  const knowledge = useMemo(() => dashboardKnowledge(files, now), [files, dayKey]);
  const updateLabel = useMemo(() => {
    const date = new Intl.DateTimeFormat(dashboardDateLocale(locale), { dateStyle: 'long' }), count = new Intl.NumberFormat(dashboardDateLocale(locale));
    const days = knowledge.days.filter(day => day.count > 0).map(day => `${date.format(new Date(`${day.date}T12:00:00`))}: ${count.format(day.count)}`);
    return `${copy.updatesHint}; ${days.length ? days.join('; ') : copy.noUpdates}`;
  }, [knowledge, locale, copy.updatesHint, copy.noUpdates]);
  const [pages, setPages] = useState(emptyWorkPages), [pageCounts, setPageCounts] = useState({ task: 1, project: 1, goal: 1 });
  const [version, setVersion] = useState(0), [loading, setLoading] = useState(true), [workError, setWorkError] = useState(false), [sync, setSync] = useState<DashboardSync | null>(null), [syncError, setSyncError] = useState(false);
  const [layout, setLayout] = useState<BentoLayoutItem[] | null>(null), [layoutError, setLayoutError] = useState(false), [saveError, setSaveError] = useState(false), [editing, setEditing] = useState(false);
  const [history, setHistory] = useState<BentoLayoutItem[][]>([]), [future, setFuture] = useState<BentoLayoutItem[][]>([]);
  const pendingLayout = useRef<BentoLayoutItem[] | null>(null), hasPending = useRef(false), saveChain = useRef(Promise.resolve()), alive = useRef(true);
  const layoutRead = useRef(0);
  const reload = useCallback(() => setVersion(v => v + 1), []);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { void store.initialize().catch(() => setNotice(copy.failed)); }, [store]);
  useEffect(() => { if (!snapshot.catalog.vaults.some(vault => vault.id === vaultId)) setVaultId(snapshot.catalog.vaults[0]?.id ?? ''); }, [snapshot.catalog.vaults, vaultId]);
  useEffect(() => { const timer = setInterval(() => { if (document.visibilityState !== 'hidden') setNow(new Date()); }, 1000); return () => clearInterval(timer); }, []);
  const save = useCallback((value: BentoLayoutItem[] | null) => {
    if (JSON.stringify(value) === JSON.stringify(DEFAULT_BENTO_LAYOUT)) value = null;
    pendingLayout.current = value; hasPending.current = true;
    const next = saveChain.current.catch(() => {}).then(() => store.savePreference(LAYOUT_KEY, value));
    saveChain.current = next;
    void next.then(() => { if (pendingLayout.current === value) hasPending.current = false; if (alive.current) setSaveError(false); }, () => { if (alive.current) setSaveError(true); });
    return next;
  }, [store]);
  const loadLayout = () => {
    const request = ++layoutRead.current;
    setLayoutError(false);
    void store.preference<unknown>(LAYOUT_KEY, null).then(value => { if (alive.current && request === layoutRead.current) setLayout(resolveBentoLayout(normalizeBentoLayout(value))); }).catch(() => { if (alive.current && request === layoutRead.current) setLayoutError(true); });
  };
  useEffect(() => { loadLayout(); return () => { layoutRead.current++; }; }, [store]);
  useEffect(() => beforeLeave(async () => { if (hasPending.current) await save(pendingLayout.current); else await saveChain.current; }), [save]);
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
    void Promise.all(WORK_KINDS.map(async kind => {
      const items: DashboardWorkItem[] = []; let after: string | null = null;
      const cursors = new Set<string>();
      for (let index = 0; index < pageCounts[kind]; index++) {
        if (!current) return null;
        const page = await work.read(kind, after ?? undefined); items.push(...page.items); after = page.next_after;
        if (!after) break;
        if (cursors.has(after)) throw new Error('DASHBOARD_CURSOR_STALLED'); cursors.add(after);
      }
      return { kind, items: [...new Map(items.map(item => [item.id, item])).values()], next_after: after };
    })).then(values => { if (current) setPages(Object.fromEntries(values.filter(value => value !== null).map(value => [value.kind, { items: value.items, next_after: value.next_after }])) as typeof pages); }).catch(() => { if (current) setWorkError(true); }).finally(() => { if (current) setLoading(false); });
    void work.status().then(value => { if (current) { setSync(value); setSyncError(false); } }).catch(() => { if (current) { setSync(null); setSyncError(true); } });
    return () => { current = false; };
  }, [work, version, pageCounts, view]);
  const change = (value: BentoLayoutItem[]) => {
    if (!layout || JSON.stringify(layout) === JSON.stringify(value)) return;
    setHistory(previous => [...previous.slice(-29), layout]); setFuture([]); setLayout(value); void save(value);
  };
  const travel = (redo: boolean) => {
    const source = redo ? future : history; if (!source.length || !layout) return;
    const next = source[source.length - 1];
    if (redo) { setFuture(source.slice(0,-1)); setHistory(v => [...v, layout]); } else { setHistory(source.slice(0,-1)); setFuture(v => [...v, layout]); }
    setLayout(next); void save(next);
  };
  const openWork = (id?: string) => { void work.open(id).catch(() => setNotice(copy.failed)); };
  const workList = (kind: DashboardWorkKind, rows = pages[kind].items) => <>
    {workError ? <p role="alert">{copy.failed}</p> : !rows.length ? <p className="dashboard-empty">{loading ? copy.loading : copy.empty}</p> : <div className={`dashboard-rows dashboard-work-rows dashboard-work-${kind}`}>{rows.map(item => <button key={item.id} onClick={() => openWork(item.id)}>
      <span className="dashboard-row-heading"><span className="dashboard-row-title">{item.title}</span><span className={`dashboard-state ${item.status}`}>{copy[item.status]}</span></span>
      {item.progress ? <div className="dashboard-report"><span><b>{item.progress.percent}%</b> · {copy.reported}</span><progress aria-label={copy.reported} max={100} value={item.progress.percent} /><div className="dashboard-report-rail" aria-hidden="true">{Array.from({ length: 28 }, (_, index) => <i key={index} className={index < item.progress!.percent / 100 * 28 ? 'on' : undefined} />)}</div><small>{item.progress.basis}</small></div> : kind !== 'task' && <small className="dashboard-unreported">{copy.unreported}</small>}
    </button>)}</div>}
    {pages[kind].next_after && <div className="dashboard-pagination"><small>{copy.partial}</small><button disabled={loading} onClick={() => setPageCounts(value => ({ ...value, [kind]: value[kind] + 1 }))}>{copy.more}</button></div>}
  </>;
  const documents = (values: VaultSummary[]) => values.length ? <div className="dashboard-rows dashboard-document-rows">{values.slice(0,20).map(file => <button key={file.path} onClick={() => setSelected(file)}><Icon name="note" /><span className="dashboard-document-copy"><span className="dashboard-row-title">{displayTitle(file)}</span><small>{file.modifiedAt > 0 ? new Date(file.modifiedAt).toLocaleDateString(dashboardDateLocale(locale)) : copy.unknown}</small></span><Icon name="back" className="dashboard-open-icon" /></button>)}{values.length > 20 && <button onClick={() => setView('cardLibrary')}>{copy.library}</button>}</div> : <p className="dashboard-empty">{snapshot.loading ? copy.loading : copy.empty}</p>;
  const time = yearProgressSnapshot(now), tasks = dashboardWorkRows(pages.task.items);
  const clock = now.toLocaleTimeString('en-GB', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const currentSlot = now.getHours() * 2 + Math.floor(now.getMinutes() / 30);
  const render = (id: DashboardCardId) => {
    switch (id) {
      case 'schedule': return <><time className="dashboard-clock" dateTime={now.toISOString()} aria-label={clock}><span aria-hidden="true">{clock.slice(0,5)}</span><span className="dashboard-seconds" aria-hidden="true">{clock.slice(-2)}</span></time><p className="dashboard-date">{new Intl.DateTimeFormat(dashboardDateLocale(locale), { dateStyle: 'full' }).format(now)}</p><div className="dashboard-day-scale" aria-hidden="true"><span>00:00</span><span>12:00</span><span>24:00</span></div><div className="dashboard-day-rail" aria-hidden="true">{Array.from({ length: 48 }, (_, index) => <i key={index} className={index === currentSlot ? 'current' : index < currentSlot ? 'past' : undefined} />)}</div><div className="dashboard-active-work">{workList('task', tasks.active)}</div><p className="dashboard-note dashboard-schedule-note">{copy.noSchedule}</p></>;
      case 'goals': return workList('goal', dashboardWorkRows(pages.goal.items).unfinished);
      case 'progress': return <><div className="dashboard-year"><span className="dashboard-year-value">{(time.progress.year * 100).toFixed(1)}%</span><span>{time.year}<br />{time.dayOfYear} / {time.daysInYear}</span></div>{(['year','month','week','day'] as const).map(period => <div className="dashboard-period" data-period={period} key={period}><span>{copy[period]}<strong>{(time.progress[period] * 100).toFixed(1)}%</strong></span><div className="dashboard-segments" aria-hidden="true">{Array.from({ length: 50 }, (_, index) => <i key={index} className={index < time.progress[period] * 50 ? 'on' : undefined} />)}</div></div>)}<p className="dashboard-note">{copy.elapsed}</p></>;
      case 'heatmap': return <><div className="dashboard-map-range">{[knowledge.days[0],knowledge.days.at(-1)].map(day => day && <time key={day.date} dateTime={day.date}>{new Date(`${day.date}T12:00:00`).toLocaleDateString(dashboardDateLocale(locale), { year: 'numeric', month: 'short', day: 'numeric' })}</time>)}</div><div className="dashboard-update-map" role="img" aria-label={updateLabel}>{knowledge.days.map(day => <span key={day.date} title={`${day.date} · ${day.count}`} data-level={Math.min(day.count,3)} />)}</div><p className="dashboard-note">{copy.updatesHint}</p></>;
      case 'today': return workList('task', tasks.unfinished);
      case 'action': return workList('project', dashboardWorkRows(pages.project.items).unfinished);
      case 'input': return documents(knowledge.recentMaterials);
      case 'knowledge': return <><dl className="dashboard-counts">{[[copy.cards,knowledge.cards.length],[copy.boards,knowledge.boards.length],[copy.materials,knowledge.materials.length],[copy.notes,knowledge.notes.length]].map(([label,count]) => <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}</dl><button onClick={() => setView('cardLibrary')}>{copy.library}</button><button onClick={() => setView('whiteboards')}>{copy.boards}</button></>;
      case 'review': return <><dl className="dashboard-counts"><div><dt>AI</dt><dd>{knowledge.pendingReview.length}</dd></div><div><dt>{copy.conflicts}</dt><dd>{snapshot.conflicts.length + (sync?.conflict_count ?? 0)}</dd></div></dl><button onClick={() => setView('reviewQueue')}>{copy.reviewQueue}</button><button onClick={() => openWork()}>{copy.work}</button><p className="dashboard-note">{copy.reviewHint}</p></>;
      case 'system': return <><h3>{copy.library}</h3><p>{snapshot.loading ? copy.syncing : snapshot.offline ? copy.offline : copy.local}</p><p>{copy.pending}: {snapshot.pending.length + (snapshot.moves?.length ?? 0)}</p><p>{copy.conflicts}: {snapshot.conflicts.length}</p><h3>{copy.work}</h3>{sync ? <><p>{copy.pending}: {sync.queued}</p><p>{copy.conflicts}: {sync.conflict_count}</p><p>{copy.contact}: {sync.last_contact ? new Date(sync.last_contact).toLocaleString() : copy.unknown}</p>{sync.error && <p role="alert">{copy.failed}</p>}</> : <p>{syncError ? copy.failed : copy.loading}</p>}<p className="dashboard-note">{copy.syncHint}</p></>;
    }
  };
  return <div className="dashboard-shell">
    <header className="dashboard-toolbar"><h1>{copy.title}</h1><nav aria-label={copy.title}>
      {view ? <button onClick={() => { setView(null); reload(); }}><Icon name="back" />{copy.title}</button> : <>
        <button onClick={() => openWork()}>{copy.work}</button><button onClick={() => setView('whiteboards')}>{copy.library}</button>
        {snapshot.catalog.vaults.length > 1 && <select aria-label={copy.library} value={vaultId} onChange={event => { setVaultId(event.target.value); setSelected(null); }}>{snapshot.catalog.vaults.map(vault => <option key={vault.id} value={vault.id}>{vault.name}</option>)}</select>}
        <button onClick={() => { reload(); void store.refresh().catch(() => setNotice(copy.failed)); }} disabled={loading}><Icon name="refresh" />{copy.refresh}</button><button aria-pressed={editing} onClick={() => setEditing(value => !value)}><Icon name="edit" />{editing ? copy.finish : copy.edit}</button>
      </>}
    </nav></header>
    {saveError && <div className="dashboard-alert" role="alert">{copy.saveFailed}<button onClick={() => void save(pendingLayout.current)}>{copy.retry}</button></div>}
    {notice && <div className="dashboard-alert" role="alert">{notice}<button aria-label={copy.finish} onClick={() => setNotice('')}><Icon name="close" /></button></div>}
    {snapshot.error && <p className="dashboard-alert" role="alert">{copy.failed}</p>}
    {view ? <KnowledgeApp key={view} store={store} initialView={view} initialVaultId={vaultId} /> : <main className="dashboard-scroll">
      {editing && <div className="dashboard-layout-toolbar"><p>{copy.keyboard}</p><button disabled={!history.length} onClick={() => travel(false)}><Icon name="undo" />{copy.undo}</button><button disabled={!future.length} onClick={() => travel(true)}><Icon name="redo" />{copy.redo}</button><button onClick={() => { if (layout) setHistory(value => [...value,layout]); setFuture([]); setLayout(normalizeBentoLayout(DEFAULT_BENTO_LAYOUT)); void save(null); }}>{copy.reset}</button></div>}
      {layout ? <DashboardGrid layout={layout} editing={editing} change={change} render={render} copy={copy} /> : <div className="dashboard-empty" role="status">{layoutError ? <>{copy.failed}<button onClick={loadLayout}>{copy.refresh}</button></> : copy.loading}</div>}
    </main>}
    {selected && !view && <div className="document-overlay"><DocumentReader key={`${vaultId}:${selected.path}`} store={store} vaultId={vaultId} file={selected} files={files} startEditing={false} onClose={() => setSelected(null)} onOpen={setSelected} notice={setNotice} /></div>}
  </div>;
}
