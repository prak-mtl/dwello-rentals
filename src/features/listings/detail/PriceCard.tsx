import * as React from 'react';
import { Link } from 'react-router-dom';
import { CalendarDays, Flag, Lock, MessageSquare } from 'lucide-react';
import { formatIST, formatINR, formatNumber, formatRent } from '@/lib/utils';
import { Button, StatusPill } from '@/components/ui';
import { useShell } from '@/components/layout/ShellContext';
import { useAuth } from '@/features/auth/AuthProvider';
import { useAuthModal } from '@/features/auth/AuthModal';
import { ReserveVisitDialog } from '@/features/reservations/ReserveVisitDialog';
import { ReportDialog } from '@/features/moderation/ReportDialog';
import { ACTIVE_RESERVATION, RESERVATION_LABEL, useMyReservations, useMyThreads } from '@/features/reservations/api';
import type { Listing, Room } from '../api';

/** "₹1,00,000 refundable", "₹2,000 one time" */
const inr = (n: number | null | undefined) => (n == null ? '—' : `₹${formatNumber(n)}`);

/**
 * Price figures for the card. With a room selected (shared flats, S12) the room's numbers win.
 * Conflict #7: every figure is a display-only listing fact entered by the creator; Dwello takes no tenant payment.
 */
export function priceRows(listing: Listing, room: Room | null): [string, string][] {
  const rent = room?.rent_monthly ?? listing.rent_monthly;
  const security = room?.security_deposit ?? listing.security_deposit;
  const maintenance = room?.one_time_charge ?? listing.maintenance_one_time;
  const rows: [string, string][] = [
    ['Rent', `${inr(rent)}/month`],
    ['Security amount', security ? `${inr(security)} refundable` : 'None'],
    ['Maintenance', maintenance ? `${inr(maintenance)} one time` : 'None'],
  ];
  if (listing.broker_preference === 'WITH_BROKER') rows.push(['Broker fee', listing.broker_fee_one_time ? `${inr(listing.broker_fee_one_time)} one time` : 'None']);
  return rows;
}

