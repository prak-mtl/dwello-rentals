import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from './supabase';

/**
 * Server clock offset. Every deadline/countdown/unlock in the UI is computed from
 * server time (server_now() RPC) so a wrong device clock can't change what users see.
 * The server stays the source of truth: RPCs re-check every deadline.
 */
export function useServerOffset() {
  const { data } = useQuery({
    queryKey: ['server-offset'],
    queryFn: async () => {
      const t0 = Date.now();
      const { data, error } = await supabase.rpc('server_now');
      if (error) throw error;
      const t1 = Date.now();
      return new Date(data as string).getTime() - (t0 + (t1 - t0) / 2);
    },
    staleTime: 5 * 60_000,
    retry: 1,
  });
  return data ?? 0;
}

export function useServerNow(intervalMs = 1000) {
  const offset = useServerOffset();
  const [now, setNow] = useState(() => Date.now() + offset);
  useEffect(() => {
    setNow(Date.now() + offset);
    const id = setInterval(() => setNow(Date.now() + offset), intervalMs);
    return () => clearInterval(id);
  }, [offset, intervalMs]);
  return now;
}

/** Live countdown to a server deadline. */
export function useCountdown(deadline: string | null | undefined) {
  const now = useServerNow(1000);
  const ms = deadline ? Math.max(0, new Date(deadline).getTime() - now) : 0;
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const label = h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return { ms, expired: !!deadline && ms === 0, label };
}
