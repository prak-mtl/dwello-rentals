import * as React from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, Search, UserPlus } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import type { Enums } from '@/lib/database.types';
import { cn, formatIST } from '@/lib/utils';
import { useCountdown } from '@/lib/serverTime';
import { Button, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Input, Select, Skeleton, StatusPill, type PillTone } from '@/components/ui';
import { Mailbox } from '@/components/illustrations';
import { SERVICE_LOCALITIES } from '@/features/auth/RolePicker';
import { must } from '@/features/owner/rows';

type ReqStatus = Enums<'owner_request_status'>;
const STATUS: Record<ReqStatus, { label: string; tone: PillTone }> = {
  SUBMITTED: { label: 'Submitted', tone: 'neutral' }, DISPATCHING: { label: 'Offered to creator', tone: 'warn' },
  CREATOR_ASSIGNED: { label: 'Creator assigned', tone: 'primary' }, ONSITE_DONE: { label: 'On-site done', tone: 'info' },
  PUBLISHED: { label: 'Published', tone: 'success' }, UNASSIGNED: { label: 'Unassigned', tone: 'danger' }, CANCELLED: { label: 'Cancelled', tone: 'neutral' },
};
const CITIES = ['Bangalore', 'Gurugram', 'Delhi'];

function useDebounced<T>(v: T, ms = 300) {
  const [d, setD] = React.useState(v);
  React.useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return d;
}

function Countdown({ deadline }: { deadline: string }) {
  const { label, expired } = useCountdown(deadline);
  return <span className={cn('tabular-nums', expired && 'text-ink-muted')}>{expired ? 'expired' : `${label} left`}</span>;
}

