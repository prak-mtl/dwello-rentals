import * as React from 'react';
import * as Popover from '@radix-ui/react-popover';
import { addDays, format, parseISO } from 'date-fns';
import { Loader2, Map as MapIcon, MapPin, Search, Wallet, X } from 'lucide-react';
import { cn, formatINR, todayIST } from '@/lib/utils';
import { RangeSlider } from '@/components/ui';
import { MonthCalendar } from './MonthCalendar';
import { BUDGET_MAX, BUDGET_MIN, nearestPlace, usePlaces, type Place, type SearchFilters } from './api';
import { getRecentPlaces, pushRecentPlace } from './localities';

type Field = 'where' | 'budget' | 'movein';
const PRESETS: [number, number][] = [[5000, 15000], [15000, 25000], [25000, 55000]];

/**
 * S01/S02 search bar: Where / Budget / Move-in date (no guest count: conflict #6).
 * Idle: white pill. While a field is open the bar turns grey and the active field
 * becomes a raised white pill with a ✕ to clear it.
 */
export function SearchBar({ value, onSearch }: { value: SearchFilters; onSearch: (f: SearchFilters) => void }) {
  const [draft, setDraft] = React.useState(value);
  const [active, setActive] = React.useState<Field | null>(null);
  const formRef = React.useRef<HTMLFormElement>(null);
  // Keep the draft in sync when the URL changes (back/forward, chip clicks, clear search).
  React.useEffect(() => setDraft(value), [value]);

  const submit = (next = draft) => {
    setActive(null);
    if (next.where) pushRecentPlace(next.where);
    onSearch(next);
  };
  const budgetLabel = draft.min == null && draft.max == null ? undefined
    : `${formatINR(draft.min ?? BUDGET_MIN)} – ${formatINR(draft.max ?? BUDGET_MAX)}`;
  const isInsideBar = (t: EventTarget | null) => !!t && !!formRef.current?.contains(t as Node);
  /** Open the next field and move keyboard focus onto its trigger (S02 flow: Where → Budget → Move-in). */
  const advance = (f: Field) => {
    setActive(f);
    requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>(`[data-seg="${f}"]`)?.focus({ preventScroll: true }));
  };

  return (
    <form ref={formRef} role="search" aria-label="Search homes" onSubmit={(e) => { e.preventDefault(); submit(); }}
      className={cn('mx-auto flex w-full max-w-[956px] flex-col gap-1 rounded-[28px] border border-[#DDDDDD] p-2 transition-colors',
        'md:h-[62px] md:flex-row md:items-center md:gap-0 md:rounded-full md:p-0',
        active ? 'bg-[#EBEBEB]' : 'bg-white')}>
      {/* Where: the field itself is the input (S02 "Where - input") */}
      <WhereField value={draft.where} active={active === 'where'} isInsideBar={isInsideBar}
        onOpenChange={(o) => setActive(o ? 'where' : null)}
        onType={(w) => setDraft((d) => ({ ...d, where: w || undefined }))}
        onPick={(w) => { setDraft((d) => ({ ...d, where: w })); advance('budget'); }}
        onEnter={() => submit()} />
      <Divider hidden={active === 'where' || active === 'budget'} />
      <Segment label="Budget" field="budget" active={active} setActive={setActive} isInsideBar={isInsideBar}
        display={budgetLabel} placeholder="Add budget" onClear={() => setDraft((d) => ({ ...d, min: undefined, max: undefined }))}>
        <BudgetPanel min={draft.min} max={draft.max}
          onPreset={(min, max) => { setDraft((d) => ({ ...d, min, max })); advance('movein'); }}
          onChange={(min, max) => setDraft((d) => ({ ...d, min, max }))} />
      </Segment>
      <Divider hidden={active === 'budget' || active === 'movein'} />
      <Segment label="Move-in date" field="movein" active={active} setActive={setActive} isInsideBar={isInsideBar}
        display={draft.moveIn ? format(parseISO(draft.moveIn), 'EEE, d MMM yyyy') : undefined} placeholder="Add your move-in date"
        onClear={() => setDraft((d) => ({ ...d, moveIn: undefined }))}>
        <div className="p-6">
          <MonthCalendar value={draft.moveIn} minDate={todayIST()} maxDate={format(addDays(parseISO(todayIST()), 365), 'yyyy-MM-dd')}
            onChange={(d) => { setDraft((x) => ({ ...x, moveIn: d })); setActive(null); }} />
        </div>
      </Segment>
      <button type="submit" aria-label="Search"
        className={cn('mt-1 flex h-12 shrink-0 items-center justify-center gap-2 rounded-full bg-primary px-5 text-white transition-colors hover:bg-primary-hover',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 md:mr-[7px] md:mt-0 md:w-12 md:px-0')}>
        <Search className="h-5 w-5" aria-hidden /><span className="md:sr-only">Search</span>
      </button>
    </form>
  );
}

/** S01 shows no visible separators; keep a thin gap so the raised active pill doesn't touch its neighbour. */
function Divider({ hidden }: { hidden?: boolean }) {
  return <span aria-hidden className={cn('hidden w-1 shrink-0 md:block', hidden && 'md:invisible')} />;
}

const segmentShell = (isActive: boolean) => cn(
  'relative flex min-w-0 flex-1 items-center rounded-[20px] md:h-full md:rounded-full',
  isActive ? 'bg-white shadow-[0_4px_16px_rgba(0,0,0,.12)]' : 'hover:bg-black/[0.04]');

const popoverClass = 'z-50 overflow-hidden rounded-card bg-white shadow-pop outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-top-1';

function ClearButton({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <button type="button" onClick={onClear} aria-label={`Clear ${label}`}
      className="absolute right-3 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-full text-ink hover:bg-surface-band focus-visible:ring-2 focus-visible:ring-primary">
      <X className="h-4 w-4" aria-hidden />
    </button>
  );
}

function Segment({ label, field, active, setActive, display, placeholder, onClear, isInsideBar, children }: {
  label: string; field: Field; active: Field | null; setActive: (f: Field | null) => void; isInsideBar: (t: EventTarget | null) => boolean;
  display?: string; placeholder: string; onClear: () => void; children: React.ReactNode;
}) {
  const isActive = active === field;
  return (
    <Popover.Root open={isActive} onOpenChange={(o) => setActive(o ? field : null)}>
      <Popover.Anchor asChild>
        <div className={segmentShell(isActive)}>
          <Popover.Trigger asChild>
            <button type="button" data-seg={field} aria-label={`${label}: ${display ?? placeholder}`}
              className="flex min-h-[52px] w-full min-w-0 flex-col justify-center rounded-[20px] px-6 pr-11 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary md:h-full md:rounded-full md:pl-8">
              <span className="text-sm font-medium text-ink">{label}</span>
              <span className={cn('truncate text-body', display ? 'text-ink' : 'text-ink-muted')}>{display ?? placeholder}</span>
            </button>
          </Popover.Trigger>
          {display && isActive && <ClearButton label={label} onClear={onClear} />}
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content align={field === 'movein' ? 'end' : 'start'} sideOffset={12}
          className={cn(popoverClass, 'w-[calc(100vw-32px)]', field === 'movein' ? 'max-w-[368px]' : 'max-w-[340px]')}
          onOpenAutoFocus={(e) => e.preventDefault()}
          // Don't bounce focus back to this trigger on close: that would count as "focus outside" for the next field's popover.
          onCloseAutoFocus={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => { if (isInsideBar(e.target)) e.preventDefault(); }}>
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

type Option = { id: string; label: string; sub?: string; kind: 'nearby' | 'place'; value?: string };

/** Where: combobox over published-listing localities + cities, recents and "Nearby location". */
function WhereField({ value, active, onOpenChange, onType, onPick, onEnter, isInsideBar }: {
  value?: string; active: boolean; onOpenChange: (o: boolean) => void; onType: (w: string) => void;
  onPick: (w: string) => void; onEnter: () => void; isInsideBar: (t: EventTarget | null) => boolean;
}) {
  const places = usePlaces();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [recent, setRecent] = React.useState<string[]>([]);
  const [highlight, setHighlight] = React.useState(-1);
  const [locating, setLocating] = React.useState(false);
  const [geoError, setGeoError] = React.useState<string>();
  React.useEffect(() => { if (active) { setRecent(getRecentPlaces()); setHighlight(-1); setGeoError(undefined); } }, [active]);

  const q = (value ?? '').trim().toLowerCase();
  const all = places.data ?? [];
  const placeLabel = (p: Place) => p.name;
  const placeSub = (p: Place) => (p.kind === 'city' ? 'City' : p.city);

  const options: Option[] = React.useMemo(() => {
    const out: Option[] = [{ id: 'nearby', label: 'Nearby location', kind: 'nearby' }];
    if (!q) {
      const seen = new Set<string>();
      for (const r of recent) { seen.add(r.toLowerCase()); out.push({ id: `r:${r}`, label: r, kind: 'place', value: r }); }
      for (const p of all) {
        if (out.length >= 6) break;
        if (seen.has(p.name.toLowerCase())) continue;
        out.push({ id: `p:${p.kind}:${p.name}`, label: placeLabel(p), sub: placeSub(p), kind: 'place', value: p.name });
      }
    } else {
      const matches = all.filter((p) => p.name.toLowerCase().includes(q) || (p.kind === 'locality' && p.city.toLowerCase().includes(q)));
      matches.sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q)));
      for (const p of matches.slice(0, 7)) out.push({ id: `p:${p.kind}:${p.name}`, label: placeLabel(p), sub: placeSub(p), kind: 'place', value: p.name });
    }
    return out;
  }, [q, all, recent]); // eslint-disable-line react-hooks/exhaustive-deps

  const nearby = () => {
    if (!('geolocation' in navigator)) { setGeoError('Location is not available on this device.'); return; }
    setLocating(true); setGeoError(undefined);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const p = nearestPlace(all, pos.coords.latitude, pos.coords.longitude);
        if (p) onPick(p.name); else setGeoError('No Dwello homes near you yet.');
      },
      (err) => {
        setLocating(false);
        setGeoError(err.code === err.PERMISSION_DENIED ? 'Allow location access in your browser to use this.' : "We couldn't find your location. Try typing a place.");
      },
      { timeout: 10000, maximumAge: 5 * 60_000 });
  };
  const choose = (o: Option) => (o.kind === 'nearby' ? nearby() : o.value && onPick(o.value));

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!active) { onOpenChange(true); return; }
      const n = options.length;
      setHighlight((h) => (e.key === 'ArrowDown' ? (h + 1) % n : h <= 0 ? n - 1 : h - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (active && highlight >= 0 && options[highlight]) choose(options[highlight]);
      else onEnter();
    } else if (e.key === 'Escape' && active) {
      e.preventDefault(); onOpenChange(false);
    }
  };

  const listId = 'where-listbox';
  return (
    <Popover.Root open={active} onOpenChange={onOpenChange}>
      <Popover.Anchor asChild>
        <div className={segmentShell(active)}>
          <label className="flex min-h-[52px] w-full min-w-0 cursor-text flex-col justify-center rounded-[20px] px-6 pr-11 md:h-full md:rounded-full md:pl-8">
            <span className="text-sm font-medium text-ink">Where</span>
            <input ref={inputRef} value={value ?? ''} placeholder="Search location" autoComplete="off" spellCheck={false}
              role="combobox" aria-expanded={active} aria-controls={listId} aria-autocomplete="list"
              aria-activedescendant={active && highlight >= 0 ? `where-opt-${highlight}` : undefined}
              onFocus={() => onOpenChange(true)}
              onChange={(e) => { onType(e.target.value); setHighlight(-1); if (!active) onOpenChange(true); }}
              onKeyDown={onKeyDown}
              className="w-full min-w-0 truncate bg-transparent text-body text-ink placeholder:text-ink-muted focus:outline-none focus-visible:ring-0 focus-visible:ring-offset-0" />
          </label>
          {value && active && <ClearButton label="Where" onClear={() => { onType(''); inputRef.current?.focus(); }} />}
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={12} className={cn(popoverClass, 'w-[calc(100vw-32px)] max-w-[360px] py-4')}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          // The input lives outside the popover content; focusing it must not count as "focus outside".
          onFocusOutside={(e) => { if (e.target === inputRef.current) e.preventDefault(); }}
          onPointerDownOutside={(e) => { if (isInsideBar(e.target)) e.preventDefault(); }}>
          <ul id={listId} role="listbox" aria-label="Places">
            {options.map((o, i) => (
              <li key={o.id} id={`where-opt-${i}`} role="option" aria-selected={i === highlight}
                onMouseEnter={() => setHighlight(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(o)}
                className={cn('flex min-h-[68px] cursor-pointer items-center gap-4 px-6', i === highlight && 'bg-surface-muted')}>
                <span className="grid h-12 w-12 shrink-0 place-items-center rounded-[10px] border border-line bg-white text-ink">
                  {o.kind === 'nearby'
                    ? (locating ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <MapIcon className="h-5 w-5" aria-hidden />)
                    : <MapPin className="h-5 w-5" aria-hidden />}
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-body text-ink">{o.label}</span>
                  {o.kind === 'nearby' && (locating || geoError) && (
                    <span className={cn('block text-xs', geoError ? 'text-danger' : 'text-ink-muted')} role={geoError ? 'alert' : undefined}>
                      {locating ? 'Finding homes near you…' : geoError}
                    </span>
                  )}
                  {o.sub && <span className="block truncate text-xs text-ink-muted">{o.sub}</span>}
                </span>
              </li>
            ))}
            {places.isLoading && <li className="px-6 py-3 text-sm text-ink-muted">Loading places…</li>}
            {!places.isLoading && q && options.length === 1 && (
              <li className="px-6 py-3 text-sm text-ink-muted">No matching places. Press Enter to search for “{value}”.</li>
            )}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** S02 Budget: "I am flexible", three presets and a dual-handle ₹5,000–₹2,00,000 range. */
function BudgetPanel({ min, max, onChange, onPreset }: {
  min?: number; max?: number; onChange: (min?: number, max?: number) => void; onPreset: (min?: number, max?: number) => void;
}) {
  const flexible = min == null && max == null;
  const range: [number, number] = [min ?? BUDGET_MIN, max ?? BUDGET_MAX];
  const row = (on: boolean) => cn('flex min-h-[68px] w-full items-center gap-4 px-6 text-left text-body text-ink transition-colors',
    'hover:bg-surface-muted focus-visible:outline-none focus-visible:bg-surface-muted', on && 'bg-primary-soft hover:bg-primary-soft');
  const tile = (on: boolean) => cn('grid h-12 w-12 shrink-0 place-items-center rounded-[10px] border bg-white',
    on ? 'border-primary text-primary' : 'border-line text-ink');
  return (
    <div className="py-4">
      <div role="group" aria-label="Budget options">
        <button type="button" aria-pressed={flexible} className={row(flexible)} onClick={() => onPreset(undefined, undefined)}>
          <span className={tile(flexible)}><Wallet className="h-5 w-5" aria-hidden /></span>I am flexible with budget
        </button>
        {PRESETS.map(([a, b]) => {
          const on = min === a && max === b;
          return (
            <button key={a} type="button" aria-pressed={on} className={row(on)} onClick={() => onPreset(a, b)}>
              <span className={tile(on)}><Wallet className="h-5 w-5" aria-hidden /></span>{formatINR(a)} – {formatINR(b)}
            </button>
          );
        })}
      </div>
      <div className="px-6 pb-2 pt-5">
        <p id="budget-range-label" className="mb-3 text-sm text-ink">Add custom range</p>
        <RangeSlider aria-labelledby="budget-range-label" min={BUDGET_MIN} max={BUDGET_MAX} step={1000} minStepsBetweenThumbs={1} value={range}
          onValueChange={([a, b]) => onChange(a, b)} />
        <p className="mt-3 text-sm text-ink" aria-live="polite">{formatINR(range[0])} – {formatINR(range[1])}</p>
      </div>
    </div>
  );
}