/** S11 sticky price card: "All in monthly cost", breakdown rows, primary "Reserve a visit" (conflict #1). */
export function PriceCard({ listing, room, rooms }: { listing: Listing; room: Room | null; rooms: Room[] }) {
  const rent = room?.rent_monthly ?? listing.rent_monthly;
  return (
    <div className="rounded-[16px] border border-[#D9D9D9] bg-white p-5 sm:p-6">
      <p className="text-sm text-ink-muted">All in monthly cost</p>
      <p className="mt-0.5 text-[28px] leading-9 text-ink" aria-live="polite">
        {formatINR(rent)}<span className="text-sm text-ink">/ month</span>
      </p>
      {room && <p className="text-sm text-ink-muted">{room.name}</p>}
      <dl className="mt-4 flex flex-col gap-1 rounded-card bg-surface-muted px-4 py-2">
        {priceRows(listing, room).map(([k, v]) => (
          <div key={k} className="flex items-center justify-between gap-3 py-2.5 text-sm">
            <dt className="font-medium text-ink">{k}</dt><dd className="text-right text-ink">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-5"><PriceActions listing={listing} room={room} rooms={rooms} /></div>
      <p className="mt-3 text-center text-xs text-ink-muted">Amounts are listed for reference. Dwello doesn't collect rent, deposits or fees.</p>
      <ReportListingLink listingId={listing.id} />
    </div>
  );
}

/** "Report listing" (Phase 5b): S17 flow with the listing as the subject. Needs an account. */
function ReportListingLink({ listingId }: { listingId: string }) {
  const { session } = useAuth();
  const { open: openAuth } = useAuthModal();
  const [open, setOpen] = React.useState(false);
  return (
    <div className="mt-4 flex justify-center border-t border-line pt-3">
      <button type="button" onClick={() => (session ? setOpen(true) : openAuth('Log in to report this listing.', { onSuccess: () => setOpen(true) }))}
        className="inline-flex min-h-[44px] items-center gap-2 text-sm text-ink-muted underline-offset-2 hover:text-ink hover:underline focus-visible:rounded focus-visible:ring-2 focus-visible:ring-primary">
        <Flag className="h-4 w-4" aria-hidden />Report this listing
      </button>
      <ReportDialog open={open} onOpenChange={setOpen} listingId={listingId} />
    </div>
  );
}

/** Conflict #1: primary = "Reserve a visit"; "Message agent/owner" (outline) only once a thread exists. */
export function PriceActions({ listing, room, rooms }: { listing: Listing; room: Room | null; rooms: Room[] }) {
  const { session, userId } = useAuth();
  const { open: openAuth } = useAuthModal();
  const { openMessages } = useShell();
  const reservations = useMyReservations();
  const threads = useMyThreads();
  const [reserveOpen, setReserveOpen] = React.useState(false);
  const active = reservations.data?.find((r) => r.listing_id === listing.id && ACTIVE_RESERVATION.includes(r.status));
  const thread = threads.data?.find((t) => t.listing_id === listing.id);

  if (listing.status === 'RENTED' || listing.status === 'INACTIVE') {
    return (
      <div className="rounded-card border border-teal-line bg-teal-bg p-4 text-sm text-teal-fg" role="status">
        <p className="font-semibold">Looks like this home has found a tenant.</p>
        <p>This property is no longer available, but your next home might be just around the corner.</p>
      </div>
    );
  }
  if (userId && (listing.owner_id === userId || listing.assigned_broker_id === userId || listing.creator_id === userId)) {
    return <p className="rounded-card bg-surface-muted p-4 text-sm">This is your listing. Tenants reserve visits from this page.</p>;
  }

  const reserve = () => (session ? setReserveOpen(true) : openAuth('Log in to reserve a visit.', { onSuccess: () => setReserveOpen(true) }));
  return (
    <div className="flex flex-col gap-3">
      {active ? (
        <div className="rounded-card bg-primary-soft p-4" role="status">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-semibold">Your visit</p>
            <StatusPill tone={RESERVATION_LABEL[active.status].tone}>{RESERVATION_LABEL[active.status].label}</StatusPill>
          </div>
          <p className="mt-1 text-sm">{formatIST(active.reserved_visit_datetime, "EEE, d MMM 'at' h:mm a")}{active.room_name ? ` · ${active.room_name}` : ''}</p>
          <p className="mt-1 flex items-center gap-1 text-xs text-ink-muted"><Lock className="h-3.5 w-3.5" aria-hidden />
            {active.status === 'UNLOCKED' ? 'Contact details are unlocked in your calendar.' : `Contact details unlock ${formatIST(active.unlock_at, "EEE, d MMM 'at' h:mm a")}.`}</p>
          <Button asChild variant="link" className="mt-1 px-0"><Link to="/calendar">View in calendar</Link></Button>
        </div>
      ) : (
        <Button size="lg" className="w-full" onClick={reserve}>
          <CalendarDays className="h-4 w-4" aria-hidden />Reserve a visit
        </Button>
      )}
      {thread && (
        <Button variant="outline" size="lg" className="w-full" onClick={() => openMessages(thread.thread_id)}>
          <MessageSquare className="h-4 w-4" aria-hidden />Message {thread.counterpart_role === 'Owner' ? 'owner' : 'agent'}
        </Button>
      )}
      <ReserveVisitDialog open={reserveOpen} onOpenChange={setReserveOpen} rooms={rooms} initialRoomId={room?.id}
        listing={{ id: listing.id, title: listing.title, property_type: listing.property_type, broker_preference: listing.broker_preference }} />
    </div>
  );
}

/** Mobile: sticky bar above the tab bar that jumps to the inline price card. */
export function MobileReserveBar({ listing, room }: { listing: Listing; room: Room | null }) {
  if (listing.status !== 'PUBLISHED') return null;
  return (
    <div className="fixed inset-x-0 bottom-16 z-30 flex items-center justify-between gap-3 border-t border-line bg-white px-4 py-3 md:bottom-0 md:left-rail lg:hidden">
      <div><p className="font-semibold">{formatRent(room?.rent_monthly ?? listing.rent_monthly)}</p><p className="text-xs text-ink-muted">All in monthly cost</p></div>
      <Button onClick={() => document.getElementById('price-card-inline')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>Reserve a visit</Button>
    </div>
  );
}
