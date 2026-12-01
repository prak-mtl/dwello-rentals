import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase, unwrap } from '@/lib/supabase';
import type { RpcReturns, Tables } from '@/lib/database.types';
import { useAuth } from '@/features/auth/AuthProvider';

export type ThreadRow = RpcReturns<'my_threads'>[number];
export type Message = Tables<'messages'> & { pending?: boolean; localPreview?: string };

const BUCKET = 'chat-attachments';
export const ATTACH_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
export const ATTACH_MAX = 10 * 1024 * 1024;
export function attachmentProblem(f: File): string | null {
  if (!ATTACH_TYPES.includes(f.type)) return 'Only photos (JPG, PNG, WebP) and PDFs can be attached.';
  if (f.size > ATTACH_MAX) return 'Attachments can be up to 10 MB.';
  return null;
}

export function useThreads(enabled = true) {
  const { userId } = useAuth();
  return useQuery({
    queryKey: ['threads', userId],
    enabled: enabled && !!userId,
    queryFn: async () => unwrap(await supabase.rpc('my_threads')),
    refetchInterval: 60_000, // unlock state is time-based
  });
}

export function useMessages(threadId: string | null) {
  return useQuery({
    queryKey: ['messages', threadId],
    enabled: !!threadId,
    queryFn: async () => unwrap(await supabase.from('messages').select('*').eq('thread_id', threadId!).order('created_at')) as Message[],
  });
}

export function useThreadListing(listingId: string | null | undefined) {
  return useQuery({
    queryKey: ['thread-listing', listingId],
    enabled: !!listingId,
    queryFn: async () => unwrap(await supabase.from('listings').select('*').eq('id', listingId!).single()),
  });
}

/** Private bucket: short-lived signed URL, only for thread participants (storage RLS). */
export function useAttachmentUrl(path: string | null | undefined) {
  return useQuery({
    queryKey: ['attachment', path],
    enabled: !!path,
    staleTime: 50 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(path!, 3600);
      if (error) throw error;
      return data.signedUrl;
    },
  });
}

export function useSendMessage(threadId: string | null) {
  const qc = useQueryClient();
  const { userId } = useAuth();
  return useMutation({
    mutationFn: async ({ body, file }: { body: string; file?: File | null }) => {
      let attachment: { attachment_path: string; attachment_name: string; attachment_type: string } | null = null;
      if (file) {
        const problem = attachmentProblem(file);
        if (problem) throw new Error(problem);
        const ext = (file.name.split('.').pop() || (file.type === 'application/pdf' ? 'pdf' : 'jpg')).toLowerCase().replace(/[^a-z0-9]/g, '');
        const path = `${threadId}/${crypto.randomUUID()}.${ext}`;
        const up = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type, upsert: false });
        if (up.error) throw new Error(up.error.message);
        attachment = { attachment_path: path, attachment_name: file.name.slice(0, 200), attachment_type: file.type };
      }
      return unwrap(await supabase.from('messages').insert({ thread_id: threadId!, sender_id: userId!, body, ...attachment }).select().single()) as Message;
    },
    onMutate: async ({ body, file }) => {
      await qc.cancelQueries({ queryKey: ['messages', threadId] });
      const prev = qc.getQueryData<Message[]>(['messages', threadId]);
      const now = new Date().toISOString();
      const temp: Message = {
        id: `temp-${Date.now()}`, thread_id: threadId!, sender_id: userId!, body, attachment_path: null,
        attachment_name: file?.name ?? null, attachment_type: file?.type ?? null,
        created_at: now, updated_at: now, read_at: null, pending: true,
        localPreview: file && file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined,
      };
      qc.setQueryData<Message[]>(['messages', threadId], (m) => [...(m ?? []), temp]);
      return { prev, tempId: temp.id };
    },
    onError: (_e, _v, ctx) => { if (ctx?.prev) qc.setQueryData(['messages', threadId], ctx.prev); },
    onSuccess: (msg, _v, ctx) => {
      // the server row (possibly masked) replaces the optimistic one
      qc.setQueryData<Message[]>(['messages', threadId], (m) => {
        const rest = (m ?? []).filter((x) => x.id !== ctx?.tempId && x.id !== msg.id);
        return [...rest, msg].sort((a, b) => a.created_at.localeCompare(b.created_at));
      });
      qc.invalidateQueries({ queryKey: ['threads'] });
    },
  });
}

/** Realtime delivery (INSERT) and read receipts (UPDATE of read_at). RLS scopes the stream to participants. */
export function useMessagesRealtime(threadId: string | null) {
  const qc = useQueryClient();
  React.useEffect(() => {
    if (!threadId) return;
    const ch = supabase.channel(`messages:${threadId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `thread_id=eq.${threadId}` }, (p) => {
        const msg = p.new as Message;
        qc.setQueryData<Message[]>(['messages', threadId], (m) => {
          const list = m ?? [];
          if (list.some((x) => x.id === msg.id)) return list;
          return [...list.filter((x) => !(x.pending && x.sender_id === msg.sender_id)), msg];
        });
        qc.invalidateQueries({ queryKey: ['threads'] });
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages', filter: `thread_id=eq.${threadId}` }, (p) => {
        const msg = p.new as Message;
        qc.setQueryData<Message[]>(['messages', threadId], (m) => (m ?? []).map((x) => (x.id === msg.id ? { ...x, ...msg } : x)));
      })
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [threadId, qc]);
}

export async function markThreadRead(threadId: string) {
  await supabase.rpc('mark_thread_read', { p_thread: threadId });
}
