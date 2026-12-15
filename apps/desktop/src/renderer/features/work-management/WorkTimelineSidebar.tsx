import { useMemo, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { PROJECT_SLOT_VAR } from './WorkTimelineHoverCard';
import type {
  WorkCalendarCell,
  WorkTimelineActorFilter,
  WorkTimelineProjectOption,
  WorkTimelineStatusFilter,
  WorkTimelineViewMode,
} from './timelineModel';

const STATUS_FILTER_OPTIONS: readonly WorkTimelineStatusFilter[] = ['all', 'active', 'doing', 'blocked', 'done'];
const ACTOR_FILTER_OPTIONS: readonly WorkTimelineActorFilter[] = ['all', 'agent', 'user'];
const GROUPING_OPTIONS: readonly WorkTimelineViewMode[] = ['grouped', 'status'];
// Fixed Sun–Sat reference dates (2026-12-06 is Sunday) for Sunday-first narrow weekday headers (日 一 二 三 四 五 六).
const WEEKDAY_SAMPLES = [6, 7, 8, 9, 10, 11, 12].map(day => new Date(2026, 11, day, 12, 0, 0));

export interface WorkTimelineSidebarProps {
  year: number;
  month: number;
  cells: (WorkCalendarCell | null)[];
  focusedDateKey: string | null;
  hoveredDateKey: string | null;
  projects: WorkTimelineProjectOption[];
  selectedProjectIds: ReadonlySet<string>;
  statusFilter: WorkTimelineStatusFilter;
  actorFilter: WorkTimelineActorFilter;
  showGrouping?: boolean;
  viewMode: WorkTimelineViewMode;
  width?: number;
  resizeHandle?: ReactNode;
  overlay?: boolean;
  onClose?(): void;
  onShiftMonth(delta: number): void;
  onJumpToday(): void;
  onSelectDate(dateKey: string): void;
  onToggleProject(projectId: string): void;
  onClearProjects(): void;
  onStatusFilterChange(status: WorkTimelineStatusFilter): void;
  onActorFilterChange(actor: WorkTimelineActorFilter): void;
  onViewModeChange(mode: WorkTimelineViewMode): void;
}

export function WorkTimelineSidebar({
  year,
  month,
  cells,
  focusedDateKey,
  hoveredDateKey,
  projects,
  selectedProjectIds,
  statusFilter,
  actorFilter,
  showGrouping = false,
  viewMode,
  width,
  resizeHandle,
  overlay = false,
  onClose,
  onShiftMonth,
  onJumpToday,
  onSelectDate,
  onToggleProject,
  onClearProjects,
  onStatusFilterChange,
  onActorFilterChange,
  onViewModeChange,
}: WorkTimelineSidebarProps) {
  const { t, i18n } = useTranslation();

  const monthTitle = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { year: 'numeric', month: 'short' }).format(new Date(year, month, 1)),
    [i18n.language, year, month],
  );
  const weekdayHeaders = useMemo(() => {
    const fmt = new Intl.DateTimeFormat(i18n.language, { weekday: 'narrow' });
    return WEEKDAY_SAMPLES.map((date, idx) => ({ label: fmt.format(date), weekend: idx === 0 || idx === 6 }));
  }, [i18n.language]);

  return (
    <aside
      aria-label={t('umedaWork.timeline.sidebarLabel')}
      style={width !== undefined ? { width } : undefined}
      className={cn(
        'relative flex shrink-0 flex-col gap-4 border-[var(--border-default)] p-4',
        width === undefined && (overlay ? 'w-full' : 'w-[236px]'),
        overlay
          ? 'rounded-xl border bg-[var(--surface-elevated)] shadow-[shadow:var(--shadow-menu)]'
          : 'border-r bg-[var(--surface-elevated-soft)]',
      )}
    >
      {resizeHandle}
      {overlay && onClose && (
        <div className="flex items-center justify-between border-b border-[var(--border-default)] pb-2">
          <span className="text-12 font-semibold text-[var(--text-primary)]">{t('umedaWork.timeline.sidebarLabel')}</span>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('umedaWork.timeline.collapseSidebar')}
            className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Sunday-first mini-calendar with pixel-aligned date rows and independent dot slot */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-1">
          <span className="text-13 font-semibold tabular-nums text-[var(--text-primary)]">{monthTitle}</span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onShiftMonth(-1)}
              aria-label={t('umedaWork.timeline.prevMonth')}
              className="flex h-6 w-6 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
            >
              <ChevronLeft size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onJumpToday}
              className="h-6 rounded-lg bg-[var(--surface-chip)] px-2 text-11 font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
            >
              {t('umedaWork.timeline.today')}
            </button>
            <button
              type="button"
              onClick={() => onShiftMonth(1)}
              aria-label={t('umedaWork.timeline.nextMonth')}
              className="flex h-6 w-6 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
            >
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-7 text-center">
          {weekdayHeaders.map((item, idx) => (
            <span
              key={idx}
              className={cn(
                'py-0.5 text-11 font-normal',
                item.weekend ? 'text-[var(--text-tertiary)]' : 'text-[var(--text-secondary)]',
              )}
            >
              {item.label}
            </span>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-y-0.5" role="grid" aria-label={t('umedaWork.timeline.calendarLabel')}>
          {cells.map((cell, idx) => {
            if (!cell) return <span key={`pad-${idx}`} aria-hidden="true" className="h-[34px]" />;
            const isFocused = focusedDateKey === cell.dateKey;
            const isHovered = hoveredDateKey === cell.dateKey;
            return (
              <button
                key={cell.dateKey}
                type="button"
                data-calendar-date={cell.dateKey}
                onClick={() => onSelectDate(cell.dateKey)}
                aria-pressed={isFocused}
                aria-label={t('umedaWork.timeline.calendarDayLabel', {
                  date: new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric', weekday: 'short' }).format(new Date(cell.at)),
                  count: cell.eventCount,
                })}
                className="flex h-[34px] flex-col items-center justify-start rounded-lg pt-0.5 transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
              >
                <span
                  className={cn(
                    'flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-11 leading-none tabular-nums',
                    cell.isToday
                      ? 'border border-[var(--accent-emphasis)] bg-[var(--surface-chip)] font-semibold text-[var(--accent-emphasis)]'
                      : isFocused
                        ? 'bg-[var(--surface-chip)] font-semibold text-[var(--text-primary)]'
                        : cell.isWeekend
                          ? 'font-normal text-[var(--text-tertiary)]'
                          : 'font-normal text-[var(--text-primary)]',
                    !cell.isToday && !isFocused && isHovered && 'ring-1 ring-inset ring-[var(--text-secondary)]',
                  )}
                >
                  {cell.day}
                </span>
                <span aria-hidden="true" className="mt-0.5 flex h-1.5 shrink-0 items-center justify-center gap-0.5">
                  {cell.projectSlots.map((slot, slotIdx) => (
                    <span
                      key={slotIdx}
                      className="h-1 w-1 rounded-full"
                      style={{ backgroundColor: PROJECT_SLOT_VAR[slot] }}
                    />
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Project color family legend acting directly as a multi-select filter */}
      {projects.length > 0 && (
        <div className="space-y-2 border-t border-[var(--border-default)] pt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-12 font-semibold text-[var(--text-primary)]">{t('umedaWork.timeline.projectColors')}</span>
            {selectedProjectIds.size > 0 && (
              <button
                type="button"
                onClick={onClearProjects}
                className="text-11 text-[var(--text-secondary)] hover:underline focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
              >
                {t('umedaWork.timeline.filterAll')}
              </button>
            )}
          </div>
          <ul className="space-y-1.5" aria-label={t('umedaWork.timeline.projectColors')}>
            {projects.map(project => {
              const selected = selectedProjectIds.has(project.id);
              const active = selectedProjectIds.size === 0 || selected;
              const color = PROJECT_SLOT_VAR[project.slot];
              return (
                <li key={project.id}>
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onToggleProject(project.id)}
                    className={cn(
                      'flex min-h-8 w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1 text-left text-12 transition-colors focus-visible:outline focus-visible:outline-[var(--focus-ring)]',
                      selected
                        ? 'border-[var(--accent-emphasis)] bg-[var(--surface-elevated)] font-medium'
                        : 'border-[var(--border-default)] bg-[var(--surface-elevated)] hover:bg-[var(--surface-hover)]',
                      !active && 'opacity-50',
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-[2px]" style={{ backgroundColor: color }} />
                      <span className="truncate text-[var(--text-primary)]">{project.title}</span>
                    </span>
                    <span className="min-w-[2.5ch] shrink-0 text-right font-mono text-12 tabular-nums text-[var(--text-secondary)]">
                      {project.progress !== null ? `${project.progress}%` : project.taskCount > 0 ? `${project.taskCount}` : ''}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Grouping, status, and actor filters */}
      <div className="space-y-2 border-t border-[var(--border-default)] pt-3">
        {showGrouping && (
          <>
            <span className="block text-12 font-semibold text-[var(--text-primary)]">{t('umedaWork.timeline.viewModeLabel')}</span>
            <div className="flex flex-wrap gap-1.5 pb-1" role="group" aria-label={t('umedaWork.timeline.viewModeLabel')}>
              {GROUPING_OPTIONS.map(option => {
                const active = viewMode === option;
                return (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onViewModeChange(option)}
                    className={cn(
                      'min-h-7 rounded-full px-2.5 py-1 text-12 transition-colors focus-visible:outline focus-visible:outline-[var(--focus-ring)]',
                      active
                        ? 'bg-[var(--surface-chip)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]',
                    )}
                  >
                    {t(`umedaWork.timeline.viewMode.${option}`)}
                  </button>
                );
              })}
            </div>
          </>
        )}
        <span className="block text-12 font-semibold text-[var(--text-primary)]">{t('umedaWork.timeline.filterStatus')}</span>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('umedaWork.timeline.filterStatus')}>
          {STATUS_FILTER_OPTIONS.map(option => {
            const active = statusFilter === option;
            return (
              <button
                key={option}
                type="button"
                aria-pressed={active}
                onClick={() => onStatusFilterChange(option)}
                className={cn(
                  'min-h-7 rounded-full px-2.5 py-1 text-12 transition-colors focus-visible:outline focus-visible:outline-[var(--focus-ring)]',
                  active
                    ? 'bg-[var(--text-primary)] font-medium text-[var(--surface)]'
                    : 'bg-[var(--surface-elevated)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]',
                )}
              >
                {option === 'all'
                  ? t('umedaWork.timeline.filterAll')
                  : option === 'active'
                    ? t('umedaWork.timeline.filterActive')
                    : t(`umedaWork.state.${option}`)}
              </button>
            );
          })}
        </div>

        <span className="block pt-1 text-12 font-semibold text-[var(--text-primary)]">{t('umedaWork.timeline.filterActor')}</span>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('umedaWork.timeline.filterActor')}>
          {ACTOR_FILTER_OPTIONS.map(option => {
            const active = actorFilter === option;
            return (
              <button
                key={option}
                type="button"
                aria-pressed={active}
                onClick={() => onActorFilterChange(option)}
                className={cn(
                  'min-h-7 rounded-full px-2.5 py-1 text-12 transition-colors focus-visible:outline focus-visible:outline-[var(--focus-ring)]',
                  active
                    ? 'bg-[var(--surface-chip)] font-medium text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]',
                )}
              >
                {t(`umedaWork.timeline.actor.${option}`)}
              </button>
            );
          })}
        </div>
      </div>
    </aside>
  );
}
