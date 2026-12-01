import * as React from 'react';
import { Archive, ArchiveRestore, ChevronRight, Heart, MoreHorizontal, X } from 'lucide-react';
import * as D from '@radix-ui/react-dialog';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { Button, Dialog, DrawerContent, EmptyState, ErrorState, Menu, MenuContent, MenuItem, MenuTrigger, Skeleton, StatusPill } from '@/components/ui';
import { Mailbox } from '@/components/illustrations';
import { useAuth } from '@/features/auth/AuthProvider';
import { useAuthModal } from '@/features/auth/AuthModal';
import { useMyCalendar } from '@/features/calendar/api';
import { ListingCard } from '@/features/listings/ListingCard';
import { useMyReservations } from '@/features/reservations/api';
import { favouritePill, useFavourites, useRemoveFavouriteWithUndo, useSetFavouriteArchived, type FavouritePill, type FavouriteRow } from './api';

/** S03 favourites drawer: horizontal cards with derived status pills and a collapsible Archived group. */
export function FavouritesDrawer({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} modal={false}>
      <DrawerContent title="Favourites" className="md:w-[540px]" onInteractOutside={(e) => e.preventDefault()}>
        <div className="flex items-center justify-between px-4 pb-2 pt-5 sm:px-4">
          <h2 className="text-[20px] font-medium leading-7 text-ink">Favourites</h2>
          <D.Close aria-label="Close favourites" className="grid h-11 w-11 place-items-center rounded-full text-ink hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
            <X className="h-5 w-5" strokeWidth={1.5} aria-hidden />
          </D.Close>
        </div>
        <div className="flex-1 overflow-y-auto px-2 pb-6">{open && <FavouritesBody />}</div>
      </DrawerContent>
    </Dialog>
  );
}

const PILL: Record<Exclude<FavouritePill, null>, { tone: 'success' | 'info' | 'neutral'; label: string }> = {
  CONTACTED: { tone: 'success', label: 'Contacted' },
  VISIT_SCHEDULED: { tone: 'info', label: 'Visit Scheduled' },
  NO_LONGER_AVAILABLE: { tone: 'neutral', label: 'No longer available' },
};

function FavouritesBody() {
  const { session } = useAuth();
  const { open } = useAuthModal();
  const favs = useFavourites();
  const reservations = useMyReservations();
  const calendar = useMyCalendar();
  const [showArchived, setShowArchived] = React.useState(false);

  if (!session) {
    return <EmptyState illustration={<Mailbox />} title="Save homes you love" body="Log in to keep a list of homes and see their status."
      action={<Button onClick={() => open('Log in to see your favourites.')}>Log in</Button>} />;
  }
  if (favs.isLoading) return <div className="flex flex-col gap-4 p-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-[130px]" />)}</div>;
  if (favs.isError) return <ErrorState error={favs.error} onRetry={() => favs.refetch()} />;
  const rows = favs.data ?? [];
  if (!rows.length) {
    return <EmptyState illustration={<Mailbox />} title="No favourites yet" body="Tap the heart on any home to save it here." />;
  }

  const pillFor = (f: FavouriteRow) => {
    const p = favouritePill(f.listing, reservations.data ?? [], calendar.data ?? [], f.listing_id);
    return p ? <StatusPill tone={PILL[p].tone} size="md">{PILL[p].label}</StatusPill> : null;
  };
  const active = rows.filter((r) => !r.archived);
  const archived = rows.filter((r) => r.archived);

  return (
    <div className="flex flex-col">
      <ul aria-label="Favourites" className="flex flex-col gap-1">
        {active.map((f) => <FavItem key={f.listing_id} f={f} pill={pillFor(f)} />)}
      </ul>
      {!active.length && <p className="px-2 py-6 text-center text-sm text-ink-muted">Everything is archived.</p>}
      {archived.length > 0 && (
        <div className="mt-2">
          <button type="button" onClick={() => setShowArchived((s) => !s)} aria-expanded={showArchived} aria-controls="fav-archived"
            className="flex min-h-[44px] items-center gap-1.5 rounded-lg px-2 text-[13px] text-ink hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
            <ChevronRight className={cn('h-4 w-4 transition-transform', showArchived && 'rotate-90')} aria-hidden />
            Archived<span className="text-ink-muted">({archived.length})</span>
          </button>
          {showArchived && (
            <ul id="fav-archived" aria-label="Archived favourites" className="flex flex-col gap-1">
              {archived.map((f) => <FavItem key={f.listing_id} f={f} pill={pillFor(f)} />)}
            </ul>
          )}
        </div>
      )}
      <p className="mt-6 px-2 text-xs text-ink-muted">Tip: swipe a home left, or use ⋯, to archive it.</p>
    </div>
  );
}

