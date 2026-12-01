import * as React from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import * as D from '@radix-ui/react-dialog';
import { ChevronLeft, ChevronRight, Maximize2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { mediaUrl } from '@/lib/media';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { Mailbox } from '@/components/illustrations';
import { useListing, type Media, type Room } from './api';

type TourSection = { key: string; name: string; scope: 'PROPERTY' | 'AREA'; items: Media[] };

/**
 * Groups listing_media into tour sections: property media by room (shared flats) or by the
 * creator's section label ("Bedroom", "Kitchen", …) in sort order, then one "Area" section
 * for scope = AREA. Property and area media never mix.
 */
export function buildTourSections(media: Media[], rooms: Room[]): TourSection[] {
  const roomName = new Map(rooms.map((r) => [r.id, r.name]));
  const sorted = [...media].sort((a, b) => a.sort_order - b.sort_order);
  const sections = new Map<string, TourSection>();
  for (const m of sorted.filter((x) => x.scope === 'PROPERTY')) {
    const name = (m.room_id && roomName.get(m.room_id)) || m.section || 'Photos';
    const key = `p:${name.toLowerCase()}`;
    if (!sections.has(key)) sections.set(key, { key, name, scope: 'PROPERTY', items: [] });
    sections.get(key)!.items.push(m);
  }
  const area = sorted.filter((x) => x.scope === 'AREA');
  const out = [...sections.values()];
  if (area.length) out.push({ key: 'area', name: 'Area', scope: 'AREA', items: area });
  return out;
}

const slug = (k: string) => `tour-${k.replace(/[^a-z0-9]+/gi, '-')}`;

/** S13 photo tour: rail stays visible; section title left, 1 large + 2 small grid right; Area last. */
export function PhotoTourPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const q = useListing(id);
  const [index, setIndex] = React.useState<number | null>(null);

  const sections = React.useMemo(() => (q.data ? buildTourSections(q.data.media, q.data.rooms) : []), [q.data]);
  const flat = React.useMemo(() => sections.flatMap((s) => s.items.map((m) => ({ m, section: s.name }))), [sections]);

  // Arriving from a gallery tile: scroll that photo into view.
  const focusId = (location.state as { focus?: string } | null)?.focus;
  React.useEffect(() => {
    if (!focusId || !flat.length) return;
    requestAnimationFrame(() => document.getElementById(`m-${focusId}`)?.scrollIntoView({ block: 'center' }));
  }, [focusId, flat.length]);

  const close = () => (location.key !== 'default' ? navigate(-1) : navigate(`/listing/${id}`));

  if (q.isLoading) {
    return <div className="px-4 py-8 sm:px-6"><Skeleton className="h-7 w-40" /><div className="mt-10 grid gap-8 lg:grid-cols-[1fr_2fr]"><Skeleton className="h-6 w-28" /><Skeleton className="aspect-[2/1]" /></div></div>;
  }
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} className="min-h-[60vh]" />;
  if (!q.data) return <EmptyState className="min-h-[60vh]" illustration={<Mailbox />} title="This home isn't available" />;
  const { listing } = q.data;

  return (
    <div className="min-h-screen bg-white">
      <header className="sticky top-0 z-20 flex h-[72px] items-center justify-between bg-white/95 px-4 backdrop-blur sm:px-6">
        <div className="min-w-0">
          <h1 className="text-[20px] font-medium leading-7 text-ink">Photo Tour</h1>
          <p className="truncate text-xs text-ink-muted">{listing.title} · {listing.locality}, {listing.city}</p>
        </div>
        <button type="button" onClick={close} aria-label="Close photo tour"
          className="grid h-11 w-11 place-items-center rounded-full text-ink hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
          <X className="h-6 w-6" strokeWidth={1.5} aria-hidden />
        </button>
      </header>

      {sections.length > 1 && (
        <nav aria-label="Tour sections" className="flex gap-2 overflow-x-auto px-4 pb-2 [scrollbar-width:none] sm:px-6">
          {sections.map((s) => (
            <a key={s.key} href={`#${slug(s.key)}`}
              className="shrink-0 rounded-full border border-line px-3 py-1.5 text-sm text-ink hover:border-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
              {s.name}<span className="ml-1 text-ink-muted">{s.items.length}</span>
            </a>
          ))}
        </nav>
      )}

      {/* S13: section title in the left third, photos in the right two thirds, side by side (not pushed to the
          far edge on wide screens); capped so very wide windows don't stretch the photos. */}
      <main className="max-w-[1440px] px-4 pb-16 sm:px-6 lg:pr-16">
        {sections.length === 0 && <EmptyState illustration={<Mailbox />} title="No photos yet" body="The creator hasn't added photos for this home." />}
        {sections.map((s) => {
          const offset = flat.findIndex((f) => f.m.id === s.items[0].id);
          return (
            <section key={s.key} id={slug(s.key)} aria-labelledby={`${slug(s.key)}-h`}
              className="grid scroll-mt-20 gap-4 py-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] lg:gap-10">
              <div className="lg:sticky lg:top-24 lg:self-start">
                <h2 id={`${slug(s.key)}-h`} className="text-[20px] font-medium leading-7 text-ink">{s.name}</h2>
                {s.scope === 'AREA' && <p className="mt-1 max-w-[280px] text-sm text-ink-muted">The neighbourhood around {listing.locality}, filmed and photographed on the creator's visit.</p>}
              </div>
              <div className="grid grid-cols-2 gap-3 sm:gap-[18px]">
                {s.items.map((m, i) => (
                  <MediaTile key={m.id} m={m} large={i % 3 === 0} label={`${s.name}, ${i + 1} of ${s.items.length}`}
                    onOpen={() => setIndex(offset + i)} />
                ))}
              </div>
            </section>
          );
        })}
      </main>

      <Lightbox items={flat} index={index} onIndex={setIndex} title={listing.title} />
    </div>
  );
}

