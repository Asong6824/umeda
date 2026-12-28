import { Suspense, lazy, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudOff,
  FilePlus2,
  Film,
  FileText,
  FolderPlus,
  GitBranch,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Route,
  Search,
  Settings2,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  formatCompactMetric,
  platformDisplayLabel,
  type CreationKind,
  type CreationLocalArtifactInput,
  type CreationMetricComparisonRow,
  type CreationOverviewStats,
  type CreationSettings,
  type CreationStage,
  type CreationSyncStatus,
  type CreationTemplate,
  type CreationWorkDetail as CreationWorkDetailData,
  type CreationWorkWithPublications,
} from '@umeda/maker-shared/creation-studio';
import type { WorkItemSummary } from '@umeda/maker-shared/work-management';
import { WINDOW_DRAG_STYLE, WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input, Textarea } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Spinner } from '@/components/ui/spinner';
import { useCloudStorageAvailable } from '@/features/cloud-storage/client';
import { requestWork, useWorkOwner } from '@/features/work-management/client';
import { WorkResizeHandle } from '@/features/work-management/WorkResizeHandle';
import { useHorizontalResize } from '@/hooks/useHorizontalResize';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { requestCreation, useCreationAvailability } from './client';
import { CreationSelect } from './CreationSelect';
import { CreationSeriesPicker, type CreationSeriesOption } from './CreationSeriesPicker';
import { orderTemplatesForEvolution, templateColorVar } from './creationPalette';

// Code-split non-default tabs, detail pane, and CloudStorage card so opening /creation
// (which lands on Works Matrix) never pulls CodeMirror / Lezer / KOS workbench upfront.
const CreationTemplatesView = lazy(() =>
  import('./CreationTemplatesView').then((m) => ({ default: m.CreationTemplatesView })),
);
const CreationAnalyticsView = lazy(() =>
  import('./CreationAnalyticsView').then((m) => ({ default: m.CreationAnalyticsView })),
);
const CreationAssetsView = lazy(() =>
  import('./CreationAssetsView').then((m) => ({ default: m.CreationAssetsView })),
);
const CreationWorkDetail = lazy(() =>
  import('./CreationWorkDetail').then((m) => ({ default: m.CreationWorkDetail })),
);
const CreationBlogView = lazy(() =>
  import('./CreationBlogView').then((m) => ({ default: m.CreationBlogView })),
);
const CreationStampsView = lazy(() =>
  import('./CreationStampsView').then((m) => ({ default: m.CreationStampsView })),
);
const CloudStorageCard = lazy(() =>
  import('@/features/cloud-storage/CloudStorageCard').then((m) => ({ default: m.CloudStorageCard })),
);

function LazyPaneFallback() {
  return (
    <div className="flex justify-center py-14">
      <Spinner />
    </div>
  );
}

/** Two top-level spaces: social-media production (自媒体) and the personal website (个人网站). */
type CreationSpace = 'media' | 'site';
type StudioTab = 'works' | 'templates' | 'analytics' | 'assets' | 'articles' | 'stamps';

const SPACE_TABS: Record<CreationSpace, readonly StudioTab[]> = {
  media: ['works', 'templates', 'analytics', 'assets'],
  site: ['articles', 'stamps'],
};

const TAB_LABEL_KEYS: Record<StudioTab, string> = {
  works: 'umedaCreation.tabs.works',
  templates: 'umedaCreation.tabs.templates',
  analytics: 'umedaCreation.tabs.analytics',
  assets: 'umedaCreation.tabs.assets',
  articles: 'umedaCreation.site.articles',
  stamps: 'umedaCreation.site.stamps',
};

function spaceOfTab(tab: StudioTab): CreationSpace {
  return tab === 'articles' || tab === 'stamps' ? 'site' : 'media';
}

const DETAIL_MIN_WIDTH = 380;
const DETAIL_DEFAULT_WIDTH = 500;
const DETAIL_MAX_FALLBACK = 720;
const LIST_MIN_WIDTH = 340;

