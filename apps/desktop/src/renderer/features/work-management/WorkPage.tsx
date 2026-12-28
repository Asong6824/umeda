import { useWorkSync, WorkSyncBanner, WorkSyncInlineStatus } from './WorkSyncPanel';
import { useSearchParams } from 'react-router-dom';
import { Suspense, lazy, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createId } from '@paralleldrive/cuid2';
import { Check, Circle, Plus, ArrowLeft, RefreshCw, RotateCcw, Search, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { WorkItem, WorkItemKind, WorkItemStatus, WorkItemSummary, WorkManagementRequest, WorkRecordSummary, WorkTrashedParent } from '@umeda/maker-shared/work-management';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Spinner } from '@/components/ui/spinner';
import { useHorizontalResize } from '@/hooks/useHorizontalResize';
import { cn } from '@/lib/utils';
import { toast } from '@/lib/toast';
import { extractIpcError } from '@/utils/ipcError';
import { requestWork, sameWorkOwner, useWorkAvailability, useWorkOwner } from './client';
import { PROJECT_SLOT_VAR, buildGoalSlotMap, buildProjectSlotMap, workProjectPaletteSlot } from './timelineModel';
import { WorkItemForm } from './WorkItemForm';
import { WorkResizeHandle } from './WorkResizeHandle';

// Code-split heavy detail editor (CodeMirror 6 + Lezer + KOS links), Timeline, and
// Record details (react-markdown + KaTeX) so opening /work (list view) stays instant.
const WorkDetailEditor = lazy(() =>
  import('./WorkDetailEditor').then(m => ({ default: m.WorkDetailEditor })),
);
const WorkTimeline = lazy(() =>
  import('./WorkTimeline').then(m => ({ default: m.WorkTimeline })),
);
const WorkRecordDetails = lazy(() =>
  import('./WorkRecordDetails').then(m => ({ default: m.WorkRecordDetails })),
);

let detailEditorPreloaded = false;
function preloadWorkDetailEditor(): void {
  if (detailEditorPreloaded) return;
  detailEditorPreloaded = true;
  void import('./WorkDetailEditor').catch(() => {
    detailEditorPreloaded = false;
  });
}

let timelinePreloaded = false;
function preloadWorkTimeline(): void {
  if (timelinePreloaded) return;
  timelinePreloaded = true;
  void import('./WorkTimeline').catch(() => {
    timelinePreloaded = false;
  });
}

function LazyPaneFallback() {
  return (
    <div className="flex justify-center py-14">
      <Spinner />
    </div>
  );
}

const KINDS: WorkItemKind[] = ['task', 'project', 'goal'];
type WorkTab = WorkItemKind | 'trash';
type WorkConfirmAction =
  | { type: 'trash'; item: Pick<WorkItem, 'id' | 'title' | 'revision'> }
  | { type: 'purge'; item: Pick<WorkItem, 'id' | 'title'> }
  | { type: 'emptyTrash'; count: number };
const LIST_STATUS_FILTERS: readonly ('all' | 'doing' | 'blocked' | 'todo')[] = ['all', 'doing', 'blocked', 'todo'];
const STATUS_COLOR_VAR: Record<WorkItemStatus, string> = {
  todo: 'var(--work-status-todo)',
  doing: 'var(--work-status-doing)',
  done: 'var(--work-status-done)',
  blocked: 'var(--work-status-blocked)',
  cancelled: 'var(--work-status-cancelled)',
};
const emptyCatalog = (): Record<WorkItemKind, WorkItemSummary[]> => ({ task: [], project: [], goal: [] });
const DETAIL_MIN_WIDTH = 320;
const DETAIL_DEFAULT_WIDTH = 460;
const DETAIL_MAX_FALLBACK = 720;
const LIST_MIN_WIDTH = 280;

