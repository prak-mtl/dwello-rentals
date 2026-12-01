import * as React from 'react';
import L, { addOsmTiles, priceLabel } from './leaflet';
import 'leaflet.markercluster';
import 'leaflet.markercluster/dist/MarkerCluster.css';
import { cn } from '@/lib/utils';

export type MapListing = { id: string; lat: number; lng: number; rent: number | null; title: string };

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const priceIcon = (label: string, selected: boolean) => L.divIcon({
  html: `<span class="dw-price-pin${selected ? ' is-selected' : ''}">${escapeHtml(label)}</span>`,
  // Auto-sized pill centred on the point via CSS (translate -50%,-50%).
  className: 'dw-divicon', iconSize: undefined, iconAnchor: [0, 0],
});

/**
 * Map view: one price-label pin per listing (e.g. "₹35K"), clustered when zoomed out.
 * Clicking a pin selects the listing; the parent renders the card. Bounds refit when results change.
 */
export function ListingsMap({ listings, selectedId, onSelect, className }: {
  listings: MapListing[]; selectedId: string | null; onSelect: (id: string | null) => void; className?: string;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const mapRef = React.useRef<L.Map | null>(null);
  const clusterRef = React.useRef<L.MarkerClusterGroup | null>(null);
  const markers = React.useRef(new Map<string, L.Marker>());
  const onSelectRef = React.useRef(onSelect);
  onSelectRef.current = onSelect;

  React.useEffect(() => {
    if (!ref.current) return;
    const map = L.map(ref.current, { center: [20.6, 78.9], zoom: 5, zoomControl: true });
    addOsmTiles(map);
    const cluster = L.markerClusterGroup({
      showCoverageOnHover: false,
      maxClusterRadius: 48,
      spiderfyOnMaxZoom: true,
      iconCreateFunction: (c) => L.divIcon({
        html: `<span class="dw-cluster-pin">${c.getChildCount()}</span>`, className: 'dw-divicon', iconSize: [44, 44],
      }),
    });
    map.addLayer(cluster);
    map.on('click', () => onSelectRef.current(null));
    mapRef.current = map; clusterRef.current = cluster;
    return () => { map.remove(); mapRef.current = null; clusterRef.current = null; markers.current.clear(); };
  }, []);

  // Sync markers with results and fit bounds.
  const key = listings.map((l) => l.id).join(',');
  React.useEffect(() => {
    const map = mapRef.current, cluster = clusterRef.current;
    if (!map || !cluster) return;
    cluster.clearLayers(); markers.current.clear();
    for (const l of listings) {
      const m = L.marker([l.lat, l.lng], { icon: priceIcon(priceLabel(l.rent), l.id === selectedId), title: `${l.title}, ${priceLabel(l.rent)} a month`, riseOnHover: true });
      m.on('click', (e) => { L.DomEvent.stopPropagation(e); onSelectRef.current(l.id); });
      markers.current.set(l.id, m);
      cluster.addLayer(m);
    }
    if (listings.length) {
      const b = L.latLngBounds(listings.map((l) => [l.lat, l.lng] as [number, number]));
      map.fitBounds(b, { padding: [48, 48], maxZoom: 14 });
    }
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  // Restyle the selected pin and bring it into view (expanding its cluster if needed).
  React.useEffect(() => {
    const cluster = clusterRef.current;
    for (const [id, m] of markers.current) {
      const l = listings.find((x) => x.id === id);
      if (l) m.setIcon(priceIcon(priceLabel(l.rent), id === selectedId));
      m.setZIndexOffset(id === selectedId ? 1000 : 0);
    }
    const sel = selectedId ? markers.current.get(selectedId) : undefined;
    if (sel && cluster) cluster.zoomToShowLayer(sel);
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={ref} className={cn('z-0 bg-surface-band', className)} role="region" aria-label="Map of homes" />;
}
