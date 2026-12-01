import * as React from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, ArrowRight, Check, Film, GripVertical, ImagePlus, Loader2, RotateCw, Trash2, WifiOff, X } from 'lucide-react';
import { supabase, friendlyError } from '@/lib/supabase';
import type { Enums, Tables } from '@/lib/database.types';
import { cn } from '@/lib/utils';
import { mediaUrl } from '@/lib/media';
import { Button, Select, StatusPill } from '@/components/ui';
import { must } from '@/features/owner/rows';
import { capturePoster, prepareImage, uploadResumable, uploadSmall, validateFile, type UploadHandle } from './upload';

type Media = Tables<'listing_media'>;
type Room = Tables<'rooms'>;
type Scope = Enums<'media_scope'>;

export const PROPERTY_SECTIONS = ['Living room', 'Bedroom', 'Kitchen', 'Bathroom', 'Balcony', 'Dining', 'Study', 'Exterior', 'Walkthrough'];
/** BR-004 minimums (enforced again in refresh_creator_checklist). */
export const MEDIA_MIN = { PROPERTY: 5, AREA: 2 } as const;

type Status = 'queued' | 'preparing' | 'uploading' | 'saving' | 'done' | 'error';
type Item = {
  key: string; file: File; name: string; kind: 'PHOTO' | 'VIDEO'; status: Status; sent: number; total: number;
  error?: string; path?: string; posterPath?: string | null; section: string; roomId: string | null; failedAt?: Status;
};
const CONCURRENCY = 2;

