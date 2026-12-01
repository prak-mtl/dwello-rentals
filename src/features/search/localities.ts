/**
 * Recent "Where" searches (S02), kept per browser. Place suggestions themselves come from
 * published listings (see usePlaces in ./api).
 */
const RECENT_KEY = 'dwello:recent-places';

export function getRecentPlaces(): string[] {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]').slice(0, 4); } catch { return []; }
}

export function pushRecentPlace(p: string) {
  try {
    const next = [p, ...getRecentPlaces().filter((x) => x.toLowerCase() !== p.toLowerCase())].slice(0, 4);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch { /* storage unavailable */ }
}
