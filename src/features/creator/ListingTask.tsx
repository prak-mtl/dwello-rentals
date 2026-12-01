import * as React from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { supabase, friendlyError } from '@/lib/supabase';
import type { Json, Tables } from '@/lib/database.types';
import { cn, formatINR, formatIST } from '@/lib/utils';
import { Button, Field, Input, Select, Textarea } from '@/components/ui';
import { PinPicker, type LatLng } from '@/components/map/PinPicker';
import { must } from '@/features/owner/rows';

type Listing = Tables<'listings'>;
type Room = Tables<'rooms'>;
type Request = Tables<'owner_requests'>;
type Assignment = Tables<'creator_assignments'>;

const BUILDING_AMENITIES = ['Lift', '24x7 security', 'CCTV', 'Power backup', 'Fire safety', 'Swimming pool', 'Gym', 'Clubhouse', "Children's play area", 'Visitor parking'];
const UNIT_AMENITIES = ['Wi-Fi', 'TV', 'Sofa', 'Bed', 'Wardrobe', 'Coffee table', 'Washing machine', 'Refrigerator', 'Air conditioning', 'Geyser', 'Modular kitchen', 'Microwave', 'Water purifier', 'Pet friendly', 'Garden', 'Security cameras'];
const ROOM_AMENITIES = ['Bed', 'Mattress', 'Wardrobe', 'Walk-in wardrobe', 'Study table', 'Dressing table', 'Sofa chair', 'AC', 'Fan', 'TV', 'Curtains', 'Attached bathroom', 'Balcony'];
const TAGS: [string, string][] = [['FAMILY', 'Family friendly'], ['PARKING', 'Parking'], ['NEAR_METRO', 'Nearby metro']];
const FACING = ['North', 'North-East', 'East', 'South-East', 'South', 'South-West', 'West', 'North-West'];
const REVIEW_WORDS = /\b(guests?|reviews?|ratings?|rated|stars?|testimonials?)\b/i;

type Highlight = { title: string; description: string };
type Form = {
  title: string; display_type: string; bhk: string; area_sqft: string; furnishing: '' | 'FULLY' | 'SEMI' | 'UNFURNISHED';
  facing: string; parking: string; floor: string; total_floors: string; outdoor_spaces: string;
  building_amenities: string[]; in_unit_amenities: string[]; tags: string[]; highlights: Highlight[]; description: string;
  rent_monthly: string; security_deposit: string; maintenance_one_time: string; broker_fee_one_time: string; booking_token_amount: string;
  address: string; pin: LatLng | null;
};

const str = (v: number | null | undefined) => (v == null ? '' : String(v));
function fromListing(l: Listing | null, r: Request): Form {
  const hl = (Array.isArray(l?.highlights) ? (l!.highlights as Highlight[]) : []).slice(0, 3);
  while (hl.length < 3) hl.push({ title: '', description: '' });
  const kind = r.property_type === 'SHARED' ? 'Shared flat' : r.property_type === 'HOME' ? 'Home' : 'Flat';
  return {
    title: l?.title ?? '', display_type: l?.display_type || `${kind} in ${r.city}`, bhk: str(l?.bhk ?? r.bhk), area_sqft: str(l?.area_sqft),
    furnishing: l?.furnishing ?? '', facing: l?.facing ?? '', parking: l?.parking ?? '', floor: str(l?.floor), total_floors: str(l?.total_floors),
    outdoor_spaces: l?.outdoor_spaces ?? '', building_amenities: l?.building_amenities ?? [], in_unit_amenities: l?.in_unit_amenities ?? [],
    tags: l?.tags ?? [], highlights: hl, description: l?.description ?? '',
    rent_monthly: str(l?.rent_monthly), security_deposit: str(l?.security_deposit), maintenance_one_time: str(l?.maintenance_one_time),
    broker_fee_one_time: str(l?.broker_fee_one_time), booking_token_amount: str(l?.booking_token_amount),
    address: l?.address || `${r.address_line}, ${r.locality}, ${r.city} ${r.pincode}`,
    pin: (l?.lat ?? r.lat) != null && (l?.lng ?? r.lng) != null ? { lat: (l?.lat ?? r.lat)!, lng: (l?.lng ?? r.lng)! } : null,
  };
}

