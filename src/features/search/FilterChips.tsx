import * as React from 'react';
import { Check, SlidersHorizontal } from 'lucide-react';
import { cn, formatINR } from '@/lib/utils';
import { Button, Dialog, DialogContent, DialogFooter, RangeSlider, Switch } from '@/components/ui';
import { BUDGET_MAX, BUDGET_MIN, EMPTY_FILTERS, useListingCount, type Furnishing, type PropertyType, type SearchFilters } from './api';

const TYPE_CHIPS: { value: PropertyType; label: string }[] = [
  { value: 'HOME', label: 'Home' }, { value: 'FLAT', label: 'Flat' }, { value: 'SHARED', label: 'Shared' },
];
const TAG_CHIPS = [
  { value: 'FAMILY', label: 'Family' }, { value: 'PARKING', label: 'Parking' }, { value: 'NEAR_METRO', label: 'Nearby metro' },
];
const BHK_OPTIONS = [{ value: 1, label: '1 BHK' }, { value: 2, label: '2 BHK' }, { value: 3, label: '3 BHK' }, { value: 4, label: '4+ BHK' }];
const FURNISHING_OPTIONS: { value: Furnishing; label: string }[] = [
  { value: 'FULLY', label: 'Fully furnished' }, { value: 'SEMI', label: 'Semi furnished' }, { value: 'UNFURNISHED', label: 'Unfurnished' },
];

/** Pill chip (S01): grey outline; selected = primary-soft fill + primary outline, plus a check so colour isn't the only signal. */
export function Chip({ on, onClick, children, className, ...rest }: {
  on: boolean; onClick: () => void; children: React.ReactNode; className?: string;
} & React.AriaAttributes) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} {...rest}
      className={cn('inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full border px-4 text-body transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
        on ? 'border-primary bg-primary-soft text-primary' : 'border-[#BDBDBD] bg-transparent text-ink hover:border-ink', className)}>
      {on && <Check className="h-4 w-4" aria-hidden />}
      {children}
    </button>
  );
}

const toggle = <T,>(arr: T[], v: T) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
/** Number of filters set via the modal (the Filters chip badge). */
const modalCount = (f: SearchFilters) =>
  f.types.length + f.bhk.length + f.furnishing.length + f.tags.length + (f.min != null || f.max != null ? 1 : 0);

/** S01 filter chips: Filters | Home, Flat, Shared, Family, Parking, Nearby metro. Chips apply immediately. */
export function FilterChips({ value, onChange }: { value: SearchFilters; onChange: (f: SearchFilters) => void }) {
  const [open, setOpen] = React.useState(false);
  const count = modalCount(value);
  return (
    <div className="flex items-center gap-3 overflow-x-auto px-4 py-1 [scrollbar-width:none] md:justify-center md:px-0" role="toolbar" aria-label="Filters">
      <Chip on={false} onClick={() => setOpen(true)} aria-haspopup="dialog" className={cn(count > 0 && 'border-ink')}>
        <SlidersHorizontal className="h-4 w-4 md:hidden" aria-hidden />Filters
        {count > 0 && <span className="grid h-5 min-w-5 place-items-center rounded-full bg-ink px-1.5 text-xs text-white" aria-label={`${count} applied`}>{count}</span>}
      </Chip>
      <span aria-hidden className="h-7 w-px shrink-0 bg-[#BDBDBD]" />
      {TYPE_CHIPS.map((c) => (
        <Chip key={c.value} on={value.types.includes(c.value)} onClick={() => onChange({ ...value, types: toggle(value.types, c.value) })}>{c.label}</Chip>
      ))}
      {TAG_CHIPS.map((c) => (
        <Chip key={c.value} on={value.tags.includes(c.value)} onClick={() => onChange({ ...value, tags: toggle(value.tags, c.value) })}>{c.label}</Chip>
      ))}
      <FiltersDialog open={open} onOpenChange={setOpen} value={value} onApply={(f) => { onChange(f); setOpen(false); }} />
    </div>
  );
}

