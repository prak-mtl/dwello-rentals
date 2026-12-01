import { useQuery } from '@tanstack/react-query';
import { supabase, unwrap } from '@/lib/supabase';
import type { RpcReturns, Tables } from '@/lib/database.types';

export type Listing = Tables<'listings'>;
export type Room = Tables<'rooms'>;
export type Media = Tables<'listing_media'>;
export type ListingAgent = RpcReturns<'get_listing_agent'>[number];
export type Highlight = { title: string; description?: string };

export function useListing(id: string | undefined) {
  return useQuery({
    queryKey: ['listing', id],
    enabled: !!id,
    queryFn: async () => {
      const [l, rooms, media] = await Promise.all([
        supabase.from('listings').select('*').eq('id', id!).maybeSingle(),
        supabase.from('rooms').select('*').eq('listing_id', id!).order('sort_order'),
        supabase.from('listing_media').select('*').eq('listing_id', id!).order('sort_order'),
      ]);
      const listing = unwrap(l);
      if (!listing) return null;
      return { listing, rooms: unwrap(rooms) ?? [], media: unwrap(media) ?? [] };
    },
  });
}

/** Conflict #3: only returns a broker once one is actually known (no contact details). */
export function useListingAgent(id: string | undefined) {
  return useQuery({
    queryKey: ['listing', id, 'agent'],
    enabled: !!id,
    queryFn: async () => (unwrap(await supabase.rpc('get_listing_agent', { p_listing: id! })) ?? [])[0] ?? null,
  });
}

/** "More stays nearby": published homes in the same locality first, topped up from the same city (max 12). */
export function useNearbyListings(listing: Pick<Listing, 'id' | 'city' | 'locality'> | undefined) {
  return useQuery({
    queryKey: ['listings', 'nearby', listing?.id],
    enabled: !!listing,
    queryFn: async () => {
      const base = () => supabase.from('listing_cards').select('*').eq('status', 'PUBLISHED').neq('id', listing!.id);
      const same = unwrap(await base().eq('locality', listing!.locality).order('published_at', { ascending: false }).limit(12)) ?? [];
      if (same.length >= 4) return same;
      const city = unwrap(await base().eq('city', listing!.city).neq('locality', listing!.locality)
        .order('published_at', { ascending: false }).limit(12 - same.length)) ?? [];
      return [...same, ...city];
    },
  });
}

export const highlightsOf = (l: Listing): Highlight[] =>
  Array.isArray(l.highlights) ? (l.highlights as Highlight[]).filter((h) => h && typeof h.title === 'string') : [];
