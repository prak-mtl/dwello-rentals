import * as React from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarDays, Check, Clock, Home as HomeIcon, Lock, MapPin, MessageCircle, Phone, Wallet } from 'lucide-react';
import { supabase, AppError } from '@/lib/supabase';
import { must } from '@/features/owner/rows';
import type { RpcReturns } from '@/lib/database.types';
import { cn, formatIST, formatRent, newIdempotencyKey } from '@/lib/utils';
import { mediaUrl } from '@/lib/media';
import { useCountdown } from '@/lib/serverTime';
import { Button, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Skeleton, StatusPill, Tabs, TabsContent, TabsList, TabsTrigger, Textarea } from '@/components/ui';
import { Mailbox } from '@/components/illustrations';
import { useShell } from '@/components/layout/ShellContext';
import { useAuth } from '@/features/auth/AuthProvider';
import { SERVICE_LOCALITIES } from '@/features/auth/RolePicker';
import { useMyCalendar, type CalendarEvent } from '@/features/calendar/api';
import { ScheduleVisitDialog } from '@/features/calendar/ScheduleVisitDialog';
import { usePlaces } from '@/features/search/api';

type Lead = RpcReturns<'broker_lead_inbox'>[number];

/** One idempotency key per attempt, kept across double-clicks, retries and reloads (BR-010). */
function acceptKey(attemptId: string) {
  const k = `dwello:accept-key:${attemptId}`;
  try {
    const existing = sessionStorage.getItem(k);
    if (existing) return existing;
    const fresh = newIdempotencyKey();
    sessionStorage.setItem(k, fresh);
    return fresh;
  } catch { return `${attemptId}-accept`; }
}
const tokens = (n: number) => `${n} token${n === 1 ? '' : 's'}`;
const visitLabel = (d: string | null) => (d ? formatIST(d, "EEE d MMM, h:mm a") : 'time to be set');

export function useBrokerWallet(userId: string | null) {
  return useQuery({
    queryKey: ['broker', 'wallet', userId], enabled: !!userId,
    queryFn: async () => must(await supabase.from('wallets').select('balance').eq('broker_id', userId!).maybeSingle()),
  });
}

