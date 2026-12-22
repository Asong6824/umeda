import { useMemo, useState } from 'react';
import { ArrowUpRight, Award, FilterX } from 'lucide-react';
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

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/* ── 1. Template Version Scorecard Strip ─────────────────────────────────── */

export function TemplateVersionScorecards({
  aggregates,
  orderedTemplateIds,
  activeTemplateId,
  onToggleTemplate,
  onOpenTemplate,
}: {
  aggregates: readonly CreationTemplateAggregate[];
  orderedTemplateIds: readonly string[];
  activeTemplateId: string | null;
  onToggleTemplate: (templateId: string | null) => void;
  onOpenTemplate?: (templateId: string) => void;
}) {
  const { t } = useTranslation();
  const linkedAggs = useMemo(
    () => aggregates.filter((agg) => agg.template_id !== null),
    [aggregates],
  );
  if (linkedAggs.length === 0) return null;

  const aggById = new Map(linkedAggs.map((a) => [a.template_id!, a]));

  return (
    <section aria-label={t('umedaCreation.analytics.versionScorecardTitle')}>
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-14 font-medium text-[var(--text-primary)]">
            {t('umedaCreation.analytics.versionScorecardTitle')}
          </h2>
          <p className="text-12 text-[var(--text-secondary)]">
            {t('umedaCreation.analytics.versionScorecardHint')}
          </p>
        </div>
        {activeTemplateId && (
          <button
            type="button"
            onClick={() => onToggleTemplate(null)}
            className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2.5 py-1 text-11 font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
          >
            <FilterX size={11} aria-hidden="true" />
            {t('umedaCreation.analytics.clearTemplateFilter')}
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        {linkedAggs.map((agg, idx) => {
          const tplId = agg.template_id!;
          const color = templateColorVar(tplId, orderedTemplateIds);
          const isSelected = activeTemplateId === tplId;
          const isDimmed = activeTemplateId !== null && !isSelected;
          const prevAgg = agg.parent_template_id
            ? aggById.get(agg.parent_template_id)
            : (idx > 0 ? linkedAggs[idx - 1] : undefined);

          const bounceDelta = formatDelta(agg.avg_two_sec_bounce, prevAgg?.avg_two_sec_bounce ?? null, '%', true);
          const fiveSecDelta = formatDelta(agg.avg_five_sec_completion, prevAgg?.avg_five_sec_completion ?? null, '%', false);
          const compDelta = formatDelta(agg.avg_completion_rate, prevAgg?.avg_completion_rate ?? null, '%', false);

          return (
            <div
              key={tplId}
              className={cn(
                'flex flex-col justify-between rounded-xl border bg-[var(--surface-elevated)] p-3.5 transition-opacity',
                isSelected ? 'border-[var(--accent-emphasis)]' : 'border-[var(--border-default)]',
                isDimmed && 'opacity-55 hover:opacity-100',
              )}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => onToggleTemplate(isSelected ? null : tplId)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: color }}
                      aria-hidden="true"
                    />
                    <span className="shrink-0 rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-11 font-semibold text-[var(--text-primary)] tabular-nums">
                      {agg.version}
                    </span>
                    <span
                      className="truncate text-13 font-medium text-[var(--text-primary)]"
                      title={agg.title || agg.version}
                    >
                      {agg.title || agg.version}
                    </span>
                  </button>
                  {onOpenTemplate && (
                    <button
                      type="button"
                      onClick={() => onOpenTemplate(tplId)}
                      aria-label={t('umedaCreation.analytics.openTemplate')}
                      className="shrink-0 rounded-full p-1 text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover-soft)] hover:text-[var(--text-primary)]"
                    >
                      <ArrowUpRight size={13} aria-hidden="true" />
                    </button>
                  )}
                </div>

                {agg.summary && (
                  <p className="mt-1.5 line-clamp-2 text-11 leading-relaxed text-[var(--text-secondary)]">
                    {agg.summary}
                  </p>
                )}

                <div className="mt-2 flex flex-wrap items-center gap-1 text-10 text-[var(--text-tertiary)]">
                  <span className="rounded-full bg-[var(--surface)] px-2 py-0.5 tabular-nums">
                    {t('umedaCreation.analytics.sampleEpisodes', { count: agg.work_ids.length })}
                  </span>
                  {agg.episode_labels.slice(0, 4).map((ep) => (
                    <span key={ep} className="rounded-full bg-[var(--surface)] px-1.5 py-0.5 tabular-nums">
                      {ep}
                    </span>
                  ))}
                  {agg.episode_labels.length > 4 && (
                    <span>+{agg.episode_labels.length - 4}</span>
                  )}
                </div>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2 border-t border-[var(--border-default)] pt-2.5 tabular-nums">
                <div>
                  <div className="text-10 text-[var(--text-tertiary)]">{t('umedaCreation.templates.avgViews')}</div>
                  <div className="text-14 font-semibold text-[var(--text-primary)]">
                    {formatCompactMetric(agg.avg_views)}
                    {agg.avg_views_per_hour !== null && (
                      <span className="ml-1 text-10 font-normal text-[var(--text-tertiary)]">
                        {agg.avg_views_per_hour}/h
                      </span>
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-10 text-[var(--text-tertiary)]">{t('umedaCreation.metrics.twoSecBounce')}</div>
                  <div className="flex items-baseline gap-1 text-14 font-semibold text-[var(--text-primary)]">
                    <span>{agg.avg_two_sec_bounce !== null ? `${agg.avg_two_sec_bounce}%` : '—'}</span>
                    {bounceDelta && (
                      <span className={cn('text-10 font-medium', bounceDelta.positive ? 'text-[var(--status-success)]' : 'text-[var(--error-fg)]')}>
                        {bounceDelta.text}
                      </span>
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-10 text-[var(--text-tertiary)]">{t('umedaCreation.metrics.fiveSecCompletion')}</div>
                  <div className="flex items-baseline gap-1 text-14 font-semibold text-[var(--text-primary)]">
                    <span>{agg.avg_five_sec_completion !== null ? `${agg.avg_five_sec_completion}%` : '—'}</span>
                    {fiveSecDelta && (
                      <span className={cn('text-10 font-medium', fiveSecDelta.positive ? 'text-[var(--status-success)]' : 'text-[var(--error-fg)]')}>
                        {fiveSecDelta.text}
                      </span>
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-10 text-[var(--text-tertiary)]">{t('umedaCreation.metrics.completion')}</div>
                  <div className="flex items-baseline gap-1 text-14 font-semibold text-[var(--text-primary)]">
                    <span>{agg.avg_completion_rate !== null ? `${agg.avg_completion_rate}%` : '—'}</span>
                    {compDelta && (
                      <span className={cn('text-10 font-medium', compDelta.positive ? 'text-[var(--status-success)]' : 'text-[var(--error-fg)]')}>
                        {compDelta.text}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/* ── 2. Template Evolution & Episode Trend Chart ─────────────────────────── */

type TrendMetricKey = 'two_sec_bounce' | 'five_sec_completion' | 'avg_watch_sec' | 'completion_rate' | 'views' | 'feed_ratio';
type TrendMode = 'episodes' | 'versions';

interface TrendPoint {
  key: string;
  label: string;
  subLabel: string;
  value: number;
  templateId: string | null;
  versionLabel: string;
  workId?: string;
  detailLines: string[];
}

export function TemplateEvolutionChart({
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
  const [mode, setMode] = useState<TrendMode>('episodes');

  // Auto-pick the most informative default metric present in the dataset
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
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const metricMeta: Record<TrendMetricKey, { label: string; unit: string; lowerIsBetter: boolean }> = {
    two_sec_bounce: { label: t('umedaCreation.metrics.twoSecBounce'), unit: '%', lowerIsBetter: true },
    five_sec_completion: { label: t('umedaCreation.metrics.fiveSecCompletion'), unit: '%', lowerIsBetter: false },
    avg_watch_sec: { label: t('umedaCreation.metrics.avgWatch'), unit: 's', lowerIsBetter: false },
    completion_rate: { label: t('umedaCreation.metrics.completion'), unit: '%', lowerIsBetter: false },
    views: { label: t('umedaCreation.metrics.views'), unit: '', lowerIsBetter: false },
    feed_ratio: { label: t('umedaCreation.metrics.feedRatio'), unit: '%', lowerIsBetter: false },
  };
  const currentMeta = metricMeta[effectiveMetric];

  const points = useMemo<TrendPoint[]>(() => {
    if (mode === 'versions') {
      const out: TrendPoint[] = [];
      for (const agg of aggregates) {
        if (agg.template_id === null) continue;
        const val =
          effectiveMetric === 'two_sec_bounce' ? agg.avg_two_sec_bounce
            : effectiveMetric === 'five_sec_completion' ? agg.avg_five_sec_completion
              : effectiveMetric === 'avg_watch_sec' ? agg.avg_watch_sec
                : effectiveMetric === 'completion_rate' ? agg.avg_completion_rate
                  : effectiveMetric === 'feed_ratio' ? agg.avg_feed_ratio
                    : agg.avg_views;
        if (val === null) continue;
        out.push({
          key: agg.template_id,
          label: agg.version,
          subLabel: `n=${agg.sample_count}`,
          value: val,
          templateId: agg.template_id,
          versionLabel: agg.version,
          detailLines: [
            agg.title || agg.version,
            agg.summary || t('umedaCreation.analytics.sampleEpisodes', { count: agg.work_ids.length }),
            `${currentMeta.label}: ${effectiveMetric === 'views' ? formatCompactMetric(val) : `${val}${currentMeta.unit}`}`,
          ],
        });
      }
      return out;
    }

    // Chronological episode sequence (oldest -> newest)
    const chrono = [...rows].sort((a, b) => {
      const ta = a.published_at ?? a.snapshot.captured_at;
      const tb = b.published_at ?? b.snapshot.captured_at;
      if (ta !== tb) return ta - tb;
      return (a.slug ?? a.work_id).localeCompare(b.slug ?? b.work_id, undefined, { numeric: true });
    });

    const out: TrendPoint[] = [];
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
          snap.hours_since_publish !== null ? `${t('umedaCreation.analytics.publishAge')}: ${snap.hours_since_publish}h · ${t('umedaCreation.metrics.views')}: ${formatCompactMetric(snap.views)}` : `${t('umedaCreation.metrics.views')}: ${formatCompactMetric(snap.views)}`,
        ],
      });
    }
    return out;
  }, [mode, aggregates, rows, effectiveMetric, currentMeta, t]);

  if (points.length < 2) return null;

  const width = 760;
  const height = 228;
  const padL = 52;
  const padR = 24;
  const padT = 32;
  const padB = 42;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const values = points.map((p) => p.value);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const yMin = rawMin > 0 && effectiveMetric !== 'views' ? Math.max(0, Math.floor((rawMin * 0.8) / 5) * 5) : 0;
  const yMax = rawMax === yMin ? yMin + 10 : rawMax * 1.12;
  const span = Math.max(0.01, yMax - yMin);
  const avgVal = values.reduce((a, b) => a + b, 0) / values.length;
  const avgY = padT + innerH - ((avgVal - yMin) / span) * innerH;

  const coords = points.map((p, idx) => {
    const x = points.length === 1 ? padL + innerW / 2 : padL + (innerW * idx) / (points.length - 1);
    const y = padT + innerH - ((p.value - yMin) / span) * innerH;
    return { ...p, x, y, color: templateColorVar(p.templateId, orderedTemplateIds) };
  });

  // Detect template-version change boundaries in episode timeline mode
  const milestones: Array<{ x: number; version: string; color: string }> = [];
  if (mode === 'episodes') {
    let prevTpl: string | null | undefined;
    for (let i = 0; i < coords.length; i += 1) {
      const curr = coords[i];
      if (i > 0 && curr.templateId && curr.templateId !== prevTpl) {
        const midX = (coords[i - 1].x + curr.x) / 2;
        milestones.push({ x: midX, version: curr.versionLabel, color: curr.color });
      }
      prevTpl = curr.templateId;
    }
  }

  const linePath = coords.map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padT + innerH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padT + innerH).toFixed(1)} Z`;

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
    <section className="rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-14 font-medium text-[var(--text-primary)]">
              {t('umedaCreation.analytics.evolutionChartTitle')}
            </h3>
            <span className="rounded-full bg-[var(--surface-chip)] px-2 py-0.5 text-10 font-medium text-[var(--text-secondary)]">
              {currentMeta.lowerIsBetter
                ? t('umedaCreation.analytics.lowerIsBetter')
                : t('umedaCreation.analytics.higherIsBetter')}
            </span>
          </div>
          <p className="text-11 text-[var(--text-tertiary)]">
            {mode === 'episodes'
              ? t('umedaCreation.analytics.evolutionEpisodesHint')
              : t('umedaCreation.analytics.evolutionVersionsHint')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            aria-label={t('umedaCreation.analytics.evolutionChartTitle')}
            value={mode}
            height={28}
            optionHeight={24}
            onValueChange={(v) => { setMode(v as TrendMode); setHoveredIdx(null); }}
            options={[
              { value: 'episodes', label: t('umedaCreation.analytics.byEpisode') },
              { value: 'versions', label: t('umedaCreation.analytics.byVersion') },
            ]}
          />
        </div>
      </div>

      {/* Metric Switcher Pills & Average Legend */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {availableMetrics.map((key) => {
            const active = key === effectiveMetric;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => { setMetric(key); setHoveredIdx(null); }}
                className={cn(
                  'rounded-full px-2.5 py-1 text-11 transition-colors',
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
        <span className="inline-flex items-center gap-1.5 text-11 text-[var(--text-tertiary)] tabular-nums">
          <span className="inline-block w-4 border-t border-dashed border-[var(--text-tertiary)]" aria-hidden="true" />
          {t('umedaCreation.analytics.avgLine', {
            value: effectiveMetric === 'views'
              ? formatCompactMetric(Math.round(avgVal))
              : `${Math.round(avgVal * 10) / 10}${currentMeta.unit}`,
          })}
        </span>
      </div>

      {/* SVG Plot */}
      <div className="relative">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-56 w-full overflow-visible"
          role="img"
          aria-label={`${t('umedaCreation.analytics.evolutionChartTitle')} - ${currentMeta.label}`}
        >
          {/* Horizontal gridlines */}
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

          {/* Average benchmark dashed line */}
          <line
            x1={padL}
            y1={avgY}
            x2={width - padR}
            y2={avgY}
            stroke="var(--text-tertiary)"
            strokeWidth="1"
            strokeDasharray="4 4"
            opacity="0.7"
          />

          {/* Template Version Transition Milestones */}
          {milestones.map((m, idx) => (
            <g key={`${m.version}-${idx}`}>
              <line
                x1={m.x}
                y1={padT - 10}
                x2={m.x}
                y2={padT + innerH}
                stroke={m.color}
                strokeWidth="1.2"
                strokeDasharray="3 3"
                opacity="0.75"
              />
              <text
                x={m.x + 4}
                y={padT - 13}
                fill={m.color}
                fontSize="10"
                fontWeight="600"
              >
                {m.version}
              </text>
            </g>
          ))}

          {/* Area & Line */}
          <path d={areaPath} fill="var(--accent-emphasis)" fillOpacity="0.06" />
          <path
            d={linePath}
            fill="none"
            stroke="var(--text-secondary)"
            strokeWidth="1.8"
            strokeLinejoin="round"
            strokeLinecap="round"
            opacity="0.65"
          />

          {/* Interactive Data Nodes */}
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
                onClick={() => {
                  if (c.workId) onSelectWork(c.workId);
                  else if (c.templateId) onToggleTemplate(c.templateId === activeTemplateId ? null : c.templateId);
                }}
              >
                {/* Value label above point */}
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
                {/* Larger invisible hit target */}
                <circle cx={c.x} cy={c.y} r="14" fill="transparent" />
                {/* X-axis label */}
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

        {/* Floating Tooltip */}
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
    </section>
  );
}

/* ── 3. Retention Funnel & Hook Drop-off Comparison ──────────────────────── */

export function TemplateRetentionFunnel({
  aggregates,
  orderedTemplateIds,
  activeTemplateId,
  onToggleTemplate,
}: {
  aggregates: readonly CreationTemplateAggregate[];
  orderedTemplateIds: readonly string[];
  activeTemplateId: string | null;
  onToggleTemplate: (templateId: string | null) => void;
}) {
  const { t } = useTranslation();
  const visibleAggs = useMemo(
    () => aggregates.filter((a) => a.template_id !== null || aggregates.length === 1),
    [aggregates],
  );

  const stages = useMemo(() => {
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

    return defs
      .map((def) => {
        const items = visibleAggs
          .map((agg) => ({ agg, value: def.pick(agg) }))
          .filter((entry): entry is { agg: CreationTemplateAggregate; value: number } => entry.value !== null);
        if (items.length === 0) return null;
        const maxVal = Math.max(0.01, ...items.map((i) => i.value));
        const bestVal = Math.max(...items.map((i) => i.value));
        return { ...def, items, maxVal, bestVal };
      })
      .filter((s): s is NonNullable<typeof s> => s !== null);
  }, [visibleAggs, t]);

  if (stages.length === 0) return null;

  return (
    <section className="flex flex-col rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-4">
      <div className="mb-3">
        <h3 className="text-14 font-medium text-[var(--text-primary)]">
          {t('umedaCreation.analytics.funnelTitle')}
        </h3>
        <p className="text-11 text-[var(--text-tertiary)]">
          {t('umedaCreation.analytics.funnelSubtitle')}
        </p>
      </div>

      <div className="flex flex-col gap-3.5">
        {stages.map((stage) => (
          <div key={stage.id} className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-12 font-medium text-[var(--text-primary)]">{stage.label}</span>
              <span className="text-10 text-[var(--text-tertiary)]">{stage.hint}</span>
            </div>
            <div className="flex flex-col gap-1.5">
              {stage.items.map(({ agg, value }) => {
                const tplId = agg.template_id;
                const color = templateColorVar(tplId, orderedTemplateIds);
                const pctWidth = Math.max(6, Math.round((value / stage.maxVal) * 100));
                const isBest = stage.items.length > 1 && value === stage.bestVal;
                const isDimmed = activeTemplateId !== null && tplId !== activeTemplateId;

                return (
                  <button
                    key={tplId ?? '__unlinked__'}
                    type="button"
                    onClick={() => { if (tplId) onToggleTemplate(tplId === activeTemplateId ? null : tplId); }}
                    className={cn(
                      'group flex items-center gap-2 rounded-lg px-1 py-0.5 text-left transition-opacity hover:bg-[var(--surface-hover-soft)]',
                      isDimmed && 'opacity-35',
                    )}
                  >
                    <span className="w-12 shrink-0 truncate text-11 font-medium text-[var(--text-secondary)] tabular-nums">
                      {agg.version}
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
    </section>
  );
}

/* ── 4. Growth Velocity / Hook Quadrant Bubble Chart ─────────────────────── */

type ScatterMode = 'velocity' | 'quadrant';

export function CreationScatterChart({
  rows,
  orderedTemplateIds,
  activeTemplateId,
  onSelectWork,
}: {
  rows: readonly CreationMetricComparisonRow[];
  orderedTemplateIds: readonly string[];
  activeTemplateId: string | null;
  onSelectWork: (workId: string) => void;
}) {
  const { t } = useTranslation();
  const hasQuadrantData = useMemo(
    () => rows.filter((r) => getTwoSecBounceRate(r.snapshot) !== null && getFiveSecCompletionRate(r.snapshot) !== null).length >= 2,
    [rows],
  );
  const hasVelocityData = useMemo(
    () => rows.filter((r) => typeof r.snapshot.hours_since_publish === 'number' && typeof r.snapshot.views === 'number').length >= 2,
    [rows],
  );

  const [mode, setMode] = useState<ScatterMode>('velocity');
  const effectiveMode: ScatterMode =
    mode === 'quadrant' && !hasQuadrantData
      ? 'velocity'
      : mode === 'velocity' && !hasVelocityData && hasQuadrantData
        ? 'quadrant'
        : mode;
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  if (!hasVelocityData && !hasQuadrantData) return null;

  const width = 460;
  const height = 286;
  const padL = 48;
  const padR = 24;
  const padT = 26;
  const padB = 38;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const placeLabelsBelow = <T extends { x: number; y: number; r: number }>(items: readonly T[]): boolean[] => {
    const placed: Array<{ x: number; y: number }> = [];
    return items.map((item) => {
      const topY = item.y - item.r - 5;
      const collidesTop = placed.some((p) => Math.abs(p.x - item.x) < 34 && Math.abs(p.y - topY) < 15);
      const below = collidesTop || topY < padT + 14;
      placed.push({ x: item.x, y: below ? item.y + item.r + 12 : topY });
      return below;
    });
  };

  if (effectiveMode === 'quadrant') {
    const valid = rows
      .map((row) => ({
        row,
        b2: getTwoSecBounceRate(row.snapshot),
        c5: getFiveSecCompletionRate(row.snapshot),
      }))
      .filter((d): d is { row: CreationMetricComparisonRow; b2: number; c5: number } => d.b2 !== null && d.c5 !== null);

    const b2Vals = valid.map((d) => d.b2);
    const c5Vals = valid.map((d) => d.c5);
    const maxViews = Math.max(1, ...valid.map((d) => d.row.snapshot.views ?? 1));

    const minB2 = Math.max(0, Math.min(...b2Vals) - 5);
    const maxB2 = Math.min(100, Math.max(...b2Vals) + 5);
    const minC5 = Math.max(0, Math.min(...c5Vals) - 4);
    const maxC5 = Math.min(100, Math.max(...c5Vals) + 4);
    const spanB2 = Math.max(1, maxB2 - minB2);
    const spanC5 = Math.max(1, maxC5 - minC5);

    const medB2 = median(b2Vals) ?? (minB2 + maxB2) / 2;
    const medC5 = median(c5Vals) ?? (minC5 + maxC5) / 2;
    // Reversed X axis: RIGHT = lower 2s bounce = BETTER!
    const xOf = (b2: number) => padL + ((maxB2 - b2) / spanB2) * innerW;
    const yOf = (c5: number) => padT + innerH - ((c5 - minC5) / spanC5) * innerH;
    const medX = xOf(medB2);
    const medY = yOf(medC5);

    const bubbles = valid.map((d) => {
      const views = d.row.snapshot.views ?? 0;
      const r = 5.5 + Math.sqrt(views / maxViews) * 8.5;
      const ver = formatTemplateVersionPair(d.row.template_version, d.row.previous_template_version) ?? '—';
      return {
        key: `${d.row.publication_id}-${d.row.snapshot.id}`,
        row: d.row,
        x: xOf(d.b2),
        y: yOf(d.c5),
        r,
        b2: d.b2,
        c5: d.c5,
        ver,
        color: templateColorVar(d.row.template_id, orderedTemplateIds),
      };
    });

    const labelBelow = placeLabelsBelow(bubbles);
    const hovered = bubbles.find((b) => b.key === hoveredKey) ?? null;

    return (
      <section className="flex flex-col rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-14 font-medium text-[var(--text-primary)]">
              {t('umedaCreation.analytics.quadrantTitle')}
            </h3>
            <p className="text-11 text-[var(--text-tertiary)]">
              {t('umedaCreation.analytics.quadrantHint')}
            </p>
          </div>
          {hasVelocityData && (
            <SegmentedControl
              aria-label={t('umedaCreation.analytics.scatterMode')}
              value={effectiveMode}
              height={26}
              optionHeight={22}
              onValueChange={(v) => { setMode(v as ScatterMode); setHoveredKey(null); }}
              options={[
                { value: 'velocity', label: t('umedaCreation.analytics.modeVelocity') },
                { value: 'quadrant', label: t('umedaCreation.analytics.modeQuadrant') },
              ]}
            />
          )}
        </div>

        <div className="relative flex-1">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="h-72 w-full overflow-visible"
            role="img"
            aria-label={t('umedaCreation.analytics.quadrantTitle')}
          >
            {/* Plot frame */}
            <rect
              x={padL}
              y={padT}
              width={innerW}
              height={innerH}
              fill="var(--surface)"
              stroke="var(--border-default)"
              strokeWidth="1"
              rx="6"
            />
            {/* Median Crosshair */}
            <line x1={medX} y1={padT} x2={medX} y2={padT + innerH} stroke="var(--border-default)" strokeDasharray="4 4" />
            <line x1={padL} y1={medY} x2={padL + innerW} y2={medY} stroke="var(--border-default)" strokeDasharray="4 4" />

            {/* Quadrant labels */}
            <text x={padL + innerW - 6} y={padT + 14} textAnchor="end" fill="var(--status-success)" fontSize="10" fontWeight="500">
              {t('umedaCreation.analytics.quadStrongHook')}
            </text>
            <text x={padL + 6} y={padT + 14} textAnchor="start" fill="var(--text-tertiary)" fontSize="10">
              {t('umedaCreation.analytics.quadSlowBurn')}
            </text>
            <text x={padL + innerW - 6} y={padT + innerH - 6} textAnchor="end" fill="var(--text-tertiary)" fontSize="10">
              {t('umedaCreation.analytics.quadDrop2to5')}
            </text>
            <text x={padL + 6} y={padT + innerH - 6} textAnchor="start" fill="var(--error-fg)" fontSize="10">
              {t('umedaCreation.analytics.quadRework')}
            </text>

            {/* Axis ticks */}
            <text x={padL} y={padT + innerH + 16} textAnchor="start" fill="var(--text-tertiary)" fontSize="10">
              {Math.round(maxB2)}%
            </text>
            <text x={padL + innerW / 2} y={padT + innerH + 28} textAnchor="middle" fill="var(--text-secondary)" fontSize="10.5">
              {t('umedaCreation.analytics.xAxisBounceReversed')}
            </text>
            <text x={padL + innerW} y={padT + innerH + 16} textAnchor="end" fill="var(--text-tertiary)" fontSize="10">
              {Math.round(minB2)}%
            </text>

            <text x={padL - 6} y={padT + 8} textAnchor="end" fill="var(--text-tertiary)" fontSize="10">
              {Math.round(maxC5)}%
            </text>
            <text x={padL - 6} y={padT + innerH} textAnchor="end" fill="var(--text-tertiary)" fontSize="10">
              {Math.round(minC5)}%
            </text>

            {bubbles.map((b, idx) => {
              const isDimmed = activeTemplateId !== null && b.row.template_id !== activeTemplateId;
              const isHov = hoveredKey === b.key;
              const labelY = labelBelow[idx] ? b.y + b.r + 12 : b.y - b.r - 4;
              return (
                <g
                  key={b.key}
                  className="cursor-pointer"
                  opacity={isDimmed ? 0.25 : 1}
                  onMouseEnter={() => setHoveredKey(b.key)}
                  onMouseLeave={() => setHoveredKey((prev) => (prev === b.key ? null : prev))}
                  onClick={() => onSelectWork(b.row.work_id)}
                >
                  <circle
                    cx={b.x}
                    cy={b.y}
                    r={isHov ? b.r + 2 : b.r}
                    fill={b.color}
                    fillOpacity="0.82"
                    stroke="var(--surface-elevated)"
                    strokeWidth="1.6"
                  />
                  <text
                    x={b.x}
                    y={labelY}
                    textAnchor="middle"
                    fill="var(--text-primary)"
                    fontSize="10"
                    fontWeight="500"
                  >
                    {b.row.slug || b.row.work_title.slice(0, 6)}
                  </text>
                </g>
              );
            })}
          </svg>

          {hovered && (
            <div
              role="tooltip"
              className="pointer-events-none absolute right-2 top-2 z-20 max-w-[230px] rounded-xl bg-[var(--tooltip-bg)] px-3 py-2 text-11 text-[var(--tooltip-text)] shadow-[shadow:var(--shadow-menu)]"
            >
              <div className="font-medium">
                {hovered.row.slug ? `${hovered.row.slug} (${hovered.ver})` : hovered.row.platform_title}
              </div>
              <div className="mt-0.5 opacity-85">
                2s {hovered.b2}% · 5s {hovered.c5}%
              </div>
              <div className="mt-0.5 opacity-85">
                {t('umedaCreation.metrics.views')}: {formatCompactMetric(hovered.row.snapshot.views)}
              </div>
            </div>
          )}
        </div>
      </section>
    );
  }

  // Velocity Mode: X = hours_since_publish, Y = views, ray = median views/hour
  const valid = rows
    .map((row) => ({
      row,
      hours: row.snapshot.hours_since_publish,
      views: row.snapshot.views,
    }))
    .filter((d): d is { row: CreationMetricComparisonRow; hours: number; views: number } =>
      typeof d.hours === 'number' && d.hours >= 0 && typeof d.views === 'number');

  const maxHours = Math.max(4, Math.max(...valid.map((d) => d.hours)) * 1.1);
  const maxViews = Math.max(10, Math.max(...valid.map((d) => d.views)) * 1.15);
  const rates = valid.filter((d) => d.hours > 0).map((d) => d.views / d.hours);
  const medRate = median(rates);

  const xOf = (h: number) => padL + (h / maxHours) * innerW;
  const yOf = (v: number) => padT + innerH - (v / maxViews) * innerH;

  // Compute reference median slope ray end coordinates clipped to plot box
  let rayEndX = padL;
  let rayEndY = padT + innerH;
  if (medRate !== null && medRate > 0) {
    const viewsAtMaxH = medRate * maxHours;
    if (viewsAtMaxH <= maxViews) {
      rayEndX = xOf(maxHours);
      rayEndY = yOf(viewsAtMaxH);
    } else {
      rayEndX = xOf(maxViews / medRate);
      rayEndY = yOf(maxViews);
    }
  }

  const maxInteract = Math.max(
    1,
    ...valid.map((d) => (d.row.snapshot.likes ?? 0) + (d.row.snapshot.favorites ?? 0) + (d.row.snapshot.new_followers ?? 0) * 3),
  );

  const bubbles = valid.map((d) => {
    const interact = (d.row.snapshot.likes ?? 0) + (d.row.snapshot.favorites ?? 0) + (d.row.snapshot.new_followers ?? 0) * 3;
    const r = 5.5 + Math.sqrt(interact / maxInteract) * 8;
    const ver = formatTemplateVersionPair(d.row.template_version, d.row.previous_template_version) ?? '—';
    const rate = d.hours > 0 ? Math.round((d.views / d.hours) * 10) / 10 : null;
    return {
      key: `${d.row.publication_id}-${d.row.snapshot.id}`,
      row: d.row,
      x: xOf(d.hours),
      y: yOf(d.views),
      r,
      hours: d.hours,
      views: d.views,
      rate,
      ver,
      color: templateColorVar(d.row.template_id, orderedTemplateIds),
    };
  });

  const labelBelow = placeLabelsBelow(bubbles);
  const hovered = bubbles.find((b) => b.key === hoveredKey) ?? null;

  return (
    <section className="flex flex-col rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-14 font-medium text-[var(--text-primary)]">
            {t('umedaCreation.analytics.velocityTitle')}
          </h3>
          <p className="text-11 text-[var(--text-tertiary)]">
            {t('umedaCreation.analytics.velocityHint')}
          </p>
        </div>
        {hasQuadrantData && (
          <SegmentedControl
            aria-label={t('umedaCreation.analytics.scatterMode')}
            value={effectiveMode}
            height={26}
            optionHeight={22}
            onValueChange={(v) => { setMode(v as ScatterMode); setHoveredKey(null); }}
            options={[
              { value: 'velocity', label: t('umedaCreation.analytics.modeVelocity') },
              { value: 'quadrant', label: t('umedaCreation.analytics.modeQuadrant') },
            ]}
          />
        )}
      </div>

      {medRate !== null && medRate > 0 && (
        <div className="mb-1 flex justify-end">
          <span className="inline-flex items-center gap-1.5 text-11 text-[var(--text-tertiary)] tabular-nums">
            <span className="inline-block w-4 border-t border-dashed border-[var(--text-tertiary)]" aria-hidden="true" />
            {t('umedaCreation.analytics.medianPace', { rate: Math.round(medRate * 10) / 10 })}
          </span>
        </div>
      )}

      <div className="relative flex-1">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-72 w-full overflow-visible"
          role="img"
          aria-label={t('umedaCreation.analytics.velocityTitle')}
        >
          <rect
            x={padL}
            y={padT}
            width={innerW}
            height={innerH}
            fill="var(--surface)"
            stroke="var(--border-default)"
            strokeWidth="1"
            rx="6"
          />

          {/* Median velocity reference slope */}
          {medRate !== null && medRate > 0 && (
            <line
              x1={padL}
              y1={padT + innerH}
              x2={rayEndX}
              y2={rayEndY}
              stroke="var(--text-tertiary)"
              strokeWidth="1.2"
              strokeDasharray="4 4"
              opacity="0.75"
            />
          )}

          {/* Axis ticks */}
          <text x={padL} y={padT + innerH + 16} textAnchor="start" fill="var(--text-tertiary)" fontSize="10">0h</text>
          <text x={padL + innerW / 2} y={padT + innerH + 28} textAnchor="middle" fill="var(--text-secondary)" fontSize="10.5">
            {t('umedaCreation.analytics.xAxisPublishAge')}
          </text>
          <text x={padL + innerW} y={padT + innerH + 16} textAnchor="end" fill="var(--text-tertiary)" fontSize="10">
            {Math.round(maxHours)}h
          </text>
          <text x={padL - 6} y={padT + 8} textAnchor="end" fill="var(--text-tertiary)" fontSize="10">
            {formatCompactMetric(Math.round(maxViews))}
          </text>
          <text x={padL - 6} y={padT + innerH} textAnchor="end" fill="var(--text-tertiary)" fontSize="10">0</text>

          {bubbles.map((b, idx) => {
            const isDimmed = activeTemplateId !== null && b.row.template_id !== activeTemplateId;
            const isHov = hoveredKey === b.key;
            const labelY = labelBelow[idx] ? b.y + b.r + 12 : b.y - b.r - 4;
            return (
              <g
                key={b.key}
                className="cursor-pointer"
                opacity={isDimmed ? 0.25 : 1}
                onMouseEnter={() => setHoveredKey(b.key)}
                onMouseLeave={() => setHoveredKey((prev) => (prev === b.key ? null : prev))}
                onClick={() => onSelectWork(b.row.work_id)}
              >
                <circle
                  cx={b.x}
                  cy={b.y}
                  r={isHov ? b.r + 2 : b.r}
                  fill={b.color}
                  fillOpacity="0.82"
                  stroke="var(--surface-elevated)"
                  strokeWidth="1.6"
                />
                <text
                  x={b.x}
                  y={labelY}
                  textAnchor="middle"
                  fill="var(--text-primary)"
                  fontSize="10"
                  fontWeight="500"
                >
                  {b.row.slug || b.row.work_title.slice(0, 6)}
                </text>
              </g>
            );
          })}
        </svg>

        {hovered && (
          <div
            role="tooltip"
            className="pointer-events-none absolute right-2 top-2 z-20 max-w-[230px] rounded-xl bg-[var(--tooltip-bg)] px-3 py-2 text-11 text-[var(--tooltip-text)] shadow-[shadow:var(--shadow-menu)]"
          >
            <div className="font-medium">
              {hovered.row.slug ? `${hovered.row.slug} (${hovered.ver})` : hovered.row.platform_title}
            </div>
            <div className="mt-0.5 opacity-85">
              {hovered.hours}h · {formatCompactMetric(hovered.views)} {t('umedaCreation.metrics.views')}
              {hovered.rate !== null ? ` (${hovered.rate}/h)` : ''}
            </div>
            {getFeedRatio(hovered.row.snapshot) !== null && (
              <div className="mt-0.5 opacity-85">
                {t('umedaCreation.metrics.feedRatio')}: {getFeedRatio(hovered.row.snapshot)}%
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/* ── Helper export for Avg Watch Display ─────────────────────────────────── */

export function formatAvgWatchDisplay(row: CreationMetricComparisonRow): { main: string; ratio: string | null } {
  const sec = row.snapshot.avg_watch_sec;
  const ratio = getAvgWatchRatio(row.snapshot, row.duration_sec);
  return {
    main: typeof sec === 'number' ? `${Math.round(sec)}s` : '—',
    ratio: ratio !== null ? `(${ratio.toFixed(2)}%)` : null,
  };
}
