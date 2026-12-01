import { Link } from 'react-router-dom';
import { Images } from 'lucide-react';
import { cn } from '@/lib/utils';
import { mediaUrl } from '@/lib/media';
import type { Media } from '../api';

/**
 * S11 gallery: 1 large + 2 stacked + 1 tall, with "Show all photos" on the tall tile.
 * Every tile opens the photo tour. Fixed heights (no layout shift); the first image loads eagerly.
 */
export function Gallery({ listingId, photos, title, total }: { listingId: string; photos: Media[]; title: string; total: number }) {
  const href = `/listing/${listingId}/photos`;
  const tile = (m: Media | undefined, cls: string, i: number) => (
    <Link to={href} state={m ? { focus: m.id } : undefined} aria-label={m ? `Open photo tour at ${m.section}` : 'Open photo tour'}
      className={cn('group relative block overflow-hidden bg-surface-band focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary', cls)}>
      {m && (
        <img src={mediaUrl(m.storage_path, i === 0 ? 'detail' : 'card')} alt={`${title}: ${m.section}`}
          loading={i === 0 ? 'eager' : 'lazy'} decoding="async"
          className="absolute inset-0 h-full w-full object-cover transition-[filter] duration-200 group-hover:brightness-90" />
      )}
    </Link>
  );
  return (
    <div className="relative mt-4">
      <div className="grid h-[260px] grid-cols-1 gap-2 overflow-hidden rounded-img sm:h-[340px] sm:grid-cols-[1fr_1.33fr_1fr] sm:grid-rows-2 lg:h-[400px]">
        {tile(photos[0], 'sm:row-span-2', 0)}
        {tile(photos[1], 'hidden sm:block', 1)}
        {tile(photos[3], 'hidden sm:block sm:col-start-3 sm:row-span-2 sm:row-start-1', 3)}
        {tile(photos[2], 'hidden sm:block sm:col-start-2 sm:row-start-2', 2)}
      </div>
      <Link to={href}
        className="absolute bottom-4 right-4 inline-flex h-10 items-center gap-2 rounded-full border border-ink bg-white px-4 text-sm text-ink shadow-card hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2">
        <Images className="h-4 w-4 sm:hidden" aria-hidden />Show all photos<span className="sr-only"> ({total})</span>
      </Link>
    </div>
  );
}