/** Mirrors refresh_creator_checklist so the creator sees exactly what's still needed for task (a). */
function missingFields(v: Form, r: Request, rooms: Room[]): string[] {
  const m: string[] = [];
  const need = (ok: unknown, label: string) => { if (!ok) m.push(label); };
  const shared = r.property_type === 'SHARED';
  need(v.title.trim(), 'Title'); need(v.display_type.trim(), 'Display type');
  if (!shared) need(v.bhk, 'BHK');
  need(v.area_sqft, 'Area'); need(v.furnishing, 'Furnishing'); need(v.facing, 'Facing'); need(v.parking.trim(), 'Parking');
  need(v.floor !== '', 'Floor'); need(v.total_floors !== '', 'Total floors');
  if (!shared) need(v.rent_monthly, 'Rent');
  need(v.security_deposit !== '', 'Security amount'); need(v.maintenance_one_time !== '', 'Maintenance');
  if (r.broker_preference === 'WITH_BROKER') need(v.broker_fee_one_time !== '', 'Broker fee');
  need(v.highlights.filter((h) => h.title.trim()).length >= 3, '3 "In a glance" highlights');
  need(v.address.trim(), 'Exact address'); need(v.pin, 'Map pin');
  if (shared) need(rooms.length > 0, 'At least one room');
  return m;
}

const nInt = (s: string) => (s.trim() === '' ? undefined : Math.max(0, Math.round(Number(s))));

