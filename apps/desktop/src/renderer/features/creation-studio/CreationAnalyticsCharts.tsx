import { useMemo, useState } from 'react';
import { Award } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  formatCompactMetric,
  formatTemplateVersionPair,
  getAvgWatchRatio,
  getFeedRatio,
  getFiveSecCompletionRate,
  getTwoSecBounceRate,
  type CreationKnownKind,
  type CreationMetricComparisonRow,
  type CreationTemplateAggregate,
} from '@umeda/maker-shared/creation-studio';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { cn } from '@/lib/utils';
import { templateColorVar } from './creationPalette';

/* ── Shared helpers ──────────────────────────────────────────────────────── */

function formatDelta(
  current: number | null,
  previous: number | null,
  unit: string,
  lowerIsBetter = false,
): { text: string; positive: boolean } | null {
  if (current === null || previous === null) return null;
  const diff = Math.round((current - previous) * 100) / 100;
  if (Math.abs(diff) < 0.01) return null;
  const positive = lowerIsBetter ? diff < 0 : diff > 0;
  const sign = diff > 0 ? '+' : '';
  return {
    text: `${sign}${diff}${unit} ${diff > 0 ? '↑' : '↓'}`,
    positive,
  };
}

/** Produce clean human-readable Y-axis ticks instead of jagged decimals like 49.3 / 68.5. */
function computeNiceAxis(rawMin: number, rawMax: number, allowNonZeroFloor: boolean): { yMin: number; yMax: number; ticks: number[] } {
  const safeMax = rawMax <= 0 ? 10 : rawMax;
  const floorCandidate = allowNonZeroFloor && rawMin > 0 ? Math.max(0, rawMin * 0.8) : 0;
  const rawSpan = Math.max(1, safeMax * 1.1 - floorCandidate);
  const roughStep = rawSpan / 3;
  const pow10 = 10 ** Math.floor(Math.log10(roughStep));
  const norm = roughStep / pow10;
  const niceFactor = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = niceFactor * pow10;

  const yMin = allowNonZeroFloor ? Math.max(0, Math.floor(floorCandidate / step) * step) : 0;
  const yMax = Math.max(yMin + step * 2, Math.ceil((safeMax * 1.06) / step) * step);
  const ticks: number[] = [];
  const totalSteps = Math.max(2, Math.min(4, Math.round((yMax - yMin) / step)));
  const finalStep = (yMax - yMin) / totalSteps;
  for (let i = 0; i <= totalSteps; i += 1) {
    ticks.push(Math.round((yMin + finalStep * i) * 100) / 100);
  }
  return { yMin, yMax, ticks };
}

export function formatAvgWatchDisplay(row: CreationMetricComparisonRow): { main: string; ratio: string | null } {
  const sec = row.snapshot.avg_watch_sec;
  if (sec === null) return { main: '—', ratio: null };
  const ratio = getAvgWatchRatio(row.snapshot, row.duration_sec);
  return {
    main: `${sec}s`,
    ratio: ratio !== null ? `(${ratio}%)` : null,
  };
}

/* ── Unified Focused Analytics Chart Card ────────────────────────────────── */

type ChartTab = 'trend' | 'growth' | 'funnel';
export type CreationAnalyticsViewMode = 'episodes' | 'versions';
type TrendMetricKey =
  | 'two_sec_bounce'
  | 'five_sec_completion'
  | 'avg_watch_sec'
  | 'completion_rate'
  | 'views'
  | 'feed_ratio'
  | 'engagement_rate';

interface EpisodeTrendPoint {
  key: string;
  label: string;
  subLabel: string;
  value: number;
  interpolated: boolean;
  templateId: string | null;
  isWrappedPalette: boolean;
  versionLabel: string;
  workId: string;
  detailLines: string[];
}

interface GrowthSeries {
  workId: string;
  label: string;
  title: string;
  templateId: string | null;
  versionLabel: string;
  color: string;
  isWrappedPalette: boolean;
  points: Array<{ hours: number; views: number; captured_at: number }>;
}