function FiltersDialog({ open, onOpenChange, value, onApply }: {
  open: boolean; onOpenChange: (o: boolean) => void; value: SearchFilters; onApply: (f: SearchFilters) => void;
}) {
  const [draft, setDraft] = React.useState(value);
  React.useEffect(() => { if (open) setDraft(value); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const count = useListingCount(draft, open);
  const range: [number, number] = [draft.min ?? BUDGET_MIN, draft.max ?? BUDGET_MAX];
  const parking = draft.tags.includes('PARKING');

  const clearAll = () => setDraft({ ...EMPTY_FILTERS, where: draft.where, moveIn: draft.moveIn });
  const showLabel = count.isLoading ? 'Show homes' : count.isError ? 'Show homes'
    : count.data === 0 ? 'No homes match' : `Show ${count.data} ${count.data === 1 ? 'home' : 'homes'}`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Filters" size="md" layout="centered">
        <div className="flex flex-col divide-y divide-line px-6">
          <Section title="Property type">
            <OptionGrid options={TYPE_CHIPS} selected={draft.types} onToggle={(v) => setDraft({ ...draft, types: toggle(draft.types, v) })} />
          </Section>
          <Section title="Bedrooms">
            <div className="flex flex-wrap gap-2">
              {BHK_OPTIONS.map((o) => (
                <Chip key={o.value} on={draft.bhk.includes(o.value)} onClick={() => setDraft({ ...draft, bhk: toggle(draft.bhk, o.value) })}>{o.label}</Chip>
              ))}
            </div>
          </Section>
          <Section title="Furnishing">
            <OptionGrid options={FURNISHING_OPTIONS} selected={draft.furnishing} onToggle={(v) => setDraft({ ...draft, furnishing: toggle(draft.furnishing, v) })} />
          </Section>
          <Section title="Monthly rent">
            <RangeSlider aria-label="Monthly rent range" min={BUDGET_MIN} max={BUDGET_MAX} step={1000} minStepsBetweenThumbs={1} value={range}
              onValueChange={([a, b]) => setDraft({ ...draft, min: a === BUDGET_MIN && b === BUDGET_MAX ? undefined : a, max: a === BUDGET_MIN && b === BUDGET_MAX ? undefined : b })} />
            <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
              <div className="rounded-input border border-line px-3.5 py-2"><span className="block text-xs text-ink-muted">Minimum</span>{formatINR(range[0])}</div>
              <div className="rounded-input border border-line px-3.5 py-2"><span className="block text-xs text-ink-muted">Maximum</span>{formatINR(range[1])}{range[1] === BUDGET_MAX && '+'}</div>
            </div>
          </Section>
          <Section title="Parking">
            <label className="flex min-h-[44px] items-center justify-between gap-4 text-body">
              Parking available
              <Switch checked={parking} onCheckedChange={(c) => setDraft({ ...draft, tags: c ? [...draft.tags.filter((t) => t !== 'PARKING'), 'PARKING'] : draft.tags.filter((t) => t !== 'PARKING') })} />
            </label>
          </Section>
          <Section title="Good for">
            <div className="flex flex-wrap gap-2">
              {TAG_CHIPS.filter((t) => t.value !== 'PARKING').map((c) => (
                <Chip key={c.value} on={draft.tags.includes(c.value)} onClick={() => setDraft({ ...draft, tags: toggle(draft.tags, c.value) })}>{c.label}</Chip>
              ))}
            </div>
          </Section>
        </div>
        <DialogFooter className="sticky bottom-0 bg-white">
          <Button variant="link" onClick={clearAll}>Clear all</Button>
          <Button onClick={() => onApply(draft)} loading={count.isFetching && count.data == null} aria-live="polite">{showLabel}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <fieldset className="py-6">
      <legend className="float-left mb-1 w-full text-h3">{title}</legend>
      {hint && <p className="clear-both mb-3 text-xs text-ink-muted">{hint}</p>}
      <div className={cn('clear-both', !hint && 'pt-3')}>{children}</div>
    </fieldset>
  );
}

function OptionGrid<T extends string>({ options, selected, onToggle }: { options: { value: T; label: string }[]; selected: T[]; onToggle: (v: T) => void }) {
  return (
    <div className="grid gap-2 sm:grid-cols-3">
      {options.map((it) => {
        const on = selected.includes(it.value);
        return (
          <button key={it.value} type="button" aria-pressed={on} onClick={() => onToggle(it.value)}
            className={cn('flex min-h-[52px] items-center justify-between rounded-card border px-4 text-sm transition-colors',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
              on ? 'border-primary bg-primary-soft text-primary' : 'border-line hover:border-ink/40')}>
            {it.label}{on && <Check className="h-4 w-4" aria-hidden />}
          </button>
        );
      })}
    </div>
  );
}
