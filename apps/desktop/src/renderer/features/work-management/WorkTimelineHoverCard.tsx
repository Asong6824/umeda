import { useTranslation } from 'react-i18next';
import type { WorkTimelineEvent } from '@cindy/maker-shared/work-management';
import { cn } from '@/lib/utils';
import { isFinishedWork, type WorkProjectPaletteSlot, type WorkTimelineRow } from './timelineModel';

const DAY = 86_400_000;

export const PROJECT_SLOT_VAR: Record<WorkProjectPaletteSlot, string> = {
  1: 'var(--work-project-1)',
  2: 'var(--work-project-2)',
  3: 'var(--work-project-3)',
  4: 'var(--work-project-4)',
  5: 'var(--work-project-5)',
  neutral: 'var(--work-project-neutral)',
};

export type WorkTimelineHoverTarget =
  | { kind: 'row'; row: WorkTimelineRow; now: number; x: number; y: number }
  | { kind: 'event'; row: WorkTimelineRow; event: WorkTimelineEvent; x: number; y: number };

const CARD_WIDTH = 296;
const CARD_HEIGHT = 176;
const OFFSET = 14;

export function WorkTimelineHoverCard({ target }: { target: WorkTimelineHoverTarget | null }) {
  const { t, i18n } = useTranslation();
  if (!target) return null;

  const vw = typeof window === 'undefined' ? 1280 : window.innerWidth;
  const vh = typeof window === 'undefined' ? 800 : window.innerHeight;
  const left = target.x + OFFSET + CARD_WIDTH > vw ? Math.max(8, target.x - CARD_WIDTH - OFFSET) : target.x + OFFSET;
  const top = target.y + OFFSET + CARD_HEIGHT > vh ? Math.max(8, target.y - CARD_HEIGHT - OFFSET) : target.y + OFFSET;

  const color = PROJECT_SLOT_VAR[target.row.slot];
  const formatDay = (at: number) => new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric' }).format(new Date(at));
  const formatDayWithWeekday = (at: number) => new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric', weekday: 'short' }).format(new Date(at));

  if (target.kind === 'event') {
    const { event, row } = target;
    const isAgent = event.actor === 'agent';
    const actorText = isAgent
      ? event.agent_kind
        ? t('umedaWork.timeline.hoverAgentKind', { agent: event.agent_kind })
        : t('umedaWork.timeline.hoverAgent')
      : t('umedaWork.timeline.hoverYou');
    return (
      <div
        role="tooltip"
        style={{ left, top }}
        className="pointer-events-none fixed z-50 w-[296px] rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3 text-xs text-[var(--text-primary)] shadow-[shadow:var(--shadow-menu)]"
      >
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-medium" style={{ color }}>
            <span
              aria-hidden="true"
              className={cn(
                'h-2 w-2 shrink-0 rounded-full',
                isAgent
                  ? 'border border-[var(--surface)] bg-[var(--text-primary)]'
                  : 'border border-[var(--text-primary)] bg-[var(--surface)]',
              )}
            />
            <span className="truncate">{actorText}</span>
          </span>
          <span className="shrink-0 text-[var(--text-tertiary)]">{formatDayWithWeekday(event.created_at)}</span>
        </div>
        <p className="leading-relaxed text-[var(--text-primary)]">
          {event.summary || t('umedaWork.timeline.hoverNoSummary')}
        </p>
        <div className="mt-2 flex items-center justify-between gap-2 border-t border-[var(--border-default)] pt-1.5 text-[var(--text-tertiary)]">
          <span className="truncate">{row.item.title}</span>
          <span className="shrink-0">{t('umedaWork.timeline.hoverOpenDetail')}</span>
        </div>
      </div>
    );
  }

  const { row, now } = target;
  const finished = isFinishedWork(row.item.status);
  const endAt = finished ? row.end : now;
  const durationDays = Math.max(1, Math.round((endAt - row.start) / DAY) + 1);
  const groupLabel = row.projectTitle ?? t(`umedaWork.kind.${row.item.kind}`);

  return (
    <div
      role="tooltip"
      style={{ left, top }}
      className="pointer-events-none fixed z-50 w-[296px] rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3 text-xs text-[var(--text-primary)] shadow-[shadow:var(--shadow-menu)]"
    >
      <div className="mb-1 flex items-center gap-1.5">
        <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />
        <span className="truncate font-medium" style={{ color }}>{groupLabel}</span>
      </div>
      <p className="font-medium leading-snug text-[var(--text-primary)]">{row.item.title}</p>
      <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[var(--text-secondary)]">
        <span>{t('umedaWork.timeline.hoverStatus', { status: t(`umedaWork.state.${row.item.status}`) })}</span>
        <span>{t('umedaWork.timeline.hoverDuration', { days: durationDays })}</span>
        <span>{t('umedaWork.timeline.hoverStart', { date: formatDay(row.start) })}</span>
        <span>
          {finished
            ? t('umedaWork.timeline.hoverEnd', { date: formatDay(row.end) })
            : t('umedaWork.timeline.hoverUntilToday')}
        </span>
      </div>
      {row.item.progress && (
        <div className="mt-2 space-y-1">
          <div className="flex items-center justify-between text-[var(--text-secondary)]">
            <span>{t('umedaWork.progress')}</span>
            <span>{row.item.progress.percent}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-chip)]">
            <div className="h-full" style={{ width: `${row.item.progress.percent}%`, backgroundColor: color }} />
          </div>
          {row.item.progress.basis && (
            <p className="line-clamp-2 text-[var(--text-tertiary)]">{row.item.progress.basis}</p>
          )}
        </div>
      )}
      <div className="mt-2 flex items-center justify-between border-t border-[var(--border-default)] pt-1.5 text-[var(--text-tertiary)]">
        <span>{t('umedaWork.timeline.hoverRecords', { count: row.events.length })}</span>
        <span>{t('umedaWork.timeline.hoverOpenDetail')}</span>
      </div>
    </div>
  );
}
