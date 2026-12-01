import * as React from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, ChevronDown, ChevronLeft, PartyPopper, WifiOff } from 'lucide-react';
import * as RadioGroup from '@radix-ui/react-radio-group';
import { supabase } from '@/lib/supabase';
import { must } from '@/features/owner/rows';
import type { Enums, Tables } from '@/lib/database.types';
import { cn, formatINR, formatIST } from '@/lib/utils';
import { Button, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input, Spinner, StatusPill, Textarea } from '@/components/ui';
import { Mailbox } from '@/components/illustrations';
import { CHECKLIST_KEYS, checklistCount } from './CreatorDashboard';
import { ListingTask } from './ListingTask';
import { MEDIA_MIN, MediaUploader } from './MediaUploader';

type Checklist = Record<(typeof CHECKLIST_KEYS)[number], boolean>;
type TaskKey = keyof Checklist;

const TASKS: { key: TaskKey; letter: string; title: string; hint: string }[] = [
  { key: 'listing_created', letter: 'a', title: 'Listing creation', hint: 'Every detail tenants see, 3 "In a glance" highlights, exact address + pin' },
  { key: 'verification_done', letter: 'b', title: 'Verification', hint: 'Owner identity, address and rent/terms confirmed in person' },
  { key: 'property_media_done', letter: 'c', title: 'Property photos & videos', hint: `At least ${MEDIA_MIN.PROPERTY} photos, tagged by room` },
  { key: 'area_media_done', letter: 'd', title: 'Area photos & videos', hint: `At least ${MEDIA_MIN.AREA} of the neighbourhood` },
  { key: 'payment_collected', letter: 'e', title: '₹1,500 collected', hint: 'Cash or UPI from the owner, on-site' },
];

function useTaskData(id: string) {
  return useQuery({
    queryKey: ['creator', 'task', id],
    queryFn: async () => {
      const a = must(await supabase.from('creator_assignments').select('*').eq('id', id).single());
      // RLS only shows the owner request (exact address) once this creator has accepted it.
      if (a.decision !== 'ACCEPTED') return { a, r: null, l: null, media: [], rooms: [] };
      const r = must(await supabase.from('owner_requests').select('*').eq('id', a.request_id).single());
      const l = (await supabase.from('listings').select('*').eq('request_id', a.request_id).maybeSingle()).data;
      const media = l ? must(await supabase.from('listing_media').select('*').eq('listing_id', l.id).order('sort_order')) : [];
      const rooms = l ? must(await supabase.from('rooms').select('*').eq('listing_id', l.id).order('sort_order')) : [];
      return { a, r, l, media, rooms };
    },
  });
}

