import * as React from 'react';
import { Link } from 'react-router-dom';
import { addDays, addMonths, eachDayOfInterval, endOfMonth, endOfWeek, format, isSameMonth, parseISO, startOfMonth, startOfWeek } from 'date-fns';
import { toast } from 'sonner';
import { CalendarClock, ChevronLeft, ChevronRight, MessageCircle } from 'lucide-react';
import { cn, formatIST, todayIST, toIST } from '@/lib/utils';
import { mediaUrl } from '@/lib/media';
import { useServerNow } from '@/lib/serverTime';
import { Button, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Skeleton, StatusPill, type PillTone } from '@/components/ui';
import { Mailbox } from '@/components/illustrations';
import { useShell } from '@/components/layout/ShellContext';
import { useAuth } from '@/features/auth/AuthProvider';
import type { Enums } from '@/lib/database.types';
import { RESERVATION_LABEL } from '@/features/reservations/api';
import { useCalendarRealtime, useCancelReservation, useMyCalendar, useMyReservations, type CalendarEvent, type Reservation } from './api';
import { ContactUnlockCard } from './ContactUnlockCard';
import { ScheduleVisitDialog } from './ScheduleVisitDialog';

type View = 'month' | 'week' | 'agenda';
const EVT: Record<Enums<'event_status'>, [string, PillTone]> = {
  DRAFT: ['Needs scheduling', 'warn'], SCHEDULED: ['Scheduled', 'info'], UNLOCKED: ['Contact unlocked', 'success'],
  HANDED_OFF_OFFLINE: ['Handed off', 'neutral'], CANCELLED: ['Cancelled', 'neutral'],
};

/** One calendar item, normalised across personas. */
type Item = {
  key: string; at: string | null; listingId: string; title: string; locality: string | null; cover: string | null;
  kind: 'TENANT_VISIT' | 'OWNER_MEETING'; label: string; tone: PillTone; who: string;
  unlockAt: string | null; eventId: string | null; threadId: string | null;
  contact: boolean; schedule?: CalendarEvent; reservation?: Reservation; cancelled: boolean; done: boolean; needsAction: boolean;
};

function fromEvent(e: CalendarEvent): Item {
  const role = e.my_role;
  const hostIsOwner = e.event_type === 'TENANT_VISIT' && !e.broker_first_name;
  const who = e.event_type === 'OWNER_MEETING'
    ? (role === 'broker' ? `Meeting with owner ${e.owner_first_name ?? ''}` : `Meeting with agent ${e.broker_first_name ?? ''}`)
    : role === 'broker' ? `${e.tenant_first_name ?? 'Tenant'} · visiting the home`
      : role === 'owner' ? (e.visitor_summary ?? `Visit by ${e.tenant_first_name ?? 'a tenant'}`) : `Agent ${e.broker_first_name ?? ''}`;
  // Owner never gets contact on an agent-hosted tenant visit (BR-011/012); owner↔agent meetings and owner-hosted visits: yes.
  const contact = role === 'broker' || role === 'tenant' || (role === 'owner' && (e.event_type === 'OWNER_MEETING' || hostIsOwner));
  const isHost = role === 'broker' || (role === 'owner' && hostIsOwner);
  const [label, tone] = EVT[e.status];
  return {
    key: `e:${e.event_id}`, at: e.scheduled_datetime, listingId: e.listing_id, title: e.listing_title, locality: e.locality, cover: e.cover_path,
    kind: e.event_type, label: role === 'owner' && hostIsOwner && e.status === 'DRAFT' ? 'Confirm the time' : label, tone, who,
    unlockAt: e.unlock_at, eventId: e.event_id, threadId: e.thread_id, contact,
    schedule: isHost && ['DRAFT', 'SCHEDULED'].includes(e.status) ? e : undefined,
    cancelled: e.status === 'CANCELLED', done: e.status === 'HANDED_OFF_OFFLINE', needsAction: isHost && e.status === 'DRAFT',
  };
}
function fromReservation(r: Reservation): Item {
  const l = RESERVATION_LABEL[r.status];
  const who = r.agent_first_name ? `Agent ${r.agent_first_name}` : r.status === 'FINDING_AGENT' ? 'Finding your agent…'
    : r.status === 'REQUESTED' ? 'Hosted by the owner · waiting to confirm' : r.status === 'UNASSIGNED' ? 'No agent free yet' : 'Hosted by the owner';
  return {
    key: `r:${r.reservation_id}`, at: r.reserved_visit_datetime, listingId: r.listing_id, title: r.listing_title, locality: r.locality, cover: r.cover_path,
    kind: 'TENANT_VISIT', label: l.label, tone: l.tone, who: r.room_name ? `${who} · ${r.room_name}` : who,
    unlockAt: r.unlock_at, eventId: r.event_id, threadId: r.thread_id, contact: !!r.event_id, reservation: r,
    cancelled: r.status === 'CANCELLED', done: r.status === 'HANDED_OFF_OFFLINE', needsAction: false,
  };
}
const dayOf = (iso: string) => format(toIST(iso), 'yyyy-MM-dd');

