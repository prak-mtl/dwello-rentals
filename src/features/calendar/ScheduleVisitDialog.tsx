import * as React from 'react';
import { toast } from 'sonner';
import { addDays, format } from 'date-fns';
import { cn, formatIST, istInstant, todayIST, toIST } from '@/lib/utils';
import { useServerNow } from '@/lib/serverTime';
import { Button, Dialog, DialogContent, DialogFooter } from '@/components/ui';
import { MiniMonth } from './MiniMonth';
import { useScheduleVisit, type CalendarEvent } from './api';

const SLOTS = Array.from({ length: 21 }, (_, i) => ({ h: 9 + Math.floor(i / 2), m: (i % 2) * 30 })); // 9:00–19:00 IST (validate_visit_slot)

/** BR-011: broker schedules (or reschedules) the visit. Server re-validates the slot. */
export function ScheduleVisitDialog({ event, open, onOpenChange }: { event: CalendarEvent; open: boolean; onOpenChange: (o: boolean) => void }) {
  const now = useServerNow(30_000);
  const today = todayIST();
  const initial = event.scheduled_datetime ? format(toIST(event.scheduled_datetime), 'yyyy-MM-dd') : today;
  const [date, setDate] = React.useState<string>(initial);
  const [slot, setSlot] = React.useState<string | null>(event.scheduled_datetime ? format(toIST(event.scheduled_datetime), 'HH:mm') : null);
  const schedule = useScheduleVisit();
  const isVisit = event.event_type === 'TENANT_VISIT';
  const minLead = (isVisit ? 2 : 1) * 3600_000;
  const maxDate = format(addDays(toIST(now), 60), 'yyyy-MM-dd');

  const slots = SLOTS.map(({ h, m }) => {
    const at = istInstant(date, h, m);
    return { key: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`, at, ok: at.getTime() >= now + minLead };
  });
  const chosen = slots.find((s) => s.key === slot && s.ok);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={!isVisit ? (event.status === 'DRAFT' ? 'Schedule owner meeting' : 'Reschedule owner meeting') : event.status === 'DRAFT' ? 'Schedule visit' : 'Reschedule visit'} size="md">
        <div className="grid gap-6 p-6 sm:grid-cols-[320px_1fr]">
          <div>
            <p className="mb-1 text-sm text-ink-muted">{event.listing_title} · {event.locality}</p>
            {isVisit && event.scheduled_datetime && (
              <p className="mb-3 text-sm text-ink">Requested: <span className="font-medium">{formatIST(event.scheduled_datetime, "EEE d MMM, h:mm a")}</span>.
                <span className="block text-xs text-ink-muted">Confirm it, or pick another slot; the tenant is notified and the unlock time moves with it.</span></p>
            )}
            {!isVisit && <p className="mb-3 text-xs text-ink-muted">Pick a time to meet the owner. They see it on their calendar right away.</p>}
            <MiniMonth value={date} onChange={(d) => { setDate(d); setSlot(null); }} today={today} disablePast maxDate={maxDate} />
          </div>
          <div>
            <p className="mb-2 font-medium">Time (IST)</p>
            <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Time slot">
              {slots.map((s) => (
                <button key={s.key} type="button" role="radio" aria-checked={slot === s.key} disabled={!s.ok} onClick={() => setSlot(s.key)}
                  className={cn('min-h-[44px] rounded-full border text-sm', slot === s.key ? 'border-primary bg-primary-soft text-primary' : 'border-line hover:border-ink/40',
                    !s.ok && 'cursor-not-allowed opacity-40')}>
                  {formatIST(s.at, 'h:mm a')}
                </button>
              ))}
            </div>
            <p className="mt-3 text-xs text-ink-muted">Contact details unlock for both sides 4 hours before the visit.</p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="link" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!chosen} loading={schedule.isPending}
            onClick={() => chosen && schedule.mutate({ eventId: event.event_id, at: chosen.at }, {
              onSuccess: () => { toast.success(`Visit scheduled for ${formatIST(chosen.at)}`); onOpenChange(false); },
            })}>
            {chosen && event.scheduled_datetime && chosen.at.getTime() === new Date(event.scheduled_datetime).getTime()
              ? (event.status === 'DRAFT' ? 'Confirm this time' : 'Keep this time') : event.status === 'DRAFT' ? (isVisit && event.scheduled_datetime ? 'Propose this time' : 'Schedule') : 'Save new time'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
