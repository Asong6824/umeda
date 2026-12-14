import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { Calendar, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, HelpCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { WorkItemKind, WorkTimeline as WorkTimelineData, WorkTimelineEvent } from '@cindy/maker-shared/work-management';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Spinner } from '@/components/ui/spinner';
import { useHorizontalResize } from '@/hooks/useHorizontalResize';
import { cn } from '@/lib/utils';
import { requestWork, sameWorkOwner, useWorkOwner } from './client';
import { WorkResizeHandle } from './WorkResizeHandle';
import {
  WORK_TIMELINE_SCALES,
  buildWorkCalendarMonth,
  buildWorkTimeline,
  isFinishedWork,
  workTimelineDateKey,
  workTimelinePosition,
  workTimelineSince,
  type WorkTimelineActorFilter,
  type WorkTimelineLayout,
  type WorkTimelineRow,
  type WorkTimelineScale,
  type WorkTimelineStatusFilter,
  type WorkTimelineViewMode,
} from './timelineModel';
import { PROJECT_SLOT_VAR, WorkTimelineHoverCard, type WorkTimelineHoverTarget } from './WorkTimelineHoverCard';
import { WorkTimelineSidebar } from './WorkTimelineSidebar';

const DAY = 86_400_000;
const EMPTY: WorkTimelineData = { items: [], events: [], truncated: false };
// Solid dot carries a surface-coloured edge so it stays readable on top of any project bar.
const DOT_CLASS = {
  user: 'border border-[var(--text-primary)] bg-[var(--surface)]',
  agent: 'border border-[var(--surface)] bg-[var(--text-primary)]',
} as const;
const AXIS_RESERVE: Record<'month' | 'year', number> = { month: 88, year: 48 };
// Per-day pixel density decoupled from the host fetch window.
const PX_PER_DAY: Record<WorkTimelineScale, number> = { day: 44, week: 22, month: 6 };
const MAX_TRACK_WIDTH = 7200;
const DRAG_THRESHOLD = 4;
const LABEL_DEFAULT_WIDTH = 208;
const LABEL_MIN_WIDTH = 140;
const LABEL_MAX_WIDTH = 440;
const SIDEBAR_DEFAULT_WIDTH = 256;
const SIDEBAR_MIN_WIDTH = 216;
const SIDEBAR_MAX_WIDTH = 400;
// Only dock the calendar rail inline when the timeline section itself is wide (external displays).
// On 14" laptops the rail opens as a floating left drawer so the track never gets squeezed into 3 columns.
const WIDE_DOCK_THRESHOLD = 1180;

function barStyleFor(row: WorkTimelineRow, isChildTask: boolean): { className: string; style: CSSProperties } {
  const baseColor = PROJECT_SLOT_VAR[row.slot];
  const color = isChildTask ? `color-mix(in srgb, ${baseColor} 78%, var(--surface))` : baseColor;
  const softFill = `color-mix(in srgb, ${baseColor} 14%, transparent)`;
  const heightClass = isChildTask ? 'h-2' : 'h-2.5';

  if (row.sameDayFinished && row.item.status !== 'cancelled') {
    return {
      className: 'h-2.5 w-2.5 -translate-x-1/2 rotate-45',
      style: { backgroundColor: color },
    };
  }
  switch (row.item.status) {
    case 'todo':
      return {
        className: cn(heightClass, 'min-w-[6px] border'),
        style: { borderColor: color, backgroundColor: softFill },
      };
    case 'doing':
      return {
        className: cn(heightClass, 'min-w-[6px]'),
        style: { backgroundColor: color },
      };
    case 'done':
      return {
        className: cn(heightClass, 'min-w-[6px]'),
        style: { backgroundColor: baseColor },
      };
    case 'blocked':
      return {
        className: cn(heightClass, 'min-w-[6px] border border-dashed'),
        style: { borderColor: color, backgroundColor: softFill },
      };
    case 'cancelled':
      return {
        className: 'h-px min-w-[6px] opacity-70',
        style: { backgroundColor: 'var(--work-project-neutral)' },
      };
  }
}

