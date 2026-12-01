import * as React from 'react';
import { Link } from 'react-router-dom';
import { ExternalLink } from 'lucide-react';
import { ErrorState, Skeleton } from '@/components/ui';
import { formatNumber, PROPERTY_TYPE_LABEL } from '@/lib/utils';
import { ListingCard } from '@/features/listings/ListingCard';
import { AmenitiesDialog } from '@/features/listings/detail/Sections';
import { useThreadListing } from './api';

const inr = (n: number | null | undefined) => (n == null ? '—' : `₹${formatNumber(n)}`);

/** S09: listing panel inside the chat drawer. Payment Details are display-only listing facts (conflict #7). */
export function ThreadDetailsPanel({ listingId, cover }: { listingId: string; cover?: string | null }) {
  const { data: l, isLoading, error, refetch } = useThreadListing(listingId);
  const [amenities, setAmenities] = React.useState(false);
  if (isLoading) return <div className="space-y-3 p-4"><Skeleton className="aspect-[29/20] w-[276px]" /><Skeleton className="h-64" /></div>;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (!l) return null;
  const rows: [string, React.ReactNode][] = ([
    ['Property type', PROPERTY_TYPE_LABEL[l.property_type]],
    ['Property area', l.area_sqft ? `${formatNumber(l.area_sqft)} sq ft` : null],
    ['Facing', l.facing],
    ['Parking', l.parking],
    ['Floor', l.floor != null ? `${l.floor}${l.total_floors ? ` of ${l.total_floors}` : ''} floor` : null],
    ['Outdoor spaces', l.outdoor_spaces],
  ] as [string, React.ReactNode][]).filter(([, v]) => v);
  const am = [...l.building_amenities, ...l.in_unit_amenities];
  if (am.length) rows.push(['Amenities', (
    <span className="flex flex-col items-end gap-0.5">
      <span>{am.slice(0, 7).join(', ')}</span>
      <button type="button" onClick={() => setAmenities(true)} className="font-medium underline underline-offset-2 hover:text-primary focus-visible:rounded focus-visible:ring-2 focus-visible:ring-primary">View All</button>
    </span>
  )]);
  const pay: [string, string][] = [
    ['Token amount', inr(l.booking_token_amount)],
    ['Security amount', inr(l.security_deposit)],
    ['Maintenance', inr(l.maintenance_one_time)],
    ...(l.broker_preference === 'WITH_BROKER' ? [['Broker fee', inr(l.broker_fee_one_time)] as [string, string]] : []),
  ];
  return (
    <div className="flex-1 overflow-y-auto px-4 pb-6">
      <div className="flex items-start justify-between gap-2 pt-2">
        <ListingCard listing={{ ...l, cover_path: cover }} className="w-[276px]" />
        <Link to={`/listing/${l.id}`} aria-label="Open the listing page"
          className="grid h-11 w-11 place-items-center rounded-full text-ink hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
          <ExternalLink className="h-5 w-5" strokeWidth={1.5} aria-hidden />
        </Link>
      </div>
      <h3 className="mb-3 mt-7 text-[18px] leading-6 text-ink">Details</h3>
      <dl className="divide-y divide-line rounded-card border border-line">
        {rows.map(([k, v]) => <div key={k} className="flex items-start justify-between gap-6 px-4 py-3.5 text-[15px]"><dt className="shrink-0 text-ink">{k}</dt><dd className="text-right text-ink">{v}</dd></div>)}
      </dl>
      <h3 className="mb-3 mt-7 text-[18px] leading-6 text-ink">Payment Details</h3>
      <dl className="divide-y divide-line rounded-card border border-line">
        {pay.map(([k, v]) => <div key={k} className="flex justify-between gap-6 px-4 py-3.5 text-[15px]"><dt className="text-ink">{k}</dt><dd className="text-ink">{v}</dd></div>)}
      </dl>
      <p className="mt-2 text-xs text-ink-muted">For reference only. Dwello doesn't collect payments; settle these directly after your visit.</p>
      <AmenitiesDialog listing={l} open={amenities} onOpenChange={setAmenities} />
    </div>
  );
}
