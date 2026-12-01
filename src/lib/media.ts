import { supabase } from './supabase';

/**
 * NFR-03 media performance. Cards get small resized variants; only the photo tour
 * uses full size. Supabase Storage paths go through image transformations; seed
 * data uses absolute Unsplash URLs which accept w/q params the same way.
 */
const BUCKET = 'listing-media';
export type MediaSize = 'thumb' | 'card' | 'detail' | 'full';
const WIDTH: Record<MediaSize, number> = { thumb: 160, card: 480, detail: 1200, full: 2000 };

export function mediaUrl(path: string | null | undefined, size: MediaSize = 'card'): string | undefined {
  if (!path) return undefined;
  const width = WIDTH[size];
  if (/^https?:\/\//.test(path)) {
    if (path.includes('images.unsplash.com')) {
      const u = new URL(path);
      u.searchParams.set('w', String(width));
      u.searchParams.set('q', size === 'full' ? '85' : '70');
      return u.toString();
    }
    return path;
  }
  if (/\.(mp4|mov|webm)$/i.test(path)) return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  if (size === 'full') return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  return supabase.storage.from(BUCKET).getPublicUrl(path, { transform: { width, quality: 70, resize: 'cover' } }).data.publicUrl;
}

export function avatarUrl(path: string | null | undefined) {
  if (!path) return undefined;
  if (/^https?:\/\//.test(path)) return path;
  return supabase.storage.from('avatars').getPublicUrl(path, { transform: { width: 160, height: 160, resize: 'cover' } }).data.publicUrl;
}
