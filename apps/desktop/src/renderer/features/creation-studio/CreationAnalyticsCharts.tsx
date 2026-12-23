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

type ChartTab = 'trend' | 'funnel';
type TrendMode = 'episodes' | 'versions';
type TrendMetricKey = 'two_sec_bounce' | 'five_sec_completion' | 'avg_watch_sec' | 'completion_rate' | 'views' | 'feed_ratio';

interface EpisodeTrendPoint {
  key: string;
  label: string;
  subLabel: string;
  value: number;
  templateId: string | null;
  versionLabel: string;
  workId: string;
  detailLines: string[];
}

export function CreationReviewChartCard({
  rows,
  aggregates,
  orderedTemplateIds,
  activeTemplateId,
  onSelectWork,
  onToggleTemplate,
}: {
  rows: readonly CreationMetricComparisonRow[];
  aggregates: readonly CreationTemplateAggregate[];
  orderedTemplateIds: readonly string[];
  activeTemplateId: string | null;
  onSelectWork: (workId: string) => void;
  onToggleTemplate: (templateId: string | null) => void;
}) {
  const { t } = useTranslation();
  const [chartTab, setChartTab] = useState<ChartTab>('trend');
  const [mode, setMode] = useState<TrendMode>('episodes');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const availableMetrics = useMemo<TrendMetricKey[]>(() => {
    const has2s = rows.some((r) => getTwoSecBounceRate(r.snapshot) !== null);
    const has5s = rows.some((r) => getFiveSecCompletionRate(r.snapshot) !== null);
    const hasWatch = rows.some((r) => typeof r.snapshot.avg_watch_sec === 'number');
    const hasComp = rows.some((r) => typeof r.snapshot.completion_rate === 'number');
    const hasFeed = rows.some((r) => getFeedRatio(r.snapshot) !== null);
    const list: TrendMetricKey[] = [];
    if (has2s) list.push('two_sec_bounce');
    if (has5s) list.push('five_sec_completion');
    if (hasWatch) list.push('avg_watch_sec');
    if (hasComp) list.push('completion_rate');
    list.push('views');
    if (hasFeed) list.push('feed_ratio');
    return list;
  }, [rows]);

  const [metric, setMetric] = useState<TrendMetricKey>('two_sec_bounce');
  const effectiveMetric = availableMetrics.includes(metric) ? metric : availableMetrics[0];

  const metricMeta: Record<TrendMetricKey, { label: string; unit: string; lowerIsBetter: boolean }> = {
    two_sec_bounce: { label: t('umedaCreation.metrics.twoSecBounce'), unit: '%', lowerIsBetter: true },
    five_sec_completion: { label: t('umedaCreation.metrics.fiveSecCompletion'), unit: '%', lowerIsBetter: false },
    avg_watch_sec: { label: t('umedaCreation.metrics.avgWatch'), unit: 's', lowerIsBetter: false },
    completion_rate: { label: t('umedaCreation.metrics.completion'), unit: '%', lowerIsBetter: false },
    views: { label: t('umedaCreation.metrics.views'), unit: '', lowerIsBetter: false },
    feed_ratio: { label: t('umedaCreation.metrics.feedRatio'), unit: '%', lowerIsBetter: false },
  };
  const currentMeta = metricMeta[effectiveMetric];

  const linkedAggs = useMemo(
    () => aggregates.filter((a) => a.template_id !== null),
    [aggregates],
  );

  // Funnel stages (determines whether the optional Retention Funnel tab is shown)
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
    }> = [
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
  }, [aggregates, t]);

  const effectiveTab: ChartTab = chartTab === 'funnel' && funnelStages.length === 0 ? 'trend' : chartTab;

  // Chronological episode points for Line Trend
  const episodePoints = useMemo<EpisodeTrendPoint[]>(() => {
    const chrono = [...rows].sort((a, b) => {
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
                  : snap.views;
      if (val === null) continue;
      const verPair = formatTemplateVersionPair(row.template_version, row.previous_template_version) ?? '—';
      out.push({
        key: `${row.publication_id}-${snap.id}`,
        label: row.slug || row.work_title.slice(0, 8),
        subLabel: verPair,
        value: val,
        templateId: row.template_id ?? null,
        versionLabel: verPair,
        workId: row.work_id,
        detailLines: [
          `${row.slug ? `${row.slug} · ` : ''}${row.platform_title}`,
          `${t('umedaCreation.analytics.templateCol')}: ${verPair}${row.template_title ? ` (${row.template_title})` : ''}`,
          `${currentMeta.label}: ${effectiveMetric === 'views' ? formatCompactMetric(val) : `${val}${currentMeta.unit}`}`,
          snap.hours_since_publish !== null
            ? `${t('umedaCreation.analytics.publishAge')}: ${snap.hours_since_publish}h · ${t('umedaCreation.metrics.views')}: ${formatCompactMetric(snap.views)}`
            : `${t('umedaCreation.metrics.views')}: ${formatCompactMetric(snap.views)}`,
        ],
      });
    }
    return out;
  }, [rows, effectiveMetric, currentMeta, t]);

  // Version comparison bars for "by version" mode
  const versionBars = useMemo(() => {
    const aggById = new Map(linkedAggs.map((a) => [a.template_id!, a]));
    const pickVal = (agg: CreationTemplateAggregate): number | null =>
      effectiveMetric === 'two_sec_bounce' ? agg.avg_two_sec_bounce
        : effectiveMetric === 'five_sec_completion' ? agg.avg_five_sec_completion
          : effectiveMetric === 'avg_watch_sec' ? agg.avg_watch_sec
            : effectiveMetric === 'completion_rate' ? agg.avg_completion_rate
              : effectiveMetric === 'feed_ratio' ? agg.avg_feed_ratio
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
  const effectiveMode: TrendMode = mode === 'versions' && !canShowVersions ? 'episodes' : mode;

  if (episodePoints.length < 2 && versionBars.entries.length === 0 && funnelStages.length === 0) {
    return null;
  }

  // SVG plot math for Episode Trend
  const width = 1040;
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
  const yMin = rawMin > 0 && effectiveMetric !== 'views' ? Math.max(0, Math.floor((rawMin * 0.8) / 5) * 5) : 0;
  const yMax = rawMax === yMin ? yMin + 10 : rawMax * 1.12;
  const span = Math.max(0.01, yMax - yMin);
  const avgVal = values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : 0;
  const avgY = padT + innerH - ((avgVal - yMin) / span) * innerH;

  const coords = episodePoints.map((p, idx) => {
    const x = episodePoints.length === 1 ? padL + innerW / 2 : padL + (innerW * idx) / (episodePoints.length - 1);
    const y = padT + innerH - ((p.value - yMin) / span) * innerH;
    return { ...p, x, y, color: templateColorVar(p.templateId, orderedTemplateIds) };
  });

  const milestones: Array<{ x: number; version: string; color: string }> = [];
  let prevTpl: string | null | undefined;
  for (let i = 0; i < coords.length; i += 1) {
    const curr = coords[i];
    if (i > 0 && curr.templateId && curr.templateId !== prevTpl) {
      milestones.push({ x: (coords[i - 1].x + curr.x) / 2, version: curr.versionLabel, color: curr.color });
    }
    prevTpl = curr.templateId;
  }

  const linePath = coords.map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  const areaPath = coords.length >= 2
    ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padT + innerH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padT + innerH).toFixed(1)} Z`
    : '';

  const yTicks = [0, 0.5, 1].map((frac) => {
    const val = yMin + span * frac;
    const y = padT + innerH - innerH * frac;
    const formatted = effectiveMetric === 'views'
      ? formatCompactMetric(Math.round(val))
      : `${Math.round(val * 10) / 10}${currentMeta.unit}`;
    return { y, label: formatted };
  });

  const hovered = hoveredIdx !== null ? coords[hoveredIdx] : null;

  return (
    <section className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-5">
      {/* Header Row: Single Focused Switcher */}
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          {funnelStages.length > 0 ? (
            <SegmentedControl
              aria-label={t('umedaCreation.analytics.evolutionChartTitle')}
              value={effectiveTab}
              height={28}
              optionHeight={24}
              onValueChange={(v) => { setChartTab(v as ChartTab); setHoveredIdx(null); }}
              options={[
                { value: 'trend', label: t('umedaCreation.analytics.chartTabTrend') },
                { value: 'funnel', label: t('umedaCreation.analytics.chartTabFunnel') },
              ]}
            />
          ) : (
            <h2 className="text-14 font-semibold text-[var(--text-primary)]">
              {t('umedaCreation.analytics.chartTabTrend')}
            </h2>
          )}
          <span className="text-12 text-[var(--text-tertiary)]">
            {effectiveTab === 'funnel'
              ? t('umedaCreation.analytics.funnelSubtitle')
              : effectiveMode === 'episodes'
                ? t('umedaCreation.analytics.evolutionEpisodesHint')
                : t('umedaCreation.analytics.evolutionVersionsHint')}
          </span>
        </div>

        {effectiveTab === 'trend' && canShowVersions && (
          <SegmentedControl
            aria-label={t('umedaCreation.analytics.evolutionChartTitle')}
            value={effectiveMode}
            height={28}
            optionHeight={24}
            onValueChange={(v) => { setMode(v as TrendMode); setHoveredIdx(null); }}
            options={[
              { value: 'episodes', label: t('umedaCreation.analytics.byEpisode') },
              { value: 'versions', label: t('umedaCreation.analytics.byVersion') },
            ]}
          />
        )}
      </div>

      {effectiveTab === 'trend' ? (
        <>
          {/* Metric Selector Pills */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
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
          </div>

          {effectiveMode === 'versions' ? (
            /* Clean Horizontal Version Comparison Bars */
            <div className="flex flex-col gap-2.5">
              {versionBars.entries.map(({ agg, value, delta }) => {
                const tplId = agg.template_id!;
                const color = templateColorVar(tplId, orderedTemplateIds);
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
                    <div className="flex w-44 shrink-0 items-center gap-2 min-w-0">
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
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
            /* Chronological Episode Line Chart */
            <div className="relative">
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
                      y={padT - 11}
                      fill={m.color}
                      fontSize="10"
                      fontWeight="600"
                    >
                      {m.version}
                    </text>
                  </g>
                ))}

                {areaPath && <path d={areaPath} fill="var(--accent-emphasis)" fillOpacity="0.06" />}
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
                  return (
                    <g
                      key={c.key}
                      className="cursor-pointer"
                      opacity={isDimmed ? 0.3 : 1}
                      onMouseEnter={() => setHoveredIdx(idx)}
                      onMouseLeave={() => setHoveredIdx((prev) => (prev === idx ? null : prev))}
                      onClick={() => onSelectWork(c.workId)}
                    >
                      <text
                        x={c.x}
                        y={c.y - 10}
                        textAnchor="middle"
                        fill="var(--text-primary)"
                        fontSize="10.5"
                        fontWeight={isHovered ? '600' : '500'}
                      >
                        {effectiveMetric === 'views' ? formatCompactMetric(c.value) : `${Math.round(c.value * 10) / 10}${currentMeta.unit}`}
                      </text>
                      <circle
                        cx={c.x}
                        cy={c.y}
                        r={isHovered ? 6.5 : 4.8}
                        fill={c.color}
                        stroke="var(--surface-elevated)"
                        strokeWidth="2"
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
          )}
        </>
      ) : (
        /* Optional Tab 2: Stage-by-Stage Retention Funnel */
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
