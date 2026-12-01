import * as tus from 'tus-js-client';
import { supabase } from '@/lib/supabase';

/**
 * Uploads for the creator field app (Phase 3), built for flaky mobile connections:
 * - TUS resumable uploads to Supabase Storage (`/storage/v1/upload/resumable`), 6 MB chunks
 *   (the size Supabase requires), automatic retries with back-off.
 * - Resume: tus-js-client remembers each file's upload URL in localStorage; picking the same
 *   file again (even after a reload) continues from the last confirmed chunk, into the same object.
 * - Fresh auth token on every request, so a long video upload survives token refresh.
 */
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string;
const ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string;
export const BUCKET = 'listing-media';
export const MAX_BYTES = 200 * 1024 * 1024; // bucket file_size_limit
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'];

export type UploadHandle = { abort: () => void; promise: Promise<string> };

export function validateFile(file: File): string | null {
  const ok = file.type.startsWith('image/') || VIDEO_TYPES.includes(file.type);
  if (!ok) return `${file.name}: only photos (JPG, PNG, WebP) and videos (MP4, MOV, WebM) are allowed`;
  if (file.size > MAX_BYTES) return `${file.name} is larger than 200 MB`;
  return null;
}

/** Downscale large photos to ≤ 2560 px JPEG (EXIF orientation applied) so uploads are quicker on mobile data. */
export async function prepareImage(file: File): Promise<File> {
  if (!file.type.startsWith('image/')) return file;
  const needsConvert = !IMAGE_TYPES.includes(file.type); // e.g. HEIC where the browser can decode it
  if (!needsConvert && file.size < 1.5 * 1024 * 1024) return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, 2560 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.85));
    if (!blob || (!needsConvert && blob.size >= file.size)) return file;
    return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg', lastModified: file.lastModified });
  } catch {
    if (needsConvert) throw new Error(`${file.name}: this photo format isn't supported. Use JPG or PNG.`);
    return file;
  }
}

/** First frame of a video as a JPEG poster (NFR-03: videos show a poster, load metadata only). */
export async function capturePoster(file: File): Promise<Blob | null> {
  const url = URL.createObjectURL(file);
  try {
    const video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.preload = 'metadata'; video.src = url;
    await new Promise<void>((res, rej) => { video.onloadeddata = () => res(); video.onerror = () => rej(new Error('video')); setTimeout(() => rej(new Error('timeout')), 15000); });
    video.currentTime = Math.min(0.5, (video.duration || 1) / 2);
    await new Promise<void>((res) => { video.onseeked = () => res(); });
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1280 / (video.videoWidth || 1280));
    canvas.width = (video.videoWidth || 1280) * scale; canvas.height = (video.videoHeight || 720) * scale;
    canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
    return await new Promise((res) => canvas.toBlob((b) => res(b), 'image/jpeg', 0.8));
  } catch { return null; } finally { URL.revokeObjectURL(url); }
}

/**
 * Resumable upload of `file` to `objectName` in the listing-media bucket.
 * Resolves with the storage path actually used (a resumed upload keeps its original path).
 */
export function uploadResumable(file: Blob & { name?: string }, objectName: string, onProgress: (sent: number, total: number) => void): UploadHandle {
  let upload: tus.Upload | null = null;
  const promise = new Promise<string>((resolve, reject) => {
    let path = objectName;
    upload = new tus.Upload(file, {
      endpoint: `${SUPABASE_URL}/storage/v1/upload/resumable`,
      retryDelays: [0, 1000, 3000, 5000, 10000, 20000, 30000, 60000],
      chunkSize: 6 * 1024 * 1024,
      uploadDataDuringCreation: true,
      removeFingerprintOnSuccess: true,
      headers: { apikey: ANON_KEY, 'x-upsert': 'false' },
      metadata: { bucketName: BUCKET, objectName, contentType: file.type || 'application/octet-stream', cacheControl: '3600' },
      onBeforeRequest: async (req) => {
        const { data } = await supabase.auth.getSession();
        if (data.session) req.setHeader('authorization', `Bearer ${data.session.access_token}`);
      },
      onShouldRetry: (err) => {
        const status = (err as tus.DetailedError).originalResponse?.getStatus?.() ?? 0;
        // retry network errors, timeouts, 409 offset conflicts, 423 locks and 5xx; not auth/validation errors
        return status === 0 || status === 409 || status === 423 || status === 429 || status >= 500;
      },
      onProgress: (sent, total) => onProgress(sent, total),
      onSuccess: () => resolve(path),
      onError: (err) => {
        const res = (err as tus.DetailedError).originalResponse;
        const body = res?.getBody?.() ?? '';
        reject(new Error(/exists/i.test(body) ? 'This file was already uploaded.' : /row-level security|unauthorized|403/i.test(body + (res?.getStatus?.() ?? ''))
          ? "You can't upload to this listing anymore." : navigator.onLine ? 'Upload failed. Tap retry.' : "You're offline. Tap retry when you're back online."));
      },
    });
    // Resume a previous, unfinished upload of the same file (same fingerprint) into its original object.
    upload.findPreviousUploads().then((prev) => {
      const match = prev.find((p) => p.metadata?.bucketName === BUCKET && p.metadata?.objectName?.startsWith(objectName.split('/').slice(0, 2).join('/')));
      if (match && upload) { path = match.metadata.objectName; upload.resumeFromPreviousUpload(match); }
      upload?.start();
    }).catch(() => upload?.start());
  });
  return { abort: () => { void upload?.abort(); }, promise };
}

/** Small files (video posters) go through the simple upload; they're tiny and re-generated on retry. */
export async function uploadSmall(blob: Blob, objectName: string, contentType: string) {
  const { error } = await supabase.storage.from(BUCKET).upload(objectName, blob, { contentType, upsert: true });
  if (error) throw new Error(error.message);
  return objectName;
}