export function MediaUploader({ listingId, scope, media, allMedia, rooms, onChanged }: {
  listingId: string; scope: Scope; media: Media[]; allMedia: Media[]; rooms: Room[]; onChanged: () => void;
}) {
  const [items, setItems] = React.useState<Item[]>([]);
  const [section, setSection] = React.useState(scope === 'AREA' ? 'Area' : 'Living room');
  const [roomId, setRoomId] = React.useState<string>('');
  const [online, setOnline] = React.useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  const handles = React.useRef(new Map<string, UploadHandle>());
  const nextOrder = React.useRef(0);
  const inputRef = React.useRef<HTMLInputElement>(null);
  nextOrder.current = Math.max(nextOrder.current, ...allMedia.map((m) => m.sort_order + 1), 1);

  const patch = React.useCallback((key: string, p: Partial<Item>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...p } : x))), []);
  const itemsRef = React.useRef(items);
  itemsRef.current = items;
  // Leaving mid-upload: abort sockets; tus keeps progress so picking the files again resumes.
  React.useEffect(() => () => { for (const h of handles.current.values()) h.abort(); }, []);

  const save = React.useCallback(async (it: Item) => {
    patch(it.key, { status: 'saving' });
    try {
      must(await supabase.from('listing_media').insert({
        listing_id: listingId, scope, media_type: it.kind, section: scope === 'AREA' ? 'Area' : it.section,
        room_id: scope === 'AREA' ? null : it.roomId, storage_path: it.path!, poster_path: it.posterPath ?? null, sort_order: nextOrder.current++,
      }));
      patch(it.key, { status: 'done' });
      onChanged();
      setTimeout(() => setItems((xs) => xs.filter((x) => x.key !== it.key)), 1500);
    } catch (e) {
      patch(it.key, { status: 'error', failedAt: 'saving', error: friendlyError((e as Error).message) });
    }
  }, [listingId, scope, onChanged, patch]);

  const run = React.useCallback(async (it: Item) => {
    patch(it.key, { status: 'preparing', error: undefined });
    try {
      const file = it.kind === 'PHOTO' ? await prepareImage(it.file) : it.file;
      const ext = (file.name.split('.').pop() || (it.kind === 'VIDEO' ? 'mp4' : 'jpg')).toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
      const object = `${listingId}/${scope.toLowerCase()}/${crypto.randomUUID()}.${ext}`;
      patch(it.key, { status: 'uploading', sent: 0, total: file.size });
      const h = uploadResumable(file, object, (sent, total) => patch(it.key, { sent, total }));
      handles.current.set(it.key, h);
      const path = await h.promise;
      handles.current.delete(it.key);
      let posterPath: string | null = null;
      if (it.kind === 'VIDEO') {
        const blob = await capturePoster(it.file);
        if (blob) posterPath = await uploadSmall(blob, `${path}-poster.jpg`, 'image/jpeg').catch(() => null);
      }
      const done = { ...it, path, posterPath };
      patch(it.key, { path, posterPath });
      await save(done);
    } catch (e) {
      handles.current.delete(it.key);
      patch(it.key, { status: 'error', failedAt: 'uploading', error: (e as Error).message });
    }
  }, [listingId, scope, patch, save]);

  // Scheduler: at most CONCURRENCY uploads in flight.
  React.useEffect(() => {
    const active = items.filter((x) => x.status === 'preparing' || x.status === 'uploading').length;
    items.filter((x) => x.status === 'queued').slice(0, Math.max(0, CONCURRENCY - active)).forEach((x) => void run(x));
  }, [items, run]);

  /** A failed DB insert retries only the insert (the file is already in storage); anything else re-queues (tus resumes). */
  const retry = React.useCallback((it: Item) => {
    if (it.failedAt === 'saving' && it.path) void save(it);
    else patch(it.key, { status: 'queued', error: undefined, failedAt: undefined });
  }, [save, patch]);

  // Back online → retry everything that failed.
  React.useEffect(() => {
    const on = () => { setOnline(true); itemsRef.current.filter((x) => x.status === 'error').forEach(retry); };
    const off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, [retry]);

  const add = (files: FileList | null) => {
    if (!files?.length) return;
    const next: Item[] = [];
    for (const f of Array.from(files)) {
      const problem = validateFile(f);
      if (problem) { toast.error(problem); continue; }
      next.push({ key: crypto.randomUUID(), file: f, name: f.name, kind: f.type.startsWith('video/') ? 'VIDEO' : 'PHOTO', status: 'queued', sent: 0, total: f.size,
        section: scope === 'AREA' ? 'Area' : f.type.startsWith('video/') && section === 'Living room' ? 'Walkthrough' : section, roomId: roomId || null });
    }
    setItems((xs) => [...xs, ...next]);
    if (inputRef.current) inputRef.current.value = '';
  };
  const cancel = (it: Item) => { handles.current.get(it.key)?.abort(); handles.current.delete(it.key); setItems((xs) => xs.filter((x) => x.key !== it.key)); };

  const photos = media.filter((m) => m.media_type === 'PHOTO').length;
  const counted = scope === 'PROPERTY' ? photos : media.length;
  const min = MEDIA_MIN[scope];
  const pending = items.filter((x) => x.status !== 'done').length;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill tone={counted >= min ? 'success' : 'neutral'} size="md">
          {counted >= min && <Check className="h-3.5 w-3.5" aria-hidden />}
          {scope === 'PROPERTY' ? `${photos} of ${min} photos` : `${counted} of ${min} photos or videos`}
        </StatusPill>
        {scope === 'PROPERTY' && <span className="text-sm text-ink-muted">{media.length - photos} video{media.length - photos === 1 ? '' : 's'} (optional, add a walkthrough)</span>}
      </div>

      {!online && (
        <p role="status" className="flex items-center gap-2 rounded-card border border-line bg-warn-soft px-4 py-3 text-sm text-warn">
          <WifiOff className="h-4 w-4 shrink-0" aria-hidden />You're offline. Uploads pause and resume automatically when you're back online.
        </p>
      )}

      <div className="flex flex-wrap items-end gap-3">
        {scope === 'PROPERTY' && (
          <label className="flex w-48 flex-col gap-1.5 text-sm font-medium">Tag new uploads as
            <Select value={section} onChange={(e) => setSection(e.target.value)}>{PROPERTY_SECTIONS.map((s) => <option key={s}>{s}</option>)}</Select>
          </label>
        )}
        {scope === 'PROPERTY' && rooms.length > 0 && (
          <label className="flex w-56 flex-col gap-1.5 text-sm font-medium">Room
            <Select value={roomId} onChange={(e) => setRoomId(e.target.value)}>
              <option value="">Whole property</option>
              {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
          </label>
        )}
        <input ref={inputRef} id={`file-${scope}`} type="file" accept="image/*,video/*" multiple className="sr-only" onChange={(e) => add(e.target.files)} />
        <Button type="button" variant="secondary" size="lg" onClick={() => inputRef.current?.click()}>
          <ImagePlus className="h-5 w-5" aria-hidden />Add photos or videos
        </Button>
      </div>

      {items.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label="Upload queue" aria-live="polite">
          {items.map((it) => <QueueRow key={it.key} it={it} onRetry={() => retry(it)} onCancel={() => cancel(it)} />)}
        </ul>
      )}
      {pending > 0 && <p className="text-xs text-ink-muted">Keep this page open while uploading. If the connection drops, uploads retry on their own; if you leave, pick the same files again and they continue where they stopped.</p>}

      <MediaGrid listingId={listingId} scope={scope} media={media} rooms={rooms} onChanged={onChanged} />
    </div>
  );
}

