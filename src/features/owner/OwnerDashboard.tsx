import * as React from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarDays, Check, ExternalLink, Home as HomeIcon, Plus } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import type { Enums, RpcReturns } from '@/lib/database.types';
import { cn, formatINR, formatIST } from '@/lib/utils';
import { mediaUrl } from '@/lib/media';
import { Button, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Skeleton, StatusPill, type PillTone } from '@/components/ui';
import { Mailbox } from '@/components/illustrations';
import { useAuth } from '@/features/auth/AuthProvider';
import { must } from './rows';

type OwnerRow = RpcReturns<'my_owner_requests'>[number];
type ReqStatus = Enums<'owner_request_status'>;
type ListingStatus = Enums<'listing_status'>;

/** Owner-facing timeline (Phase 3): Submitted → Creator assigned → On-site done → Published. */
const STEPS = ['Submitted', 'Creator assigned', 'On-site done', 'Published'] as const;
const STEP_INDEX: Record<ReqStatus, number> = {
  SUBMITTED: 0, DISPATCHING: 0, UNASSIGNED: 0, CREATOR_ASSIGNED: 1, ONSITE_DONE: 2, PUBLISHED: 3, CANCELLED: -1,
};
const LISTING: Record<ListingStatus, { tone: PillTone; label: string }> = {
  DRAFT: { tone: 'warn', label: 'Being created' }, PUBLISHED: { tone: 'success', label: 'Live' },
  RENTED: { tone: 'info', label: 'Rented' }, INACTIVE: { tone: 'neutral', label: 'Unavailable' },
};

export function useMyProperties(userId: string | null) {
  return useQuery({
    queryKey: ['owner', 'properties', userId],
    enabled: !!userId,
    queryFn: async () => must(await supabase.rpc('my_owner_requests')),
  });
}

