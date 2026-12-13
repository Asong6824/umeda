import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkItemKind, WorkItemStatus, WorkTimeline as WorkTimelineData } from '@cindy/maker-shared/work-management';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { requestWork, sameWorkOwner, useWorkOwner } from './client';
import { WORK_TIMELINE_RANGES, WORK_TIMELINE_STATUSES, buildWorkTimeline, isFinishedWork, workTimelinePosition, workTimelineSince, type WorkTimelineLayout, type WorkTimelineRange, type WorkTimelineRow } from './timelineModel';

const EMPTY: WorkTimelineData = { items: [], events: [], truncated: false };
// Status reads from shape and fill, never from colour: the palette stays grayscale.
const BAR_CLASS: Record<WorkItemStatus, string> = {
  todo: 'border border-[var(--border-default)]',
  doing: 'bg-[var(--text-tertiary)]',
  done: 'bg-[var(--text-secondary)]',
  blocked: 'border border-dashed border-[var(--text-secondary)]',
  cancelled: 'h-px bg-[var(--text-tertiary)]',
};
const DOT_CLASS = { user: 'border border-[var(--text-primary)] bg-[var(--surface)]', agent: 'bg-[var(--text-primary)]' } as const;
// Width reserved for one axis label, including its gap; month labels are the widest.
const AXIS_RESERVE: Record<WorkTimelineLayout['tickStyle'], number> = { week: 44, month: 88, year: 48 };

function TimelineRow({ row, layout, indent, selected, onSelect }: { row: WorkTimelineRow; layout: WorkTimelineLayout; indent: boolean; selected: boolean; onSelect(id: string): void }) {
  const { t, i18n } = useTranslation();
  const format = (at: number) => new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric' }).format(new Date(at));
  const left = workTimelinePosition(layout, row.start), right = workTimelinePosition(layout, row.end);
  const status = t(`umedaWork.state.${row.item.status}`);
  return <button type="button" onClick={() => onSelect(row.item.id)} aria-current={selected ? 'true' : undefined}
    aria-label={t('umedaWork.timeline.rowLabel', { title: row.item.title, status, start: format(row.item.created_at), end: isFinishedWork(row.item.status) ? format(row.end) : t('umedaWork.timeline.today') })}
    className={cn('relative grid min-h-11 w-full grid-cols-[200px_minmax(0,1fr)] items-center gap-3 rounded-lg px-2 text-left hover:bg-[var(--surface-hover)] focus-visible:outline focus-visible:outline-[var(--focus-ring)]', selected && 'bg-[var(--surface-chip)]')}>
    <span className={cn('min-w-0', indent && 'pl-4')}>
      <span className="block truncate text-sm text-[var(--text-primary)]" title={row.item.title}>{row.item.title}</span>
      <span className="block truncate text-xs text-[var(--text-tertiary)]">{status}{row.item.progress ? ` · ${row.item.progress.percent}%` : ''}</span>
    </span>
    <span aria-hidden className="relative h-6">
      <span className={cn('absolute top-1/2 h-2 min-w-[2px] -translate-y-1/2', BAR_CLASS[row.item.status])} style={{ left: `${left * 100}%`, width: `${Math.max(0, right - left) * 100}%` }} />
      {row.events.map(event => <span key={event.sequence} className={cn('absolute top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full', DOT_CLASS[event.actor])} style={{ left: `${workTimelinePosition(layout, event.created_at) * 100}%` }} />)}
    </span>
  </button>;
}