/** All owner requests, filterable (status / city / free text) on the server. */
export function AdminRequests() {
  const [status, setStatus] = React.useState<ReqStatus | ''>('');
  const [city, setCity] = React.useState('');
  const [text, setText] = React.useState('');
  const search = useDebounced(text);
  const q = useQuery({
    queryKey: ['admin', 'requests', status, city, search],
    queryFn: async () => must(await supabase.rpc('admin_requests', { p_status: status || undefined, p_city: city || undefined, p_search: search || undefined })),
    placeholderData: (p) => p,
  });
  const rows = q.data ?? [];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3" role="search" aria-label="Filter requests">
        <label className="flex w-48 flex-col gap-1.5 text-sm font-medium">Status
          <Select value={status} onChange={(e) => setStatus(e.target.value as ReqStatus | '')}>
            <option value="">All statuses</option>
            {(Object.keys(STATUS) as ReqStatus[]).map((s) => <option key={s} value={s}>{STATUS[s].label}</option>)}
          </Select>
        </label>
        <label className="flex w-44 flex-col gap-1.5 text-sm font-medium">City
          <Select value={city} onChange={(e) => setCity(e.target.value)}>
            <option value="">All cities</option>{CITIES.map((c) => <option key={c}>{c}</option>)}
          </Select>
        </label>
        <label className="flex min-w-[220px] flex-1 flex-col gap-1.5 text-sm font-medium">Search
          <span className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" aria-hidden />
            <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Address, locality, owner or listing" className="pl-9" />
          </span>
        </label>
        {(status || city || text) && <Button variant="link" onClick={() => { setStatus(''); setCity(''); setText(''); }}>Clear</Button>}
      </div>
      <p className="text-sm text-ink-muted" aria-live="polite">{q.isSuccess ? `${rows.length} ${rows.length === 1 ? 'request' : 'requests'}${rows.length === 500 ? ' (showing the latest 500)' : ''}` : ' '}</p>
      {q.isLoading ? <Skeleton className="h-64" /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !rows.length ? (
        <EmptyState illustration={<Mailbox size={90} />} title="No requests match" body="Try a different status, city or search." />
      ) : (
        <div className={cn('overflow-x-auto rounded-card border border-line', q.isFetching && 'opacity-70')}>
          <table className="w-full min-w-[1000px] text-sm">
            <caption className="sr-only">Owner requests</caption>
            <thead className="bg-surface-muted text-left text-xs text-ink-muted">
              <tr>{['Submitted', 'Property', 'Owner', 'Broker pref.', 'On-site', 'Status', 'Creator', 'Listing'].map((h) => <th key={h} scope="col" className="px-4 py-3 font-medium">{h}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.request_id} className="align-top">
                  <td className="whitespace-nowrap px-4 py-3 text-ink-muted">{formatIST(r.created_at, 'd MMM, h:mm a')}</td>
                  <td className="px-4 py-3"><span className="block text-ink">{r.address_line}</span><span className="text-xs text-ink-muted">{r.locality}, {r.city} · {r.property_type === 'SHARED' ? 'Shared' : `${r.bhk} BHK ${r.property_type.toLowerCase()}`}</span></td>
                  <td className="px-4 py-3">{r.owner_name || '—'}</td>
                  <td className="px-4 py-3">{r.broker_preference === 'WITH_BROKER' ? 'With' : 'Without'}</td>
                  <td className="whitespace-nowrap px-4 py-3">{formatIST(r.preferred_onsite_datetime, 'd MMM, h:mm a')}</td>
                  <td className="px-4 py-3"><StatusPill tone={STATUS[r.status].tone}>{STATUS[r.status].label}</StatusPill>
                    {r.attempts > 1 && <span className="mt-1 block text-xs text-ink-muted">{r.attempts} creators tried</span>}</td>
                  <td className="px-4 py-3">{r.creator_name ?? '—'}{r.creator_decision === 'PENDING' && r.offer_deadline && <span className="block text-xs text-ink-muted"><Countdown deadline={r.offer_deadline} /></span>}</td>
                  <td className="px-4 py-3">{r.listing_id && r.listing_status !== 'DRAFT'
                    ? <Link to={`/listing/${r.listing_id}`} className="underline underline-offset-2 hover:text-primary">{r.listing_title}</Link>
                    : r.listing_id ? <span className="text-ink-muted">Draft</span> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Creators: grant the creator role (admin only, never self-serve) and set the localities each serves. */
export function AdminCreators() {
  const qc = useQueryClient();
  const creators = useQuery({ queryKey: ['admin', 'creators-full'], queryFn: async () => must(await supabase.rpc('admin_creators')) });
  const [adding, setAdding] = React.useState(false);
  const [edit, setEdit] = React.useState<{ id: string; name: string; localities: string[] } | null>(null);
  const setLocs = useMutation({
    mutationFn: async (a: { id: string; localities: string[] }) => must(await supabase.rpc('admin_set_creator_localities', { p_creator: a.id, p_localities: a.localities })),
    onSuccess: () => { toast.success('Localities saved'); setEdit(null); qc.invalidateQueries({ queryKey: ['admin'] }); },
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-muted">Requests are offered to available creators in the locality, fewest active jobs first.</p>
        <Button onClick={() => setAdding(true)}><UserPlus className="h-4 w-4" aria-hidden />Add a creator</Button>
      </div>
      {creators.isLoading ? <Skeleton className="h-48" /> : creators.error ? <ErrorState error={creators.error} onRetry={() => creators.refetch()} /> : !creators.data?.length ? (
        <EmptyState illustration={<Mailbox size={90} />} title="No creators yet" body="Add one to start dispatching owner requests." />
      ) : (
        <div className="overflow-x-auto rounded-card border border-line">
          <table className="w-full min-w-[820px] text-sm">
            <caption className="sr-only">Content creators</caption>
            <thead className="bg-surface-muted text-left text-xs text-ink-muted">
              <tr>{['Creator', 'Localities', 'Availability', 'Active', 'Published', 'Last offered', ''].map((h) => <th key={h} scope="col" className="px-4 py-3 font-medium">{h}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-line">
              {creators.data.map((c) => (
                <tr key={c.user_id}>
                  <td className="px-4 py-3"><span className="block text-ink">{c.first_name} {c.last_name}</span><span className="text-xs text-ink-muted">{c.email}</span></td>
                  <td className="px-4 py-3">{c.localities.length ? c.localities.join(', ') : <span className="text-danger">None: won't get requests</span>}</td>
                  <td className="px-4 py-3"><StatusPill tone={c.availability_status === 'AVAILABLE' ? 'success' : 'neutral'}>{c.availability_status === 'AVAILABLE' ? 'Available' : 'Unavailable'}</StatusPill></td>
                  <td className="px-4 py-3">{c.active_load}</td>
                  <td className="px-4 py-3">{c.published_count}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-ink-muted">{c.last_assigned_at ? formatIST(c.last_assigned_at, 'd MMM, h:mm a') : 'Never'}</td>
                  <td className="px-4 py-3 text-right"><Button size="sm" variant="secondary" onClick={() => setEdit({ id: c.user_id, name: `${c.first_name ?? ''}`, localities: c.localities })}>Edit localities</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && (
        <LocalitiesDialog title={`Localities · ${edit.name}`} initial={edit.localities} loading={setLocs.isPending}
          onClose={() => setEdit(null)} onSave={(l) => setLocs.mutate({ id: edit.id, localities: l })} />
      )}
      {adding && <AddCreatorDialog onClose={() => setAdding(false)} />}
    </div>
  );
}

function LocalityChips({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [custom, setCustom] = React.useState('');
  const all = [...new Set([...SERVICE_LOCALITIES, ...value])];
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Localities">
      {all.map((l) => {
        const on = value.includes(l);
        return (
          <button key={l} type="button" aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== l) : [...value, l])}
            className={cn('inline-flex h-10 items-center gap-1.5 rounded-full border px-4 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
              on ? 'border-primary bg-primary-soft text-primary' : 'border-[#BDBDBD] hover:border-ink')}>
            {on && <Check className="h-4 w-4" aria-hidden />}{l}
          </button>
        );
      })}
      <Input aria-label="Add another locality" placeholder="Other locality" value={custom} className="h-10 w-40 text-sm" onChange={(e) => setCustom(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && custom.trim()) { e.preventDefault(); onChange([...new Set([...value, custom.trim()])]); setCustom(''); } }} />
    </div>
  );
}

function LocalitiesDialog({ title, initial, onSave, onClose, loading }: { title: string; initial: string[]; onSave: (l: string[]) => void; onClose: () => void; loading: boolean }) {
  const [v, setV] = React.useState(initial);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={title} size="md" layout="plain">
        <div className="px-6 pb-2 pt-3"><LocalityChips value={v} onChange={setV} /></div>
        <DialogFooter className="border-t-0">
          <Button variant="link" onClick={onClose}>Cancel</Button>
          <Button loading={loading} disabled={!v.length} onClick={() => onSave(v)}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AddCreatorDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [text, setText] = React.useState('');
  const query = useDebounced(text);
  const [picked, setPicked] = React.useState<{ id: string; name: string; isCreator: boolean } | null>(null);
  const [locs, setLocs] = React.useState<string[]>([]);
  const users = useQuery({
    queryKey: ['admin', 'user-search', query], enabled: query.trim().length >= 2,
    queryFn: async () => must(await supabase.rpc('admin_search_users', { p_query: query })),
  });
  const add = useMutation({
    mutationFn: async () => {
      if (!picked) throw new Error('Pick a user');
      if (!locs.length) throw new Error('Choose at least one locality');
      if (!picked.isCreator) must(await supabase.rpc('admin_grant_role', { p_user: picked.id, p_role: 'creator' }));
      return must(await supabase.rpc('admin_set_creator_localities', { p_creator: picked.id, p_localities: locs }));
    },
    onSuccess: () => { toast.success(`${picked?.name} is now a content creator`); qc.invalidateQueries({ queryKey: ['admin'] }); onClose(); },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Add a content creator" size="md" layout="plain">
        <div className="flex flex-col gap-4 px-6 pb-2 pt-3">
          <p className="text-sm text-ink-muted">The person signs up first. Find them by name, email or phone, then choose the localities they cover.</p>
          <label className="flex flex-col gap-1.5 text-sm font-medium">Find user
            <Input value={text} onChange={(e) => { setText(e.target.value); setPicked(null); }} placeholder="Name, email or phone" autoFocus />
          </label>
          {query.trim().length >= 2 && !picked && (
            <ul className="max-h-56 divide-y divide-line overflow-y-auto rounded-card border border-line" aria-label="Matching users">
              {users.isLoading && <li className="px-4 py-3 text-sm text-ink-muted">Searching…</li>}
              {users.data?.length === 0 && <li className="px-4 py-3 text-sm text-ink-muted">No one found.</li>}
              {users.data?.map((u) => (
                <li key={u.user_id}>
                  <button type="button" onClick={() => setPicked({ id: u.user_id, name: `${u.first_name ?? ''} ${u.last_name ?? ''}`.trim() || (u.email ?? 'User'), isCreator: u.roles.includes('creator') })}
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm hover:bg-surface-muted focus-visible:outline-none focus-visible:bg-surface-muted">
                    <span><span className="block text-ink">{u.first_name} {u.last_name}</span><span className="text-xs text-ink-muted">{u.email ?? u.phone}</span></span>
                    <span className="text-xs text-ink-muted">{u.roles.join(', ')}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {picked && (
            <>
              <p className="text-sm">Selected: <span className="font-medium">{picked.name}</span>{picked.isCreator && <span className="text-ink-muted"> (already a creator; this updates localities)</span>}</p>
              <div><p className="mb-2 text-sm font-medium">Localities</p><LocalityChips value={locs} onChange={setLocs} /></div>
            </>
          )}
        </div>
        <DialogFooter className="border-t-0">
          <Button variant="link" onClick={onClose}>Cancel</Button>
          <Button disabled={!picked || !locs.length} loading={add.isPending} onClick={() => add.mutate()}>{picked?.isCreator ? 'Save localities' : 'Make creator'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
