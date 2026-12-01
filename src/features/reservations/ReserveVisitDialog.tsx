import * as React from 'react';
import { Link } from 'react-router-dom';
import { addDays, format, parseISO } from 'date-fns';
import { CalendarCheck, ChevronLeft, Clock, Lock, Search, UserRound } from 'lucide-react';
import { cn, formatIST, formatRent, istInstant, todayIST } from '@/lib/utils';
import { useServerNow } from '@/lib/serverTime';
import { Button, Dialog, DialogContent, DialogFooter, RadioCard, RadioCards } from '@/components/ui';
import { useShell } from '@/components/layout/ShellContext';
import { MonthCalendar } from '@/features/search/MonthCalendar';
import { useMyThreads, useReserveVisit } from './api';

type Room = { id: string; name: string; rent_monthly: number; status: string };
type Step = 'pick' | 'confirm' | 'done';

/** 30-minute visit slots, 9:00 AM – 7:00 PM IST (validate_visit_slot re-checks server-side). */
export const VISIT_SLOTS = Array.from({ length: 21 }, (_, i) => ({ h: 9 + Math.floor(i / 2), m: (i % 2) * 30 }));
const slotLabel = (s: { h: number; m: number }) => format(new Date(2000, 0, 1, s.h, s.m), 'h:mm a');

/**
 * Phase 4 reservation: date (S02 calendar) + time slot → confirm → visit_reservations.
 * With-Broker → TENANT_LEAD ("Finding your agent…"); Without-Broker → owner confirms, chat opens.
 */
