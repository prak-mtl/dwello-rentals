import * as React from 'react';
import {
  BadgeCheck, CalendarDays, ChevronLeft, ChevronRight, Clock, Headphones, House, SquareCheck, Ticket,
} from 'lucide-react';
import { cn, formatINR, formatNumber, FURNISHING_LABEL, PROPERTY_TYPE_LABEL } from '@/lib/utils';
import { Avatar, Dialog, DialogContent, Skeleton } from '@/components/ui';
import { ListingPinMap } from '@/components/map/ListingPinMap';
import { ListingCard } from '../ListingCard';
import { highlightsOf, useListingAgent, useNearbyListings, type Listing } from '../api';

export function Section({ title, children, className, divider, action }: {
  title: string; children: React.ReactNode; className?: string; divider?: boolean; action?: React.ReactNode;
}) {
  const id = `sec-${title.toLowerCase().replace(/[^a-z]+/g, '-')}`;
  return (
    <section aria-labelledby={id} className={cn('py-6', divider && 'mt-6 border-t border-line pt-10', className)}>
      <div className="mb-4 flex items-center justify-between gap-4">
        <h2 id={id} className="text-[18px] font-medium leading-6 text-ink">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** S11 "In a glance": creator-written highlights (conflict #5: never guest/review copy). */
export function InAGlance({ listing }: { listing: Listing }) {
  const items = highlightsOf(listing);
  if (!items.length) return null;
  return (
    <Section title="In a glance">
      <ul className="flex flex-col gap-5">
        {items.map((h, i) => (
          <li key={i} className="flex gap-4">
            <SquareCheck className="mt-0.5 h-5 w-5 shrink-0 text-ink-muted" strokeWidth={1.5} aria-hidden />
            <div>
              <p className="text-[15px] font-medium text-ink">{h.title}</p>
              {h.description && <p className="mt-0.5 text-sm text-ink-muted">{h.description}</p>}
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function AmenitiesDialog({ listing, open, onOpenChange }: { listing: Listing; open: boolean; onOpenChange: (o: boolean) => void }) {
  const groups: [string, string[]][] = [['In the home', listing.in_unit_amenities], ['In the building', listing.building_amenities]];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="What this place offers" size="md" layout="plain">
        <div className="flex flex-col gap-6 px-6 pb-8 pt-4">
          {groups.filter(([, items]) => items.length).map(([t, items]) => (
            <div key={t}>
              <h3 className="mb-1 text-[16px] font-medium">{t}</h3>
              <ul className="divide-y divide-line">
                {items.map((a) => <li key={a} className="flex items-center gap-3 py-3.5 text-[15px]"><SquareCheck className="h-5 w-5 text-ink-muted" strokeWidth={1.5} aria-hidden />{a}</li>)}
              </ul>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** S11 "Property details" table + "What this place offers" (2 columns) with the "Show all amenities" modal. */
export function DetailsAndAmenities({ listing }: { listing: Listing }) {
  const [open, setOpen] = React.useState(false);
  const floor = listing.floor != null ? `${listing.floor}${listing.total_floors ? ` of ${listing.total_floors}` : ''} floor` : null;
  const rows: [string, React.ReactNode][] = [
    ['Property type', PROPERTY_TYPE_LABEL[listing.property_type]],
    ['Property area', listing.area_sqft ? `${formatNumber(listing.area_sqft)} sq ft` : null],
    ['Bedrooms', listing.bhk ? `${listing.bhk} BHK` : null],
    ['Furnishing', listing.furnishing ? FURNISHING_LABEL[listing.furnishing] : null],
    ['Facing', listing.facing],
    ['Parking', listing.parking],
    ['Floor', floor],
    ['Outdoor spaces', listing.outdoor_spaces],
  ].filter(([, v]) => v != null && v !== '') as [string, React.ReactNode][];
  if (listing.building_amenities.length) {
    rows.push(['Building Amenities', (
      <span className="flex flex-col items-end gap-0.5">
        <span>{listing.building_amenities.slice(0, 6).join(', ')}</span>
        <button type="button" onClick={() => setOpen(true)} className="font-medium underline underline-offset-2 hover:text-primary focus-visible:rounded focus-visible:ring-2 focus-visible:ring-primary">View All</button>
      </span>
    )]);
  }
  const offers = listing.in_unit_amenities.length ? listing.in_unit_amenities : listing.building_amenities;
  return (
    <>
      <Section title="Property details">
        <dl className="max-w-[600px] divide-y divide-line rounded-card border border-line">
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-start justify-between gap-6 px-4 py-4 text-sm">
              <dt className="shrink-0 text-ink">{k}</dt><dd className="text-right text-ink">{v}</dd>
            </div>
          ))}
        </dl>
      </Section>
      {offers.length > 0 && (
        <Section title="What this place offers">
          <ul className="grid max-w-[420px] grid-cols-2 gap-x-6 gap-y-5 text-sm text-ink">
            {offers.slice(0, 8).map((a) => <li key={a}>{a}</li>)}
          </ul>
          <button type="button" onClick={() => setOpen(true)}
            className="mt-7 inline-flex h-11 items-center rounded-full border border-primary px-5 text-sm text-ink hover:bg-primary-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2">
            Show all amenities
          </button>
        </Section>
      )}
      <AmenitiesDialog listing={listing} open={open} onOpenChange={setOpen} />
    </>
  );
}

const STATE: Record<string, string> = { Bangalore: 'Karnataka', Bengaluru: 'Karnataka', Gurugram: 'Haryana', Delhi: '' };

/** S11 "Where you'll be": Leaflet + OSM pin. Conflict #4: the "verified" line only when verification_flag. */
export function WhereYoullBe({ listing, onLearnMore }: { listing: Listing; onLearnMore: () => void }) {
  const place = [listing.locality, listing.city, STATE[listing.city], 'India'].filter(Boolean).join(', ');
  return (
    <Section title="Where you'll be" divider>
      <p className="-mt-2 mb-4 text-sm text-ink">{place}</p>
      {listing.lat != null && listing.lng != null ? (
        <ListingPinMap lat={listing.lat} lng={listing.lng} label={`${listing.title}, ${listing.locality}`} className="h-[260px] w-full sm:h-[420px]" />
      ) : (
        <div className="grid h-[200px] place-items-center rounded-card bg-surface-band text-sm text-ink-muted">Map location not available</div>
      )}
      <p className="mt-4 text-sm text-ink">
        {listing.verification_flag ? 'This listing’s location was verified on-site by a Dwello content creator. ' : 'The exact address is shared once your visit is confirmed. '}
        {listing.verification_flag && (
          <button type="button" onClick={onLearnMore} className="font-medium underline underline-offset-2 hover:text-primary focus-visible:rounded focus-visible:ring-2 focus-visible:ring-primary">Learn more</button>
        )}
      </p>
    </Section>
  );
}

const replyTime = (m: number | null) => (m == null ? null : m < 60 ? `~${Math.max(1, m)} min typical reply time` : `~${Math.round(m / 60)}hrs typical reply time`);
const yearsOn = (y: number | null) => (y == null ? null : y < 1 ? 'New on Dwello this year' : `${Math.floor(y)} ${Math.floor(y) === 1 ? 'year' : 'years'} on Dwello`);

/**
 * S11 "Meet your Agent". Conflict #3: only once a broker is known (listing.assigned_broker_id or the
 * tenant's accepted lead), with performance-style stats only, never ratings (BR-009).
 */
export function MeetYourAgent({ listing }: { listing: Listing }) {
  const q = useListingAgent(listing.id);
  if (listing.broker_preference === 'WITHOUT_BROKER') {
    return (
      <Section title="Who hosts visits" divider>
        <p className="max-w-[560px] text-sm text-ink-muted">The owner hosts visits for this home directly. Once you reserve a visit you can chat with them in Messages.</p>
      </Section>
    );
  }
  return (
    <Section title="Meet your Agent" divider>
      {q.isLoading ? <Skeleton className="h-[230px] w-full max-w-[384px]" /> : q.data ? (
        <div className="w-full max-w-[384px] rounded-[16px] border border-[#BFD3F5] bg-white p-2">
          <div className="flex items-center gap-4 rounded-card bg-primary-soft p-4">
            <Avatar first={q.data.first_name} last={q.data.last_initial} src={q.data.avatar_url} size={72} />
            <div className="min-w-0">
              <p className="text-[18px] leading-6 text-ink">{q.data.first_name} {q.data.last_initial}</p>
              <p className="truncate text-sm text-ink-muted">{q.data.area || `${listing.locality}, ${listing.city}`}</p>
            </div>
          </div>
          <ul className="flex flex-col gap-2.5 px-3 pb-3 pt-4 text-sm text-ink">
            {[
              [SquareCheck, `${formatNumber(q.data.active_properties)} active ${q.data.active_properties === 1 ? 'property' : 'properties'}`],
              [Clock, replyTime(q.data.typical_reply_minutes)],
              [CalendarDays, yearsOn(q.data.years_on_dwello)],
              [House, `${formatNumber(q.data.properties_handled)} properties handled here`],
            ].filter(([, t]) => t).map(([Icon, t]) => {
              const I = Icon as typeof Clock;
              return <li key={t as string} className="flex items-center gap-3"><I className="h-4 w-4 shrink-0 text-ink-muted" strokeWidth={1.5} aria-hidden />{t as string}</li>;
            })}
          </ul>
        </div>
      ) : (
        <p className="max-w-[560px] rounded-card bg-surface-muted p-5 text-sm">An agent is assigned once you reserve a visit.</p>
      )}
    </Section>
  );
}

type Know = { key: string; icon: typeof Ticket; title: string; body: string; more: React.ReactNode };

/**
 * S11 "Things to know" (3 columns).
 * #7 Token & cancellation: display-only listing facts; no tenant payment in Phase 1.
 * #9 Relationship Manager support: static copy pointing to support@dwello.in.
 * #4 "Dwello verified" → "Verified on-site", only when verification_flag.
 */
export function ThingsToKnow({ listing, openKey, setOpenKey }: { listing: Listing; openKey: string | null; setOpenKey: (k: string | null) => void }) {
  const token = listing.booking_token_amount;
  const items: Know[] = [
    {
      key: 'token', icon: Ticket, title: 'Token & cancellation',
      body: token ? `A token amount of ${formatINR(token)} is listed for this home. It's agreed and paid directly with the owner or agent, never through Dwello.`
        : 'No token amount is listed for this home. Any token is agreed directly with the owner or agent, never through Dwello.',
      more: (
        <>
          <p>Dwello doesn't collect tokens, deposits, rent or broker fees from tenants. The amounts on this page are listed for reference by the Dwello content creator who visited the property.</p>
          <p>If you decide to pay a token after your visit, agree the amount and the cancellation terms with the owner or agent in writing before you pay.</p>
        </>
      ),
    },
    {
      key: 'support', icon: Headphones, title: 'Relationship Manager support',
      body: 'Questions about this home or your visit? Our support team can help from reserving a visit to the day you see the place.',
      more: <p>Write to <a href="mailto:support@dwello.in" className="font-medium underline underline-offset-2">support@dwello.in</a> with the listing name and we'll get back to you. Dwello doesn't offer phone support.</p>,
    },
    ...(listing.verification_flag ? [{
      key: 'verified', icon: BadgeCheck, title: 'Verified on-site',
      body: 'A Dwello content creator visited this property and verified its details in person.',
      more: (
        <>
          <p>A Dwello content creator visited this property, met the owner, and checked that the photos, rooms and amenities match what's listed. They also confirmed the location on-site.</p>
          <p>Listings go live as soon as this visit is complete. Always see the home yourself before you agree to anything.</p>
        </>
      ),
    } satisfies Know] : []),
  ];
  const current = items.find((i) => i.key === openKey);
  return (
    <Section title="Things to know" divider>
      <div className="grid gap-8 sm:grid-cols-3 sm:gap-10">
        {items.map((c) => (
          <div key={c.key} className="max-w-[300px]">
            <c.icon className="mb-4 h-6 w-6 text-ink-muted" strokeWidth={1.5} aria-hidden />
            <h3 className="mb-2 text-[15px] font-medium text-ink">{c.title}</h3>
            <p className="text-sm text-ink-muted">{c.body}</p>
            <button type="button" onClick={() => setOpenKey(c.key)}
              className="mt-2 text-sm font-medium text-ink underline underline-offset-2 hover:text-primary focus-visible:rounded focus-visible:ring-2 focus-visible:ring-primary">
              Learn more<span className="sr-only"> about {c.title.toLowerCase()}</span>
            </button>
          </div>
        ))}
      </div>
      <Dialog open={!!current} onOpenChange={(o) => !o && setOpenKey(null)}>
        {current && (
          <DialogContent title={current.title} size="sm" layout="plain">
            <div className="flex flex-col gap-3 px-6 pb-8 pt-3 text-[15px] leading-6 text-ink">{current.more}</div>
          </DialogContent>
        )}
      </Dialog>
    </Section>
  );
}

/** S11 "More stays nearby": same locality first, topped up from the same city. */
export function NearbyCarousel({ listing }: { listing: Listing }) {
  const q = useNearbyListings(listing);
  const ref = React.useRef<HTMLDivElement>(null);
  const [edge, setEdge] = React.useState({ start: true, end: false });
  const update = React.useCallback(() => {
    const el = ref.current; if (!el) return;
    setEdge({ start: el.scrollLeft <= 4, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 4 });
  }, []);
  React.useEffect(update, [q.data, update]);
  if (!q.data?.length) return null;
  const scroll = (dir: 1 | -1) => ref.current?.scrollBy({ left: dir * ref.current.clientWidth * 0.9, behavior: 'smooth' });
  const btn = 'grid h-8 w-8 place-items-center rounded-full bg-surface-band text-ink hover:bg-line disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary';
  return (
    <Section title="More stays nearby" action={(
      <div className="hidden gap-2 sm:flex">
        <button type="button" onClick={() => scroll(-1)} disabled={edge.start} aria-label="Previous homes" className={btn}><ChevronLeft className="h-4 w-4" aria-hidden /></button>
        <button type="button" onClick={() => scroll(1)} disabled={edge.end} aria-label="Next homes" className={btn}><ChevronRight className="h-4 w-4" aria-hidden /></button>
      </div>
    )}>
      <div ref={ref} onScroll={update} className="-mx-4 flex snap-x snap-mandatory gap-4 overflow-x-auto px-4 pb-2 [scrollbar-width:none] sm:mx-0 sm:px-0">
        {q.data.map((l) => (
          <ListingCard key={l.id} listing={l} className="w-[78%] shrink-0 snap-start sm:w-[calc((100%-32px)/3)] lg:w-[calc((100%-48px)/4)]" />
        ))}
      </div>
    </Section>
  );
}

