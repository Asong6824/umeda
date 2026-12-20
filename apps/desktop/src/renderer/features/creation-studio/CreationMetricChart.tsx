import { formatCompactMetric, type CreationMetricSnapshot } from '@umeda/maker-shared/creation-studio';

interface CreationMetricChartProps {
  snapshots: CreationMetricSnapshot[];
  viewsLabel: string;
}

export function CreationMetricChart({ snapshots, viewsLabel }: CreationMetricChartProps) {
  const points = snapshots.filter((s) => typeof s.views === 'number');
  if (points.length < 2) return null;

  const width = 440;
  const height = 112;
  const padX = 28;
  const padY = 16;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const values = points.map((p) => p.views ?? 0);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = Math.max(1, maxVal - minVal);

  const coords = points.map((p, idx) => {
    const x = padX + (innerW * idx) / (points.length - 1);
    const y = padY + innerH - (((p.views ?? 0) - minVal) / span) * innerH;
    return { x, y, snap: p };
  });

  const linePath = coords.map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padY + innerH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padY + innerH).toFixed(1)} Z`;

  return (
    <div className="rounded-lg border border-[var(--border-default)] bg-[var(--surface)] px-3 py-2">
      <div className="mb-1 flex items-center justify-between text-11 text-[var(--text-tertiary)]">
        <span>{viewsLabel}</span>
        <span>
          {formatCompactMetric(minVal)} → {formatCompactMetric(maxVal)}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-24 w-full overflow-visible"
        role="img"
        aria-label={viewsLabel}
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
        {coords.map((c) => (
          <g key={c.snap.id}>
            <circle cx={c.x} cy={c.y} r="3.2" fill="var(--surface-elevated)" stroke="var(--accent-emphasis)" strokeWidth="1.8" />
          </g>
        ))}
      </svg>
      <div className="mt-1 flex items-center justify-between text-11 text-[var(--text-tertiary)]">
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