export function ReserveVisitDialog({ open, onOpenChange, listing, rooms = [], initialRoomId }: {
  open: boolean; onOpenChange: (o: boolean) => void;
  listing: { id: string; title: string; property_type: 'HOME' | 'FLAT' | 'SHARED'; broker_preference: 'WITH_BROKER' | 'WITHOUT_BROKER' };
  rooms?: Room[]; initialRoomId?: string | null;
}) {
  const now = useServerNow(30_000);
  const reserve = useReserveVisit();
  const threads = useMyThreads();
  const { openMessages } = useShell();
  const today = todayIST();
  const [step, setStep] = React.useState<Step>('pick');
  const [date, setDate] = React.useState<string>();
  const [slot, setSlot] = React.useState<{ h: number; m: number }>();
  const [roomId, setRoomId] = React.useState<string | undefined>(initialRoomId ?? undefined);
  const [done, setDone] = React.useState<{ at: string; status: string } | null>(null);
  const shared = listing.property_type === 'SHARED';
  const withBroker = listing.broker_preference === 'WITH_BROKER';
  const availableRooms = rooms.filter((r) => r.status === 'AVAILABLE');
  const room = rooms.find((r) => r.id === roomId);

  React.useEffect(() => {
    if (open) { setStep('pick'); setDone(null); setDate(undefined); setSlot(undefined); setRoomId(initialRoomId ?? availableRooms[0]?.id); reserve.reset(); }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // At least 2 hours from now (server clock), never in the past.
  const slotDisabled = (d: string, s: { h: number; m: number }) => istInstant(d, s.h, s.m).getTime() < now + 2 * 3600_000;
  const dayFull = (d: string) => VISIT_SLOTS.every((s) => slotDisabled(d, s));
  const canContinue = !!date && !!slot && (!shared || !!roomId) && !slotDisabled(date, slot);
  const at = date && slot ? istInstant(date, slot.h, slot.m) : null;

  const submit = () => {
    if (!at) return;
    reserve.mutate({ listingId: listing.id, at, roomId: shared ? roomId : null }, {
      onSuccess: (r) => { setDone({ at: r?.reserved_visit_datetime ?? at.toISOString(), status: r?.status ?? '' }); setStep('done'); threads.refetch(); },
    });
  };
  const ownerThread = threads.data?.find((t) => t.listing_id === listing.id);
  const title = step === 'done' ? 'Visit reserved' : step === 'confirm' ? 'Confirm your visit' : 'Reserve a visit';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={title} size="lg" layout="plain">
        {step === 'done' && done && (
          <div className="flex flex-col items-center gap-4 px-6 pb-8 pt-4 text-center">
            <span className="grid h-14 w-14 place-items-center rounded-full bg-primary-soft text-primary"><CalendarCheck className="h-7 w-7" aria-hidden /></span>
            <p className="text-[22px] leading-7">{formatIST(done.at, "EEEE, d MMMM 'at' h:mm a")}</p>
            {withBroker ? (
              <>
                <p className="inline-flex items-center gap-2 rounded-full bg-warn-soft px-4 py-1.5 text-sm text-warn" role="status"><Search className="h-4 w-4" aria-hidden />Finding your agent…</p>
                <p className="max-w-md text-sm text-ink-muted">We're offering your visit to agents who cover this area, one at a time. You'll get a chat as soon as one accepts.</p>
              </>
            ) : (
              <p className="max-w-md text-sm text-ink-muted">Sent to the owner, who hosts visits for this home. They'll confirm the time; you can chat with them now.</p>
            )}
            <p className="flex max-w-md items-start gap-2 text-xs text-ink-muted"><Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />Phone numbers stay private until 4 hours before your visit.</p>
            <div className="flex flex-wrap justify-center gap-3">
              {!withBroker && ownerThread && <Button onClick={() => { onOpenChange(false); openMessages(ownerThread.thread_id); }}>Message owner</Button>}
              <Button asChild variant="secondary"><Link to="/calendar" onClick={() => onOpenChange(false)}>My visits</Link></Button>
            </div>
          </div>
        )}

        {step === 'confirm' && at && (
          <>
            <div className="flex flex-col gap-4 px-6 pb-2 pt-4">
              <dl className="divide-y divide-line rounded-card border border-line">
                {([
                  ['Home', listing.title],
                  ...(room ? [['Room', `${room.name} · ${formatRent(room.rent_monthly)}`]] : []),
                  ['When', formatIST(at, "EEEE, d MMMM 'at' h:mm a")],
                  ['Hosted by', withBroker ? 'A Dwello agent (assigned once one accepts)' : 'The owner'],
                ] as [string, string][]).map(([k, v]) => (
                  <div key={k} className="flex items-start justify-between gap-6 px-4 py-3 text-sm"><dt className="text-ink-muted">{k}</dt><dd className="text-right text-ink">{v}</dd></div>
                ))}
              </dl>
              <ul className="flex flex-col gap-2 text-sm text-ink-muted">
                <li className="flex gap-2"><UserRound className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{withBroker ? 'We offer your visit to local agents one at a time. The one who accepts schedules it with you.' : 'The owner confirms or suggests another time in chat.'}</li>
                <li className="flex gap-2"><Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />Contact details unlock for both of you 4 hours before the visit. You can cancel any time until then.</li>
                <li className="flex gap-2"><Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />No payment is needed to reserve. Dwello never collects money from tenants.</li>
              </ul>
              {reserve.error && <p role="alert" className="text-sm text-danger">{(reserve.error as Error).message}</p>}
            </div>
            <DialogFooter className="border-t-0">
              <Button variant="link" onClick={() => setStep('pick')}><ChevronLeft className="h-4 w-4" aria-hidden />Change</Button>
              <Button size="lg" loading={reserve.isPending} onClick={submit}>Confirm visit</Button>
            </DialogFooter>
          </>
        )}

        {step === 'pick' && (
          <>
            <div className="grid gap-6 px-6 pb-2 pt-4 md:grid-cols-[320px_1fr]">
              <div>
                <h3 className="mb-2 text-sm font-medium">Pick a date</h3>
                <MonthCalendar value={date} onChange={(d) => { setDate(d); setSlot(undefined); }} minDate={today}
                  maxDate={format(addDays(parseISO(today), 59), 'yyyy-MM-dd')} />
              </div>
              <div className="min-w-0">
                <h3 className="mb-2 text-sm font-medium">{date ? `Time on ${format(parseISO(date), 'EEE, d MMM')} (IST)` : 'Pick a time'}</h3>
                {!date ? <p className="text-sm text-ink-muted">Choose a date to see times. Visits run 9:00 AM to 7:00 PM, at least 2 hours from now.</p>
                  : dayFull(date) ? <p className="text-sm text-ink-muted">No times left on this day. Try tomorrow.</p> : (
                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="Visit time">
                      {VISIT_SLOTS.map((s) => {
                        const dis = slotDisabled(date, s);
                        const on = slot?.h === s.h && slot?.m === s.m;
                        return (
                          <button key={`${s.h}:${s.m}`} type="button" role="radio" aria-checked={on} disabled={dis} onClick={() => setSlot(s)}
                            className={cn('min-h-[44px] rounded-input border text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                              dis ? 'cursor-not-allowed border-line text-ink-muted/40 line-through' : on ? 'border-primary bg-primary-soft font-semibold text-primary' : 'border-line hover:border-ink/40')}>
                            {slotLabel(s)}
                          </button>
                        );
                      })}
                    </div>
                  )}
                {shared && (
                  <div className="mt-6">
                    <h3 className="mb-2 text-sm font-medium">Room</h3>
                    {availableRooms.length ? (
                      <RadioCards value={roomId} onValueChange={setRoomId} className="grid gap-2" aria-label="Room">
                        {availableRooms.map((r) => (
                          <RadioCard key={r.id} value={r.id}>
                            <span className="flex justify-between gap-2 text-sm"><span className="font-medium">{r.name}</span><span>{formatRent(r.rent_monthly)}</span></span>
                          </RadioCard>
                        ))}
                      </RadioCards>
                    ) : <p className="text-sm text-ink-muted">No rooms are available right now.</p>}
                  </div>
                )}
              </div>
            </div>
            <DialogFooter className="border-t-0">
              <Button variant="link" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button size="lg" disabled={!canContinue} onClick={() => setStep('confirm')}>Continue</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
