import * as React from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, ChevronRight, Clock, MapPin, UserCheck } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { must } from '@/features/owner/rows';
import type { Json, RpcReturns, Tables } from '@/lib/database.types';
import { cn, formatIST } from '@/lib/utils';
import { useCountdown } from '@/lib/serverTime';
import { Button, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Select, Skeleton, StatusPill, Switch, Textarea } from '@/components/ui';
import { Mailbox } from '@/components/illustrations';
import { useAuth } from '@/features/auth/AuthProvider';
import { SERVICE_LOCALITIES } from '@/features/auth/RolePicker';
import { usePlaces } from '@/features/search/api';

type Assignment = Tables<'creator_assignments'>;
/** Offer facts for every request offered to this creator; address_line/pincode stay null until they accept. */
type Request = RpcReturns<'my_creator_requests'>[number];
type Row = Assignment & { request: Request | undefined; listing: { id: string; title: string; status: string } | undefined };

export const CHECKLIST_KEYS = ['listing_created', 'verification_done', 'property_media_done', 'area_media_done', 'payment_collected'] as const;
export const checklistCount = (c: Json) => CHECKLIST_KEYS.filter((k) => (c as Record<string, boolean>)?.[k]).length;

const DAYS = [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']] as const;
const TIMES = Array.from({ length: 29 }, (_, i) => { const h = 7 + Math.floor(i / 2); return `${String(h).padStart(2, '0')}:${i % 2 ? '30' : '00'}`; });
const REJECT_REASONS = ['Not available at that time', 'Too far from me', 'Already fully booked', 'Other'];
const kindOf = (r?: Request) => (r?.property_type === 'SHARED' ? 'Shared flat' : `${r?.bhk ?? ''} BHK ${r?.property_type === 'HOME' ? 'home' : 'flat'}`);

export function useCreatorAssignments(userId: string | null) {
  return useQuery({
    queryKey: ['creator', 'assignments', userId],
    enabled: !!userId,
    queryFn: async (): Promise<Row[]> => {
      const asg = must(await supabase.from('creator_assignments').select('*').eq('creator_id', userId!).order('dispatched_at', { ascending: false }));
      const ids = asg.map((a) => a.request_id);
      const reqs = ids.length ? (must(await supabase.rpc('my_creator_requests')) ?? []) : [];
      const ls = ids.length ? must(await supabase.from('listings').select('id, title, status, request_id').in('request_id', ids)) : [];
      return asg.map((a) => ({ ...a, request: reqs.find((r) => r.id === a.request_id), listing: ls.find((l) => l.request_id === a.request_id) }));
    },
  });
}

/** Creator field app home: availability, requests inbox (BR-003 offers with live countdown), work in progress. */
export function CreatorDashboard() {
  const { userId, profile } = useAuth();
  const qc = useQueryClient();
  const assignments = useCreatorAssignments(userId);

  React.useEffect(() => {
    if (!userId) return;
    const ch = supabase.channel(`creator-asg:${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'creator_assignments', filter: `creator_id=eq.${userId}` },
        () => qc.invalidateQueries({ queryKey: ['creator'] }))
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [userId, qc]);

  const rows = assignments.data ?? [];
  const pending = rows.filter((a) => a.decision === 'PENDING' && a.request?.current_assignment_id === a.id);
  const inProgress = rows.filter((a) => a.decision === 'ACCEPTED' && !a.submitted_at && a.request?.status !== 'CANCELLED');
  const published = rows.filter((a) => a.decision === 'ACCEPTED' && a.submitted_at);

  return (
    <div className="mx-auto max-w-5xl px-4 pb-16 pt-6 sm:px-8 md:pt-10">
      <h1 className="text-[28px] leading-9 text-ink">Hi {profile?.first_name ?? ''}</h1>
      <p className="mt-1 text-sm text-ink-muted">Accept a request, visit on-site, complete the 5 tasks and publish. Listings go live immediately.</p>
      <AvailabilityCard userId={userId} />

      {assignments.error && <ErrorState error={assignments.error} onRetry={() => assignments.refetch()} />}
      <section className="mt-10" aria-labelledby="new-h">
        <h2 id="new-h" className="text-[18px] font-medium leading-6">Requests inbox{pending.length ? ` (${pending.length})` : ''}</h2>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {assignments.isLoading && <><Skeleton className="h-52" /><Skeleton className="h-52" /></>}
          {!assignments.isLoading && !pending.length && (
            <EmptyState className="md:col-span-2" illustration={<Mailbox size={100} />} title="No new requests"
              body="When an owner in your localities submits a request, it's offered to you here, one creator at a time." />
          )}
          {pending.map((a) => <OfferCard key={a.id} row={a} />)}
        </div>
      </section>

      <section className="mt-10" aria-labelledby="prog-h">
        <h2 id="prog-h" className="text-[18px] font-medium leading-6">In progress</h2>
        <div className="mt-4 flex flex-col gap-3">
          {!assignments.isLoading && !inProgress.length && <p className="text-sm text-ink-muted">Nothing in progress.</p>}
          {inProgress.map((a) => {
            const n = checklistCount(a.checklist);
            return (
              <Link key={a.id} to={`/creator/assignment/${a.id}`}
                className="flex items-center justify-between gap-4 rounded-card border border-line p-4 hover:border-ink/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                <div className="min-w-0">
                  <p className="truncate text-body text-ink">{a.listing?.title || a.request?.address_line}</p>
                  <p className="text-sm text-ink-muted">{a.request?.locality} · On-site {formatIST(a.request?.preferred_onsite_datetime, 'EEE d MMM, h:mm a')}</p>
                </div>
                <div className="flex items-center gap-3">
                  <div className="hidden w-32 sm:block" aria-hidden>
                    <div className="h-1.5 rounded-full bg-line"><div className="h-1.5 rounded-full bg-primary" style={{ width: `${(n / 5) * 100}%` }} /></div>
                  </div>
                  <StatusPill tone={n === 5 ? 'success' : 'primary'}>{n}/5 tasks</StatusPill>
                  <ChevronRight className="h-5 w-5 text-ink-muted" aria-hidden />
                </div>
              </Link>
            );
          })}
        </div>
      </section>

      <section className="mt-10" aria-labelledby="pub-h">
        <h2 id="pub-h" className="text-[18px] font-medium leading-6">Published</h2>
        <ul className="mt-4 divide-y divide-line rounded-card border border-line">
          {!published.length && <li className="px-4 py-3 text-sm text-ink-muted">Listings you publish appear here.</li>}
          {published.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div><p className="text-ink">{a.listing?.title}</p><p className="text-sm text-ink-muted">{a.request?.locality} · Published {formatIST(a.submitted_at, 'd MMM yyyy')}</p></div>
              {a.listing && <Button asChild variant="secondary" size="sm"><Link to={`/listing/${a.listing.id}`}>View listing</Link></Button>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

type Slots = Record<string, { on: boolean; from: string; to: string }>;
function toSlots(ws: Json | undefined): Slots {
  const w = (ws ?? {}) as Record<string, string[]>;
  return Object.fromEntries(DAYS.map(([k]) => {
    const [from = '10:00', to = '18:00'] = (w[k]?.[0] ?? '').split('-').filter(Boolean);
    return [k, { on: !!w[k]?.length, from, to }];
  }));
}

function AvailabilityCard({ userId }: { userId: string | null }) {
  const qc = useQueryClient();
  const places = usePlaces();
  const prof = useQuery({
    queryKey: ['creator', 'profile', userId],
    enabled: !!userId,
    queryFn: async () => must(await supabase.from('creator_profiles').select('*').eq('user_id', userId!).single()),
  });
  const [slots, setSlots] = React.useState<Slots>(() => toSlots(undefined));
  const [locs, setLocs] = React.useState<string[]>([]);
  React.useEffect(() => { if (prof.data) { setSlots(toSlots(prof.data.weekly_slots)); setLocs(prof.data.localities); } }, [prof.data]);
  const options = React.useMemo(() => [...new Set([...SERVICE_LOCALITIES, ...(places.data ?? []).filter((p) => p.kind === 'locality').map((p) => p.name), ...locs])], [places.data, locs]);

  const save = useMutation({
    mutationFn: async (a: { status: 'AVAILABLE' | 'UNAVAILABLE'; slots?: boolean; localities?: boolean }) => {
      let weekly: Json | undefined;
      if (a.slots) {
        const bad = DAYS.find(([k]) => slots[k].on && slots[k].from >= slots[k].to);
        if (bad) throw new Error(`${bad[1]}: the end time must be after the start time`);
        weekly = Object.fromEntries(DAYS.filter(([k]) => slots[k].on).map(([k]) => [k, [`${slots[k].from}-${slots[k].to}`]]));
      }
      if (a.localities && !locs.length) throw new Error('Choose at least one locality');
      return must(await supabase.rpc('creator_set_availability', { p_status: a.status, p_weekly_slots: weekly, p_localities: a.localities ? locs : undefined }));
    },
    onSuccess: (_d, a) => {
      toast.success(a.slots ? 'Weekly slots saved' : a.localities ? 'Localities saved' : a.status === 'AVAILABLE' ? "You're available for new requests" : "You won't get new requests");
      qc.invalidateQueries({ queryKey: ['creator', 'profile'] });
    },
  });

  if (prof.isLoading) return <Skeleton className="mt-6 h-40" />;
  if (prof.error) return <ErrorState error={prof.error} onRetry={() => prof.refetch()} />;
  const status = prof.data?.availability_status ?? 'UNAVAILABLE';
  const available = status === 'AVAILABLE';
  const locsDirty = [...locs].sort().join() !== [...(prof.data?.localities ?? [])].sort().join();

  return (
    <section className="mt-6 rounded-[16px] border border-[#D9D9D9] p-5" aria-labelledby="avail-h">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 id="avail-h" className="text-[18px] font-medium leading-6">Availability</h2>
          <p className="text-sm text-ink-muted">{available ? 'You receive new on-site requests in your localities.' : 'You won’t be offered new requests. Accepted work stays with you.'}</p>
        </div>
        <label className="flex min-h-[44px] items-center gap-3 text-sm font-medium">
          <StatusPill tone={available ? 'success' : 'neutral'} size="md">{available ? 'Available' : 'Unavailable'}</StatusPill>
          <Switch checked={available} disabled={save.isPending} aria-label="Available for new requests"
            onCheckedChange={(c) => save.mutate({ status: c ? 'AVAILABLE' : 'UNAVAILABLE' })} />
        </label>
      </div>

      <fieldset className="mt-5">
        <legend className="text-sm font-medium">Localities you serve</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {options.map((l) => {
            const on = locs.includes(l);
            return (
              <button key={l} type="button" aria-pressed={on} onClick={() => setLocs((s) => (on ? s.filter((x) => x !== l) : [...s, l]))}
                className={cn('inline-flex h-10 items-center gap-1.5 rounded-full border px-4 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                  on ? 'border-primary bg-primary-soft text-primary' : 'border-[#BDBDBD] hover:border-ink')}>
                {on && <Check className="h-4 w-4" aria-hidden />}{l}
              </button>
            );
          })}
        </div>
        {locsDirty && (
          <div className="mt-3 flex gap-2">
            <Button size="sm" loading={save.isPending && save.variables?.localities} onClick={() => save.mutate({ status, localities: true })}>Save localities</Button>
            <Button size="sm" variant="link" onClick={() => setLocs(prof.data?.localities ?? [])}>Undo</Button>
          </div>
        )}
      </fieldset>

      <details className="mt-5 rounded-card border border-line">
        <summary className="flex min-h-[48px] cursor-pointer items-center justify-between px-4 text-sm font-medium">
          Weekly time slots
          <span className="text-xs font-normal text-ink-muted">{DAYS.filter(([k]) => slots[k].on).map(([, l]) => l.slice(0, 3)).join(', ') || 'None set'}</span>
        </summary>
        <div className="flex flex-col divide-y divide-line border-t border-line">
          {DAYS.map(([k, label]) => (
            <div key={k} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
              <label className="flex min-h-[44px] w-36 items-center gap-3 text-sm">
                <Switch checked={slots[k].on} aria-label={`Available on ${label}`} onCheckedChange={(c) => setSlots((s) => ({ ...s, [k]: { ...s[k], on: c } }))} />{label}
              </label>
              {slots[k].on ? (
                <div className="flex items-center gap-2 text-sm">
                  <Select aria-label={`${label} from`} className="h-10 w-28" value={slots[k].from} onChange={(e) => setSlots((s) => ({ ...s, [k]: { ...s[k], from: e.target.value } }))}>
                    {TIMES.map((t) => <option key={t}>{t}</option>)}
                  </Select>
                  <span aria-hidden>to</span>
                  <Select aria-label={`${label} to`} className="h-10 w-28" value={slots[k].to} onChange={(e) => setSlots((s) => ({ ...s, [k]: { ...s[k], to: e.target.value } }))}>
                    {TIMES.map((t) => <option key={t}>{t}</option>)}
                  </Select>
                  {slots[k].from >= slots[k].to && <span role="alert" className="text-xs text-danger">End must be after start</span>}
                </div>
              ) : <span className="text-sm text-ink-muted">Not available</span>}
            </div>
          ))}
          <div className="flex justify-end px-4 py-3">
            <Button size="sm" loading={save.isPending && save.variables?.slots} onClick={() => save.mutate({ status, slots: true })}>Save slots</Button>
          </div>
        </div>
      </details>
    </section>
  );
}

function OfferCard({ row: a }: { row: Row }) {
  const qc = useQueryClient();
  const { expired, label } = useCountdown(a.deadline);
  const [rejecting, setRejecting] = React.useState(false);
  const [reason, setReason] = React.useState(REJECT_REASONS[0]);
  const [other, setOther] = React.useState('');
  const respond = useMutation({
    mutationFn: async (v: { accept: boolean; reason?: string }) =>
      must(await supabase.rpc('creator_respond', { p_assignment: a.id, p_accept: v.accept, p_reason: v.reason })),
    onSuccess: (_d, v) => { toast.success(v.accept ? 'Accepted. See you on-site!' : 'Passed to the next creator'); setRejecting(false); qc.invalidateQueries({ queryKey: ['creator'] }); },
    onError: (e) => { toast.error((e as Error).message); qc.invalidateQueries({ queryKey: ['creator'] }); },
  });
  const r = a.request;
  return (
    <article className={cn('flex flex-col gap-3 rounded-[16px] border border-[#D9D9D9] p-5', expired && 'opacity-50 grayscale')} aria-disabled={expired}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-[18px] leading-6 text-ink">{kindOf(r)}</h3>
          <p className="mt-0.5 flex items-center gap-1 text-sm text-ink-muted"><MapPin className="h-4 w-4" aria-hidden />{r?.locality}, {r?.city}</p>
        </div>
        <StatusPill tone={expired ? 'neutral' : 'warn'} size="md">
          <Clock className="h-3.5 w-3.5" aria-hidden />{expired ? 'Expired' : <span className="tabular-nums" role="timer" aria-live="off">{label} left</span>}
        </StatusPill>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        <div><dt className="text-xs text-ink-muted">Preferred on-site</dt><dd className="text-ink">{formatIST(r?.preferred_onsite_datetime, "EEE d MMM, h:mm a")}</dd></div>
        <div><dt className="text-xs text-ink-muted">Broker preference</dt><dd className="text-ink">{r?.broker_preference === 'WITH_BROKER' ? 'With a Broker' : 'Without a Broker'}</dd></div>
        <div><dt className="text-xs text-ink-muted">Available from</dt><dd className="text-ink">{formatIST(r?.available_from, 'd MMM yyyy')}</dd></div>
        <div><dt className="text-xs text-ink-muted">Collect on-site</dt><dd className="text-ink">₹1,500 (Cash or UPI)</dd></div>
      </dl>
      <p className="text-xs text-ink-muted">The exact address is shown once you accept.</p>
      <div className="mt-auto flex gap-2">
        <Button className="flex-1" disabled={expired} loading={respond.isPending && respond.variables?.accept} onClick={() => respond.mutate({ accept: true })}>
          <UserCheck className="h-4 w-4" aria-hidden />Accept
        </Button>
        <Button className="flex-1" variant="secondary" disabled={expired || respond.isPending} onClick={() => setRejecting(true)}>Reject</Button>
      </div>
      <Dialog open={rejecting} onOpenChange={setRejecting}>
        <DialogContent title="Reject this request?" size="sm" layout="plain">
          <div className="flex flex-col gap-3 px-6 pb-2 pt-3">
            <p className="text-sm text-ink-muted">It moves to the next available creator in {r?.locality}. A reason is optional and only Dwello sees it.</p>
            <label className="flex flex-col gap-1.5 text-sm font-medium">Reason
              <Select value={reason} onChange={(e) => setReason(e.target.value)}>{REJECT_REASONS.map((x) => <option key={x}>{x}</option>)}</Select>
            </label>
            {reason === 'Other' && <label className="flex flex-col gap-1.5 text-sm font-medium">Tell us more (optional)
              <Textarea value={other} maxLength={500} onChange={(e) => setOther(e.target.value)} className="min-h-[90px]" />
            </label>}
          </div>
          <DialogFooter className="border-t-0">
            <Button variant="link" onClick={() => setRejecting(false)}>Go back</Button>
            <Button variant="danger" loading={respond.isPending} disabled={expired}
              onClick={() => respond.mutate({ accept: false, reason: reason === 'Other' ? (other.trim() || 'Other') : reason })}>Reject request</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </article>
  );
}
