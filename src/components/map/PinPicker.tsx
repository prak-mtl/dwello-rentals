import * as React from 'react';
import { Loader2, LocateFixed } from 'lucide-react';
import L, { addOsmTiles } from './leaflet';
import { cn } from '@/lib/utils';

const PIN = `<span class="dw-house-pin" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20"><path fill="#fff" d="M12 4 4 10.5V20h5v-5h6v5h5v-9.5L12 4Z"/></svg></span>`;
const INDIA: [number, number] = [20.6, 78.9];

export type LatLng = { lat: number; lng: number };

/**
 * Drop a pin: click/tap the map or drag the pin; "Use my location" uses browser geolocation.
 * Keyboard: the pin is focusable; arrow keys nudge it (~10 m), Shift + arrows ~100 m.
 */
export function PinPicker({ value, onChange, center, className, label = 'Property location' }: {
  value: LatLng | null; onChange: (v: LatLng) => void; center?: LatLng | null; className?: string; label?: string;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const mapRef = React.useRef<L.Map | null>(null);
  const markerRef = React.useRef<L.Marker | null>(null);
  const onChangeRef = React.useRef(onChange);
  onChangeRef.current = onChange;
  const [locating, setLocating] = React.useState(false);
  const [geoError, setGeoError] = React.useState<string>();

  const place = React.useCallback((ll: LatLng, pan = false) => {
    const map = mapRef.current; if (!map) return;
    const icon = L.divIcon({ html: PIN, className: 'dw-divicon', iconSize: [40, 40], iconAnchor: [20, 20] });
    if (!markerRef.current) {
      const m = L.marker([ll.lat, ll.lng], { icon, draggable: true, keyboard: true, title: 'Property pin', alt: 'Property pin' }).addTo(map);
      m.on('dragend', () => { const p = m.getLatLng(); onChangeRef.current({ lat: round(p.lat), lng: round(p.lng) }); });
      m.on('keydown', (e: L.LeafletKeyboardEvent) => {
        const k = e.originalEvent.key; const step = e.originalEvent.shiftKey ? 0.001 : 0.0001;
        const d: Record<string, [number, number]> = { ArrowUp: [step, 0], ArrowDown: [-step, 0], ArrowLeft: [0, -step], ArrowRight: [0, step] };
        if (!d[k]) return;
        e.originalEvent.preventDefault();
        const p = m.getLatLng(); const n = { lat: round(p.lat + d[k][0]), lng: round(p.lng + d[k][1]) };
        m.setLatLng([n.lat, n.lng]); onChangeRef.current(n);
      });
      markerRef.current = m;
    } else {
      markerRef.current.setLatLng([ll.lat, ll.lng]);
    }
    if (pan) map.setView([ll.lat, ll.lng], Math.max(map.getZoom(), 16));
  }, []);

  React.useEffect(() => {
    if (!ref.current) return;
    const start = value ?? center;
    const map = L.map(ref.current, { center: start ? [start.lat, start.lng] : INDIA, zoom: value ? 16 : center ? 14 : 5, scrollWheelZoom: false });
    addOsmTiles(map);
    map.on('click', (e: L.LeafletMouseEvent) => { const n = { lat: round(e.latlng.lat), lng: round(e.latlng.lng) }; place(n); onChangeRef.current(n); });
    map.on('focus click', () => map.scrollWheelZoom.enable());
    map.on('blur mouseout', () => map.scrollWheelZoom.disable());
    mapRef.current = map;
    if (value) place(value);
    return () => { map.remove(); mapRef.current = null; markerRef.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // External changes (e.g. "Use my location", restored draft) move the pin.
  React.useEffect(() => { if (value) place(value); }, [value?.lat, value?.lng, place]); // eslint-disable-line react-hooks/exhaustive-deps
  // Re-centre on a new locality when no pin has been dropped yet.
  React.useEffect(() => { if (!value && center && mapRef.current) mapRef.current.setView([center.lat, center.lng], 14); }, [center?.lat, center?.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  const locate = () => {
    if (!('geolocation' in navigator)) { setGeoError('Location is not available on this device.'); return; }
    setLocating(true); setGeoError(undefined);
    navigator.geolocation.getCurrentPosition(
      (p) => { setLocating(false); const n = { lat: round(p.coords.latitude), lng: round(p.coords.longitude) }; place(n, true); onChangeRef.current(n); },
      (e) => { setLocating(false); setGeoError(e.code === e.PERMISSION_DENIED ? 'Allow location access to use this.' : "Couldn't get your location. Tap the map instead."); },
      { enableHighAccuracy: true, timeout: 15000 });
  };

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <div className="relative">
        <div ref={ref} role="application" aria-label={`${label}: click the map to drop a pin, drag to adjust`}
          className="z-0 h-[260px] w-full overflow-hidden rounded-card border border-line bg-surface-band sm:h-[320px]" />
        <button type="button" onClick={locate}
          className="absolute right-3 top-3 z-[500] inline-flex h-10 items-center gap-2 rounded-full bg-white px-3.5 text-sm font-medium text-ink shadow-card hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
          {locating ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <LocateFixed className="h-4 w-4" aria-hidden />}Use my location
        </button>
      </div>
      <p className="text-xs text-ink-muted" aria-live="polite">
        {geoError ?? (value ? `Pin at ${value.lat.toFixed(5)}, ${value.lng.toFixed(5)}. Drag it to adjust.` : 'Tap the map to drop a pin on the building entrance.')}
      </p>
    </div>
  );
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;
