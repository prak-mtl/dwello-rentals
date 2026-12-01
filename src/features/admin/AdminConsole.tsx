import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useSearchParams } from 'react-router-dom';
import { supabase } from '@/lib/supabase';
import { must } from '@/features/owner/rows';
import type { Enums, RpcReturns, Tables } from '@/lib/database.types';
import { cn, formatINR, formatIST } from '@/lib/utils';
import {
  Button, DetailRows, EmptyState, ErrorState, Field, Input, PageHeader, Select, Skeleton,
  StatusPill, Switch, Tabs, TabsContent, TabsList, TabsTrigger,
} from '@/components/ui';
import { Mailbox } from '@/components/illustrations';
import { AdminCreators, AdminRequests } from './AdminRequests';
import { AdjustWalletDialog, LeadsMonitor, TopUpApprovals } from './AdminLeads';

type Broker = RpcReturns<'admin_broker_overview'>[number];
const pct = (n: number | null | undefined) => (n == null ? '—' : `${Math.round(n * 100)}%`);

/** Dwello ops console. There is intentionally NO listing approval queue (BR-005). */
const TABS = ['queues', 'requests', 'creators', 'leads', 'agents', 'config', 'reports', 'activity'] as const;

export function AdminConsole() {
  // ?tab= lets notifications (bell) deep-link to a tab, e.g. /admin?tab=reports
  const [params, setParams] = useSearchParams();
  const tab = (TABS as readonly string[]).includes(params.get('tab') ?? '') ? params.get('tab')! : 'queues';
  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-8">
      <PageHeader title="Admin console" subtitle="Requests, creators, queues, agents, configuration and reports. Listings publish without review (BR-005)." />
      <Tabs value={tab} onValueChange={(v) => setParams(v === 'queues' ? {} : { tab: v }, { replace: true })} className="mt-6">
        <TabsList>
          <TabsTrigger value="queues">Queues</TabsTrigger>
          <TabsTrigger value="requests">All requests</TabsTrigger>
          <TabsTrigger value="creators">Creators</TabsTrigger>
          <TabsTrigger value="leads">Leads</TabsTrigger>
          <TabsTrigger value="agents">Agents & wallets</TabsTrigger>
          <TabsTrigger value="config">Config</TabsTrigger>
          <TabsTrigger value="reports">Reports</TabsTrigger>
          <TabsTrigger value="activity">Activity</TabsTrigger>
        </TabsList>
        <TabsContent value="queues" className="mt-6"><Queues /></TabsContent>
        <TabsContent value="requests" className="mt-6"><AdminRequests /></TabsContent>
        <TabsContent value="creators" className="mt-6"><AdminCreators /></TabsContent>
        <TabsContent value="leads" className="mt-6"><LeadsMonitor /></TabsContent>
        <TabsContent value="agents" className="mt-6 flex flex-col gap-10"><TopUpApprovals /><Agents /></TabsContent>
        <TabsContent value="config" className="mt-6"><ConfigForm /></TabsContent>
        <TabsContent value="reports" className="mt-6"><Reports /></TabsContent>
        <TabsContent value="activity" className="mt-6"><Activity /></TabsContent>
      </Tabs>
    </div>
  );
}

function useBrokers() {
  return useQuery({ queryKey: ['admin', 'brokers'], queryFn: async () => must(await supabase.rpc('admin_broker_overview')) });
}

