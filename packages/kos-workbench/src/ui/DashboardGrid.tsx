import type { ReactNode } from 'react';
import type { DashboardCardId } from '../core/bento-layout';
import type { dashboardCopy } from '../dashboard/copy';

/** The cloud footprint card is not part of the legacy drag layout, so it widens the id union here. */
export type DashboardGridCardId = DashboardCardId | 'cloud';

// Reading and keyboard order stay the same when the available width changes.
const cardOrder = ['schedule', 'today', 'pulse', 'progress', 'goals', 'action', 'input', 'heatmap', 'knowledge', 'review', 'system', 'cloud'] as const satisfies readonly DashboardGridCardId[];

export function DashboardGrid({ render, copy }: { render(id: DashboardGridCardId): ReactNode; copy: ReturnType<typeof dashboardCopy> }) {
  return <div className="dashboard-grid">
    {cardOrder.map(id => <section key={id} className={'dashboard-card dashboard-' + id} aria-label={copy[id]}>
      <header><h2>{copy[id]}</h2></header>
      <div className="dashboard-card-body">{render(id)}</div>
    </section>)}
  </div>;
}
