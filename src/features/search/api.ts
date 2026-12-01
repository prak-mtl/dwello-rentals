import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { supabase, unwrap } from '@/lib/supabase';
import type { Enums, Views } from '@/lib/database.types';

export type ListingCardRow = Views<'listing_cards'>;
export type PropertyType = Enums<'property_type'>;
export type Furnishing = 'FULLY' | 'SEMI' | 'UNFURNISHED';
export type SearchFilters = {
  where?: string;
  min?: number;
  max?: number;
  moveIn?: string; // yyyy-MM-dd
  types: PropertyType[];
  /** 1–4; 4 means "4+" */
  bhk: number[];
  furnishing: Furnishing[];
  /** FAMILY | PARKING | NEAR_METRO */
  tags: string[];
};

export const BUDGET_MIN = 5000;
export const BUDGET_MAX = 200000;
export const PAGE_SIZE = 12;

const PROPERTY_TYPES: PropertyType[] = ['HOME', 'FLAT', 'SHARED'];
const FURNISHINGS: Furnishing[] = ['FULLY', 'SEMI', 'UNFURNISHED'];
const TAGS = ['FAMILY', 'PARKING', 'NEAR_METRO'];

const num = (v: string | null) => (v && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);
const clampBudget = (n?: number) => (n == null ? undefined : Math.min(BUDGET_MAX, Math.max(BUDGET_MIN, Math.round(n))));
const list = (sp: URLSearchParams, key: string) => sp.get(key)?.split(',').map((s) => s.trim()).filter(Boolean) ?? [];
const isoDate = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);

/** URL → filters. Unknown/garbled values are dropped so a hand-edited URL can't break the query. */
export function parseFilters(sp: URLSearchParams): SearchFilters {
  let min = clampBudget(num(sp.get('min')));
  let max = clampBudget(num(sp.get('max')));
  if (min != null && max != null && min > max) [min, max] = [max, min];
  return {
    where: sp.get('where')?.trim() || undefined,
    min,
    max,
    moveIn: isoDate(sp.get('movein')),
    types: list(sp, 'type').filter((t): t is PropertyType => PROPERTY_TYPES.includes(t as PropertyType)),
    bhk: [...new Set(list(sp, 'bhk').map(Number).filter((n) => [1, 2, 3, 4].includes(n)))].sort(),
    furnishing: list(sp, 'furnishing').filter((f): f is Furnishing => FURNISHINGS.includes(f as Furnishing)),
    tags: list(sp, 'tag').filter((t) => TAGS.includes(t)),
  };
}

export function filtersToParams(f: SearchFilters): URLSearchParams {
  const sp = new URLSearchParams();
  if (f.where) sp.set('where', f.where);
  if (f.min != null) sp.set('min', String(f.min));
  if (f.max != null) sp.set('max', String(f.max));
  if (f.moveIn) sp.set('movein', f.moveIn);
  if (f.types.length) sp.set('type', f.types.join(','));
  if (f.bhk.length) sp.set('bhk', f.bhk.join(','));
  if (f.furnishing.length) sp.set('furnishing', f.furnishing.join(','));
  if (f.tags.length) sp.set('tag', f.tags.join(','));
  return sp;
}

export const EMPTY_FILTERS: SearchFilters = { types: [], bhk: [], furnishing: [], tags: [] };

