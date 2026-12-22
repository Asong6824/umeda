import { useMemo, useState } from 'react';
import {
  formatCompactMetric,
  getFiveSecCompletionRate,
  getTwoSecBounceRate,
  type CreationMetricSnapshot,
} from '@umeda/maker-shared/creation-studio';
import { cn } from '@/lib/utils';

interface CreationMetricChartProps {
  snapshots: CreationMetricSnapshot[];
  viewsLabel: string;
  completionLabel?: string;
  fiveSecLabel?: string;
  twoSecLabel?: string;
}

type SeriesKey = 'views' | 'completion' | 'five_sec' | 'two_sec';

export function CreationMetricChart({
  snapshots,
  viewsLabel,
  completionLabel = '完播率',
  fiveSecLabel = '5s完播',
  twoSecLabel = '2s跳出',
}: CreationMetricChartProps) {
  const seriesOptions = useMemo(() => {
    const out: Array<{ key: SeriesKey; label: string; unit: string }> = [];
    if (snapshots.filter((s) => typeof s.views === 'number').length >= 2) {
      out.push({ key: 'views', label: viewsLabel, unit: '' });
    }
    if (snapshots.filter((s) => typeof s.completion_rate === 'number').length >= 2) {
      out.push({ key: 'completion', label: completionLabel, unit: '%' });
    }
    if (snapshots.filter((s) => getFiveSecCompletionRate(s) !== null).length >= 2) {
      out.push({ key: 'five_sec', label: fiveSecLabel, unit: '%' });
    }
    if (snapshots.filter((s) => getTwoSecBounceRate(s) !== null).length >= 2) {
      out.push({ key: 'two_sec', label: twoSecLabel, unit: '%' });
    }
    return out;
  }, [snapshots, viewsLabel, completionLabel, fiveSecLabel, twoSecLabel]);

  const [activeKey, setActiveKey] = useState<SeriesKey>('views');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (seriesOptions.length === 0) return null;
  const active = seriesOptions.find((s) => s.key === activeKey) ?? seriesOptions[0];

  const points = snapshots
    .map((s) => {
      const val =
        active.key === 'views' ? s.views
          : active.key === 'completion' ? s.completion_rate
            : active.key === 'five_sec' ? getFiveSecCompletionRate(s)
              : getTwoSecBounceRate(s);
      return typeof val === 'number' ? { snap: s, val } : null;
    })
    .filter((item): item is { snap: CreationMetricSnapshot; val: number } => item !== null);

  if (points.length < 2) return null;

  const width = 440;
  const height = 112;
  const padX = 28;
  const padY = 16;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const values = points.map((p) => p.val);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = Math.max(0.01, maxVal - minVal);

  const coords = points.map((p, idx) => {
    const x = padX + (innerW * idx) / (points.length - 1);
    const y = padY + innerH - ((p.val - minVal) / span) * innerH;
    return { x, y, val: p.val, snap: p.snap };
  });

  const linePath = coords.map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padY + innerH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padY + innerH).toFixed(1)} Z`;
  const hovered = hoveredIdx !== null ? coords[hoveredIdx] : null;
  const fmt = (v: number) => (active.unit ? `${Math.round(v * 100) / 100}${active.unit}` : formatCompactMetric(v));

  return (
    <div className="relative rounded-lg border border-[var(--border-default)] bg-[var(--surface)] px-3 py-2">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-1 text-11 text-[var(--text-tertiary)]">
        <div className="flex flex-wrap items-center gap-1">
          {seriesOptions.length === 1 ? (
            <span>{active.label}</span>
          ) : (
            seriesOptions.map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => { setActiveKey(opt.key); setHoveredIdx(null); }}
                className={cn(
                  'rounded-full px-2 py-0.5 text-10 transition-colors',
                  opt.key === active.key
                    ? 'bg-[var(--surface-chip)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]',
                )}
              >
                {opt.label}
              </button>
            ))
          )}
        </div>
        <span className="tabular-nums">
          {fmt(minVal)} → {fmt(maxVal)}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-24 w-full overflow-visible"
        role="img"
        aria-label={active.label}
      >
        <line
          x1={padX}
          y1={padY + innerH}
          x2={width - padX}
          y2={padY + innerH}
          stroke="var(--border-default)"
          strokeWidth="1"
        />
        <path d={areaPath} fill="var(--accent-emphasis)" fillOpacity="0.10" />
        <path d={linePath} fill="none" stroke="var(--accent-emphasis)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        {coords.map((c, idx) => (
          <g
            key={c.snap.id}
            className="cursor-pointer"
            onMouseEnter={() => setHoveredIdx(idx)}
            onMouseLeave={() => setHoveredIdx((prev) => (prev === idx ? null : prev))}
          >
            <circle
              cx={c.x}
              cy={c.y}
              r={hoveredIdx === idx ? 4.8 : 3.2}
              fill="var(--surface-elevated)"
              stroke="var(--accent-emphasis)"
              strokeWidth="1.8"
            />
            <circle cx={c.x} cy={c.y} r="10" fill="transparent" />
          </g>
        ))}
      </svg>
      {hovered && (
        <div
          role="tooltip"
          className="pointer-events-none absolute right-2 top-8 z-10 rounded-xl bg-[var(--tooltip-bg)] px-2.5 py-1.5 text-10 text-[var(--tooltip-text)] shadow-[shadow:var(--shadow-menu)] tabular-nums"
        >
          <div className="font-medium">{fmt(hovered.val)}</div>
          <div className="opacity-80">
            {hovered.snap.hours_since_publish !== null
              ? `+${hovered.snap.hours_since_publish}h`
              : new Date(hovered.snap.captured_at).toLocaleDateString()}
          </div>
        </div>
      )}
      <div className="mt-1 flex items-center justify-between text-11 text-[var(--text-tertiary)] tabular-nums">
        <span>
          {coords[0].snap.hours_since_publish !== null
            ? `+${coords[0].snap.hours_since_publish}h`
            : new Date(coords[0].snap.captured_at).toLocaleDateString()}
        </span>
        <span>
          {coords[coords.length - 1].snap.hours_since_publish !== null
            ? `+${coords[coords.length - 1].snap.hours_since_publish}h`
            : new Date(coords[coords.length - 1].snap.captured_at).toLocaleDateString()}
        </span>
      </div>
    </div>
  );
}
