import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { dashboardCopy, dashboardDateLocale } from '../dashboard/copy';
import { libraryUpdateHigh } from '../../generated/dashboard-tokens';

type Day = { date: string; count: number };
const weekdays = [0, 1, 2, 3, 4, 5, 6];
const bands = [0, 1, 2, 4, 8];
const dayAtNoon = (day: string) => new Date(day + 'T12:00:00');
const weekdayIndex = (date: Date) => (date.getDay() + 6) % 7;

export const DashboardHeatmap = memo(function DashboardHeatmap({ days, locale }: { days: Day[]; locale: string }) {
  const copy = dashboardCopy(locale), hintId = useId();
  const [selectedDate, setSelectedDate] = useState('');
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const viewport = useRef<HTMLDivElement>(null);
  const cells = useRef(new Map<string, HTMLDivElement>());
  const { weeks, months, labels, number } = useMemo(() => {
    const language = dashboardDateLocale(locale);
    const month = new Intl.DateTimeFormat(language, { month: 'short' });
    const dateLabel = new Intl.DateTimeFormat(language, { dateStyle: 'full' });
    const number = new Intl.NumberFormat(language);
    const offset = weekdayIndex(dayAtNoon(days[0].date));
    const weeks = Math.ceil((offset + days.length) / 7);
    // Do not label the first partial month if the next month starts too close.
    const anchors = days.flatMap(({ date }, index) => index === 0 || date.endsWith('-01')
      ? [{ date, column: Math.floor((offset + index) / 7) }] : []);
    const months = anchors.filter(({ column }, index) => index !== 0 || !anchors[1] || anchors[1].column - column >= 4)
      .map(({ date, column }) => ({ date, column, label: month.format(dayAtNoon(date)) }));
    const labels = days.map((day, index) => ({
      ...day, row: (offset + index) % 7, column: Math.floor((offset + index) / 7),
      level: bands.findLastIndex(min => day.count >= min),
      label: dateLabel.format(dayAtNoon(day.date)), value: number.format(day.count),
    }));
    return { weeks, months, labels, number };
  }, [days, locale]);
  const weekdayLabel = useMemo(() => new Intl.DateTimeFormat(dashboardDateLocale(locale), { weekday: 'short' }), [locale]);
  const selectedIndex = labels.findIndex(day => day.date === selectedDate);
  const current = selectedIndex < 0 ? labels.length - 1 : selectedIndex;
  const selected = labels[current], inspected = labels[hoveredIndex ?? current] ?? selected;
  const first = labels[0], last = labels[labels.length - 1];

  const reveal = (date: string) => {
    const box = viewport.current, cell = cells.current.get(date);
    if (!box || !cell) return;
    const bounds = box.getBoundingClientRect(), mark = cell.getBoundingClientRect();
    if (mark.left < bounds.left) box.scrollLeft += mark.left - bounds.left;
    if (mark.right > bounds.left + box.clientWidth) box.scrollLeft += mark.right - bounds.left - box.clientWidth;
  };
  useLayoutEffect(() => { reveal(selected.date); }, [selected.date]);
  useLayoutEffect(() => {
    const box = viewport.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    // Also anchor the recent end when resizing from a fully visible desktop grid.
    let end = Math.max(0, box.scrollWidth - box.clientWidth);
    const observer = new ResizeObserver(() => {
      const nextEnd = Math.max(0, box.scrollWidth - box.clientWidth);
      if (nextEnd > end && box.scrollLeft >= end - 1) box.scrollLeft = nextEnd;
      end = nextEnd;
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  const choose = (index: number, focus = false) => {
    const day = labels[index];
    if (!day) return;
    setHoveredIndex(null);
    setSelectedDate(day.date);
    reveal(day.date);
    if (focus) cells.current.get(day.date)?.focus({ preventScroll: true });
  };
  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const day = labels[index];
    let next: number;
    switch (event.key) {
      case 'ArrowUp': next = day.row > 0 ? index - 1 : index; break;
      case 'ArrowDown': next = day.row < 6 ? index + 1 : index; break;
      case 'ArrowLeft': next = index - 7; break;
      case 'ArrowRight': next = index + 7; break;
      case 'Home': next = event.ctrlKey || event.metaKey ? 0 : index % 7; break;
      case 'End': next = event.ctrlKey || event.metaKey ? labels.length - 1 : index + Math.floor((labels.length - 1 - index) / 7) * 7; break;
      default: return;
    }
    event.preventDefault();
    choose(next, true);
  };
  return <div className="dashboard-update" style={{
    '--library-update-light': libraryUpdateHigh.light,
    '--library-update-dark': libraryUpdateHigh.dark,
  } as CSSProperties}>
    <p id={hintId} className="dashboard-note dashboard-update-hint">{copy.updatesHint}</p>
    <div className="dashboard-update-calendar">
      <div className="dashboard-update-weekdays" aria-hidden="true">{weekdays.map(row => <span key={row}>
        {row % 2 === 0 && row < 6 && weekdayLabel.format(new Date(2024, 0, row + 1, 12))}
      </span>)}</div>
      <div className="dashboard-update-viewport" ref={viewport} tabIndex={-1}>
        <div className="dashboard-update-map" style={{ '--update-weeks': weeks } as CSSProperties}>
          <div className="dashboard-update-months" aria-hidden="true">{months.map(({ date, column, label }) => <time key={date} dateTime={date}
            style={{ gridColumn: Math.min(column + 1, weeks - 3) + ' / span 4', justifySelf: weeks - column < 4 ? 'end' : undefined }}>{label}</time>)}</div>
          <div role="grid" aria-label={copy.heatmap} aria-describedby={hintId} aria-readonly="true" aria-colcount={weeks}>
            {weekdays.map(row => <div key={row} role="row" className="dashboard-update-row">
              {labels.map((day, index) => day.row === row && <div key={day.date} role="gridcell" aria-colindex={day.column + 1}
                aria-label={day.label + ' · ' + copy.updateCount + ': ' + day.value} aria-selected={index === current}
                ref={node => { if (node) cells.current.set(day.date, node); else cells.current.delete(day.date); }}
                className="dashboard-update-cell" data-date={day.date} tabIndex={index === current ? 0 : -1}
                style={{ gridColumn: day.column + 1 }} data-inspected={day === inspected || undefined}
                onFocus={() => choose(index)} onKeyDown={event => onKeyDown(event, index)} onClick={() => choose(index)}
                onPointerEnter={event => { if (event.pointerType === 'mouse') setHoveredIndex(index); }} onPointerLeave={() => setHoveredIndex(null)}>
                <i className="dashboard-update-mark" data-level={day.level} aria-hidden="true" />
              </div>)}
            </div>)}
          </div>
        </div>
      </div>
    </div>
    <div className="dashboard-update-footer">
      <div className="dashboard-update-detail"><time dateTime={inspected.date}>{inspected.label}</time><span>{copy.updateCount}: <strong>{inspected.value}</strong></span></div>
      <div className="dashboard-update-legend" role="group" aria-label={copy.updateCount}>{bands.map((min, level) => {
        const max = bands[level + 1] - 1;
        const label = !Number.isFinite(max) ? number.format(min) + '+' : min === max ? number.format(min) : number.format(min) + '–' + number.format(max);
        return <span key={min}><i className="dashboard-update-mark" data-level={level} aria-hidden="true" />{label}</span>;
      })}</div>
    </div>
    <div className="dashboard-update-picker">
      <label>{copy.updateDate}<input type="date" min={first.date} max={last.date} value={selected.date}
        onChange={event => {
          const index = labels.findIndex(day => day.date === event.currentTarget.value);
          if (index < 0) return;
          choose(index);
          setAnnouncement(labels[index].label + ' · ' + copy.updateCount + ': ' + labels[index].value);
        }} /></label>
      <span className="dashboard-update-announcement" role="status">{announcement}</span>
    </div>
  </div>;
});