function TimelineRow({
  row,
  layout,
  labelStyle,
  indent,
  isProjectHeader,
  selected,
  onSelect,
  onToggleCollapse,
  onHoverRow,
  onHoverEvent,
  onHoverLeave,
}: {
  row: WorkTimelineRow;
  layout: WorkTimelineLayout;
  labelStyle: CSSProperties;
  indent: boolean;
  isProjectHeader: boolean;
  selected: boolean;
  onSelect(id: string): void;
  onToggleCollapse?(projectId: string): void;
  onHoverRow(row: WorkTimelineRow, event: ReactMouseEvent): void;
  onHoverEvent(row: WorkTimelineRow, record: WorkTimelineEvent, event: ReactMouseEvent): void;
  onHoverLeave(): void;
}) {
  const { t, i18n } = useTranslation();
  const format = (at: number) => new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric' }).format(new Date(at));
  const left = workTimelinePosition(layout, row.start);
  const right = workTimelinePosition(layout, row.end);
  const status = t(`umedaWork.state.${row.item.status}`);
  const color = PROJECT_SLOT_VAR[row.slot];
  const bar = barStyleFor(row, indent);
  const visibleEvents = row.events.filter(event => event.created_at >= layout.start && event.created_at <= layout.end);

  return (
    <div
      className={cn(
        'group relative flex items-center',
        isProjectHeader ? 'min-h-11' : 'min-h-10',
        selected ? 'bg-[var(--surface-chip)]' : 'hover:bg-[var(--surface-hover)]',
      )}
    >
      {/* Sticky left title cell with project color-family rail; always keeps opaque --surface base so translucent
          --surface-chip / --surface-hover overlays never let scrolled bars or dots bleed through underneath. */}
      <div
        style={labelStyle}
        className={cn(
          'sticky left-0 z-20 flex shrink-0 self-stretch items-center border-r border-[var(--border-default)]/60 bg-[var(--surface)] py-1 pr-3',
          indent ? 'pl-6' : 'pl-2',
          selected
            ? '[background-image:linear-gradient(var(--surface-chip),var(--surface-chip))]'
            : 'group-hover:[background-image:linear-gradient(var(--surface-hover),var(--surface-hover))]',
        )}
      >
        {isProjectHeader && onToggleCollapse && (
          <button
            type="button"
            onClick={event => { event.stopPropagation(); onToggleCollapse(row.item.id); }}
            aria-label={t(row.collapsed ? 'umedaWork.timeline.expandProject' : 'umedaWork.timeline.collapseProject', { title: row.item.title })}
            aria-expanded={!row.collapsed}
            className="mr-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--surface-chip)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
          >
            {row.collapsed ? <ChevronRight size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
          </button>
        )}
        <span
          aria-hidden="true"
          className={cn('mr-2 shrink-0', isProjectHeader ? 'h-5 w-1' : 'h-1.5 w-1.5 rounded-full')}
          style={{ backgroundColor: color }}
        />
        <button
          type="button"
          onClick={() => onSelect(row.item.id)}
          onMouseMove={event => onHoverRow(row, event)}
          onMouseLeave={onHoverLeave}
          aria-current={selected ? 'true' : undefined}
          aria-label={t('umedaWork.timeline.rowLabel', {
            title: row.item.title,
            status,
            start: format(row.item.created_at),
            end: isFinishedWork(row.item.status) ? format(row.end) : t('umedaWork.timeline.today'),
          })}
          className="min-w-0 flex-1 text-left focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
        >
          <span className={cn('block truncate text-sm text-[var(--text-primary)]', isProjectHeader && 'font-medium')}>
            {row.item.title}
          </span>
          <span className="block truncate text-xs text-[var(--text-tertiary)]">
            {status}
            {row.item.progress ? ` · ${row.item.progress.percent}%` : ''}
            {isProjectHeader && row.childCount ? ` · ${t('umedaWork.timeline.taskCount', { count: row.childCount })}` : ''}
          </span>
        </button>
      </div>

      {/* Track area: project-colored status bar + progress record dots */}
      <div
        role="presentation"
        onClick={() => onSelect(row.item.id)}
        className="relative h-8 min-w-0 flex-1 cursor-pointer"
      >
        {row.barVisible && (
          <span
            onMouseMove={event => onHoverRow(row, event)}
            onMouseLeave={onHoverLeave}
            className={cn('absolute top-1/2 -translate-y-1/2', bar.className)}
            style={
              row.sameDayFinished && row.item.status !== 'cancelled'
                ? { left: `${right * 100}%`, ...bar.style }
                : { left: `${left * 100}%`, width: `${Math.max(0, right - left) * 100}%`, ...bar.style }
            }
          />
        )}
        {visibleEvents.map(record => (
          <span
            key={record.sequence}
            data-timeline-dot={record.sequence}
            onMouseMove={event => { event.stopPropagation(); onHoverEvent(row, record, event); }}
            onMouseLeave={onHoverLeave}
            className={cn(
              'absolute top-1/2 z-10 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full transition-transform hover:scale-125',
              DOT_CLASS[record.actor],
            )}
            style={{ left: `${workTimelinePosition(layout, record.created_at) * 100}%` }}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * Dual-row sticky date axis living outside the horizontal scroller so it stays pinned vertically
 * while translating in lockstep with `scroller.scrollLeft`.
 * Weekly gridlines sit on Monday's LEFT edge (`border-l`) so labels align cleanly to the right of their line.
 */
function TimelineAxis({
  layout,
  scroller,
  width,
  labelWidth,
  focusedDateKey,
  onHoverDate,
}: {
  layout: WorkTimelineLayout;
  scroller: RefObject<HTMLDivElement | null>;
  width: number;
  labelWidth: number;
  focusedDateKey: string | null;
  onHoverDate(dateKey: string | null): void;
}) {
  const { t, i18n } = useTranslation();
  const axis = useRef<HTMLDivElement>(null);
  const [axisWidth, setAxisWidth] = useState(0);

  useLayoutEffect(() => {
    const node = axis.current;
    if (!node) return;
    const measure = () => setAxisWidth(node.clientWidth);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(node);
    return () => observer?.disconnect();
  }, [layout, width]);

  useEffect(() => {
    const node = scroller.current;
    const target = axis.current;
    if (!node || !target) return;
    const sync = () => {
      target.style.transform = `translateX(${-node.scrollLeft}px)`;
      target.style.setProperty('--axis-scroll', `${node.scrollLeft}px`);
    };
    node.addEventListener('scroll', sync, { passive: true });
    sync();
    return () => node.removeEventListener('scroll', sync);
  }, [scroller, layout, width]);

  const monthFmt = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { year: 'numeric', month: 'short' }),
    [i18n.language],
  );
  const weekdayFmt = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { weekday: 'short' }),
    [i18n.language],
  );
  const narrowWeekdayFmt = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { weekday: 'narrow' }),
    [i18n.language],
  );

  const birdLabels = useMemo(() => {
    if (layout.scale !== 'month' || !axisWidth) return [];
    const style = layout.tickStyle === 'year' ? 'year' : 'month';
    const reserve = AXIS_RESERVE[style];
    const taken: number[] = [];
    const kept: { at: number; major: boolean; hang: boolean }[] = [];
    for (const tick of layout.ticks) {
      const x = workTimelinePosition(layout, tick.at) * axisWidth;
      const hang = x > axisWidth - reserve;
      const start = hang ? x - reserve : x;
      if (start < 0 || start + reserve > axisWidth || taken.some(other => start < other + reserve && other < start + reserve)) continue;
      taken.push(start);
      kept.push({ at: tick.at, major: tick.major, hang });
    }
    return kept.sort((a, b) => a.at - b.at);
  }, [layout, axisWidth]);

  const trackMinWidth = Math.max(0, width - labelWidth);

  if (layout.scale === 'month') {
    const tickLabel = (at: number) =>
      new Intl.DateTimeFormat(i18n.language, layout.tickStyle === 'year' ? { year: 'numeric' } : { month: 'short', year: 'numeric' }).format(new Date(at));
    return (
      <div className="min-w-0 flex-1 overflow-hidden">
        <div ref={axis} className="relative h-6 w-full" style={{ minWidth: trackMinWidth }}>
          {birdLabels.map(({ at, major, hang }) => (
            <span
              key={at}
              className={cn('absolute top-0.5 whitespace-nowrap text-xs', major ? 'text-[var(--text-secondary)]' : 'text-[var(--text-tertiary)]')}
              style={hang ? { right: `${100 - workTimelinePosition(layout, at) * 100}%` } : { left: `${workTimelinePosition(layout, at) * 100}%` }}
            >
              {tickLabel(at)}
            </span>
          ))}
        </div>
      </div>
    );
  }

  const totalDays = Math.max(1, layout.days.length);
  const showEveryDay = layout.scale === 'day';
  const todayIndex = layout.days.findIndex(day => day.isToday);

  return (
    <div className="min-w-0 flex-1 overflow-hidden" onMouseLeave={() => onHoverDate(null)}>
      <div ref={axis} className="w-full" style={{ minWidth: trackMinWidth }}>
        {/* Row 1: Year-Month spans with viewport-clamped labels so partial months never clip */}
        <div className="flex h-5 items-center border-b border-[var(--border-default)]/50 text-xs font-medium text-[var(--text-secondary)]">
          {layout.monthSpans.map((span, spanIdx) => {
            const effectiveWidth = axisWidth || trackMinWidth;
            const spanLeftPx = (span.startIndex / totalDays) * effectiveWidth;
            const spanWidthPx = (span.count / totalDays) * effectiveWidth;
            const maxShiftPx = Math.max(0, Math.round(spanWidthPx - 88));
            return (
              <div
                key={span.key}
                className={cn('overflow-hidden px-1.5', spanIdx > 0 && 'border-l border-[var(--border-default)]/60')}
                style={{ width: `${(span.count / totalDays) * 100}%` }}
              >
                <span
                  className="inline-block whitespace-nowrap"
                  style={{
                    transform: `translateX(clamp(0px, calc(var(--axis-scroll, 0px) - ${Math.round(spanLeftPx)}px), ${maxShiftPx}px))`,
                  }}
                >
                  {monthFmt.format(new Date(span.year, span.month, 1))}
                </span>
              </div>
            );
          })}
        </div>
        {showEveryDay ? (
          /* Day scale: every column shows date + short weekday (e.g. 12 周六, 13 周日, 今天 周一) */
          <div className="relative flex h-9 items-stretch">
            {layout.days.map((day, index) => {
              const isFocused = focusedDateKey === day.dateKey;
              return (
                <div
                  key={day.dateKey}
                  data-axis-date={day.dateKey}
                  onMouseEnter={() => onHoverDate(day.dateKey)}
                  className={cn(
                    'relative flex shrink-0 flex-col items-center justify-center text-xs leading-tight',
                    index > 0 && (day.isMonday
                      ? 'border-l border-[var(--border-default)]/70'
                      : 'border-l border-[var(--border-default)]/30'),
                    day.isToday
                      ? 'z-10 bg-[var(--surface-chip)] font-medium text-[var(--text-primary)]'
                      : isFocused
                        ? 'bg-[var(--surface-hover)] font-medium text-[var(--text-primary)]'
                        : day.isWeekend
                          ? 'bg-[var(--surface-elevated-soft)]/70 text-[var(--text-tertiary)]'
                          : 'text-[var(--text-secondary)]',
                  )}
                  style={{ width: `${(1 / totalDays) * 100}%` }}
                >
                  <span className="whitespace-nowrap">{day.isToday ? t('umedaWork.timeline.today') : day.day}</span>
                  <span className="whitespace-nowrap text-xs text-[var(--text-tertiary)]">
                    {weekdayFmt.format(new Date(day.at))}
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          /* Week scale: top sub-row shows Monday / Today dates (no repetitive "周一"); bottom sub-row shows every day 一..日 directly over its column */
          <>
            <div className="relative flex h-5 items-stretch">
              {layout.days.map((day, index) => {
                const nearToday = !day.isToday && todayIndex >= 0 && Math.abs(index - todayIndex) <= 2;
                const showDate = day.isToday || (day.isMonday && !nearToday);
                const isFocused = focusedDateKey === day.dateKey;
                return (
                  <div
                    key={day.dateKey}
                    onMouseEnter={() => onHoverDate(day.dateKey)}
                    className={cn(
                      'relative flex shrink-0 items-center pl-1 text-xs leading-none',
                      index > 0 && day.isMonday && 'border-l border-[var(--border-default)]/70',
                      day.isToday
                        ? 'z-10 bg-[var(--surface-chip)] font-medium text-[var(--text-primary)]'
                        : isFocused
                          ? 'bg-[var(--surface-hover)] font-medium text-[var(--text-primary)]'
                          : day.isWeekend
                            ? 'bg-[var(--surface-elevated-soft)]/70 text-[var(--text-tertiary)]'
                            : 'text-[var(--text-secondary)]',
                    )}
                    style={{ width: `${(1 / totalDays) * 100}%` }}
                  >
                    {showDate && (
                      <span className="whitespace-nowrap">
                        {day.isToday ? t('umedaWork.timeline.today') : day.day}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="relative flex h-5 items-stretch">
              {layout.days.map((day, index) => {
                const isFocused = focusedDateKey === day.dateKey;
                return (
                  <div
                    key={day.dateKey}
                    data-axis-date={day.dateKey}
                    onMouseEnter={() => onHoverDate(day.dateKey)}
                    className={cn(
                      'relative flex shrink-0 items-center justify-center text-xs leading-none',
                      index > 0 && day.isMonday && 'border-l border-[var(--border-default)]/70',
                      day.isToday
                        ? 'z-10 bg-[var(--surface-chip)] font-medium text-[var(--text-primary)]'
                        : isFocused
                          ? 'bg-[var(--surface-hover)] font-medium text-[var(--text-primary)]'
                          : day.isWeekend
                            ? 'bg-[var(--surface-elevated-soft)]/70 text-[var(--text-tertiary)]'
                            : 'text-[var(--text-tertiary)]',
                    )}
                    style={{ width: `${(1 / totalDays) * 100}%` }}
                  >
                    {narrowWeekdayFmt.format(new Date(day.at))}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** Neutral-ink legend popover explaining shape-based status cues without conflicting with project hues. */
function TimelineLegendPopover({ open, onClose }: { open: boolean; onClose(): void }) {
  const { t } = useTranslation();
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-label={t('umedaWork.timeline.legend')}
      className="absolute right-0 top-10 z-40 w-72 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3 text-xs text-[var(--text-secondary)] shadow-[shadow:var(--shadow-menu)]"
      onMouseLeave={onClose}
    >
      <p className="mb-2 font-medium text-[var(--text-primary)]">{t('umedaWork.timeline.legend')}</p>
      <ul className="space-y-1.5">
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className="h-2 w-4 shrink-0 border border-[var(--text-secondary)]" />
          {t('umedaWork.state.todo')}
        </li>
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className="h-2 w-4 shrink-0 bg-[var(--text-secondary)]" />
          {t('umedaWork.state.doing')}
        </li>
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className="mx-1 h-2 w-2 shrink-0 rotate-45 bg-[var(--text-primary)]" />
          {t('umedaWork.state.done')}
        </li>
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className="h-2 w-4 shrink-0 border border-dashed border-[var(--text-secondary)]" />
          {t('umedaWork.state.blocked')}
        </li>
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className="h-px w-4 shrink-0 bg-[var(--text-tertiary)]" />
          {t('umedaWork.state.cancelled')}
        </li>
        <li className="flex items-center gap-2 border-t border-[var(--border-default)]/60 pt-1.5">
          <span aria-hidden="true" className={cn('mx-1 h-1.5 w-1.5 shrink-0 rounded-full', DOT_CLASS.user)} />
          {t('umedaWork.timeline.dotYou')}
        </li>
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className={cn('mx-1 h-1.5 w-1.5 shrink-0 rounded-full', DOT_CLASS.agent)} />
          {t('umedaWork.timeline.dotAgent')}
        </li>
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className="mx-1.5 h-3 w-px shrink-0 bg-[var(--text-tertiary)]" />
          {t('umedaWork.timeline.today')}
        </li>
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className="mx-0.5 h-2.5 w-3 shrink-0 border border-[var(--border-default)] bg-[var(--surface-elevated-soft)]" />
          {t('umedaWork.timeline.weekend')}
        </li>
      </ul>
      <p className="mt-2 border-t border-[var(--border-default)]/60 pt-1.5 text-[var(--text-tertiary)]">
        {t('umedaWork.timeline.legendColorNote')}
      </p>
    </div>
  );
}

/**
 * Actual activity on a calendar axis (Scheme B, tuned for 14" laptops and wide displays):
 * - Extends naturally into future weeks/months past today while open bars end honestly at today.
 * - Calendar & filter rail docks inline on wide displays and opens as a floating left drawer on 14" screens.
 * - Hue encodes project family (deterministic shared palette); shape encodes status.
 */
export function WorkTimeline({
  kind,
  query,
  version,
  selectedId,
  leadingToolbarTarget,
  toolbarTarget,
  onSelect,
}: {
  kind: WorkItemKind;
  query: string;
  version: number;
  selectedId: string | null;
  leadingToolbarTarget?: HTMLElement | null;
  toolbarTarget?: HTMLElement | null;
  onSelect(id: string): void;
}) {
  const { t, i18n } = useTranslation();
  const owner = useWorkOwner();
  const currentOwner = useRef(owner);
  currentOwner.current = owner;

  const initialDate = useMemo(() => new Date(), []);
  const containerRef = useRef<HTMLElement>(null);
  const trackPaneRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [trackPaneWidth, setTrackPaneWidth] = useState(0);
  const isWideDock = containerWidth >= WIDE_DOCK_THRESHOLD;
  const [sidebarOpen, setSidebarOpen] = useState<boolean | null>(null);
  const [legendOpen, setLegendOpen] = useState(false);
  const [scale, setScale] = useState<WorkTimelineScale>('week');
  const [viewMode, setViewMode] = useState<WorkTimelineViewMode>('grouped');
  const [statusFilter, setStatusFilter] = useState<WorkTimelineStatusFilter>('all');
  const [actorFilter, setActorFilter] = useState<WorkTimelineActorFilter>('all');
  const [selectedProjectIds, setSelectedProjectIds] = useState<Set<string>>(() => new Set());
  const [collapsedProjectIds, setCollapsedProjectIds] = useState<Set<string>>(() => new Set());
  const [calYear, setCalYear] = useState(() => initialDate.getFullYear());
  const [calMonth, setCalMonth] = useState(() => initialDate.getMonth());
  const [focusedDateKey, setFocusedDateKey] = useState<string | null>(null);
  const [hoveredDateKey, setHoveredDateKey] = useState<string | null>(null);
  const [hoverTarget, setHoverTarget] = useState<WorkTimelineHoverTarget | null>(null);

  const [loaded, setLoaded] = useState<{ data: WorkTimelineData; now: number; since: number } | null>(null);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);

  const scroller = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; left: number; moved: boolean; rows: boolean } | null>(null);
  const suppressClick = useRef(false);
  const hadRowsRef = useRef(false);
  const lastScrollDayTrackWidthRef = useRef(0);

  // Measure timeline section & track pane widths so wide dock threshold and resize bounds stay accurate.
  useLayoutEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const update = () => setContainerWidth(node.clientWidth);
    update();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(node);
    return () => observer?.disconnect();
  }, []);

  const maxSidebarWidth = containerWidth > 0
    ? Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, isWideDock ? containerWidth - 360 : containerWidth - 48))
    : SIDEBAR_MAX_WIDTH;
  const sidebarResize = useHorizontalResize({
    storageKey: 'umeda.work.timelineSidebarWidth',
    defaultWidth: SIDEBAR_DEFAULT_WIDTH,
    minWidth: SIDEBAR_MIN_WIDTH,
    maxWidth: maxSidebarWidth,
  });

  const maxLabelWidth = trackPaneWidth > 0
    ? Math.min(LABEL_MAX_WIDTH, Math.max(LABEL_MIN_WIDTH, Math.floor(trackPaneWidth * 0.55)))
    : LABEL_MAX_WIDTH;
  const labelResize = useHorizontalResize({
    storageKey: 'umeda.work.timelineLabelWidth',
    defaultWidth: LABEL_DEFAULT_WIDTH,
    minWidth: LABEL_MIN_WIDTH,
    maxWidth: maxLabelWidth,
  });
  const labelWidth = labelResize.width;
  const labelStyle = useMemo<CSSProperties>(() => ({ width: labelWidth }), [labelWidth]);

  const requestedSince = useMemo(
    () => workTimelineSince(scale, Date.now(), calYear, calMonth),
    [scale, calYear, calMonth],
  );

  useEffect(() => {
    let live = true;
    const now = Date.now();
    const since = workTimelineSince(scale, now, calYear, calMonth);
    void requestWork({ operation: 'timeline', since }, owner)
      .then(result => {
        if (!live || !sameWorkOwner(owner, currentOwner.current)) return;
        setLoaded({ data: result.timeline ?? EMPTY, now, since });
        setError(false);
      })
      .catch(() => {
        if (live && sameWorkOwner(owner, currentOwner.current)) setError(true);
      });
    return () => { live = false; };
  }, [requestedSince, version, reload, owner.dataOwnerId, owner.ownerGeneration, scale, calYear, calMonth]);

  useEffect(() => {
    const clear = () => { setHoverTarget(null); setLegendOpen(false); };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setLegendOpen(false);
        if (!isWideDock) setSidebarOpen(false);
      }
    };
    window.addEventListener('blur', clear);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('blur', clear);
      window.removeEventListener('keydown', onKey);
    };
  }, [isWideDock]);

  const layout = useMemo(
    () =>
      loaded
        ? buildWorkTimeline({
            timeline: loaded.data,
            kind,
            query,
            scale,
            now: loaded.now,
            since: loaded.since,
            anchorYear: calYear,
            anchorMonth: calMonth,
            statusFilter,
            actorFilter,
            selectedProjectIds,
            collapsedProjectIds,
            viewMode,
          })
        : null,
    [loaded, kind, query, scale, calYear, calMonth, statusFilter, actorFilter, selectedProjectIds, collapsedProjectIds, viewMode],
  );

  const calendarCells = useMemo(
    () =>
      buildWorkCalendarMonth({
        year: calYear,
        month: calMonth,
        now: loaded?.now ?? Date.now(),
        timeline: loaded?.data ?? EMPTY,
        selectedProjectIds,
      }),
    [calYear, calMonth, loaded, selectedProjectIds],
  );

  const dayTrackWidth = useMemo(() => {
    if (!layout) return 0;
    const spanDays = Math.max(1, (layout.end - layout.start) / DAY);
    return Math.min(MAX_TRACK_WIDTH, Math.round(spanDays * PX_PER_DAY[layout.scale]));
  }, [layout]);
  const trackWidth = layout ? labelWidth + dayTrackWidth : 0;

  useLayoutEffect(() => {
    const node = trackPaneRef.current;
    if (!node) return;
    const update = () => setTrackPaneWidth(node.clientWidth);
    update();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(node);
    return () => observer?.disconnect();
  }, [Boolean(layout)]);

  const scrollToTimestamp = useCallback((node: HTMLDivElement, currentLayout: WorkTimelineLayout, targetAt: number, viewportFraction: number) => {
    const dayTrack = Math.max(0, node.scrollWidth - labelWidth);
    const visibleTrackWidth = Math.max(0, node.clientWidth - labelWidth);
    const offset = workTimelinePosition(currentLayout, targetAt) * dayTrack;
    const maxScroll = Math.max(0, node.scrollWidth - node.clientWidth);
    node.scrollLeft = Math.max(0, Math.min(maxScroll, offset - visibleTrackWidth * viewportFraction));
  }, [labelWidth]);

  const hasRows = (layout?.rowCount ?? 0) > 0;
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node || !layout || !hasRows) {
      hadRowsRef.current = hasRows;
      return;
    }
    if (focusedDateKey) {
      const targetDay = layout.days.find(day => day.dateKey === focusedDateKey);
      if (targetDay) {
        scrollToTimestamp(node, layout, targetDay.at + DAY / 2, 0.5);
        hadRowsRef.current = true;
        lastScrollDayTrackWidthRef.current = dayTrackWidth;
        return;
      }
    }
    if (!hadRowsRef.current || lastScrollDayTrackWidthRef.current !== dayTrackWidth) {
      // Position Today at ~78% across the visible track so recent weeks sit left and ~1–2 future weeks breathe right.
      scrollToTimestamp(node, layout, layout.now, 0.78);
    }
    hadRowsRef.current = true;
    lastScrollDayTrackWidthRef.current = dayTrackWidth;
  }, [dayTrackWidth, hasRows, focusedDateKey, layout, scrollToTimestamp]);

  const pan = {
    onPointerDown(event: ReactPointerEvent<HTMLElement>) {
      suppressClick.current = false;
      const node = scroller.current;
      if (event.button !== 0 || !node || event.target === node) return;
      drag.current = { x: event.clientX, left: node.scrollLeft, moved: false, rows: event.currentTarget === node };
    },
    onPointerMove(event: ReactPointerEvent<HTMLElement>) {
      const state = drag.current;
      const node = scroller.current;
      if (!state || !node) return;
      const travel = event.clientX - state.x;
      if (!state.moved && Math.abs(travel) < DRAG_THRESHOLD) return;
      if (!state.moved) {
        state.moved = true;
        setHoverTarget(null);
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }
      if (state.rows) suppressClick.current = true;
      node.scrollLeft = state.left - travel;
    },
    onPointerUp() {
      drag.current = null;
      if (suppressClick.current) {
        queueMicrotask(() => { suppressClick.current = false; });
      }
    },
    onPointerCancel() {
      drag.current = null;
      suppressClick.current = false;
    },
    onPointerLeave() {
      drag.current = null;
    },
  };

  const panWheel = (event: ReactWheelEvent<HTMLElement>) => {
    const node = scroller.current;
    if (!node) return;
    setHoverTarget(null);
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientWidth : 1;
    node.scrollLeft += (event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX) * unit;
  };

  const handleScrollerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    suppressClick.current = false;
    const node = scroller.current;
    if (!node) return;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      node.scrollLeft -= 120;
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      node.scrollLeft += 120;
    }
  };

  const handleShiftMonth = useCallback((delta: number) => {
    setCalMonth(prev => {
      const next = prev + delta;
      if (next < 0) { setCalYear(y => y - 1); return 11; }
      if (next > 11) { setCalYear(y => y + 1); return 0; }
      return next;
    });
  }, []);

  const handleJumpToday = useCallback(() => {
    const now = loaded?.now ?? Date.now();
    const today = new Date(now);
    setCalYear(today.getFullYear());
    setCalMonth(today.getMonth());
    setFocusedDateKey(null);
    const node = scroller.current;
    if (node && layout) scrollToTimestamp(node, layout, now, 0.78);
  }, [loaded, layout, scrollToTimestamp]);

  const handleSelectCalendarDate = useCallback((dateKey: string) => {
    setFocusedDateKey(dateKey);
    if (scale === 'month') setScale('week');
    if (!isWideDock) setSidebarOpen(false);
  }, [scale, isWideDock]);

  const handleToggleProject = useCallback((projectId: string) => {
    setSelectedProjectIds(prev => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId); else next.add(projectId);
      return next;
    });
  }, []);

  const handleToggleCollapse = useCallback((projectId: string) => {
    setCollapsedProjectIds(prev => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId); else next.add(projectId);
      return next;
    });
  }, []);

  const handleResetFilters = useCallback(() => {
    setStatusFilter('all');
    setActorFilter('all');
    setSelectedProjectIds(new Set());
  }, []);

  const handleHoverRow = useCallback((row: WorkTimelineRow, event: ReactMouseEvent) => {
    if (drag.current?.moved) return;
    setHoverTarget({ kind: 'row', row, now: loaded?.now ?? Date.now(), x: event.clientX, y: event.clientY });
  }, [loaded]);

  const handleHoverEvent = useCallback((row: WorkTimelineRow, record: WorkTimelineEvent, event: ReactMouseEvent) => {
    if (drag.current?.moved) return;
    setHoverTarget({ kind: 'event', row, event: record, x: event.clientX, y: event.clientY });
  }, []);

  const handleHoverLeave = useCallback(() => setHoverTarget(null), []);

  // Inline docked rail defaults open only on wide displays; on 14" screens it defaults closed and opens as a floating drawer.
  const desiredSidebarOpen = sidebarOpen ?? isWideDock;
  const effectiveSidebarOpen = desiredSidebarOpen && !selectedId;
  const useOverlaySidebar = !isWideDock;
  const sidebarFilterCount = (statusFilter !== 'all' ? 1 : 0) + (actorFilter !== 'all' ? 1 : 0) + selectedProjectIds.size;
  const hasActiveFilters = sidebarFilterCount > 0 || query.trim().length > 0;
  const allProjectsCollapsed = Boolean(layout && layout.projects.length > 0 && layout.projects.every(p => collapsedProjectIds.has(p.id)));
  const todayWeekday = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { weekday: 'short' }).format(new Date(loaded?.now ?? Date.now())),
    [i18n.language, loaded],
  );

  const calendarButton = !selectedId ? (
    <Button
      variant="secondary"
      size="sm"
      onClick={() => setSidebarOpen(prev => !(prev ?? isWideDock))}
      aria-expanded={effectiveSidebarOpen}
    >
      <Calendar size={14} aria-hidden="true" />
      {t('umedaWork.timeline.calendarButton')}
      {sidebarFilterCount > 0 && (
        <span className="ml-0.5 rounded-full bg-[var(--text-primary)] px-1.5 text-xs leading-4 text-[var(--surface)]">
          {sidebarFilterCount}
        </span>
      )}
    </Button>
  ) : null;

  const trailingToolbarControls = (
    <>
      <SegmentedControl
        value={scale}
        onValueChange={next => { setScale(next); setFocusedDateKey(null); }}
        aria-label={t('umedaWork.timeline.scaleLabel')}
        options={WORK_TIMELINE_SCALES.map(value => ({ value, label: t(`umedaWork.timeline.scale.${value}`) }))}
      />
      <div className="relative ml-auto flex items-center gap-1.5">
        <Button variant="secondary" size="sm" onClick={handleJumpToday}>
          {t('umedaWork.timeline.todayWithWeekday', { weekday: todayWeekday })}
        </Button>
        <button
          type="button"
          onClick={() => setLegendOpen(value => !value)}
          aria-expanded={legendOpen}
          aria-label={t('umedaWork.timeline.legend')}
          className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-default)] bg-[var(--surface)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
        >
          <HelpCircle size={15} aria-hidden="true" />
        </button>
        <TimelineLegendPopover open={legendOpen} onClose={() => setLegendOpen(false)} />
      </div>
    </>
  );

  return (
    <section
      ref={containerRef}
      className={cn('flex min-w-0 flex-col', (sidebarResize.isDragging || labelResize.isDragging) && 'select-none cursor-col-resize')}
      aria-label={t('umedaWork.timeline.title')}
    >
      {leadingToolbarTarget && calendarButton ? createPortal(calendarButton, leadingToolbarTarget) : null}
      {toolbarTarget ? createPortal(
        <>
          {!leadingToolbarTarget && calendarButton}
          {trailingToolbarControls}
        </>,
        toolbarTarget,
      ) : (
        <div className="relative flex flex-wrap items-center gap-2 border-b border-[var(--border-default)] py-2">
          {calendarButton}
          {trailingToolbarControls}
        </div>
      )}

      {/* A failed reload keeps the last projection on screen, so the alert stands on its own. */}
      {error && (
        <div role="alert" className="flex items-center justify-between gap-2 py-2 text-sm text-[var(--error-fg)]">
          {t('umedaWork.loadFailed')}
          <Button variant="secondary" onClick={() => { setError(false); setReload(value => value + 1); }}>
            {t('umedaWork.retry')}
          </Button>
        </div>
      )}

      {!layout ? (
        !error && <div className="flex justify-center p-8"><Spinner /></div>
      ) : (
        <div className="relative flex min-w-0">
          {/* Wide displays dock inline; 14" screens float over the left edge without crushing the track */}
          {effectiveSidebarOpen && !useOverlaySidebar && (
            <WorkTimelineSidebar
              width={sidebarResize.width}
              resizeHandle={
                <WorkResizeHandle
                  label={t('umedaWork.resize.sidebar')}
                  value={sidebarResize.width}
                  min={SIDEBAR_MIN_WIDTH}
                  max={maxSidebarWidth}
                  isDragging={sidebarResize.isDragging}
                  className="-right-1"
                  onDragStart={sidebarResize.handleDragStart}
                  onReset={sidebarResize.resetWidth}
                  onChange={sidebarResize.setWidth}
                />
              }
              year={calYear}
              month={calMonth}
              cells={calendarCells}
              focusedDateKey={focusedDateKey}
              hoveredDateKey={hoveredDateKey}
              projects={layout.projects}
              selectedProjectIds={selectedProjectIds}
              statusFilter={statusFilter}
              actorFilter={actorFilter}
              showGrouping={kind === 'task'}
              viewMode={viewMode}
              onShiftMonth={handleShiftMonth}
              onJumpToday={handleJumpToday}
              onSelectDate={handleSelectCalendarDate}
              onToggleProject={handleToggleProject}
              onClearProjects={() => setSelectedProjectIds(new Set())}
              onStatusFilterChange={setStatusFilter}
              onActorFilterChange={setActorFilter}
              onViewModeChange={setViewMode}
            />
          )}
          {effectiveSidebarOpen && useOverlaySidebar && (
            <div
              style={{ width: sidebarResize.width }}
              className="absolute left-0 top-2 z-40 flex max-h-[calc(100%-0.5rem)]"
            >
              <div className="min-w-0 flex-1 overflow-y-auto">
                <WorkTimelineSidebar
                  overlay
                  onClose={() => setSidebarOpen(false)}
                  year={calYear}
                  month={calMonth}
                  cells={calendarCells}
                  focusedDateKey={focusedDateKey}
                  hoveredDateKey={hoveredDateKey}
                  projects={layout.projects}
                  selectedProjectIds={selectedProjectIds}
                  statusFilter={statusFilter}
                  actorFilter={actorFilter}
                  showGrouping={kind === 'task'}
                  viewMode={viewMode}
                  onShiftMonth={handleShiftMonth}
                  onJumpToday={handleJumpToday}
                  onSelectDate={handleSelectCalendarDate}
                  onToggleProject={handleToggleProject}
                  onClearProjects={() => setSelectedProjectIds(new Set())}
                  onStatusFilterChange={setStatusFilter}
                  onActorFilterChange={setActorFilter}
                  onViewModeChange={setViewMode}
                />
              </div>
              <WorkResizeHandle
                label={t('umedaWork.resize.sidebar')}
                value={sidebarResize.width}
                min={SIDEBAR_MIN_WIDTH}
                max={maxSidebarWidth}
                isDragging={sidebarResize.isDragging}
                className="-right-1"
                onDragStart={sidebarResize.handleDragStart}
                onReset={sidebarResize.resetWidth}
                onChange={sidebarResize.setWidth}
              />
            </div>
          )}

          <div ref={trackPaneRef} className={cn('flex min-w-0 flex-1 flex-col', effectiveSidebarOpen && !useOverlaySidebar && 'pl-3')}>
            {loaded?.data.truncated && (
              <p className="pt-2 text-xs text-[var(--text-secondary)]">{t('umedaWork.timeline.truncated')}</p>
            )}

            {layout.rowCount === 0 ? (
              <div className="py-16 text-center">
                <p className="text-base font-medium">
                  {layout.hasItemsInWindow || hasActiveFilters
                    ? t('umedaWork.timeline.emptyFiltered')
                    : t('umedaWork.empty', { kind: t(`umedaWork.kind.${kind}`) })}
                </p>
                <p className="mt-2 text-sm text-[var(--text-secondary)]">
                  {layout.hasItemsInWindow || hasActiveFilters
                    ? t('umedaWork.timeline.emptyFilteredHint')
                    : t('umedaWork.emptyHint')}
                </p>
                {hasActiveFilters && (
                  <div className="mt-4 flex justify-center">
                    <Button variant="secondary" size="sm" onClick={handleResetFilters}>
                      {t('umedaWork.timeline.resetFilters')}
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              <div className="relative flex min-w-0 flex-col">
                <WorkResizeHandle
                  label={t('umedaWork.resize.labelColumn')}
                  value={labelWidth}
                  min={LABEL_MIN_WIDTH}
                  max={maxLabelWidth}
                  isDragging={labelResize.isDragging}
                  style={{ left: labelWidth }}
                  className="-translate-x-1/2 z-[31]"
                  onDragStart={labelResize.handleDragStart}
                  onReset={labelResize.resetWidth}
                  onChange={labelResize.setWidth}
                />
                {/* Sticky date axis header with compact collapse-all icon tucked into the left label cell */}
                <div
                  className="sticky top-0 z-30 flex select-none border-b border-[var(--border-default)] bg-[var(--surface)]"
                  {...pan}
                  onWheel={panWheel}
                >
                  <div
                    style={labelStyle}
                    className="flex shrink-0 flex-col justify-between border-r border-[var(--border-default)]/60 px-2 py-1 text-xs"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-medium text-[var(--text-secondary)]">{t(`umedaWork.tabs.${kind}`)}</span>
                      {kind === 'task' && viewMode === 'grouped' && layout.projects.length > 0 && (
                        <button
                          type="button"
                          onClick={event => {
                            event.stopPropagation();
                            if (allProjectsCollapsed) setCollapsedProjectIds(new Set());
                            else setCollapsedProjectIds(new Set(layout.projects.map(p => p.id)));
                          }}
                          aria-label={t(allProjectsCollapsed ? 'umedaWork.timeline.expandAll' : 'umedaWork.timeline.collapseAll')}
                          className="flex h-5 w-5 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
                        >
                          {allProjectsCollapsed ? <ChevronsUpDown size={13} aria-hidden="true" /> : <ChevronsDownUp size={13} aria-hidden="true" />}
                        </button>
                      )}
                    </div>
                    <span className="truncate text-[var(--text-tertiary)]">{t('umedaWork.timeline.description')}</span>
                  </div>
                  <TimelineAxis
                    layout={layout}
                    scroller={scroller}
                    width={trackWidth}
                    labelWidth={labelWidth}
                    focusedDateKey={focusedDateKey}
                    onHoverDate={setHoveredDateKey}
                  />
                </div>

                {/* Horizontally scrollable track; pans past today into future weeks/months */}
                <div
                  ref={scroller}
                  tabIndex={0}
                  aria-label={t('umedaWork.timeline.trackLabel')}
                  className="select-none overflow-x-auto focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
                  {...pan}
                  onKeyDown={handleScrollerKeyDown}
                  onClickCapture={event => {
                    if (!suppressClick.current) return;
                    suppressClick.current = false;
                    event.preventDefault();
                    event.stopPropagation();
                  }}
                >
                  <div className="relative w-full" style={{ minWidth: trackWidth }}>
                    {/* De-noised background grid: weekly Monday left-borders + soft weekend tint + today line */}
                    <div aria-hidden="true" className="pointer-events-none absolute inset-0 flex">
                      <span style={labelStyle} className="shrink-0" />
                      <div className="relative min-w-0 flex-1">
                        {layout.scale !== 'month' ? (
                          <div className="flex h-full w-full">
                            {layout.days.map((day, index) => (
                              <span
                                key={day.dateKey}
                                data-grid-weekend={day.isWeekend ? 'true' : undefined}
                                className={cn(
                                  'h-full shrink-0',
                                  index > 0 && (day.isMonday
                                    ? 'border-l border-[var(--border-default)]/70'
                                    : layout.scale === 'day'
                                      ? 'border-l border-[var(--border-default)]/25'
                                      : ''),
                                  focusedDateKey === day.dateKey
                                    ? 'bg-[var(--surface-chip)]/70'
                                    : day.isWeekend
                                      ? 'bg-[var(--surface-elevated-soft)]/60'
                                      : '',
                                )}
                                style={{ width: `${(1 / Math.max(1, layout.days.length)) * 100}%` }}
                              />
                            ))}
                          </div>
                        ) : (
                          layout.ticks.map(tick => (
                            <span
                              key={tick.at}
                              className="absolute inset-y-0 w-px bg-[var(--border-default)]/70"
                              style={{ left: `${workTimelinePosition(layout, tick.at) * 100}%` }}
                            />
                          ))
                        )}
                        <span
                          className="absolute inset-y-0 w-px bg-[var(--text-tertiary)]"
                          style={{ left: `${workTimelinePosition(layout, layout.now) * 100}%` }}
                        />
                      </div>
                    </div>

                    {/* Groups & Rows: horizontal dividers sit only between groups; no outer vertical padding so the left column border stays continuous */}
                    {layout.groups.map((group, groupIndex) => (
                      <div
                        key={group.key}
                        className={cn(groupIndex > 0 && 'border-t border-[var(--border-default)]/60')}
                      >
                        {group.header ? (
                          <TimelineRow
                            row={group.header}
                            layout={layout}
                            labelStyle={labelStyle}
                            indent={false}
                            isProjectHeader
                            selected={selectedId === group.header.item.id}
                            onSelect={onSelect}
                            onToggleCollapse={handleToggleCollapse}
                            onHoverRow={handleHoverRow}
                            onHoverEvent={handleHoverEvent}
                            onHoverLeave={handleHoverLeave}
                          />
                        ) : group.ungrouped ? (
                          <div className="flex min-h-8 items-center">
                            <span
                              style={labelStyle}
                              className="sticky left-0 z-20 shrink-0 border-r border-[var(--border-default)]/60 bg-[var(--surface)] px-2 py-1 text-xs text-[var(--text-tertiary)]"
                            >
                              {t('umedaWork.timeline.ungrouped')}
                            </span>
                            <span aria-hidden="true" className="min-w-0 flex-1" />
                          </div>
                        ) : group.sectionStatus ? (
                          <div className="flex min-h-8 items-center">
                            <span
                              style={labelStyle}
                              className="sticky left-0 z-20 shrink-0 border-r border-[var(--border-default)]/60 bg-[var(--surface)] px-2 py-1 text-xs font-medium text-[var(--text-secondary)]"
                            >
                              {t(`umedaWork.state.${group.sectionStatus}`)} ({group.rows.length})
                            </span>
                            <span aria-hidden="true" className="min-w-0 flex-1" />
                          </div>
                        ) : null}
                        {group.rows.map(row => (
                          <TimelineRow
                            key={row.item.id}
                            row={row}
                            layout={layout}
                            labelStyle={labelStyle}
                            indent={kind === 'task' && viewMode === 'grouped'}
                            isProjectHeader={false}
                            selected={selectedId === row.item.id}
                            onSelect={onSelect}
                            onHoverRow={handleHoverRow}
                            onHoverEvent={handleHoverEvent}
                            onHoverLeave={handleHoverLeave}
                          />
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <WorkTimelineHoverCard target={hoverTarget} />
    </section>
  );
}