const STATUS_LABEL: Record<Status, string> = { queued: 'Waiting', preparing: 'Preparing', uploading: 'Uploading', saving: 'Saving', done: 'Uploaded', error: 'Failed' };
const mb = (n: number) => `${(n / 1048576).toFixed(n > 10485760 ? 0 : 1)} MB`;

function QueueRow({ it, onRetry, onCancel }: { it: Item; onRetry: () => void; onCancel: () => void }) {
  const pct = it.total ? Math.round((it.sent / it.total) * 100) : 0;
  return (
    <li className="flex items-center gap-3 rounded-card border border-line px-3 py-2.5">
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-surface-band text-ink-muted">
        {it.status === 'done' ? <Check className="h-5 w-5 text-success" aria-hidden /> : it.status === 'error' ? <RotateCw className="h-5 w-5 text-danger" aria-hidden />
          : it.kind === 'VIDEO' ? <Film className="h-5 w-5" aria-hidden /> : <ImagePlus className="h-5 w-5" aria-hidden />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2 text-sm">
          <span className="truncate text-ink">{it.name}</span>
          <span className={cn('shrink-0 text-xs', it.status === 'error' ? 'text-danger' : 'text-ink-muted')}>
            {it.status === 'uploading' ? `${pct}% · ${mb(it.sent)} of ${mb(it.total)}` : STATUS_LABEL[it.status]}
          </span>
        </div>
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-label={`${it.name} upload`}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={it.status === 'done' || it.status === 'saving' ? 100 : pct}>
          <div className={cn('h-full rounded-full transition-[width]', it.status === 'error' ? 'bg-danger' : it.status === 'done' ? 'bg-success' : 'bg-primary')}
            style={{ width: `${it.status === 'done' || it.status === 'saving' ? 100 : it.status === 'error' ? Math.max(pct, 4) : pct}%` }} />
        </div>
        {it.error && <p role="alert" className="mt-1 text-xs text-danger">{it.error}</p>}
      </div>
      {it.status === 'error' && <Button type="button" size="sm" variant="secondary" onClick={onRetry}><RotateCw className="h-4 w-4" aria-hidden />Retry</Button>}
      {it.status !== 'done' && it.status !== 'saving' && (
        <button type="button" onClick={onCancel} aria-label={`Cancel ${it.name}`} className="grid h-9 w-9 place-items-center rounded-full text-ink-muted hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
          <X className="h-4 w-4" aria-hidden />
        </button>
      )}
      {it.status === 'saving' && <Loader2 className="h-4 w-4 animate-spin text-ink-muted" aria-hidden />}
    </li>
  );
}

/** Saved media: drag to reorder (desktop), ←/→ buttons (touch + keyboard), re-tag section/room, delete. */
function MediaGrid({ listingId, scope, media, rooms, onChanged }: { listingId: string; scope: Scope; media: Media[]; rooms: Room[]; onChanged: () => void }) {
  const [order, setOrder] = React.useState<string[]>(() => media.map((m) => m.id));
  const [dragId, setDragId] = React.useState<string | null>(null);
  const [confirmDel, setConfirmDel] = React.useState<string | null>(null);
  const ids = media.map((m) => m.id).join(',');
  React.useEffect(() => { if (!dragId) setOrder(media.map((m) => m.id)); }, [ids]); // eslint-disable-line react-hooks/exhaustive-deps
  const byId = new Map(media.map((m) => [m.id, m]));
  const list = order.map((id) => byId.get(id)).filter(Boolean) as Media[];

  const reorder = useMutation({
    mutationFn: async (next: string[]) => must(await supabase.rpc('creator_reorder_media', { p_listing: listingId, p_ids: next })),
    onSuccess: () => onChanged(),
    onError: (e) => { toast.error((e as Error).message); setOrder(media.map((m) => m.id)); },
  });
  const tag = useMutation({
    mutationFn: async (a: { id: string; section: string; room: string | null }) =>
      must(await supabase.rpc('creator_tag_media', { p_media: a.id, p_section: a.section, p_room: a.room ?? undefined })),
    onSuccess: () => onChanged(),
  });
  const remove = useMutation({
    mutationFn: async (m: Media) => {
      must(await supabase.from('listing_media').delete().eq('id', m.id));
      if (!/^https?:/.test(m.storage_path)) await supabase.storage.from('listing-media').remove([m.storage_path, ...(m.poster_path ? [m.poster_path] : [])]);
    },
    onSuccess: () => { toast.success('Removed'); setConfirmDel(null); onChanged(); },
  });

  const commit = (next: string[]) => { setOrder(next); reorder.mutate(next); };
  const move = (id: string, d: -1 | 1) => {
    const i = order.indexOf(id); const j = i + d;
    if (j < 0 || j >= order.length) return;
    const next = [...order]; [next[i], next[j]] = [next[j], next[i]]; commit(next);
  };
  const onDrop = (targetId: string) => {
    if (!dragId || dragId === targetId) { setDragId(null); return; }
    const next = order.filter((x) => x !== dragId);
    next.splice(next.indexOf(targetId), 0, dragId);
    setDragId(null); commit(next);
  };

  if (!list.length) return <p className="rounded-card border border-dashed border-line p-6 text-center text-sm text-ink-muted">No {scope === 'AREA' ? 'area' : 'property'} media yet. The first photo becomes the listing cover.</p>;
  return (
    <div>
      <p className="mb-2 text-xs text-ink-muted">Drag to reorder, or use the arrows. {scope === 'PROPERTY' ? 'The first photo is the cover tenants see.' : ''}</p>
      <ul className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-3" aria-label={`${scope === 'AREA' ? 'Area' : 'Property'} media, in display order`}>
        {list.map((m, i) => (
          <li key={m.id} draggable onDragStart={(e) => { setDragId(m.id); e.dataTransfer.effectAllowed = 'move'; }}
            onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }} onDrop={(e) => { e.preventDefault(); onDrop(m.id); }} onDragEnd={() => setDragId(null)}
            className={cn('group flex flex-col overflow-hidden rounded-card border border-line bg-white', dragId === m.id && 'opacity-40', dragId && dragId !== m.id && 'ring-1 ring-primary/30')}>
            <div className="relative aspect-[4/3] bg-surface-band">
              {m.media_type === 'VIDEO'
                ? (m.poster_path ? <img src={mediaUrl(m.poster_path, 'thumb')} alt="" className="h-full w-full object-cover" loading="lazy" />
                  : <div className="grid h-full place-items-center"><Film className="h-8 w-8 text-ink-muted" aria-hidden /></div>)
                : <img src={mediaUrl(m.storage_path, 'thumb')} alt="" className="h-full w-full object-cover" loading="lazy" draggable={false} />}
              <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-white/90 px-2 py-0.5 text-xs">
                <GripVertical className="h-3 w-3 text-ink-muted" aria-hidden />{i + 1}{i === 0 && scope === 'PROPERTY' ? ' · Cover' : ''}{m.media_type === 'VIDEO' ? ' · Video' : ''}
              </span>
              <div className="absolute right-2 top-2 flex gap-1">
                {confirmDel === m.id ? (
                  <Button type="button" size="sm" variant="danger" loading={remove.isPending} onClick={() => remove.mutate(m)}>Delete</Button>
                ) : (
                  <button type="button" aria-label={`Delete ${m.section} ${m.media_type.toLowerCase()} ${i + 1}`} onClick={() => setConfirmDel(m.id)}
                    className="grid h-9 w-9 place-items-center rounded-full bg-white/90 text-danger hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </button>
                )}
              </div>
            </div>
            <div className="flex items-center gap-1 p-2">
              <button type="button" onClick={() => move(m.id, -1)} disabled={i === 0} aria-label={`Move ${i + 1} earlier`}
                className="grid h-9 w-9 shrink-0 place-items-center rounded-full hover:bg-surface-muted disabled:opacity-30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"><ArrowLeft className="h-4 w-4" aria-hidden /></button>
              {scope === 'PROPERTY' ? (
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <Select aria-label={`Section for item ${i + 1}`} className="h-9 px-2 text-xs" value={m.section}
                    onChange={(e) => tag.mutate({ id: m.id, section: e.target.value, room: m.room_id })}>
                    {[...new Set([...PROPERTY_SECTIONS, m.section])].map((s) => <option key={s}>{s}</option>)}
                  </Select>
                  {rooms.length > 0 && (
                    <Select aria-label={`Room for item ${i + 1}`} className="h-9 px-2 text-xs" value={m.room_id ?? ''}
                      onChange={(e) => tag.mutate({ id: m.id, section: m.section, room: e.target.value || null })}>
                      <option value="">Whole property</option>{rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </Select>
                  )}
                </div>
              ) : <span className="flex-1 text-center text-xs text-ink-muted">Area</span>}
              <button type="button" onClick={() => move(m.id, 1)} disabled={i === list.length - 1} aria-label={`Move ${i + 1} later`}
                className="grid h-9 w-9 shrink-0 place-items-center rounded-full hover:bg-surface-muted disabled:opacity-30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"><ArrowRight className="h-4 w-4" aria-hidden /></button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
