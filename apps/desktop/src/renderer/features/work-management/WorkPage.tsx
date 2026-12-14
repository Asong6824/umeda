import { useWorkSync, WorkSyncBanner, WorkSyncInlineStatus } from './WorkSyncPanel';
import { useSearchParams } from 'react-router-dom';
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createId } from '@paralleldrive/cuid2';
import { Check, Circle, Plus, ArrowLeft, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { WorkItem, WorkItemKind, WorkItemSummary, WorkManagementRequest, WorkRecordSummary } from '@cindy/maker-shared/work-management';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Spinner } from '@/components/ui/spinner';
import { useHorizontalResize } from '@/hooks/useHorizontalResize';
import { cn } from '@/lib/utils';
import { toast } from '@/lib/toast';
import { extractIpcError } from '@/utils/ipcError';
import { requestWork, sameWorkOwner, useWorkAvailability, useWorkOwner } from './client';
import { WorkDetailEditor } from './WorkDetailEditor';
import { WorkItemForm } from './WorkItemForm';
import { WorkRecordDetails } from './WorkRecordDetails';
import { WorkResizeHandle } from './WorkResizeHandle';
import { WorkTimeline } from './WorkTimeline';

const KINDS: WorkItemKind[] = ['task', 'project', 'goal'];
const emptyCatalog = (): Record<WorkItemKind, WorkItemSummary[]> => ({ task: [], project: [], goal: [] });
const DETAIL_MIN_WIDTH = 320;
const DETAIL_DEFAULT_WIDTH = 460;
const DETAIL_MAX_FALLBACK = 720;
const LIST_MIN_WIDTH = 280;

