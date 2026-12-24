import { Fragment, useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, ExternalLink, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  aggregateComparisonRowsByWork,
  computeTemplateAggregates,
  describeElapsedAge,
  formatCompactMetric,
  formatTemplateVersionPair,
  getFeedRatio,
  getFiveSecCompletionRate,
  getTwoSecBounceRate,
  isComparisonRowStale,
  platformDisplayLabel,
  type CreationKnownKind,
  type CreationMetricComparisonRow,
  type CreationTemplate,
  type CreationWorkMetricSummary,
} from '@umeda/maker-shared/creation-studio';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { requestCreation } from './client';
import {
  CreationReviewChartCard,
  formatAvgWatchDisplay,
  type CreationAnalyticsViewMode,
} from './CreationAnalyticsCharts';
import { CreationSelect } from './CreationSelect';
import { orderTemplatesForEvolution, templateColorVar } from './creationPalette';

interface CreationAnalyticsViewProps {
  templates: CreationTemplate[];
  initialTemplateFilter?: string | null;
  version: number;
  onSelectWork: (workId: string) => void;
  onOpenTemplate?: (templateId: string) => void;
  onChanged?: () => void;
}

type WindowChoice = 'latest' | '24h' | '72h' | '7d';
type SortKey = 'published_at' | 'views' | 'two_sec_bounce' | 'five_sec_completion' | 'avg_watch' | 'completion' | 'engagement' | 'followers';

