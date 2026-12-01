import * as React from 'react';
import * as RadioGroup from '@radix-ui/react-radio-group';
import { cn, formatNumber } from '@/lib/utils';
import { ChooseRoomModal } from '../ChooseRoomModal';
import type { Media, Room } from '../api';

/** S12 "Choose your room": radio cards (selecting updates the price card) + "View details" → S05 modal. */
export function RoomPicker({ rooms, media, value, onChange }: {
  rooms: Room[]; media: Media[]; value: string | null; onChange: (id: string) => void;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <section aria-labelledby="choose-room" className="py-6">
      <div className="mb-4 flex max-w-[560px] items-center justify-between gap-4">
        <h2 id="choose-room" className="text-[18px] font-medium leading-6 text-ink">Choose your room</h2>
        <button type="button" onClick={() => setOpen(true)}
          className="text-sm font-medium text-ink underline underline-offset-2 hover:text-primary focus-visible:rounded focus-visible:ring-2 focus-visible:ring-primary">
          View details
        </button>
      </div>
      <RadioGroup.Root value={value ?? undefined} onValueChange={onChange} aria-labelledby="choose-room"
        className="flex flex-wrap gap-3">
        {rooms.map((r) => {
          const occupied = r.status !== 'AVAILABLE';
          return (
            <RadioGroup.Item key={r.id} value={r.id} disabled={occupied}
              className={cn('group flex min-h-[80px] w-[calc(50%-6px)] items-start gap-3 rounded-card border border-ink/80 bg-white px-4 py-3.5 text-left transition-colors sm:w-[calc((100%-24px)/3)] sm:max-w-[215px]',
                'hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
                'data-[state=checked]:border-primary data-[state=checked]:bg-primary-soft',
                'data-[disabled]:cursor-not-allowed data-[disabled]:border-line data-[disabled]:opacity-60')}>
              <span aria-hidden className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border-2 border-ink bg-white">
                <RadioGroup.Indicator className="h-2.5 w-2.5 rounded-full bg-ink" />
              </span>
              <span className="min-w-0">
                <span className="block text-[15px] leading-5 text-ink">{r.name}</span>
                <span className="mt-1 block text-sm text-ink-muted">{occupied ? 'Occupied' : `₹${formatNumber(r.rent_monthly)}/month`}</span>
              </span>
            </RadioGroup.Item>
          );
        })}
      </RadioGroup.Root>
      <ChooseRoomModal open={open} onOpenChange={setOpen} rooms={rooms} media={media} value={value} onSelect={onChange} />
    </section>
  );
}
