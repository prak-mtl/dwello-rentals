import * as React from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChevronDown } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import type { Enums } from '@/lib/database.types';
import { cn, formatIST, newIdempotencyKey } from '@/lib/utils';
import { Button, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input, Select, Skeleton, StatusPill, Textarea, type PillTone } from '@/components/ui';
import { Mailbox } from '@/components/illustrations';
import { must } from '@/features/owner/rows';

type LeadStatus = Enums<'lead_status'>;
type LeadType = Enums<'lead_type'>;
type Attempt = { attempt_id: string; broker: string; rank_score: number | null; decision: Enums<'decision'>; dispatched_at: string;
  deadline: string; responded_at: string | null; response_seconds: number | null; manual: boolean; reject_reason: string | null };

const LEAD_TONE: Record<LeadStatus, PillTone> = { DISPATCHING: 'warn', ACCEPTED: 'success', UNASSIGNED: 'danger', CANCELLED: 'neutral' };
const DECISION_TONE: Record<Enums<'decision'>, PillTone> = { PENDING: 'warn', ACCEPTED: 'success', REJECTED: 'neutral', EXPIRED: 'neutral' };
const secs = (s: number | null) => (s == null ? '—' : s < 90 ? `${s}s` : `${Math.round(s / 60)} min`);

