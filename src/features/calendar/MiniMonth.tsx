import * as React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { addMonths, eachDayOfInterval, endOfMonth, endOfWeek, format, isSameMonth, startOfMonth, startOfWeek } from 'date-fns';
import { cn } from '@/lib/utils';

/**
 * Small month grid (S02 style). Days are yyyy-MM-dd strings in IST.
 * Past dates greyed (when disablePast), today in blue text, selected in a grey circle, dots for marked days.
 */
export function MiniMonth({ value, onChange, today, marked, disablePast, maxDate }: {
  value: string | null; onChange: (d: string) => void; today: string; marked?: Set<string>; disablePast?: boolean; maxDate?: string;
}) {
  const [month, setMonth] = React.useState(() => startOfMonth(new Date((value ?? today) + 'T00:00:00')));
  const days = eachDayOfInterval({ start: startOfWeek(month, { weekStartsOn: 1 }), end: endOfWeek(endOfMonth(month), { weekStartsOn: 1 }) });
  return (
    <div className="w-full max-w-[320px]">
      <div className="mb-2 flex items-center justify-between">
        <button type="button" aria-label="Previous month" onClick={() => setMonth((m) => addMonths(m, -1))} className="grid h-11 w-11 place-items-center rounded-full hover:bg-surface-muted"><ChevronLeft className="h-5 w-5" /></button>
        <p className="font-semibold" aria-live="polite">{format(month, 'MMMM yyyy')}</p>
        <button type="button" aria-label="Next month" onClick={() => setMonth((m) => addMonths(m, 1))} className="grid h-11 w-11 place-items-center rounded-full hover:bg-surface-muted"><ChevronRight className="h-5 w-5" /></button>
      </div>
      <div className="grid grid-cols-7 text-center text-xs text-ink-muted" aria-hidden>{['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => <span key={i} className="py-1">{d}</span>)}</div>
      <div className="grid grid-cols-7" role="grid">
        {days.map((d) => {
          const key = format(d, 'yyyy-MM-dd');
          const out = !isSameMonth(d, month);
          const disabled = (disablePast && key < today) || (!!maxDate && key > maxDate);
          const selected = key === value;
          return (
            <button key={key} type="button" disabled={disabled} onClick={() => onChange(key)} aria-pressed={selected}
              aria-label={format(d, 'EEEE d MMMM yyyy')}
              className={cn('relative mx-auto grid h-10 w-10 place-items-center rounded-full text-sm',
                out && 'text-ink-muted/50', disabled ? 'cursor-not-allowed text-ink-muted/40 line-through' : 'hover:bg-surface-muted',
                key === today && !selected && 'font-semibold text-primary', selected && 'bg-surface-band font-semibold')}>
              {format(d, 'd')}
              {marked?.has(key) && <span aria-hidden className="absolute bottom-1 h-1 w-1 rounded-full bg-primary" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
