import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase, unwrap } from '@/lib/supabase';
import type { Enums, RpcReturns } from '@/lib/database.types';
import { useAuth } from '@/features/auth/AuthProvider';

export type MyReservation = RpcReturns<'my_reservations'>[number];
export type MyThread = RpcReturns<'my_threads'>[number];
export type ReservationStatus = Enums<'reservation_status'>;

/** Statuses where the tenant still has a live visit for the listing. */
export const ACTIVE_RESERVATION: ReservationStatus[] = ['REQUESTED', 'FINDING_AGENT', 'AGENT_ASSIGNED', 'SCHEDULED', 'UNLOCKED'];

export const RESERVATION_LABEL: Record<ReservationStatus, { label: string; tone: 'info' | 'success' | 'neutral' | 'warn' | 'primary' }> = {
  REQUESTED: { label: 'Waiting for the owner', tone: 'neutral' },
  FINDING_AGENT: { label: 'Finding your agent…', tone: 'warn' },
  AGENT_ASSIGNED: { label: 'Agent assigned', tone: 'primary' },
  SCHEDULED: { label: 'Visit Scheduled', tone: 'info' },
  UNLOCKED: { label: 'Contact unlocked', tone: 'success' },
  HANDED_OFF_OFFLINE: { label: 'Visit done', tone: 'neutral' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
  UNASSIGNED: { label: 'No agent free yet: Dwello is on it', tone: 'warn' },
};

export function useMyReservations() {
  const { userId } = useAuth();
  return useQuery({
    queryKey: ['reservations', 'mine', userId],
    enabled: !!userId,
    queryFn: async () => unwrap(await supabase.rpc('my_reservations')),
  });
}

export function useMyThreads() {
  const { userId } = useAuth();
  return useQuery({
    queryKey: ['threads', 'mine', userId],
    enabled: !!userId,
    queryFn: async () => unwrap(await supabase.rpc('my_threads')),
  });
}

export function useReserveVisit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (a: { listingId: string; at: Date; roomId?: string | null }) =>
      unwrap(await supabase.rpc('reserve_visit', { p_listing: a.listingId, p_visit_datetime: a.at.toISOString(), p_room: a.roomId ?? undefined })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['reservations'] });
      qc.invalidateQueries({ queryKey: ['threads'] });
      qc.invalidateQueries({ queryKey: ['calendar'] });
    },
  });
}

export function useCancelReservation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (reservationId: string) => unwrap(await supabase.rpc('cancel_reservation', { p_reservation: reservationId })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['reservations'] });
      qc.invalidateQueries({ queryKey: ['calendar'] });
    },
  });
}