export function CreationReviewChartCard({
  activeKind,
  viewMode,
  rows,
  aggregates,
  orderedTemplateIds,
  activeTemplateId,
  onSelectWork,
  onToggleTemplate,
}: {
  activeKind: CreationKnownKind;
  viewMode: CreationAnalyticsViewMode;
  rows: readonly CreationMetricComparisonRow[];
  aggregates: readonly CreationTemplateAggregate[];
  orderedTemplateIds: readonly string[];
  activeTemplateId: string | null;
  onSelectWork: (workId: string) => void;
  onToggleTemplate: (templateId: string | null) => void;
}) {
  const { t } = useTranslation();
  const [chartTab, setChartTab] = useState<ChartTab>('trend');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [hoveredGrowthWorkId, setHoveredGrowthWorkId] = useState<string | null>(null);

  const isArticle = activeKind === 'article';
  const coveredRows = useMemo(
    () => rows.filter((r) => r.window_match !== 'uncovered'),
    [rows],
  );

  const availableMetrics = useMemo<TrendMetricKey[]>(() => {
    const source = coveredRows.length > 0 ? coveredRows : rows;
    const list: TrendMetricKey[] = [];
    if (isArticle) {
      list.push('views');
      if (source.some((r) => typeof r.snapshot.completion_rate === 'number')) list.push('completion_rate');
      if (source.some((r) => typeof r.snapshot.avg_watch_sec === 'number')) list.push('avg_watch_sec');
      if (source.some((r) => typeof r.engagement_rate === 'number')) list.push('engagement_rate');
      return list;
    }
    if (source.some((r) => getTwoSecBounceRate(r.snapshot) !== null)) list.push('two_sec_bounce');
    if (source.some((r) => getFiveSecCompletionRate(r.snapshot) !== null)) list.push('five_sec_completion');
    if (source.some((r) => typeof r.snapshot.avg_watch_sec === 'number')) list.push('avg_watch_sec');
    if (source.some((r) => typeof r.snapshot.completion_rate === 'number')) list.push('completion_rate');
    list.push('views');
    if (source.some((r) => getFeedRatio(r.snapshot) !== null)) list.push('feed_ratio');
    return list;
  }, [coveredRows, rows, isArticle]);

  const [metric, setMetric] = useState<TrendMetricKey>('two_sec_bounce');
  const effectiveMetric = availableMetrics.includes(metric) ? metric : availableMetrics[0];

  const metricMeta: Record<TrendMetricKey, { label: string; unit: string; lowerIsBetter: boolean }> = {
    two_sec_bounce: { label: t('umedaCreation.metrics.twoSecBounce'), unit: '%', lowerIsBetter: true },
    five_sec_completion: { label: t('umedaCreation.metrics.fiveSecCompletion'), unit: '%', lowerIsBetter: false },
    avg_watch_sec: { label: t('umedaCreation.metrics.avgWatch'), unit: 's', lowerIsBetter: false },
    completion_rate: {
      label: isArticle ? t('umedaCreation.metrics.readCompletion') : t('umedaCreation.metrics.completion'),
      unit: '%',
      lowerIsBetter: false,
    },
    views: {
      label: isArticle ? t('umedaCreation.metrics.reads') : t('umedaCreation.metrics.videoViews'),
      unit: '',
      lowerIsBetter: false,
    },
    feed_ratio: { label: t('umedaCreation.metrics.feedRatio'), unit: '%', lowerIsBetter: false },
    engagement_rate: { label: t('umedaCreation.analytics.engagement'), unit: '%', lowerIsBetter: false },
  };
  const currentMeta = metricMeta[effectiveMetric];

  const linkedAggs = useMemo(
    () => aggregates.filter((a) => a.template_id !== null),
    [aggregates],
  );

  const templateIndexMap = useMemo(
    () => new Map(orderedTemplateIds.map((id, idx) => [id, idx])),
    [orderedTemplateIds],
  );

  // Funnel stages scoped strictly to activeKind
  const { funnelStages, hasDuplicateFunnelVersion } = useMemo(() => {
    const visibleAggs = aggregates.filter((a) => a.template_id !== null || aggregates.length === 1);
    const versionCounts = new Map<string, number>();
    for (const agg of visibleAggs) {
      versionCounts.set(agg.version, (versionCounts.get(agg.version) ?? 0) + 1);
    }
    const duplicateVersions = new Set(
      [...versionCounts.entries()].filter(([, count]) => count > 1).map(([version]) => version),
    );
    const defs: Array<{
      id: string;
      label: string;
      hint: string;
      pick: (a: CreationTemplateAggregate) => number | null;
    }> = isArticle
      ? [
          {
            id: 'completion',
            label: t('umedaCreation.metrics.readCompletion'),
            hint: t('umedaCreation.analytics.funnelArticleReadHint'),
            pick: (a) => a.avg_completion_rate,
          },
          {
            id: 'engagement',
            label: t('umedaCreation.analytics.engagement'),
            hint: t('umedaCreation.analytics.funnelEngagementHint'),
            pick: (a) => a.avg_engagement_rate,
          },
        ]
      : [
          {
            id: 'ret2s',
            label: t('umedaCreation.analytics.funnel2sRetention'),
            hint: t('umedaCreation.analytics.funnel2sHint'),
            pick: (a) => a.avg_two_sec_retention,
          },
          {
            id: 'comp5s',
            label: t('umedaCreation.metrics.fiveSecCompletion'),
            hint: t('umedaCreation.analytics.funnel5sHint'),
            pick: (a) => a.avg_five_sec_completion,
          },
          {
            id: 'watchRatio',
            label: t('umedaCreation.analytics.funnelWatchRatio'),
            hint: t('umedaCreation.analytics.funnelWatchHint'),
            pick: (a) => a.avg_watch_ratio,
          },
          {
            id: 'completion',
            label: t('umedaCreation.metrics.completion'),
            hint: t('umedaCreation.analytics.funnelCompletionHint'),
            pick: (a) => a.avg_completion_rate,
          },
          {
            id: 'engagement',
            label: t('umedaCreation.analytics.engagement'),
            hint: t('umedaCreation.analytics.funnelEngagementHint'),
            pick: (a) => a.avg_engagement_rate,
          },
        ];
    const stages = defs
      .map((def) => {
        const items = visibleAggs
          .map((agg) => ({
            agg,
            value: def.pick(agg),
            disambiguated: duplicateVersions.has(agg.version),
          }))
          .filter((entry): entry is { agg: CreationTemplateAggregate; value: number; disambiguated: boolean } => entry.value !== null);
        if (items.length === 0) return null;
        const maxVal = Math.max(0.01, ...items.map((i) => i.value));
        const bestVal = Math.max(...items.map((i) => i.value));
        return { ...def, items, maxVal, bestVal };
      })
      .filter((s): s is NonNullable<typeof s> => s !== null);
    return {
      funnelStages: stages,
      hasDuplicateFunnelVersion: duplicateVersions.size > 0,
    };
  }, [aggregates, isArticle, t]);

  // Growth curves aligned by hours-since-publish for irregular ad-hoc captures
  const growthSeries = useMemo<GrowthSeries[]>(() => {
    const withPoints = rows
      .filter((r) => (r.growth_points?.length ?? 0) >= 1)
      .filter((r) => !activeTemplateId || r.template_id === activeTemplateId || r.previous_template_id === activeTemplateId);
    const hasMultiPoint = withPoints.some((r) => (r.growth_points?.length ?? 0) >= 2);
    if (!hasMultiPoint) return [];
    const sortedRecent = [...withPoints]
      .sort((a, b) => (b.published_at ?? b.snapshot.captured_at) - (a.published_at ?? a.snapshot.captured_at))
      .slice(0, 8)
      .reverse();
    return sortedRecent.map((row) => {
      const verPair = formatTemplateVersionPair(row.template_version, row.previous_template_version) ?? '—';
      const tplIdx = row.template_id ? (templateIndexMap.get(row.template_id) ?? 0) : 0;
      return {
        workId: row.work_id,
        label: row.slug || (row.work_title.length > 8 ? `${row.work_title.slice(0, 7)}…` : row.work_title),
        title: row.work_title,
        templateId: row.template_id ?? null,
        versionLabel: verPair,
        color: templateColorVar(row.template_id, orderedTemplateIds),
        isWrappedPalette: tplIdx >= 5,
        points: [...(row.growth_points ?? [])].sort((a, b) => a.hours - b.hours),
      };
    });
  }, [rows, activeTemplateId, templateIndexMap, orderedTemplateIds]);

  const showGrowthTab = growthSeries.length >= 1;
  const showFunnelTab = funnelStages.length >= 2;
  const effectiveTab: ChartTab =
    chartTab === 'funnel' && !showFunnelTab
      ? 'trend'
      : chartTab === 'growth' && !showGrowthTab
        ? 'trend'
        : chartTab;

  // Chronological episode points for Line Trend (strictly excludes uncovered window rows)
  const episodePoints = useMemo<EpisodeTrendPoint[]>(() => {
    const chrono = [...coveredRows].sort((a, b) => {
      const ta = a.published_at ?? a.snapshot.captured_at;
      const tb = b.published_at ?? b.snapshot.captured_at;
      if (ta !== tb) return ta - tb;
      return (a.slug ?? a.work_id).localeCompare(b.slug ?? b.work_id, undefined, { numeric: true });
    });

    const out: EpisodeTrendPoint[] = [];
    for (const row of chrono) {
      const snap = row.snapshot;
      const val =
        effectiveMetric === 'two_sec_bounce' ? getTwoSecBounceRate(snap)
          : effectiveMetric === 'five_sec_completion' ? getFiveSecCompletionRate(snap)
            : effectiveMetric === 'avg_watch_sec' ? snap.avg_watch_sec
              : effectiveMetric === 'completion_rate' ? snap.completion_rate
                : effectiveMetric === 'feed_ratio' ? getFeedRatio(snap)
                  : effectiveMetric === 'engagement_rate' ? row.engagement_rate
                    : snap.views;
      if (val === null) continue;
      const isInterp = row.window_match === 'interpolated';
      const verPair = formatTemplateVersionPair(row.template_version, row.previous_template_version) ?? '—';
      const tplIdx = row.template_id ? (templateIndexMap.get(row.template_id) ?? 0) : 0;
      const formattedVal = effectiveMetric === 'views' ? formatCompactMetric(val) : `${val}${currentMeta.unit}`;
      const detailLines = [
        `${row.slug ? `${row.slug} · ` : ''}${row.platform_title}`,
        `${t('umedaCreation.analytics.templateCol')}: ${verPair}${row.template_title ? ` (${row.template_title})` : ''}`,
        `${currentMeta.label}: ${isInterp ? '~' : ''}${formattedVal}`,
        snap.hours_since_publish !== null
          ? `${t('umedaCreation.analytics.publishAge')}: ${isInterp ? '~' : ''}${snap.hours_since_publish}h · ${metricMeta.views.label}: ${isInterp ? '~' : ''}${formatCompactMetric(snap.views)}`
          : `${metricMeta.views.label}: ${formatCompactMetric(snap.views)}`,
      ];
      if (isInterp && row.window_anchor_hours) {
        detailLines.push(
          t('umedaCreation.analytics.interpolatedHint', {
            before: row.window_anchor_hours[0],
            after: row.window_anchor_hours[1],
          }),
        );
      }
      out.push({
        key: `${row.publication_id}-${snap.id}`,
        label: row.slug || (row.work_title.length > 8 ? `${row.work_title.slice(0, 7)}…` : row.work_title),
        subLabel: verPair,
        value: val,
        interpolated: isInterp,
        templateId: row.template_id ?? null,
        isWrappedPalette: tplIdx >= 5,
        versionLabel: verPair,
        workId: row.work_id,
        detailLines,
      });
    }
    return out;
  }, [coveredRows, effectiveMetric, currentMeta, metricMeta.views.label, templateIndexMap, t]);

  // Version comparison bars for "by version" mode
  const versionBars = useMemo(() => {
    const aggById = new Map(linkedAggs.map((a) => [a.template_id!, a]));
    const pickVal = (agg: CreationTemplateAggregate): number | null =>
      effectiveMetric === 'two_sec_bounce' ? agg.avg_two_sec_bounce
        : effectiveMetric === 'five_sec_completion' ? agg.avg_five_sec_completion
          : effectiveMetric === 'avg_watch_sec' ? agg.avg_watch_sec
            : effectiveMetric === 'completion_rate' ? agg.avg_completion_rate
              : effectiveMetric === 'feed_ratio' ? agg.avg_feed_ratio
                : effectiveMetric === 'engagement_rate' ? agg.avg_engagement_rate
                  : agg.avg_views;

    const entries = linkedAggs
      .map((agg, idx) => {
        const value = pickVal(agg);
        if (value === null) return null;
        const prevAgg = agg.parent_template_id
          ? aggById.get(agg.parent_template_id)
          : (idx > 0 ? linkedAggs[idx - 1] : undefined);
        const prevValue = prevAgg ? pickVal(prevAgg) : null;
        const delta = formatDelta(value, prevValue, currentMeta.unit, currentMeta.lowerIsBetter);
        return { agg, value, delta };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    const maxVal = Math.max(0.01, ...entries.map((e) => e.value));
    const bestVal = entries.length > 1
      ? (currentMeta.lowerIsBetter ? Math.min(...entries.map((e) => e.value)) : Math.max(...entries.map((e) => e.value)))
      : null;
    return { entries, maxVal, bestVal };
  }, [linkedAggs, effectiveMetric, currentMeta]);

  const canShowVersions = linkedAggs.length > 0;
  const effectiveMode: CreationAnalyticsViewMode = viewMode === 'versions' && !canShowVersions ? 'episodes' : viewMode;

  if (episodePoints.length < 2 && versionBars.entries.length === 0 && funnelStages.length === 0 && growthSeries.length === 0) {
    return null;
  }

  // Dynamic plot width protects >10 episode timelines from label collisions
  const denseEpisodes = episodePoints.length > 14;
  const width = Math.max(960, episodePoints.length * 74);
  const height = 220;
  const padL = 52;
  const padR = 28;
  const padT = 30;
  const padB = 40;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const values = episodePoints.map((p) => p.value);
  const rawMin = values.length > 0 ? Math.min(...values) : 0;
  const rawMax = values.length > 0 ? Math.max(...values) : 10;
  const { yMin, yMax, ticks: rawTicks } = computeNiceAxis(rawMin, rawMax, effectiveMetric !== 'views');
  const span = Math.max(0.01, yMax - yMin);
  const avgVal = values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : 0;
  const avgY = padT + innerH - ((avgVal - yMin) / span) * innerH;

  const coords = episodePoints.map((p, idx) => {
    const x = episodePoints.length === 1 ? padL + innerW / 2 : padL + (innerW * idx) / (episodePoints.length - 1);
    const y = padT + innerH - ((p.value - yMin) / span) * innerH;
    return { ...p, x, y, color: templateColorVar(p.templateId, orderedTemplateIds) };
  });

  const milestones: Array<{ x: number; version: string; color: string; row: number }> = [];
  let prevTpl: string | null | undefined;
  for (let i = 0; i < coords.length; i += 1) {
    const curr = coords[i];
    if (i > 0 && curr.templateId && curr.templateId !== prevTpl) {
      const mx = (coords[i - 1].x + curr.x) / 2;
      const lastM = milestones[milestones.length - 1];
      const stagger = lastM && mx - lastM.x < 72 ? (lastM.row === 0 ? 1 : 0) : 0;
      milestones.push({ x: mx, version: curr.versionLabel, color: curr.color, row: stagger });
    }
    prevTpl = curr.templateId;
  }

  const linePath = coords.map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  const areaPath = coords.length >= 2
    ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padT + innerH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padT + innerH).toFixed(1)} Z`
    : '';

  const yTicks = rawTicks.map((val) => {
    const frac = (val - yMin) / span;
    const y = padT + innerH - innerH * frac;
    const formatted = effectiveMetric === 'views'
      ? formatCompactMetric(Math.round(val))
      : `${Math.round(val * 10) / 10}${currentMeta.unit}`;
    return { y, label: formatted };
  });

  const hovered = hoveredIdx !== null ? coords[hoveredIdx] : null;
  const minValIdx = values.length > 0 ? values.indexOf(rawMin) : -1;
  const maxValIdx = values.length > 0 ? values.indexOf(rawMax) : -1;

  return (
    <section className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-5">
      {/* Compact Header: chart-tab switcher + metric selector unified into clean hierarchy */}
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          {showGrowthTab || showFunnelTab ? (
            <SegmentedControl
              aria-label={t('umedaCreation.analytics.evolutionChartTitle')}
              value={effectiveTab}
              height={28}
              optionHeight={24}
              onValueChange={(v) => {
                setChartTab(v as ChartTab);
                setHoveredIdx(null);
                setHoveredGrowthWorkId(null);
              }}
              options={[
                { value: 'trend', label: t('umedaCreation.analytics.chartTabTrend') },
                ...(showGrowthTab ? [{ value: 'growth', label: t('umedaCreation.analytics.chartTabGrowth') }] : []),
                ...(showFunnelTab ? [{ value: 'funnel', label: t('umedaCreation.analytics.chartTabFunnel') }] : []),
              ]}
            />
          ) : (
            <h2 className="text-14 font-semibold text-[var(--text-primary)]">
              {t('umedaCreation.analytics.chartTabTrend')}
            </h2>
          )}

          {effectiveTab === 'trend' && (
            <div className="flex flex-wrap items-center gap-1">
              {availableMetrics.map((key) => {
                const active = key === effectiveMetric;
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => { setMetric(key); setHoveredIdx(null); }}
                    className={cn(
                      'rounded-full px-2.5 py-1 text-12 transition-colors',
                      active
                        ? 'bg-[var(--surface-chip)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover-soft)]',
                    )}
                  >
                    {metricMeta[key].label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {effectiveTab === 'trend' ? (
          <div className="flex items-center gap-3 text-11 text-[var(--text-tertiary)] tabular-nums">
            <span>
              {currentMeta.lowerIsBetter
                ? t('umedaCreation.analytics.lowerIsBetter')
                : t('umedaCreation.analytics.higherIsBetter')}
            </span>
            {effectiveMode === 'episodes' && episodePoints.length >= 2 && (
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block w-3.5 border-t border-dashed border-[var(--text-tertiary)]" aria-hidden="true" />
                {t('umedaCreation.analytics.avgLine', {
                  value: effectiveMetric === 'views'
                    ? formatCompactMetric(Math.round(avgVal))
                    : `${Math.round(avgVal * 10) / 10}${currentMeta.unit}`,
                })}
              </span>
            )}
          </div>
        ) : effectiveTab === 'growth' ? (
          <span className="text-11 text-[var(--text-tertiary)]">
            {t('umedaCreation.analytics.growthHint')}
          </span>
        ) : null}
      </div>

      {effectiveTab === 'trend' ? (
        effectiveMode === 'versions' ? (
          /* Clean Horizontal Version Comparison Bars */
          <div className="flex flex-col gap-2">
            {versionBars.entries.map(({ agg, value, delta }) => {
              const tplId = agg.template_id!;
              const color = templateColorVar(tplId, orderedTemplateIds);
              const isWrapped = (templateIndexMap.get(tplId) ?? 0) >= 5;
              const pct = Math.max(4, Math.round((value / versionBars.maxVal) * 100));
              const isSelected = activeTemplateId === tplId;
              const isDimmed = activeTemplateId !== null && !isSelected;
              const isBest = versionBars.bestVal !== null && value === versionBars.bestVal;

              return (
                <button
                  key={tplId}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => onToggleTemplate(isSelected ? null : tplId)}
                  className={cn(
                    'flex items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-[var(--surface-hover-soft)]',
                    isSelected && 'bg-[var(--surface-hover-soft)]',
                    isDimmed && 'opacity-45 hover:opacity-100',
                  )}
                >
                  <div className="flex w-44 min-w-0 shrink-0 items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={
                        isWrapped
                          ? { border: `2px solid ${color}`, backgroundColor: 'transparent' }
                          : { backgroundColor: color }
                      }
                      aria-hidden="true"
                    />
                    <span className="shrink-0 text-12 font-semibold text-[var(--text-primary)] tabular-nums">
                      {agg.version}
                    </span>
                    <span className="truncate text-12 text-[var(--text-secondary)]" title={agg.title || agg.version}>
                      {agg.title || agg.version}
                    </span>
                  </div>

                  <div className="relative h-5 min-w-0 flex-1 overflow-hidden rounded-[2px] bg-[var(--surface)]">
                    <div
                      className="h-full rounded-[2px] transition-all"
                      style={{ width: `${pct}%`, backgroundColor: color }}
                    />
                  </div>

                  <div className="flex w-40 shrink-0 items-center justify-end gap-2 text-12 tabular-nums">
                    <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                      {isBest && <Award size={12} className="text-[var(--status-success)]" aria-hidden="true" />}
                      {effectiveMetric === 'views' ? formatCompactMetric(value) : `${value}${currentMeta.unit}`}
                    </span>
                    {delta ? (
                      <span
                        className={cn(
                          'w-16 text-right text-11 font-medium',
                          delta.positive ? 'text-[var(--status-success)]' : 'text-[var(--error-fg)]',
                        )}
                      >
                        {delta.text}
                      </span>
                    ) : (
                      <span className="w-16 text-right text-11 text-[var(--text-tertiary)]">
                        n={agg.sample_count}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          /* Chronological Episode Line Chart (scrolls horizontally safely when >14 episodes) */
          <div className="relative overflow-x-auto">
            <div style={{ minWidth: episodePoints.length > 12 ? `${width}px` : undefined }} className="relative">
              <svg
                viewBox={`0 0 ${width} ${height}`}
                className="h-56 w-full overflow-visible"
                role="img"
                aria-label={`${t('umedaCreation.analytics.chartTabTrend')} - ${currentMeta.label}`}
              >
                {yTicks.map((tick, i) => (
                  <g key={i}>
                    <line
                      x1={padL}
                      y1={tick.y}
                      x2={width - padR}
                      y2={tick.y}
                      stroke="var(--border-default)"
                      strokeWidth="1"
                    />
                    <text
                      x={padL - 8}
                      y={tick.y + 4}
                      textAnchor="end"
                      fill="var(--text-tertiary)"
                      fontSize="11"
                    >
                      {tick.label}
                    </text>
                  </g>
                ))}

                {episodePoints.length >= 2 && (
                  <line
                    x1={padL}
                    y1={avgY}
                    x2={width - padR}
                    y2={avgY}
                    stroke="var(--text-tertiary)"
                    strokeWidth="1"
                    strokeDasharray="4 4"
                    opacity="0.65"
                  />
                )}

                {milestones.map((m, idx) => (
                  <g key={`${m.version}-${idx}`}>
                    <line
                      x1={m.x}
                      y1={padT - 8}
                      x2={m.x}
                      y2={padT + innerH}
                      stroke={m.color}
                      strokeWidth="1.2"
                      strokeDasharray="3 3"
                      opacity="0.7"
                    />
                    <text
                      x={m.x + 4}
                      y={m.row === 0 ? padT - 11 : padT + 2}
                      fill={m.color}
                      fontSize="10"
                      fontWeight="600"
                    >
                      {m.version}
                    </text>
                  </g>
                ))}

                {areaPath && <path d={areaPath} fill="var(--text-tertiary)" fillOpacity="0.04" />}
                {coords.length >= 2 && (
                  <path
                    d={linePath}
                    fill="none"
                    stroke="var(--text-secondary)"
                    strokeWidth="1.8"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    opacity="0.65"
                  />
                )}

                {coords.map((c, idx) => {
                  const isHovered = hoveredIdx === idx;
                  const isDimmed = activeTemplateId !== null && c.templateId !== activeTemplateId;
                  const showValLabel =
                    !denseEpisodes
                    || isHovered
                    || idx === 0
                    || idx === coords.length - 1
                    || idx === minValIdx
                    || idx === maxValIdx;

                  return (
                    <g
                      key={c.key}
                      className="cursor-pointer"
                      opacity={isDimmed ? 0.3 : 1}
                      onMouseEnter={() => setHoveredIdx(idx)}
                      onMouseLeave={() => setHoveredIdx((prev) => (prev === idx ? null : prev))}
                      onClick={() => onSelectWork(c.workId)}
                    >
                      {showValLabel && (
                        <text
                          x={c.x}
                          y={c.y - 10}
                          textAnchor="middle"
                          fill="var(--text-primary)"
                          fontSize="10.5"
                          fontWeight={isHovered ? '600' : '500'}
                        >
                          {`${c.interpolated ? '~' : ''}${effectiveMetric === 'views' ? formatCompactMetric(c.value) : `${Math.round(c.value * 10) / 10}${currentMeta.unit}`}`}
                        </text>
                      )}
                      <circle
                        cx={c.x}
                        cy={c.y}
                        r={isHovered ? 6.5 : 4.8}
                        fill={c.isWrappedPalette ? 'var(--surface-elevated)' : c.color}
                        stroke={c.isWrappedPalette ? c.color : 'var(--surface-elevated)'}
                        strokeWidth={c.isWrappedPalette ? '2.4' : '2'}
                      />
                      <circle cx={c.x} cy={c.y} r="14" fill="transparent" />
                      <text
                        x={c.x}
                        y={padT + innerH + 16}
                        textAnchor="middle"
                        fill="var(--text-primary)"
                        fontSize="11"
                        fontWeight="500"
                      >
                        {c.label}
                      </text>
                      <text
                        x={c.x}
                        y={padT + innerH + 30}
                        textAnchor="middle"
                        fill={c.color}
                        fontSize="10"
                      >
                        {c.subLabel}
                      </text>
                    </g>
                  );
                })}
              </svg>

              {hovered && (
                <div
                  role="tooltip"
                  className="pointer-events-none absolute z-20 max-w-[260px] rounded-xl bg-[var(--tooltip-bg)] px-3 py-2 text-11 text-[var(--tooltip-text)] shadow-[shadow:var(--shadow-menu)]"
                  style={{
                    left: `${Math.min(72, Math.max(4, (hovered.x / width) * 100))}%`,
                    top: '6px',
                  }}
                >
                  {hovered.detailLines.map((line, i) => (
                    <div key={i} className={i === 0 ? 'font-medium' : 'mt-0.5 opacity-85'}>
                      {line}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )
      ) : effectiveTab === 'growth' ? (
        /* Hours-Since-Publish Growth Curves for Irregular Ad-Hoc Scraping */
        (() => {
          const allPts = growthSeries.flatMap((s) => s.points);
          const maxHoursRaw = Math.max(24, ...allPts.map((p) => p.hours));
          const maxViewsRaw = Math.max(10, ...allPts.map((p) => p.views));
          const xAxis = computeNiceAxis(0, maxHoursRaw, false);
          const yAxis = computeNiceAxis(0, maxViewsRaw, false);
          const gW = 960;
          const gH = 228;
          const gPadL = 54;
          const gPadR = 54;
          const gPadT = 20;
          const gPadB = 34;
          const gInnerW = gW - gPadL - gPadR;
          const gInnerH = gH - gPadT - gPadB;
          const xSpan = Math.max(1, xAxis.yMax - xAxis.yMin);
          const ySpan = Math.max(1, yAxis.yMax - yAxis.yMin);
          const mapX = (h: number) => gPadL + ((h - xAxis.yMin) / xSpan) * gInnerW;
          const mapY = (v: number) => gPadT + gInnerH - ((v - yAxis.yMin) / ySpan) * gInnerH;
          const refHours = [24, 72, 168].filter((h) => h > xAxis.yMin && h < xAxis.yMax * 0.96);
          const hoveredSeries = hoveredGrowthWorkId
            ? growthSeries.find((s) => s.workId === hoveredGrowthWorkId) ?? null
            : null;

          return (
            <div className="flex flex-col gap-3">
              <div className="relative overflow-x-auto">
                <svg
                  viewBox={`0 0 ${gW} ${gH}`}
                  className="h-56 w-full overflow-visible"
                  role="img"
                  aria-label={t('umedaCreation.analytics.chartTabGrowth')}
                >
                  {yAxis.ticks.map((val, i) => {
                    const y = mapY(val);
                    return (
                      <g key={i}>
                        <line x1={gPadL} y1={y} x2={gW - gPadR} y2={y} stroke="var(--border-default)" strokeWidth="1" />
                        <text x={gPadL - 8} y={y + 4} textAnchor="end" fill="var(--text-tertiary)" fontSize="11">
                          {formatCompactMetric(Math.round(val))}
                        </text>
                      </g>
                    );
                  })}

                  {xAxis.ticks.map((h, i) => {
                    const x = mapX(h);
                    return (
                      <text key={i} x={x} y={gPadT + gInnerH + 18} textAnchor="middle" fill="var(--text-tertiary)" fontSize="11">
                        {h >= 168 && h % 24 === 0 ? `${Math.round(h / 24)}d` : `${Math.round(h)}h`}
                      </text>
                    );
                  })}

                  {refHours.map((h) => {
                    const x = mapX(h);
                    return (
                      <g key={h}>
                        <line
                          x1={x}
                          y1={gPadT}
                          x2={x}
                          y2={gPadT + gInnerH}
                          stroke="var(--text-tertiary)"
                          strokeWidth="1"
                          strokeDasharray="3 4"
                          opacity="0.45"
                        />
                        <text x={x + 4} y={gPadT + 10} fill="var(--text-tertiary)" fontSize="10">
                          {h === 168 ? '7d' : `${h}h`}
                        </text>
                      </g>
                    );
                  })}

                  {growthSeries.map((series) => {
                    const isFocused = hoveredGrowthWorkId === series.workId;
                    const isDimmed = hoveredGrowthWorkId !== null && !isFocused;
                    const path = series.points
                      .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${mapX(pt.hours).toFixed(1)} ${mapY(pt.views).toFixed(1)}`)
                      .join(' ');
                    const lastPt = series.points[series.points.length - 1];
                    return (
                      <g
                        key={series.workId}
                        className="cursor-pointer transition-opacity"
                        opacity={isDimmed ? 0.22 : 1}
                        onMouseEnter={() => setHoveredGrowthWorkId(series.workId)}
                        onMouseLeave={() => setHoveredGrowthWorkId((prev) => (prev === series.workId ? null : prev))}
                        onClick={() => onSelectWork(series.workId)}
                      >
                        {series.points.length >= 2 && (
                          <path
                            d={path}
                            fill="none"
                            stroke={series.color}
                            strokeWidth={isFocused ? '2.6' : '1.9'}
                            strokeLinejoin="round"
                            strokeLinecap="round"
                          />
                        )}
                        {series.points.map((pt, idx) => (
                          <circle
                            key={`${series.workId}-${idx}`}
                            cx={mapX(pt.hours)}
                            cy={mapY(pt.views)}
                            r={isFocused ? 4.5 : 3.2}
                            fill={series.isWrappedPalette ? 'var(--surface-elevated)' : series.color}
                            stroke={series.isWrappedPalette ? series.color : 'var(--surface-elevated)'}
                            strokeWidth="1.6"
                          />
                        ))}
                        {lastPt && (
                          <text
                            x={mapX(lastPt.hours) + 6}
                            y={mapY(lastPt.views) + 3.5}
                            fill={series.color}
                            fontSize="10.5"
                            fontWeight={isFocused ? '600' : '500'}
                          >
                            {series.label}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>

                {hoveredSeries && (
                  <div
                    role="tooltip"
                    className="pointer-events-none absolute right-2 top-2 z-20 max-w-[260px] rounded-xl bg-[var(--tooltip-bg)] px-3 py-2 text-11 text-[var(--tooltip-text)] shadow-[shadow:var(--shadow-menu)]"
                  >
                    <div className="font-medium">
                      {hoveredSeries.label} · {hoveredSeries.title}
                    </div>
                    <div className="mt-0.5 opacity-80">
                      {hoveredSeries.versionLabel}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 tabular-nums opacity-90">
                      {hoveredSeries.points.map((pt, i) => (
                        <span key={i}>
                          {pt.hours}h: {formatCompactMetric(pt.views)}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-11 text-[var(--text-secondary)]">
                {growthSeries.map((series) => {
                  const isFocused = hoveredGrowthWorkId === series.workId;
                  return (
                    <button
                      key={series.workId}
                      type="button"
                      onMouseEnter={() => setHoveredGrowthWorkId(series.workId)}
                      onMouseLeave={() => setHoveredGrowthWorkId((prev) => (prev === series.workId ? null : prev))}
                      onClick={() => onSelectWork(series.workId)}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 transition-colors hover:bg-[var(--surface-hover-soft)]',
                        isFocused && 'bg-[var(--surface-chip)] text-[var(--text-primary)]',
                      )}
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={
                          series.isWrappedPalette
                            ? { border: `1.5px solid ${series.color}`, backgroundColor: 'transparent' }
                            : { backgroundColor: series.color }
                        }
                        aria-hidden="true"
                      />
                      <span className="font-medium text-[var(--text-primary)]">{series.label}</span>
                      <span className="text-[var(--text-tertiary)]">{series.versionLabel}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })()
      ) : (
        /* Optional Tab 3: Stage-by-Stage Retention Funnel (strictly single-kind) */
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {funnelStages.map((stage) => (
            <div key={stage.id} className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-12 font-medium text-[var(--text-primary)]">{stage.label}</span>
                <span className="text-11 text-[var(--text-tertiary)]">{stage.hint}</span>
              </div>
              <div className="flex flex-col gap-1.5">
                {stage.items.map(({ agg, value, disambiguated }) => {
                  const tplId = agg.template_id;
                  const color = templateColorVar(tplId, orderedTemplateIds);
                  const pctWidth = Math.max(6, Math.round((value / stage.maxVal) * 100));
                  const isBest = stage.items.length > 1 && value === stage.bestVal;
                  const isDimmed = activeTemplateId !== null && tplId !== activeTemplateId;
                  const fullLabel = agg.title && agg.title !== agg.version ? `${agg.version} · ${agg.title}` : agg.version;
                  const displayLabel = disambiguated && agg.title && agg.title !== agg.version
                    ? `${agg.version} · ${agg.title}`
                    : agg.version;

                  return (
                    <button
                      key={tplId ?? '__unlinked__'}
                      type="button"
                      onClick={() => { if (tplId) onToggleTemplate(tplId === activeTemplateId ? null : tplId); }}
                      className={cn(
                        'flex items-center gap-2 rounded-lg px-1.5 py-0.5 text-left transition-opacity hover:bg-[var(--surface-hover-soft)]',
                        isDimmed && 'opacity-35',
                      )}
                    >
                      <span
                        title={fullLabel}
                        className={cn(
                          'shrink-0 truncate text-11 font-medium text-[var(--text-secondary)] tabular-nums',
                          hasDuplicateFunnelVersion ? 'w-28' : 'w-12',
                        )}
                      >
                        {displayLabel}
                      </span>
                      <div className="relative h-4 min-w-0 flex-1 overflow-hidden rounded-[2px] bg-[var(--surface)]">
                        <div
                          className="h-full rounded-[2px] transition-all"
                          style={{ width: `${pctWidth}%`, backgroundColor: color }}
                        />
                      </div>
                      <span className="flex w-16 shrink-0 items-center justify-end gap-1 text-11 font-semibold text-[var(--text-primary)] tabular-nums">
                        {isBest && (
                          <Award size={11} className="shrink-0 text-[var(--status-success)]" aria-label={t('umedaCreation.analytics.bestInStage')} />
                        )}
                        {value}%
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
