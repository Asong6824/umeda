import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  CREATION_PLATFORM_PRESETS,
  computeTemplateAggregates,
  formatCompactMetric,
  formatTemplateVersionPair,
  getFeedRatio,
  getFiveSecCompletionRate,
  getTwoSecBounceRate,
  platformDisplayLabel,
  type CreationKind,
  type CreationMetricComparisonRow,
  type CreationOverviewStats,
  type CreationTemplate,
} from '@umeda/maker-shared/creation-studio';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { requestCreation } from './client';
import {
  CreationScatterChart,
  TemplateEvolutionChart,
  TemplateRetentionFunnel,
  TemplateVersionScorecards,
  formatAvgWatchDisplay,
} from './CreationAnalyticsCharts';
import { orderTemplatesForEvolution, templateColorVar } from './creationPalette';

interface CreationAnalyticsViewProps {
  stats: CreationOverviewStats | null;
  templates: CreationTemplate[];
  kindFilter: CreationKind | 'all';
  initialTemplateFilter?: string | null;
  version: number;
  onSelectWork: (workId: string) => void;
  onOpenTemplate?: (templateId: string) => void;
  onChanged?: () => void;
}

type WindowChoice = 'latest' | '24h' | '72h' | '7d';
type SortKey = 'published_at' | 'views' | 'two_sec_bounce' | 'five_sec_completion' | 'avg_watch' | 'completion' | 'followers';
type TableMode = 'episodes' | 'versions';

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
  stats,
  templates,
  kindFilter,
  initialTemplateFilter = null,
  version,
  onSelectWork,
  onOpenTemplate,
  onChanged,
}: CreationAnalyticsViewProps) {
  const { t, i18n } = useTranslation();
  const [platform, setPlatform] = useState<string>('all');
  const [seriesFilter, setSeriesFilter] = useState<string>('all');
  const [templateFilter, setTemplateFilter] = useState<string | null>(initialTemplateFilter);
  const [windowChoice, setWindowChoice] = useState<WindowChoice>('latest');
  const [tableMode, setTableMode] = useState<TableMode>('episodes');
  const [sortBy, setSortBy] = useState<SortKey>('published_at');
  const [sortAsc, setSortAsc] = useState(false);
  const [rows, setRows] = useState<CreationMetricComparisonRow[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setTemplateFilter(initialTemplateFilter ?? null);
  }, [initialTemplateFilter]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    const targetHours = windowChoice === '24h' ? 24 : windowChoice === '72h' ? 72 : windowChoice === '7d' ? 168 : undefined;
    void requestCreation({
      operation: 'query_metrics',
      mode: targetHours ? 'window' : 'latest',
      ...(targetHours ? { target_hours: targetHours } : {}),
      ...(platform !== 'all' ? { platform } : {}),
      ...(kindFilter !== 'all' ? { kind: kindFilter } : {}),
      ...(seriesFilter !== 'all' ? { series_id: seriesFilter } : {}),
      limit: 160,
    }).then((res) => {
      if (alive) {
        setRows(res.comparisons ?? []);
        setLoading(false);
      }
    }).catch(() => {
      if (alive) setLoading(false);
    });
    return () => { alive = false; };
  }, [platform, seriesFilter, windowChoice, kindFilter, version]);

  const orderedTemplates = useMemo(() => orderTemplatesForEvolution(templates), [templates]);
  const orderedTemplateIds = useMemo(() => orderedTemplates.map((tpl) => tpl.id), [orderedTemplates]);

  const seriesOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of rows) {
      if (r.series_id) map.set(r.series_id, r.series_title || r.series_id);
    }
    for (const tpl of orderedTemplates) {
      if (tpl.series_id && !map.has(tpl.series_id)) map.set(tpl.series_id, tpl.series_title || tpl.series_id);
    }
    return [...map.entries()];
  }, [rows, orderedTemplates]);

  // All template aggregates for the current series/platform/window (used by scorecards + funnel + version summary table)
  const aggregates = useMemo(
    () => computeTemplateAggregates(rows, orderedTemplates),
    [rows, orderedTemplates],
  );

  // Filtered rows when user clicks a template version card or selects from template dropdown
  const tableRows = useMemo(() => {
    const filtered = templateFilter
      ? rows.filter((r) => r.template_id === templateFilter || r.previous_template_id === templateFilter)
      : rows;
    const copy = [...filtered];
    const dir = sortAsc ? 1 : -1;
    copy.sort((a, b) => {
      const pick = (row: CreationMetricComparisonRow): number => {
        if (sortBy === 'published_at') return row.published_at ?? row.snapshot.captured_at;
        if (sortBy === 'views') return row.snapshot.views ?? -1;
        if (sortBy === 'two_sec_bounce') return getTwoSecBounceRate(row.snapshot) ?? (sortAsc ? 999 : -1);
        if (sortBy === 'five_sec_completion') return getFiveSecCompletionRate(row.snapshot) ?? -1;
        if (sortBy === 'avg_watch') return row.snapshot.avg_watch_sec ?? -1;
        if (sortBy === 'completion') return row.snapshot.completion_rate ?? -1;
        return row.snapshot.new_followers ?? -1;
      };
      return (pick(a) - pick(b)) * dir;
    });
    return copy;
  }, [rows, templateFilter, sortBy, sortAsc]);

  // Best/worst bounds for subtle conditional heat emphasis in the table
  const bounds = useMemo(() => {
    const viewsList = tableRows.map((r) => r.snapshot.views ?? 0);
    const bounceList = tableRows.map((r) => getTwoSecBounceRate(r.snapshot)).filter((v): v is number => v !== null);
    const comp5List = tableRows.map((r) => getFiveSecCompletionRate(r.snapshot)).filter((v): v is number => v !== null);
    const compList = tableRows.map((r) => r.snapshot.completion_rate).filter((v): v is number => v !== null);
    return {
      maxViews: Math.max(1, ...viewsList),
      bestBounce: bounceList.length >= 2 ? Math.min(...bounceList) : null,
      worstBounce: bounceList.length >= 2 ? Math.max(...bounceList) : null,
      best5s: comp5List.length >= 2 ? Math.max(...comp5List) : null,
      bestCompletion: compList.length >= 2 ? Math.max(...compList) : null,
    };
  }, [tableRows]);

  // Derived short-video headline KPIs across current rows
  const headlineMetrics = useMemo(() => {
    const b2 = rows.map((r) => getTwoSecBounceRate(r.snapshot)).filter((v): v is number => v !== null);
    const c5 = rows.map((r) => getFiveSecCompletionRate(r.snapshot)).filter((v): v is number => v !== null);
    const avgB2 = b2.length > 0 ? Math.round((b2.reduce((a, b) => a + b, 0) / b2.length) * 10) / 10 : null;
    const avgC5 = c5.length > 0 ? Math.round((c5.reduce((a, b) => a + b, 0) / c5.length) * 10) / 10 : null;
    return { avgB2, avgC5 };
  }, [rows]);

  const toggleSort = (key: SortKey) => {
    if (sortBy === key) {
      setSortAsc((prev) => !prev);
    } else {
      setSortBy(key);
      // Lower 2s bounce is better, so default ascending when clicking 2s bounce column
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

  return (
    <div className="flex flex-col gap-5 px-7 pb-10 pt-5">
      {/* KPI Strip */}
      {stats && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] px-4 py-3">
            <div className="text-11 text-[var(--text-tertiary)]">{t('umedaCreation.stats.totalViews')}</div>
            <div className="mt-1 text-18 font-semibold text-[var(--text-primary)] tabular-nums">
              {formatCompactMetric(stats.total_views)}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] px-4 py-3">
            <div className="text-11 text-[var(--text-tertiary)]">{t('umedaCreation.stats.published')}</div>
            <div className="mt-1 text-18 font-semibold text-[var(--text-primary)] tabular-nums">
              {stats.published_publications}
              <span className="ml-1 text-11 font-normal text-[var(--text-tertiary)]">/ {stats.total_works}</span>
            </div>
          </div>
          <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] px-4 py-3">
            <div className="text-11 text-[var(--text-tertiary)]">{t('umedaCreation.metrics.twoSecBounce')}</div>
            <div className="mt-1 text-18 font-semibold text-[var(--text-primary)] tabular-nums">
              {headlineMetrics.avgB2 !== null ? `${headlineMetrics.avgB2}%` : '—'}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] px-4 py-3">
            <div className="text-11 text-[var(--text-tertiary)]">{t('umedaCreation.metrics.fiveSecCompletion')}</div>
            <div className="mt-1 text-18 font-semibold text-[var(--text-primary)] tabular-nums">
              {headlineMetrics.avgC5 !== null ? `${headlineMetrics.avgC5}%` : '—'}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] px-4 py-3">
            <div className="text-11 text-[var(--text-tertiary)]">{t('umedaCreation.stats.avgCompletion')}</div>
            <div className="mt-1 text-18 font-semibold text-[var(--text-primary)] tabular-nums">
              {stats.avg_completion_rate !== null ? `${stats.avg_completion_rate}%` : '—'}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] px-4 py-3">
            <div className="text-11 text-[var(--text-tertiary)]">{t('umedaCreation.stats.newFollowers')}</div>
            <div className="mt-1 text-18 font-semibold text-[var(--text-primary)] tabular-nums">
              {formatCompactMetric(stats.total_new_followers)}
            </div>
          </div>
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {seriesOptions.length > 0 && (
            <select
              aria-label={t('umedaCreation.allSeries')}
              value={seriesFilter}
              onChange={(e) => setSeriesFilter(e.target.value)}
              className="h-8 rounded-full border border-[var(--border-default)] bg-[var(--surface-elevated)] px-3 text-12 text-[var(--text-primary)]"
            >
              <option value="all">{t('umedaCreation.allSeries')}</option>
              {seriesOptions.map(([sid, stitle]) => (
                <option key={sid} value={sid}>{stitle}</option>
              ))}
            </select>
          )}

          <select
            aria-label={t('umedaCreation.publication.platform')}
            value={platform}
            onChange={(e) => setPlatform(e.target.value)}
            className="h-8 rounded-full border border-[var(--border-default)] bg-[var(--surface-elevated)] px-3 text-12 text-[var(--text-primary)]"
          >
            <option value="all">{t('umedaCreation.analytics.allPlatforms')}</option>
            {CREATION_PLATFORM_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>{platformDisplayLabel(p.id, i18n.language)}</option>
            ))}
          </select>

          {orderedTemplates.length > 0 && (
            <select
              aria-label={t('umedaCreation.analytics.templateCol')}
              value={templateFilter ?? ''}
              onChange={(e) => setTemplateFilter(e.target.value || null)}
              className="h-8 rounded-full border border-[var(--border-default)] bg-[var(--surface-elevated)] px-3 text-12 text-[var(--text-primary)]"
            >
              <option value="">{t('umedaCreation.analytics.allTemplates')}</option>
              {orderedTemplates.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.version} · {tpl.title}
                </option>
              ))}
            </select>
          )}

          <SegmentedControl
            aria-label={t('umedaCreation.analytics.windowLatest')}
            value={windowChoice}
            onValueChange={(v) => setWindowChoice(v as WindowChoice)}
            options={[
              { value: 'latest', label: t('umedaCreation.analytics.windowLatest') },
              { value: '24h', label: '24h' },
              { value: '72h', label: '72h' },
              { value: '7d', label: '7d' },
            ]}
          />
        </div>

        <SegmentedControl
          aria-label={t('umedaCreation.analytics.tableViewMode')}
          value={tableMode}
          onValueChange={(v) => setTableMode(v as TableMode)}
          options={[
            { value: 'episodes', label: t('umedaCreation.analytics.episodeDetailTable') },
            { value: 'versions', label: t('umedaCreation.analytics.versionSummaryTable') },
          ]}
        />
      </div>

      {loading ? (
        <div className="flex justify-center py-12"><Spinner /></div>
      ) : rows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--border-default)] px-6 py-14 text-center">
          <p className="text-15 font-medium text-[var(--text-primary)]">{t('umedaCreation.analytics.empty')}</p>
          <p className="mt-1.5 text-13 text-[var(--text-secondary)]">{t('umedaCreation.analytics.emptyHint')}</p>
        </div>
      ) : (
        <>
          {/* 1. Template Version Scorecards */}
          <TemplateVersionScorecards
            aggregates={aggregates}
            orderedTemplateIds={orderedTemplateIds}
            activeTemplateId={templateFilter}
            onToggleTemplate={setTemplateFilter}
            onOpenTemplate={onOpenTemplate}
          />

          {/* 2. Evolution Trend Chart (Episodes with template change milestones / Version means) */}
          <TemplateEvolutionChart
            rows={rows}
            aggregates={aggregates}
            orderedTemplateIds={orderedTemplateIds}
            activeTemplateId={templateFilter}
            onSelectWork={onSelectWork}
            onToggleTemplate={setTemplateFilter}
          />

          {/* 3 & 4. Retention Funnel + Growth Velocity / Hook Quadrant Scatter */}
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <TemplateRetentionFunnel
              aggregates={aggregates}
              orderedTemplateIds={orderedTemplateIds}
              activeTemplateId={templateFilter}
              onToggleTemplate={setTemplateFilter}
            />
            <CreationScatterChart
              rows={rows}
              orderedTemplateIds={orderedTemplateIds}
              activeTemplateId={templateFilter}
              onSelectWork={onSelectWork}
            />
          </div>

          {/* 5. Template-Linked Playback Review Table (Mode: Episodes or Version Summary) */}
          {tableMode === 'versions' ? (
            <div className="overflow-x-auto rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)]">
              <table className="w-full text-left text-12 tabular-nums">
                <thead>
                  <tr className="border-b border-[var(--border-default)] text-11 text-[var(--text-secondary)]">
                    <th className="px-4 py-2.5 font-medium">{t('umedaCreation.analytics.templateCol')}</th>
                    <th className="px-3 py-2.5 font-medium">{t('umedaCreation.analytics.episodesCol')}</th>
                    <th className="px-3 py-2.5 text-right font-medium">{t('umedaCreation.templates.avgViews')}</th>
                    <th className="px-3 py-2.5 text-right font-medium">{t('umedaCreation.metrics.feedRatio')}</th>
                    <th className="px-3 py-2.5 text-right font-medium">{t('umedaCreation.metrics.twoSecBounce')}</th>
                    <th className="px-3 py-2.5 text-right font-medium">{t('umedaCreation.metrics.fiveSecCompletion')}</th>
                    <th className="px-3 py-2.5 text-right font-medium">{t('umedaCreation.metrics.avgWatch')}</th>
                    <th className="px-3 py-2.5 text-right font-medium">{t('umedaCreation.metrics.completion')}</th>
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
                            <span className="rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-11 font-semibold text-[var(--text-primary)]">
                              {agg.template_id ? agg.version : t('umedaCreation.analytics.unlinkedTemplate')}
                            </span>
                            {agg.title && (
                              <span className="font-medium text-[var(--text-primary)]">{agg.title}</span>
                            )}
                          </div>
                          {agg.summary && (
                            <p
                              className="mt-1 max-w-[340px] truncate text-11 text-[var(--text-tertiary)]"
                              title={agg.summary}
                            >
                              {agg.summary}
                            </p>
                          )}
                        </td>
                        <td className="px-3 py-3 text-[var(--text-secondary)]">
                          <div>{agg.episode_labels.join(', ')}</div>
                          <div className="text-10 text-[var(--text-tertiary)]">
                            {t('umedaCreation.analytics.sampleEpisodes', { count: agg.work_ids.length })}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-right font-semibold text-[var(--text-primary)]">
                          <div>{formatCompactMetric(agg.avg_views)}</div>
                          {agg.avg_views_per_hour !== null && (
                            <div className="text-10 font-normal text-[var(--text-tertiary)]">{agg.avg_views_per_hour}/h</div>
                          )}
                        </td>
                        <td className="px-3 py-3 text-right text-[var(--text-primary)]">
                          {agg.avg_feed_ratio !== null ? `${agg.avg_feed_ratio}%` : '—'}
                        </td>
                        <td className="px-3 py-3 text-right font-medium text-[var(--text-primary)]">
                          {agg.avg_two_sec_bounce !== null ? `${agg.avg_two_sec_bounce}%` : '—'}
                        </td>
                        <td className="px-3 py-3 text-right font-medium text-[var(--text-primary)]">
                          {agg.avg_five_sec_completion !== null ? `${agg.avg_five_sec_completion}%` : '—'}
                        </td>
                        <td className="px-3 py-3 text-right text-[var(--text-primary)]">
                          {agg.avg_watch_sec !== null ? `${agg.avg_watch_sec}s` : '—'}
                          {agg.avg_watch_ratio !== null && (
                            <div className="text-10 text-[var(--text-tertiary)]">({agg.avg_watch_ratio}%)</div>
                          )}
                        </td>
                        <td className="px-3 py-3 text-right font-medium text-[var(--text-primary)]">
                          {agg.avg_completion_rate !== null ? `${agg.avg_completion_rate}%` : '—'}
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
                    <th className="px-4 py-2.5 font-medium">{t('umedaCreation.analytics.episodeAndTemplate')}</th>
                    <th className="px-2.5 py-2.5 font-medium">
                      <button type="button" onClick={() => toggleSort('published_at')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                        {t('umedaCreation.publication.publishedAt')} {renderSortIcon('published_at')}
                      </button>
                    </th>
                    <th className="px-2.5 py-2.5 text-right font-medium">{t('umedaCreation.analytics.publishAge')}</th>
                    <th className="px-3 py-2.5 text-right font-medium">
                      <button type="button" onClick={() => toggleSort('views')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                        {t('umedaCreation.metrics.views')} {renderSortIcon('views')}
                      </button>
                    </th>
                    <th className="px-2.5 py-2.5 text-right font-medium">{t('umedaCreation.metrics.feedRatio')}</th>
                    <th className="px-2.5 py-2.5 text-right font-medium">
                      <button type="button" onClick={() => toggleSort('two_sec_bounce')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                        {t('umedaCreation.metrics.twoSecBounce')} {renderSortIcon('two_sec_bounce')}
                      </button>
                    </th>
                    <th className="px-2.5 py-2.5 text-right font-medium">
                      <button type="button" onClick={() => toggleSort('five_sec_completion')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                        {t('umedaCreation.metrics.fiveSecCompletion')} {renderSortIcon('five_sec_completion')}
                      </button>
                    </th>
                    <th className="px-2.5 py-2.5 text-right font-medium">
                      <button type="button" onClick={() => toggleSort('avg_watch')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                        {t('umedaCreation.metrics.avgWatch')} {renderSortIcon('avg_watch')}
                      </button>
                    </th>
                    <th className="px-2.5 py-2.5 text-right font-medium">
                      <button type="button" onClick={() => toggleSort('completion')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                        {t('umedaCreation.metrics.completion')} {renderSortIcon('completion')}
                      </button>
                    </th>
                    <th className="px-2.5 py-2.5 text-right font-medium">{t('umedaCreation.analytics.favsLikesCol')}</th>
                    <th className="px-3 py-2.5 text-right font-medium">
                      <button type="button" onClick={() => toggleSort('followers')} className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
                        {t('umedaCreation.metrics.newFollowers')} {renderSortIcon('followers')}
                      </button>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-default)]">
                  {tableRows.map((row) => {
                    const color = templateColorVar(row.template_id, orderedTemplateIds);
                    const verPair = formatTemplateVersionPair(row.template_version, row.previous_template_version);
                    const viewsRatio = Math.max(3, Math.round(((row.snapshot.views ?? 0) / bounds.maxViews) * 100));
                    const feedRatio = getFeedRatio(row.snapshot);
                    const estFeedViews = feedRatio !== null && typeof row.snapshot.views === 'number'
                      ? Math.round((row.snapshot.views * feedRatio) / 100)
                      : null;
                    const bounce2s = getTwoSecBounceRate(row.snapshot);
                    const comp5s = getFiveSecCompletionRate(row.snapshot);
                    const watch = formatAvgWatchDisplay(row);
                    const isBestBounce = bounce2s !== null && bounds.bestBounce !== null && bounce2s === bounds.bestBounce;
                    const isWorstBounce = bounce2s !== null && bounds.worstBounce !== null && bounce2s === bounds.worstBounce && bounds.worstBounce !== bounds.bestBounce;
                    const isBest5s = comp5s !== null && bounds.best5s !== null && comp5s === bounds.best5s;
                    const isBestComp = row.snapshot.completion_rate !== null && bounds.bestCompletion !== null && row.snapshot.completion_rate === bounds.bestCompletion;

                    return (
                      <tr
                        key={`${row.publication_id}-${row.snapshot.id}`}
                        className="cursor-pointer transition-colors hover:bg-[var(--surface-hover-soft)]"
                        onClick={() => onSelectWork(row.work_id)}
                      >
                        {/* Episode + Template version */}
                        <td className="px-4 py-2.5">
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
                                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface)] px-2 py-0.5 text-11 font-medium text-[var(--text-primary)] hover:border-[var(--accent-emphasis)]"
                              >
                                <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
                                {verPair}
                              </button>
                            ) : orderedTemplates.length > 0 ? (
                              <select
                                aria-label={t('umedaCreation.analytics.bindTemplateInline')}
                                value=""
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => {
                                  e.stopPropagation();
                                  if (e.target.value) void handleQuickBindTemplate(row.work_id, e.target.value);
                                }}
                                className="h-6 rounded-full border border-dashed border-[var(--border-default)] bg-transparent px-2 text-10 text-[var(--text-tertiary)] hover:border-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                              >
                                <option value="">+ {t('umedaCreation.analytics.bindTemplateInline')}</option>
                                {orderedTemplates.map((tpl) => (
                                  <option key={tpl.id} value={tpl.id}>
                                    {tpl.version} · {tpl.title}
                                  </option>
                                ))}
                              </select>
                            ) : null}
                            <span className="rounded-full bg-[var(--surface-chip)] px-1.5 py-0.5 text-10 text-[var(--text-secondary)]">
                              {platformDisplayLabel(row.platform, i18n.language)}
                            </span>
                          </div>
                          {row.slug && (
                            <div className="mt-0.5 flex items-center gap-1.5 text-11 text-[var(--text-tertiary)]">
                              <span className="max-w-[200px] truncate" title={row.platform_title}>{row.platform_title}</span>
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
                          )}
                        </td>

                        {/* Publish time */}
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-11 text-[var(--text-secondary)]">
                          {formatShortPublishDate(row.published_at)}
                        </td>

                        {/* Age since publish */}
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-right text-11 text-[var(--text-secondary)]">
                          {row.snapshot.hours_since_publish !== null ? `${row.snapshot.hours_since_publish}h` : '—'}
                        </td>

                        {/* Views + template-colored bar */}
                        <td className="min-w-[100px] px-3 py-2.5 text-right">
                          <div className="font-semibold text-[var(--text-primary)]">
                            {formatCompactMetric(row.snapshot.views)}
                          </div>
                          <div className="ml-auto mt-1 h-1.5 w-20 overflow-hidden rounded-[2px] bg-[var(--surface)]">
                            <div
                              className="h-full rounded-[2px]"
                              style={{ width: `${viewsRatio}%`, backgroundColor: color }}
                            />
                          </div>
                        </td>

                        {/* Feed ratio */}
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-right text-[var(--text-primary)]">
                          {feedRatio !== null ? (
                            <>
                              <span className="font-medium">{feedRatio}%</span>
                              {estFeedViews !== null && (
                                <span className="ml-1 text-10 text-[var(--text-tertiary)]">
                                  (~{formatCompactMetric(estFeedViews)})
                                </span>
                              )}
                            </>
                          ) : '—'}
                        </td>

                        {/* 2s bounce rate (lower is better) */}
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
                              {bounce2s.toFixed(2)}%
                            </span>
                          ) : '—'}
                        </td>

                        {/* 5s completion rate */}
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-right">
                          {comp5s !== null ? (
                            <span
                              className={cn(
                                'font-medium',
                                isBest5s ? 'text-[var(--status-success)]' : 'text-[var(--text-primary)]',
                              )}
                            >
                              {comp5s.toFixed(2)}%
                            </span>
                          ) : '—'}
                        </td>

                        {/* Avg watch time & % */}
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-right text-[var(--text-primary)]">
                          <span className="font-medium">{watch.main}</span>
                          {watch.ratio && (
                            <div className="text-10 text-[var(--text-tertiary)]">{watch.ratio}</div>
                          )}
                        </td>

                        {/* Full completion rate */}
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-right">
                          {row.snapshot.completion_rate !== null ? (
                            <span
                              className={cn(
                                'font-medium',
                                isBestComp ? 'text-[var(--status-success)]' : 'text-[var(--text-primary)]',
                              )}
                            >
                              {row.snapshot.completion_rate.toFixed(2)}%
                            </span>
                          ) : '—'}
                        </td>

                        {/* Favorites / Likes */}
                        <td className="whitespace-nowrap px-2.5 py-2.5 text-right text-[var(--text-secondary)]">
                          {row.snapshot.favorites ?? 0} / {row.snapshot.likes ?? 0}
                        </td>

                        {/* New followers */}
                        <td className="whitespace-nowrap px-3 py-2.5 text-right font-medium text-[var(--text-primary)]">
                          {row.snapshot.new_followers ?? 0}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