function WorkPageContent({ initialId }: { initialId: string | null }) {
  const { t } = useTranslation(), owner = useWorkOwner(), availability = useWorkAvailability(), available = availability === true;
  const [kind, setKind] = useState<WorkItemKind>('task'), [activeTab, setActiveTab] = useState<WorkTab>('task'), [query, setQuery] = useState(''), deferredQuery = useDeferredValue(query);
  const [catalog, setCatalog] = useState(emptyCatalog), [trashedItems, setTrashedItems] = useState<WorkItemSummary[]>([]), [next, setNext] = useState<Partial<Record<WorkItemKind, string | null>>>({});
  const [loading, setLoading] = useState(false), [error, setError] = useState(''), [version, setVersion] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(initialId), [item, setItem] = useState<WorkItem | null>(null), [itemTrashedParents, setItemTrashedParents] = useState<WorkTrashedParent[]>([]);
  const [confirmAction, setConfirmAction] = useState<WorkConfirmAction | null>(null), [confirmBusy, setConfirmBusy] = useState(false);
  const [records, setRecords] = useState<WorkRecordSummary[]>([]), [before, setBefore] = useState<number | null>(null);
  const [detailLoading, setDetailLoading] = useState(false), [editing, setEditing] = useState<{ kind: WorkItemKind; item?: WorkItem } | null>(null);
  const [relatedTasks, setRelatedTasks] = useState<WorkItemSummary[]>([]), [relatedProjects, setRelatedProjects] = useState<WorkItemSummary[]>([]);
  const [relatedNext, setRelatedNext] = useState<string | null>(null);
  const [projectsNext, setProjectsNext] = useState<string | null>(null);
  const [activeRecord, setActiveRecord] = useState<string | null>(null);
  const detailPane = useRef<HTMLElement>(null), workScroll = useRef<HTMLDivElement>(null);
  const [showCompleted, setShowCompleted] = useState(false), [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [listStatusFilter, setListStatusFilter] = useState<'all' | 'doing' | 'blocked' | 'todo'>('all');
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
  const loadedStampRef = useRef<string | null>(null);
  const filteredTabRef = useRef<WorkTab | null>(null);
  const loadedDetailIdRef = useRef<string | null>(null);
  const prevResetKeyRef = useRef(`${owner.dataOwnerId ?? ''}:${owner.ownerGeneration ?? 0}:${initialId ?? ''}`);
  const refresh = useCallback(() => setVersion(v => v + 1), []);
  useEffect(() => {
    const resetKey = `${owner.dataOwnerId ?? ''}:${owner.ownerGeneration ?? 0}:${initialId ?? ''}`;
    if (prevResetKeyRef.current === resetKey) return;
    prevResetKeyRef.current = resetKey;
    setCatalog(emptyCatalog()); setTrashedItems([]); setNext({}); setSelectedId(initialId); setItem(null); setItemTrashedParents([]); setEditing(null); setRecords([]); setError(''); setRelatedTasks([]); setRelatedProjects([]); setConfirmAction(null);
    locks.current.clear(); setBusyIds(new Set());
    pages.current = { task: 1, project: 1, goal: 1 };
    loadedStampRef.current = null;
    filteredTabRef.current = null;
    loadedDetailIdRef.current = null;
  }, [owner.dataOwnerId, owner.ownerGeneration, initialId]);
  useEffect(() => {
    if (selectedId) preloadWorkDetailEditor();
  }, [selectedId]);
  useEffect(() => {
    const api = window.electronAPI?.workManagement;
    if (!available || !api) return;
    return api.onChanged(stamp => { if (sameWorkOwner(stamp, currentOwner.current)) refresh(); });
  }, [available, refresh]);
  // Clear search immediately when query is emptied (e.g. tab switch) so a stale
  // deferredQuery never leaks into the newly selected tab for one frame.
  const trimmedQuery = query.trim() ? deferredQuery.trim() : '';
  const searchTab: WorkTab | null = trimmedQuery ? activeTab : null;
  useEffect(() => {
    if (!available) return;
    const ownerVersionStamp = `${owner.dataOwnerId ?? ''}:${owner.ownerGeneration ?? 0}:${version}`;
    const fullReload = loadedStampRef.current !== ownerVersionStamp;
    const tabsToLoad = new Set<WorkTab>();
    if (fullReload) {
      for (const group of KINDS) tabsToLoad.add(group);
      tabsToLoad.add('trash');
    } else {
      if (filteredTabRef.current) tabsToLoad.add(filteredTabRef.current);
      if (searchTab) tabsToLoad.add(searchTab);
    }
    if (tabsToLoad.size === 0) return;

    let live = true;
    setLoading(true);
    const kindsToLoad = KINDS.filter(group => tabsToLoad.has(group));
    const shouldLoadTrash = tabsToLoad.has('trash');
    const load = async () => {
      const [data, trashPage] = await Promise.all([
        Promise.all(kindsToLoad.map(async group => {
          const items: WorkItemSummary[] = [];
          let after: string | null | undefined;
          const groupQuery = searchTab === group ? trimmedQuery : '';
          for (let n = 0; n < pages.current[group]; n++) {
            if (!live) return { group, items, after: null };
            const page = await requestWork({ operation: 'list', kind: group, limit: 50, ...(groupQuery ? { query: groupQuery } : {}), ...(after ? { after } : {}) }, owner);
            items.push(...(page.items ?? [])); after = page.next_after;
            if (!after) break;
          }
          return { group, items, after: after ?? null };
        })),
        shouldLoadTrash
          ? requestWork({ operation: 'list', trashed: true, limit: 50, ...(searchTab === 'trash' ? { query: trimmedQuery } : {}) }, owner)
              .catch(cause => {
                if (searchTab === 'trash') throw cause;
                return { items: [] as WorkItemSummary[] };
              })
          : Promise.resolve(null),
      ]);
      if (!live || !sameWorkOwner(owner, currentOwner.current)) return;
      if (fullReload) {
        setCatalog(Object.fromEntries(data.map(v => [v.group, v.items])) as Record<WorkItemKind, WorkItemSummary[]>);
        setNext(Object.fromEntries(data.map(v => [v.group, v.after])));
      } else if (data.length > 0) {
        setCatalog(prev => {
          const updated = { ...prev };
          for (const entry of data) updated[entry.group] = entry.items;
          return updated;
        });
        setNext(prev => {
          const updated = { ...prev };
          for (const entry of data) updated[entry.group] = entry.after;
          return updated;
        });
      }
      if (trashPage !== null) setTrashedItems(trashPage.items ?? []);
      loadedStampRef.current = ownerVersionStamp;
      filteredTabRef.current = searchTab;
      setError('');
    };
    void load().catch(() => {
      if (live) {
        loadedStampRef.current = null;
        setError(t('umedaWork.loadFailed'));
      }
    }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [available, searchTab, trimmedQuery, version, owner.dataOwnerId, owner.ownerGeneration, t]);
  useEffect(() => {
    if (!available || !selectedId) {
      loadedDetailIdRef.current = null;
      setItem(null);
      setItemTrashedParents([]);
      return;
    }
    let live = true;
    const isSameItemRefresh = loadedDetailIdRef.current === selectedId;
    if (!isSameItemRefresh) setDetailLoading(true);
    void requestWork({ operation: 'get', id: selectedId }, owner).then(async result => {
      if (!live || !sameWorkOwner(owner, currentOwner.current)) return;
      loadedDetailIdRef.current = selectedId;
      setItem(result.item ?? null); setItemTrashedParents(result.trashed_parents ?? []); setRecords(result.records ?? []); setBefore(result.next_before_record ?? null);
      if (result.item && result.item.kind !== 'task') {
        // Keep existing related lists visible during same-item background refreshes (e.g. autosave)
        // so the detail pane never collapses and re-expands underneath the editor.
        if (!isSameItemRefresh) {
          setRelatedTasks([]); setRelatedProjects([]); setRelatedNext(null); setProjectsNext(null);
        }
        const filter = result.item.kind === 'project' ? { project_id: selectedId } : { goal_id: selectedId };
        const [tasks, projects] = await Promise.all([requestWork({ operation: 'list', kind: 'task', limit: 50, ...filter }, owner),
          result.item.kind === 'goal' ? requestWork({ operation: 'list', kind: 'project', goal_id: selectedId, limit: 50 }, owner) : Promise.resolve(null)]);
        if (!live || !sameWorkOwner(owner, currentOwner.current)) return;
        setRelatedTasks(tasks.items ?? []); setRelatedNext(tasks.next_after ?? null); setRelatedProjects(projects?.items ?? []); setProjectsNext(projects?.next_after ?? null);
      } else {
        setRelatedTasks([]); setRelatedProjects([]); setRelatedNext(null); setProjectsNext(null);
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
  const moveItemToTrash = async (target: Pick<WorkItem, 'id' | 'title' | 'revision'>) => {
    await save({
      operation: 'update',
      request_id: createId(),
      summary: t('umedaWork.trash.trashedSummary', { title: target.title }),
      changes: [{ id: target.id, expected_revision: target.revision, trashed: true }],
    });
    if (selectedId === target.id) { setSelectedId(null); setItem(null); setItemTrashedParents([]); }
    toast.success(t('umedaWork.trash.trashedNotice'));
  };
  const restoreItemFromTrash = async (target: Pick<WorkItem, 'id' | 'title' | 'revision'>) => {
    if (locks.current.has(target.id)) return;
    locks.current.add(target.id); setBusyIds(new Set(locks.current));
    try {
      await save({
        operation: 'update',
        request_id: createId(),
        summary: t('umedaWork.trash.restoredSummary', { title: target.title }),
        changes: [{ id: target.id, expected_revision: target.revision, trashed: false }],
      });
      toast.success(t('umedaWork.trash.restoredNotice'));
    } catch (cause) {
      if (alive.current && sameWorkOwner(owner, currentOwner.current)) {
        toast.error(t(extractIpcError(cause)?.code === 'WORK_VERSION_CONFLICT' ? 'umedaWork.conflict' : 'umedaWork.saveFailed'));
        refresh();
      }
    } finally {
      if (alive.current && sameWorkOwner(owner, currentOwner.current)) { locks.current.delete(target.id); setBusyIds(new Set(locks.current)); }
    }
  };
  const detachTrashedParents = async (
    target: Pick<WorkItem, 'id' | 'title' | 'revision' | 'project_ids' | 'goal_ids'>,
    parents: WorkTrashedParent[],
  ) => {
    if (locks.current.has(target.id)) return;
    locks.current.add(target.id); setBusyIds(new Set(locks.current));
    try {
      const dropIds = new Set(parents.map(p => p.id));
      const nextProjects = (target.project_ids ?? []).filter(pid => !dropIds.has(pid));
      const nextGoals = (target.goal_ids ?? []).filter(gid => !dropIds.has(gid));
      await save({
        operation: 'update',
        request_id: createId(),
        summary: t('umedaWork.trash.detachedSummary', { title: target.title }),
        changes: [{ id: target.id, expected_revision: target.revision, project_ids: nextProjects, goal_ids: nextGoals }],
      });
      toast.success(t('umedaWork.trash.convertedNotice'));
    } catch (cause) {
      if (alive.current && sameWorkOwner(owner, currentOwner.current)) {
        toast.error(t(extractIpcError(cause)?.code === 'WORK_VERSION_CONFLICT' ? 'umedaWork.conflict' : 'umedaWork.saveFailed'));
        refresh();
      }
    } finally {
      if (alive.current && sameWorkOwner(owner, currentOwner.current)) { locks.current.delete(target.id); setBusyIds(new Set(locks.current)); }
    }
  };
  const restoreTrashedParent = async (parent: WorkTrashedParent) => {
    const match = trashedItems.find(entry => entry.id === parent.id);
    if (match) { await restoreItemFromTrash(match); return; }
    try {
      const detail = await requestWork({ operation: 'get', id: parent.id }, owner);
      if (detail.item) await restoreItemFromTrash(detail.item);
    } catch { toast.error(t('umedaWork.loadFailed')); }
  };
  const executeConfirmedAction = async () => {
    if (!confirmAction || confirmBusy) return;
    setConfirmBusy(true);
    try {
      if (confirmAction.type === 'trash') {
        await moveItemToTrash(confirmAction.item);
      } else if (confirmAction.type === 'purge') {
        await save({ operation: 'purge', request_id: createId(), item_ids: [confirmAction.item.id] });
        if (selectedId === confirmAction.item.id) { setSelectedId(null); setItem(null); setItemTrashedParents([]); }
        toast.success(t('umedaWork.trash.purgedNotice'));
      } else {
        await save({ operation: 'purge', request_id: createId(), all: true });
        if (selectedId && trashedItems.some(entry => entry.id === selectedId)) { setSelectedId(null); setItem(null); setItemTrashedParents([]); }
        toast.success(t('umedaWork.trash.purgedNotice'));
      }
      setConfirmAction(null);
    } catch (cause) {
      if (alive.current && sameWorkOwner(owner, currentOwner.current)) {
        toast.error(t(extractIpcError(cause)?.code === 'WORK_VERSION_CONFLICT' ? 'umedaWork.conflict' : 'umedaWork.saveFailed'));
        refresh();
      }
    } finally {
      if (alive.current) setConfirmBusy(false);
    }
  };
  const selectTab = (value: WorkTab) => {
    setActiveTab(value);
    if (value !== 'trash') setKind(value);
    else setView('list');
    setQuery('');
    setSelectedId(null);
    setItem(null);
    setItemTrashedParents([]);
    setEditing(null);
    setShowCompleted(false);
    setListStatusFilter('all');
  };
  const openRelated = useCallback((value: Pick<WorkItemSummary, 'id' | 'kind'>) => {
    setActiveTab(value.kind); setKind(value.kind); setQuery(''); setEditing(null);
    if (detailPane.current) detailPane.current.scrollTop = 0;
    if (workScroll.current) workScroll.current.scrollTop = 0;
    if (selectedId !== value.id) { setItem(null); setItemTrashedParents([]); setSelectedId(value.id); }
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
  const names = useMemo(() => new Map(targets.map(value => [value.id, value.title])), [targets]);
  const projectById = useMemo(() => new Map(catalog.project.map(value => [value.id, value])), [catalog.project]);
  const projectSlotMap = useMemo(() => buildProjectSlotMap(catalog.project), [catalog.project]);
  const goalSlotMap = useMemo(() => buildGoalSlotMap(catalog.goal), [catalog.goal]);

  const displayed = useMemo(
    () =>
      catalog[kind].filter(value => {
        if (kind === 'task' && !showCompleted && (value.status === 'done' || value.status === 'cancelled')) return false;
        if (listStatusFilter !== 'all' && value.status !== listStatusFilter) return false;
        return true;
      }),
    [catalog, kind, showCompleted, listStatusFilter],
  );
  const finished = useMemo(
    () => catalog.task.filter(value => value.status === 'done' || value.status === 'cancelled').length,
    [catalog.task],
  );

  const groupedTasks = useMemo(() => {
    if (kind !== 'task') return [];
    const projectOrder = new Map(catalog.project.map((project, index) => [project.id, index]));
    const trashedProjectMap = new Map<string, WorkTrashedParent>();
    for (const value of displayed) {
      for (const parent of value.trashed_parents ?? []) {
        if (parent.kind === 'project') trashedProjectMap.set(parent.id, parent);
      }
    }
    const buckets = new Map<string, WorkItemSummary[]>();
    for (const value of displayed) {
      const primaryProjectId = value.project_ids?.find(pid => projectById.has(pid))
        ?? value.project_ids?.find(pid => trashedProjectMap.has(pid))
        ?? '';
      const list = buckets.get(primaryProjectId);
      if (list) list.push(value); else buckets.set(primaryProjectId, [value]);
    }
    return [...buckets.entries()]
      .sort(([a], [b]) => {
        if (a === '') return 1;
        if (b === '') return -1;
        const aTrashed = trashedProjectMap.has(a) && !projectById.has(a);
        const bTrashed = trashedProjectMap.has(b) && !projectById.has(b);
        if (aTrashed !== bTrashed) return aTrashed ? 1 : -1;
        return (projectOrder.get(a) ?? 0) - (projectOrder.get(b) ?? 0) || (a < b ? -1 : 1);
      })
      .map(([projectId, groupItems]) => {
        const project = projectId ? projectById.get(projectId) : undefined;
        const trashedProject = !project && projectId ? trashedProjectMap.get(projectId) : undefined;
        const slot = project ? workProjectPaletteSlot(project.id, projectSlotMap) : 'neutral';
        return {
          key: projectId || 'ungrouped',
          title: project ? project.title : trashedProject ? trashedProject.title : t('umedaWork.timeline.ungrouped'),
          ungrouped: !project && !trashedProject,
          trashedParent: trashedProject ?? null,
          color: PROJECT_SLOT_VAR[slot],
          items: groupItems,
        };
      });
  }, [kind, displayed, catalog.project, projectById, projectSlotMap, t]);

  const renderRow = (value: WorkItemSummary, leadingColor?: string) => {
    const isSelected = selectedId === value.id;
    const isDone = value.status === 'done';
    const trashedParents = value.trashed_parents ?? [];
    return (
      <li
        key={value.id}
        className={cn(
          'flex min-h-[48px] flex-col gap-1.5 border-l-2 px-4 py-2 transition-colors',
          isSelected
            ? 'border-l-[var(--accent-emphasis)] bg-[var(--surface-hover-soft)]'
            : 'border-l-transparent hover:bg-[var(--surface-hover-soft)]',
        )}
      >
        <div className="flex items-center gap-2.5">
          {kind === 'task' ? (
            <button
              type="button"
              role="checkbox"
              aria-checked={isDone}
              aria-label={t(isDone ? 'umedaWork.reopen' : 'umedaWork.complete', { title: value.title })}
              disabled={busyIds.has(value.id)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-chip)] hover:text-[var(--accent-emphasis)] disabled:opacity-60 focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
              onClick={() => { void toggle(value); }}
            >
              {busyIds.has(value.id) ? <Spinner size={14} /> : isDone ? <Check size={15} /> : <Circle size={15} />}
            </button>
          ) : leadingColor ? (
            <span
              aria-hidden="true"
              className="mr-1 h-3.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: leadingColor }}
            />
          ) : null}
          <button
            type="button"
            onMouseEnter={preloadWorkDetailEditor}
            onFocus={preloadWorkDetailEditor}
            onClick={() => { if (selectedId !== value.id) { setEditing(null); setItem(null); setItemTrashedParents([]); setSelectedId(value.id); } }}
            className="flex min-w-0 flex-1 items-center justify-between gap-3 rounded-lg py-1 text-left focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
            aria-label={`${value.title} · ${t(`umedaWork.state.${value.status}`)}`}
            aria-current={isSelected ? 'true' : undefined}
          >
            <span className={cn('truncate text-14 font-normal text-[var(--text-primary)]', isDone && 'text-[var(--text-tertiary)] line-through')}>
              {value.title}
            </span>
            <span className="flex shrink-0 items-center gap-2.5">
              {value.progress && (
                <span className="font-mono text-12 tabular-nums text-[var(--text-secondary)]">
                  {value.progress.percent}%
                </span>
              )}
              <span
                className="inline-flex items-center rounded-full bg-[var(--surface-elevated-soft)] px-2 py-0.5 text-11 font-medium"
                style={{ color: STATUS_COLOR_VAR[value.status] }}
              >
                {t(`umedaWork.state.${value.status}`)}
              </span>
            </span>
          </button>
        </div>
        {trashedParents.length > 0 && (
          <div className={cn('flex flex-wrap items-center gap-2 text-11', kind === 'task' && 'pl-9')}>
            {trashedParents.map(parent => (
              <span
                key={parent.id}
                className="inline-flex items-center gap-1 rounded bg-[var(--surface-chip)] px-1.5 py-0.5 text-[var(--text-tertiary)]"
              >
                <span className="line-through">{parent.title}</span>
                <span>· {t('umedaWork.trash.parentTrashedBadge')}</span>
              </span>
            ))}
            <button
              type="button"
              disabled={busyIds.has(value.id)}
              onClick={() => {
                void detachTrashedParents(
                  { id: value.id, title: value.title, revision: value.revision, project_ids: value.project_ids ?? [], goal_ids: value.goal_ids ?? [] },
                  trashedParents,
                );
              }}
              className="rounded px-1.5 py-0.5 font-medium text-[var(--accent-emphasis)] hover:bg-[var(--surface-chip)] disabled:opacity-50 focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
            >
              {value.kind === 'task' ? t('umedaWork.trash.convertToStandalone') : t('umedaWork.trash.detachDeletedParent')}
            </button>
            <button
              type="button"
              disabled={busyIds.has(value.id)}
              onClick={() => setConfirmAction({ type: 'trash', item: { id: value.id, title: value.title, revision: value.revision } })}
              className="rounded px-1.5 py-0.5 font-medium text-[var(--error-fg)] hover:bg-[var(--surface-chip)] disabled:opacity-50 focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
            >
              {t('umedaWork.trash.moveToTrash')}
            </button>
          </div>
        )}
      </li>
    );
  };

  return <section className="flex h-full min-h-0 flex-col bg-[var(--surface)] text-[var(--text-primary)]" aria-label={t('umedaWork.title')}>
    {/* Single-row editorial header: title + sync status + underline object tabs on left; view switch + search + CTA on right */}
    <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border-default)] bg-[var(--surface)] px-7 py-3">
      <div className="flex min-w-0 flex-wrap items-center gap-6">
        <h1 className="shrink-0 text-18 font-semibold tracking-tight text-[var(--text-primary)]">{t('umedaWork.title')}</h1>

        {available && (
          <div role="radiogroup" aria-label={t('umedaWork.views')} className="flex items-center gap-5">
            {KINDS.map(value => {
              const active = activeTab === value;
              return (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-label={t(`umedaWork.tabs.${value}`)}
                  onClick={() => selectTab(value)}
                  className={cn(
                    'flex items-center gap-1.5 border-b-2 pb-1 pt-0.5 text-13 transition-colors focus-visible:outline focus-visible:outline-[var(--focus-ring)]',
                    active
                      ? 'border-[var(--accent-emphasis)] font-medium text-[var(--text-primary)]'
                      : 'border-transparent font-normal text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                  )}
                >
                  <span>{t(`umedaWork.tabs.${value}`)}</span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      'font-mono text-12 tabular-nums',
                      active ? 'text-[var(--accent-emphasis)]' : 'text-[var(--text-tertiary)]',
                    )}
                  >
                    {catalog[value].length}
                  </span>
                </button>
              );
            })}
            <button
              type="button"
              role="radio"
              aria-checked={activeTab === 'trash'}
              aria-label={t('umedaWork.trash.tab')}
              onClick={() => selectTab('trash')}
              className={cn(
                'flex items-center gap-1.5 border-b-2 pb-1 pt-0.5 text-13 transition-colors focus-visible:outline focus-visible:outline-[var(--focus-ring)]',
                activeTab === 'trash'
                  ? 'border-[var(--accent-emphasis)] font-medium text-[var(--text-primary)]'
                  : 'border-transparent font-normal text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
              )}
            >
              <Trash2 size={13} aria-hidden="true" />
              <span>{t('umedaWork.trash.tab')}</span>
              <span
                aria-hidden="true"
                className={cn(
                  'font-mono text-12 tabular-nums',
                  activeTab === 'trash' ? 'text-[var(--accent-emphasis)]' : 'text-[var(--text-tertiary)]',
                )}
              >
                {trashedItems.length}
              </span>
            </button>
          </div>
        )}
        {/* Place inline sync caption after the object tabs so queued↔saved caption changes never shift the tabs. */}
        {available && <WorkSyncInlineStatus sync={sync} />}
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        {available && activeTab !== 'trash' && (
          <>
            <div onMouseEnter={preloadWorkTimeline} onFocus={preloadWorkTimeline}>
              <SegmentedControl
                value={view}
                onValueChange={setView}
                aria-label={t('umedaWork.timeline.mode')}
                height={32}
                optionHeight={26}
                options={[{ value: 'list', label: t('umedaWork.timeline.list') }, { value: 'timeline', label: t('umedaWork.timeline.title') }]}
              />
            </div>
            <div className="relative w-44 sm:w-52">
              <Search size={14} className="pointer-events-none absolute left-3 top-1/2 z-[1] -translate-y-1/2 text-[var(--text-secondary)]" aria-hidden="true" />
              <Input
                size="sm"
                value={query}
                onChange={setQuery}
                maxLength={200}
                ariaLabel={t('umedaWork.search')}
                placeholder={t('umedaWork.search')}
                inputClassName="pl-8"
              />
            </div>
          </>
        )}
        {activeTab === 'trash' ? (
          trashedItems.length > 0 && (
            <Button size="sm" variant="secondary" tone="danger" onClick={() => setConfirmAction({ type: 'emptyTrash', count: trashedItems.length })}>
              <Trash2 size={14} aria-hidden="true" />
              {t('umedaWork.trash.emptyTrash')}
            </Button>
          )
        ) : (
          <Button size="sm" disabled={!available} onClick={() => setEditing({ kind })}>
            <Plus size={14} aria-hidden="true" />
            {t('umedaWork.newItem', { kind: t(`umedaWork.kind.${kind}`) })}
          </Button>
        )}
      </div>
    </header>

    {available && <WorkSyncBanner sync={sync} />}
    {availability === null ? <div className="flex justify-center p-8"><Spinner /></div> : !available ? <div className="p-6 text-14 text-[var(--text-secondary)]">{t('umedaWork.unavailable')}</div> : <>
      {/* Slim contextual micro-toolbar only in Timeline mode; List mode keeps filters quiet inline */}
      {view === 'timeline' && (
        <div className="flex min-h-10 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-default)] bg-[var(--surface)] px-7 py-1">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <div ref={setTimelineLeadingEl} className="contents" />
            <div ref={setTimelineToolbarEl} className="flex min-w-0 flex-1 flex-wrap items-center gap-2" />
          </div>
        </div>
      )}

      {error && <div role="alert" className="flex items-center justify-between gap-2 border-b border-[var(--border-default)] px-7 py-2.5 text-14 text-[var(--error-fg)]">{error}<Button variant="secondary" onClick={refresh}><RefreshCw size={14} />{t('umedaWork.retry')}</Button></div>}

      <div ref={workScroll} className={cn('flex min-h-0 flex-1 flex-col overflow-y-auto xl:flex-row xl:overflow-hidden', detailResize.isDragging && 'select-none cursor-col-resize')}>
        <div className={cn('min-w-0 flex-1 xl:overflow-y-auto', view === 'timeline' ? 'px-5 pb-4' : 'px-7 pb-8 pt-4', selectedId && 'hidden xl:block')}>
          {activeTab === 'trash' ? (
            trashedItems.length === 0 ? (
              <div className="px-6 py-16 text-center">
                <p className="text-16 font-medium text-[var(--text-primary)]">{t('umedaWork.trash.empty')}</p>
                <p className="mt-2 text-13 text-[var(--text-secondary)]">{t('umedaWork.trash.emptyHint')}</p>
              </div>
            ) : (
              <ul
                aria-label={t('umedaWork.trash.tab')}
                className="divide-y divide-[var(--border-default)] overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)]"
              >
                {trashedItems.map(entry => {
                  const isSelected = selectedId === entry.id;
                  return (
                    <li
                      key={entry.id}
                      className={cn(
                        'flex min-h-[52px] items-center justify-between gap-3 border-l-2 px-4 py-2.5 transition-colors',
                        isSelected
                          ? 'border-l-[var(--accent-emphasis)] bg-[var(--surface-hover-soft)]'
                          : 'border-l-transparent hover:bg-[var(--surface-hover-soft)]',
                      )}
                    >
                      <button
                        type="button"
                        onMouseEnter={preloadWorkDetailEditor}
                        onFocus={preloadWorkDetailEditor}
                        onClick={() => { if (selectedId !== entry.id) { setEditing(null); setItem(null); setItemTrashedParents([]); setSelectedId(entry.id); } }}
                        className="flex min-w-0 flex-1 flex-col gap-0.5 text-left focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
                      >
                        <div className="flex items-center gap-2">
                          <span className="inline-flex shrink-0 rounded bg-[var(--surface-chip)] px-1.5 py-0.5 text-11 font-medium text-[var(--text-secondary)]">
                            {t(`umedaWork.kind.${entry.kind}`)}
                          </span>
                          <span className="truncate text-14 text-[var(--text-primary)] line-through">{entry.title}</span>
                        </div>
                        {typeof entry.deleted_at === 'number' && (
                          <span className="text-11 text-[var(--text-tertiary)]">
                            {new Date(entry.deleted_at).toLocaleString()}
                          </span>
                        )}
                      </button>
                      <div className="flex shrink-0 items-center gap-2">
                        <Button
                          size="xs"
                          variant="secondary"
                          disabled={busyIds.has(entry.id)}
                          onClick={() => { void restoreItemFromTrash(entry); }}
                        >
                          <RotateCcw size={12} aria-hidden="true" />
                          {t('umedaWork.trash.restore')}
                        </Button>
                        <Button
                          size="xs"
                          variant="secondary"
                          tone="danger"
                          disabled={busyIds.has(entry.id)}
                          onClick={() => setConfirmAction({ type: 'purge', item: { id: entry.id, title: entry.title } })}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                          {t('umedaWork.trash.purge')}
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )
          ) : view === 'timeline' ? (
            <Suspense fallback={<LazyPaneFallback />}>
              <WorkTimeline
                kind={kind}
                query={deferredQuery}
                version={version}
                selectedId={selectedId}
                leadingToolbarTarget={timelineLeadingEl}
                toolbarTarget={timelineToolbarEl}
                onSelect={id => { if (selectedId !== id) { setEditing(null); setItem(null); setSelectedId(id); } }}
              />
            </Suspense>
          ) : (
            <>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div role="group" aria-label={t('umedaWork.timeline.filterStatus')} className="flex flex-wrap items-center gap-1">
                  {LIST_STATUS_FILTERS.map(option => {
                    const active = listStatusFilter === option;
                    return (
                      <button
                        key={option}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setListStatusFilter(option)}
                        className={cn(
                          'rounded-lg px-2.5 py-1 text-12 transition-colors focus-visible:outline focus-visible:outline-[var(--focus-ring)]',
                          active
                            ? 'bg-[var(--surface-elevated)] font-medium text-[var(--text-primary)] ring-1 ring-[var(--border-default)]'
                            : 'font-normal text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
                        )}
                      >
                        {option === 'all' ? t('umedaWork.timeline.filterAll') : t(`umedaWork.state.${option}`)}
                      </button>
                    );
                  })}
                </div>
                {kind === 'task' && finished > 0 && (
                  <label className="ml-auto inline-flex min-h-7 cursor-pointer select-none items-center gap-2 px-1 text-12 text-[var(--text-secondary)]">
                    <input
                      type="checkbox"
                      className="accent-[var(--accent-emphasis)]"
                      checked={showCompleted}
                      onChange={event => setShowCompleted(event.target.checked)}
                    />
                    <span className="tabular-nums">{t('umedaWork.showCompleted', { count: finished })}</span>
                  </label>
                )}
              </div>

              {loading && catalog[kind].length === 0 ? (
                <div className="flex justify-center p-8"><Spinner /></div>
              ) : displayed.length === 0 ? (
                <div className="px-6 py-16 text-center">
                  <p className="text-16 font-medium text-[var(--text-primary)]">
                    {t(query.trim() || listStatusFilter !== 'all' ? 'umedaWork.noResults' : 'umedaWork.empty', { kind: t(`umedaWork.kind.${kind}`) })}
                  </p>
                  <p className="mt-2 text-13 text-[var(--text-secondary)]">{t('umedaWork.emptyHint')}</p>
                </div>
              ) : kind === 'task' ? (
                <div className="flex flex-col gap-5" aria-label={t(`umedaWork.tabs.${kind}`)}>
                  {groupedTasks.map(group => (
                    <div key={group.key} className="flex flex-col gap-2">
                      <div className="flex items-center justify-between px-1">
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className="h-3 w-1 shrink-0 rounded-full"
                            style={{ backgroundColor: group.color }}
                            aria-hidden="true"
                          />
                          <span className={cn('truncate text-13 font-medium', group.trashedParent ? 'text-[var(--text-tertiary)] line-through' : group.ungrouped ? 'text-[var(--text-secondary)]' : 'text-[var(--text-primary)]')}>
                            {group.title}
                          </span>
                          {group.trashedParent && (
                            <span className="shrink-0 rounded bg-[var(--surface-chip)] px-1.5 py-0.5 text-11 text-[var(--text-tertiary)]">
                              {t('umedaWork.trash.parentTrashedBadge')}
                            </span>
                          )}
                        </div>
                        <span className="shrink-0 font-mono text-11 tabular-nums text-[var(--text-tertiary)]">
                          {group.items.length}
                        </span>
                      </div>
                      <ul className="divide-y divide-[var(--border-default)] overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--surface-elevated)]">
                        {group.items.map(value => renderRow(value))}
                      </ul>
                    </div>
                  ))}
                </div>
              ) : (
                <ul
                  aria-label={t(`umedaWork.tabs.${kind}`)}
                  className="divide-y divide-[var(--border-default)] overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)]"
                >
                  {displayed.map(value => {
                    const slot = kind === 'project'
                      ? workProjectPaletteSlot(value.id, projectSlotMap)
                      : workProjectPaletteSlot(value.id, goalSlotMap);
                    return renderRow(value, PROJECT_SLOT_VAR[slot]);
                  })}
                </ul>
              )}
              {next[kind] && (
                <div className="my-4 flex justify-center">
                  <Button variant="secondary" loading={loading} onClick={() => { pages.current[kind]++; refresh(); }}>
                    {t('umedaWork.more')}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>

        {selectedId && (
          <aside
            ref={detailPane}
            style={{ '--work-detail-w': `${detailResize.width}px` } as CSSProperties}
            className="relative min-w-0 flex-1 border-t border-[var(--border-default)] bg-[var(--surface-elevated)] p-6 xl:w-[var(--work-detail-w)] xl:flex-none xl:shrink-0 xl:overflow-y-auto xl:border-t-0 xl:border-l"
            aria-label={t('umedaWork.details')}
          >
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
              <Suspense fallback={<LazyPaneFallback />}>
                <WorkDetailEditor
                  key={`${item.id}:${owner.dataOwnerId}:${owner.ownerGeneration}`}
                  item={item}
                  trashedParents={itemTrashedParents}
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
                  onBack={() => { setSelectedId(null); setItem(null); setItemTrashedParents([]); }}
                  onTrash={target => setConfirmAction({ type: 'trash', item: target })}
                  onRestore={target => { void restoreItemFromTrash(target); }}
                  onPurge={target => setConfirmAction({ type: 'purge', item: target })}
                  onDetachTrashedParent={parent => { void detachTrashedParents(item, [parent]); }}
                  onRestoreTrashedParent={parent => { void restoreTrashedParent(parent); }}
                  onToggleTask={value => { void toggle(value); }}
                  onOpenRelated={openRelated}
                  onSelectId={id => { setItem(null); setItemTrashedParents([]); setSelectedId(id); }}
                  onMoreRelated={group => { void moreRelated(group); }}
                  onLoadRecords={() => { void loadRecords(); }}
                  onOpenRecord={setActiveRecord}
                />
              </Suspense>
            )}
          </aside>
        )}
      </div>
    </>}
    {editing && <WorkItemForm key={`${editing.item?.id ?? 'new'}:${owner.dataOwnerId}:${owner.ownerGeneration}`} {...editing} catalog={catalog} save={save} close={id => { setEditing(null); if (id) { setSelectedId(id); refresh(); } }} />}
    {activeRecord && (
      <Suspense fallback={null}>
        <WorkRecordDetails key={activeRecord} requestId={activeRecord} targets={targets} close={() => setActiveRecord(null)} openItem={openRelated} />
      </Suspense>
    )}
    <ConfirmDialog
      open={!!confirmAction}
      onOpenChange={open => { if (!open && !confirmBusy) setConfirmAction(null); }}
      title={
        confirmAction?.type === 'trash'
          ? t('umedaWork.trash.confirmTrashTitle')
          : confirmAction?.type === 'purge'
            ? t('umedaWork.trash.confirmPurgeTitle')
            : t('umedaWork.trash.confirmEmptyTitle')
      }
      description={
        confirmAction?.type === 'trash'
          ? t('umedaWork.trash.confirmTrashBody', { title: confirmAction.item.title })
          : confirmAction?.type === 'purge'
            ? t('umedaWork.trash.confirmPurgeBody', { title: confirmAction.item.title })
            : confirmAction
              ? t('umedaWork.trash.confirmEmptyBody', { count: confirmAction.count })
              : ''
      }
      confirmText={
        confirmAction?.type === 'trash'
          ? t('umedaWork.trash.moveToTrash')
          : confirmAction?.type === 'purge'
            ? t('umedaWork.trash.purge')
            : t('umedaWork.trash.emptyTrash')
      }
      cancelText={t('umedaWork.cancel')}
      confirmVariant="destructive"
      loading={confirmBusy}
      onConfirm={() => { void executeConfirmedAction(); }}
    />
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
