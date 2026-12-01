/**
 * Leaflet bootstrap. leaflet.markercluster's UMD build reads a global `L`, so this module
 * must be imported *before* 'leaflet.markercluster' (ES modules evaluate imports in order).
 */
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

declare global { interface Window { L: typeof L } }
window.L = L;

/** OpenStreetMap standard tiles: no API key. For production traffic switch to a tile provider (OSM tile usage policy). */
export const OSM_TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const OSM_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

export function addOsmTiles(map: L.Map) {
  return L.tileLayer(OSM_TILES, { maxZoom: 19, attribution: OSM_ATTRIBUTION }).addTo(map);
}

const compactINR = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', notation: 'compact', maximumFractionDigits: 1 });
/** "₹35K", "₹1.2L" for price pins. */
export const priceLabel = (n: number | null | undefined) => (n == null ? '₹—' : compactINR.format(n));

export default L;
