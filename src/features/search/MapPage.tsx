import * as React from 'react';
import { useSearchParams } from 'react-router-dom';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { Mailbox } from '@/components/illustrations';
import { ListingsMap, type MapListing } from '@/components/map/ListingsMap';
import { ListingCard } from '@/features/listings/ListingCard';
import { SearchBar } from './SearchBar';
import { FilterChips } from './FilterChips';
import { filtersToParams, parseFilters, useListingList, type SearchFilters } from './api';

/**
 * Map view (rail "Map"): Phase 1 search + filter chips (same URL params as Home), a list of results,
 * and an OpenStreetMap with clustered price pins. Clicking a pin shows that listing's card over the map.
 */
export function MapPage() {
  const [sp, setSp] = useSearchParams();
  const key = sp.toString();
  const filters = React.useMemo(() => parseFilters(new URLSearchParams(key)), [key]);
  const apply = (f: SearchFilters) => setSp(filtersToParams(f));
  const q = useListingList(filters);
  const [selected, setSelected] = React.useState<string | null>(null);
  const list = q.data ?? [];
  const pins: MapListing[] = React.useMemo(() => list
    .filter((l) => l.id && l.lat != null && l.lng != null)
    .map((l) => ({ id: l.id!, lat: l.lat!, lng: l.lng!, rent: l.rent_monthly, title: l.title ?? 'Home' })), [list]);
  const current = list.find((l) => l.id === selected);
  React.useEffect(() => { if (selected && !list.some((l) => l.id === selected)) setSelected(null); }, [list, selected]);

  return (
    <div className="flex flex-col md:h-screen">
      <div className="shrink-0 bg-surface-band px-4 pb-4 pt-4 sm:px-8 md:pt-5">
        <SearchBar value={filters} onSearch={apply} />
        <div className="-mx-4 mt-4 sm:-mx-8 md:mx-0"><FilterChips value={filters} onChange={apply} /></div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <section className="relative h-[55vh] shrink-0 md:order-2 md:h-auto md:flex-1" aria-label="Map">
          <ListingsMap listings={pins} selectedId={selected} onSelect={setSelected} className="h-full w-full" />
          {q.isLoading && <div className="absolute inset-0 grid place-items-center bg-white/40 text-sm text-ink-muted" aria-hidden>Loading homes…</div>}
          {current && (
            <div className="absolute bottom-4 left-4 z-[500] w-[min(300px,calc(100%-32px))] rounded-card bg-white p-3 shadow-pop" role="dialog" aria-label={`${current.title} on the map`}>
              <button type="button" onClick={() => setSelected(null)} aria-label="Close listing card"
                className="absolute right-1.5 top-1.5 z-10 grid h-9 w-9 place-items-center rounded-full bg-white/90 text-ink shadow-card hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                <X className="h-4 w-4" aria-hidden />
              </button>
              <ListingCard listing={current} />
            </div>
          )}
        </section>
        <section className="min-w-0 md:order-1 md:w-[440px] md:shrink-0 md:overflow-y-auto md:border-r md:border-line" aria-label="Homes">
          <h1 className="px-4 pb-1 pt-4 text-[18px] font-medium leading-6">
            {filters.where ? `Homes in ${filters.where}` : 'Homes on the map'}
          </h1>
          <p className="px-4 pb-2 text-sm text-ink-muted" aria-live="polite">
            {q.isSuccess ? `${list.length} ${list.length === 1 ? 'home' : 'homes'}${pins.length < list.length ? ` · ${list.length - pins.length} without a map location` : ''}` : ' '}
          </p>
          {q.isLoading ? (
            <div className="flex flex-col gap-3 px-4 pb-6">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[112px]" />)}</div>
          ) : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
            : !list.length ? <EmptyState illustration={<Mailbox />} title="No homes match your search" body="Try a different locality or remove a few filters." />
            : (
              <ul className="flex flex-col gap-1 px-2 pb-24 md:pb-6">
                {list.map((l) => (
                  <li key={l.id} className={cn('rounded-card transition-colors', selected === l.id && 'bg-primary-soft')}>
                    <div className="flex items-center">
                      <ListingCard listing={l} variant="compact" className="min-w-0 flex-1" />
                      {l.lat != null && (
                        <button type="button" onClick={() => setSelected(l.id)} aria-pressed={selected === l.id}
                          className="mr-2 shrink-0 rounded-full px-3 py-2 text-xs font-medium text-ink underline underline-offset-2 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                          Show on map<span className="sr-only">: {l.title}</span>
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
        </section>
      </div>
    </div>
  );
}
