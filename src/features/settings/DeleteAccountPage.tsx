import { useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { supabase, unwrap } from '@/lib/supabase';
import { Avatar, Button, Skeleton } from '@/components/ui';
import { useAuth, MODE_LABEL, type ActiveMode } from '@/features/auth/AuthProvider';

/** What leaving costs, per role. The owner line is the S24 design copy. */
const CONSEQUENCE: Record<ActiveMode, string> = {
  owner: 'Deleting your account means you won’t be able to get your listings activated. All your data will be deleted.',
  tenant: 'Deleting your account cancels your upcoming visits and you won’t be able to reserve new ones. All your data will be deleted.',
  broker: 'Deleting your account means you won’t receive new leads, and tokens left in your wallet can’t be refunded. All your data will be deleted.',
  creator: 'Deleting your account means you won’t receive new on-site requests. All your data will be deleted.',
  admin: 'Deleting your account removes your access to the Dwello console. All your data will be deleted.',
};

/**
 * S24 "Delete your account": the signed-in user's own photo, name and role (not the design's
 * "Rahul · Host" placeholder). Continue → delete_my_account (cancels open visits/leads, anonymises,
 * bans the login) → sign out.
 */
export function DeleteAccountPage() {
  const { profile, activeMode, signOut, loading } = useAuth();
  const navigate = useNavigate();
  const del = useMutation({
    mutationFn: async () => unwrap(await supabase.rpc('delete_my_account')),
    onSuccess: async () => {
      await signOut();
      navigate('/', { replace: true });
      toast.success('Your account has been deleted.');
    },
  });

  if (loading || !profile) return <div className="mx-auto max-w-[460px] space-y-6"><Skeleton className="h-10" /><Skeleton className="h-64" /></div>;
  const first = profile.first_name || 'Friend';

  return (
    <div className="mx-auto flex max-w-[460px] flex-col items-center text-center">
      <h1 className="text-[32px] font-semibold leading-10 tracking-[-0.02em] text-ink">Delete your account</h1>
      <p className="mt-5 max-w-[460px] text-[17px] leading-[22px] text-[#8A8A8A]">{CONSEQUENCE[activeMode]}</p>

      <div className="mt-10 flex w-full flex-col items-center rounded-[12px] border border-[#5A9DA9] bg-[#F3F8F8] px-6 pb-12 pt-5">
        <Avatar tone="teal" first={profile.first_name} last={profile.last_name} src={profile.avatar_url} size={64} />
        <p className="mt-5 text-[19px] leading-6 text-ink">{first}</p>
        <p className="mt-0.5 text-[15px] text-ink-muted">{MODE_LABEL[activeMode]}</p>
        <p className="mt-6 max-w-[360px] text-[17px] leading-[22px] text-ink">{first} if you’re ready to leave forever, we’ll not stop you.</p>
      </div>

      {del.error && <p role="alert" className="mt-6 text-sm text-danger">{(del.error as Error).message}</p>}
      <div className="mt-11 flex items-center gap-7">
        <button type="button" onClick={() => navigate('/settings/personal')}
          className="min-h-[44px] rounded text-[17px] text-ink underline underline-offset-4 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
          Go back
        </button>
        <Button size="lg" className="h-[52px] min-w-[118px]" loading={del.isPending} onClick={() => del.mutate()}>Continue</Button>
      </div>
    </div>
  );
}