function formatShortPublishDate(ts: number | null): string {
  if (!ts || !Number.isFinite(ts)) return '—';
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

export function CreationAnalyticsView({
  templates,
  initialTemplateFilter = null,
  version,
  onSelectWork,
  onOpenTemplate,
  onChanged,
}: CreationAnalyticsViewProps) {
  const { t, i18n } = useTranslation();
  const [activeKind, setActiveKind] = useState<CreationKnownKind>('video');
  const [platform, setPlatform] = useState<string>('all');
  const [seriesFilter, setSeriesFilter] = useState<string>('all');
  const [templateFilter, setTemplateFilter] = useState<string | null>(initialTemplateFilter);
  const [windowChoice, setWindowChoice] = useState<WindowChoice>('latest');
  const [viewMode, setViewMode] = useState<CreationAnalyticsViewMode>('episodes');
  const [sortBy, setSortBy] = useState<SortKey>('published_at');
  const [sortAsc, setSortAsc] = useState(false);
  const [expandedWorks, setExpandedWorks] = useState<Record<string, boolean>>({});
  const [allRows, setAllRows] = useState<CreationMetricComparisonRow[]>([]);
  const [loading, setLoading] = useState(false);

  const orderedTemplates = useMemo(() => orderTemplatesForEvolution(templates), [templates]);
  const templateById = useMemo(() => new Map(orderedTemplates.map((tpl) => [tpl.id, tpl])), [orderedTemplates]);

  useEffect(() => {
    setTemplateFilter(initialTemplateFilter ?? null);
    if (initialTemplateFilter) {
      const kind = templateById.get(initialTemplateFilter)?.kind;
      if (kind === 'article') setActiveKind('article');
      else if (kind === 'video') setActiveKind('video');
    }
  }, [initialTemplateFilter, templateById]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    const targetHours = windowChoice === '24h' ? 24 : windowChoice === '72h' ? 72 : windowChoice === '7d' ? 168 : undefined;
    void requestCreation({
      operation: 'query_metrics',
      mode: targetHours ? 'window' : 'latest',
      ...(targetHours ? { target_hours: targetHours } : {}),
      limit: 200,
    }).then((res) => {
      if (!alive) return;
      setAllRows(res.comparisons ?? []);
      setLoading(false);
    }).catch(() => {
      if (alive) setLoading(false);
    });
    return () => { alive = false; };
  }, [windowChoice, version]);

  const kindPresence = useMemo(() => {
    let video = 0;
    let article = 0;
    for (const r of allRows) {
      if (r.work_kind === 'article') article += 1;
      else video += 1;
    }
    return { hasVideo: video > 0, hasArticle: article > 0, hasBoth: video > 0 && article > 0 };
  }, [allRows]);

  // Keep activeKind aligned when catalog only has one content kind
  const effectiveKind: CreationKnownKind = useMemo(() => {
    if (kindPresence.hasBoth) return activeKind;
    if (kindPresence.hasArticle && !kindPresence.hasVideo) return 'article';
    return 'video';
  }, [kindPresence, activeKind]);

  const isArticle = effectiveKind === 'article';

  const kindRows = useMemo(
    () => allRows.filter((r) => (r.work_kind === 'article' ? 'article' : 'video') === effectiveKind),
    [allRows, effectiveKind],
  );

  const kindTemplates = useMemo(
    () => orderedTemplates.filter((tpl) => (tpl.kind === 'article' ? 'article' : 'video') === effectiveKind),
    [orderedTemplates, effectiveKind],
  );
  const orderedTemplateIds = useMemo(() => kindTemplates.map((tpl) => tpl.id), [kindTemplates]);

  const seriesOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of kindRows) {
      if (r.series_id) map.set(r.series_id, r.series_title || r.series_id);
    }
    return [...map.entries()];
  }, [kindRows]);

  const platformOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of kindRows) set.add(r.platform);
    return [...set];
  }, [kindRows]);

  // Reset series/platform filters if they become invalid after switching content kind
  const effectiveSeries = seriesFilter !== 'all' && seriesOptions.some(([id]) => id === seriesFilter) ? seriesFilter : 'all';
  const effectivePlatform = platform !== 'all' && platformOptions.includes(platform) ? platform : 'all';

  const scopedRows = useMemo(
    () =>
      kindRows.filter((r) => {
        if (effectiveSeries !== 'all' && r.series_id !== effectiveSeries) return false;
        if (effectivePlatform !== 'all' && r.platform !== effectivePlatform) return false;
        return true;
      }),
    [kindRows, effectiveSeries, effectivePlatform],
  );

  // When viewing all platforms, roll up multi-platform publications into 1 unified row per Work
  // so the same episode is never fragmented or double-counted in trend charts and template averages.
  const workSummaries = useMemo(
    () => (effectivePlatform === 'all' ? aggregateComparisonRowsByWork(scopedRows) : []),
    [effectivePlatform, scopedRows],
  );

  const chartRows = useMemo(
    () => (effectivePlatform === 'all' ? workSummaries.map((s) => s.row) : scopedRows),
    [effectivePlatform, workSummaries, scopedRows],
  );

  const aggregates = useMemo(
    () => computeTemplateAggregates(scopedRows, kindTemplates),
    [scopedRows, kindTemplates],
  );

  const effectiveTemplateFilter = useMemo(() => {
    if (!templateFilter) return null;
    const existsInScope = scopedRows.some(
      (r) => r.template_id === templateFilter || r.previous_template_id === templateFilter,
    );
    return existsInScope ? templateFilter : null;
  }, [templateFilter, scopedRows]);

  type DisplayTableEntry = {
    row: CreationMetricComparisonRow;
    summary: CreationWorkMetricSummary | null;
  };

  const tableEntries = useMemo<DisplayTableEntry[]>(() => {
    const base: DisplayTableEntry[] = effectivePlatform === 'all'
      ? workSummaries.map((summary) => ({ row: summary.row, summary }))
      : scopedRows.map((row) => ({ row, summary: null }));

    const filtered = effectiveTemplateFilter
      ? base.filter(({ row }) => row.template_id === effectiveTemplateFilter || row.previous_template_id === effectiveTemplateFilter)
      : base;

    const copy = [...filtered];
    const dir = sortAsc ? 1 : -1;
    copy.sort((ea, eb) => {
      const a = ea.row;
      const b = eb.row;
      // Push uncovered window rows cleanly to the bottom unless sorting by publish time
      if (sortBy !== 'published_at') {
        const aUnc = a.window_match === 'uncovered' ? 1 : 0;
        const bUnc = b.window_match === 'uncovered' ? 1 : 0;
        if (aUnc !== bUnc) return aUnc - bUnc;
      }
      const pick = (row: CreationMetricComparisonRow): number => {
        if (sortBy === 'published_at') return row.published_at ?? row.snapshot.captured_at;
        if (sortBy === 'views') return row.snapshot.views ?? -1;
        if (sortBy === 'two_sec_bounce') return getTwoSecBounceRate(row.snapshot) ?? (sortAsc ? 999 : -1);
        if (sortBy === 'five_sec_completion') return getFiveSecCompletionRate(row.snapshot) ?? -1;
        if (sortBy === 'avg_watch') return row.snapshot.avg_watch_sec ?? -1;
        if (sortBy === 'completion') return row.snapshot.completion_rate ?? -1;
        if (sortBy === 'engagement') return row.engagement_rate ?? -1;
        return row.snapshot.new_followers ?? -1;
      };
      return (pick(a) - pick(b)) * dir;
    });
    return copy;
  }, [effectivePlatform, workSummaries, scopedRows, effectiveTemplateFilter, sortBy, sortAsc]);

  const tableRows = useMemo(() => tableEntries.map((e) => e.row), [tableEntries]);
  const coveredTableRows = useMemo(
    () => tableRows.filter((r) => r.window_match !== 'uncovered'),
    [tableRows],
  );
  const uncoveredCount = tableRows.length - coveredTableRows.length;

  // Dynamic column visibility: hide platform-specific empty columns (e.g. Douyin 2s/5s on Bilibili-only view)
  const hasFeedRatioCol = useMemo(
    () => !isArticle && tableRows.some((r) => getFeedRatio(r.snapshot) !== null),
    [isArticle, tableRows],
  );
  const hasBounce2sCol = useMemo(
    () => !isArticle && tableRows.some((r) => getTwoSecBounceRate(r.snapshot) !== null),
    [isArticle, tableRows],
  );
  const hasComp5sCol = useMemo(
    () => !isArticle && tableRows.some((r) => getFiveSecCompletionRate(r.snapshot) !== null),
    [isArticle, tableRows],
  );
  const hasCompletionCol = useMemo(
    () => tableRows.some((r) => r.snapshot.completion_rate !== null || (!isArticle && r.snapshot.avg_watch_sec !== null)),
    [isArticle, tableRows],
  );
  const hasArticleWatchCol = useMemo(
    () => isArticle && tableRows.some((r) => r.snapshot.avg_watch_sec !== null),
    [isArticle, tableRows],
  );
  const hasArticleEngCol = useMemo(
    () => isArticle && tableRows.some((r) => r.engagement_rate !== null),
    [isArticle, tableRows],
  );

  const bounds = useMemo(() => {
    const viewsList = coveredTableRows.map((r) => r.snapshot.views ?? 0);
    const bounceList = coveredTableRows.map((r) => getTwoSecBounceRate(r.snapshot)).filter((v): v is number => v !== null);
    const comp5List = coveredTableRows.map((r) => getFiveSecCompletionRate(r.snapshot)).filter((v): v is number => v !== null);
    const compList = coveredTableRows.map((r) => r.snapshot.completion_rate).filter((v): v is number => v !== null);
    const engList = coveredTableRows.map((r) => r.engagement_rate).filter((v): v is number => v !== null);
    return {
      maxViews: Math.max(1, ...viewsList),
      bestBounce: bounceList.length >= 2 ? Math.min(...bounceList) : null,
      worstBounce: bounceList.length >= 2 ? Math.max(...bounceList) : null,
      best5s: comp5List.length >= 2 ? Math.max(...comp5List) : null,
      bestCompletion: compList.length >= 2 ? Math.max(...compList) : null,
      bestEngagement: engList.length >= 2 ? Math.max(...engList) : null,
    };
  }, [coveredTableRows]);

  const compactSummary = useMemo(() => {
    const totalViews = coveredTableRows.reduce((sum, r) => sum + (r.snapshot.views ?? 0), 0);
    const compVals = coveredTableRows
      .map((r) => r.snapshot.completion_rate)
      .filter((v): v is number => typeof v === 'number');
    const avgComp = compVals.length > 0
      ? Math.round((compVals.reduce((a, b) => a + b, 0) / compVals.length) * 100) / 100
      : null;
    return { count: coveredTableRows.length, totalViews, avgComp };
  }, [coveredTableRows]);

  const formatCapturedAgo = (ts: number | null | undefined): string | null => {
    const elapsed = describeElapsedAge(ts);
    if (!elapsed) return null;
    if (elapsed.unit === 'now') return t('umedaCreation.analytics.capturedJustNow');
    if (elapsed.unit === 'minutes') return t('umedaCreation.analytics.capturedMinsAgo', { count: elapsed.value });
    if (elapsed.unit === 'hours') return t('umedaCreation.analytics.capturedHoursAgo', { count: elapsed.value });
    return t('umedaCreation.analytics.capturedDaysAgo', { count: elapsed.value });
  };

  const toggleSort = (key: SortKey) => {
    if (sortBy === key) {
      setSortAsc((prev) => !prev);
    } else {
      setSortBy(key);
      setSortAsc(key === 'two_sec_bounce');
    }
  };

  const handleQuickBindTemplate = async (workId: string, nextTemplateId: string) => {
    try {
      await requestCreation({
        operation: 'upsert_work',
        work: { id: workId, template_id: nextTemplateId || null },
      });
      onChanged?.();
      toast.success(t('umedaCreation.templates.workLinked'));
    } catch {
      toast.error(t('umedaCreation.errors.saveFailed'));
    }
  };

  const renderSortIcon = (key: SortKey) => {
    if (sortBy !== key) return null;
    return sortAsc
      ? <ArrowUp size={11} className="inline-block shrink-0" aria-hidden="true" />
      : <ArrowDown size={11} className="inline-block shrink-0" aria-hidden="true" />;
  };

  const activeTemplateObj = effectiveTemplateFilter ? templateById.get(effectiveTemplateFilter) : undefined;
  // Unified view switch: versions mode displays version summary table unless user drilled into a specific template bar
  const showVersionSummaryTable = viewMode === 'versions' && !effectiveTemplateFilter;

  return (
    <div className="flex flex-col gap-5 px-7 pb-10 pt-4">
      {/* Streamlined Single-Row Filter Bar: Kind isolation + Series/Platform (only when >1) + Window + Unified View Switch */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {kindPresence.hasBoth && (
            <SegmentedControl
              aria-label={t('umedaCreation.templates.kindLabel')}
              value={effectiveKind}
              height={32}
              optionHeight={26}
              onValueChange={(v) => {
                setActiveKind(v as CreationKnownKind);
                setTemplateFilter(null);
              }}
              options={[
                { value: 'video', label: t('umedaCreation.kind.video') },
                { value: 'article', label: t('umedaCreation.kind.article') },
              ]}
            />
          )}

          {seriesOptions.length > 1 && (
            <CreationSelect
              label={t('umedaCreation.allSeries')}
              value={effectiveSeries}
              onValueChange={setSeriesFilter}
              className="max-w-[160px]"
              options={[
                { value: 'all', label: t('umedaCreation.allSeries') },
                ...seriesOptions.map(([sid, stitle]) => ({ value: sid, label: stitle })),
              ]}
            />
          )}

          {platformOptions.length > 1 && (
            <CreationSelect
              label={t('umedaCreation.publication.platform')}
              value={effectivePlatform}
              onValueChange={setPlatform}
              className="max-w-[140px]"
              options={[
                { value: 'all', label: t('umedaCreation.analytics.allPlatforms') },
                ...platformOptions.map((pid) => ({
                  value: pid,
                  label: platformDisplayLabel(pid, i18n.language),
                })),
              ]}
            />
          )}

          <SegmentedControl
            aria-label={t('umedaCreation.analytics.windowLatest')}
            value={windowChoice}
            height={32}
            optionHeight={26}
            onValueChange={(v) => setWindowChoice(v as WindowChoice)}
            options={[
              { value: 'latest', label: t('umedaCreation.analytics.windowLatest') },
              { value: '24h', label: '24h' },
              { value: '72h', label: '72h' },
              { value: '7d', label: '7d' },
            ]}
          />
        </div>

        {/* Single Global Episodes vs Versions Perspective Toggle (drives both chart and table) */}
        {aggregates.some((a) => a.template_id !== null) && (
          <SegmentedControl
            aria-label={t('umedaCreation.analytics.evolutionChartTitle')}
            value={viewMode}
            height={32}
            optionHeight={26}
            onValueChange={(v) => {
              setViewMode(v as CreationAnalyticsViewMode);
              if (v === 'versions') setTemplateFilter(null);
            }}
            options={[
              { value: 'episodes', label: t('umedaCreation.analytics.byEpisode') },
              { value: 'versions', label: t('umedaCreation.analytics.byVersion') },
            ]}
          />
        )}
      </div>

      {loading && allRows.length === 0 ? (
        <div className="flex justify-center py-12"><Spinner /></div>
      ) : scopedRows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--border-default)] px-6 py-14 text-center">
          <p className="text-15 font-medium text-[var(--text-primary)]">{t('umedaCreation.analytics.empty')}</p>
          <p className="mt-1.5 text-13 text-[var(--text-secondary)]">{t('umedaCreation.analytics.emptyHint')}</p>
        </div>
      ) : (
        <>
          {/* Single Focused Visualization Card */}
          <CreationReviewChartCard
            activeKind={effectiveKind}
            viewMode={viewMode}
            rows={chartRows}
            aggregates={aggregates}
            orderedTemplateIds={orderedTemplateIds}
            activeTemplateId={effectiveTemplateFilter}
            onSelectWork={onSelectWork}
            onToggleTemplate={setTemplateFilter}
          />

          {/* Core Review Table */}
          <section className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-14 font-semibold text-[var(--text-primary)]">
                  {t('umedaCreation.analytics.reviewTableTitle')}
                </h2>
                {activeTemplateObj && (
                  <button
                    type="button"
                    onClick={() => setTemplateFilter(null)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2.5 py-0.5 text-11 text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover-soft)]"
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: templateColorVar(activeTemplateObj.id, orderedTemplateIds) }}
                      aria-hidden="true"
                    />
                    <span>{activeTemplateObj.version}</span>
                    <X size={11} className="text-[var(--text-tertiary)]" aria-hidden="true" />
                  </button>
                )}
              </div>

              {(compactSummary.count > 0 || uncoveredCount > 0) && (
                <span className="text-12 text-[var(--text-tertiary)] tabular-nums">
                  {compactSummary.count > 0 && (
                    <>
                      {isArticle
                        ? t('umedaCreation.analytics.summaryCompactArticle', {
                            count: compactSummary.count,
                            views: formatCompactMetric(compactSummary.totalViews),
                          })
                        : t('umedaCreation.analytics.summaryCompactVideo', {
                            count: compactSummary.count,
                            views: formatCompactMetric(compactSummary.totalViews),
                          })}
                      {compactSummary.avgComp !== null && (
                        <>
                          {' · '}
                          {isArticle
                            ? t('umedaCreation.analytics.avgReadCompletionShort', { value: compactSummary.avgComp })
                            : t('umedaCreation.analytics.avgCompletionShort', { value: compactSummary.avgComp })}
                        </>
                      )}
                    </>
                  )}
                  {uncoveredCount > 0 && (
                    <>
                      {compactSummary.count > 0 ? ' · ' : ''}
                      {t('umedaCreation.analytics.uncoveredExcludedNote', { count: uncoveredCount })}
                    </>
                  )}
                </span>
              )}
            </div>

            {showVersionSummaryTable ? (
              <div className="overflow-x-auto rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)]">
                <table className="w-full text-left text-12 tabular-nums">
                  <thead>
                    <tr className="border-b border-[var(--border-default)] text-11 text-[var(--text-secondary)]">
                      <th className="px-4 py-2.5 font-medium">{t('umedaCreation.analytics.templateCol')}</th>
                      <th className="px-3 py-2.5 font-medium">
                        {isArticle ? t('umedaCreation.analytics.articlesCol') : t('umedaCreation.analytics.episodesCol')}
                      </th>
                      <th className="px-3 py-2.5 text-right font-medium">
                        {isArticle ? t('umedaCreation.templates.avgReads') : t('umedaCreation.templates.avgViews')}
                      </th>
                      {!isArticle && (
                        <>
                          <th className="px-3 py-2.5 text-right font-medium">{t('umedaCreation.metrics.twoSecBounce')}</th>
                          <th className="px-3 py-2.5 text-right font-medium">{t('umedaCreation.metrics.fiveSecCompletion')}</th>
                        </>
                      )}
                      <th className="px-3 py-2.5 text-right font-medium">
                        {isArticle ? t('umedaCreation.metrics.readCompletion') : t('umedaCreation.metrics.completion')}
                      </th>
                      <th className="px-3 py-2.5 text-right font-medium">{t('umedaCreation.analytics.favsLikesCol')}</th>
                      <th className="px-3 py-2.5 text-right font-medium">{t('umedaCreation.metrics.newFollowers')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-default)]">
                    {aggregates.map((agg) => {
                      const color = templateColorVar(agg.template_id, orderedTemplateIds);
                      return (
                        <tr
                          key={agg.template_id ?? '__unlinked__'}
                          className={cn(
                            'transition-colors hover:bg-[var(--surface-hover-soft)]',
                            agg.template_id && 'cursor-pointer',
                          )}
                          onClick={() => {
                            if (agg.template_id && onOpenTemplate) onOpenTemplate(agg.template_id);
                          }}
                        >
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2">
                              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
                              <span className="shrink-0 font-semibold text-[var(--text-primary)]">
                                {agg.template_id ? agg.version : t('umedaCreation.analytics.unlinkedTemplate')}
                              </span>
                              {agg.title && (
                                <span className="max-w-[240px] truncate text-[var(--text-secondary)]" title={agg.title}>
                                  {agg.title}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-3 text-[var(--text-secondary)]">
                            <div className="max-w-[200px] truncate" title={agg.episode_labels.join(', ')}>
                              {agg.episode_labels.join(', ')}
                            </div>
                            <div className="text-10 text-[var(--text-tertiary)]">
                              {isArticle
                                ? t('umedaCreation.analytics.sampleArticles', { count: agg.work_ids.length })
                                : t('umedaCreation.analytics.sampleEpisodes', { count: agg.work_ids.length })}
                            </div>
                          </td>
                          <td className="px-3 py-3 text-right font-semibold text-[var(--text-primary)]">
                            <div>{formatCompactMetric(agg.avg_views)}</div>
                            {agg.avg_views_per_hour !== null && (
                              <div className="text-10 font-normal text-[var(--text-tertiary)]">{agg.avg_views_per_hour}/h</div>
                            )}
                          </td>
                          {!isArticle && (
                            <>
                              <td className="px-3 py-3 text-right font-medium text-[var(--text-primary)]">
                                {agg.avg_two_sec_bounce !== null ? `${agg.avg_two_sec_bounce}%` : '—'}
                              </td>
                              <td className="px-3 py-3 text-right font-medium text-[var(--text-primary)]">
                                {agg.avg_five_sec_completion !== null ? `${agg.avg_five_sec_completion}%` : '—'}
                              </td>
                            </>
                          )}
                          <td className="px-3 py-3 text-right font-medium text-[var(--text-primary)]">
                            <div>{agg.avg_completion_rate !== null ? `${agg.avg_completion_rate}%` : '—'}</div>
                            {agg.avg_watch_sec !== null && (
                              <div className="text-10 font-normal text-[var(--text-tertiary)]">
                                {agg.avg_watch_sec}s
                                {agg.avg_watch_ratio !== null ? ` (${agg.avg_watch_ratio}%)` : ''}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-3 text-right text-[var(--text-secondary)]">
                            {agg.total_favorites} / {agg.total_likes}
                          </td>
                          <td className="px-3 py-3 text-right font-medium text-[var(--text-primary)]">
                            {agg.total_new_followers}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)]">
                <table className="w-full text-left text-12 tabular-nums">
                  <thead>
                    <tr className="border-b border-[var(--border-default)] text-11 text-[var(--text-secondary)]">
                      <th className="px-4 py-2.5 font-medium">
                        {isArticle ? t('umedaCreation.analytics.articleAndTemplate') : t('umedaCreation.analytics.episodeAndTemplate')}
                      </th>
                      <th className="px-2.5 py-2.5 text-right font-medium">
                        <button type="button" onClick={() => toggleSort('published_at')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                          {t('umedaCreation.analytics.publishAge')} {renderSortIcon('published_at')}
                        </button>
                      </th>
                      <th className="px-3 py-2.5 text-right font-medium">
                        <button type="button" onClick={() => toggleSort('views')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                          {isArticle ? t('umedaCreation.metrics.reads') : t('umedaCreation.metrics.videoViews')} {renderSortIcon('views')}
                        </button>
                      </th>
                      {hasFeedRatioCol && (
                        <th className="px-2.5 py-2.5 text-right font-medium">{t('umedaCreation.metrics.feedRatio')}</th>
                      )}
                      {hasBounce2sCol && (
                        <th className="px-2.5 py-2.5 text-right font-medium">
                          <button type="button" onClick={() => toggleSort('two_sec_bounce')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                            {t('umedaCreation.metrics.twoSecBounce')} {renderSortIcon('two_sec_bounce')}
                          </button>
                        </th>
                      )}
                      {hasComp5sCol && (
                        <th className="px-2.5 py-2.5 text-right font-medium">
                          <button type="button" onClick={() => toggleSort('five_sec_completion')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                            {t('umedaCreation.metrics.fiveSecCompletion')} {renderSortIcon('five_sec_completion')}
                          </button>
                        </th>
                      )}
                      {hasArticleWatchCol && (
                        <th className="px-2.5 py-2.5 text-right font-medium">
                          <button type="button" onClick={() => toggleSort('avg_watch')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                            {t('umedaCreation.metrics.avgWatch')} {renderSortIcon('avg_watch')}
                          </button>
                        </th>
                      )}
                      {hasArticleEngCol && (
                        <th className="px-2.5 py-2.5 text-right font-medium">
                          <button type="button" onClick={() => toggleSort('engagement')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                            {t('umedaCreation.analytics.engagement')} {renderSortIcon('engagement')}
                          </button>
                        </th>
                      )}
                      {hasCompletionCol && (
                        <th className="px-2.5 py-2.5 text-right font-medium">
                          <button type="button" onClick={() => toggleSort('completion')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                            {isArticle ? t('umedaCreation.metrics.readCompletion') : t('umedaCreation.metrics.completion')} {renderSortIcon('completion')}
                          </button>
                        </th>
                      )}
                      <th className="px-2.5 py-2.5 text-right font-medium">{t('umedaCreation.analytics.favsLikesCol')}</th>
                      <th className="px-3 py-2.5 text-right font-medium">
                        <button type="button" onClick={() => toggleSort('followers')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                          {t('umedaCreation.metrics.newFollowers')} {renderSortIcon('followers')}
                        </button>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-default)]">
                    {tableEntries.map(({ row, summary }) => {
                      const hasMultiPlatforms = Boolean(summary && summary.platforms.length >= 2);
                      const isExpanded = hasMultiPlatforms && expandedWorks[row.work_id] === true;
                      const color = templateColorVar(row.template_id, orderedTemplateIds);
                      const verPair = formatTemplateVersionPair(row.template_version, row.previous_template_version);

                      const renderMetricCells = (
                        targetRow: CreationMetricComparisonRow,
                        options: { isSubRow: boolean; highlightEligible: boolean },
                      ) => {
                        const isUncovered = targetRow.window_match === 'uncovered';
                        const isInterp = targetRow.window_match === 'interpolated';
                        const tilde = isInterp ? '~' : '';
                        const viewsRatio = isUncovered
                          ? 0
                          : Math.max(3, Math.round(((targetRow.snapshot.views ?? 0) / bounds.maxViews) * 100));
                        const feedRatio = getFeedRatio(targetRow.snapshot);
                        const estFeedViews = feedRatio !== null && typeof targetRow.snapshot.views === 'number'
                          ? Math.round((targetRow.snapshot.views * feedRatio) / 100)
                          : null;
                        const bounce2s = getTwoSecBounceRate(targetRow.snapshot);
                        const comp5s = getFiveSecCompletionRate(targetRow.snapshot);
                        const watch = formatAvgWatchDisplay(targetRow);
                        const allowHighlight = options.highlightEligible && !isUncovered;
                        const isBestBounce = allowHighlight && bounce2s !== null && bounds.bestBounce !== null && bounce2s === bounds.bestBounce;
                        const isWorstBounce = allowHighlight && bounce2s !== null && bounds.worstBounce !== null && bounce2s === bounds.worstBounce && bounds.worstBounce !== bounds.bestBounce;
                        const isBest5s = allowHighlight && comp5s !== null && bounds.best5s !== null && comp5s === bounds.best5s;
                        const isBestComp = allowHighlight && targetRow.snapshot.completion_rate !== null && bounds.bestCompletion !== null && targetRow.snapshot.completion_rate === bounds.bestCompletion;
                        const isBestEng = allowHighlight && targetRow.engagement_rate !== null && bounds.bestEngagement !== null && targetRow.engagement_rate === bounds.bestEngagement;
                        const capturedAgo = windowChoice === 'latest' ? formatCapturedAgo(targetRow.latest_captured_at) : null;
                        const stale = windowChoice === 'latest' && isComparisonRowStale(targetRow);
                        const ageTooltip = isInterp && targetRow.window_anchor_hours
                          ? t('umedaCreation.analytics.interpolatedHint', {
                              before: targetRow.window_anchor_hours[0],
                              after: targetRow.window_anchor_hours[1],
                            })
                          : [
                              formatShortPublishDate(targetRow.published_at),
                              stale ? t('umedaCreation.analytics.staleCaptureHint') : null,
                            ].filter(Boolean).join(' · ');

                        return (
                          <>
                            <td
                              className="whitespace-nowrap px-2.5 py-2.5 text-right text-11 text-[var(--text-secondary)]"
                              title={ageTooltip || undefined}
                            >
                              {isUncovered && targetRow.window_target_hours ? (
                                <>
                                  <div className="text-[var(--text-tertiary)]">
                                    {t('umedaCreation.analytics.uncoveredWindow', { hours: targetRow.window_target_hours })}
                                  </div>
                                  {targetRow.snapshot.hours_since_publish !== null && (
                                    <div className="text-10 text-[var(--text-tertiary)]">
                                      {t('umedaCreation.analytics.latestAgeShort', { age: targetRow.snapshot.hours_since_publish })}
                                    </div>
                                  )}
                                </>
                              ) : (
                                <>
                                  <div>
                                    {targetRow.snapshot.hours_since_publish !== null
                                      ? `${tilde}${targetRow.snapshot.hours_since_publish}h`
                                      : formatShortPublishDate(targetRow.published_at)}
                                  </div>
                                  {isInterp ? (
                                    <div className="text-10 text-[var(--text-tertiary)]">
                                      {t('umedaCreation.analytics.interpolatedShort')}
                                    </div>
                                  ) : capturedAgo ? (
                                    <div className={cn('text-10', stale ? 'text-[var(--status-warning)]' : 'text-[var(--text-tertiary)]')}>
                                      {capturedAgo}
                                    </div>
                                  ) : null}
                                </>
                              )}
                            </td>

                            <td className="min-w-[104px] px-3 py-2.5 text-right">
                              <div className="inline-flex items-baseline justify-end gap-1 font-semibold text-[var(--text-primary)]">
                                <span>{`${tilde}${formatCompactMetric(targetRow.snapshot.views)}`}</span>
                                {typeof targetRow.delta_views === 'number' && targetRow.delta_views > 0 && (
                                  <span className="text-10 font-medium text-[var(--status-success)]">
                                    +{formatCompactMetric(targetRow.delta_views)}
                                  </span>
                                )}
                              </div>
                              {!options.isSubRow && !isUncovered && (
                                <div className="ml-auto mt-1 h-1.5 w-16 overflow-hidden rounded-[2px] bg-[var(--surface)]">
                                  <div
                                    className="h-full rounded-[2px]"
                                    style={{ width: `${viewsRatio}%`, backgroundColor: color }}
                                  />
                                </div>
                              )}
                            </td>

                            {hasFeedRatioCol && (
                              <td className="whitespace-nowrap px-2.5 py-2.5 text-right text-[var(--text-primary)]">
                                {feedRatio !== null ? (
                                  <>
                                    <span className="font-medium">{`${tilde}${feedRatio}%`}</span>
                                    {estFeedViews !== null && (
                                      <div className="text-10 text-[var(--text-tertiary)]">~{formatCompactMetric(estFeedViews)}</div>
                                    )}
                                  </>
                                ) : '—'}
                              </td>
                            )}

                            {hasBounce2sCol && (
                              <td className="whitespace-nowrap px-2.5 py-2.5 text-right">
                                {bounce2s !== null ? (
                                  <span
                                    className={cn(
                                      'font-medium',
                                      isBestBounce
                                        ? 'text-[var(--status-success)]'
                                        : isWorstBounce
                                          ? 'text-[var(--error-fg)]'
                                          : 'text-[var(--text-primary)]',
                                    )}
                                  >
                                    {`${tilde}${bounce2s.toFixed(2)}%`}
                                  </span>
                                ) : '—'}
                              </td>
                            )}

                            {hasComp5sCol && (
                              <td className="whitespace-nowrap px-2.5 py-2.5 text-right">
                                {comp5s !== null ? (
                                  <span
                                    className={cn(
                                      'font-medium',
                                      isBest5s ? 'text-[var(--status-success)]' : 'text-[var(--text-primary)]',
                                    )}
                                  >
                                    {`${tilde}${comp5s.toFixed(2)}%`}
                                  </span>
                                ) : '—'}
                              </td>
                            )}

                            {hasArticleWatchCol && (
                              <td className="whitespace-nowrap px-2.5 py-2.5 text-right text-[var(--text-primary)]">
                                <span className="font-medium">{watch.main}</span>
                              </td>
                            )}

                            {hasArticleEngCol && (
                              <td className="whitespace-nowrap px-2.5 py-2.5 text-right">
                                {targetRow.engagement_rate !== null ? (
                                  <span
                                    className={cn(
                                      'font-medium',
                                      isBestEng ? 'text-[var(--status-success)]' : 'text-[var(--text-primary)]',
                                    )}
                                  >
                                    {`${tilde}${targetRow.engagement_rate.toFixed(2)}%`}
                                  </span>
                                ) : '—'}
                              </td>
                            )}

                            {hasCompletionCol && (
                              <td className="whitespace-nowrap px-2.5 py-2.5 text-right">
                                {targetRow.snapshot.completion_rate !== null ? (
                                  <span
                                    className={cn(
                                      'font-medium',
                                      isBestComp ? 'text-[var(--status-success)]' : 'text-[var(--text-primary)]',
                                    )}
                                  >
                                    {`${tilde}${targetRow.snapshot.completion_rate.toFixed(2)}%`}
                                  </span>
                                ) : '—'}
                                {!isArticle && watch.main !== '—' && (
                                  <div className="text-10 text-[var(--text-tertiary)]">
                                    {watch.main} {watch.ratio ?? ''}
                                  </div>
                                )}
                              </td>
                            )}

                            <td className="whitespace-nowrap px-2.5 py-2.5 text-right text-[var(--text-secondary)]">
                              {targetRow.snapshot.favorites ?? 0} / {targetRow.snapshot.likes ?? 0}
                            </td>

                            <td className="whitespace-nowrap px-3 py-2.5 text-right font-medium text-[var(--text-primary)]">
                              {targetRow.snapshot.new_followers ?? 0}
                            </td>
                          </>
                        );
                      };

                      const rowUncovered = row.window_match === 'uncovered';

                      return (
                        <Fragment key={`${row.publication_id}-${row.snapshot.id}`}>
                          <tr
                            className={cn(
                              'cursor-pointer transition-colors hover:bg-[var(--surface-hover-soft)]',
                              rowUncovered && 'opacity-65',
                            )}
                            onClick={() => onSelectWork(row.work_id)}
                          >
                            <td className="max-w-[300px] px-4 py-2.5">
                              <div className="flex items-start gap-1.5">
                                {hasMultiPlatforms && (
                                  <button
                                    type="button"
                                    aria-expanded={isExpanded}
                                    aria-label={isExpanded ? t('umedaCreation.analytics.collapsePlatforms') : t('umedaCreation.analytics.expandPlatforms')}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setExpandedWorks((prev) => ({ ...prev, [row.work_id]: !prev[row.work_id] }));
                                    }}
                                    className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-tertiary)] hover:bg-[var(--surface-chip)] hover:text-[var(--text-primary)]"
                                  >
                                    {isExpanded ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                                  </button>
                                )}
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-semibold text-[var(--text-primary)]">
                                      {row.slug || row.work_title}
                                    </span>
                                    {verPair ? (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          if (row.template_id && onOpenTemplate) onOpenTemplate(row.template_id);
                                        }}
                                        className="inline-flex items-center gap-1 text-11 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                      >
                                        <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
                                        {verPair}
                                      </button>
                                    ) : kindTemplates.length > 0 ? (
                                      <div onClick={(e) => e.stopPropagation()}>
                                        <CreationSelect
                                          size="xs"
                                          className="h-6 px-2 text-10"
                                          label={t('umedaCreation.analytics.bindTemplateInline')}
                                          value=""
                                          onValueChange={(next) => {
                                            if (next) void handleQuickBindTemplate(row.work_id, next);
                                          }}
                                          options={[
                                            { value: '', label: `+ ${t('umedaCreation.analytics.bindTemplateInline')}` },
                                            ...kindTemplates.map((tpl) => ({
                                              value: tpl.id,
                                              label: `${tpl.version} · ${tpl.title}`,
                                            })),
                                          ]}
                                        />
                                      </div>
                                    ) : null}
                                    {!hasMultiPlatforms && (
                                      <span className="text-11 text-[var(--text-tertiary)]">
                                        {platformDisplayLabel(row.platform, i18n.language)}
                                      </span>
                                    )}
                                  </div>

                                  {hasMultiPlatforms && summary ? (
                                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-11 text-[var(--text-tertiary)]">
                                      <span className="max-w-[180px] truncate" title={row.work_title}>{row.work_title}</span>
                                      <span className="tabular-nums">
                                        {summary.platforms
                                          .map((p) => `${platformDisplayLabel(p.platform, i18n.language)} ${formatCompactMetric(p.snapshot.views)}`)
                                          .join(' · ')}
                                      </span>
                                    </div>
                                  ) : row.slug ? (
                                    <div className="mt-0.5 flex items-center gap-1.5 text-11 text-[var(--text-tertiary)]">
                                      <span className="max-w-[220px] truncate" title={row.platform_title}>{row.platform_title}</span>
                                      {row.platform_url && (
                                        <a
                                          href={row.platform_url}
                                          target="_blank"
                                          rel="noreferrer"
                                          onClick={(e) => e.stopPropagation()}
                                          className="inline-flex items-center text-[var(--accent-emphasis)] hover:underline"
                                        >
                                          <ExternalLink size={10} aria-hidden="true" />
                                        </a>
                                      )}
                                    </div>
                                  ) : null}
                                </div>
                              </div>
                            </td>

                            {renderMetricCells(row, { isSubRow: false, highlightEligible: true })}
                          </tr>

                          {isExpanded && summary && summary.platforms.map((sub) => (
                            <tr
                              key={`${sub.publication_id}-${sub.snapshot.id}`}
                              className={cn(
                                'cursor-pointer bg-[var(--surface)]/55 transition-colors hover:bg-[var(--surface-hover-soft)]',
                                sub.window_match === 'uncovered' && 'opacity-65',
                              )}
                              onClick={() => onSelectWork(sub.work_id)}
                            >
                              <td className="max-w-[300px] py-2 pl-10 pr-4">
                                <div className="flex items-center gap-1.5 text-11">
                                  <span className="font-medium text-[var(--text-secondary)]">
                                    {platformDisplayLabel(sub.platform, i18n.language)}
                                  </span>
                                  <span className="max-w-[200px] truncate text-[var(--text-tertiary)]" title={sub.platform_title}>
                                    {sub.platform_title}
                                  </span>
                                  {sub.platform_url && (
                                    <a
                                      href={sub.platform_url}
                                      target="_blank"
                                      rel="noreferrer"
                                      onClick={(e) => e.stopPropagation()}
                                      className="inline-flex items-center text-[var(--accent-emphasis)] hover:underline"
                                    >
                                      <ExternalLink size={10} aria-hidden="true" />
                                    </a>
                                  )}
                                </div>
                              </td>
                              {renderMetricCells(sub, { isSubRow: true, highlightEligible: false })}
                            </tr>
                          ))}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