/** BR-004 assignment workspace: five tasks; "Submit & publish" only when all five are done (re-checked by creator_submit). */
export function CreatorTaskPage() {
  const { id = '' } = useParams();
  const q = useTaskData(id);
  const qc = useQueryClient();
  const openKey = `dwello:creator-open-task:${id}`;
  const [open, setOpenState] = React.useState<TaskKey | null>(() => { try { return (localStorage.getItem(openKey) as TaskKey) || 'listing_created'; } catch { return 'listing_created'; } });
  const setOpen = (k: TaskKey | null) => { setOpenState(k); try { if (k) localStorage.setItem(openKey, k); } catch { /* ignore */ } };
  const [confirm, setConfirm] = React.useState(false);
  const [online, setOnline] = React.useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  React.useEffect(() => {
    const on = () => setOnline(true); const off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  const refetch = React.useCallback(() => qc.invalidateQueries({ queryKey: ['creator'] }), [qc]);

  const submit = useMutation({
    mutationFn: async () => must(await supabase.rpc('creator_submit', { p_assignment: id })),
    onSuccess: () => { toast.success('Published. The listing is live.'); setConfirm(false); refetch(); },
  });

  if (q.isLoading) return <Spinner className="min-h-[50vh]" />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const { a, r: req, l, media, rooms } = q.data!;
  if (a.decision !== 'ACCEPTED' || !req) {
    return <EmptyState className="min-h-[60vh]" illustration={<Mailbox />} title="This request isn't assigned to you"
      body="Accept a request from your inbox to start the on-site tasks." action={<Button asChild><Link to="/creator">Back to requests</Link></Button>} />;
  }
  const r = req;
  const checklist = a.checklist as Checklist;
  const done = checklistCount(a.checklist);

  if (a.submitted_at && l) {
    return (
      <EmptyState className="min-h-[60vh]" illustration={<PartyPopper className="h-16 w-16 text-primary" aria-hidden />} title="Listing is live"
        body={`${l.title} was published ${formatIST(l.published_at)}. No approval needed. Tenants can reserve visits now${l.broker_preference === 'WITH_BROKER' ? ', and it has been offered to agents' : ''}.`}
        action={<div className="flex gap-2"><Button asChild><Link to={`/listing/${l.id}`}>View listing</Link></Button>
          <Button asChild variant="secondary"><Link to="/creator">Back to requests</Link></Button></div>} />
    );
  }

  const prop = media.filter((m) => m.scope === 'PROPERTY'); const area = media.filter((m) => m.scope === 'AREA');
  const sub: Partial<Record<TaskKey, string>> = {
    property_media_done: `${prop.filter((m) => m.media_type === 'PHOTO').length}/${MEDIA_MIN.PROPERTY} photos`,
    area_media_done: `${area.length}/${MEDIA_MIN.AREA}`,
  };

  return (
    <div className="mx-auto max-w-4xl px-4 pb-32 pt-6 sm:px-8 md:pt-10">
      <Link to="/creator" className="inline-flex min-h-[44px] items-center gap-1 text-sm text-ink-muted hover:text-ink"><ChevronLeft className="h-4 w-4" aria-hidden />Requests</Link>
      <div className="mt-1 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[24px] leading-8 text-ink">{l?.title || r.address_line}</h1>
          <p className="mt-1 text-sm text-ink-muted">{r.address_line}, {r.locality}, {r.city} {r.pincode}</p>
          <p className="text-sm text-ink-muted">On-site {formatIST(r.preferred_onsite_datetime, "EEE d MMM 'at' h:mm a")} · {r.broker_preference === 'WITH_BROKER' ? 'With a Broker' : 'Without a Broker'}</p>
        </div>
        <StatusPill tone={done === 5 ? 'success' : 'primary'} size="md">{done}/5 tasks done</StatusPill>
      </div>
      {!online && (
        <p role="status" className="mt-4 flex items-center gap-2 rounded-card bg-warn-soft px-4 py-3 text-sm text-warn">
          <WifiOff className="h-4 w-4 shrink-0" aria-hidden />You're offline. Your listing draft is kept on this device and uploads resume when you reconnect.
        </p>
      )}

      <ol className="mt-6 flex flex-col gap-3">
        {TASKS.map((t) => {
          const isDone = checklist[t.key];
          const expanded = open === t.key;
          const needsListing = (t.key === 'property_media_done' || t.key === 'area_media_done') && !l;
          return (
            <li key={t.key} className={cn('rounded-[16px] border bg-white', isDone ? 'border-[#B7E4C7]' : 'border-[#D9D9D9]')}>
              <h2>
                <button type="button" aria-expanded={expanded} aria-controls={`task-${t.key}`} onClick={() => setOpen(expanded ? null : t.key)}
                  className="flex min-h-[72px] w-full items-center gap-4 rounded-[16px] px-5 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                  <span className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-full border-2 text-sm font-semibold uppercase',
                    isDone ? 'border-success bg-success text-white' : 'border-line text-ink-muted')}>
                    {isDone ? <Check className="h-4 w-4" aria-hidden /> : t.letter}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-body text-ink">{t.title}</span>
                    <span className="block text-sm text-ink-muted">{t.hint}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    {sub[t.key] && !isDone && <span className="hidden text-xs text-ink-muted sm:inline">{sub[t.key]}</span>}
                    <StatusPill tone={isDone ? 'success' : 'neutral'}>{isDone ? 'Complete' : 'Incomplete'}</StatusPill>
                    <ChevronDown className={cn('h-5 w-5 text-ink-muted transition-transform', expanded && 'rotate-180')} aria-hidden />
                  </span>
                </button>
              </h2>
              {expanded && (
                <div id={`task-${t.key}`} className="border-t border-line p-5">
                  {t.key === 'listing_created' && <ListingTask assignment={a} listing={l} request={r} rooms={rooms} onSaved={refetch} />}
                  {t.key === 'verification_done' && <VerificationTask assignment={a} onSaved={refetch} />}
                  {(t.key === 'property_media_done' || t.key === 'area_media_done') && (needsListing
                    ? <p className="text-sm text-ink-muted">Save the listing details once (task a), then upload media here.</p>
                    : <MediaUploader listingId={l!.id} scope={t.key === 'area_media_done' ? 'AREA' : 'PROPERTY'} allMedia={media}
                        media={t.key === 'area_media_done' ? area : prop} rooms={rooms} onChanged={refetch} />)}
                  {t.key === 'payment_collected' && <PaymentTask assignment={a} onSaved={refetch} />}
                </div>
              )}
            </li>
          );
        })}
      </ol>

      <div className="fixed inset-x-0 bottom-16 z-30 border-t border-line bg-white/95 px-4 py-3 backdrop-blur md:bottom-0 md:left-rail">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 sm:px-4">
          <p className="text-sm text-ink-muted">
            {done === 5 ? 'All 5 tasks done. Publishing makes the listing live immediately, with no approval step.'
              : `Complete all 5 tasks to publish: ${TASKS.filter((t) => !checklist[t.key]).map((t) => t.title).join(', ')}.`}
          </p>
          <Button size="lg" disabled={done < 5} onClick={() => setConfirm(true)} aria-describedby="publish-why">Submit & publish</Button>
          <span id="publish-why" className="sr-only">{done < 5 ? `${5 - done} tasks are incomplete.` : ''}</span>
        </div>
      </div>

      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent title="Publish this listing?" size="sm" layout="plain">
          <div className="flex flex-col gap-2 px-6 pb-2 pt-3 text-sm text-ink-muted">
            <p>{l?.title} goes live on Dwello right away. There's no review step.</p>
            {r.broker_preference === 'WITH_BROKER' && <p>Because the owner chose <span className="text-ink">With a Broker</span>, it's also offered to Dwello agents in {r.locality}.</p>}
          </div>
          <DialogFooter className="border-t-0">
            <Button variant="link" onClick={() => setConfirm(false)}>Not yet</Button>
            <Button loading={submit.isPending} onClick={() => submit.mutate()}>Publish now</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------- (b) verification: three in-person checks + notes → verification_flag ----------
const CHECKS = [
  { key: 'owner_identity', label: 'Owner identity sighted', hint: 'A government photo ID matches the owner you met.' },
  { key: 'address_matches', label: 'Address matches', hint: 'The unit, building and locality match the request and the pin.' },
  { key: 'terms_confirmed', label: 'Owner confirms rent and terms', hint: 'Rent, deposit, maintenance and fees in the listing are what the owner agreed to.' },
] as const;

function VerificationTask({ assignment: a, onSaved }: { assignment: Tables<'creator_assignments'>; onSaved: () => void }) {
  const saved = (a.verification_checks ?? {}) as Record<string, boolean | string>;
  const doneAlready = !!(a.checklist as Checklist).verification_done;
  const [checks, setChecks] = React.useState<Record<string, boolean>>(() => Object.fromEntries(CHECKS.map((c) => [c.key, !!saved[c.key]])));
  const [notes, setNotes] = React.useState(a.verification_notes ?? '');
  const all = CHECKS.every((c) => checks[c.key]);
  const save = useMutation({
    mutationFn: async () => must(await supabase.rpc('creator_mark_verified', { p_assignment: a.id, p_notes: notes, p_checks: checks })),
    onSuccess: () => { toast.success('Verification recorded'); onSaved(); },
  });
  return (
    <div className="flex flex-col gap-4">
      <fieldset className="flex flex-col gap-2" disabled={doneAlready}>
        <legend className="mb-1 text-sm font-medium">Confirm in person</legend>
        {CHECKS.map((c) => (
          <label key={c.key} className={cn('flex min-h-[56px] cursor-pointer items-start gap-3 rounded-card border p-3.5 transition-colors',
            checks[c.key] ? 'border-primary bg-primary-soft/50' : 'border-line hover:border-ink/40')}>
            <input type="checkbox" className="mt-0.5 h-5 w-5 accent-primary" checked={checks[c.key]}
              onChange={(e) => setChecks((s) => ({ ...s, [c.key]: e.target.checked }))} />
            <span><span className="block text-body text-ink">{c.label}</span><span className="block text-sm text-ink-muted">{c.hint}</span></span>
          </label>
        ))}
      </fieldset>
      <Field label="Notes" htmlFor="vnotes" hint="What you checked, e.g. Aadhaar sighted, property tax receipt matches unit 402.">
        <Textarea id="vnotes" value={notes} disabled={doneAlready} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      {doneAlready ? (
        <p className="text-sm text-success">Verified{typeof saved.checked_at === 'string' ? ` on ${formatIST(saved.checked_at)}` : ''}. The listing shows "Verified on-site".</p>
      ) : (
        <div className="flex items-center justify-end gap-3">
          {!all && <span className="text-xs text-ink-muted">Tick all three to continue</span>}
          <Button disabled={!all || notes.trim().length < 5} loading={save.isPending} onClick={() => save.mutate()}>Mark as verified</Button>
        </div>
      )}
    </div>
  );
}

// ---------- (e) ₹1,500 on-site payment: amount fixed + read-only (BR-002, recorded only) ----------
function PaymentTask({ assignment: a, onSaved }: { assignment: Tables<'creator_assignments'>; onSaved: () => void }) {
  const [mode, setMode] = React.useState<Enums<'payment_mode'>>('UPI');
  const [ref, setRef] = React.useState('');
  const [received, setReceived] = React.useState(false);
  const save = useMutation({
    mutationFn: async () => must(await supabase.rpc('record_onsite_payment', { p_assignment: a.id, p_mode: mode, p_reference: mode === 'UPI' && ref.trim() ? ref.trim() : undefined })),
    onSuccess: () => { toast.success('₹1,500 recorded'); onSaved(); },
  });
  if (a.payment_collected_at) {
    return (
      <p className="text-sm text-ink"><span className="font-medium">{formatINR(a.payment_amount ?? 1500)}</span> collected via{' '}
        {a.payment_mode === 'UPI' ? `UPI${a.payment_reference ? ` (ref ${a.payment_reference})` : ''}` : 'Cash'} on {formatIST(a.payment_collected_at)}.</p>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <Field label="Amount" htmlFor="fee" hint="Fixed for every property. Dwello only records it; there's no online payment.">
        <Input id="fee" value="₹1,500" readOnly aria-readonly className="max-w-[200px] bg-surface-muted font-medium" />
      </Field>
      <RadioGroup.Root value={mode} onValueChange={(v) => setMode(v as Enums<'payment_mode'>)} aria-label="Payment mode" className="grid max-w-md grid-cols-2 gap-3">
        {(['UPI', 'CASH'] as const).map((m) => (
          <RadioGroup.Item key={m} value={m}
            className="flex min-h-[56px] items-center gap-3 rounded-card border border-line px-4 text-left hover:border-ink/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary data-[state=checked]:border-primary data-[state=checked]:bg-primary-soft">
            <span aria-hidden className="grid h-5 w-5 place-items-center rounded-full border-2 border-ink"><RadioGroup.Indicator className="h-2.5 w-2.5 rounded-full bg-primary" /></span>
            {m === 'UPI' ? 'UPI' : 'Cash'}
          </RadioGroup.Item>
        ))}
      </RadioGroup.Root>
      {mode === 'UPI' && (
        <Field label="UPI reference (optional)" htmlFor="upi-ref" className="max-w-md">
          <Input id="upi-ref" inputMode="numeric" maxLength={40} value={ref} onChange={(e) => setRef(e.target.value)} placeholder="12-digit UTR" />
        </Field>
      )}
      <label className="flex items-center gap-3 text-sm">
        <input type="checkbox" className="h-5 w-5 accent-primary" checked={received} onChange={(e) => setReceived(e.target.checked)} />
        I've received ₹1,500 from the owner.
      </label>
      <Button className="self-end" disabled={!received} loading={save.isPending} onClick={() => save.mutate()}>Confirm ₹1,500 collected</Button>
    </div>
  );
}
