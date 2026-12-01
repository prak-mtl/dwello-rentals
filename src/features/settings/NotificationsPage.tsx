import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { supabase, unwrap } from '@/lib/supabase';
import type { Tables } from '@/lib/database.types';
import { ErrorState, Skeleton, Switch } from '@/components/ui';
import { SettingsHeading } from '@/components/layout/SettingsShell';
import { useAuth } from '@/features/auth/AuthProvider';

type Prefs = Tables<'notification_prefs'>;
type Editable = 'messages_whatsapp' | 'updates_whatsapp' | 'updates_email';

/**
 * S25. Saved to notification_prefs (column grants: account_email can't be changed, and a CHECK keeps it true).
 * The send-notifications Edge Function reads these per message.
 */
export function NotificationsPage() {
  const { userId } = useAuth();
  const qc = useQueryClient();
  const key = ['notification-prefs', userId];
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: key, enabled: !!userId,
    queryFn: async () => unwrap(await supabase.from('notification_prefs').select('*').eq('user_id', userId!).single()),
  });
  const update = useMutation({
    mutationFn: async (p: Partial<Pick<Prefs, Editable>>) => unwrap(await supabase.from('notification_prefs').update(p).eq('user_id', userId!)),
    onMutate: async (p) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Prefs>(key);
      qc.setQueryData<Prefs>(key, (d) => (d ? { ...d, ...p } : d));
      return { prev };
    },
    onError: (_e, _p, ctx) => { qc.setQueryData(key, ctx?.prev); toast.error("Couldn't save that change. Try again."); },
    onSuccess: () => toast.success('Notification settings saved'),
  });
  const toggle = (k: Editable) => (v: boolean) => update.mutate({ [k]: v });

  return (
    <div>
      <SettingsHeading title="Notifications" subtitle="Choose which notifications you'd like to receive and how you'd like to stay updated" />
      {isLoading && <div className="mt-8 max-w-[486px] space-y-6" aria-busy>{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20" />)}</div>}
      {error && <ErrorState error={error} onRetry={() => refetch()} />}
      {data && (
        <div className="mt-2 max-w-[486px]">
          <Group title="Messages" body="Get notified when a property lister replies to you">
            <Pref id="n-msg-wa" label="On Whatsapp" checked={data.messages_whatsapp} onChange={toggle('messages_whatsapp')} />
          </Group>
          <Group title="Account & security" body="Receive important updates about your account and sign-ins">
            <Pref id="n-acc-email" label="On Email (Security alerts are always on)" checked disabled />
          </Group>
          <Group title="Dwello updates & offers" body="Hear about new features and occasional offers.">
            <Pref id="n-upd-wa" label="On Whatsapp" checked={data.updates_whatsapp} onChange={toggle('updates_whatsapp')} />
            <Pref id="n-upd-email" label="On Email" checked={data.updates_email} onChange={toggle('updates_email')} />
          </Group>
        </div>
      )}
    </div>
  );
}

function Group({ title, body, children }: { title: string; body: string; children: React.ReactNode }) {
  const id = `ng-${title.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <section aria-labelledby={id} className="pt-6">
      <h2 id={id} className="text-[17px] font-medium leading-6 text-ink">{title}</h2>
      <p className="mt-1 text-[15px] leading-5 text-ink-muted">{body}</p>
      <div className="mt-2">{children}</div>
    </section>
  );
}

function Pref({ id, label, checked, onChange, disabled }: { id: string; label: string; checked: boolean; onChange?: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex min-h-[50px] items-center justify-between gap-4">
      <label htmlFor={id} className="text-[15px] text-ink">{label}</label>
      {/* the locked switch stays full-colour (design), it just can't be toggled */}
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange}
        aria-describedby={disabled ? `${id}-note` : undefined}
        className="h-[34px] w-[63px] disabled:cursor-not-allowed disabled:opacity-100 data-[state=checked]:bg-[#2354B0] [&>span]:h-[26px] [&>span]:w-[26px] [&>span]:data-[state=checked]:translate-x-[29px]" />
      {disabled && <span id={`${id}-note`} className="sr-only">Required. This can’t be turned off.</span>}
    </div>
  );
}