const SWIPE_ARCHIVE_PX = 88;

function FavItem({ f, pill }: { f: FavouriteRow; pill: React.ReactNode }) {
  const setArchived = useSetFavouriteArchived();
  const removeWithUndo = useRemoveFavouriteWithUndo();
  const l = f.listing;
  const name = l?.title ?? 'this home';
  const [dx, setDx] = React.useState(0);
  const start = React.useRef<{ x: number; y: number; id: number } | null>(null);
  const swiped = React.useRef(false);

  const archive = (to: boolean) => setArchived.mutate({ listingId: f.listing_id, archived: to }, {
    onSuccess: () => toast(to ? `Archived ${name}` : `Moved ${name} out of the archive`, {
      action: { label: 'Undo', onClick: () => setArchived.mutate({ listingId: f.listing_id, archived: !to }) },
    }),
  });
  const remove = () => removeWithUndo(f, name);

  // Touch swipe-left to archive (mouse users use the ⋯ menu).
  const onPointerDown = (e: React.PointerEvent) => { swiped.current = false; if (e.pointerType !== 'mouse') start.current = { x: e.clientX, y: e.clientY, id: e.pointerId }; };
  const onPointerMove = (e: React.PointerEvent) => {
    const s = start.current; if (!s || s.id !== e.pointerId) return;
    const mx = e.clientX - s.x, my = e.clientY - s.y;
    if (Math.abs(my) > Math.abs(mx) && Math.abs(dx) < 8) { start.current = null; setDx(0); return; } // vertical scroll wins
    if (Math.abs(mx) > 8) swiped.current = true;
    setDx(Math.max(-140, Math.min(0, mx)));
  };
  const onPointerEnd = () => { if (dx <= -SWIPE_ARCHIVE_PX) archive(!f.archived); start.current = null; setDx(0); };

  const actions = (
    <div className="flex shrink-0 flex-col items-center">
      <button type="button" onClick={remove} aria-label={`Remove ${name} from favourites`}
        className="grid h-11 w-11 place-items-center rounded-full hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
        <Heart className="h-6 w-6 fill-[#FFD9D9] text-[#E5484D]" strokeWidth={1.5} aria-hidden />
      </button>
      <Menu>
        <MenuTrigger aria-label={`More options for ${name}`}
          className="grid h-9 w-11 place-items-center rounded-full text-ink-muted hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
          <MoreHorizontal className="h-5 w-5" aria-hidden />
        </MenuTrigger>
        <MenuContent align="end">
          <MenuItem onSelect={() => archive(!f.archived)}>
            {f.archived ? <><ArchiveRestore className="h-4 w-4" aria-hidden />Move out of archive</> : <><Archive className="h-4 w-4" aria-hidden />Archive</>}
          </MenuItem>
          <MenuItem danger onSelect={remove}><Heart className="h-4 w-4" aria-hidden />Remove from favourites</MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );

  return (
    <li className="relative overflow-hidden rounded-card">
      {dx !== 0 && (
        <div aria-hidden className={cn('absolute inset-0 flex items-center justify-end rounded-card px-6 text-sm font-medium text-white transition-colors',
          dx <= -SWIPE_ARCHIVE_PX ? 'bg-ink' : 'bg-neutral')}>
          <Archive className="mr-2 h-4 w-4" />{f.archived ? 'Unarchive' : 'Archive'}
        </div>
      )}
      <div className="relative rounded-card bg-white touch-pan-y" style={{ transform: dx ? `translateX(${dx}px)` : undefined, transition: dx ? 'none' : 'transform .2s' }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerEnd} onPointerCancel={onPointerEnd}
        // A swipe must not also open the listing.
        onClickCapture={(e) => { if (swiped.current) { e.preventDefault(); e.stopPropagation(); swiped.current = false; } }}>
        <ListingCard variant="horizontal" pill={pill} actions={actions}
          listing={{ ...l, id: f.listing_id, cover_path: f.cover_path }} />
      </div>
    </li>
  );
}