export function OwnerDashboard() {
  const { userId, profile } = useAuth();
  const qc = useQueryClient();
  const props = useMyProperties(userId);
  const visits = useQuery({ queryKey: ['owner', 'calendar', userId], enabled: !!userId, queryFn: async () => must(await supabase.rpc('my_calendar', {})) });

  // Live: creator accepts / publishes while the owner is watching.
  React.useEffect(() => {
    if (!userId) return;
    const ch = supabase.channel(`owner-notifs:${userId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` },
        () => qc.invalidateQueries({ queryKey: ['owner'] }))
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [userId, qc]);

  const rows = props.data ?? [];
  return (
    <div className="mx-auto max-w-5xl px-4 pb-16 pt-6 sm:px-8 md:pt-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-9 text-ink">My properties</h1>
          <p className="mt-1 text-sm text-ink-muted">Hi {profile?.first_name ?? 'there'}. Track each request from submission to a live listing.</p>
        </div>
        <Button asChild size="lg"><Link to="/owner/new"><Plus className="h-4 w-4" aria-hidden />List your property</Link></Button>
      </div>

      <section className="mt-8 flex flex-col gap-4" aria-label="Properties">
        {props.isLoading && <><Skeleton className="h-56" /><Skeleton className="h-56" /></>}
        {props.error && <ErrorState error={props.error} onRetry={() => props.refetch()} />}
        {props.isSuccess && !rows.length && (
          <EmptyState illustration={<Mailbox size={110} />} title="No properties yet"
            body="Tell us the basics and a Dwello content creator will visit, verify, photograph and publish it for you."
            action={<Button asChild><Link to="/owner/new">List your property</Link></Button>} />
        )}
        {rows.map((r) => <PropertyCard key={r.request_id} row={r} />)}
      </section>

      <section className="mt-12" aria-labelledby="vis-h">
        <div className="flex items-center justify-between gap-4">
          <h2 id="vis-h" className="text-[18px] font-medium leading-6">Upcoming visits</h2>
          <Button asChild variant="secondary" size="sm"><Link to="/calendar"><CalendarDays className="h-4 w-4" aria-hidden />Open calendar</Link></Button>
        </div>
        <div className="mt-4">
          {visits.isLoading && <Skeleton className="h-24" />}
          {visits.error && <ErrorState error={visits.error} onRetry={() => visits.refetch()} />}
          {visits.data && (() => {
            const upcoming = visits.data.filter((v) => v.my_role === 'owner' && v.status !== 'CANCELLED' && v.scheduled_datetime
              && new Date(v.scheduled_datetime) > new Date(Date.now() - 3600_000)).slice(0, 6);
            if (!upcoming.length) return <p className="text-sm text-ink-muted">No visits scheduled yet. Agents schedule visits here once they accept a lead.</p>;
            return (
              <ul className="divide-y divide-line rounded-card border border-line">
                {upcoming.map((v) => (
                  <li key={v.event_id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <p className="font-medium">{v.listing_title}</p>
                      <p className="text-sm text-ink-muted">{v.visitor_summary ?? 'Visitor details pending'}</p>
                    </div>
                    <div className="flex items-center gap-3">
                      <StatusPill tone={v.event_type === 'OWNER_MEETING' ? 'primary' : 'info'}>{v.event_type === 'OWNER_MEETING' ? 'Agent meeting' : 'Tenant visit'}</StatusPill>
                      <span className="text-sm font-medium">{formatIST(v.scheduled_datetime)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            );
          })()}
        </div>
      </section>
    </div>
  );
}

function stepNote(r: OwnerRow): string | null {
  const creator = r.creator_first_name ? `${r.creator_first_name}${r.creator_last_initial ? ` ${r.creator_last_initial}` : ''}` : null;
  switch (r.status) {
    case 'SUBMITTED': case 'DISPATCHING': return 'Finding a content creator near you…';
    case 'UNASSIGNED': return 'No creator was free nearby. Dwello is assigning one for you.';
    case 'CREATOR_ASSIGNED': return `${creator ?? 'Your content creator'} visits on ${formatIST(r.preferred_onsite_datetime, "EEE, d MMM 'at' h:mm a")}.`;
    case 'ONSITE_DONE': return 'On-site visit done. Publishing…';
    case 'PUBLISHED': return r.published_at ? `Live since ${formatIST(r.published_at, 'd MMM yyyy')}.` : 'Your listing is live.';
    default: return null;
  }
}

function PropertyCard({ row: r }: { row: OwnerRow }) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = React.useState<null | 'cancel' | 'RENTED' | 'INACTIVE'>(null);
  const cancel = useMutation({
    mutationFn: async () => must(await supabase.rpc('cancel_owner_request', { p_request: r.request_id })),
    onSuccess: () => { toast.success('Request cancelled'); setConfirm(null); qc.invalidateQueries({ queryKey: ['owner'] }); },
  });
  const setStatus = useMutation({
    mutationFn: async (s: ListingStatus) => must(await supabase.rpc('owner_set_listing_status', { p_listing: r.listing_id!, p_status: s })),
    onSuccess: (_d, s) => {
      toast.success(s === 'RENTED' ? 'Marked as rented' : s === 'INACTIVE' ? 'Marked as unavailable' : 'Listing is live again');
      setConfirm(null); qc.invalidateQueries({ queryKey: ['owner'] }); qc.invalidateQueries({ queryKey: ['listings'] });
    },
  });
  const step = STEP_INDEX[r.status];
  const cancelled = r.status === 'CANCELLED';
  const cancellable = ['SUBMITTED', 'DISPATCHING', 'CREATOR_ASSIGNED', 'UNASSIGNED'].includes(r.status);
  const kind = r.property_type === 'SHARED' ? 'Shared flat' : `${r.bhk} BHK ${r.property_type === 'HOME' ? 'home' : 'flat'}`;
  const creator = r.creator_first_name ? `${r.creator_first_name}${r.creator_last_initial ? ` ${r.creator_last_initial}` : ''}` : null;

  return (
    <article className={cn('overflow-hidden rounded-[16px] border border-[#D9D9D9] bg-white', cancelled && 'opacity-70')}>
      <div className="flex flex-col gap-4 p-5 sm:flex-row">
        <div className="relative h-[120px] w-full shrink-0 overflow-hidden rounded-card bg-surface-band sm:w-[160px]">
          {r.cover_path ? <img src={mediaUrl(r.cover_path, 'card')} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
            : <div className="grid h-full place-items-center text-ink-muted"><HomeIcon className="h-8 w-8" strokeWidth={1.5} aria-hidden /></div>}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-[18px] leading-6 text-ink">{r.listing_title || r.address_line}</h2>
              <p className="mt-0.5 text-sm text-ink-muted">{r.address_line}, {r.locality}, {r.city} {r.pincode}</p>
              <p className="mt-0.5 text-sm text-ink-muted">{kind} · {r.broker_preference === 'WITH_BROKER' ? 'With a Broker' : 'Without a Broker'}</p>
            </div>
            {cancelled ? <StatusPill tone="neutral" size="md">Cancelled</StatusPill>
              : r.listing_status && r.listing_status !== 'DRAFT' ? <StatusPill tone={LISTING[r.listing_status].tone} size="md">{LISTING[r.listing_status].label}</StatusPill> : null}
          </div>

          {!cancelled && (
            <ol className="mt-5 grid grid-cols-4 gap-2" aria-label="Progress">
              {STEPS.map((label, i) => {
                const done = i <= step;
                const current = i === step + 1;
                return (
                  <li key={label} className="flex flex-col gap-1.5" aria-current={current ? 'step' : undefined}>
                    <span className={cn('h-1.5 rounded-full', done ? 'bg-primary' : current ? 'bg-primary/30' : 'bg-line')} aria-hidden />
                    <span className={cn('flex items-center gap-1 text-xs sm:text-sm', done ? 'text-ink' : current ? 'font-medium text-ink' : 'text-ink-muted')}>
                      {done && <Check className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />}{label}
                      <span className="sr-only">{done ? ' (done)' : current ? ' (in progress)' : ''}</span>
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
          {stepNote(r) && <p className="mt-3 text-sm text-ink" aria-live="polite">{stepNote(r)}</p>}

          <dl className="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
            <div><dt className="text-xs text-ink-muted">Content creator</dt><dd>{creator ?? (cancelled ? '—' : 'Not assigned yet')}</dd></div>
            <div><dt className="text-xs text-ink-muted">On-site visit</dt><dd>{formatIST(r.preferred_onsite_datetime, 'd MMM, h:mm a')}</dd></div>
            <div><dt className="text-xs text-ink-muted">On-site fee</dt><dd>
              {r.payment_collected_at ? `${formatINR(r.fee_amount)} paid · ${r.payment_mode === 'UPI' ? 'UPI' : 'Cash'}` : `${formatINR(r.fee_amount)} to the creator on-site`}
            </dd></div>
            {r.broker_preference === 'WITH_BROKER' && r.listing_status && r.listing_status !== 'DRAFT' && (
              <div><dt className="text-xs text-ink-muted">Agent</dt><dd>{r.agent_first_name ? `${r.agent_first_name} ${r.agent_last_initial ?? ''}` : 'Finding an agent'}</dd></div>
            )}
          </dl>
        </div>
      </div>

      {(r.listing_id && r.listing_status !== 'DRAFT') || cancellable ? (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line bg-surface-muted/60 px-5 py-3">
          {r.listing_id && r.listing_status !== 'DRAFT' && (
            <Button asChild variant="secondary" size="sm"><Link to={`/listing/${r.listing_id}`}><ExternalLink className="h-4 w-4" aria-hidden />View live listing</Link></Button>
          )}
          {r.listing_status === 'PUBLISHED' && <>
            <Button size="sm" variant="outline" onClick={() => setConfirm('RENTED')}>Mark as rented</Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirm('INACTIVE')}>Mark unavailable</Button>
          </>}
          {(r.listing_status === 'RENTED' || r.listing_status === 'INACTIVE') && (
            <Button size="sm" loading={setStatus.isPending} onClick={() => setStatus.mutate('PUBLISHED')}>Re-list</Button>
          )}
          {cancellable && <Button variant="ghost" size="sm" onClick={() => setConfirm('cancel')}>Cancel request</Button>}
        </div>
      ) : null}

      <Dialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        {confirm && (
          <DialogContent size="sm" layout="plain"
            title={confirm === 'cancel' ? 'Cancel this request?' : confirm === 'RENTED' ? 'Mark as rented?' : 'Mark as unavailable?'}>
            <div className="px-6 pb-2 pt-3 text-sm text-ink-muted">
              {confirm === 'cancel'
                ? 'The content creator visit will be called off. You can submit a new request any time.'
                : 'The listing comes off search. Open agent offers and upcoming visits for it are cancelled, and tenants who were chatting about it see that it has found a tenant. You can re-list it later.'}
            </div>
            <DialogFooter className="border-t-0">
              <Button variant="link" onClick={() => setConfirm(null)}>Go back</Button>
              {confirm === 'cancel'
                ? <Button variant="danger" loading={cancel.isPending} onClick={() => cancel.mutate()}>Cancel request</Button>
                : <Button loading={setStatus.isPending} onClick={() => setStatus.mutate(confirm)}>{confirm === 'RENTED' ? 'Mark as rented' : 'Mark unavailable'}</Button>}
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </article>
  );
}