/** Rail "Calendar" for every persona: month / week / agenda, IST. */
export function CalendarPage() {
  const { activeMode } = useAuth();
  useCalendarRealtime();
  const tenant = activeMode === 'tenant';
  const events = useMyCalendar();
  const reservations = useMyReservations();
  const q = tenant ? reservations : events;
  const items: Item[] = React.useMemo(() => (tenant
    ? (reservations.data ?? []).map(fromReservation)
    : (events.data ?? []).filter((e) => e.my_role !== 'tenant').map(fromEvent)), [tenant, reservations.data, events.data]);

  const [view, setViewState] = React.useState<View>(() => { try { return (localStorage.getItem('dwello:cal-view') as View) || 'agenda'; } catch { return 'agenda'; } });
  const setView = (v: View) => { setViewState(v); try { localStorage.setItem('dwello:cal-view', v); } catch { /* ignore */ } };
  const [cursor, setCursor] = React.useState(todayIST());
  const [open, setOpen] = React.useState<Item | null>(null);
  const title = tenant ? 'My visits' : activeMode === 'owner' ? 'Visits to your homes' : 'Calendar';
  const subtitle = tenant ? 'All times IST. Contact details unlock 4 hours before each visit; you can cancel until then.'
    : activeMode === 'owner' ? 'Who is coming and when, with the agent and the tenant’s first name.' : 'Schedule accepted leads. Owners see each visit as soon as you save it.';
  const c = parseISO(cursor);
  const move = (d: number) => setCursor(format(view === 'month' ? addMonths(c, d) : addDays(c, 7 * d), 'yyyy-MM-dd'));
  const range = view === 'month' ? format(c, 'MMMM yyyy')
    : view === 'week' ? `${format(startOfWeek(c), 'd MMM')} – ${format(endOfWeek(c), 'd MMM yyyy')}` : 'Upcoming';

  return (
    <div className="mx-auto max-w-6xl px-4 pb-16 pt-6 sm:px-8 md:pt-10">
      <h1 className="text-[28px] leading-9 text-ink">{title}</h1>
      <p className="mt-1 text-sm text-ink-muted">{subtitle}</p>
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-full border border-line p-1" role="radiogroup" aria-label="Calendar view">
          {(['month', 'week', 'agenda'] as View[]).map((v) => (
            <button key={v} type="button" role="radio" aria-checked={view === v} onClick={() => setView(v)}
              className={cn('h-9 rounded-full px-4 text-sm capitalize transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                view === v ? 'bg-ink text-white' : 'text-ink hover:bg-surface-muted')}>{v}</button>
          ))}
        </div>
        {view !== 'agenda' && (
          <div className="flex items-center gap-1">
            <button type="button" aria-label={`Previous ${view}`} onClick={() => move(-1)} className="grid h-10 w-10 place-items-center rounded-full hover:bg-surface-muted"><ChevronLeft className="h-5 w-5" aria-hidden /></button>
            <p className="min-w-[180px] text-center text-body font-medium" aria-live="polite">{range}</p>
            <button type="button" aria-label={`Next ${view}`} onClick={() => move(1)} className="grid h-10 w-10 place-items-center rounded-full hover:bg-surface-muted"><ChevronRight className="h-5 w-5" aria-hidden /></button>
            <Button size="sm" variant="secondary" className="ml-2" onClick={() => setCursor(todayIST())}>Today</Button>
          </div>
        )}
      </div>

      <div className="mt-5">
        {q.isLoading ? <Skeleton className="h-96" /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
          : view === 'month' ? <MonthView items={items} cursor={cursor} onOpen={setOpen} />
            : view === 'week' ? <WeekView items={items} cursor={cursor} onOpen={setOpen} />
              : <AgendaView items={items} tenant={tenant} mode={activeMode} />}
      </div>

      <Dialog open={!!open} onOpenChange={(o) => !o && setOpen(null)}>
        {open && <DialogContent title={open.title} size="md" layout="plain"><div className="px-6 pb-6 pt-2"><ItemCard item={open} flat /></div></DialogContent>}
      </Dialog>
    </div>
  );
}

function Chip({ item, onOpen }: { item: Item; onOpen: (i: Item) => void }) {
  return (
    <button type="button" onClick={() => onOpen(item)}
      className={cn('block w-full truncate rounded px-1.5 py-0.5 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        item.cancelled ? 'bg-neutral-soft text-ink-muted line-through' : item.needsAction ? 'bg-warn-soft text-warn' : item.kind === 'OWNER_MEETING' ? 'bg-primary-soft text-primary' : 'bg-info-soft text-[#1B3F86]')}>
      {item.at && <span className="font-medium tabular-nums">{formatIST(item.at, 'h:mm a')}</span>} {item.title}
    </button>
  );
}

function MonthView({ items, cursor, onOpen }: { items: Item[]; cursor: string; onOpen: (i: Item) => void }) {
  const c = parseISO(cursor); const today = todayIST();
  const days = eachDayOfInterval({ start: startOfWeek(startOfMonth(c)), end: endOfWeek(endOfMonth(c)) });
  const byDay = groupByDay(items);
  return (
    <div className="overflow-hidden rounded-card border border-line">
      <div className="grid grid-cols-7 border-b border-line bg-surface-muted text-center text-xs text-ink-muted">
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => <span key={d} className="py-2">{d}</span>)}
      </div>
      <div className="grid grid-cols-7" role="grid" aria-label={format(c, 'MMMM yyyy')}>
        {days.map((d) => {
          const k = format(d, 'yyyy-MM-dd'); const list = byDay.get(k) ?? [];
          return (
            <div key={k} role="gridcell" aria-label={`${format(d, 'EEEE d MMMM')}${list.length ? `, ${list.length} visit${list.length === 1 ? '' : 's'}` : ''}`}
              className={cn('min-h-[104px] border-b border-r border-line p-1.5 [&:nth-child(7n)]:border-r-0', !isSameMonth(d, c) && 'bg-surface-muted/50 text-ink-muted')}>
              <p className={cn('mb-1 text-xs', k === today && 'inline-grid h-6 w-6 place-items-center rounded-full bg-primary font-semibold text-white')}>{format(d, 'd')}</p>
              <div className="flex flex-col gap-0.5">
                {list.slice(0, 3).map((i) => <Chip key={i.key} item={i} onOpen={onOpen} />)}
                {list.length > 3 && <button type="button" onClick={() => onOpen(list[3])} className="text-left text-xs text-ink-muted hover:underline">+{list.length - 3} more</button>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function WeekView({ items, cursor, onOpen }: { items: Item[]; cursor: string; onOpen: (i: Item) => void }) {
  const c = parseISO(cursor); const today = todayIST();
  const days = eachDayOfInterval({ start: startOfWeek(c), end: endOfWeek(c) });
  const byDay = groupByDay(items);
  return (
    <div className="grid gap-2 sm:grid-cols-7">
      {days.map((d) => {
        const k = format(d, 'yyyy-MM-dd'); const list = byDay.get(k) ?? [];
        return (
          <section key={k} aria-label={format(d, 'EEEE d MMMM')} className={cn('min-h-[140px] rounded-card border p-2', k === today ? 'border-primary' : 'border-line')}>
            <p className={cn('mb-2 text-xs', k === today ? 'font-semibold text-primary' : 'text-ink-muted')}>{format(d, 'EEE d')}</p>
            <div className="flex flex-col gap-1">{list.length ? list.map((i) => <Chip key={i.key} item={i} onOpen={onOpen} />) : <span className="text-xs text-ink-muted/60">—</span>}</div>
          </section>
        );
      })}
    </div>
  );
}

function groupByDay(items: Item[]) {
  const m = new Map<string, Item[]>();
  for (const i of items) if (i.at) { const k = dayOf(i.at); m.set(k, [...(m.get(k) ?? []), i]); }
  for (const l of m.values()) l.sort((a, b) => a.at!.localeCompare(b.at!));
  return m;
}

function AgendaView({ items, tenant, mode }: { items: Item[]; tenant: boolean; mode: string }) {
  const now = useServerNow(60_000);
  const [past, setPast] = React.useState(false);
  const live = (i: Item) => !i.cancelled && !i.done;
  const upcoming = items.filter((i) => live(i) && (!i.at || new Date(i.at).getTime() >= now - 3600e3)).sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
  const action = upcoming.filter((i) => i.needsAction || i.reservation?.status === 'FINDING_AGENT');
  const rest = upcoming.filter((i) => !action.includes(i));
  const older = items.filter((i) => !upcoming.includes(i)).sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  const groups = [...groupByDay(rest).entries()].sort(([a], [b]) => a.localeCompare(b));
  const today = todayIST();
  if (!items.length) {
    return <EmptyState illustration={<Mailbox />} title={tenant ? 'No visits yet' : 'Nothing on your calendar'}
      body={tenant ? 'Find a home you like and reserve a visit.' : mode === 'owner' ? 'When an agent schedules a visit to your home, it shows up here.' : 'Accepted leads appear here for you to schedule.'}
      action={tenant ? <Button asChild><Link to="/">Browse homes</Link></Button> : undefined} />;
  }
  return (
    <div className="flex flex-col gap-8">
      {action.length > 0 && <section><h2 className="mb-3 text-[18px] font-medium">{tenant ? 'Waiting on an agent' : 'Needs your action'}</h2><div className="flex flex-col gap-3">{action.map((i) => <ItemCard key={i.key} item={i} />)}</div></section>}
      {groups.map(([k, list]) => (
        <section key={k}>
          <h2 className={cn('mb-3 text-[18px] font-medium', k === today && 'text-primary')}>{k === today ? 'Today · ' : ''}{format(parseISO(k), 'EEEE, d MMMM')}</h2>
          <div className="flex flex-col gap-3">{list.map((i) => <ItemCard key={i.key} item={i} />)}</div>
        </section>
      ))}
      {!action.length && !groups.length && <p className="text-sm text-ink-muted">Nothing upcoming.</p>}
      {older.length > 0 && (
        <section>
          <button type="button" onClick={() => setPast((p) => !p)} aria-expanded={past} className="text-sm font-medium underline underline-offset-2">{past ? 'Hide' : 'Show'} past & cancelled ({older.length})</button>
          {past && <div className="mt-3 flex flex-col gap-3">{older.map((i) => <ItemCard key={i.key} item={i} />)}</div>}
        </section>
      )}
    </div>
  );
}

function ItemCard({ item: i, flat }: { item: Item; flat?: boolean }) {
  const { openMessages } = useShell();
  const now = useServerNow(30_000);
  const [scheduling, setScheduling] = React.useState(false);
  const [confirmCancel, setConfirmCancel] = React.useState(false);
  const cancel = useCancelReservation();
  const r = i.reservation;
  const cancellable = !!r && !['UNLOCKED', 'HANDED_OFF_OFFLINE', 'CANCELLED'].includes(r.status) && now < new Date(r.unlock_at).getTime();
  return (
    <article className={cn('overflow-hidden bg-white', !flat && 'rounded-[16px] border border-[#D9D9D9]', i.cancelled && 'opacity-70')}>
      <div className={cn('flex flex-wrap items-start gap-4', !flat && 'p-4')}>
        <Link to={`/listing/${i.listingId}`} className="block h-[72px] w-[88px] shrink-0 overflow-hidden rounded-[10px] bg-surface-band">
          {i.cover && <img src={mediaUrl(i.cover, 'thumb')} alt="" loading="lazy" className="h-full w-full object-cover" />}
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill tone={i.tone}>{i.label}</StatusPill>
            <span className="text-xs text-ink-muted">{i.kind === 'OWNER_MEETING' ? 'Owner meeting' : 'Tenant visit'}</span>
          </div>
          {!flat && <p className="mt-1 truncate text-ink"><Link to={`/listing/${i.listingId}`} className="hover:underline">{i.title}</Link></p>}
          <p className="mt-0.5 flex items-center gap-1.5 text-sm text-ink"><CalendarClock className="h-4 w-4 text-ink-muted" aria-hidden />{i.at ? formatIST(i.at, "EEE d MMM, h:mm a") : 'Time not set yet'}</p>
          <p className="text-sm text-ink-muted">{i.who}{i.locality ? ` · ${i.locality}` : ''}</p>
        </div>
      </div>
      {(i.contact && i.eventId && !i.cancelled) || i.schedule || i.threadId || cancellable ? (
        <div className={cn('flex flex-col gap-3', !flat ? 'border-t border-line p-4' : 'mt-4')}>
          {i.contact && i.eventId && !i.cancelled && <ContactUnlockCard eventId={i.eventId} unlockAt={i.unlockAt} handedOff={i.done} />}
          <div className="flex flex-wrap gap-2">
            {i.schedule && (
              <Button size="sm" variant={i.schedule.status === 'DRAFT' ? 'primary' : 'secondary'} onClick={() => setScheduling(true)}>
                {i.schedule.status === 'DRAFT' ? (i.kind === 'OWNER_MEETING' ? 'Schedule meeting' : i.schedule.scheduled_datetime ? 'Confirm or propose time' : 'Schedule visit') : 'Reschedule'}
              </Button>
            )}
            {i.threadId && <Button size="sm" variant="secondary" onClick={() => openMessages(i.threadId)}><MessageCircle className="h-4 w-4" aria-hidden />Message</Button>}
            {cancellable && <Button size="sm" variant="ghost" onClick={() => setConfirmCancel(true)}>Cancel visit</Button>}
            {cancellable && <span className="self-center text-xs text-ink-muted">until {formatIST(r!.unlock_at, "EEE d MMM, h:mm a")}</span>}
          </div>
        </div>
      ) : null}
      {i.schedule && <ScheduleVisitDialog event={i.schedule} open={scheduling} onOpenChange={setScheduling} />}
      {r && (
        <Dialog open={confirmCancel} onOpenChange={setConfirmCancel}>
          <DialogContent title="Cancel this visit?" size="sm" layout="plain">
            <p className="px-6 pt-3 text-sm text-ink-muted">We'll let the {r.agent_first_name ? 'agent' : 'host'} know. You can reserve again later.</p>
            <DialogFooter className="border-t-0">
              <Button variant="link" onClick={() => setConfirmCancel(false)}>Keep visit</Button>
              <Button variant="danger" loading={cancel.isPending}
                onClick={() => cancel.mutate(r.reservation_id, { onSuccess: () => { toast.success('Visit cancelled'); setConfirmCancel(false); } })}>Cancel visit</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </article>
  );
}
