import * as React from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import * as RadioGroup from '@radix-ui/react-radio-group';
import { ArrowDownLeft, ArrowUpRight, ChevronLeft, Clock, Wallet, Wrench } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { must } from '@/features/owner/rows';
import { cn, formatIST } from '@/lib/utils';
import { Button, EmptyState, ErrorState, Input, Skeleton, StatusPill } from '@/components/ui';
import { Mailbox } from '@/components/illustrations';
import { useAuth } from '@/features/auth/AuthProvider';
import { useBrokerWallet } from '@/features/leads/BrokerDashboard';

const PACKS = [10, 25, 50] as const;
const tokens = (n: number) => `${n} token${n === 1 ? '' : 's'}`;

/** Prepaid wallet in wallet_tokens (never ₹). BR-010: lead charges happen only inside accept_lead. No payment gateway. */
export function WalletPage() {
  const { userId, config } = useAuth();
  const qc = useQueryClient();
  const wallet = useBrokerWallet(userId);
  const ledger = useQuery({ queryKey: ['broker', 'ledger', userId], enabled: !!userId, queryFn: async () => must(await supabase.rpc('my_wallet_ledger')) });
  const requests = useQuery({
    queryKey: ['broker', 'topups', userId], enabled: !!userId,
    queryFn: async () => must(await supabase.from('wallet_topup_requests').select('*').eq('broker_id', userId!).order('created_at', { ascending: false }).limit(20)),
  });
  React.useEffect(() => {
    if (!userId) return;
    const ch = supabase.channel(`wallet:${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'wallet_topup_requests', filter: `broker_id=eq.${userId}` }, () => qc.invalidateQueries({ queryKey: ['broker'] }))
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'wallet_transactions', filter: `broker_id=eq.${userId}` }, () => qc.invalidateQueries({ queryKey: ['broker'] }))
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [userId, qc]);
  const pending = requests.data?.find((r) => r.status === 'PENDING');

  return (
    <div className="mx-auto max-w-3xl px-4 pb-16 pt-6 sm:px-8 md:pt-10">
      <Link to="/broker" className="inline-flex min-h-[44px] items-center gap-1 text-sm text-ink-muted hover:text-ink"><ChevronLeft className="h-4 w-4" aria-hidden />Lead inbox</Link>
      <h1 className="mt-1 text-[28px] leading-9 text-ink">Wallet</h1>

      <section className="mt-5 rounded-[16px] bg-primary-soft p-6" aria-label="Balance">
        <p className="flex items-center gap-2 text-sm text-ink-muted"><Wallet className="h-4 w-4" aria-hidden />Balance</p>
        {wallet.isLoading ? <Skeleton className="mt-2 h-10 w-32" />
          : wallet.error ? <ErrorState error={wallet.error} onRetry={() => wallet.refetch()} />
            : <p className="mt-1 text-[40px] font-semibold leading-tight" aria-live="polite">{wallet.data?.balance ?? 0} <span className="text-h3 font-normal text-ink-muted">tokens</span></p>}
        <p className="mt-3 text-sm text-ink">Tokens are deducted only when you accept a lead, never when it's offered or if it expires.</p>
        {config && <p className="mt-1 text-xs text-ink-muted">Cost per accept: tenant lead {tokens(config.token_cost_tenant_lead)} · house owner lead {tokens(config.token_cost_house_owner_lead)}.</p>}
      </section>

      <TopUpCard pending={pending} />

      {!!requests.data?.filter((r) => r.status !== 'PENDING').length && (
        <section className="mt-8" aria-labelledby="req-h">
          <h2 id="req-h" className="text-[18px] font-medium leading-6">Top-up requests</h2>
          <ul className="mt-3 divide-y divide-line rounded-card border border-line">
            {requests.data.filter((r) => r.status !== 'PENDING').map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                <span><span className="text-ink">{tokens(r.tokens)}</span><span className="text-ink-muted"> · {formatIST(r.created_at, 'd MMM, h:mm a')}</span>
                  {r.admin_note && <span className="block text-xs text-ink-muted">Dwello: {r.admin_note}</span>}</span>
                <StatusPill tone={r.status === 'APPROVED' ? 'success' : 'neutral'}>{r.status === 'APPROVED' ? 'Credited' : r.status === 'REJECTED' ? 'Declined' : 'Cancelled'}</StatusPill>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mt-8" aria-labelledby="txn-h">
        <h2 id="txn-h" className="text-[18px] font-medium leading-6">Ledger</h2>
        <div className="mt-3">
          {ledger.isLoading && <Skeleton className="h-48" />}
          {ledger.error && <ErrorState error={ledger.error} onRetry={() => ledger.refetch()} />}
          {ledger.data?.length === 0 && <EmptyState illustration={<Mailbox size={100} />} title="No transactions yet" body="Top-ups and lead charges appear here." />}
          {!!ledger.data?.length && (
            <ul className="divide-y divide-line rounded-card border border-line">
              {ledger.data.map((t) => {
                const credit = t.type === 'CREDIT';
                const Icon = credit ? ArrowDownLeft : t.type === 'ADJUSTMENT' ? Wrench : ArrowUpRight;
                const title = t.type === 'DEBIT' ? `Accepted ${t.lead_type === 'HOUSE_OWNER_LEAD' ? 'house owner lead' : 'tenant lead'}`
                  : t.type === 'ADJUSTMENT' ? 'Correction by Dwello' : t.topup_request_id ? 'Top-up approved' : 'Credit from Dwello';
                return (
                  <li key={t.id} className="flex items-center gap-3 px-4 py-3">
                    <span className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-full', credit ? 'bg-success-soft text-success' : 'bg-neutral-soft text-neutral')}>
                      <Icon className="h-4 w-4" aria-hidden />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm text-ink">{title}
                        {t.listing_id && <> · <Link to={`/listing/${t.listing_id}`} className="underline underline-offset-2 hover:text-primary">{t.listing_title}</Link></>}</p>
                      <p className="truncate text-xs text-ink-muted">{formatIST(t.created_at, 'd MMM yyyy, h:mm a')}{t.note && t.type !== 'DEBIT' ? ` · ${t.note}` : ''}</p>
                    </div>
                    <span className={cn('shrink-0 text-sm font-semibold', credit ? 'text-success' : 'text-ink')}>
                      <span className="sr-only">{credit ? 'Credit' : 'Deduction'} </span>{credit ? '+' : '−'}{tokens(t.tokens)}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}

function TopUpCard({ pending }: { pending?: { id: string; tokens: number; created_at: string } }) {
  const qc = useQueryClient();
  const [pack, setPack] = React.useState<string>('25');
  const [note, setNote] = React.useState('');
  const request = useMutation({
    mutationFn: async () => must(await supabase.rpc('broker_request_topup', { p_tokens: Number(pack), p_note: note.trim() || undefined })),
    onSuccess: () => { toast.success('Top-up requested. Dwello will credit it after confirming your payment.'); setNote(''); qc.invalidateQueries({ queryKey: ['broker'] }); },
  });
  const cancel = useMutation({
    mutationFn: async (id: string) => must(await supabase.rpc('broker_cancel_topup', { p_request: id })),
    onSuccess: () => { toast.success('Request cancelled'); qc.invalidateQueries({ queryKey: ['broker'] }); },
  });
  return (
    <section className="mt-6 rounded-[16px] border border-[#D9D9D9] p-5" aria-labelledby="topup-h">
      <h2 id="topup-h" className="text-[18px] font-medium leading-6">Request top-up</h2>
      {pending ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-card bg-warn-soft p-4 text-sm" role="status">
          <span className="flex items-center gap-2 text-ink"><Clock className="h-4 w-4 text-warn" aria-hidden />{tokens(pending.tokens)} requested {formatIST(pending.created_at, 'd MMM, h:mm a')} · waiting for Dwello</span>
          <Button size="sm" variant="ghost" loading={cancel.isPending} onClick={() => cancel.mutate(pending.id)}>Cancel request</Button>
        </div>
      ) : (
        <>
          <p className="mt-1 text-sm text-ink-muted">Pick a pack. Dwello confirms your payment offline (no online payment here) and credits your wallet.</p>
          <RadioGroup.Root value={pack} onValueChange={setPack} aria-label="Token pack" className="mt-4 grid grid-cols-3 gap-3">
            {PACKS.map((p) => (
              <RadioGroup.Item key={p} value={String(p)}
                className="flex min-h-[72px] flex-col items-center justify-center rounded-card border border-line bg-white text-center hover:border-ink/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary data-[state=checked]:border-2 data-[state=checked]:border-primary data-[state=checked]:bg-primary-soft">
                <span className="text-[22px] leading-7 text-ink">{p}</span><span className="text-xs text-ink-muted">tokens</span>
              </RadioGroup.Item>
            ))}
          </RadioGroup.Root>
          <label className="mt-4 flex flex-col gap-1.5 text-sm font-medium">Payment reference (optional)
            <Input value={note} maxLength={300} placeholder="e.g. UPI ref 4123 5678 9012" onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="mt-4 flex justify-end"><Button loading={request.isPending} onClick={() => request.mutate()}>Request {pack} tokens</Button></div>
        </>
      )}
    </section>
  );
}
