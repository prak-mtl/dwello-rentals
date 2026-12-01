import * as React from 'react';
import { Navigate } from 'react-router-dom';
import { Spinner, EmptyState, Button } from '@/components/ui';
import { Mailbox } from '@/components/illustrations';
import { useAuth, type AppRole } from './AuthProvider';
import { useAuthModal } from './AuthModal';

/** UI convenience only: every rule is enforced again in RLS/RPCs. */
export function RequireAuth({ children, reason }: { children: React.ReactNode; reason?: string }) {
  const { session, loading } = useAuth();
  const { open } = useAuthModal();
  if (loading) return <Spinner />;
  if (!session) {
    return <EmptyState illustration={<Mailbox />} title="Log in to continue" body={reason ?? 'You need a Dwello account to see this page.'}
      action={<Button onClick={() => open(reason)}>Log in or sign up</Button>} />;
  }
  return <>{children}</>;
}

export function RequireRole({ role, children }: { role: AppRole; children: React.ReactNode }) {
  const { session, loading, hasRole } = useAuth();
  if (loading) return <Spinner />;
  if (!session) return <RequireAuth>{children}</RequireAuth>;
  if (!hasRole(role)) return <Navigate to={role === 'owner' || role === 'broker' ? '/join' : '/'} replace />;
  return <>{children}</>;
}
