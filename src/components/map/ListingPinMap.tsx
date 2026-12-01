import * as React from 'react';
import L, { addOsmTiles } from './leaflet';
import { cn } from '@/lib/utils';

const HOUSE_PIN = `
<span class="dw-house-pin" aria-hidden="true">
  <svg viewBox="0 0 24 24" width="20" height="20"><path fill="#fff" d="M12 4 4 10.5V20h5v-5h6v5h5v-9.5L12 4Z"/></svg>
</span>`;

/**
 * S11 "Where you'll be": a single pin at the listing's lat/lng on OpenStreetMap tiles.
 * Scroll-wheel zoom stays off until the map is clicked, so the page scrolls normally past it.
 */
export function ListingPinMap({ lat, lng, label, className }: { lat: number; lng: number; label: string; className?: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!ref.current) return;
    const map = L.map(ref.current, { center: [lat, lng], zoom: 14, scrollWheelZoom: false, attributionControl: true });
    addOsmTiles(map);
    const icon = L.divIcon({ html: HOUSE_PIN, className: 'dw-divicon', iconSize: [40, 40], iconAnchor: [20, 20] });
    L.marker([lat, lng], { icon, title: label, alt: label, keyboard: false }).addTo(map);
    map.on('click', () => map.scrollWheelZoom.enable());
    map.on('mouseout', () => map.scrollWheelZoom.disable());
    return () => { map.remove(); };
  }, [lat, lng, label]);
  return <div ref={ref} role="img" aria-label={`Map showing ${label}`} className={cn('z-0 overflow-hidden rounded-card bg-surface-band', className)} />;
}