/** Task (a): the full listing form for every field shown on S11, + rooms editor for shared flats. */
export function ListingTask({ assignment: a, listing: l, request: r, rooms, onSaved }: {
  assignment: Assignment; listing: Listing | null; request: Request; rooms: Room[]; onSaved: () => void;
}) {
  const shared = r.property_type === 'SHARED';
  const draftKey = `dwello:creator-draft:${a.id}`;
  const server = React.useMemo(() => fromListing(l, r), [l?.updated_at, r.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const { register, control, handleSubmit, watch, reset, setError, formState: { errors, isDirty } } = useForm<Form>({ defaultValues: server });
  const [restoredAt, setRestoredAt] = React.useState<string | null>(null);

  // Resume: restore an unsaved draft kept on this device (newer than the server copy).
  React.useEffect(() => {
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return;
      const d = JSON.parse(raw) as { at: string; values: Form };
      if (!l?.updated_at || d.at > l.updated_at) { reset(d.values, { keepDefaultValues: true }); setRestoredAt(d.at); }
      else localStorage.removeItem(draftKey);
    } catch { /* corrupt draft: ignore */ }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Autosave to this device as they type (debounced) so a dropped connection or closed tab loses nothing.
  React.useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const sub = watch((values) => {
      clearTimeout(t);
      t = setTimeout(() => { try { localStorage.setItem(draftKey, JSON.stringify({ at: new Date().toISOString(), values })); } catch { /* quota */ } }, 600);
    });
    return () => { clearTimeout(t); sub.unsubscribe(); };
  }, [watch, draftKey]);

  const values = watch();
  const missing = missingFields(values, r, rooms);

  const save = useMutation({
    mutationFn: async (v: Form) => {
      const payload: Record<string, unknown> = {
        title: v.title.trim(), display_type: v.display_type.trim(), bhk: shared ? undefined : nInt(v.bhk), area_sqft: nInt(v.area_sqft),
        furnishing: v.furnishing || undefined, facing: v.facing || undefined, parking: v.parking.trim() || undefined,
        floor: nInt(v.floor), total_floors: nInt(v.total_floors), outdoor_spaces: v.outdoor_spaces.trim() || undefined,
        building_amenities: v.building_amenities, in_unit_amenities: v.in_unit_amenities, tags: v.tags,
        highlights: v.highlights.filter((h) => h.title.trim()).map((h) => ({ title: h.title.trim(), description: h.description.trim() })),
        description: v.description.trim() || undefined,
        rent_monthly: shared ? undefined : nInt(v.rent_monthly), security_deposit: nInt(v.security_deposit),
        maintenance_one_time: nInt(v.maintenance_one_time), broker_fee_one_time: r.broker_preference === 'WITH_BROKER' ? nInt(v.broker_fee_one_time) : 0,
        booking_token_amount: nInt(v.booking_token_amount),
      };
      Object.keys(payload).forEach((k) => (payload[k] === undefined || payload[k] === '') && delete payload[k]);
      must(await supabase.rpc('creator_save_listing', { p_assignment: a.id, p: payload as Json }));
      if (v.address.trim() && v.pin) {
        must(await supabase.rpc('creator_set_address', { p_assignment: a.id, p_address: v.address.trim(), p_lat: v.pin.lat, p_lng: v.pin.lng }));
      }
    },
    onSuccess: () => {
      try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
      setRestoredAt(null);
      toast.success(missing.length ? 'Saved. A few details are still needed for this task.' : 'Listing details saved');
      onSaved();
    },
    onError: (e) => toast.error(friendlyError((e as Error).message)),
  });

  const onSubmit = handleSubmit((v) => {
    const bad = v.highlights.findIndex((h) => REVIEW_WORDS.test(`${h.title} ${h.description}`));
    if (bad >= 0) { setError(`highlights.${bad}.description`, { message: 'Describe the property itself. No reviews, ratings or guest quotes.' }); return; }
    if (v.floor && v.total_floors && Number(v.floor) > Number(v.total_floors)) { setError('floor', { message: 'Floor is above the total floors' }); return; }
    save.mutate(v);
  });

  const num = (name: keyof Form, label: string, opts?: { hint?: string; prefix?: boolean }) => (
    <Field label={label} htmlFor={name} error={errors[name]?.message as string | undefined} hint={opts?.hint}>
      <div className="relative">
        {opts?.prefix && <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-muted">₹</span>}
        <Input id={name} type="number" inputMode="numeric" min={0} className={opts?.prefix ? 'pl-8' : undefined} {...register(name)} />
      </div>
    </Field>
  );

  return (
    <div className="flex flex-col gap-7">
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-7">
      {restoredAt && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-primary/30 bg-primary-soft px-4 py-3 text-sm">
          <span>Restored unsaved changes from {formatIST(restoredAt, "d MMM 'at' h:mm a")} on this device.</span>
          <span className="flex gap-2">
            <Button type="button" size="sm" variant="link" onClick={() => { reset(server); setRestoredAt(null); try { localStorage.removeItem(draftKey); } catch { /* ignore */ } }}>Discard</Button>
          </span>
        </div>
      )}

      <Block title="Basics">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Listing title" htmlFor="title" hint='e.g. "The Paradise Palace"'><Input id="title" maxLength={80} {...register('title')} /></Field>
          <Field label="Display type" htmlFor="display_type" hint='Shown on cards, e.g. "Home in Bangalore"'><Input id="display_type" maxLength={60} {...register('display_type')} /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-4">
          <Field label="Property type" htmlFor="ptype"><Input id="ptype" readOnly className="bg-surface-muted" value={r.property_type === 'SHARED' ? 'Shared' : r.property_type === 'HOME' ? 'Home' : 'Flat'} /></Field>
          {!shared && <Field label="BHK" htmlFor="bhk"><Select id="bhk" {...register('bhk')}><option value="">Select</option>{[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n} BHK</option>)}</Select></Field>}
          {num('area_sqft', 'Area (sq ft)')}
          <Field label="Furnishing" htmlFor="furnishing">
            <Select id="furnishing" {...register('furnishing')}>
              <option value="">Select</option><option value="FULLY">Fully furnished</option><option value="SEMI">Semi furnished</option><option value="UNFURNISHED">Unfurnished</option>
            </Select>
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-4">
          <Field label="Facing" htmlFor="facing"><Select id="facing" {...register('facing')}><option value="">Select</option>{FACING.map((f) => <option key={f}>{f}</option>)}</Select></Field>
          <Field label="Parking" htmlFor="parking" hint="e.g. Car & Bike"><Input id="parking" maxLength={60} {...register('parking')} /></Field>
          {num('floor', 'Floor', { hint: '0 = ground' })}
          {num('total_floors', 'Total floors')}
        </div>
        <Field label="Outdoor spaces" htmlFor="outdoor_spaces" hint="e.g. Terrace, Garden"><Input id="outdoor_spaces" maxLength={80} {...register('outdoor_spaces')} /></Field>
      </Block>

      <Block title="Amenities">
        <Controller control={control} name="in_unit_amenities" render={({ field }) => <ChipPicker label="What this place offers (in the home)" options={UNIT_AMENITIES} value={field.value} onChange={field.onChange} allowCustom />} />
        <Controller control={control} name="building_amenities" render={({ field }) => <ChipPicker label="Building amenities" options={BUILDING_AMENITIES} value={field.value} onChange={field.onChange} allowCustom />} />
        <Controller control={control} name="tags" render={({ field }) => <ChipPicker label="Search filters" options={TAGS.map((t) => t[0])} labels={Object.fromEntries(TAGS)} value={field.value} onChange={field.onChange} />} />
      </Block>

      <Block title='"In a glance" highlights' hint="Exactly 3, in your own words about the property. No reviews, ratings or guest quotes; the server rejects them.">
        <div className="flex flex-col gap-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="grid gap-2 rounded-card border border-line p-3 sm:grid-cols-[1fr_2fr]">
              <Input aria-label={`Highlight ${i + 1} title`} placeholder={['In Sector 42, near Golf Course Road', 'Work-ready private studio', 'Natural light all day'][i]} maxLength={60} {...register(`highlights.${i}.title`)} />
              <div>
                <Input aria-label={`Highlight ${i + 1} description`} placeholder="One line of detail" maxLength={160} {...register(`highlights.${i}.description`)} />
                {errors.highlights?.[i]?.description && <p role="alert" className="mt-1 text-xs text-danger">{errors.highlights[i]!.description!.message}</p>}
              </div>
            </div>
          ))}
        </div>
        <Field label="Description (optional)" htmlFor="description"><Textarea id="description" maxLength={2000} {...register('description')} /></Field>
      </Block>

      <Block title="Pricing" hint="Display-only listing facts. Dwello never collects rent, deposits, tokens or fees from tenants.">
        <div className="grid gap-4 sm:grid-cols-3">
          {!shared && num('rent_monthly', 'Rent / month', { prefix: true })}
          {num('security_deposit', 'Security amount', { prefix: true, hint: shared ? 'Default; each room has its own' : 'Refundable' })}
          {num('maintenance_one_time', 'Maintenance (one time)', { prefix: true, hint: 'Enter 0 if none' })}
          {r.broker_preference === 'WITH_BROKER' && num('broker_fee_one_time', 'Broker fee (one time)', { prefix: true, hint: 'Enter 0 if none' })}
          {num('booking_token_amount', 'Token amount (optional)', { prefix: true, hint: 'Shown as a fact only' })}
        </div>
      </Block>

      <Block title="Exact address & map pin" hint="Tenants see the locality on the map. The exact address is used for visits.">
        <Field label="Exact address" htmlFor="address"><Input id="address" maxLength={200} {...register('address')} /></Field>
        <Controller control={control} name="pin" render={({ field }) => <PinPicker value={field.value} onChange={field.onChange} />} />
      </Block>

      <div className="sticky bottom-[calc(4rem+76px)] z-10 flex flex-wrap items-center justify-between gap-3 rounded-card border border-line bg-white p-3 shadow-card md:bottom-[88px]">
        <p className="min-w-0 flex-1 text-sm" aria-live="polite">
          {missing.length ? <><span className="text-ink-muted">Still needed: </span>{missing.join(', ')}</> : <span className="text-success">Everything for this task is filled in.</span>}
        </p>
        <Button type="submit" loading={save.isPending}>{isDirty || restoredAt ? 'Save details' : 'Save'}</Button>
      </div>
    </form>
    {/* Outside the listing <form> so Enter in a room field never submits the listing. */}
    {shared && (l ? <RoomsEditor listingId={l.id} rooms={rooms} defaultDeposit={nInt(values.security_deposit)} onChanged={onSaved} />
      : <p className="text-sm text-ink-muted">Save once to start adding rooms for this shared flat.</p>)}
    </div>
  );
}

