import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FilePlus2,
  Film,
  FileText,
  FolderPlus,
  Link2,
  Paperclip,
  Plus,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  formatCompactMetric,
  formatDurationSeconds,
  formatTemplateVersionPair,
  platformDisplayLabel,
  platformsForKind,
  type CreationKind,
  type CreationLocalArtifactInput,
  type CreationMetricComparisonRow,
  type CreationOverviewStats,
  type CreationSettings,
  type CreationStage,
  type CreationTemplate,
  type CreationWorkDetail as CreationWorkDetailData,
  type CreationWorkWithPublications,
} from '@umeda/maker-shared/creation-studio';
import type { WorkItemSummary } from '@umeda/maker-shared/work-management';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input, Textarea } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Spinner } from '@/components/ui/spinner';
import { requestWork, useWorkOwner } from '@/features/work-management/client';
import { WorkResizeHandle } from '@/features/work-management/WorkResizeHandle';
import { useHorizontalResize } from '@/hooks/useHorizontalResize';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { requestCreation, useCreationAvailability } from './client';
import { CreationAnalyticsView } from './CreationAnalyticsView';
import { CreationAssetsView } from './CreationAssetsView';
import { CreationSelect } from './CreationSelect';
import { CreationTemplatesView } from './CreationTemplatesView';
import { CreationWorkDetail } from './CreationWorkDetail';
import { orderTemplatesForEvolution, templateColorVar } from './creationPalette';

type StudioTab = 'works' | 'templates' | 'analytics' | 'assets';

const DETAIL_MIN_WIDTH = 380;
const DETAIL_DEFAULT_WIDTH = 500;
const DETAIL_MAX_FALLBACK = 720;
const LIST_MIN_WIDTH = 420;