/** Actual activity on a calendar axis: a bar per work item and a dot per progress record. */
export function WorkTimeline({ kind, query, version, selectedId, onSelect }: { kind: WorkItemKind; query: string; version: number; selectedId: string | null; onSelect(id: string): void }) {
  const { t, i18n } = useTranslation(), owner = useWorkOwner(), currentOwner = useRef(owner);
  const [range, setRange] = useState<WorkTimelineRange>('quarter');
  const [loaded, setLoaded] = useState<{ data: WorkTimelineData; now: number } | null>(null), [error, setError] = useState(false), [reload, setReload] = useState(0);
  currentOwner.current = owner;
  useEffect(() => {
    let live = true;
    const now = Date.now();
    void requestWork({ operation: 'timeline', since: workTimelineSince(range, now) }, owner).then(result => {
      if (!live || !sameWorkOwner(owner, currentOwner.current)) return;
      setLoaded({ data: result.timeline ?? EMPTY, now }); setError(false);
    }).catch(() => { if (live && sameWorkOwner(owner, currentOwner.current)) setError(true); });
    return () => { live = false; };
  }, [range, version, reload, owner.dataOwnerId, owner.ownerGeneration]);
  const layout = useMemo(() => loaded ? buildWorkTimeline({ timeline: loaded.data, kind, query, range, now: loaded.now }) : null, [loaded, kind, query, range]);
  const tickLabel = (at: number, major: boolean) => new Intl.DateTimeFormat(i18n.language, layout?.tickStyle === 'year' ? { year: 'numeric' } : layout?.tickStyle === 'month' ? { month: 'short', year: 'numeric' } : major ? { month: 'short' } : { day: 'numeric' }).format(new Date(at));
  const axis = useRef<HTMLDivElement>(null), [axisWidth, setAxisWidth] = useState(0);
  useLayoutEffect(() => {
    const node = axis.current;
    if (!node) return;
    const measure = () => setAxisWidth(node.clientWidth);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(node);
    return () => observer?.disconnect();
  }, [layout]);
  // A narrow pane must not stack labels on top of each other: month labels win over day numbers.
  const axisLabels = useMemo(() => {
    if (!layout || !axisWidth) return [];
    const reserve = AXIS_RESERVE[layout.tickStyle], taken: number[] = [], labels: { at: number; major: boolean; hang: boolean }[] = [];
    for (const major of [true, false]) for (const tick of layout.ticks) {
      if (tick.major !== major) continue;
      // A label near the right edge hangs to the left of its tick so it cannot overflow the track.
      const x = workTimelinePosition(layout, tick.at) * axisWidth, hang = x > axisWidth - reserve, start = hang ? x - reserve : x;
      if (start < 0 || start + reserve > axisWidth || taken.some(other => start < other + reserve && other < start + reserve)) continue;
      taken.push(start); labels.push({ at: tick.at, major, hang });
    }
    return labels.sort((a, b) => a.at - b.at);
  }, [layout, axisWidth]);
  return <section className="flex min-w-0 flex-col gap-4" aria-label={t('umedaWork.timeline.title')}>
    <div className="flex flex-wrap items-center gap-3">
      <SegmentedControl value={range} onValueChange={setRange} aria-label={t('umedaWork.timeline.rangeLabel')}
        options={WORK_TIMELINE_RANGES.map(value => ({ value, label: t(`umedaWork.timeline.range.${value}`) }))} />
      <p className="text-sm text-[var(--text-secondary)]">{t('umedaWork.timeline.description')}</p>
    </div>
    {/* A failed reload keeps the last projection on screen, so the alert has to stand on its own. */}
    {error && <div role="alert" className="flex items-center justify-between gap-2 text-sm text-[var(--error-fg)]">{t('umedaWork.loadFailed')}<Button variant="secondary" onClick={() => { setError(false); setReload(value => value + 1); }}>{t('umedaWork.retry')}</Button></div>}
    {!layout ? !error && <div className="flex justify-center p-8"><Spinner /></div>
      : layout.rowCount === 0 ? <div className="py-16 text-center">
        <p className="text-base font-medium">{t('umedaWork.empty', { kind: t(`umedaWork.kind.${kind}`) })}</p>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">{t('umedaWork.emptyHint')}</p>
      </div> : <>
        {loaded?.data.truncated && <p className="text-xs text-[var(--text-secondary)]">{t('umedaWork.timeline.truncated')}</p>}
        <ul className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[var(--text-secondary)]" aria-label={t('umedaWork.timeline.legend')}>
          {WORK_TIMELINE_STATUSES.map(status => <li key={status} className="flex items-center gap-2"><span aria-hidden className={cn('h-2 w-4', BAR_CLASS[status])} />{t(`umedaWork.state.${status}`)}</li>)}
          <li className="flex items-center gap-2"><span aria-hidden className={cn('h-1.5 w-1.5 rounded-full', DOT_CLASS.user)} />{t('umedaWork.timeline.dotYou')}</li>
          <li className="flex items-center gap-2"><span aria-hidden className={cn('h-1.5 w-1.5 rounded-full', DOT_CLASS.agent)} />{t('umedaWork.timeline.dotAgent')}</li>
          <li className="flex items-center gap-2"><span aria-hidden className="h-3 w-px bg-[var(--text-tertiary)]" />{t('umedaWork.timeline.today')}</li>
        </ul>
        <div className="sticky top-0 z-10 grid grid-cols-[200px_minmax(0,1fr)] gap-3 bg-[var(--surface)] px-2 pb-1">
          <span className="text-xs text-[var(--text-tertiary)]">{t(`umedaWork.tabs.${kind}`)}</span>
          <div ref={axis} className="relative h-5">
            {axisLabels.map(({ at, major, hang }) => <span key={at} className={cn('absolute top-0 whitespace-nowrap text-xs', major ? 'text-[var(--text-secondary)]' : 'text-[var(--text-tertiary)]')}
              style={hang ? { right: `${100 - workTimelinePosition(layout, at) * 100}%` } : { left: `${workTimelinePosition(layout, at) * 100}%` }}>{tickLabel(at, major)}</span>)}
          </div>
        </div>
        <div className="relative">
          <div aria-hidden className="pointer-events-none absolute inset-0 grid grid-cols-[200px_minmax(0,1fr)] gap-3 px-2">
            <span />
            <div className="relative">
              {layout.ticks.map(tick => <span key={tick.at} className="absolute inset-y-0 w-px bg-[var(--border-default)]" style={{ left: `${workTimelinePosition(layout, tick.at) * 100}%` }} />)}
              <span className="absolute inset-y-0 w-px bg-[var(--text-tertiary)]" style={{ left: `${workTimelinePosition(layout, layout.now) * 100}%` }} />
            </div>
          </div>
          {layout.groups.map(group => <div key={group.key}>
            {group.header ? <TimelineRow row={group.header} layout={layout} indent={false} selected={selectedId === group.header.item.id} onSelect={onSelect} />
              : group.ungrouped ? <p className="px-2 pt-3 text-xs text-[var(--text-tertiary)]">{t('umedaWork.timeline.ungrouped')}</p> : null}
            {group.rows.map(row => <TimelineRow key={row.item.id} row={row} layout={layout} indent={kind === 'task'} selected={selectedId === row.item.id} onSelect={onSelect} />)}
          </div>)}
        </div>
      </>}
  </section>;
}
