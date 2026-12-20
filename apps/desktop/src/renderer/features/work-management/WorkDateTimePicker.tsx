import { useEffect, useMemo, useState } from 'react';
import { Calendar, ChevronDown, ChevronLeft, ChevronRight, Clock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

const DAY_MS = 86_400_000;

export interface WorkDateTimePickerProps {
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  /** Timestamp in milliseconds (local time). */
  value: number;
  /** Whether the user has explicitly customized the timestamp away from live "now". */
  touched: boolean;
  disabled?: boolean;
  error?: boolean;
  onChange(nextTimestamp: number): void;
  onResetNow(): void;
}

interface CalendarCell {
  year: number;
  month: number;
  day: number;
  inMonth: boolean;
  isToday: boolean;
  isSelected: boolean;
  isWeekend: boolean;
  key: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatTriggerValue(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}  ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function sameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function buildMonthGrid(viewYear: number, viewMonth: number, selectedDate: Date, today: Date): CalendarCell[] {
  const firstOfMonth = new Date(viewYear, viewMonth, 1);
  const startOffset = firstOfMonth.getDay(); // Sunday-first (0..6)
  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(viewYear, viewMonth, 1 - startOffset + i);
    const y = d.getFullYear();
    const m = d.getMonth();
    const day = d.getDate();
    const weekday = d.getDay();
    cells.push({
      year: y,
      month: m,
      day,
      inMonth: y === viewYear && m === viewMonth,
      isToday: sameLocalDay(d, today),
      isSelected: sameLocalDay(d, selectedDate),
      isWeekend: weekday === 0 || weekday === 6,
      key: `${y}-${pad2(m + 1)}-${pad2(day)}`,
    });
  }
  return cells;
}

/**
 * Warm editorial date-and-time picker matching Umeda's surface hierarchy and
 * WorkTimelineSidebar's mini-calendar grammar. Uses semantic tokens exclusively
 * for symmetric Light & Dark theme support.
 */
export function WorkDateTimePicker({
  id,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  value,
  touched,
  disabled = false,
  error = false,
  onChange,
  onResetNow,
}: WorkDateTimePickerProps) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [pickingMonth, setPickingMonth] = useState(false);

  const selectedDate = useMemo(() => new Date(value), [value]);
  const [viewYear, setViewYear] = useState(() => selectedDate.getFullYear());
  const [viewMonth, setViewMonth] = useState(() => selectedDate.getMonth());
  const [hourDraft, setHourDraft] = useState(() => pad2(selectedDate.getHours()));
  const [minuteDraft, setMinuteDraft] = useState(() => pad2(selectedDate.getMinutes()));

  useEffect(() => {
    setHourDraft(pad2(selectedDate.getHours()));
    setMinuteDraft(pad2(selectedDate.getMinutes()));
  }, [selectedDate]);

  useEffect(() => {
    if (open) {
      setViewYear(selectedDate.getFullYear());
      setViewMonth(selectedDate.getMonth());
      setPickingMonth(false);
    }
  }, [open, selectedDate]);

  const today = useMemo(() => new Date(), [open]);

  const weekdayHeaders = useMemo(() => {
    const formatter = new Intl.DateTimeFormat(i18n.language, { weekday: 'narrow' });
    // 2024-01-07 is a Sunday
    return Array.from({ length: 7 }, (_, idx) => ({
      label: formatter.format(new Date(2024, 0, 7 + idx)),
      weekend: idx === 0 || idx === 6,
    }));
  }, [i18n.language]);

  const monthNames = useMemo(() => {
    const formatter = new Intl.DateTimeFormat(i18n.language, { month: 'short' });
    return Array.from({ length: 12 }, (_, idx) => formatter.format(new Date(2024, idx, 1)));
  }, [i18n.language]);

  const monthTitle = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { year: 'numeric', month: 'long' }).format(new Date(viewYear, viewMonth, 1)),
    [i18n.language, viewYear, viewMonth],
  );

  const cells = useMemo(
    () => buildMonthGrid(viewYear, viewMonth, selectedDate, today),
    [viewYear, viewMonth, selectedDate, today],
  );

  const shiftMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };

  const applyParts = (year: number, month: number, day: number, hours: number, minutes: number) => {
    const next = new Date(year, month, day, hours, minutes, 0, 0).getTime();
    if (Number.isSafeInteger(next) && next >= 1) {
      onChange(next);
    }
  };

  const selectDay = (cell: CalendarCell) => {
    applyParts(cell.year, cell.month, cell.day, selectedDate.getHours(), selectedDate.getMinutes());
    if (!cell.inMonth) {
      setViewYear(cell.year);
      setViewMonth(cell.month);
    }
  };

  const applyQuickOffset = (daysDelta: number) => {
    const target = new Date(Date.now() + daysDelta * DAY_MS);
    setViewYear(target.getFullYear());
    setViewMonth(target.getMonth());
    setPickingMonth(false);
    applyParts(
      target.getFullYear(),
      target.getMonth(),
      target.getDate(),
      selectedDate.getHours(),
      selectedDate.getMinutes(),
    );
  };

  const commitTime = (rawHour: string, rawMinute: string) => {
    const h = Number.parseInt(rawHour, 10);
    const m = Number.parseInt(rawMinute, 10);
    const clampedH = Number.isFinite(h) ? Math.min(23, Math.max(0, h)) : selectedDate.getHours();
    const clampedM = Number.isFinite(m) ? Math.min(59, Math.max(0, m)) : selectedDate.getMinutes();
    setHourDraft(pad2(clampedH));
    setMinuteDraft(pad2(clampedM));
    applyParts(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate(), clampedH, clampedM);
  };

  const stepHour = (delta: number) => {
    const nextH = (selectedDate.getHours() + delta + 24) % 24;
    setHourDraft(pad2(nextH));
    applyParts(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate(), nextH, selectedDate.getMinutes());
  };

  const stepMinute = (delta: number) => {
    const nextM = (selectedDate.getMinutes() + delta + 60) % 60;
    setMinuteDraft(pad2(nextM));
    applyParts(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate(), selectedDate.getHours(), nextM);
  };

  return (
    <div className="flex items-center gap-2">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            id={id}
            type="button"
            disabled={disabled}
            aria-describedby={ariaDescribedBy}
            aria-invalid={ariaInvalid}
            className={cn(
              'flex h-8 min-w-0 flex-1 items-center justify-between gap-2 rounded-full border bg-[var(--surface-elevated)] px-3 text-left transition-colors',
              'focus-visible:border-[var(--text-tertiary-stone)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-soft)] disabled:cursor-not-allowed disabled:opacity-50',
              error
                ? 'border-[var(--error-fg)]'
                : open
                  ? 'border-[var(--text-tertiary-stone)] ring-2 ring-[var(--focus-ring-soft)]'
                  : 'border-[var(--border-default)] hover:border-[var(--text-tertiary-stone)]',
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              <Calendar size={13} className="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
              <span className="truncate font-mono text-12 tabular-nums text-[var(--text-primary)]">
                {formatTriggerValue(value)}
              </span>
            </span>
            <ChevronDown
              size={13}
              aria-hidden="true"
              className={cn(
                'shrink-0 text-[var(--text-tertiary)] transition-transform duration-150',
                open && 'rotate-180 text-[var(--text-secondary)]',
              )}
            />
          </button>
        </PopoverTrigger>

        <PopoverContent
          align="start"
          sideOffset={6}
          className="w-[292px] rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] p-3.5 text-[var(--text-primary)] shadow-[shadow:var(--shadow-menu)]"
        >
          {/* Quick backfill presets */}
          <div className="mb-3 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                onResetNow();
                const now = new Date();
                setViewYear(now.getFullYear());
                setViewMonth(now.getMonth());
                setPickingMonth(false);
              }}
              className={cn(
                'h-6 rounded-full px-2.5 text-11 font-medium transition-colors focus-visible:outline focus-visible:outline-[var(--focus-ring)]',
                !touched
                  ? 'bg-[var(--text-primary)] text-[var(--surface-elevated)]'
                  : 'bg-[var(--surface-chip)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              {t('umedaWork.datePicker.now')}
            </button>
            <button
              type="button"
              onClick={() => applyQuickOffset(-1)}
              className="h-6 rounded-full bg-[var(--surface-chip)] px-2.5 text-11 font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
            >
              {t('umedaWork.datePicker.yesterday')}
            </button>
            <button
              type="button"
              onClick={() => applyQuickOffset(-7)}
              className="h-6 rounded-full bg-[var(--surface-chip)] px-2.5 text-11 font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
            >
              {t('umedaWork.datePicker.weekAgo')}
            </button>
          </div>

          {/* Month / Year header */}
          <div className="mb-2.5 flex items-center justify-between gap-1">
            <button
              type="button"
              aria-label={t('umedaWork.datePicker.selectMonthYear')}
              aria-expanded={pickingMonth}
              onClick={() => setPickingMonth(prev => !prev)}
              className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-13 font-semibold tabular-nums text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
            >
              <span>{pickingMonth ? viewYear : monthTitle}</span>
              <ChevronDown
                size={13}
                aria-hidden="true"
                className={cn('text-[var(--text-secondary)] transition-transform duration-150', pickingMonth && 'rotate-180')}
              />
            </button>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                aria-label={pickingMonth ? t('umedaWork.datePicker.prevYear') : t('umedaWork.timeline.prevMonth')}
                onClick={() => (pickingMonth ? setViewYear(y => y - 1) : shiftMonth(-1))}
                className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
              >
                <ChevronLeft size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={pickingMonth ? t('umedaWork.datePicker.nextYear') : t('umedaWork.timeline.nextMonth')}
                onClick={() => (pickingMonth ? setViewYear(y => y + 1) : shiftMonth(1))}
                className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
              >
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          </div>

          {pickingMonth ? (
            <div className="grid grid-cols-3 gap-1.5 py-1">
              {monthNames.map((label, idx) => {
                const active = viewYear === selectedDate.getFullYear() && idx === selectedDate.getMonth();
                const current = viewYear === today.getFullYear() && idx === today.getMonth();
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setViewMonth(idx);
                      setPickingMonth(false);
                    }}
                    className={cn(
                      'h-8 rounded-lg text-12 font-medium transition-colors focus-visible:outline focus-visible:outline-[var(--focus-ring)]',
                      active
                        ? 'bg-[var(--text-primary)] text-[var(--surface-elevated)]'
                        : current
                          ? 'border border-[var(--accent-emphasis)] bg-[var(--surface-chip)] text-[var(--accent-emphasis)]'
                          : 'text-[var(--text-primary)] hover:bg-[var(--surface-hover)]',
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          ) : (
            <>
              {/* Weekday labels */}
              <div className="mb-1 grid grid-cols-7 text-center">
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

              {/* 6-row calendar grid */}
              <div className="grid grid-cols-7 gap-y-0.5" role="grid" aria-label={t('umedaWork.timeline.calendarLabel')}>
                {cells.map(cell => (
                  <button
                    key={cell.key}
                    type="button"
                    data-calendar-day={cell.key}
                    aria-pressed={cell.isSelected}
                    onClick={() => selectDay(cell)}
                    className="flex h-8 w-full items-center justify-center rounded-full transition-colors focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
                  >
                    <span
                      className={cn(
                        'flex h-7 w-7 items-center justify-center rounded-full font-mono text-12 leading-none tabular-nums transition-colors',
                        cell.isSelected
                          ? 'bg-[var(--text-primary)] font-semibold text-[var(--surface-elevated)]'
                          : cell.isToday
                            ? 'border border-[var(--accent-emphasis)] bg-[var(--surface-chip)] font-semibold text-[var(--accent-emphasis)] hover:bg-[var(--surface-hover)]'
                            : !cell.inMonth
                              ? 'text-[var(--text-placeholder)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-secondary)]'
                              : cell.isWeekend
                                ? 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]'
                                : 'text-[var(--text-primary)] hover:bg-[var(--surface-hover)]',
                      )}
                    >
                      {cell.day}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}

          {/* Time selector row */}
          <div className="mt-3 flex items-center justify-between gap-2 border-t border-[var(--border-default)] pt-3">
            <span className="inline-flex items-center gap-1.5 text-12 text-[var(--text-secondary)]">
              <Clock size={13} aria-hidden="true" />
              <span>{t('umedaWork.datePicker.time')}</span>
            </span>
            <div className="inline-flex items-center rounded-full border border-[var(--border-default)] bg-[var(--surface-elevated-soft)] px-2 py-0.5 font-mono text-12 tabular-nums text-[var(--text-primary)] focus-within:border-[var(--text-tertiary-stone)] focus-within:ring-2 focus-within:ring-[var(--focus-ring-soft)]">
              <input
                type="text"
                inputMode="numeric"
                aria-label={t('umedaWork.datePicker.hour')}
                maxLength={2}
                value={hourDraft}
                onFocus={event => event.currentTarget.select()}
                onChange={event => {
                  const digits = event.target.value.replace(/\D/g, '').slice(0, 2);
                  setHourDraft(digits);
                  if (digits.length === 2) {
                    const h = Number.parseInt(digits, 10);
                    if (h >= 0 && h <= 23) {
                      applyParts(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate(), h, selectedDate.getMinutes());
                    }
                  }
                }}
                onBlur={() => commitTime(hourDraft, minuteDraft)}
                onKeyDown={event => {
                  if (event.key === 'ArrowUp') { event.preventDefault(); stepHour(1); }
                  else if (event.key === 'ArrowDown') { event.preventDefault(); stepHour(-1); }
                  else if (event.key === 'Enter') { event.preventDefault(); commitTime(hourDraft, minuteDraft); }
                }}
                className="w-6 bg-transparent text-center text-[var(--text-primary)] outline-none"
              />
              <span className="px-0.5 text-[var(--text-tertiary)]" aria-hidden="true">:</span>
              <input
                type="text"
                inputMode="numeric"
                aria-label={t('umedaWork.datePicker.minute')}
                maxLength={2}
                value={minuteDraft}
                onFocus={event => event.currentTarget.select()}
                onChange={event => {
                  const digits = event.target.value.replace(/\D/g, '').slice(0, 2);
                  setMinuteDraft(digits);
                  if (digits.length === 2) {
                    const m = Number.parseInt(digits, 10);
                    if (m >= 0 && m <= 59) {
                      applyParts(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate(), selectedDate.getHours(), m);
                    }
                  }
                }}
                onBlur={() => commitTime(hourDraft, minuteDraft)}
                onKeyDown={event => {
                  if (event.key === 'ArrowUp') { event.preventDefault(); stepMinute(1); }
                  else if (event.key === 'ArrowDown') { event.preventDefault(); stepMinute(-1); }
                  else if (event.key === 'Enter') { event.preventDefault(); commitTime(hourDraft, minuteDraft); }
                }}
                className="w-6 bg-transparent text-center text-[var(--text-primary)] outline-none"
              />
            </div>
          </div>

          {/* Footer actions */}
          <div className="mt-3 flex items-center justify-between gap-2 border-t border-[var(--border-default)] pt-2.5">
            <button
              type="button"
              onClick={() => {
                onResetNow();
                const now = new Date();
                setViewYear(now.getFullYear());
                setViewMonth(now.getMonth());
                setPickingMonth(false);
              }}
              className="rounded-full px-2 py-1 text-12 font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-[var(--focus-ring)]"
            >
              {t('umedaWork.progressTimeNow')}
            </button>
            <Button
              size="sm"
              onClick={() => {
                commitTime(hourDraft, minuteDraft);
                setOpen(false);
              }}
            >
              {t('umedaWork.datePicker.done')}
            </Button>
          </div>
        </PopoverContent>
      </Popover>

      {touched && (
        <button
          type="button"
          disabled={disabled}
          onClick={onResetNow}
          className="shrink-0 rounded-full px-2.5 py-1 text-12 font-medium text-[var(--accent-emphasis)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline focus-visible:outline-[var(--focus-ring)] disabled:opacity-50"
        >
          {t('umedaWork.progressTimeNow')}
        </button>
      )}
    </div>
  );
}