/** Leads monitor: every lead with its sequential attempt history (who, rank score, decision, response time). */
export function LeadsMonitor() {
  const [status, setStatus] = React.useState<LeadStatus | ''>('');
  const [type, setType] = React.useState<LeadType | ''>('');
  const [open, setOpen] = React.useState<string | null>(null);
  const q = useQuery({
    queryKey: ['admin', 'leads', status, type],
    queryFn: async () => must(await supabase.rpc('admin_leads', { p_status: status || undefined, p_type: type || undefined })),
    refetchInterval: 30_000, placeholderData: (p) => p,
  });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex w-44 flex-col gap-1.5 text-sm font-medium">Status
          <Select value={status} onChange={(e) => setStatus(e.target.value as LeadStatus | '')}>
            <option value="">All</option>{(['DISPATCHING', 'ACCEPTED', 'UNASSIGNED', 'CANCELLED'] as const).map((s) => <option key={s} value={s}>{s[0] + s.slice(1).toLowerCase()}</option>)}
          </Select>
        </label>
        <label className="flex w-48 flex-col gap-1.5 text-sm font-medium">Type
          <Select value={type} onChange={(e) => setType(e.target.value as LeadType | '')}>
            <option value="">All</option><option value="TENANT_LEAD">Tenant lead</option><option value="HOUSE_OWNER_LEAD">House owner lead</option>
          </Select>
        </label>
        <p className="pb-3 text-sm text-ink-muted" aria-live="polite">{q.data ? `${q.data.length} leads` : ''}</p>
      </div>
      {q.isLoading ? <Skeleton className="h-64" /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !q.data?.length ? (
        <EmptyState illustration={<Mailbox size={90} />} title="No leads" />
      ) : (
        <ul className="flex flex-col gap-2">
          {q.data.map((l) => {
            const attempts = (l.attempts as unknown as Attempt[]) ?? [];
            const expanded = open === l.lead_id;
            return (
              <li key={l.lead_id} className="rounded-card border border-line">
                <button type="button" onClick={() => setOpen(expanded ? null : l.lead_id)} aria-expanded={expanded}
                  className="flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
                  <StatusPill tone={l.lead_type === 'TENANT_LEAD' ? 'info' : 'primary'}>{l.lead_type === 'TENANT_LEAD' ? 'Tenant' : 'House owner'}</StatusPill>
                  <span className="min-w-0 flex-1"><span className="block truncate text-ink">{l.listing_title}</span>
                    <span className="text-xs text-ink-muted">{l.locality}, {l.city} · created {formatIST(l.created_at, 'd MMM, h:mm a')}{l.visit_datetime ? ` · visit ${formatIST(l.visit_datetime, 'd MMM, h:mm a')}` : ''}</span></span>
                  <span className="text-xs text-ink-muted">{attempts.length} attempt{attempts.length === 1 ? '' : 's'}{l.accepted_by ? ` · ${l.accepted_by}` : ''}</span>
                  <StatusPill tone={LEAD_TONE[l.status]}>{l.status[0] + l.status.slice(1).toLowerCase()}</StatusPill>
                  <ChevronDown className={cn('h-4 w-4 text-ink-muted transition-transform', expanded && 'rotate-180')} aria-hidden />
                </button>
                {expanded && (
                  <div className="overflow-x-auto border-t border-line">
                    <table className="w-full min-w-[720px] text-sm">
                      <caption className="sr-only">Attempt history for {l.listing_title}</caption>
                      <thead className="bg-surface-muted text-left text-xs text-ink-muted">
                        <tr>{['#', 'Agent', 'Rank score', 'Offered', 'Decision', 'Response time', 'Note'].map((h) => <th key={h} scope="col" className="px-4 py-2 font-medium">{h}</th>)}</tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {attempts.map((a, i) => (
                          <tr key={a.attempt_id}>
                            <td className="px-4 py-2 text-ink-muted">{i + 1}</td>
                            <td className="px-4 py-2">{a.broker}{a.manual && <span className="ml-1 text-xs text-ink-muted">(manual)</span>}</td>
                            <td className="px-4 py-2 tabular-nums">{a.rank_score != null ? Number(a.rank_score).toFixed(3) : '—'}</td>
                            <td className="whitespace-nowrap px-4 py-2">{formatIST(a.dispatched_at, 'd MMM, h:mm:ss a')}</td>
                            <td className="px-4 py-2"><StatusPill tone={DECISION_TONE[a.decision]}>{a.decision === 'EXPIRED' ? 'Timed out' : a.decision[0] + a.decision.slice(1).toLowerCase()}</StatusPill></td>
                            <td className="px-4 py-2 tabular-nums">{a.decision === 'EXPIRED' ? 'no response' : secs(a.response_seconds)}</td>
                            <td className="px-4 py-2 text-ink-muted">{a.reject_reason ?? ''}</td>
                          </tr>
                        ))}
                        {!attempts.length && <tr><td colSpan={7} className="px-4 py-3 text-ink-muted">No eligible agent was found.</td></tr>}
                      </tbody>
                    </table>
                    <p className="px-4 py-2 text-xs text-ink-muted">Cost on accept: {l.token_cost} token{l.token_cost === 1 ? '' : 's'}. <Link to={`/listing/${l.listing_id}`} className="underline underline-offset-2">Open listing</Link></p>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Top-up approvals: approve → CREDIT (idempotent per request); decline needs a note. */
export function TopUpApprovals() {
  const qc = useQueryClient();
  const [status, setStatus] = React.useState('PENDING');
  const [decline, setDecline] = React.useState<{ id: string; name: string } | null>(null);
  const [note, setNote] = React.useState('');
  const q = useQuery({ queryKey: ['admin', 'topups', status], queryFn: async () => must(await supabase.rpc('admin_topup_requests', { p_status: status || undefined })) });
  const decide = useMutation({
    mutationFn: async (a: { id: string; approve: boolean; note?: string }) => must(await supabase.rpc('admin_decide_topup', { p_request: a.id, p_approve: a.approve, p_note: a.note })),
    onSuccess: (_d, a) => { toast.success(a.approve ? 'Approved and credited' : 'Declined'); setDecline(null); setNote(''); qc.invalidateQueries({ queryKey: ['admin'] }); },
  });
  return (
    <section aria-labelledby="topup-h" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="topup-h" className="text-h3">Top-up requests</h2>
        <label className="flex w-44 flex-col gap-1.5 text-sm font-medium">Show
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="PENDING">Pending</option><option value="APPROVED">Approved</option><option value="REJECTED">Declined</option><option value="">All</option>
          </Select>
        </label>
      </div>
      {q.isLoading ? <Skeleton className="h-32" /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !q.data?.length ? (
        <p className="rounded-card border border-dashed border-line p-6 text-center text-sm text-ink-muted">No {status ? status.toLowerCase() : ''} requests.</p>
      ) : (
        <ul className="divide-y divide-line rounded-card border border-line">
          {q.data.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
              <span className="min-w-0 flex-1"><span className="block text-ink">{r.broker_name} · {r.tokens} tokens</span>
                <span className="text-xs text-ink-muted">Requested {formatIST(r.created_at, 'd MMM, h:mm a')} · balance {r.balance}{r.broker_note ? ` · "${r.broker_note}"` : ''}{r.admin_note ? ` · note: ${r.admin_note}` : ''}</span></span>
              {r.status === 'PENDING' ? <>
                <Button size="sm" loading={decide.isPending && decide.variables?.id === r.id && decide.variables.approve} onClick={() => decide.mutate({ id: r.id, approve: true })}>Approve & credit</Button>
                <Button size="sm" variant="ghost" onClick={() => setDecline({ id: r.id, name: r.broker_name })}>Decline</Button>
              </> : <StatusPill tone={r.status === 'APPROVED' ? 'success' : 'neutral'}>{r.status === 'APPROVED' ? 'Credited' : r.status === 'REJECTED' ? 'Declined' : 'Cancelled'}</StatusPill>}
            </li>
          ))}
        </ul>
      )}
      <Dialog open={!!decline} onOpenChange={(o) => !o && setDecline(null)}>
        <DialogContent title={`Decline ${decline?.name ?? ''}'s top-up?`} size="sm" layout="plain">
          <div className="px-6 pb-2 pt-3"><Field label="Note to the agent (required)" htmlFor="decline-note"><Textarea id="decline-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} className="min-h-[80px]" /></Field></div>
          <DialogFooter className="border-t-0">
            <Button variant="link" onClick={() => setDecline(null)}>Cancel</Button>
            <Button variant="danger" disabled={note.trim().length < 3} loading={decide.isPending} onClick={() => decline && decide.mutate({ id: decline.id, approve: false, note })}>Decline</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

/**
 * Manual credit / correction with a mandatory note (who + why are stored). Corrections are recorded as
 * ADJUSTMENT, never DEBIT: a lead charge only ever happens inside accept_lead (BR-010).
 */
export function AdjustWalletDialog({ broker, onClose }: { broker: { broker_id: string; first_name: string | null; balance: number }; onClose: () => void }) {
  const qc = useQueryClient();
  const [kind, setKind] = React.useState<'credit' | 'correct'>('credit');
  const [amount, setAmount] = React.useState('10');
  const [note, setNote] = React.useState('');
  const key = React.useRef(newIdempotencyKey());
  const n = Number(amount);
  const validAmt = Number.isInteger(n) && n > 0 && n <= 10000 && (kind === 'credit' || n <= broker.balance);
  const validNote = note.trim().length >= (kind === 'credit' ? 3 : 5);
  const save = useMutation({
    mutationFn: async () => must(await supabase.rpc(kind === 'credit' ? 'admin_credit_wallet' : 'admin_correct_wallet',
      { p_broker: broker.broker_id, p_tokens: n, p_note: note.trim(), p_idempotency_key: key.current })),
    onSuccess: (bal) => { toast.success(`Saved. New balance: ${bal} tokens`); qc.invalidateQueries({ queryKey: ['admin'] }); onClose(); },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Adjust wallet · ${broker.first_name ?? 'Agent'}`} size="sm" layout="plain">
        <div className="flex flex-col gap-4 px-6 pb-2 pt-3">
          <p className="text-sm text-ink-muted">Current balance: {broker.balance} tokens. Every adjustment is logged with your name and the note.</p>
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Adjustment type">
            {([['credit', 'Credit (+)'], ['correct', 'Correction (−)']] as const).map(([k, l]) => (
              <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => { setKind(k); key.current = newIdempotencyKey(); }}
                className={cn('min-h-[44px] rounded-input border text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary', kind === k ? 'border-primary bg-primary-soft text-primary' : 'border-line')}>{l}</button>
            ))}
          </div>
          <Field label="Tokens" htmlFor="adj-tokens" error={!validAmt ? (kind === 'correct' && n > broker.balance ? "Can't remove more than the balance" : 'Whole number, 1–10,000') : undefined}>
            <Input id="adj-tokens" type="number" min={1} max={10000} value={amount} aria-invalid={!validAmt} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field label="Note (required)" htmlFor="adj-note" hint={kind === 'credit' ? 'e.g. Offline payment, UPI ref …' : 'e.g. Duplicate credit on 2 Dec reversed'}>
            <Textarea id="adj-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} className="min-h-[80px]" />
          </Field>
        </div>
        <DialogFooter className="border-t-0">
          <Button variant="link" onClick={onClose}>Cancel</Button>
          <Button disabled={!validAmt || !validNote} variant={kind === 'correct' ? 'danger' : 'primary'} loading={save.isPending} onClick={() => save.mutate()}>
            {kind === 'credit' ? `Credit ${validAmt ? n : ''} tokens` : `Remove ${validAmt ? n : ''} tokens`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