function WorkPageContent({ initialId }: { initialId: string | null }) {
  const { t } = useTranslation(), owner = useWorkOwner(), availability = useWorkAvailability(), available = availability === true;
  const [kind, setKind] = useState<WorkItemKind>('task'), [query, setQuery] = useState(''), deferredQuery = useDeferredValue(query);
  const [catalog, setCatalog] = useState(emptyCatalog), [next, setNext] = useState<Partial<Record<WorkItemKind, string | null>>>({});
  const [loading, setLoading] = useState(false), [error, setError] = useState(''), [version, setVersion] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null), [item, setItem] = useState<WorkItem | null>(null);
  const [records, setRecords] = useState<WorkRecordSummary[]>([]), [before, setBefore] = useState<number | null>(null);
  const [detailLoading, setDetailLoading] = useState(false), [editing, setEditing] = useState<{ kind: WorkItemKind; item?: WorkItem } | null>(null);
  const [relatedTasks, setRelatedTasks] = useState<WorkItemSummary[]>([]), [relatedProjects, setRelatedProjects] = useState<WorkItemSummary[]>([]);
  const [relatedNext, setRelatedNext] = useState<string | null>(null);
  const [projectsNext, setProjectsNext] = useState<string | null>(null);
  const [activeRecord, setActiveRecord] = useState<string | null>(null);
  const detailPane = useRef<HTMLElement>(null), workScroll = useRef<HTMLDivElement>(null);
  const [showCompleted, setShowCompleted] = useState(false), [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [view, setView] = useState<'list' | 'timeline'>('list');
  const [timelineLeadingEl, setTimelineLeadingEl] = useState<HTMLDivElement | null>(null);
  const [timelineToolbarEl, setTimelineToolbarEl] = useState<HTMLDivElement | null>(null);
  const [splitContainerWidth, setSplitContainerWidth] = useState(0);
  const maxDetailWidth = splitContainerWidth > 0 ? Math.max(DETAIL_MIN_WIDTH, splitContainerWidth - LIST_MIN_WIDTH) : DETAIL_MAX_FALLBACK;
  const detailResize = useHorizontalResize({
    storageKey: 'umeda.work.detailPaneWidth',
    defaultWidth: DETAIL_DEFAULT_WIDTH,
    minWidth: DETAIL_MIN_WIDTH,
    maxWidth: maxDetailWidth,
    invert: true,
  });
  const sync = useWorkSync(version, available);
  const locks = useRef(new Set<string>()), currentOwner = useRef(owner), pages = useRef<Record<WorkItemKind, number>>({ task: 1, project: 1, goal: 1 });
  const alive = useRef(true);
  const detailIdentity = useRef('');
  detailIdentity.current = `${selectedId}:${version}`;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  currentOwner.current = owner;
  useLayoutEffect(() => {
    if (detailPane.current) detailPane.current.scrollTop = 0;
    if (workScroll.current) workScroll.current.scrollTop = 0;
    setActiveRecord(null);
  }, [selectedId]);
  useLayoutEffect(() => {
    const node = workScroll.current;
    if (!available || !node) return;
    const measure = () => setSplitContainerWidth(node.clientWidth);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(node);
    return () => observer?.disconnect();
  }, [available]);
  const refresh = useCallback(() => setVersion(v => v + 1), []);
  useEffect(() => {
    setCatalog(emptyCatalog()); setNext({}); setSelectedId(initialId); setItem(null); setEditing(null); setRecords([]); setError(''); setRelatedTasks([]); setRelatedProjects([]);
    locks.current.clear(); setBusyIds(new Set());
    pages.current = { task: 1, project: 1, goal: 1 };
  }, [owner.dataOwnerId, owner.ownerGeneration, initialId]);
  useEffect(() => {
    const api = window.electronAPI?.workManagement;
    if (!available || !api) return;
    return api.onChanged(stamp => { if (sameWorkOwner(stamp, currentOwner.current)) refresh(); });
  }, [available, refresh]);
  useEffect(() => {
    if (!available) return;
    let live = true;
    setLoading(true);
    const load = async () => {
      const data = await Promise.all(KINDS.map(async group => {
        const items: WorkItemSummary[] = [];
        let after: string | null | undefined;
        for (let n = 0; n < pages.current[group]; n++) {
          if (!live) return { group, items, after: null };
          const page = await requestWork({ operation: 'list', kind: group, limit: 50, ...(group === kind && deferredQuery.trim() ? { query: deferredQuery.trim() } : {}), ...(after ? { after } : {}) }, owner);
          items.push(...(page.items ?? [])); after = page.next_after;
          if (!after) break;
        }
        return { group, items, after: after ?? null };
      }));
      if (!live || !sameWorkOwner(owner, currentOwner.current)) return;
      setCatalog(Object.fromEntries(data.map(v => [v.group, v.items])) as Record<WorkItemKind, WorkItemSummary[]>);
      setNext(Object.fromEntries(data.map(v => [v.group, v.after]))); setError('');
    };
    void load().catch(() => { if (live) setError(t('umedaWork.loadFailed')); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [available, kind, deferredQuery, version, owner.dataOwnerId, owner.ownerGeneration, t]);
  useEffect(() => {
    if (!available || !selectedId) { setItem(null); return; }
    let live = true;
    setDetailLoading(true);
    void requestWork({ operation: 'get', id: selectedId }, owner).then(async result => {
      if (!live || !sameWorkOwner(owner, currentOwner.current)) return;
      setItem(result.item ?? null); setRecords(result.records ?? []); setBefore(result.next_before_record ?? null);
      setRelatedTasks([]); setRelatedProjects([]); setRelatedNext(null); setProjectsNext(null);
      if (result.item && result.item.kind !== 'task') {
        const filter = result.item.kind === 'project' ? { project_id: selectedId } : { goal_id: selectedId };
        const [tasks, projects] = await Promise.all([requestWork({ operation: 'list', kind: 'task', limit: 50, ...filter }, owner),
          result.item.kind === 'goal' ? requestWork({ operation: 'list', kind: 'project', goal_id: selectedId, limit: 50 }, owner) : Promise.resolve(null)]);
        if (!live || !sameWorkOwner(owner, currentOwner.current)) return;
        setRelatedTasks(tasks.items ?? []); setRelatedNext(tasks.next_after ?? null); setRelatedProjects(projects?.items ?? []); setProjectsNext(projects?.next_after ?? null);
      }
    }).catch(() => { if (live) setError(t('umedaWork.loadFailed')); }).finally(() => { if (live) setDetailLoading(false); });
    return () => { live = false; };
  }, [available, selectedId, version, owner.dataOwnerId, owner.ownerGeneration, t]);
  const save = async (request: WorkManagementRequest) => {
    const result = await requestWork(request, owner);
    if (!alive.current || !sameWorkOwner(owner, currentOwner.current)) throw new Error('Work owner changed');
    refresh(); return result;
  };
  const toggle = async (value: WorkItemSummary) => {
    if (locks.current.has(value.id)) return;
    locks.current.add(value.id); setBusyIds(new Set(locks.current));
    try {
      await save({ operation: 'update', request_id: createId(), summary: t(value.status === 'done' ? 'umedaWork.reopenedSummary' : 'umedaWork.completedSummary', { title: value.title }),
        changes: [{ id: value.id, expected_revision: value.revision, status: value.status === 'done' ? 'todo' : 'done' }] });
    } catch (cause) { if (alive.current && sameWorkOwner(owner, currentOwner.current)) { toast.error(t(extractIpcError(cause)?.code === 'WORK_VERSION_CONFLICT' ? 'umedaWork.conflict' : 'umedaWork.saveFailed')); refresh(); } }
    finally { if (alive.current && sameWorkOwner(owner, currentOwner.current)) { locks.current.delete(value.id); setBusyIds(new Set(locks.current)); } }
  };
  const loadRecords = async () => {
    if (!item || !before || detailLoading) return;
    const identity = detailIdentity.current;
    const current = () => alive.current && identity === detailIdentity.current && sameWorkOwner(owner, currentOwner.current);
    setDetailLoading(true);
    try {
      const result = await requestWork({ operation: 'get', id: item.id, before_record: before }, owner);
      if (current()) { setRecords(old => [...old, ...(result.records ?? [])]); setBefore(result.next_before_record ?? null); }
    } catch { if (current()) toast.error(t('umedaWork.loadFailed')); }
    finally { if (current()) setDetailLoading(false); }
  };
  const selectKind = (value: WorkItemKind) => { setKind(value); setQuery(''); setSelectedId(null); setItem(null); setEditing(null); setShowCompleted(false); pages.current[value] = 1; };
  const openRelated = useCallback((value: Pick<WorkItemSummary, 'id' | 'kind'>) => {
    setKind(value.kind); setQuery(''); setEditing(null);
    // A history record may link back to the object already open at the bottom.
    if (detailPane.current) detailPane.current.scrollTop = 0;
    if (workScroll.current) workScroll.current.scrollTop = 0;
    if (selectedId !== value.id) { setItem(null); setSelectedId(value.id); }
  }, [selectedId]);
  const moreRelated = async (group: 'task' | 'project' = 'task') => {
    const cursor = group === 'task' ? relatedNext : projectsNext;
    if (!item || !cursor || detailLoading) return;
    const identity = detailIdentity.current;
    const current = () => alive.current && identity === detailIdentity.current && sameWorkOwner(owner, currentOwner.current);
    setDetailLoading(true);
    try {
      const result = await requestWork({ operation: 'list', kind: group, limit: 50, after: cursor, ...(item.kind === 'project' ? { project_id: item.id } : { goal_id: item.id }) }, owner);
      if (current()) {
        if (group === 'task') { setRelatedTasks(values => [...values, ...(result.items ?? [])]); setRelatedNext(result.next_after ?? null); }
        else { setRelatedProjects(values => [...values, ...(result.items ?? [])]); setProjectsNext(result.next_after ?? null); }
      }
    } catch { if (current()) toast.error(t('umedaWork.loadFailed')); }
    finally { if (current()) setDetailLoading(false); }
  };
  const targets = useMemo(() => KINDS.flatMap(group => catalog[group]), [catalog]);
  const names = new Map(targets.map(value => [value.id, value.title]));
  const displayed = catalog[kind].filter(value => kind !== 'task' || showCompleted || (value.status !== 'done' && value.status !== 'cancelled'));
  const finished = catalog.task.filter(value => value.status === 'done' || value.status === 'cancelled').length;
  return <section className="flex h-full min-h-0 flex-col bg-[var(--surface)] text-[var(--text-primary)]" aria-label={t('umedaWork.title')}>
    {/* Row 1: compact global chrome — title, quiet inline sync caption, List/Timeline switch, search & primary create */}
    <header className="flex flex-wrap items-center gap-3 border-b border-[var(--border-default)] px-5 py-3">
      <div className="flex min-w-0 items-baseline gap-2.5">
        <h1 className="shrink-0 text-lg font-medium">{t('umedaWork.title')}</h1>
        {available && <WorkSyncInlineStatus sync={sync} />}
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-2.5">
        {available && (
          <>
            <SegmentedControl value={view} onValueChange={setView} aria-label={t('umedaWork.timeline.mode')}
              options={[{ value: 'list', label: t('umedaWork.timeline.list') }, { value: 'timeline', label: t('umedaWork.timeline.title') }]} />
            <div className="w-44 sm:w-52"><Input value={query} onChange={setQuery} maxLength={200} ariaLabel={t('umedaWork.search')} placeholder={t('umedaWork.search')} /></div>
          </>
        )}
        <Button size="sm" disabled={!available} onClick={() => setEditing({ kind })}><Plus size={14} aria-hidden="true" />{t('umedaWork.newItem', { kind: t(`umedaWork.kind.${kind}`) })}</Button>
      </div>
    </header>
    {available && <WorkSyncBanner sync={sync} />}
    {availability === null ? <div className="flex justify-center p-8"><Spinner /></div> : !available ? <div className="p-6 text-sm text-[var(--text-secondary)]">{t('umedaWork.unavailable')}</div> : <>
      {/* Row 2: unified view controls — optional leading calendar button, object kind tabs, active view controls */}
      <div className="flex flex-wrap items-center gap-2.5 border-b border-[var(--border-default)] px-5 py-2">
        {view === 'timeline' && <div ref={setTimelineLeadingEl} className="contents" />}
        <SegmentedControl value={kind} onValueChange={selectKind} aria-label={t('umedaWork.views')}
          options={KINDS.map(value => ({ value, label: t(`umedaWork.tabs.${value}`) }))} />
        {view === 'timeline' ? (
          <div ref={setTimelineToolbarEl} className="flex min-w-0 flex-1 flex-wrap items-center gap-2" />
        ) : (
          kind === 'task' && finished > 0 && (
            <label className="ml-auto flex min-h-8 cursor-pointer items-center gap-2 px-1 text-xs text-[var(--text-secondary)]">
              <input type="checkbox" className="accent-[var(--text-primary)]" checked={showCompleted} onChange={event => setShowCompleted(event.target.checked)} />
              {t('umedaWork.showCompleted', { count: finished })}
            </label>
          )
        )}
      </div>
      {error && <div role="alert" className="flex items-center justify-between gap-2 px-5 py-2.5 text-sm text-[var(--error-fg)]">{error}<Button variant="secondary" onClick={refresh}><RefreshCw size={14} />{t('umedaWork.retry')}</Button></div>}
      <div ref={workScroll} className={cn('flex min-h-0 flex-1 flex-col overflow-y-auto xl:flex-row xl:overflow-hidden', detailResize.isDragging && 'select-none cursor-col-resize')}>
        <div className={cn('min-w-0 flex-1 xl:overflow-y-auto', view === 'timeline' ? 'px-5 pb-4' : 'p-4', selectedId && 'hidden xl:block')}>
          {view === 'timeline' ? <WorkTimeline kind={kind} query={deferredQuery} version={version} selectedId={selectedId} leadingToolbarTarget={timelineLeadingEl} toolbarTarget={timelineToolbarEl}
            onSelect={id => { if (selectedId !== id) { setEditing(null); setItem(null); setSelectedId(id); } }} /> : <>
          {loading && catalog[kind].length === 0 ? <div className="flex justify-center p-8"><Spinner /></div> : displayed.length === 0 ? <div className="py-16 text-center">
            <p className="text-base font-medium">{t(query.trim() ? 'umedaWork.noResults' : 'umedaWork.empty', { kind: t(`umedaWork.kind.${kind}`) })}</p>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">{t('umedaWork.emptyHint')}</p>
          </div> : <ul className="space-y-1" aria-label={t(`umedaWork.tabs.${kind}`)}>{displayed.map(value => <li key={value.id} className={cn('flex items-center gap-1 rounded-lg px-1 hover:bg-[var(--surface-hover)]', selectedId === value.id && 'bg-[var(--surface-chip)]')}>
            {kind === 'task' && <button type="button" role="checkbox" aria-checked={value.status === 'done'} aria-label={t(value.status === 'done' ? 'umedaWork.reopen' : 'umedaWork.complete', { title: value.title })} disabled={busyIds.has(value.id)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-chip)] disabled:opacity-60" onClick={() => { void toggle(value); }}>
              {busyIds.has(value.id) ? <Spinner size={14} /> : value.status === 'done' ? <Check size={17} /> : <Circle size={17} />}
            </button>}
            <button type="button" onClick={() => { if (selectedId !== value.id) { setEditing(null); setItem(null); setSelectedId(value.id); } }} className="flex min-h-16 min-w-0 flex-1 flex-col items-start justify-center gap-1 rounded-lg px-3 py-3 text-left" aria-label={`${value.title} · ${t(`umedaWork.state.${value.status}`)}`} aria-current={selectedId === value.id ? 'true' : undefined}>
              <span className={cn('break-words text-sm font-medium', value.status === 'done' && 'text-[var(--text-tertiary)] line-through')}>{value.title}</span>
              <span className="text-xs text-[var(--text-tertiary)]">{t(`umedaWork.state.${value.status}`)}{value.progress && ` · ${value.progress.percent}%`}</span>
            </button>
          </li>)}</ul>}
          {next[kind] && <div className="mt-4 flex justify-center"><Button variant="secondary" loading={loading} onClick={() => { pages.current[kind]++; refresh(); }}>{t('umedaWork.more')}</Button></div>}
          </>}
        </div>
        {selectedId && <aside ref={detailPane} style={{ '--work-detail-w': `${detailResize.width}px` } as CSSProperties} className="relative min-w-0 flex-1 border-t border-[var(--border-default)] p-6 xl:w-[var(--work-detail-w)] xl:flex-none xl:shrink-0 xl:overflow-y-auto xl:border-t-0 xl:border-l" aria-label={t('umedaWork.details')}>
          <WorkResizeHandle
            label={t('umedaWork.resize.detail')}
            value={detailResize.width}
            min={DETAIL_MIN_WIDTH}
            max={maxDetailWidth}
            isDragging={detailResize.isDragging}
            invert
            className="hidden -left-1 xl:block"
            onDragStart={detailResize.handleDragStart}
            onReset={detailResize.resetWidth}
            onChange={detailResize.setWidth}
          />
          {!item ? (
            <>
              <div className="mb-5 flex items-center justify-between gap-2">
                <Button variant="secondary" onClick={() => { setSelectedId(null); setItem(null); }}>
                  <ArrowLeft size={14} />{t('umedaWork.back')}
                </Button>
              </div>
              {detailLoading ? <Spinner /> : null}
            </>
          ) : (
            <WorkDetailEditor
              key={`${item.id}:${owner.dataOwnerId}:${owner.ownerGeneration}`}
              item={item}
              catalog={catalog}
              names={names}
              relatedProjects={relatedProjects}
              relatedTasks={relatedTasks}
              projectsNext={projectsNext}
              relatedNext={relatedNext}
              records={records}
              before={before}
              detailLoading={detailLoading}
              busyIds={busyIds}
              save={save}
              onBack={() => { setSelectedId(null); setItem(null); }}
              onToggleTask={value => { void toggle(value); }}
              onOpenRelated={openRelated}
              onSelectId={id => { setItem(null); setSelectedId(id); }}
              onMoreRelated={group => { void moreRelated(group); }}
              onLoadRecords={() => { void loadRecords(); }}
              onOpenRecord={setActiveRecord}
            />
          )}
        </aside>}
      </div>
    </>}
    {editing && <WorkItemForm key={`${editing.item?.id ?? 'new'}:${owner.dataOwnerId}:${owner.ownerGeneration}`} {...editing} catalog={catalog} save={save} close={id => { setEditing(null); if (id) { setSelectedId(id); refresh(); } }} />}
    {activeRecord && <WorkRecordDetails key={activeRecord} requestId={activeRecord} targets={targets} close={() => setActiveRecord(null)} openItem={openRelated} />}
  </section>;
}

/** The owner fence remounts the entire editor before a new account can paint. */
export function WorkPage({ initialId = null }: { initialId?: string | null }) {
  const owner = useWorkOwner();
  return <WorkPageContent key={`${owner.dataOwnerId}:${owner.ownerGeneration}`} initialId={initialId} />;
}
export function WorkRoute() {
  const [params] = useSearchParams(), id = params.get('item');
  return <WorkPage initialId={id && id.length <= 200 ? id : null} />;
}
