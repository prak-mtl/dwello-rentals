import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase, unwrap } from '@/lib/supabase';
import { Avatar, ErrorState, Skeleton } from '@/components/ui';
import { Armchair } from '@/components/illustrations';
import { SettingsHeading } from '@/components/layout/SettingsShell';
import { useAuth } from '@/features/auth/AuthProvider';
import { UnblockDialog } from '@/features/moderation/BlockDialog';

const ROLE_LABEL: Record<string, string> = { broker: 'Agent', owner: 'Owner', tenant: 'Tenant', creator: 'Content creator', admin: 'Dwello' };

/** S26 blocked users: empty state, or a list with avatar, name, role and "Unblock" → "Unblock this user?". */
export function BlockedUsersPage() {
  const { userId } = useAuth();
  const [target, setTarget] = React.useState<{ id: string; name: string } | null>(null);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['blocked-users', userId], enabled: !!userId,
    queryFn: async () => unwrap(await supabase.rpc('my_blocked_users')) ?? [],
  });

  return (
    <div>
      <SettingsHeading title="Blocked users" subtitle="Manage the people you've blocked on Dwello" />
      {isLoading && (
        <ul className="mt-6 space-y-4" aria-busy aria-label="Loading blocked users">
          {[0, 1, 2].map((i) => <li key={i} className="flex items-center gap-3"><Skeleton className="h-10 w-10 rounded-full" /><Skeleton className="h-9 w-40" /></li>)}
        </ul>
      )}
      {error && <ErrorState error={error} onRetry={() => refetch()} />}
      {data && data.length === 0 && (
        <div className="flex w-full max-w-[315px] flex-col items-center pt-20 text-center sm:ml-2">
          <Armchair size={128} />
          <h2 className="mt-7 text-[17px] font-medium text-ink">No blocked users</h2>
          <p className="mt-2 text-[13px] leading-4 text-ink">You haven't blocked anyone yet. If you ever block someone, you'll find them here.</p>
        </div>
      )}
      {data && data.length > 0 && (
        <ul className="mt-6 flex max-w-[440px] flex-col gap-4">
          {data.map((u) => {
            const name = [u.first_name, u.last_initial].filter(Boolean).join(' ') || 'Dwello user';
            return (
              <li key={u.user_id} className="flex items-center gap-3">
                <Avatar first={u.first_name} src={u.avatar_url} size={40} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] leading-5 text-ink">{name}</p>
                  <p className="text-[11px] leading-4 text-ink-muted">{ROLE_LABEL[u.role] ?? 'Dwello user'}</p>
                </div>
                <button type="button" onClick={() => setTarget({ id: u.user_id, name })} aria-label={`Unblock ${name}`}
                  className="min-h-[44px] rounded px-1 text-[15px] font-medium text-ink underline underline-offset-4 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                  Unblock
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {target && <UnblockDialog open onOpenChange={(o) => !o && setTarget(null)} userId={target.id} name={target.name} />}
    </div>
  );
}
