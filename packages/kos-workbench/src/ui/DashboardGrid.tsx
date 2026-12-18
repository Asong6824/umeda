import type { ReactNode } from 'react';
import type { DashboardCardId } from '../core/bento-layout';
import type { dashboardCopy } from '../dashboard/copy';

/** The cloud footprint card is not part of the legacy drag layout, so it widens the id union here. */
export type DashboardGridCardId = DashboardCardId | 'cloud';
export type DashboardLayoutTier = 'desktop' | 'pad-wide' | 'pad-portrait' | 'phone';

// Unified 12-column Nothing warm-paper Bento order (Desktop & iPad):
// Row 1: schedule (4) + today (5/4) + progress (3/4)
// Row 2: pulse (6) + goals (3) + action (3)
// Row 3: heatmap (8/7) + knowledge (4/5)
// Row 4: input (7) + review (5)
// Row 5: system (4) + cloud (8)
const desktopCardOrder = [
  'schedule', 'today', 'progress',
  'pulse', 'goals', 'action',
  'heatmap', 'knowledge',
  'input', 'review',
  'system', 'cloud',
] as const satisfies readonly DashboardGridCardId[];

// Compact single-hand iPhone order (09-ios-dashboard.html):
// Pairs progress + review and knowledge + action side-by-side so no half-width card is orphaned.
const phoneCardOrder = [
  'schedule',
  'progress', 'review',
  'today',
  'pulse',
  'knowledge', 'action',
  'goals',
  'heatmap',
  'input',
  'system',
  'cloud',
] as const satisfies readonly DashboardGridCardId[];

export function DashboardGrid({ render, headerExtra, copy, tier = 'desktop' }: {
  render(id: DashboardGridCardId): ReactNode;
  headerExtra?(id: DashboardGridCardId): ReactNode;
  copy: ReturnType<typeof dashboardCopy>;
  tier?: DashboardLayoutTier;
}) {
  const order = tier === 'phone' ? phoneCardOrder : desktopCardOrder;
  return <div className="dashboard-grid">
    {order.map(id => <section key={id} className={'dashboard-card dashboard-' + id} aria-label={copy[id]}>
      <header>
        <h2>{copy[id]}</h2>
        {headerExtra?.(id)}
      </header>
      <div className="dashboard-card-body">{render(id)}</div>
    </section>)}
  </div>;
}