function Block({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-4">
      <legend className="mb-1"><span className="text-[16px] font-medium text-ink">{title}</span>{hint && <span className="mt-0.5 block text-sm text-ink-muted">{hint}</span>}</legend>
      {children}
    </fieldset>
  );
}

function ChipPicker({ label, options, value, onChange, labels, allowCustom }: {
  label: string; options: string[]; value: string[]; onChange: (v: string[]) => void; labels?: Record<string, string>; allowCustom?: boolean;
}) {
  const [custom, setCustom] = React.useState('');
  const all = [...new Set([...options, ...value])];
  const addCustom = () => { const c = custom.trim(); if (c && !value.includes(c)) onChange([...value, c]); setCustom(''); };
  return (
    <div>
      <p className="text-sm font-medium text-ink">{label}</p>
      <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label={label}>
        {all.map((o) => {
          const on = value.includes(o);
          return (
            <button key={o} type="button" aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== o) : [...value, o])}
              className={cn('inline-flex h-10 items-center gap-1 rounded-full border px-3.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                on ? 'border-primary bg-primary-soft text-primary' : 'border-[#BDBDBD] hover:border-ink')}>
              {on && <Check className="h-3.5 w-3.5" aria-hidden />}{labels?.[o] ?? o}
            </button>
          );
        })}
        {allowCustom && (
          <span className="inline-flex items-center gap-1">
            <Input aria-label={`Add another to ${label}`} placeholder="Add other" value={custom} maxLength={40} className="h-10 w-36 text-sm"
              onChange={(e) => setCustom(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCustom(); } }} />
            <Button type="button" size="sm" variant="ghost" onClick={addCustom} disabled={!custom.trim()} aria-label="Add">+</Button>
          </span>
        )}
      </div>
    </div>
  );
}

