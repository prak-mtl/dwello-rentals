import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase, unwrap } from '@/lib/supabase';
import type { RpcReturns } from '@/lib/database.types';
import { useAuth } from '@/features/auth/AuthProvider';

export type CalendarEvent = RpcReturns<'my_calendar'>[number];
export type Reservation = RpcReturns<'my_reservations'>[number];

export function useMyCalendar() {
  const { userId } = useAuth();
  return useQuery({ queryKey: ['calendar', userId], enabled: !!userId, queryFn: async () => unwrap(await supabase.rpc('my_calendar')) });
}
export function useMyReservations() {
  const { userId } = useAuth();
  return useQuery({ queryKey: ['reservations', 'mine', userId], enabled: !!userId, queryFn: async () => unwrap(await supabase.rpc('my_reservations')) });
}
/** Only called once unlock_at has passed (server clock); before that the RPC returns nothing anyway. */
export function useCounterpartContact(eventId: string, enabled = true) {
  return useQuery({
    queryKey: ['contact', eventId],
    enabled,
    queryFn: async () => (unwrap(await supabase.rpc('get_counterpart_contact', { p_event: eventId })) ?? [])[0] ?? null,
  });
}
export function useScheduleVisit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (a: { eventId: string; at: Date }) =>
      unwrap(await supabase.rpc('schedule_visit', { p_event: a.eventId, p_datetime: a.at.toISOString() })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['calendar'] }); qc.invalidateQueries({ queryKey: ['contact'] });
      qc.invalidateQueries({ queryKey: ['reservations'] }); qc.invalidateQueries({ queryKey: ['broker'] });
    },
  });
}
export function useCancelReservation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => unwrap(await supabase.rpc('cancel_reservation', { p_reservation: id })),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['reservations'] }); qc.invalidateQueries({ queryKey: ['calendar'] }); },
  });
}

/** Realtime: any change to my events/reservations refreshes the calendar. RLS scopes the stream. */
export function useCalendarRealtime() {
  const { userId } = useAuth();
  const qc = useQueryClient();
  React.useEffect(() => {
    if (!userId) return;
    const ch = supabase.channel(`calendar:${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'calendar_events' }, () => {
        qc.invalidateQueries({ queryKey: ['calendar'] }); qc.invalidateQueries({ queryKey: ['reservations'] }); qc.invalidateQueries({ queryKey: ['contact'] });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'visit_reservations' }, () => {
        qc.invalidateQueries({ queryKey: ['reservations'] });
      })
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [userId, qc]);
}
