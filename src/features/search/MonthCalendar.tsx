import * as React from 'react';
import { addDays, addMonths, endOfMonth, format, getDay, parseISO, startOfMonth } from 'date-fns';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn, todayIST } from '@/lib/utils';

const WEEKDAYS = [['S', 'Sunday'], ['M', 'Monday'], ['T', 'Tuesday'], ['W', 'Wednesday'], ['T', 'Thursday'], ['F', 'Friday'], ['S', 'Saturday']] as const;

/**
 * S02 month calendar. Dates are plain IST calendar days (yyyy-MM-dd).
 * Month title left, chevrons right; past/out-of-range dates greyed and disabled,
 * today in blue text, selected date in a grey circle. Arrow keys move focus by day/week.
 */
export function MonthCalendar({ value, onChange, minDate, maxDate, className }: {
  value?: string; onChange: (d: string) => void; minDate?: string; maxDate?: string; className?: string;
}) {
  const today = todayIST();
  const min = minDate ?? today;
  const [month, setMonth] = React.useState(() => startOfMonth(parseISO(value && value >= min ? value : min)));
  const [focusDay, setFocusDay] = React.useState<string | null>(null);
  const gridRef = React.useRef<HTMLDivElement>(null);

  const first = startOfMonth(month);
  const days: (string | null)[] = Array.from({ length: getDay(first) }, () => null);
  for (let d = first; d <= endOfMonth(month); d = addDays(d, 1)) days.push(format(d, 'yyyy-MM-dd'));
  const canPrev = format(month, 'yyyy-MM') > min.slice(0, 7);
  const canNext = !maxDate || format(month, 'yyyy-MM') < maxDate.slice(0, 7);
  const isDisabled = (d: string) => d < min || (!!maxDate && d > maxDate);

  // Roving tab stop: selected day, else today, else first enabled day of the month.
  const enabledDays = days.filter((d): d is string => !!d && !isDisabled(d));
  const tabStop = [focusDay, value, today].find((d) => d && enabledDays.includes(d)) ?? enabledDays[0];

  React.useEffect(() => {
    if (!focusDay) return;
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-day="${focusDay}"]`)?.focus();
  }, [focusDay, month]);

  const onKeyDown = (e: React.KeyboardEvent, d: string) => {
    const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (!delta) return;
    e.preventDefault();
    const next = format(addDays(parseISO(d), delta), 'yyyy-MM-dd');
    if (isDisabled(next)) return;
    if (next.slice(0, 7) !== d.slice(0, 7)) setMonth(startOfMonth(parseISO(next)));
    setFocusDay(next);
  };

  return (
    <div className={cn('w-full max-w-[320px]', className)}>
      <div className="mb-3 flex items-center justify-between pl-1">
        <p className="text-body font-semibold text-ink" aria-live="polite">{format(month, 'MMMM yyyy')}</p>
        <div className="flex items-center">
          <button type="button" aria-label="Previous month" disabled={!canPrev} onClick={() => { setFocusDay(null); setMonth((m) => addMonths(m, -1)); }}
            className="grid h-10 w-10 place-items-center rounded-full text-ink hover:bg-surface-muted disabled:pointer-events-none disabled:opacity-30">
            <ChevronLeft className="h-5 w-5" aria-hidden />
          </button>
          <button type="button" aria-label="Next month" disabled={!canNext} onClick={() => { setFocusDay(null); setMonth((m) => addMonths(m, 1)); }}
            className="grid h-10 w-10 place-items-center rounded-full text-ink hover:bg-surface-muted disabled:pointer-events-none disabled:opacity-30">
            <ChevronRight className="h-5 w-5" aria-hidden />
          </button>
        </div>
      </div>
      <div className="grid grid-cols-7 text-center text-sm text-ink" role="row">
        {WEEKDAYS.map(([d, full], i) => <abbr key={i} title={full} className="py-1.5 no-underline" role="columnheader">{d}</abbr>)}
      </div>
      <div ref={gridRef} className="grid grid-cols-7 gap-y-1" role="grid" aria-label={format(month, 'MMMM yyyy')}>
        {days.map((d, i) => {
          if (!d) return <span key={`b${i}`} aria-hidden />;
          const disabled = isDisabled(d);
          const selected = d === value;
          const isToday = d === today;
          return (
            <button key={d} type="button" data-day={d} disabled={disabled} tabIndex={d === tabStop ? 0 : -1}
              onClick={() => onChange(d)} onKeyDown={(e) => onKeyDown(e, d)} onFocus={() => setFocusDay(d)}
              aria-label={`${format(parseISO(d), 'EEEE d MMMM yyyy')}${isToday ? ', today' : ''}`} aria-pressed={selected}
              aria-current={isToday ? 'date' : undefined}
              className={cn('mx-auto grid h-10 w-10 place-items-center rounded-full text-sm transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                disabled ? 'cursor-not-allowed text-ink-muted/50' : 'text-ink hover:bg-surface-band',
                isToday && !disabled && 'font-medium text-primary',
                selected && 'bg-line font-semibold text-ink hover:bg-line')}>
              {Number(d.slice(8))}
            </button>
          );
        })}
      </div>
    </div>
  );
}