function MediaTile({ m, large, label, onOpen }: { m: Media; large: boolean; label: string; onOpen: () => void }) {
  const box = cn('relative overflow-hidden rounded-[16px] bg-[#D9D9D9]', large ? 'col-span-2 aspect-[711/370]' : 'aspect-[355/340]');
  if (m.media_type === 'VIDEO') {
    return (
      <div id={`m-${m.id}`} className={cn(box, 'group')}>
        {/* NFR-03: metadata only until played; poster frame avoids a blank tile. Plays inline with controls. */}
        <video controls preload="metadata" playsInline poster={mediaUrl(m.poster_path, large ? 'detail' : 'card')}
          className="absolute inset-0 h-full w-full bg-black object-cover" aria-label={`Video: ${label}`}>
          <source src={mediaUrl(m.storage_path, 'full')} />
        </video>
        <button type="button" onClick={onOpen} aria-label={`Open ${label} full screen`}
          className="absolute right-3 top-3 grid h-9 w-9 place-items-center rounded-full bg-black/50 text-white opacity-0 transition-opacity hover:bg-black/70 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white group-hover:opacity-100">
          <Maximize2 className="h-4 w-4" aria-hidden />
        </button>
      </div>
    );
  }
  return (
    <button id={`m-${m.id}`} type="button" onClick={onOpen} aria-label={`Open photo: ${label}`}
      className={cn(box, 'group block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2')}>
      <img src={mediaUrl(m.storage_path, large ? 'detail' : 'card')} alt="" loading="lazy" decoding="async"
        className="absolute inset-0 h-full w-full object-cover transition-[filter] duration-200 group-hover:brightness-95" />
    </button>
  );
}

/** Full-screen viewer: ←/→ keys, swipe, Esc; videos play with controls. Full-size media only here (NFR-03). */
function Lightbox({ items, index, onIndex, title }: {
  items: { m: Media; section: string }[]; index: number | null; onIndex: (i: number | null) => void; title: string;
}) {
  const open = index != null;
  const cur = open ? items[index] : undefined;
  const go = React.useCallback((d: 1 | -1) => {
    if (index == null || !items.length) return;
    onIndex((index + d + items.length) % items.length);
  }, [index, items.length, onIndex]);
  const touch = React.useRef<{ x: number; y: number } | null>(null);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, go]);

  const next = index != null && items.length > 1 ? items[(index + 1) % items.length] : undefined;
  const navBtn = 'absolute top-1/2 z-10 grid h-12 w-12 -translate-y-1/2 place-items-center rounded-full bg-white/10 text-white hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white';

  return (
    <D.Root open={open} onOpenChange={(o) => !o && onIndex(null)}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-[60] bg-black/95 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <D.Content className="fixed inset-0 z-[60] flex flex-col text-white focus:outline-none"
          onPointerDown={(e) => { if (e.pointerType !== 'mouse') touch.current = { x: e.clientX, y: e.clientY }; }}
          onPointerUp={(e) => {
            const t = touch.current; touch.current = null;
            if (!t) return;
            const dx = e.clientX - t.x, dy = e.clientY - t.y;
            if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
          }}>
          <div className="flex h-16 shrink-0 items-center justify-between px-4 sm:px-6">
            <D.Close className="inline-flex h-11 items-center gap-2 rounded-full px-3 text-sm hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white">
              <X className="h-5 w-5" aria-hidden />Close
            </D.Close>
            <p className="text-sm tabular-nums" aria-live="polite">{index != null ? `${index + 1} / ${items.length}` : ''}</p>
            <span className="w-[88px]" />
          </div>
          <D.Title className="sr-only">{title} photo tour</D.Title>
          <D.Description className="sr-only">Use the left and right arrow keys or swipe to move between photos.</D.Description>
          <div className="relative flex min-h-0 flex-1 items-center justify-center px-4 sm:px-20">
            {items.length > 1 && <button type="button" onClick={() => go(-1)} aria-label="Previous" className={cn(navBtn, 'left-3 sm:left-6')}><ChevronLeft className="h-6 w-6" aria-hidden /></button>}
            {cur && (cur.m.media_type === 'VIDEO' ? (
              <video key={cur.m.id} controls playsInline preload="metadata" poster={mediaUrl(cur.m.poster_path, 'full')}
                className="max-h-full max-w-full rounded-lg bg-black" aria-label={`Video: ${cur.section}`}>
                <source src={mediaUrl(cur.m.storage_path, 'full')} />
              </video>
            ) : (
              <img key={cur.m.id} src={mediaUrl(cur.m.storage_path, 'full')} alt={`${title}: ${cur.section}`}
                className="max-h-full max-w-full select-none rounded-lg object-contain" draggable={false} />
            ))}
            {items.length > 1 && <button type="button" onClick={() => go(1)} aria-label="Next" className={cn(navBtn, 'right-3 sm:right-6')}><ChevronRight className="h-6 w-6" aria-hidden /></button>}
            {/* Warm the next image so arrowing feels instant. */}
            {next?.m.media_type === 'PHOTO' && <link rel="preload" as="image" href={mediaUrl(next.m.storage_path, 'full')} />}
          </div>
          <p className="shrink-0 px-4 pb-6 pt-3 text-center text-sm text-white/80">{cur?.section}</p>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