export function CreationRoute() {
  const { t, i18n } = useTranslation();
  const availability = useCreationAvailability();
  const available = availability === true;
  const workOwner = useWorkOwner();
  const cloudAvailable = useCloudStorageAvailable();

  const [tab, setTabState] = useState<StudioTab>('works');
  const space = spaceOfTab(tab);
  // Remember the last sub-page per space so switching spaces returns to where the user was.
  const lastTabBySpaceRef = useRef<Record<CreationSpace, StudioTab>>({ media: 'works', site: 'articles' });
  const setTab = useCallback((next: StudioTab) => {
    lastTabBySpaceRef.current[spaceOfTab(next)] = next;
    setTabState(next);
  }, []);
  const [kindFilter, setKindFilter] = useState<CreationKind | 'all'>('all');
  const [seriesFilter, setSeriesFilter] = useState<string>('all');
  const [templateFilter, setTemplateFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [collapsedSeries, setCollapsedSeries] = useState<Record<string, boolean>>({});

  const [allWorks, setAllWorks] = useState<CreationWorkWithPublications[]>([]);
  const [works, setWorks] = useState<CreationWorkWithPublications[]>([]);
  const [templates, setTemplates] = useState<CreationTemplate[]>([]);
  const [templatesContentReady, setTemplatesContentReady] = useState(false);
  const [templateComparisons, setTemplateComparisons] = useState<CreationMetricComparisonRow[]>([]);
  const [stats, setStats] = useState<CreationOverviewStats | null>(null);
  const [settings, setSettings] = useState<CreationSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const [syncStatus, setSyncStatus] = useState<CreationSyncStatus | null>(null);
  const [retryingSync, setRetryingSync] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedBlogWorkId, setSelectedBlogWorkId] = useState<string | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [analyticsTemplateFilter, setAnalyticsTemplateFilter] = useState<string | null>(null);
  const [detail, setDetail] = useState<CreationWorkDetailData | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [blogCreateSignal, setBlogCreateSignal] = useState(0);
  const [stampCreateSignal, setStampCreateSignal] = useState(0);
  // Space-level tools live in the header overflow menu; child views open their own dialogs on these signals.
  const [blogGraphSignal, setBlogGraphSignal] = useState(0);
  const [blogSettingsSignal, setBlogSettingsSignal] = useState(0);
  const [stampJourneysSignal, setStampJourneysSignal] = useState(0);
  const [stampSettingsSignal, setStampSettingsSignal] = useState(0);
  const [templateCreateSignal, setTemplateCreateSignal] = useState(0);
  const [assetCreateSignal, setAssetCreateSignal] = useState(0);
  const [cloudDialogOpen, setCloudDialogOpen] = useState(false);

  const [workProjects, setWorkProjects] = useState<WorkItemSummary[]>([]);
  const [workTasks, setWorkTasks] = useState<WorkItemSummary[]>([]);
  const loadedWorkOwnerKeyRef = useRef<string | null>(null);
  const loadedSettingsRef = useRef(false);

  // Record-new-work Dialog state (replaces giant inline header banner)
  const [createOpen, setCreateOpen] = useState(false);
  const [createMoreOpen, setCreateMoreOpen] = useState(false);
  const [newKind, setNewKind] = useState<'video' | 'article'>('video');
  const [newTitle, setNewTitle] = useState('');
  const [newSeriesId, setNewSeriesId] = useState('');
  const [newSeriesTitle, setNewSeriesTitle] = useState('');
  const [newSlug, setNewSlug] = useState('');
  const [newTemplateId, setNewTemplateId] = useState('');
  const [newSummary, setNewSummary] = useState('');
  const [newArtifacts, setNewArtifacts] = useState<CreationLocalArtifactInput[]>([]);
  const [creating, setCreating] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<{ id: string; title: string } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const splitContainerRef = useRef<HTMLDivElement>(null);
  const [splitWidth, setSplitWidth] = useState(0);
  const maxDetailWidth = splitWidth > 0 ? Math.max(DETAIL_MIN_WIDTH, splitWidth - LIST_MIN_WIDTH) : DETAIL_MAX_FALLBACK;
  const detailResize = useHorizontalResize({
    storageKey: 'umeda.creation.detailPaneWidth',
    defaultWidth: DETAIL_DEFAULT_WIDTH,
    minWidth: DETAIL_MIN_WIDTH,
    maxWidth: maxDetailWidth,
    invert: true,
  });
  const clampedDetailWidth = Math.min(detailResize.width, maxDetailWidth);

  useLayoutEffect(() => {
    const node = splitContainerRef.current;
    if (!available || !node) return;
    const measure = () => setSplitWidth(node.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return () => ro.disconnect();
  }, [available, tab]);

  const orderedTemplates = useMemo(() => orderTemplatesForEvolution(templates), [templates]);
  const orderedTemplateIds = useMemo(() => orderedTemplates.map((tpl) => tpl.id), [orderedTemplates]);
  const templateById = useMemo(() => new Map(orderedTemplates.map((tpl) => [tpl.id, tpl])), [orderedTemplates]);

  const seriesOptions = useMemo(() => {
    const source = allWorks.length > 0 ? allWorks : works;
    const map = new Map<string, { title: string; count: number }>();
    for (const w of source) {
      if (!w.series_id) continue;
      const prev = map.get(w.series_id);
      if (prev) prev.count += 1;
      else map.set(w.series_id, { title: w.series_title || w.series_id, count: 1 });
    }
    return [...map.entries()];
  }, [allWorks, works]);

  const pickerSeriesOptions = useMemo<CreationSeriesOption[]>(() => {
    const map = new Map<string, string>();
    for (const [id, meta] of seriesOptions) map.set(id, meta.title);
    for (const tpl of orderedTemplates) {
      if (tpl.series_id && !map.has(tpl.series_id)) map.set(tpl.series_id, tpl.series_title || tpl.series_id);
    }
    return [...map.entries()].map(([id, title]) => ({ id, title }));
  }, [seriesOptions, orderedTemplates]);

  const hasBothKinds = useMemo(() => {
    const source = allWorks.length > 0 ? allWorks : works;
    let hasVideo = false;
    let hasArticle = false;
    for (const w of source) {
      if (w.kind === 'article') hasArticle = true;
      else hasVideo = true;
    }
    return hasVideo && hasArticle;
  }, [allWorks, works]);

  const groupedWorks = useMemo(() => {
    const groups = new Map<string, { key: string; title: string; items: CreationWorkWithPublications[] }>();
    for (const w of works) {
      const key = w.series_id || '__ungrouped__';
      const title = w.series_title || w.series_id || t('umedaCreation.ungrouped');
      const group = groups.get(key) ?? { key, title, items: [] };
      group.items.push(w);
      groups.set(key, group);
    }
    return [...groups.values()];
  }, [works, t]);

  const visibleWorkIds = useMemo(
    () => groupedWorks.flatMap((group) => (collapsedSeries[group.key] ? [] : group.items.map((w) => w.id))),
    [groupedWorks, collapsedSeries],
  );

  // Keyboard navigation in Works split view: Escape closes detail; ArrowUp/ArrowDown steps through visible works
  useEffect(() => {
    if (tab !== 'works' || !selectedId) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || deleteTarget !== null || createOpen || cloudDialogOpen) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      if (event.key === 'Escape') {
        setSelectedId(null);
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const idx = visibleWorkIds.indexOf(selectedId);
        if (idx < 0) return;
        const nextIdx = event.key === 'ArrowDown' ? idx + 1 : idx - 1;
        if (nextIdx >= 0 && nextIdx < visibleWorkIds.length) {
          event.preventDefault();
          setSelectedId(visibleWorkIds[nextIdx]);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [tab, selectedId, deleteTarget, createOpen, cloudDialogOpen, visibleWorkIds]);

  useEffect(() => {
    if (!available) return;
    return window.electronAPI.creationStudio.onChanged(() => {
      setVersion((v) => v + 1);
    });
  }, [available]);

  const refreshSyncStatus = useCallback(async () => {
    if (!available) return;
    try {
      const res = await requestCreation({ operation: 'get_sync_status' });
      if (res.sync_status) setSyncStatus(res.sync_status);
    } catch {
      // ignore transient status poll errors
    }
  }, [available]);

  useEffect(() => {
    if (!available) {
      setSyncStatus(null);
      return;
    }
    void refreshSyncStatus();
  }, [available, version, refreshSyncStatus]);

  // Poll sync progress only while local edits are draining to CloudVault; stay silent and idle once pending_count === 0.
  const hasPendingSync = (syncStatus?.pending_count ?? 0) > 0;
  useEffect(() => {
    if (!available || !hasPendingSync) return undefined;
    const timer = window.setInterval(() => {
      void refreshSyncStatus();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [available, hasPendingSync, refreshSyncStatus]);

  const handleRetrySync = async () => {
    setRetryingSync(true);
    try {
      const res = await requestCreation({ operation: 'trigger_sync' });
      if (res.sync_status) setSyncStatus(res.sync_status);
      toast.success(t('umedaCreation.sync.retryStarted'));
      window.setTimeout(() => {
        void refreshSyncStatus();
      }, 1200);
    } catch {
      toast.error(t('umedaCreation.errors.loadFailed'));
    } finally {
      setRetryingSync(false);
    }
  };

  // Defer get_settings until a work detail pane actually opens (only used when recording publications).
  const loadSettings = useCallback(async () => {
    if (!available) return;
    try {
      const res = await requestCreation({ operation: 'get_settings' });
      if (res.settings) {
        setSettings(res.settings);
        loadedSettingsRef.current = true;
      }
    } catch {
      // ignore
    }
  }, [available]);

  useEffect(() => {
    if (!available || !selectedId || loadedSettingsRef.current) return;
    void loadSettings();
  }, [available, selectedId, loadSettings]);

  // Defer cross-module work-management project/task lists until the user opens a work detail pane.
  useEffect(() => {
    if (!available || !selectedId || !window.electronAPI?.workManagement) return;
    const ownerKey = `${workOwner.dataOwnerId ?? ''}:${workOwner.ownerGeneration ?? 0}`;
    if (loadedWorkOwnerKeyRef.current === ownerKey) return;
    let alive = true;
    void Promise.all([
      requestWork({ operation: 'list', kind: 'project', limit: 50 }, workOwner),
      requestWork({ operation: 'list', kind: 'task', limit: 50 }, workOwner),
    ]).then(([projRes, taskRes]) => {
      if (!alive) return;
      loadedWorkOwnerKeyRef.current = ownerKey;
      setWorkProjects(projRes.items ?? []);
      setWorkTasks(taskRes.items ?? []);
    }).catch(() => {});
    return () => { alive = false; };
  }, [available, selectedId, workOwner.dataOwnerId, workOwner.ownerGeneration]);

  // Outside the Templates tab, omit full markdown bodies (content_md) to keep initial IPC lightweight.
  const isTemplatesTab = tab === 'templates';
  useEffect(() => {
    if (!available) return;
    let alive = true;
    if (!isTemplatesTab) setTemplatesContentReady(false);
    void requestCreation(
      isTemplatesTab ? { operation: 'list_templates' } : { operation: 'list_templates', omit_content: true },
    )
      .then((res) => {
        if (!alive) return;
        setTemplates(res.templates ?? []);
        if (isTemplatesTab) setTemplatesContentReady(true);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [available, isTemplatesTab, version]);

  useEffect(() => {
    if (!available || tab !== 'templates') return;
    let alive = true;
    void requestCreation({ operation: 'query_metrics', mode: 'latest', limit: 200 })
      .then((res) => {
        if (alive) setTemplateComparisons(res.comparisons ?? []);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [available, tab, version]);

  const hasActiveFilter =
    kindFilter !== 'all' || seriesFilter !== 'all' || templateFilter !== 'all' || deferredQuery.trim().length > 0;

  useEffect(() => {
    if (!available) return;
    let alive = true;
    setLoading(true);
    setError('');
    void requestCreation({
      operation: 'list_works',
      ...(kindFilter !== 'all' ? { kind: kindFilter } : {}),
      ...(seriesFilter !== 'all' ? { series_id: seriesFilter } : {}),
      ...(templateFilter !== 'all' ? { template_id: templateFilter } : {}),
      ...(deferredQuery.trim() ? { query: deferredQuery.trim() } : {}),
    }).then((res) => {
      if (!alive) return;
      const nextWorks = res.works ?? [];
      setWorks(nextWorks);
      if (!hasActiveFilter) setAllWorks(nextWorks);
      setStats(res.stats ?? null);
      setLoading(false);
    }).catch(() => {
      if (!alive) return;
      setError(t('umedaCreation.errors.loadFailed'));
      setLoading(false);
    });
    return () => { alive = false; };
  }, [available, kindFilter, seriesFilter, templateFilter, deferredQuery, hasActiveFilter, version, t]);

  useEffect(() => {
    if (!available || !selectedId) {
      setDetail(null);
      return;
    }
    let alive = true;
    setDetailLoading(true);
    void requestCreation({ operation: 'get_work', id: selectedId })
      .then((res) => {
        if (!alive) return;
        setDetail(res.detail ?? null);
        setDetailLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        setDetail(null);
        setDetailLoading(false);
      });
    return () => { alive = false; };
  }, [available, selectedId, version]);

  const resetFilters = () => {
    setKindFilter('all');
    setSeriesFilter('all');
    setTemplateFilter('all');
    setQuery('');
  };

  const handlePickForNewWork = async (mode: 'file' | 'directory') => {
    try {
      const res = await requestCreation({ operation: 'pick_local_file', mode });
      if (!res.picked) return;
      const picked = res.picked;
      setNewArtifacts((prev) => [
        ...prev,
        {
          role: picked.suggested_role,
          label: picked.name,
          path: picked.path,
          variant: picked.suggested_variant,
          device_hint: picked.device_hint,
          size_bytes: picked.size_bytes,
        },
      ]);
      if (!newTitle.trim()) {
        setNewTitle(picked.name.replace(/\.[^.]+$/, ''));
      }
    } catch {
      toast.error(t('umedaCreation.errors.openLocalFailed'));
    }
  };

  const handleCreateWork = async () => {
    if (!newTitle.trim()) return;
    setCreating(true);
    try {
      const slug = newSlug.trim() || undefined;
      const seriesId = newSeriesId.trim() || undefined;
      const computedId = seriesId && slug ? `${seriesId}/${slug}` : undefined;
      const hasVideoArtifact = newArtifacts.some((a) => a.role === 'video');
      const res = await requestCreation({
        operation: 'upsert_work',
        work: {
          ...(computedId ? { id: computedId } : {}),
          kind: newKind,
          title: newTitle.trim(),
          series_id: seriesId ?? null,
          series_title: newSeriesTitle.trim() || seriesId || null,
          slug: slug ?? null,
          template_id: newTemplateId.trim() || null,
          summary: newSummary,
          stage: (newKind === 'video' ? (hasVideoArtifact ? 'rendered' : 'planned') : 'drafting') as CreationStage,
          artifacts: newArtifacts,
        },
      });
      setCreateOpen(false);
      setCreateMoreOpen(false);
      setNewTitle('');
      setNewSeriesId('');
      setNewSeriesTitle('');
      setNewSlug('');
      setNewTemplateId('');
      setNewSummary('');
      setNewArtifacts([]);
      if (res.work) {
        setSelectedId(res.work.id);
        setTab('works');
      }
      setVersion((v) => v + 1);
      toast.success(t('umedaCreation.created'));
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
    } finally {
      setCreating(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await requestCreation({ operation: 'delete_work', id: deleteTarget.id });
      if (selectedId === deleteTarget.id) setSelectedId(null);
      setDeleteTarget(null);
      setVersion((v) => v + 1);
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
    } finally {
      setDeleteBusy(false);
    }
  };

  const templateSelectOptions = useMemo(
    () => [
      { value: 'all', label: t('umedaCreation.analytics.allTemplates') },
      ...orderedTemplates.map((tpl) => ({
        value: tpl.id,
        label: `${tpl.version} · ${tpl.title}`,
        endAdornment: (
          <span
            className="h-2 w-2 rounded-full"
            style={{ backgroundColor: templateColorVar(tpl.id, orderedTemplateIds) }}
            aria-hidden="true"
          />
        ),
      })),
    ],
    [orderedTemplates, orderedTemplateIds, t],
  );

  const seriesSelectOptions = useMemo(
    () => [
      { value: 'all', label: t('umedaCreation.allSeries') },
      ...seriesOptions.map(([sid, meta]) => ({
        value: sid,
        label: `${meta.title} (${meta.count})`,
      })),
    ],
    [seriesOptions, t],
  );

  const kindSelectOptions = useMemo(
    () => [
      { value: 'all', label: t('umedaCreation.kind.allTypes') },
      { value: 'video', label: t('umedaCreation.kind.video') },
      { value: 'article', label: t('umedaCreation.kind.article') },
    ],
    [t],
  );

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface)]">
      {/* Header: ① where am I (space + sub-page) · ③ one create action · ⑤ space-level tools in overflow */}
      <header className="flex min-h-[52px] shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-default)] px-7 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <h1 className="text-16 font-semibold text-[var(--text-primary)]">{t('umedaCreation.title')}</h1>
          <SegmentedControl
            aria-label={t('umedaCreation.spaces.label')}
            value={space}
            onValueChange={(value) => setTab(lastTabBySpaceRef.current[value as CreationSpace])}
            options={[
              { value: 'media', label: t('umedaCreation.spaces.media') },
              { value: 'site', label: t('umedaCreation.spaces.site') },
            ]}
          />
          <nav aria-label={t(`umedaCreation.spaces.${space}`)} className="flex flex-wrap items-center gap-0.5">
            {SPACE_TABS[space].map((value) => {
              const active = value === tab;
              return (
                <button
                  key={value}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setTab(value)}
                  className={cn(
                    'h-7 rounded-full px-2.5 text-13 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
                    active
                      ? 'font-semibold text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover-soft)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {t(TAB_LABEL_KEYS[value])}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-1.5">
          {available && syncStatus?.last_error ? (
            <button
              type="button"
              disabled={retryingSync}
              onClick={() => { void handleRetrySync(); }}
              title={syncStatus.last_error}
              className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-12 text-[var(--error-fg)] transition-colors hover:bg-[var(--surface-hover-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-60"
            >
              <CloudOff size={13} aria-hidden="true" />
              <span className="tabular-nums">
                {syncStatus.pending_count > 0
                  ? t('umedaCreation.sync.pausedWithCount', { count: syncStatus.pending_count })
                  : t('umedaCreation.sync.paused')}
              </span>
            </button>
          ) : available && (syncStatus?.pending_count ?? 0) > 0 ? (
            <span
              role="status"
              aria-live="polite"
              title={t('umedaCreation.sync.pendingHint', { count: syncStatus!.pending_count })}
              className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-12 text-[var(--text-secondary)] tabular-nums"
            >
              <Spinner size={12} />
              <span>{t('umedaCreation.sync.pending', { count: syncStatus!.pending_count })}</span>
            </span>
          ) : null}
          {tab === 'works' && (
            <Button size="sm" compact disabled={!available} onClick={() => setCreateOpen(true)}>
              <Plus size={14} aria-hidden="true" />
              {t('umedaCreation.newWork')}
            </Button>
          )}
          {tab === 'articles' && (
            <Button size="sm" compact disabled={!available} onClick={() => setBlogCreateSignal((n) => n + 1)}>
              <Plus size={14} aria-hidden="true" />
              {t('umedaCreation.blog.new')}
            </Button>
          )}
          {tab === 'stamps' && (
            <Button size="sm" compact disabled={!available} onClick={() => setStampCreateSignal((n) => n + 1)}>
              <Plus size={14} aria-hidden="true" />
              {t('umedaCreation.stamps.new')}
            </Button>
          )}
          {tab === 'templates' && (
            <Button size="sm" compact disabled={!available} onClick={() => setTemplateCreateSignal((n) => n + 1)}>
              <Plus size={14} aria-hidden="true" />
              {t('umedaCreation.templates.new')}
            </Button>
          )}
          {tab === 'assets' && (
            <Button size="sm" compact disabled={!available} onClick={() => setAssetCreateSignal((n) => n + 1)}>
              <Plus size={14} aria-hidden="true" />
              {t('umedaCreation.assets.add')}
            </Button>
          )}
          {available && (space === 'site' || cloudAvailable) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  variant="secondary"
                  tone="quiet"
                  compact
                  aria-label={t('umedaCreation.templates.moreActions')}
                  title={t('umedaCreation.templates.moreActions')}
                  className="w-7 px-0"
                >
                  <MoreHorizontal size={15} aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {tab === 'articles' ? (
                  <>
                    <DropdownMenuItem onSelect={() => setBlogGraphSignal((n) => n + 1)}>
                      <GitBranch size={13} className="mr-2" aria-hidden="true" />
                      {t('umedaCreation.site.graph')}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setBlogSettingsSignal((n) => n + 1)}>
                      <Settings2 size={13} className="mr-2" aria-hidden="true" />
                      {t('umedaCreation.site.settings')}
                    </DropdownMenuItem>
                  </>
                ) : tab === 'stamps' ? (
                  <>
                    <DropdownMenuItem onSelect={() => setStampJourneysSignal((n) => n + 1)}>
                      <Route size={13} className="mr-2" aria-hidden="true" />
                      {t('umedaCreation.stamps.journeys')}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setStampSettingsSignal((n) => n + 1)}>
                      <Settings2 size={13} className="mr-2" aria-hidden="true" />
                      {t('umedaCreation.stamps.importReleases')}
                    </DropdownMenuItem>
                  </>
                ) : (
                  <DropdownMenuItem onSelect={() => setCloudDialogOpen(true)}>
                    <Cloud size={13} className="mr-2" aria-hidden="true" />
                    {t('umedaCreation.cloudStorageMenu')}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </header>

      {availability === null ? (
        <div className="flex justify-center p-8"><Spinner /></div>
      ) : !available ? (
        <div className="p-6 text-14 text-[var(--text-secondary)]">{t('umedaCreation.unavailable')}</div>
      ) : (
        <>
          {error && (
            <div role="alert" className="flex items-center justify-between gap-2 border-b border-[var(--border-default)] px-7 py-2.5 text-13 text-[var(--error-fg)]">
              <span>{error}</span>
              <Button size="xs" variant="secondary" onClick={() => setVersion((v) => v + 1)}>
                {t('umedaCreation.retry')}
              </Button>
            </div>
          )}

          {space === 'site' ? (
            <div className="min-h-0 flex-1 overflow-hidden">
              <Suspense fallback={<LazyPaneFallback />}>
                {tab === 'articles' ? (
                  <CreationBlogView
                    selectedWorkId={selectedBlogWorkId}
                    createSignal={blogCreateSignal}
                    graphSignal={blogGraphSignal}
                    settingsSignal={blogSettingsSignal}
                    version={version}
                    onSelectWorkId={setSelectedBlogWorkId}
                    onChanged={() => setVersion((v) => v + 1)}
                  />
                ) : (
                  <CreationStampsView
                    createSignal={stampCreateSignal}
                    journeysSignal={stampJourneysSignal}
                    settingsSignal={stampSettingsSignal}
                    version={version}
                    onChanged={() => setVersion((v) => v + 1)}
                  />
                )}
              </Suspense>
            </div>
          ) : tab === 'templates' ? (
            <div className="min-h-0 flex-1 overflow-hidden">
              {templatesContentReady ? (
                <Suspense fallback={<LazyPaneFallback />}>
                  <CreationTemplatesView
                    templates={templates}
                    works={allWorks.length > 0 ? allWorks : works}
                    comparisons={templateComparisons}
                    selectedTemplateId={selectedTemplateId}
                    createSignal={templateCreateSignal}
                    onSelectTemplate={setSelectedTemplateId}
                    onChanged={() => setVersion((v) => v + 1)}
                    onSelectWork={(workId) => {
                      setSelectedId(workId);
                      setTab('works');
                    }}
                    onCreateWorkFromTemplate={(tpl) => {
                      setNewKind(tpl.kind === 'article' ? 'article' : 'video');
                      setNewSeriesId(tpl.series_id ?? '');
                      setNewSeriesTitle(tpl.series_title ?? '');
                      setNewTemplateId(tpl.id);
                      setCreateOpen(true);
                      setTab('works');
                    }}
                    onOpenAnalyticsForTemplate={(tplId) => {
                      setAnalyticsTemplateFilter(tplId);
                      setTab('analytics');
                    }}
                  />
                </Suspense>
              ) : (
                <LazyPaneFallback />
              )}
            </div>
          ) : tab === 'analytics' ? (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <Suspense fallback={<LazyPaneFallback />}>
                <CreationAnalyticsView
                  templates={templates}
                  initialTemplateFilter={analyticsTemplateFilter}
                  version={version}
                  onSelectWork={(workId) => {
                    setSelectedId(workId);
                    setTab('works');
                  }}
                  onOpenTemplate={(tplId) => {
                    setSelectedTemplateId(tplId);
                    setTab('templates');
                  }}
                  onChanged={() => setVersion((v) => v + 1)}
                />
              </Suspense>
            </div>
          ) : tab === 'assets' ? (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <Suspense fallback={<LazyPaneFallback />}>
                <CreationAssetsView
                  version={version}
                  createSignal={assetCreateSignal}
                  onChanged={() => setVersion((v) => v + 1)}
                  onOpenCloudSettings={() => setCloudDialogOpen(true)}
                />
              </Suspense>
            </div>
          ) : (
            <div
              ref={splitContainerRef}
              className={cn(
                'flex min-h-0 flex-1 flex-col overflow-y-auto xl:flex-row xl:overflow-hidden',
                detailResize.isDragging && 'cursor-col-resize select-none',
              )}
            >
              {/* Left Works Matrix */}
              <div className={cn('min-w-0 flex-1 px-7 pb-8 pt-4 xl:overflow-y-auto', selectedId && 'hidden xl:block')}>
                {(works.length > 0 || hasActiveFilter || loading) && (
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="relative w-[220px] sm:w-[240px]">
                        <Search
                          size={13}
                          className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-[var(--text-tertiary)]"
                          aria-hidden="true"
                        />
                        <Input
                          size="sm"
                          inputClassName="pl-8"
                          value={query}
                          onChange={setQuery}
                          placeholder={t('umedaCreation.searchPlaceholder')}
                        />
                      </div>

                      {seriesOptions.length > 1 && (
                        <CreationSelect
                          label={t('umedaCreation.allSeries')}
                          value={seriesFilter}
                          onValueChange={setSeriesFilter}
                          options={seriesSelectOptions}
                          className="max-w-[180px]"
                        />
                      )}

                      {orderedTemplates.length > 0 && (
                        <CreationSelect
                          label={t('umedaCreation.analytics.templateCol')}
                          value={templateFilter}
                          onValueChange={setTemplateFilter}
                          options={templateSelectOptions}
                          className="max-w-[180px]"
                        />
                      )}

                      {hasBothKinds && (
                        <CreationSelect
                          label={t('umedaCreation.kind.allTypes')}
                          value={kindFilter}
                          onValueChange={(v) => setKindFilter(v as CreationKind | 'all')}
                          options={kindSelectOptions}
                          className="max-w-[120px]"
                        />
                      )}

                      {hasActiveFilter && (
                        <Button size="sm" variant="secondary" tone="quiet" compact onClick={resetFilters}>
                          <RotateCcw size={12} aria-hidden="true" />
                          {t('umedaCreation.resetFilters')}
                        </Button>
                      )}
                    </div>

                    {stats && (
                      <span className="text-12 text-[var(--text-tertiary)] tabular-nums">
                        {t('umedaCreation.summaryLine', {
                          works: stats.total_works,
                          published: stats.published_publications,
                          views: formatCompactMetric(stats.total_views),
                        })}
                      </span>
                    )}
                  </div>
                )}

                {loading && works.length === 0 ? (
                  <div className="flex justify-center py-14"><Spinner /></div>
                ) : groupedWorks.length === 0 ? (
                  <div className="px-6 py-20 text-center">
                    <p className="text-15 font-medium text-[var(--text-primary)]">
                      {hasActiveFilter ? t('umedaCreation.empty.noMatch') : t('umedaCreation.empty.title')}
                    </p>
                    {!hasActiveFilter && (
                      <p className="mx-auto mt-1.5 max-w-[46ch] text-13 text-[var(--text-secondary)]">{t('umedaCreation.empty.hint')}</p>
                    )}
                    <div className="mt-4 flex justify-center gap-2">
                      {hasActiveFilter ? (
                        <Button size="sm" variant="secondary" compact onClick={resetFilters}>
                          {t('umedaCreation.resetFilters')}
                        </Button>
                      ) : (
                        <Button size="sm" compact onClick={() => setCreateOpen(true)}>
                          <Plus size={14} aria-hidden="true" />
                          {t('umedaCreation.newWork')}
                        </Button>
                      )}
                    </div>
                  </div>
                ) : (
                  // Flat list: series header is plain text, rows separate by whitespace and hover, no card or dividers.
                  <div className="-mx-3 flex flex-col gap-5">
                    {groupedWorks.map((group) => {
                      const isCollapsed = collapsedSeries[group.key] === true;
                      const groupHasMixedKinds =
                        group.items.some((item) => item.kind === 'article')
                        && group.items.some((item) => item.kind !== 'article');
                      return (
                        <section key={group.key}>
                          <button
                            type="button"
                            onClick={() =>
                              setCollapsedSeries((prev) => ({ ...prev, [group.key]: !prev[group.key] }))
                            }
                            aria-expanded={!isCollapsed}
                            className="mb-0.5 flex w-full items-center justify-between gap-3 rounded-lg px-3 py-1 text-left transition-colors hover:bg-[var(--surface-hover-soft)]"
                          >
                            <span className="inline-flex min-w-0 items-center gap-1.5 text-12 font-semibold text-[var(--text-secondary)]">
                              {isCollapsed ? (
                                <ChevronRight size={13} className="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
                              ) : (
                                <ChevronDown size={13} className="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
                              )}
                              <span className="truncate" title={group.title}>{group.title}</span>
                            </span>
                            <span className="shrink-0 text-11 text-[var(--text-tertiary)] tabular-nums">{group.items.length}</span>
                          </button>

                          {!isCollapsed && (
                            <ul className="flex flex-col">
                              {group.items.map((work) => {
                                const isSelected = selectedId === work.id;
                                const publications = work.publications ?? [];
                                const publishedPubs = publications.filter((p) => p.status === 'published');
                                const measuredPubs = publishedPubs.filter((p) => typeof p.latest_metrics?.views === 'number');
                                const totalViews = measuredPubs.reduce((sum, p) => sum + (p.latest_metrics?.views ?? 0), 0);
                                const takenDownCount = publications.filter((p) => p.status === 'taken_down').length;
                                // P0 status slot: published -> combined views (per-platform split on hover); otherwise the stage.
                                const viewsBreakdown = measuredPubs
                                  .map((p) => `${platformDisplayLabel(p.platform, i18n.language)} ${formatCompactMetric(p.latest_metrics?.views ?? 0)}`)
                                  .join(' · ');

                                return (
                                  <li key={work.id}>
                                    <button
                                      type="button"
                                      aria-current={isSelected ? 'true' : undefined}
                                      onClick={() => setSelectedId((prev) => (prev === work.id ? null : work.id))}
                                      className={cn(
                                        'flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors',
                                        isSelected ? 'bg-[var(--surface-chip)]' : 'hover:bg-[var(--surface-hover-soft)]',
                                      )}
                                    >
                                      {groupHasMixedKinds && (
                                        <span className="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true">
                                          {work.kind === 'video' ? <Film size={13} /> : <FileText size={13} />}
                                        </span>
                                      )}
                                      <span
                                        className="min-w-0 flex-1 truncate text-14 font-medium text-[var(--text-primary)]"
                                        title={work.title}
                                      >
                                        {work.title}
                                      </span>

                                      {takenDownCount > 0 && (
                                        <span className="shrink-0 text-11 text-[var(--warning-fg)]">
                                          {t('umedaCreation.list.takenDown', { count: takenDownCount })}
                                        </span>
                                      )}

                                      {publishedPubs.length > 0 ? (
                                        measuredPubs.length > 0 ? (
                                          <span
                                            className="shrink-0 text-13 font-medium text-[var(--text-primary)] tabular-nums"
                                            title={viewsBreakdown}
                                          >
                                            {formatCompactMetric(totalViews)}
                                          </span>
                                        ) : (
                                          <span className="shrink-0 text-12 text-[var(--text-tertiary)]">
                                            {t('umedaCreation.pubStatus.published')}
                                          </span>
                                        )
                                      ) : (
                                        <span className="shrink-0 text-12 text-[var(--text-secondary)]">
                                          {t(`umedaCreation.stage.${work.stage}`, { defaultValue: work.stage })}
                                        </span>
                                      )}
                                    </button>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </section>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Right Detail Pane */}
              {selectedId && (
                <aside
                  style={{ '--creation-detail-w': `${clampedDetailWidth}px` } as CSSProperties}
                  className="relative flex min-h-0 min-w-0 flex-1 flex-col border-t border-[var(--border-default)] bg-[var(--surface)] xl:w-[var(--creation-detail-w)] xl:flex-none xl:shrink-0 xl:border-l xl:border-t-0"
                >
                  <WorkResizeHandle
                    label={t('umedaCreation.title')}
                    value={clampedDetailWidth}
                    min={DETAIL_MIN_WIDTH}
                    max={maxDetailWidth}
                    invert
                    isDragging={detailResize.isDragging}
                    className="hidden -left-1 xl:block"
                    onDragStart={detailResize.handleDragStart}
                    onReset={detailResize.resetWidth}
                    onChange={detailResize.setWidth}
                  />
                  <div className="min-h-0 flex-1 overflow-y-auto">
                    {detailLoading && !detail ? (
                      <div className="flex justify-center p-10"><Spinner /></div>
                    ) : detail ? (
                      <Suspense fallback={<LazyPaneFallback />}>
                        <CreationWorkDetail
                          detail={detail}
                          settings={settings}
                          templates={orderedTemplates}
                          workProjects={workProjects}
                          workTasks={workTasks}
                          onClose={() => setSelectedId(null)}
                          onOpenTemplate={(tplId) => {
                            setSelectedTemplateId(tplId);
                            setTab('templates');
                          }}
                          onOpenBlogEditor={(workId) => {
                            setSelectedBlogWorkId(workId);
                            setTab('articles');
                          }}
                          onOpenCloudSettings={() => setCloudDialogOpen(true)}
                          onUpdated={async () => { setVersion((v) => v + 1); }}
                          onDeleteWork={(id, title) => setDeleteTarget({ id, title })}
                        />
                      </Suspense>
                    ) : null}
                  </div>
                </aside>
              )}
            </div>
          )}

          {/* Create Work Modal (Radix Dialog using shared .modal-scrim / .modal-panel) */}
          <Dialog.Root open={createOpen} onOpenChange={(next) => { if (!creating) setCreateOpen(next); }}>
            <Dialog.Portal>
              <Dialog.Overlay className="modal-scrim fixed inset-0 z-[10000]" style={WINDOW_DRAG_STYLE}>
                <Dialog.Content
                  className="modal-panel fixed inset-0 z-[10000] m-auto flex h-fit max-h-[85vh] w-full max-w-[520px] flex-col p-5 focus:outline-none"
                  style={WINDOW_NO_DRAG_STYLE}
                >
                  <div className="mb-4 flex items-center justify-between gap-2">
                    <Dialog.Title className="text-16 font-semibold text-[var(--text-primary)]">
                      {t('umedaCreation.newWork')}
                    </Dialog.Title>
                    <SegmentedControl
                      aria-label={t('umedaCreation.templates.kindLabel')}
                      value={newKind}
                      height={28}
                      optionHeight={24}
                      onValueChange={(v) => setNewKind(v as 'video' | 'article')}
                      options={[
                        { value: 'video', label: t('umedaCreation.kind.video') },
                        { value: 'article', label: t('umedaCreation.kind.article') },
                      ]}
                    />
                  </div>

                  <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
                    <div>
                      <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                        {t('umedaCreation.form.titlePlaceholder')}
                      </label>
                      <Input
                        value={newTitle}
                        onChange={setNewTitle}
                        placeholder={t('umedaCreation.form.titlePlaceholder')}
                        autoFocus
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                          {t('umedaCreation.templates.seriesLabel')}
                        </label>
                        <CreationSeriesPicker
                          size="md"
                          seriesOptions={pickerSeriesOptions}
                          seriesId={newSeriesId}
                          seriesTitle={newSeriesTitle}
                          onChange={({ seriesId, seriesTitle }) => {
                            setNewSeriesId(seriesId);
                            setNewSeriesTitle(seriesTitle);
                          }}
                        />
                      </div>

                      {orderedTemplates.length > 0 && (
                        <div>
                          <label className="mb-1 block text-11 text-[var(--text-tertiary)]">
                            {t('umedaCreation.templates.selectTemplateLabel')}
                          </label>
                          <CreationSelect
                            size="md"
                            className="w-full"
                            label={t('umedaCreation.templates.selectTemplateLabel')}
                            value={newTemplateId}
                            onValueChange={(tplId) => {
                              setNewTemplateId(tplId);
                              const tpl = templateById.get(tplId);
                              if (tpl) {
                                if (!newSeriesId && tpl.series_id) setNewSeriesId(tpl.series_id);
                                if (!newSeriesTitle && tpl.series_title) setNewSeriesTitle(tpl.series_title);
                              }
                            }}
                            options={[
                              { value: '', label: t('umedaCreation.templates.selectTemplatePlaceholder') },
                              ...orderedTemplates.map((tpl) => ({
                                value: tpl.id,
                                label: `${tpl.version} · ${tpl.title}`,
                              })),
                            ]}
                          />
                        </div>
                      )}
                    </div>

                    {/* Progressive Disclosure for Slug, Summary & Initial File Binding */}
                    <div>
                      <button
                        type="button"
                        onClick={() => setCreateMoreOpen((v) => !v)}
                        aria-expanded={createMoreOpen}
                        className="inline-flex items-center gap-1 text-12 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        {createMoreOpen ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
                        <span>{t('umedaCreation.form.moreOptions')}</span>
                      </button>

                      {createMoreOpen && (
                        <div className="mt-2.5 flex flex-col gap-2.5">
                          <Input
                            value={newSlug}
                            onChange={setNewSlug}
                            placeholder={t('umedaCreation.form.slugPlaceholder')}
                          />
                          <Textarea
                            rows={2}
                            value={newSummary}
                            onChange={setNewSummary}
                            placeholder={t('umedaCreation.form.summaryPlaceholder')}
                          />
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button size="xs" variant="secondary" compact onClick={() => { void handlePickForNewWork('file'); }}>
                              <FilePlus2 size={12} aria-hidden="true" />
                              {t('umedaCreation.artifacts.bindFile')}
                            </Button>
                            <Button size="xs" variant="secondary" compact onClick={() => { void handlePickForNewWork('directory'); }}>
                              <FolderPlus size={12} aria-hidden="true" />
                              {t('umedaCreation.artifacts.bindDir')}
                            </Button>
                            {newArtifacts.map((art, index) => (
                              <span
                                key={`${art.path}-${index}`}
                                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface)] px-2.5 py-0.5 text-11 text-[var(--text-secondary)]"
                              >
                                <span className="max-w-[160px] truncate text-[var(--text-primary)]" title={art.label || art.path}>
                                  {art.label || art.path}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setNewArtifacts((prev) => prev.filter((_, i) => i !== index))}
                                  className="text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                                >
                                  <X size={11} aria-hidden="true" />
                                </button>
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="mt-5 flex items-center justify-end gap-2">
                    <Button size="sm" variant="secondary" compact disabled={creating} onClick={() => setCreateOpen(false)}>
                      {t('umedaCreation.cancel')}
                    </Button>
                    <Button size="sm" compact disabled={creating || !newTitle.trim()} onClick={() => { void handleCreateWork(); }}>
                      {t('umedaCreation.save')}
                    </Button>
                  </div>
                </Dialog.Content>
              </Dialog.Overlay>
            </Dialog.Portal>
          </Dialog.Root>

          {/* Cloud Storage Settings Modal (moved out of Assets first viewport) */}
          <Dialog.Root open={cloudDialogOpen} onOpenChange={setCloudDialogOpen}>
            <Dialog.Portal>
              <Dialog.Overlay className="modal-scrim fixed inset-0 z-[10000]" style={WINDOW_DRAG_STYLE}>
                <Dialog.Content
                  className="modal-panel fixed inset-0 z-[10000] m-auto flex h-fit max-h-[85vh] w-full max-w-[600px] flex-col p-5 focus:outline-none"
                  style={WINDOW_NO_DRAG_STYLE}
                >
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <Dialog.Title className="text-16 font-semibold text-[var(--text-primary)]">
                      {t('umedaCreation.cloudStorageMenu')}
                    </Dialog.Title>
                    <Button
                      size="sm"
                      variant="secondary"
                      tone="quiet"
                      compact
                      aria-label={t('umedaCreation.close')}
                      className="w-7 px-0"
                      onClick={() => setCloudDialogOpen(false)}
                    >
                      <X size={15} aria-hidden="true" />
                    </Button>
                  </div>
                  <div className="min-h-0 flex-1 overflow-y-auto">
                    {cloudDialogOpen && (
                      <Suspense fallback={<LazyPaneFallback />}>
                        <CloudStorageCard />
                      </Suspense>
                    )}
                  </div>
                </Dialog.Content>
              </Dialog.Overlay>
            </Dialog.Portal>
          </Dialog.Root>

          <ConfirmDialog
            open={deleteTarget !== null}
            onOpenChange={(open) => { if (!open && !deleteBusy) setDeleteTarget(null); }}
            title={t('umedaCreation.deleteConfirmTitle')}
            description={t('umedaCreation.deleteConfirmDesc', { title: deleteTarget?.title ?? '' })}
            confirmText={t('umedaCreation.delete')}
            cancelText={t('umedaCreation.cancel')}
            confirmVariant="destructive"
            loading={deleteBusy}
            onConfirm={() => { void handleConfirmDelete(); }}
          />
        </>
      )}
    </div>
  );
}
