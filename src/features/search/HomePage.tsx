import * as React from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Map as MapIcon } from 'lucide-react';
import { Button, EmptyState, ErrorState, Spinner } from '@/components/ui';
import { Mailbox } from '@/components/illustrations';
import { cn } from '@/lib/utils';
import { ListingCard, ListingCardSkeleton } from '@/features/listings/ListingCard';
import { SearchBar } from './SearchBar';
import { FilterChips } from './FilterChips';
import { Hold, useSwapTransition } from './gridTransition';
import { filtersToParams, PAGE_SIZE, parseFilters, useListingSearch, type SearchFilters } from './api';

const HAS_IO = typeof window !== 'undefined' && 'IntersectionObserver' in window;
const GRID = 'grid grid-cols-1 gap-x-4 gap-y-6 min-[480px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4';

/** S01 browse grid + S02 search. All search state lives in the URL, so it survives refresh and back/forward. */
export function HomePage() {
  const [sp, setSp] = useSearchParams();
  const key = sp.toString();
  const filters = React.useMemo(() => parseFilters(new URLSearchParams(key)), [key]);
  const apply = (f: SearchFilters) => setSp(filtersToParams(f));
  const q = useListingSearch(filters);
  const rows = React.useMemo(() => q.data?.pages.flatMap((p) => p.rows) ?? [], [q.data]);
  const total = q.data?.pages[0]?.total ?? 0;
  const hasFilters = key.length > 0;
  const results = React.useRef<HTMLDivElement>(null);
  // A new first page means a new result set (a filter was added or removed); more pages keep it.
  const swapping = useSwapTransition(q.data?.pages[0], results);
  // While the next filter loads, the current results stay on screen (dimmed after a beat).
  const stale = q.isPlaceholderData;
  const canLoadMore = !!q.hasNextPage && !q.isFetchingNextPage && !stale && !swapping;
  const sentinel = useInfiniteSentinel(() => { if (canLoadMore) q.fetchNextPage(); }, canLoadMore, rows.length);

  const view = q.isLoading ? (
    <div className={GRID} aria-busy>
      {Array.from({ length: 8 }).map((_, i) => <ListingCardSkeleton key={i} />)}
    </div>
  ) : q.isError && !rows.length ? (
    // A failed *next page* keeps the rows already shown (TanStack sets status=error but keeps data).
    <ErrorState error={q.error} onRetry={() => q.refetch()} />
  ) : !rows.length ? (
    <EmptyState illustration={<Mailbox />} title="No homes match your search" className={cn(stale && 'dw-stale')}
      body="Try a different locality, widen your budget or remove a few filters."
      action={hasFilters && <Button variant="secondary" onClick={() => setSp(new URLSearchParams())}>Clear search</Button>} />
  ) : (
    <>
      <div className={GRID} aria-busy={stale || undefined}>
        {/* The wrapper is what animates (gridTransition); the card inside it dims. It's opaque so
            text doesn't show through when cards cross each other mid-animation. */}
        {rows.map((l) => (
          <div key={l.id} data-vt-card={l.id ?? undefined} className="rounded-img bg-white">
            <ListingCard listing={l} className={cn(stale && 'dw-stale')} />
          </div>
        ))}
        {q.isFetchingNextPage && Array.from({ length: 4 }).map((_, i) => <ListingCardSkeleton key={`s${i}`} />)}
      </div>
      <div ref={sentinel} aria-hidden className="h-px" />
      {q.isFetchNextPageError && !stale && (
        <div className="mt-6 flex justify-center"><Button variant="secondary" onClick={() => q.fetchNextPage()}>Load more homes</Button></div>
      )}
      {q.hasNextPage && !q.isFetchingNextPage && !q.isFetchNextPageError && !HAS_IO && !stale && (
        <div className="mt-8 flex justify-center"><Button variant="secondary" onClick={() => q.fetchNextPage()}>Show more homes</Button></div>
      )}
      {q.isFetchingNextPage && <Spinner label="Loading more homes" className="p-4" />}
      {!q.hasNextPage && rows.length > PAGE_SIZE && (
        <p className="mt-10 text-center text-sm text-ink-muted">You've seen all {total} homes{filters.where ? ` in ${filters.where}` : ''}.</p>
      )}
    </>
  );

  return (
    <div>
      <div className="bg-surface-band px-4 pb-6 pt-4 sm:px-8 md:pb-6 md:pt-[30px]">
        <SearchBar value={filters} onSearch={apply} />
        <div className="-mx-4 mt-6 sm:-mx-8 md:mx-0 md:mt-10">
          <FilterChips value={filters} onChange={apply} />
        </div>
      </div>
      <div ref={results} className="relative mx-auto max-w-[1440px] px-4 pb-10 pt-6 sm:px-6">
        <h1 className="sr-only">{filters.where ? `Homes for rent in ${filters.where}` : 'Homes for rent'}</h1>
        <p className="sr-only" aria-live="polite">{q.isSuccess && !stale && !swapping ? `${total} ${total === 1 ? 'home' : 'homes'} found` : ''}</p>
        {/* While new results swap in, the previous view stays put so the transition can capture it. */}
        <Hold hold={swapping}>
          {stale && <div aria-hidden className="dw-progress" />}
          {view}
        </Hold>
      </div>
      {/* The mobile tab bar has no room for Map, so phones get the floating toggle instead (same filters). */}
      <Link to={{ pathname: '/map', search: key ? `?${key}` : '' }}
        className="fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] left-1/2 z-40 flex h-11 -translate-x-1/2 items-center gap-2 rounded-full bg-ink px-5 text-sm font-medium text-white shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 md:hidden">
        <MapIcon className="h-4 w-4" aria-hidden />Map
      </Link>
    </div>
  );
}

/**
 * Calls `onHit` when the sentinel is within 600px of the viewport. The observer is
 * re-created after each page (`version`) so a sentinel that is still visible fires again.
 */
function useInfiniteSentinel(onHit: () => void, enabled: boolean, version: number) {
  const cb = React.useRef(onHit);
  cb.current = onHit;
  const [el, setEl] = React.useState<HTMLDivElement | null>(null);
  React.useEffect(() => {
    if (!el || !enabled || !HAS_IO) return;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) cb.current(); }, { rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [el, enabled, version]);
  return setEl;
}
