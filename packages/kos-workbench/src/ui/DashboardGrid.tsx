import type { ReactNode } from 'react';
import type { DashboardCardId } from '../core/bento-layout';
import type { dashboardCopy } from '../dashboard/copy';

/** The cloud footprint card is not part of the legacy drag layout, so it widens the id union here. */
export type DashboardGridCardId = DashboardCardId | 'cloud';

// Unified 12-column Nothing warm-paper Bento order (no section headings, equal gaps):
// Row 1: schedule (4) + today (5) + progress (3)
// Row 2: pulse (6) + goals (3) + action (3)
// Row 3: heatmap (8) + knowledge (4)
// Row 4: input (7) + review (5)
// Row 5: system (4) + cloud (8)
const cardOrder = ['schedule', 'today', 'progress', 'pulse', 'goals', 'action', 'heatmap', 'knowledge', 'input', 'review', 'system', 'cloud'] as const satisfies readonly DashboardGridCardId[];

export function DashboardGrid({ render, headerExtra, copy }: {
  render(id: DashboardGridCardId): ReactNode;
  headerExtra?(id: DashboardGridCardId): ReactNode;
  copy: ReturnType<typeof dashboardCopy>;
}) {
  return <div className="dashboard-grid">
    {cardOrder.map(id => <section key={id} className={'dashboard-card dashboard-' + id} aria-label={copy[id]}>
      <header>
        <h2>{copy[id]}</h2>
        {headerExtra?.(id)}
      </header>
      <div className="dashboard-card-body">{render(id)}</div>
    </section>)}
  </div>;
}
