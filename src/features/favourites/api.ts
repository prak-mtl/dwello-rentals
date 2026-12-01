import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { supabase, unwrap } from '@/lib/supabase';
import { useAuth } from '@/features/auth/AuthProvider';

export type FavouriteRow = {
  listing_id: string;
  archived: boolean;
  created_at: string;
  listing: {
    id: string; title: string; display_type: string; rent_monthly: number | null; bhk: number | null;
    area_sqft: number | null; furnishing: 'FULLY' | 'SEMI' | 'UNFURNISHED' | null; property_type: 'HOME' | 'FLAT' | 'SHARED';
    status: 'DRAFT' | 'PUBLISHED' | 'RENTED' | 'INACTIVE'; locality: string; city: string;
  } | null;
  cover_path: string | null;
};

export function useFavourites() {
  const { userId } = useAuth();
  return useQuery({
    queryKey: ['favourites', userId],
    enabled: !!userId,
    // my_favourites (security definer) returns card fields for the caller's favourites even when the
    // listing is no longer public (INACTIVE), so "No longer available" cards keep photo + title.
    queryFn: async (): Promise<FavouriteRow[]> => (unwrap(await supabase.rpc('my_favourites')) ?? []).map((r) => ({
      listing_id: r.listing_id,
      archived: r.archived,
      created_at: r.created_at,
      cover_path: r.cover_path,
      listing: {
        id: r.listing_id, title: r.title, display_type: r.display_type, rent_monthly: r.rent_monthly, bhk: r.bhk,
        area_sqft: r.area_sqft, furnishing: r.furnishing, property_type: r.property_type, status: r.status,
        locality: r.locality, city: r.city,
      },
    })),
  });
}

export function useFavouriteIds() {
  const q = useFavourites();
  return new Set((q.data ?? []).map((f) => f.listing_id));
}

export function useToggleFavourite() {
  const { userId } = useAuth();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ listingId, on }: { listingId: string; on: boolean }) => {
      // May run right after login (resumed action), before this hook re-renders with the new user.
      const uid = userId ?? (await supabase.auth.getUser()).data.user?.id;
      if (!uid) throw new Error('Please log in to continue.');
      if (on) unwrap(await supabase.from('favourites').upsert({ user_id: uid, listing_id: listingId, archived: false }));
      else unwrap(await supabase.from('favourites').delete().eq('user_id', uid).eq('listing_id', listingId));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['favourites'] }),
  });
}

/**
 * Remove with Undo. The row is hidden at once but only deleted when the toast closes without Undo.
 * Deleting first and re-inserting on Undo failed for homes that went INACTIVE (RLS only lets you
 * favourite listings you can see), and reset the row's archived flag and position.
 */
export function useRemoveFavouriteWithUndo() {
  const { userId } = useAuth();
  const qc = useQueryClient();
  return (row: FavouriteRow, name: string) => {
    if (!userId) return;
    const key = ['favourites', userId];
    qc.setQueryData<FavouriteRow[]>(key, (rows) => rows?.filter((r) => r.listing_id !== row.listing_id));
    let settled = false;
    const commit = async () => {
      if (settled) return;
      settled = true;
      const { error } = await supabase.from('favourites').delete().eq('user_id', userId).eq('listing_id', row.listing_id);
      if (error) toast.error(`Couldn't remove ${name}. Please try again.`);
      qc.invalidateQueries({ queryKey: ['favourites'] });
    };
    toast(`Removed ${name} from favourites`, {
      action: { label: 'Undo', onClick: () => { settled = true; qc.invalidateQueries({ queryKey: ['favourites'] }); } },
      onAutoClose: commit,
      onDismiss: commit,
    });
  };
}

export function useSetFavouriteArchived() {
  const { userId } = useAuth();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ listingId, archived }: { listingId: string; archived: boolean }) =>
      unwrap(await supabase.from('favourites').update({ archived }).eq('user_id', userId!).eq('listing_id', listingId)),
    onSettled: () => qc.invalidateQueries({ queryKey: ['favourites'] }),
  });
}

export type FavouritePill = 'NO_LONGER_AVAILABLE' | 'VISIT_SCHEDULED' | 'CONTACTED' | null;

/** Reservation statuses that mean "the tenant has reached out but no visit is on the calendar yet". */
export const CONTACTED_STATUSES = ['REQUESTED', 'FINDING_AGENT', 'AGENT_ASSIGNED'] as const;
/** Calendar event statuses that mean a visit is on the calendar. */
export const SCHEDULED_EVENT_STATUSES = ['SCHEDULED', 'UNLOCKED'] as const;

/**
 * S03 status pill, derived only from data (Phase 2):
 * - No longer available: listing RENTED / INACTIVE (or gone)
 * - Visit Scheduled: the tenant's calendar event for the listing is SCHEDULED / UNLOCKED
 * - Contacted: the tenant has a reservation in REQUESTED / FINDING_AGENT / AGENT_ASSIGNED
 * Precedence is in that order, so the most decisive fact wins.
 */
export function favouritePill(
  listing: { status: string } | null,
  reservations: { listing_id: string; status: string }[],
  events: { listing_id: string; status: string; my_role: string }[],
  listingId: string,
): FavouritePill {
  if (!listing || listing.status === 'RENTED' || listing.status === 'INACTIVE') return 'NO_LONGER_AVAILABLE';
  if (events.some((e) => e.listing_id === listingId && e.my_role === 'tenant' && (SCHEDULED_EVENT_STATUSES as readonly string[]).includes(e.status))) return 'VISIT_SCHEDULED';
  if (reservations.some((r) => r.listing_id === listingId && (CONTACTED_STATUSES as readonly string[]).includes(r.status))) return 'CONTACTED';
  return null;
}