type RoomDraft = { name: string; rent: string; deposit: string; once: string; amenities: string[] };
const emptyRoom = (deposit?: number): RoomDraft => ({ name: '', rent: '', deposit: deposit != null ? String(deposit) : '', once: '', amenities: [] });

/** Shared flats (S05/S12): name, rent, deposit, one-time charge, amenities per room. */
function RoomsEditor({ listingId, rooms, defaultDeposit, onChanged }: { listingId: string; rooms: Room[]; defaultDeposit?: number; onChanged: () => void }) {
  const [editing, setEditing] = React.useState<string | 'new' | null>(rooms.length ? null : 'new');
  const [draft, setDraft] = React.useState<RoomDraft>(emptyRoom(defaultDeposit));
  const upsert = useMutation({
    mutationFn: async (id: string | null) => {
      if (!draft.name.trim()) throw new Error('Give the room a name, e.g. "Master Bedroom 1"');
      if (!(Number(draft.rent) > 0)) throw new Error('Enter the monthly rent for this room');
      return must(await supabase.rpc('creator_upsert_room', { p_listing: listingId, p: {
        ...(id ? { id } : {}), name: draft.name.trim(), rent_monthly: Math.round(Number(draft.rent)),
        security_deposit: Math.round(Number(draft.deposit) || 0), one_time_charge: Math.round(Number(draft.once) || 0), amenities: draft.amenities,
      } }));
    },
    onSuccess: (_d, id) => { toast.success(id ? 'Room updated' : 'Room added'); setEditing(null); setDraft(emptyRoom(defaultDeposit)); onChanged(); },
    onError: (e) => toast.error(friendlyError((e as Error).message)),
  });
  const del = useMutation({
    mutationFn: async (id: string) => must(await supabase.from('rooms').delete().eq('id', id)),
    onSuccess: () => { toast.success('Room removed'); onChanged(); },
  });
  const edit = (rm: Room) => { setEditing(rm.id); setDraft({ name: rm.name, rent: String(rm.rent_monthly), deposit: String(rm.security_deposit), once: String(rm.one_time_charge), amenities: rm.amenities }); };

  const form = (id: string | null) => (
    <div className="flex flex-col gap-3 rounded-card border border-primary/40 bg-primary-soft/30 p-4">
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Room name" htmlFor="rm-name"><Input id="rm-name" placeholder="Master Bedroom 1" maxLength={40} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
        <Field label="Rent / month" htmlFor="rm-rent"><Input id="rm-rent" type="number" inputMode="numeric" value={draft.rent} onChange={(e) => setDraft({ ...draft, rent: e.target.value })} /></Field>
        <Field label="Deposit" htmlFor="rm-dep"><Input id="rm-dep" type="number" inputMode="numeric" value={draft.deposit} onChange={(e) => setDraft({ ...draft, deposit: e.target.value })} /></Field>
        <Field label="One-time charge" htmlFor="rm-once"><Input id="rm-once" type="number" inputMode="numeric" value={draft.once} onChange={(e) => setDraft({ ...draft, once: e.target.value })} /></Field>
      </div>
      <ChipPicker label="Amenities included" options={ROOM_AMENITIES} value={draft.amenities} onChange={(v) => setDraft({ ...draft, amenities: v })} allowCustom />
      <div className="flex justify-end gap-2">
        {(rooms.length > 0 || id) && <Button type="button" variant="link" onClick={() => { setEditing(null); setDraft(emptyRoom(defaultDeposit)); }}><X className="h-4 w-4" aria-hidden />Cancel</Button>}
        <Button type="button" loading={upsert.isPending} onClick={() => upsert.mutate(id)}>{id ? 'Save room' : 'Add room'}</Button>
      </div>
    </div>
  );

  return (
    <section className="flex flex-col gap-3 border-t border-line pt-6" aria-labelledby="rooms-h">
      <div><h3 id="rooms-h" className="text-[16px] font-medium">Rooms</h3><p className="text-sm text-ink-muted">Each room has its own price; tenants pick one (S12). The card shows the cheapest room.</p></div>
      <ul className="flex flex-col gap-2">
        {rooms.map((rm) => editing === rm.id ? <li key={rm.id}>{form(rm.id)}</li> : (
          <li key={rm.id} className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-line px-4 py-3 text-sm">
            <span className="min-w-0">
              <span className="block text-body text-ink">{rm.name}</span>
              <span className="text-ink-muted">{formatINR(rm.rent_monthly)}/month · deposit {formatINR(rm.security_deposit)} · one-time {formatINR(rm.one_time_charge)}{rm.amenities.length ? ` · ${rm.amenities.join(', ')}` : ''}</span>
            </span>
            <span className="flex gap-1">
              <Button type="button" variant="ghost" size="icon" aria-label={`Edit ${rm.name}`} onClick={() => edit(rm)}><Pencil className="h-4 w-4" /></Button>
              <Button type="button" variant="ghost" size="icon" aria-label={`Delete ${rm.name}`} loading={del.isPending && del.variables === rm.id} onClick={() => del.mutate(rm.id)}><Trash2 className="h-4 w-4" /></Button>
            </span>
          </li>
        ))}
      </ul>
      {editing === 'new' ? form(null) : editing === null && (
        <Button type="button" variant="secondary" className="self-start" onClick={() => { setDraft(emptyRoom(defaultDeposit)); setEditing('new'); }}><Plus className="h-4 w-4" aria-hidden />Add a room</Button>
      )}
    </section>
  );
}