/** PostgREST filter values can't contain these characters safely. */
const clean = (s: string) => s.replace(/[,()*%\\.:"]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Builds the listing_cards query for a set of filters.
 * Only PUBLISHED listings are searchable (RENTED rows stay in the view for favourites).
 */
function searchQuery(f: SearchFilters, opts?: { head?: boolean }) {
  let q = supabase.from('listing_cards')
    .select('*', opts?.head ? { count: 'exact', head: true } : { count: 'exact' })
    .eq('status', 'PUBLISHED');

  // Two OR-groups (place text + move-in) must be ANDed: nest them in one `or=(and(...))`
  // so we never rely on PostgREST combining repeated `or` params.
  const groups: string[] = [];
  const w = f.where ? clean(f.where) : '';
  if (w) groups.push(`or(locality.ilike.*${w}*,city.ilike.*${w}*,title.ilike.*${w}*,display_type.ilike.*${w}*)`);
  if (f.moveIn) groups.push(`or(available_from.is.null,available_from.lte.${f.moveIn})`);
  if (groups.length) q = q.or(`and(${groups.join(',')})`);

  // The slider ends are open-ended: ₹5,000 means "any minimum", ₹2,00,000 means "₹2,00,000+".
  if (f.min != null && f.min > BUDGET_MIN) q = q.gte('rent_monthly', f.min);
  if (f.max != null && f.max < BUDGET_MAX) q = q.lte('rent_monthly', f.max);
  if (f.types.length) q = q.in('property_type', f.types);
  if (f.bhk.length) {
    // "4+" expands to 4–10 so it stays a single IN filter.
    const values = f.bhk.flatMap((b) => (b === 4 ? [4, 5, 6, 7, 8, 9, 10] : [b]));
    q = q.in('bhk', values);
  }
  if (f.furnishing.length) q = q.in('furnishing', f.furnishing);
  if (f.tags.length) q = q.contains('tags', f.tags);
  return q;
}

/**
 * Infinite, paginated search. Stable order (published_at, id) so pages never overlap.
 * While a new filter loads, the previous results stay as placeholder data (`isPlaceholderData`),
 * so the grid can animate from the old set to the new one instead of flashing skeletons.
 */
export function useListingSearch(f: SearchFilters) {
  return useInfiniteQuery({
    queryKey: ['listings', 'search', f],
    placeholderData: keepPreviousData,
    initialPageParam: 0,
    queryFn: async ({ pageParam }) => {
      const from = pageParam * PAGE_SIZE;
      const res = await searchQuery(f)
        .order('published_at', { ascending: false, nullsFirst: false })
        .order('id', { ascending: true })
        .range(from, from + PAGE_SIZE - 1);
      const rows = unwrap(res) ?? [];
      return { rows, total: res.count ?? rows.length, page: pageParam };
    },
    getNextPageParam: (last) => ((last.page + 1) * PAGE_SIZE < last.total ? last.page + 1 : undefined),
  });
}

/** Result count only (Filters modal "Show N homes"). */
export function useListingCount(f: SearchFilters, enabled = true) {
  return useQuery({
    queryKey: ['listings', 'count', f],
    enabled,
    queryFn: async () => {
      const res = await searchQuery(f, { head: true });
      if (res.error) throw res.error;
      return res.count ?? 0;
    },
    placeholderData: (prev) => prev,
  });
}

/** Non-paginated list for the map view (bounded). */
export function useListingList(f: SearchFilters) {
  return useQuery({
    queryKey: ['listings', 'list', f],
    queryFn: async () => unwrap(await searchQuery(f).order('published_at', { ascending: false }).limit(100)) ?? [],
  });
}

export type Place = { name: string; city: string; kind: 'locality' | 'city'; lat: number | null; lng: number | null; count: number };

/**
 * Locality autocomplete source: distinct localities (and cities) of published listings,
 * with a centroid for "Nearby location".
 */
export function usePlaces() {
  return useQuery({
    queryKey: ['listings', 'places'],
    staleTime: 10 * 60_000,
    queryFn: async (): Promise<Place[]> => {
      const rows = unwrap(await supabase.from('listing_cards').select('locality, city, lat, lng').eq('status', 'PUBLISHED').limit(1000)) ?? [];
      const byLocality = new Map<string, { name: string; city: string; lat: number; lng: number; n: number; geo: number }>();
      const byCity = new Map<string, number>();
      for (const r of rows) {
        if (!r.locality || !r.city) continue;
        const key = `${r.locality}|${r.city}`;
        const e = byLocality.get(key) ?? { name: r.locality, city: r.city, lat: 0, lng: 0, n: 0, geo: 0 };
        e.n += 1;
        if (r.lat != null && r.lng != null) { e.lat += r.lat; e.lng += r.lng; e.geo += 1; }
        byLocality.set(key, e);
        byCity.set(r.city, (byCity.get(r.city) ?? 0) + 1);
      }
      const localities: Place[] = [...byLocality.values()].map((e) => ({
        name: e.name, city: e.city, kind: 'locality', count: e.n,
        lat: e.geo ? e.lat / e.geo : null, lng: e.geo ? e.lng / e.geo : null,
      }));
      const cities: Place[] = [...byCity.entries()].map(([city, count]) => ({ name: city, city, kind: 'city', count, lat: null, lng: null }));
      return [...cities, ...localities].sort((a, b) => b.count - a.count);
    },
  });
}

/** Closest locality centroid to a point (equirectangular distance is fine at city scale). */
export function nearestPlace(places: Place[], lat: number, lng: number): Place | undefined {
  let best: Place | undefined;
  let bestD = Infinity;
  for (const p of places) {
    if (p.kind !== 'locality' || p.lat == null || p.lng == null) continue;
    const x = (p.lng - lng) * Math.cos(((p.lat + lat) / 2) * (Math.PI / 180));
    const y = p.lat - lat;
    const d = x * x + y * y;
    if (d < bestD) { bestD = d; best = p; }
  }
  return best;
}
