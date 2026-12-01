import * as React from 'react';
import * as T from '@radix-ui/react-tabs';
import { cn, formatNumber } from '@/lib/utils';
import { mediaUrl } from '@/lib/media';
import { Button, Dialog, DialogContent } from '@/components/ui';
import type { Media, Room } from './api';

const inr = (n: number | null | undefined) => (n == null ? '—' : `₹${formatNumber(n)}`);

/** Photos for a room: its own media first; if the creator didn't tag any, fall back to property photos. */
export function roomPhotos(media: Media[], roomId: string | undefined) {
  const own = media.filter((m) => m.media_type === 'PHOTO' && m.room_id === roomId);
  const rest = media.filter((m) => m.media_type === 'PHOTO' && m.scope === 'PROPERTY' && !m.room_id);
  return [...own, ...rest].slice(0, 3);
}

/**
 * S05 "Choose your room": room tabs on the left; photos, price-breakdown chips and amenity chips on the right;
 * Cancel / Select. Selecting applies the room to the page (price card updates).
 */
export function ChooseRoomModal({ open, onOpenChange, rooms, media, value, onSelect }: {
  open: boolean; onOpenChange: (o: boolean) => void; rooms: Room[]; media: Media[];
  value?: string | null; onSelect: (roomId: string) => void;
}) {
  const firstAvailable = rooms.find((r) => r.status === 'AVAILABLE')?.id ?? rooms[0]?.id;
  const [active, setActive] = React.useState<string | undefined>(value ?? firstAvailable);
  React.useEffect(() => { if (open) setActive(value ?? firstAvailable); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const room = rooms.find((r) => r.id === active);
  const occupied = room?.status !== 'AVAILABLE';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Choose your room" size="xl" layout="plain" className="sm:max-w-[1014px]">
        <T.Root value={active} onValueChange={setActive} orientation="vertical" className="grid md:grid-cols-[215px_1fr]">
          <T.List aria-label="Rooms" className="flex gap-1 overflow-x-auto px-4 pt-4 md:flex-col md:gap-0 md:px-0">
            {rooms.map((r) => (
              <T.Trigger key={r.id} value={r.id}
                className={cn('flex min-h-[44px] shrink-0 flex-col justify-center rounded-lg px-4 text-left text-[18px] leading-6 text-ink transition-colors md:min-h-[44px] md:rounded-none md:pl-6',
                  'hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary',
                  'data-[state=active]:bg-[#F2F2F2] md:my-1')}>
                {r.name}
                {r.status !== 'AVAILABLE' && <span className="text-xs text-ink-muted">Occupied</span>}
              </T.Trigger>
            ))}
          </T.List>
          {rooms.map((r) => (
            <T.Content key={r.id} value={r.id} className="flex flex-col gap-6 px-6 pb-2 pt-4 focus-visible:outline-none data-[state=inactive]:hidden">
              <div className="grid grid-cols-3 gap-4">
                {roomPhotos(media, r.id).map((p) => (
                  <div key={p.id} className="relative aspect-[241/200] overflow-hidden rounded-card bg-surface-band">
                    <img src={mediaUrl(p.storage_path, 'card')} alt={`${r.name}: ${p.section}`} loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover" />
                  </div>
                ))}
              </div>
              <div>
                <h3 className="mb-3 text-[18px] leading-6 text-ink">Price breakdown</h3>
                <ul className="flex flex-wrap gap-4">
                  {[
                    [`${inr(r.rent_monthly)}/month`, 'Rent'],
                    [r.security_deposit ? `${inr(r.security_deposit)} refundable` : 'None', 'Security amount'],
                    [r.one_time_charge ? `${inr(r.one_time_charge)} one time` : 'None', 'One-time charge'],
                  ].map(([v, k]) => (
                    <li key={k} className="rounded-lg bg-[#F2F2F2] px-4 py-2">
                      <span className="block text-[18px] font-medium leading-6 text-ink">{v}</span>
                      <span className="block text-sm text-ink-muted">{k}</span>
                    </li>
                  ))}
                </ul>
              </div>
              {r.amenities.length > 0 && (
                <div>
                  <h3 className="mb-3 text-[18px] leading-6 text-ink">Amenities included</h3>
                  <ul className="flex flex-wrap gap-3">
                    {r.amenities.map((a) => <li key={a} className="rounded-full border border-[#BDBDBD] bg-[#F7F7F7] px-4 py-1.5 text-body text-ink">{a}</li>)}
                  </ul>
                </div>
              )}
            </T.Content>
          ))}
        </T.Root>
        <div className="flex items-center justify-end gap-6 px-6 pb-6 pt-6">
          {occupied && room && <p className="mr-auto text-sm text-ink-muted">{room.name} is occupied right now.</p>}
          <button type="button" onClick={() => onOpenChange(false)}
            className="text-body font-medium text-ink underline underline-offset-4 hover:text-primary focus-visible:rounded focus-visible:ring-2 focus-visible:ring-primary">Cancel</button>
          <Button size="lg" className="h-[52px] px-6" disabled={!room || occupied}
            onClick={() => { if (room) { onSelect(room.id); onOpenChange(false); } }}>Select</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
