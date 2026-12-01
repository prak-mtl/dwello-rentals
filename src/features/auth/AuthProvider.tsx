import * as React from 'react';
import type { Session } from '@supabase/supabase-js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase, unwrap } from '@/lib/supabase';
import type { Enums, Tables } from '@/lib/database.types';

export type AppRole = Enums<'app_role'>;
export type ActiveMode = Enums<'active_mode'>;

export const MODE_HOME: Record<ActiveMode, string> = {
  tenant: '/', owner: '/owner', broker: '/broker', creator: '/creator', admin: '/admin',
};
export const MODE_LABEL: Record<ActiveMode, string> = {
  tenant: 'Tenant', owner: 'Owner', broker: 'Agent', creator: 'Content creator', admin: 'Dwello admin',
};

type AuthCtx = {
  session: Session | null;
  userId: string | null;
  profile: Tables<'profiles'> | null;
  roles: AppRole[];
  hasRole: (r: AppRole) => boolean;
  activeMode: ActiveMode;
  config: Tables<'app_config'> | null;
  loading: boolean;
  needsProfile: boolean;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
};
const Ctx = React.createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const qc = useQueryClient();
  const [session, setSession] = React.useState<Session | null>(null);
  const [ready, setReady] = React.useState(false);

  React.useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setReady(true); });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => {
      setSession(s);
      qc.invalidateQueries();
    });
    return () => sub.subscription.unsubscribe();
  }, [qc]);

  const userId = session?.user.id ?? null;
  const profileQ = useQuery({
    queryKey: ['me', 'profile', userId],
    enabled: !!userId,
    queryFn: async () => unwrap(await supabase.from('profiles').select('*').eq('id', userId!).single()),
  });
  const rolesQ = useQuery({
    queryKey: ['me', 'roles', userId],
    enabled: !!userId,
    queryFn: async () => (unwrap(await supabase.from('user_roles').select('role').eq('user_id', userId!)) ?? []).map((r) => r.role),
  });
  const configQ = useQuery({
    queryKey: ['app-config'],
    queryFn: async () => unwrap(await supabase.from('app_config').select('*').single()),
    staleTime: 60_000,
  });

  const roles = React.useMemo(() => rolesQ.data ?? [], [rolesQ.data]);
  // A deleted account is banned in auth; a session that was already open elsewhere is ended here.
  const deleted = !!profileQ.data?.is_deleted;
  React.useEffect(() => {
    if (deleted) { supabase.auth.signOut().finally(() => qc.clear()); }
  }, [deleted, qc]);
  const value: AuthCtx = {
    session,
    userId,
    profile: profileQ.data ?? null,
    roles,
    hasRole: (r) => roles.includes(r),
    activeMode: (userId && profileQ.data?.active_mode) || 'tenant',
    config: configQ.data ?? null,
    loading: !ready || (!!userId && (profileQ.isLoading || rolesQ.isLoading)),
    needsProfile: !!profileQ.data && !profileQ.data.first_name,
    refresh: async () => { await qc.invalidateQueries({ queryKey: ['me'] }); },
    signOut: async () => { await supabase.auth.signOut(); qc.clear(); },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = React.useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}