// ---------- queues -----------------------------------------------------------
function Queues() {
  const qc = useQueryClient();
  const requests = useQuery({
    queryKey: ['admin', 'unassigned-requests'],
    queryFn: async () => must(await supabase.from('owner_requests').select('*').eq('status', 'UNASSIGNED').order('created_at')),
  });
  const creators = useQuery({
    queryKey: ['admin', 'creators'],
    queryFn: async () => {
      const cps = must(await supabase.from('creator_profiles').select('*'));
      const cards = cps.length ? must(await supabase.from('profile_cards').select('id, first_name, last_initial').in('id', cps.map((c) => c.user_id))) : [];
      return cps.map((c) => ({ ...c, card: cards.find((x) => x.id === c.user_id) }));
    },
  });
  const leads = useQuery({
    queryKey: ['admin', 'unassigned-leads'],
    queryFn: async () => {
      const ls = must(await supabase.from('leads').select('*').eq('status', 'UNASSIGNED').order('created_at'));
      const lids = [...new Set(ls.map((l) => l.listing_id))];
      const listings = lids.length ? must(await supabase.from('listings').select('id, title, locality, city').in('id', lids)) : [];
      const rids = ls.map((l) => l.reservation_id).filter(Boolean) as string[];
      const res = rids.length ? must(await supabase.from('visit_reservations').select('id, reserved_visit_datetime').in('id', rids)) : [];
      return ls.map((l) => ({ ...l, listing: listings.find((x) => x.id === l.listing_id), visit: res.find((r) => r.id === l.reservation_id)?.reserved_visit_datetime }));
    },
  });
  const brokers = useBrokers();

  const assignCreator = useMutation({
    mutationFn: async (a: { request: string; creator: string }) => must(await supabase.rpc('admin_assign_creator', { p_request: a.request, p_creator: a.creator })),
    onSuccess: () => { toast.success('Offered to creator'); qc.invalidateQueries({ queryKey: ['admin'] }); },
  });
  const assignLead = useMutation({
    mutationFn: async (a: { lead: string; broker: string }) => must(await supabase.rpc('admin_assign_lead', { p_lead: a.lead, p_broker: a.broker })),
    onSuccess: () => { toast.success('Offered to agent'); qc.invalidateQueries({ queryKey: ['admin'] }); },
  });

  return (
    <div className="grid gap-10 lg:grid-cols-2">
      <section aria-labelledby="ureq-h">
        <h2 id="ureq-h" className="text-h3">Unassigned owner requests</h2>
        <p className="text-sm text-ink-muted">No available creator in the locality accepted in time.</p>
        <div className="mt-4 flex flex-col gap-3">
          {requests.isLoading && <Skeleton className="h-28" />}
          {requests.error && <ErrorState error={requests.error} onRetry={() => requests.refetch()} />}
          {requests.data?.length === 0 && <EmptyState illustration={<Mailbox size={90} />} title="Queue is clear" />}
          {requests.data?.map((r) => (
            <AssignRow key={r.id} title={`${r.address_line}, ${r.locality}`}
              subtitle={`${r.city} · ${r.property_type}${r.bhk ? ` · ${r.bhk} BHK` : ''} · on-site ${formatIST(r.preferred_onsite_datetime)}`}
              options={[...(creators.data ?? [])]
                .map((c) => ({ c, serves: c.localities.some((x) => x.toLowerCase() === r.locality.toLowerCase()) }))
                .sort((a, b) => Number(b.serves) - Number(a.serves) || Number(b.c.availability_status === 'AVAILABLE') - Number(a.c.availability_status === 'AVAILABLE'))
                .map(({ c, serves }) => ({
                  value: c.user_id,
                  label: `${c.card?.first_name ?? 'Creator'} ${c.card?.last_initial ?? ''} · ${serves ? `serves ${r.locality}` : c.localities.join(', ') || 'no localities'}${c.availability_status === 'UNAVAILABLE' ? ' (unavailable)' : ''}`,
                }))}
              cta="Assign creator" loading={assignCreator.isPending && assignCreator.variables?.request === r.id}
              onAssign={(creator) => assignCreator.mutate({ request: r.id, creator })} />
          ))}
        </div>
      </section>
      <section aria-labelledby="ulead-h">
        <h2 id="ulead-h" className="text-h3">Unassigned leads</h2>
        <p className="text-sm text-ink-muted">No eligible agent left. Tokens are still deducted when the agent accepts.</p>
        <div className="mt-4 flex flex-col gap-3">
          {leads.isLoading && <Skeleton className="h-28" />}
          {leads.error && <ErrorState error={leads.error} onRetry={() => leads.refetch()} />}
          {leads.data?.length === 0 && <EmptyState illustration={<Mailbox size={90} />} title="Queue is clear" />}
          {leads.data?.map((l) => (
            <AssignRow key={l.id} title={l.listing?.title ?? 'Listing'}
              subtitle={`${l.lead_type === 'TENANT_LEAD' ? 'Tenant lead' : 'House owner lead'} · ${l.listing?.locality}, ${l.listing?.city}${l.visit ? ` · visit ${formatIST(l.visit)}` : ''}`}
              options={(brokers.data ?? []).filter((b) => !b.suspended).map((b) => ({
                value: b.broker_id, label: `${b.first_name} ${b.last_name?.charAt(0) ?? ''}. · ${b.balance} tokens · score ${b.score?.toFixed(2)} · ${b.localities.join(', ')}`,
              }))}
              cta="Assign agent" loading={assignLead.isPending && assignLead.variables?.lead === l.id}
              onAssign={(broker) => assignLead.mutate({ lead: l.id, broker })} />
          ))}
        </div>
      </section>
    </div>
  );
}

