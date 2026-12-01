import * as React from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ChevronLeft, Share } from 'lucide-react';
import { listingMeta } from '@/lib/utils';
import { Button, EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { Mailbox } from '@/components/illustrations';
import { FavouriteButton } from '@/features/favourites/FavouriteButton';
import { useListing } from './api';
import { Gallery } from './detail/Gallery';
import { MobileReserveBar, PriceCard } from './detail/PriceCard';
import { RoomPicker } from './detail/RoomPicker';
import { DetailsAndAmenities, InAGlance, MeetYourAgent, NearbyCarousel, ThingsToKnow, WhereYoullBe } from './detail/Sections';

/**
 * S11 property detail (S12 shared-flat variant). Looks follow the designs; behaviour follows the BRD:
 * conflict #1 (Reserve a visit), #3 (agent card), #4 (Verified on-site), #5 (no review copy),
 * #7 (display-only money facts), #9 (support copy only).
 */
export function ListingDetailPage() {
  const { id } = useParams();
  const q = useListing(id);
  const [sp, setSp] = useSearchParams();
  const [learnMore, setLearnMore] = React.useState<string | null>(null);

  const rooms = q.data?.rooms ?? [];
  // Selected room lives in ?room= so a refresh/share keeps it; default = first available room.
  const roomParam = sp.get('room');
  const room = rooms.find((r) => r.id === roomParam && r.status === 'AVAILABLE') ?? rooms.find((r) => r.status === 'AVAILABLE') ?? null;
  const selectRoom = (rid: string) => setSp((p) => { const n = new URLSearchParams(p); n.set('room', rid); return n; }, { replace: true });

  React.useEffect(() => { if (q.data?.listing) document.title = `${q.data.listing.title} · Dwello`; return () => { document.title = 'Dwello · Rent homes in India'; }; }, [q.data?.listing]);

  if (q.isLoading) return <DetailSkeleton />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} className="min-h-[60vh]" />;
  if (!q.data) {
    return <EmptyState className="min-h-[60vh]" illustration={<Mailbox />} title="This home isn't on Dwello anymore"
      body="It may have been rented out or taken down." action={<Button asChild><Link to="/">Browse homes</Link></Button>} />;
  }
  const { listing, media } = q.data;
  const photos = media.filter((m) => m.media_type === 'PHOTO' && m.scope === 'PROPERTY');
  const shared = listing.property_type === 'SHARED' && rooms.length > 0;

  return (
    <div className="mx-auto max-w-[1160px] px-4 pb-28 pt-4 sm:px-8 md:pt-10 lg:pb-16">
      <Link to="/" className="mb-2 inline-flex min-h-[44px] items-center gap-1 text-sm text-ink-muted hover:text-ink md:hidden">
        <ChevronLeft className="h-4 w-4" aria-hidden />Back
      </Link>
      <h1 className="text-[28px] font-normal leading-9 tracking-[-0.01em] text-ink">{listing.title}</h1>
      <Gallery listingId={listing.id} photos={photos} title={listing.title} total={media.length} />

      <div className="mt-6 flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div>
          <h2 className="text-[22px] font-normal leading-7 text-ink">{listing.display_type}</h2>
          <p className="mt-1 text-sm text-ink">{listingMeta(listing)}</p>
        </div>
        <div className="-mr-2 flex items-center gap-2">
          <ShareButton title={listing.title} />
          <FavouriteButton listingId={listing.id} label={listing.title} withText />
        </div>
      </div>

      <div className="mt-2 grid gap-x-12 lg:grid-cols-[minmax(0,1fr)_410px]">
        <div className="min-w-0">
          {shared && <RoomPicker rooms={rooms} media={media} value={room?.id ?? null} onChange={selectRoom} />}
          <InAGlance listing={listing} />
          <div id="price-card-inline" className="py-4 lg:hidden"><PriceCard listing={listing} room={room} rooms={rooms} /></div>
          <DetailsAndAmenities listing={listing} />
        </div>
        <aside className="hidden lg:block" aria-label="Price">
          <div className="sticky top-6 pt-6"><PriceCard listing={listing} room={room} rooms={rooms} /></div>
        </aside>
      </div>

      <WhereYoullBe listing={listing} onLearnMore={() => setLearnMore('verified')} />
      <MeetYourAgent listing={listing} />
      <ThingsToKnow listing={listing} openKey={learnMore} setOpenKey={setLearnMore} />
      <NearbyCarousel listing={listing} />
      <MobileReserveBar listing={listing} room={room} />
    </div>
  );
}

/** Copies the link on desktop; uses the Web Share sheet on touch devices that support it. */
function ShareButton({ title }: { title: string }) {
  const share = async () => {
    const url = window.location.href;
    const touch = window.matchMedia?.('(pointer: coarse)').matches;
    if (touch && navigator.share) {
      try { await navigator.share({ title: `${title} on Dwello`, url }); } catch { /* dismissed */ }
      return;
    }
    try { await navigator.clipboard.writeText(url); toast.success('Link copied'); }
    catch { toast.error("Couldn't copy the link. Copy it from the address bar."); }
  };
  return (
    <button type="button" onClick={share}
      className="inline-flex min-h-[44px] items-center gap-2 rounded-full px-2 text-sm font-medium text-ink underline underline-offset-2 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
      <Share className="h-[18px] w-[18px]" strokeWidth={1.5} aria-hidden />Share
    </button>
  );
}

function DetailSkeleton() {
  return (
    <div className="mx-auto max-w-[1160px] px-4 pt-10 sm:px-8" aria-busy>
      <Skeleton className="h-9 w-1/3" />
      <Skeleton className="mt-4 h-[260px] w-full sm:h-[400px]" />
      <div className="mt-8 grid gap-12 lg:grid-cols-[1fr_410px]">
        <div className="flex flex-col gap-4"><Skeleton className="h-7 w-1/3" /><Skeleton className="h-40" /><Skeleton className="h-64" /></div>
        <Skeleton className="h-80" />
      </div>
    </div>
  );
}