/** Agent app (Phase 4): sequential lead offers with a live server countdown; tokens only on Accept. */
export function BrokerDashboard() {
  const { userId, profile } = useAuth();
  const qc = useQueryClient();
  const wallet = useBrokerWallet(userId);
  const inbox = useQuery({
    queryKey: ['broker', 'inbox', userId], enabled: !!userId,
    queryFn: async () => must(await supabase.rpc('broker_lead_inbox')),
    refetchInterval: 60_000,
  });
  const calendar = useMyCalendar();

  // Realtime: new offers, expiries and moves arrive without a refresh.
  React.useEffect(() => {
    if (!userId) return;
    const ch = supabase.channel(`lead-attempts:${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'lead_attempts', filter: `broker_id=eq.${userId}` },
        () => qc.invalidateQueries({ queryKey: ['broker'] }))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'calendar_events', filter: `broker_id=eq.${userId}` },
        () => { qc.invalidateQueries({ queryKey: ['broker'] }); qc.invalidateQueries({ queryKey: ['calendar'] }); })
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [userId, qc]);

  const leads = inbox.data ?? [];
  const offered = leads.filter((l) => l.decision === 'PENDING' && l.is_current);
  const mine = leads.filter((l) => l.accepted_by_me && l.lead_status === 'ACCEPTED');
  const past = leads.filter((l) => !(l.decision === 'PENDING' && l.is_current) && !l.accepted_by_me);
  const balance = wallet.data?.balance ?? 0;
  const eventsById = new Map((calendar.data ?? []).map((e) => [e.event_id, e]));

  return (
    <div className="mx-auto max-w-5xl px-4 pb-16 pt-6 sm:px-8 md:pt-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-9 text-ink">Lead inbox</h1>
          <p className="mt-1 text-sm text-ink-muted">Hi {profile?.first_name ?? ''}. Each lead is offered to one agent at a time. Respond before the timer runs out.</p>
        </div>
        <Link to="/broker/wallet" className={cn('flex min-h-[44px] items-center gap-2 rounded-full border px-4 text-sm hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
          balance === 0 ? 'border-danger text-danger' : 'border-line')}>
          <Wallet className="h-4 w-4" aria-hidden />
          {wallet.isLoading ? 'Wallet…' : <><span className="font-semibold">{balance}</span> {balance === 1 ? 'token' : 'tokens'}</>}
        </Link>
      </div>

      {inbox.error && <ErrorState error={inbox.error} onRetry={() => inbox.refetch()} />}
      <Tabs defaultValue="offered" className="mt-6">
        <TabsList>
          <TabsTrigger value="offered">Offered to you{offered.length ? ` (${offered.length})` : ''}</TabsTrigger>
          <TabsTrigger value="mine">My leads{mine.length ? ` (${mine.length})` : ''}</TabsTrigger>
          <TabsTrigger value="past">Past</TabsTrigger>
          <TabsTrigger value="performance">Performance</TabsTrigger>
        </TabsList>
        <TabsContent value="offered" className="mt-5">
          {inbox.isLoading ? <Grid><Skeleton className="h-56" /><Skeleton className="h-56" /></Grid>
            : !offered.length ? <EmptyState illustration={<Mailbox size={100} />} title="No leads waiting" body="When a tenant reserves a visit or an owner lists in your localities, it's offered here first." />
              : <Grid>{offered.map((l) => <OfferCard key={l.attempt_id} lead={l} balance={balance} />)}</Grid>}
        </TabsContent>
        <TabsContent value="mine" className="mt-5">
          {!mine.length ? <EmptyState illustration={<Mailbox size={100} />} title="No accepted leads yet" body="Leads you accept appear here with their next step." />
            : <div className="flex flex-col gap-3">{mine.map((l) => <MyLeadRow key={l.attempt_id} lead={l} event={l.event_id ? eventsById.get(l.event_id) : undefined} />)}</div>}
        </TabsContent>
        <TabsContent value="past" className="mt-5">
          {!past.length ? <EmptyState illustration={<Mailbox size={100} />} title="Nothing here yet" body="Rejected and expired offers show up here." />
            : <ul className="divide-y divide-line rounded-card border border-line">{past.map((l) => (
              <li key={l.attempt_id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                <span className="min-w-0"><span className="block text-ink">{l.listing_title}</span>
                  <span className="text-ink-muted">{l.lead_type === 'TENANT_LEAD' ? 'Tenant lead' : 'House owner lead'} · offered {formatIST(l.dispatched_at, 'd MMM, h:mm a')}</span></span>
                <StatusPill tone="neutral">{l.decision === 'REJECTED' ? 'You rejected' : l.decision === 'EXPIRED' ? 'Timed out' : l.lead_status === 'CANCELLED' ? 'Cancelled' : 'Moved on'}</StatusPill>
              </li>))}</ul>}
        </TabsContent>
        <TabsContent value="performance" className="mt-5 flex flex-col gap-5">
          <MetricsPanel userId={userId} />
          <LocalitiesCard userId={userId} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Grid({ children }: { children: React.ReactNode }) { return <div className="grid gap-4 md:grid-cols-2">{children}</div>; }

function OfferCard({ lead: l, balance }: { lead: Lead; balance: number }) {
  const qc = useQueryClient();
  const { expired, label, ms } = useCountdown(l.deadline);
  const [rejectOpen, setRejectOpen] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const short = balance < l.token_cost;

  const accept = useMutation({
    mutationFn: async () => must(await supabase.rpc('accept_lead', { p_attempt: l.attempt_id, p_idempotency_key: acceptKey(l.attempt_id) })) as { tokens_charged?: number; replayed?: boolean },
    onSuccess: (r) => { toast.success(`Lead accepted · ${tokens(r.tokens_charged ?? l.token_cost)} deducted`); qc.invalidateQueries({ queryKey: ['broker'] }); qc.invalidateQueries({ queryKey: ['calendar'] }); },
    onError: (e) => {
      const code = e instanceof AppError ? e.code : '';
      toast.error((e as Error).message);
      if (['LEAD_EXPIRED', 'NOT_CURRENT_ATTEMPT', 'INSUFFICIENT_BALANCE'].includes(code ?? '')) qc.invalidateQueries({ queryKey: ['broker'] });
    },
  });
  const reject = useMutation({
    mutationFn: async () => must(await supabase.rpc('reject_lead', { p_attempt: l.attempt_id, p_reason: reason.trim() || undefined })),
    onSuccess: () => { toast.success('Passed to the next agent'); setRejectOpen(false); qc.invalidateQueries({ queryKey: ['broker'] }); },
  });

  return (
    <article className={cn('flex flex-col overflow-hidden rounded-[16px] border border-[#D9D9D9] bg-white', expired && 'opacity-50 grayscale')} aria-disabled={expired || undefined}>
      <div className="flex gap-4 p-4">
        <div className="relative h-[84px] w-[100px] shrink-0 overflow-hidden rounded-[10px] bg-surface-band">
          {l.cover_path ? <img src={mediaUrl(l.cover_path, 'thumb')} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
            : <HomeIcon className="m-auto mt-7 h-6 w-6 text-ink-muted" aria-hidden />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <StatusPill tone={l.lead_type === 'TENANT_LEAD' ? 'info' : 'primary'}>{l.lead_type === 'TENANT_LEAD' ? 'Tenant lead' : 'House owner lead'}</StatusPill>
            <StatusPill tone={expired ? 'neutral' : ms < 3 * 60_000 ? 'danger' : 'warn'}>
              <Clock className="h-3.5 w-3.5" aria-hidden />{expired ? 'Expired' : <span className="tabular-nums" role="timer" aria-live="off">{label}</span>}
            </StatusPill>
          </div>
          <h3 className="mt-1.5 truncate text-[17px] text-ink">{l.listing_title}</h3>
          <p className="flex items-center gap-1 text-sm text-ink-muted"><MapPin className="h-3.5 w-3.5" aria-hidden />{l.locality}, {l.city} · {formatRent(l.rent_monthly)}{l.room_name ? ` · ${l.room_name}` : ''}</p>
        </div>
      </div>
      <div className="border-t border-line px-4 py-3 text-sm">
        {l.lead_type === 'TENANT_LEAD'
          ? <p className="text-ink">Tenant · requested visit {visitLabel(l.visit_datetime)}</p>
          : <p className="text-ink">Owner {l.owner_first_name ?? ''} · wants an agent to bring tenants for this home</p>}
        <p className="mt-1 flex items-center gap-1 text-xs text-ink-muted"><Lock className="h-3.5 w-3.5" aria-hidden />Names and phone numbers unlock 4 hours before the visit, after you accept.</p>
      </div>
      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-line p-4">
        {short && !expired ? (
          <Button asChild className="flex-1" variant="outline"><Link to="/broker/wallet"><Wallet className="h-4 w-4" aria-hidden />Top up to accept · needs {tokens(l.token_cost)}</Link></Button>
        ) : (
          <Button className="flex-1" disabled={expired} loading={accept.isPending} onClick={() => accept.mutate()}
            aria-label={`Accept lead for ${l.listing_title}, costs ${tokens(l.token_cost)}`}>Accept · {tokens(l.token_cost)}</Button>
        )}
        <Button variant="secondary" disabled={expired || accept.isPending} onClick={() => setRejectOpen(true)}>Reject</Button>
        {short && !expired && <p className="w-full text-xs text-danger">You have {tokens(balance)}. Accept is disabled until you top up.</p>}
      </div>
      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent title="Reject this lead?" size="sm" layout="plain">
          <div className="px-6 pb-2 pt-3">
            <p className="mb-4 text-sm text-ink-muted">It moves to the next agent straight away. No tokens are deducted.</p>
            <Field label="Reason (optional, only Dwello sees it)" htmlFor={`reason-${l.attempt_id}`}>
              <Textarea id={`reason-${l.attempt_id}`} className="min-h-[80px]" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
            </Field>
          </div>
          <DialogFooter className="border-t-0">
            <Button variant="link" onClick={() => setRejectOpen(false)}>Go back</Button>
            <Button variant="danger" loading={reject.isPending} disabled={expired} onClick={() => reject.mutate()}>Reject lead</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </article>
  );
}

/** Accepted lead with its next action (BR-011): schedule → visit → contact unlocks → handed off offline. */
function MyLeadRow({ lead: l, event }: { lead: Lead; event?: CalendarEvent }) {
  const { openMessages } = useShell();
  const [schedule, setSchedule] = React.useState(false);
  const tenantLead = l.lead_type === 'TENANT_LEAD';
  const who = tenantLead ? (l.tenant_first_name ?? 'Tenant') : `Owner ${l.owner_first_name ?? ''}`;
  const next: { label: string; tone: 'warn' | 'info' | 'success' | 'neutral' } =
    l.event_status === 'DRAFT' ? { label: tenantLead ? 'Schedule visit' : 'Schedule owner meeting', tone: 'warn' }
      : l.event_status === 'SCHEDULED' ? { label: `Visit ${visitLabel(l.visit_datetime)}`, tone: 'info' }
        : l.event_status === 'UNLOCKED' ? { label: 'Contact unlocked', tone: 'success' }
          : l.event_status === 'HANDED_OFF_OFFLINE' ? { label: 'Handed off · done', tone: 'neutral' } : { label: 'Cancelled', tone: 'neutral' };
  return (
    <article className="flex flex-wrap items-center gap-4 rounded-[16px] border border-[#D9D9D9] bg-white p-4">
      <div className="relative h-[64px] w-[80px] shrink-0 overflow-hidden rounded-[10px] bg-surface-band">
        {l.cover_path && <img src={mediaUrl(l.cover_path, 'thumb')} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill tone={tenantLead ? 'info' : 'primary'}>{tenantLead ? 'Tenant lead' : 'House owner lead'}</StatusPill>
          <StatusPill tone={next.tone}>{next.label}</StatusPill>
        </div>
        <p className="mt-1 truncate text-ink">{l.listing_title}</p>
        <p className="text-sm text-ink-muted">{who} · {l.locality}{tenantLead ? ` · ${visitLabel(l.visit_datetime)}` : ''}</p>
        {(l.event_status === 'DRAFT' || l.event_status === 'SCHEDULED') && l.unlock_at && (
          <p className="text-xs text-ink-muted">Contact unlocks {formatIST(l.unlock_at, "EEE d MMM, h:mm a")}</p>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {(l.event_status === 'DRAFT' || l.event_status === 'SCHEDULED') && event && (
          <Button size="sm" variant={l.event_status === 'DRAFT' ? 'primary' : 'secondary'} onClick={() => setSchedule(true)}>
            <CalendarDays className="h-4 w-4" aria-hidden />{l.event_status === 'DRAFT' ? next.label : 'Reschedule'}
          </Button>
        )}
        {l.event_status === 'UNLOCKED' && <Button asChild size="sm" variant="secondary"><Link to="/calendar"><Phone className="h-4 w-4" aria-hidden />View contact</Link></Button>}
        {l.thread_id && <Button size="sm" variant="secondary" onClick={() => openMessages(l.thread_id)}><MessageCircle className="h-4 w-4" aria-hidden />Chat</Button>}
      </div>
      {event && <ScheduleVisitDialog event={event} open={schedule} onOpenChange={setSchedule} />}
    </article>
  );
}

const fmtDuration = (s: number | null | undefined) => (s == null ? '—' : s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);

/** Private to the agent (and Dwello). BR-009: performance metrics only, no ratings or reviews. */
function MetricsPanel({ userId }: { userId: string | null }) {
  const metrics = useQuery({
    queryKey: ['broker', 'metrics', userId], enabled: !!userId,
    queryFn: async () => must(await supabase.rpc('my_broker_metrics'))[0] ?? null,
  });
  const m = metrics.data;
  const pct = (n: number | undefined) => (n == null ? '—' : `${Math.round(n * 100)}%`);
  const tiles: [string, string, string][] = [
    ['Acceptance rate', m?.is_new ? 'New' : pct(m?.acceptance_rate), 'Leads accepted ÷ offered, last 90 days'],
    ['Avg response time', fmtDuration(m?.avg_response_seconds), 'From offer to your accept or reject'],
    ['Visit completion', m?.is_new ? 'New' : pct(m?.visit_completion_rate), 'Visits handed off ÷ leads accepted'],
  ];
  return (
    <section className="rounded-[16px] border border-[#D9D9D9] p-5" aria-labelledby="metrics-h">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="metrics-h" className="text-[18px] font-medium leading-6">Your performance</h2>
          <p className="mt-0.5 flex items-center gap-1 text-xs text-ink-muted"><Lock className="h-3.5 w-3.5" aria-hidden />Private to you and Dwello. It decides who is offered the next lead first.</p>
        </div>
        {m && <StatusPill tone="neutral">{m.dispatches_90d} offered · {m.accepted_leads} accepted · {m.completed_visits} visits done</StatusPill>}
      </div>
      {metrics.error ? <ErrorState error={metrics.error} onRetry={() => metrics.refetch()} /> : (
        <dl className="mt-4 grid gap-3 sm:grid-cols-3">
          {tiles.map(([k, v, hint]) => (
            <div key={k} className="rounded-card bg-surface-muted p-4">
              <dt className="text-xs text-ink-muted">{k}</dt>
              <dd className="mt-1 text-[24px] leading-8 text-ink">{metrics.isLoading ? <Skeleton className="h-7 w-16" /> : v}</dd>
              <p className="mt-1 text-xs text-ink-muted">{hint}</p>
            </div>
          ))}
        </dl>
      )}
      {m?.is_new && <p className="mt-3 text-xs text-ink-muted">You're new: until you've been offered 5 leads, ranking treats you as average so you still get offers.</p>}
    </section>
  );
}

function LocalitiesCard({ userId }: { userId: string | null }) {
  const qc = useQueryClient();
  const places = usePlaces();
  const profile = useQuery({
    queryKey: ['broker', 'profile', userId], enabled: !!userId,
    queryFn: async () => must(await supabase.from('broker_profiles').select('localities').eq('user_id', userId!).single()),
  });
  const [locs, setLocs] = React.useState<string[]>([]);
  React.useEffect(() => { setLocs(profile.data?.localities ?? []); }, [profile.data]);
  const options = React.useMemo(() => [...new Set([...SERVICE_LOCALITIES, ...(places.data ?? []).filter((p) => p.kind === 'locality').map((p) => p.name), ...locs])], [places.data, locs]);
  const dirty = [...locs].sort().join() !== [...(profile.data?.localities ?? [])].sort().join();
  const save = useMutation({
    mutationFn: async () => must(await supabase.rpc('set_broker_localities', { p_localities: locs })),
    onSuccess: () => { toast.success('Localities updated'); qc.invalidateQueries({ queryKey: ['broker', 'profile'] }); },
  });
  return (
    <section className="rounded-[16px] border border-[#D9D9D9] p-5" aria-labelledby="locs-h">
      <h2 id="locs-h" className="text-[18px] font-medium leading-6">Localities you serve</h2>
      <p className="mt-0.5 text-sm text-ink-muted">You're offered leads for homes in these localities.</p>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Localities">
        {options.map((l) => {
          const on = locs.includes(l);
          return (
            <button key={l} type="button" aria-pressed={on} onClick={() => setLocs((s) => (on ? s.filter((x) => x !== l) : [...s, l]))}
              className={cn('inline-flex h-10 items-center gap-1.5 rounded-full border px-4 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                on ? 'border-primary bg-primary-soft text-primary' : 'border-[#BDBDBD] hover:border-ink')}>
              {on && <Check className="h-4 w-4" aria-hidden />}{l}
            </button>
          );
        })}
      </div>
      {dirty && <div className="mt-3 flex gap-2">
        <Button size="sm" disabled={!locs.length} loading={save.isPending} onClick={() => save.mutate()}>Save localities</Button>
        <Button size="sm" variant="link" onClick={() => setLocs(profile.data?.localities ?? [])}>Undo</Button>
      </div>}
    </section>
  );
}
