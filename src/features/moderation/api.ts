import { useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase, unwrap } from '@/lib/supabase';
import type { Enums } from '@/lib/database.types';

export type ReportReason = Enums<'report_reason'>;

export function useSubmitReport() {
  return useMutation({
    mutationFn: async (a: { reason: ReportReason; details?: string; threadId?: string; listingId?: string }) =>
      unwrap(await supabase.rpc('submit_report', {
        p_reason: a.reason, p_details: a.details, p_thread: a.threadId, p_listing: a.listingId,
      })),
  });
}

export function useBlockUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (a: { userId: string; block: boolean }) =>
      unwrap(a.block ? await supabase.rpc('block_user', { p_user: a.userId }) : await supabase.rpc('unblock_user', { p_user: a.userId })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['threads'] });
      qc.invalidateQueries({ queryKey: ['blocked-users'] });
      qc.invalidateQueries({ queryKey: ['messages'] });
    },
  });
}