export function CreationRoute() {
  const { t, i18n } = useTranslation();
  const availability = useCreationAvailability();
  const available = availability === true;
  const workOwner = useWorkOwner();

  const [tab, setTab] = useState<StudioTab>('works');
  const [kindFilter, setKindFilter] = useState<CreationKind | 'all'>('all');
  const [seriesFilter, setSeriesFilter] = useState<string>('all');
  const [templateFilter, setTemplateFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [collapsedSeries, setCollapsedSeries] = useState<Record<string, boolean>>({});

  // Full unfiltered catalog for stable filter dropdowns & template performance cross-links
  const [allWorks, setAllWorks] = useState<CreationWorkWithPublications[]>([]);
  const [works, setWorks] = useState<CreationWorkWithPublications[]>([]);
  const [templates, setTemplates] = useState<CreationTemplate[]>([]);
  const [templateComparisons, setTemplateComparisons] = useState<CreationMetricComparisonRow[]>([]);
  const [stats, setStats] = useState<CreationOverviewStats | null>(null);
  const [settings, setSettings] = useState<CreationSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [analyticsTemplateFilter, setAnalyticsTemplateFilter] = useState<string | null>(null);
  const [detail, setDetail] = useState<CreationWorkDetailData | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Header contextual create triggers for child tabs
  const [templateCreateSignal, setTemplateCreateSignal] = useState(0);
  const [assetCreateSignal, setAssetCreateSignal] = useState(0);

  const [workProjects, setWorkProjects] = useState<WorkItemSummary[]>([]);
  const [workTasks, setWorkTasks] = useState<WorkItemSummary[]>([]);

  // Record-new-work form with entity file bindings
  const [createOpen, setCreateOpen] = useState(false);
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
  const effectiveDetailWidth = splitWidth >= 1280 ? Math.min(detailResize.width, maxDetailWidth) : undefined;

  useLayoutEffect(() => {
    const node = splitContainerRef.current;
    if (!available || !node) return;
    const measure = () => setSplitWidth(node.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return () => ro.disconnect();
  }, [available, tab]);

  // Escape closes the open Work Detail pane unless the user is typing in a field or dialog
  useEffect(() => {
    if (tab !== 'works' || !selectedId) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || deleteTarget !== null) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      setSelectedId(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [tab, selectedId, deleteTarget]);

  useEffect(() => {
    if (!available) return;
    return window.electronAPI.creationStudio.onChanged(() => {
      setVersion((v) => v + 1);
    });
  }, [available]);

  const loadSettings = useCallback(async () => {
    if (!available) return;
    try {
      const res = await requestCreation({ operation: 'get_settings' });
      if (res.settings) setSettings(res.settings);
    } catch {
      // ignore
    }
  }, [available]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  useEffect(() => {
    if (!available || !window.electronAPI?.workManagement) return;
    let alive = true;
    void Promise.all([
      requestWork({ operation: 'list', kind: 'project', limit: 50 }, workOwner),
      requestWork({ operation: 'list', kind: 'task', limit: 50 }, workOwner),
    ]).then(([projRes, taskRes]) => {
      if (!alive) return;
      setWorkProjects(projRes.items ?? []);
      setWorkTasks(taskRes.items ?? []);
    }).catch(() => {});
    return () => { alive = false; };
  }, [available, workOwner.dataOwnerId, workOwner.ownerGeneration]);

  useEffect(() => {
    if (!available) return;
    let alive = true;
    void requestCreation({ operation: 'list_templates' })
      .then((res) => {
        if (alive) setTemplates(res.templates ?? []);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [available, version]);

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
      if (!hasActiveFilter) {
        setAllWorks(nextWorks);
      }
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

  const orderedTemplates = useMemo(() => orderTemplatesForEvolution(templates), [templates]);
  const orderedTemplateIds = useMemo(() => orderedTemplates.map((tpl) => tpl.id), [orderedTemplates]);
  const templateById = useMemo(() => new Map(orderedTemplates.map((tpl) => [tpl.id, tpl])), [orderedTemplates]);

  // Build stable series options with counts from the unfiltered catalog so choosing a series
  // never hides the remaining series from the dropdown.
  const seriesOptions = useMemo(() => {
    const source = allWorks.length > 0 ? allWorks : works;
    const map = new Map<string, { title: string; count: number }>();
    for (const w of source) {
      if (!w.series_id) continue;
      const prev = map.get(w.series_id);
      if (prev) {
        prev.count += 1;
      } else {
        map.set(w.series_id, { title: w.series_title || w.series_id, count: 1 });
      }
    }
    return [...map.entries()];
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
      {/* Global Header: strictly primary navigation + single contextual action */}
      <header className="flex min-h-[52px] shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-default)] px-7 py-2">
        <div className="flex flex-wrap items-center gap-3.5">
          <h1 className="text-16 font-semibold text-[var(--text-primary)]">{t('umedaCreation.title')}</h1>
          <SegmentedControl
            aria-label={t('umedaCreation.title')}
            value={tab}
            onValueChange={(value) => setTab(value as StudioTab)}
            options={[
              { value: 'works', label: t('umedaCreation.tabs.works') },
              { value: 'templates', label: t('umedaCreation.tabs.templates') },
              { value: 'analytics', label: t('umedaCreation.tabs.analytics') },
              { value: 'assets', label: t('umedaCreation.tabs.assets') },
            ]}
          />
        </div>

        <div className="flex items-center gap-2">
          {tab === 'works' && (
            <Button size="sm" compact disabled={!available} onClick={() => setCreateOpen((v) => !v)}>
              <Plus size={14} aria-hidden="true" />
              {t('umedaCreation.newWork')}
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

          {/* Create / Record Work Panel with Entity File Binding */}
          {createOpen && tab === 'works' && (
            <div className="border-b border-[var(--border-default)] bg-[var(--surface-elevated)] px-7 py-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-13 font-medium text-[var(--text-primary)]">{t('umedaCreation.newWork')}</span>
                <SegmentedControl
                  aria-label={t('umedaCreation.newWork')}
                  value={newKind}
                  onValueChange={(v) => setNewKind(v as 'video' | 'article')}
                  options={[
                    { value: 'video', label: t('umedaCreation.kind.video') },
                    { value: 'article', label: t('umedaCreation.kind.article') },
                  ]}
                />
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                <Input
                  className="sm:col-span-2"
                  value={newTitle}
                  onChange={setNewTitle}
                  placeholder={t('umedaCreation.form.titlePlaceholder')}
                />
                <Input
                  value={newSeriesId}
                  onChange={setNewSeriesId}
                  placeholder={t('umedaCreation.form.seriesIdPlaceholder')}
                />
                <Input
                  value={newSlug}
                  onChange={setNewSlug}
                  placeholder={t('umedaCreation.form.slugPlaceholder')}
                />
                <Input
                  className="sm:col-span-2"
                  value={newSeriesTitle}
                  onChange={setNewSeriesTitle}
                  placeholder={t('umedaCreation.form.seriesTitlePlaceholder')}
                />
                {orderedTemplates.length > 0 && (
                  <div className="sm:col-span-2">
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
                <Textarea
                  className={orderedTemplates.length > 0 ? 'sm:col-span-4' : 'sm:col-span-2'}
                  rows={1}
                  value={newSummary}
                  onChange={setNewSummary}
                  placeholder={t('umedaCreation.form.summaryPlaceholder')}
                />
              </div>

              {/* Entity File Binding Row */}
              <div className="mt-3 flex flex-wrap items-center gap-2">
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
                    <span>{t(`umedaCreation.artifactRole.${art.role}`)}</span>
                    <span className="max-w-[180px] truncate text-[var(--text-primary)]" title={art.label || art.path}>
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

              <div className="mt-3 flex items-center gap-2">
                <Button size="xs" compact disabled={creating || !newTitle.trim()} onClick={() => { void handleCreateWork(); }}>
                  {t('umedaCreation.save')}
                </Button>
                <Button size="xs" variant="secondary" compact onClick={() => setCreateOpen(false)}>
                  {t('umedaCreation.cancel')}
                </Button>
              </div>
            </div>
          )}

          {tab === 'templates' ? (
            <div className="min-h-0 flex-1 overflow-hidden">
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
            </div>
          ) : tab === 'analytics' ? (
            <div className="min-h-0 flex-1 overflow-y-auto">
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
            </div>
          ) : tab === 'assets' ? (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <CreationAssetsView
                version={version}
                createSignal={assetCreateSignal}
                onChanged={() => setVersion((v) => v + 1)}
              />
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
                {/* Unified scalable filter toolbar */}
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

                    {seriesOptions.length > 0 && (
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

                    <CreationSelect
                      label={t('umedaCreation.kind.allTypes')}
                      value={kindFilter}
                      onValueChange={(v) => setKindFilter(v as CreationKind | 'all')}
                      options={kindSelectOptions}
                      className="max-w-[120px]"
                    />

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

                {loading && works.length === 0 ? (
                  <div className="flex justify-center py-14"><Spinner /></div>
                ) : groupedWorks.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[var(--border-default)] px-6 py-16 text-center">
                    <p className="text-15 font-medium text-[var(--text-primary)]">{t('umedaCreation.empty.title')}</p>
                    <p className="mt-1.5 text-13 text-[var(--text-secondary)]">{t('umedaCreation.empty.hint')}</p>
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
                  <div className="flex flex-col gap-5">
                    {groupedWorks.map((group) => {
                      const isCollapsed = collapsedSeries[group.key] === true;
                      return (
                        <section key={group.key}>
                          <button
                            type="button"
                            onClick={() =>
                              setCollapsedSeries((prev) => ({ ...prev, [group.key]: !prev[group.key] }))
                            }
                            aria-expanded={!isCollapsed}
                            className="mb-2 flex w-full items-center justify-between rounded-lg px-1 py-0.5 text-left transition-colors hover:bg-[var(--surface-hover-soft)]"
                          >
                            <span className="inline-flex items-center gap-1.5 text-12 font-semibold text-[var(--text-secondary)]">
                              {isCollapsed ? (
                                <ChevronRight size={13} className="text-[var(--text-tertiary)]" aria-hidden="true" />
                              ) : (
                                <ChevronDown size={13} className="text-[var(--text-tertiary)]" aria-hidden="true" />
                              )}
                              <span>{group.title}</span>
                            </span>
                            <span className="text-11 text-[var(--text-tertiary)] tabular-nums">{group.items.length}</span>
                          </button>

                          {!isCollapsed && (
                            <ul className="divide-y divide-[var(--border-default)] overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)]">
                              {group.items.map((work) => {
                                const isSelected = selectedId === work.id;
                                const targetPlatforms = platformsForKind(work.kind, settings);
                                const artifacts = work.artifacts ?? [];
                                const knowledgeLinks = work.knowledge_links ?? [];
                                const publications = work.publications ?? [];
                                const pubByPlatform = new Map(publications.map((p) => [p.platform, p]));
                                const duration = typeof work.production_meta?.duration_sec === 'number'
                                  ? work.production_meta.duration_sec
                                  : artifacts.find((a) => typeof a.duration_sec === 'number')?.duration_sec;
                                const currTpl = work.template_id ? templateById.get(work.template_id) : undefined;
                                const prevTpl = work.previous_template_id ? templateById.get(work.previous_template_id) : undefined;
                                const tplPair = formatTemplateVersionPair(currTpl?.version, prevTpl?.version);
                                const tplColor = templateColorVar(work.template_id, orderedTemplateIds);

                                return (
                                  <li
                                    key={work.id}
                                    className={cn(
                                      'border-l-2 transition-colors',
                                      isSelected
                                        ? 'border-l-[var(--accent-emphasis)] bg-[var(--surface-hover-soft)]'
                                        : 'border-l-transparent hover:bg-[var(--surface-hover-soft)]',
                                    )}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => setSelectedId((prev) => (prev === work.id ? null : work.id))}
                                      className="flex w-full flex-col gap-2 px-4 py-3 text-left sm:flex-row sm:items-center sm:justify-between"
                                    >
                                      <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-2">
                                          <span className="text-[var(--text-tertiary)]" aria-hidden="true">
                                            {work.kind === 'video' ? <Film size={14} /> : <FileText size={14} />}
                                          </span>
                                          {work.slug && (
                                            <span className="shrink-0 rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-11 font-medium text-[var(--text-secondary)]">
                                              {work.slug}
                                            </span>
                                          )}
                                          {tplPair && (
                                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface)] px-2 py-0.5 text-10 font-medium text-[var(--text-primary)] tabular-nums">
                                              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: tplColor }} aria-hidden="true" />
                                              {tplPair}
                                            </span>
                                          )}
                                          <span className="truncate text-14 font-medium text-[var(--text-primary)]" title={work.title}>
                                            {work.title}
                                          </span>
                                        </div>
                                        <div className="mt-1 flex flex-wrap items-center gap-2 text-11 text-[var(--text-tertiary)]">
                                          <span>{t(`umedaCreation.stage.${work.stage}`, { defaultValue: work.stage })}</span>
                                          {typeof duration === 'number' && (
                                            <span>· {formatDurationSeconds(duration)}</span>
                                          )}
                                          {artifacts.length > 0 && (
                                            <span className="inline-flex items-center gap-0.5">
                                              · <Paperclip size={10} aria-hidden="true" /> {artifacts.length}
                                            </span>
                                          )}
                                          {(work.work_project_id || work.work_task_id || knowledgeLinks.length > 0) && (
                                            <span className="inline-flex items-center gap-0.5 text-[var(--text-secondary)]">
                                              · <Link2 size={10} aria-hidden="true" />
                                              {knowledgeLinks.length > 0 ? `KOS(${knowledgeLinks.length})` : t('umedaCreation.links.linkedWork')}
                                            </span>
                                          )}
                                        </div>
                                      </div>

                                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                                        {targetPlatforms.map((pl) => {
                                          const pub = pubByPlatform.get(pl);
                                          const published = pub?.status === 'published';
                                          const views = pub?.latest_metrics?.views;
                                          return (
                                            <span
                                              key={pl}
                                              className={cn(
                                                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-11',
                                                published
                                                  ? 'border-[var(--accent-emphasis)] bg-[var(--surface)] font-medium text-[var(--text-primary)]'
                                                  : pub
                                                    ? 'border-[var(--border-default)] bg-[var(--surface)] text-[var(--text-secondary)]'
                                                    : 'border-transparent bg-[var(--surface-chip)] text-[var(--text-tertiary)]',
                                              )}
                                            >
                                              <span>{platformDisplayLabel(pl, i18n.language)}</span>
                                              {published ? (
                                                <span className="text-[var(--accent-emphasis)]">
                                                  {typeof views === 'number' ? formatCompactMetric(views) : t('umedaCreation.pubStatus.publishedShort')}
                                                </span>
                                              ) : pub ? (
                                                <span>{t(`umedaCreation.pubStatus.${pub.status}`)}</span>
                                              ) : null}
                                            </span>
                                          );
                                        })}
                                      </div>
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

              {/* Right Detail Pane (always closable, clamped width so left list stays readable) */}
              {selectedId && (
                <aside
                  style={{ width: effectiveDetailWidth }}
                  className="relative min-h-0 w-full shrink-0 overflow-y-auto border-t border-[var(--border-default)] bg-[var(--surface)] xl:border-l xl:border-t-0"
                >
                  <WorkResizeHandle
                    label={t('umedaCreation.title')}
                    value={effectiveDetailWidth ?? detailResize.width}
                    min={DETAIL_MIN_WIDTH}
                    max={maxDetailWidth}
                    invert
                    isDragging={detailResize.isDragging}
                    className="hidden -left-1 xl:block"
                    onDragStart={detailResize.handleDragStart}
                    onReset={detailResize.resetWidth}
                    onChange={detailResize.setWidth}
                  />
                  {detailLoading && !detail ? (
                    <div className="flex justify-center p-10"><Spinner /></div>
                  ) : detail ? (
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
                      onUpdated={async () => { setVersion((v) => v + 1); }}
                      onDeleteWork={(id, title) => setDeleteTarget({ id, title })}
                    />
                  ) : null}
                </aside>
              )}
            </div>
          )}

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
