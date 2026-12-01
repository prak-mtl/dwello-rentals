import * as React from 'react';
import { Link } from 'react-router-dom';
import { ImageOff } from 'lucide-react';
import { cn, formatRent, listingMeta } from '@/lib/utils';
import { mediaUrl, type MediaSize } from '@/lib/media';
import { StatusPill } from '@/components/ui';
import { FavouriteButton } from '@/features/favourites/FavouriteButton';

export type CardListing = {
  id: string | null;
  title?: string | null;
  display_type?: string | null;
  rent_monthly?: number | null;
  bhk?: number | null;
  area_sqft?: number | null;
  furnishing?: 'FULLY' | 'SEMI' | 'UNFURNISHED' | null;
  property_type?: 'HOME' | 'FLAT' | 'SHARED' | null;
  status?: 'DRAFT' | 'PUBLISHED' | 'RENTED' | 'INACTIVE' | null;
  locality?: string | null;
  city?: string | null;
  cover_path?: string | null;
};

/** Fixed-aspect cover (NFR-03: lazy, resized variant, no layout shift). */
function Cover({ path, alt, className, size = 'card' }: { path?: string | null; alt: string; className?: string; size?: MediaSize }) {
  const [failed, setFailed] = React.useState(false);
  const [loaded, setLoaded] = React.useState(false);
  const src = mediaUrl(path, size);
  return (
    <div className={cn('relative overflow-hidden bg-surface-band', className)}>
      {src && !failed ? (
        <img src={src} alt={alt} loading="lazy" decoding="async" onError={() => setFailed(true)} onLoad={() => setLoaded(true)}
          className={cn('absolute inset-0 h-full w-full object-cover transition-[transform,opacity] duration-300 group-hover:scale-[1.03]',
            loaded ? 'opacity-100' : 'opacity-0')} />
      ) : (
        <div className="absolute inset-0 grid place-items-center text-ink-muted"><ImageOff className="h-6 w-6" aria-hidden /></div>
      )}
    </div>
  );
}

type Variant = 'grid' | 'horizontal' | 'compact';

/**
 * S14 listing card variants:
 * - grid: S01 browse grid (image, title + heart, price, meta)
 * - horizontal: S03 favourites drawer (image left, status pill under the meta)
 * - compact: small thumbnail row (map list, chat listing chip)
 */
export function ListingCard({ listing, variant = 'grid', pill, actions, className }: {
  listing: CardListing; variant?: Variant; pill?: React.ReactNode; actions?: React.ReactNode; className?: string;
}) {
  const unavailable = listing.status === 'RENTED' || listing.status === 'INACTIVE';
  const heading = listing.display_type || listing.title || 'Home';
  const meta = listingMeta(listing);
  const alt = listing.title ? `${listing.title}: ${heading}` : heading;
  const href = `/listing/${listing.id}`;
  const statusPill = pill ?? (unavailable ? <StatusPill tone="neutral" size="md">No longer available</StatusPill> : null);
  const heart = actions ?? (listing.id ? <FavouriteButton listingId={listing.id} label={listing.title ?? heading} className="-mr-2.5 -mt-2.5 shrink-0" /> : null);
  const srLabel = `${heading}${listing.title ? `, ${listing.title}` : ''}, ${formatRent(listing.rent_monthly)}${meta ? `, ${meta}` : ''}`;

  if (variant === 'horizontal' || variant === 'compact') {
    const compact = variant === 'compact';
    return (
      <article className={cn('group relative flex gap-4 rounded-card p-2', className)}>
        <Link to={href} aria-label={srLabel} className="shrink-0 rounded-[10px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
          <Cover path={listing.cover_path} alt={alt} size="thumb"
            className={cn('rounded-[10px]', compact ? 'h-[96px] w-[110px]' : 'h-[130px] w-[145px]', unavailable && 'opacity-70')} />
        </Link>
        <div className={cn('flex min-w-0 flex-1 flex-col', !compact && 'pr-10')}>
          <Link to={href} tabIndex={-1} aria-hidden className="min-w-0 pt-0.5">
            <h3 className="text-[18px] font-normal leading-6 text-ink">{heading}</h3>
          </Link>
          {!compact && heart && <div className="absolute right-1 top-1">{heart}</div>}
          <p className="text-[15px] leading-5 text-ink">{formatRent(listing.rent_monthly)}</p>
          {meta && <p className={cn('truncate text-xs text-ink/80', compact ? 'mt-1.5' : 'mt-3')}>{meta}</p>}
          {!compact && statusPill && <div className="mt-auto pt-2">{statusPill}</div>}
        </div>
      </article>
    );
  }

  return (
    <article className={cn('group relative flex flex-col', className)}>
      <Link to={href} aria-label={srLabel}
        className="rounded-img focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2">
        <Cover path={listing.cover_path} alt={alt} className={cn('aspect-[29/20] w-full rounded-img', unavailable && 'opacity-60')} />
      </Link>
      <div className="mt-2 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Link to={href} tabIndex={-1} aria-hidden>
            <h3 className="text-[18px] font-normal leading-[22px] text-ink">{heading}</h3>
          </Link>
          <p className="mt-0.5 text-[15px] leading-5 text-ink">{formatRent(listing.rent_monthly)}</p>
          {meta && <p className="mt-1.5 truncate text-xs text-ink/80">{meta}</p>}
          {statusPill && <div className="mt-2">{statusPill}</div>}
        </div>
        {heart}
      </div>
    </article>
  );
}

export function ListingCardSkeleton() {
  return (
    <div className="flex flex-col gap-2" aria-hidden>
      <div className="aspect-[29/20] w-full animate-pulse rounded-img bg-surface-band" />
      <div className="h-5 w-2/3 animate-pulse rounded bg-surface-band" />
      <div className="h-4 w-1/3 animate-pulse rounded bg-surface-band" />
      <div className="h-3 w-1/2 animate-pulse rounded bg-surface-band" />
    </div>
  );
}