function AssignRow({ title, subtitle, options, cta, onAssign, loading }: {
  title: string; subtitle: string; options: { value: string; label: string }[]; cta: string; onAssign: (v: string) => void; loading?: boolean;
}) {
  const [v, setV] = React.useState('');
  const id = React.useId();
  return (
    <div className="rounded-card border border-line p-4 shadow-card">
      <p className="font-semibold">{title}</p>
      <p className="text-sm text-ink-muted">{subtitle}</p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <label htmlFor={id} className="sr-only">{cta}</label>
        <Select id={id} value={v} onChange={(e) => setV(e.target.value)} className="sm:flex-1">
          <option value="">Choose…</option>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select>
        <Button disabled={!v} loading={loading} onClick={() => onAssign(v)}>{cta}</Button>
      </div>
    </div>
  );
}

// ---------- agents -----------------------------------------------------------
function Agents() {
  const qc = useQueryClient();
  const brokers = useBrokers();
  const [credit, setCredit] = React.useState<Broker | null>(null);
  const suspend = useMutation({
    mutationFn: async (a: { id: string; s: boolean }) => must(await supabase.rpc('admin_set_broker_suspended', { p_broker: a.id, p_suspended: a.s })),
    onSuccess: (_d, a) => { toast.success(a.s ? 'Agent suspended' : 'Agent reinstated'); qc.invalidateQueries({ queryKey: ['admin', 'brokers'] }); },
  });
  if (brokers.isLoading) return <Skeleton className="h-64" />;
  if (brokers.error) return <ErrorState error={brokers.error} onRetry={() => brokers.refetch()} />;
  if (!brokers.data?.length) return <EmptyState illustration={<Mailbox />} title="No agents yet" />;
  return (
    <>
      <div className="overflow-x-auto rounded-card border border-line">
        <table className="w-full min-w-[900px] text-sm">
          <caption className="sr-only">Agents ranked by score</caption>
          <thead className="bg-surface-muted text-left text-xs text-ink-muted">
            <tr>{['Agent', 'Localities', 'Tokens', 'Offered (90d)', 'Acceptance', 'Speed', 'Completion', 'Score', 'Status', ''].map((h) => <th key={h} scope="col" className="px-4 py-3 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-line">
            {brokers.data.map((b) => (
              <tr key={b.broker_id} className={cn(b.suspended && 'bg-neutral-soft/50')}>
                <td className="px-4 py-3 font-medium">{b.first_name} {b.last_name}</td>
                <td className="px-4 py-3 text-ink-muted">{b.localities.join(', ')}</td>
                <td className="px-4 py-3">{b.balance}</td>
                <td className="px-4 py-3">{b.dispatches_90d}</td>
                <td className="px-4 py-3">{pct(b.acceptance_rate)}</td>
                <td className="px-4 py-3">{b.speed_score?.toFixed(2)}</td>
                <td className="px-4 py-3">{pct(b.visit_completion_rate)}</td>
                <td className="px-4 py-3 font-semibold">{b.score?.toFixed(2)}</td>
                <td className="px-4 py-3">{b.suspended ? <StatusPill tone="danger">Suspended</StatusPill> : <StatusPill tone="success">Active</StatusPill>}</td>
                <td className="px-4 py-3">
                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setCredit(b)}>Adjust wallet</Button>
                    <Button size="sm" variant="ghost" loading={suspend.isPending && suspend.variables?.id === b.broker_id}
                      onClick={() => suspend.mutate({ id: b.broker_id, s: !b.suspended })}>{b.suspended ? 'Unsuspend' : 'Suspend'}</Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-ink-muted">Metrics are private to each agent and Dwello. New agents (&lt; 5 leads) show a neutral 0.5.</p>
      {credit && <AdjustWalletDialog broker={credit} onClose={() => setCredit(null)} />}
    </>
  );
}

// ---------- config -----------------------------------------------------------
type Cfg = Tables<'app_config'>;
function ConfigForm() {
  const qc = useQueryClient();
  const cfg = useQuery({ queryKey: ['app-config'], queryFn: async () => must(await supabase.from('app_config').select('*').single()) });
  const [f, setF] = React.useState<Cfg | null>(null);
  React.useEffect(() => { if (cfg.data) setF(cfg.data); }, [cfg.data]);
  const save = useMutation({
    mutationFn: async (v: Cfg) => must(await supabase.rpc('admin_update_config', { p: {
      demo_mode: v.demo_mode, broker_response_window_minutes: v.broker_response_window_minutes,
      creator_response_window_minutes: v.creator_response_window_minutes, token_cost_tenant_lead: v.token_cost_tenant_lead,
      token_cost_house_owner_lead: v.token_cost_house_owner_lead, w_accept: v.w_accept, w_speed: v.w_speed, w_complete: v.w_complete,
      prefer_listing_broker: v.prefer_listing_broker,
    } })),
    onSuccess: () => { toast.success('Configuration saved'); qc.invalidateQueries({ queryKey: ['app-config'] }); },
  });
  if (cfg.isLoading || !f) return cfg.error ? <ErrorState error={cfg.error} onRetry={() => cfg.refetch()} /> : <Skeleton className="h-96" />;

  const minWin = f.demo_mode ? 1 : 15;
  const winErr = f.broker_response_window_minutes < minWin || f.broker_response_window_minutes > 20
    ? `Must be ${minWin}–20 minutes${f.demo_mode ? '' : ' (below 15 allowed only in demo mode)'}` : undefined;
  const creatorErr = f.creator_response_window_minutes < 1 || f.creator_response_window_minutes > 1440 ? 'Must be 1–1440 minutes' : undefined;
  const wSum = Number(f.w_accept) + Number(f.w_speed) + Number(f.w_complete);
  const weightErr = [f.w_accept, f.w_speed, f.w_complete].some((w) => Number(w) < 0) || wSum <= 0 ? 'Weights must be ≥ 0 and not all zero' : undefined;
  const costErr = f.token_cost_tenant_lead < 0 || f.token_cost_house_owner_lead < 0 ? 'Costs must be ≥ 0' : undefined;
  const invalid = !!(winErr || creatorErr || weightErr || costErr);
  const numIn = (k: keyof Cfg, step = 1) => (
    <Input id={`cfg-${k}`} type="number" step={step} value={String(f[k] ?? '')}
      onChange={(e) => setF({ ...f, [k]: e.target.value === '' ? 0 : Number(e.target.value) })} />
  );

  return (
    <form className="flex max-w-3xl flex-col gap-6" onSubmit={(e) => { e.preventDefault(); if (!invalid) save.mutate(f); }} noValidate>
      <div className="flex items-center justify-between gap-4 rounded-card border border-line p-4">
        <div><p className="font-medium">Demo mode</p><p className="text-sm text-ink-muted">Shows the persona switcher and allows 1–5 minute agent windows for testing.</p></div>
        <Switch checked={f.demo_mode} aria-label="Demo mode" onCheckedChange={(c) => setF({ ...f, demo_mode: c })} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Agent response window (minutes)" htmlFor="cfg-broker_response_window_minutes" error={winErr} hint="BR-008: 15–20 minutes">{numIn('broker_response_window_minutes')}</Field>
        <Field label="Creator response window (minutes)" htmlFor="cfg-creator_response_window_minutes" error={creatorErr}>{numIn('creator_response_window_minutes')}</Field>
        <Field label="Token cost · tenant lead" htmlFor="cfg-token_cost_tenant_lead" error={costErr}>{numIn('token_cost_tenant_lead')}</Field>
        <Field label="Token cost · house owner lead" htmlFor="cfg-token_cost_house_owner_lead">{numIn('token_cost_house_owner_lead')}</Field>
      </div>
      <fieldset className="rounded-card border border-line p-4">
        <legend className="px-1 text-sm font-medium">Ranking weights</legend>
        <p className="text-sm text-ink-muted">score = w_accept × acceptance + w_speed × speed + w_complete × completion. Weights are relative.</p>
        <div className="mt-3 grid gap-4 sm:grid-cols-3">
          {(['w_accept', 'w_speed', 'w_complete'] as const).map((k) => (
            <Field key={k} label={`${k} (${wSum > 0 ? Math.round((Number(f[k]) / wSum) * 100) : 0}%)`} htmlFor={`cfg-${k}`}>{numIn(k, 0.05)}</Field>
          ))}
        </div>
        {weightErr && <p role="alert" className="mt-2 text-xs text-danger">{weightErr}</p>}
      </fieldset>
      <div className="flex items-center justify-between gap-4 rounded-card border border-line p-4">
        <div><p className="font-medium">Prefer the listing's agent for tenant leads</p><p className="text-sm text-ink-muted">Offer the agent who accepted the house owner lead first, then fall back to ranking.</p></div>
        <Switch checked={f.prefer_listing_broker} aria-label="Prefer listing agent" onCheckedChange={(c) => setF({ ...f, prefer_listing_broker: c })} />
      </div>
      <DetailRows rows={[
        ['Contact unlock before visit', `${f.unlock_hours} hours (fixed)`],
        ['On-site fee (paid to creator)', `${formatINR(f.onsite_fee_amount)} (fixed)`],
      ]} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="link" onClick={() => setF(cfg.data!)}>Reset</Button>
        <Button type="submit" disabled={invalid} loading={save.isPending}>Save configuration</Button>
      </div>
    </form>
  );
}

// ---------- reports (Phase 5b) ------------------------------------------------
const REASON: Record<Enums<'report_reason'>, string> = {
  SPAM: 'Spam or irrelevant messages', FAKE_LISTING: 'Fake or suspicious listing', INAPPROPRIATE: 'Inappropriate behaviour', OTHER: 'Other',
};
function Reports() {
  const qc = useQueryClient();
  const [status, setStatus] = React.useState<Enums<'report_status'> | ''>('OPEN');
  const reports = useQuery({
    queryKey: ['admin', 'reports', status],
    queryFn: async () => must(await supabase.rpc('admin_reports', { p_status: status || undefined })),
  });
  const done = (msg: string) => () => { toast.success(msg); qc.invalidateQueries({ queryKey: ['admin'] }); };
  const setStat = useMutation({ mutationFn: async (a: { id: string; s: Enums<'report_status'> }) => must(await supabase.rpc('admin_set_report_status', { p_report: a.id, p_status: a.s })), onSuccess: done('Report updated') });
  const deactivate = useMutation({ mutationFn: async (a: { listing: string; report: string }) => must(await supabase.rpc('admin_set_listing_inactive', { p_listing: a.listing, p_report: a.report })), onSuccess: done('Listing marked INACTIVE') });
  const suspend = useMutation({ mutationFn: async (a: { user: string; on: boolean; report: string }) => must(await supabase.rpc('admin_suspend_user', { p_user: a.user, p_suspend: a.on, p_report: a.on ? a.report : undefined })), onSuccess: (_d, a) => done(a.on ? 'User suspended' : 'User reinstated')() });

  return (
    <div className="flex flex-col gap-4">
      <label className="flex w-48 flex-col gap-1.5 text-sm font-medium">Show
        <Select value={status} onChange={(e) => setStatus(e.target.value as Enums<'report_status'> | '')}>
          <option value="OPEN">Open</option><option value="REVIEWED">Reviewed</option><option value="ACTIONED">Actioned</option><option value="">All</option>
        </Select>
      </label>
      {reports.isLoading ? <Skeleton className="h-48" /> : reports.error ? <ErrorState error={reports.error} onRetry={() => reports.refetch()} />
        : !reports.data?.length ? <EmptyState illustration={<Mailbox />} title="No reports" body="Reports from chats and listings appear here." /> : (
        <ul className="flex flex-col gap-3">
          {reports.data.map((r) => {
            const msgs = (r.recent_messages as unknown as { body: string; created_at: string; from_reported: boolean }[]) ?? [];
            return (
              <li key={r.report_id} className="rounded-card border border-line p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusPill tone={r.reason === 'FAKE_LISTING' ? 'danger' : 'warn'}>{REASON[r.reason]}</StatusPill>
                  <StatusPill tone={r.status === 'OPEN' ? 'warn' : r.status === 'ACTIONED' ? 'success' : 'neutral'}>{r.status[0] + r.status.slice(1).toLowerCase()}</StatusPill>
                  <span className="text-xs text-ink-muted">{formatIST(r.created_at)} · by {r.reporter_name}{r.thread_id ? ' · from a chat' : ''}</span>
                </div>
                <p className="mt-2 text-sm">{r.details ?? <span className="text-ink-muted">No details given</span>}</p>
                <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                  {r.reported_name && <div><dt className="inline text-ink-muted">Reported user: </dt><dd className="inline">{r.reported_name} ({r.reported_roles.map((x) => ({ broker: 'Agent', owner: 'Owner', creator: 'Creator', admin: 'Admin', tenant: 'Tenant' } as Record<string, string>)[x] ?? x).join(', ') || 'Tenant'}){r.reported_suspended && <span className="ml-1 text-danger">· suspended</span>}</dd></div>}
                  {r.listing_title && <div><dt className="inline text-ink-muted">Listing: </dt><dd className="inline"><a href={`${import.meta.env.BASE_URL}listing/${r.listing_id}`} className="underline underline-offset-2">{r.listing_title}</a> · {r.listing_status?.toLowerCase()}</dd></div>}
                </dl>
                {msgs.length > 0 && (
                  <details className="mt-2"><summary className="cursor-pointer text-sm font-medium">Recent messages ({msgs.length})</summary>
                    <ul className="mt-2 space-y-1 rounded-card bg-surface-muted p-3 text-sm">
                      {msgs.map((m, i) => <li key={i}><span className={cn('font-medium', m.from_reported && 'text-danger')}>{m.from_reported ? 'Reported' : 'Reporter'}:</span> {m.body} <span className="text-xs text-ink-muted">{formatIST(m.created_at, 'd MMM, h:mm a')}</span></li>)}
                    </ul>
                  </details>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  {r.status !== 'REVIEWED' && <Button size="sm" variant="secondary" loading={setStat.isPending && setStat.variables?.id === r.report_id && setStat.variables.s === 'REVIEWED'} onClick={() => setStat.mutate({ id: r.report_id, s: 'REVIEWED' })}>Mark reviewed</Button>}
                  {r.status !== 'ACTIONED' && <Button size="sm" variant="secondary" onClick={() => setStat.mutate({ id: r.report_id, s: 'ACTIONED' })}>Mark actioned</Button>}
                  {r.listing_id && (r.listing_status === 'PUBLISHED' || r.listing_status === 'RENTED') && (
                    <Button size="sm" variant="danger" loading={deactivate.isPending && deactivate.variables?.report === r.report_id}
                      onClick={() => window.confirm(`Mark "${r.listing_title}" INACTIVE? Open leads and visits for it are cancelled.`) && deactivate.mutate({ listing: r.listing_id!, report: r.report_id })}>Mark listing INACTIVE</Button>
                  )}
                  {r.reported_user_id && (
                    <Button size="sm" variant={r.reported_suspended ? 'secondary' : 'danger'} loading={suspend.isPending && suspend.variables?.report === r.report_id}
                      onClick={() => (r.reported_suspended || window.confirm(`Suspend ${r.reported_name}? They can't message, reserve or take leads until reinstated.`))
                        && suspend.mutate({ user: r.reported_user_id!, on: !r.reported_suspended, report: r.report_id })}>
                      {r.reported_suspended ? 'Reinstate user' : 'Suspend user'}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ---------- activity ---------------------------------------------------------
function Activity() {
  const stats = useQuery({
    queryKey: ['admin', 'activity'],
    queryFn: async () => {
      const count = <T extends string>(rows: { status: T }[]) => rows.reduce<Record<string, number>>((m, r) => ({ ...m, [r.status]: (m[r.status] ?? 0) + 1 }), {});
      const [l, ld, r, o] = await Promise.all([
        supabase.from('listings').select('status'), supabase.from('leads').select('status'),
        supabase.from('visit_reservations').select('status'), supabase.from('owner_requests').select('status'),
      ]);
      return { listings: count(must(l)), leads: count(must(ld)), reservations: count(must(r)), requests: count(must(o)) };
    },
  });
  if (stats.isLoading) return <Skeleton className="h-64" />;
  if (stats.error) return <ErrorState error={stats.error} onRetry={() => stats.refetch()} />;
  const groups: [string, Record<string, number>][] = [
    ['Listings', stats.data!.listings], ['Owner requests', stats.data!.requests], ['Leads', stats.data!.leads], ['Visit reservations', stats.data!.reservations],
  ];
  return (
    <div className="flex flex-col gap-8">
      {groups.map(([title, m]) => (
        <section key={title} aria-label={title}>
          <h2 className="text-h3">{title}</h2>
          <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
            {Object.entries(m).sort().map(([k, v]) => (
              <div key={k} className="rounded-card bg-surface-muted p-4">
                <dt className="text-xs text-ink-muted">{k.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase())}</dt>
                <dd className="mt-1 text-h2">{v}</dd>
              </div>
            ))}
            {!Object.keys(m).length && <p className="text-sm text-ink-muted">None yet.</p>}
          </dl>
        </section>
      ))}
    </div>
  );
}
