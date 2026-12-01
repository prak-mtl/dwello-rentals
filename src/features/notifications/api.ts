import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase, unwrap } from '@/lib/supabase';
import { useAuth } from '@/features/auth/AuthProvider';
import { BELL_TYPES } from './copy';

/** Bell list: newest 30 (RLS: own rows only). */
export function useNotifications(enabled: boolean) {
  const { userId } = useAuth();
  return useQuery({
    queryKey: ['notifications', 'list', userId], enabled: !!userId && enabled,
    queryFn: async () => unwrap(await supabase.from('notifications').select('id, type, payload, read_at, created_at')
      .in('type', BELL_TYPES).order('created_at', { ascending: false }).limit(30)) ?? [],
  });
}

export function useUnreadCount() {
  const { userId } = useAuth();
  return useQuery({
    queryKey: ['notifications', 'unread', userId], enabled: !!userId,
    queryFn: async () => unwrap(await supabase.rpc('my_notification_summary'))?.[0]?.unread ?? 0,
    refetchInterval: 120_000,
  });
}

export function useMarkAllRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => unwrap(await supabase.rpc('mark_notifications_read', {})),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications', 'unread'] }),
  });
}
