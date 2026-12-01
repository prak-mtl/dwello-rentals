import * as React from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { addDays, format, parseISO } from 'date-fns';
import { Banknote, Building2, ChevronLeft, Home, Users } from 'lucide-react';
import * as RadioGroup from '@radix-ui/react-radio-group';
import { supabase } from '@/lib/supabase';
import { cn, istInstant, todayIST } from '@/lib/utils';
import { Button, Field, Input, Select } from '@/components/ui';
import { PinPicker } from '@/components/map/PinPicker';
import { SERVICE_LOCALITIES } from '@/features/auth/RolePicker';
import { MonthCalendar } from '@/features/search/MonthCalendar';
import { usePlaces } from '@/features/search/api';
import { must } from './rows';

const CITY_FOR: Record<string, string> = {
  Koramangala: 'Bangalore', 'HSR Layout': 'Bangalore', Indiranagar: 'Bangalore', Whitefield: 'Bangalore',
  'Sector 42': 'Gurugram', Dwarka: 'Delhi',
};
/** On-site visit slots, 9:00 AM – 7:00 PM IST, every 30 minutes. */
const SLOTS = Array.from({ length: 21 }, (_, i) => {
  const h = 9 + Math.floor(i / 2); const m = i % 2 ? 30 : 0;
  return { value: `${String(h).padStart(2, '0')}:${m ? '30' : '00'}`, label: format(new Date(2000, 0, 1, h, m), 'h:mm a') };
});
const FEE_NOTICE = 'You’ll pay ₹1,500 to the Dwello content creator during the on-site visit.';

const schema = z.object({
  address_line: z.string().trim().min(5, 'Enter the full address (house no., building, street)').max(200),
  locality_choice: z.string().min(1, 'Choose a locality'),
  locality_other: z.string().trim().max(60).optional(),
  city: z.string().trim().min(2, 'Enter the city').max(60),
  pincode: z.string().trim().regex(/^[1-9][0-9]{5}$/, 'Enter a valid 6-digit pincode'),
  pin: z.object({ lat: z.number(), lng: z.number() }).nullable(),
  property_type: z.enum(['HOME', 'FLAT', 'SHARED'], { required_error: 'Choose a property type' }),
  bhk: z.number().int().min(1).max(10).nullable(),
  available_from: z.string().min(1, 'Choose a date'),
  onsite_date: z.string({ required_error: 'Choose a date' }).min(1, 'Choose a date'),
  onsite_time: z.string({ required_error: 'Choose a time' }).min(1, 'Choose a time'),
  broker_preference: z.enum(['WITH_BROKER', 'WITHOUT_BROKER'], { required_error: 'Choose how you want to rent it out' }),
}).superRefine((v, ctx) => {
  if (v.locality_choice === 'other' && !v.locality_other) ctx.addIssue({ code: 'custom', path: ['locality_other'], message: 'Enter the locality' });
  if (v.property_type && v.property_type !== 'SHARED' && !v.bhk) ctx.addIssue({ code: 'custom', path: ['bhk'], message: 'Select the number of bedrooms' });
  if (v.available_from && v.available_from < todayIST()) ctx.addIssue({ code: 'custom', path: ['available_from'], message: 'Date cannot be in the past' });
  if (v.onsite_date && v.onsite_time) {
    const [h, m] = v.onsite_time.split(':').map(Number);
    if (istInstant(v.onsite_date, h, m).getTime() < Date.now() + 2 * 3600_000)
      ctx.addIssue({ code: 'custom', path: ['onsite_time'], message: 'Pick a time at least 2 hours from now' });
  }
});
type FormValues = z.infer<typeof schema>;

/**
 * BR-001: "List your property" is the owner's ONLY input: address, type, BHK, dates and broker preference.
 * Everything else (photos, price, amenities, description) is created on-site by the content creator.
 */
export function OwnerRequestForm() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const places = usePlaces();
  const { register, handleSubmit, control, watch, setValue, formState: { errors } } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { locality_choice: '', city: '', pincode: '', available_from: todayIST(), bhk: null, pin: null, onsite_date: '', onsite_time: '' },
  });
  const ptype = watch('property_type');
  const locality = watch('locality_choice');
  const onsiteDate = watch('onsite_date');
  const center = React.useMemo(() => {
    const p = places.data?.find((x) => x.kind === 'locality' && x.name === locality);
    return p?.lat != null && p.lng != null ? { lat: p.lat, lng: p.lng } : null;
  }, [places.data, locality]);

  const submit = useMutation({
    mutationFn: async (v: FormValues) => {
      const [h, m] = v.onsite_time.split(':').map(Number);
      return must(await supabase.rpc('submit_owner_request', {
        p_address_line: v.address_line,
        p_locality: v.locality_choice === 'other' ? v.locality_other! : v.locality_choice,
        p_city: v.city,
        p_pincode: v.pincode,
        p_property_type: v.property_type,
        p_bhk: (v.property_type === 'SHARED' ? null : v.bhk) as number,
        p_available_from: v.available_from,
        p_preferred_onsite_datetime: istInstant(v.onsite_date, h, m).toISOString(),
        p_broker_preference: v.broker_preference,
        p_lat: v.pin?.lat, p_lng: v.pin?.lng,
      }));
    },
    onSuccess: (r) => {
      toast.success(r.status === 'UNASSIGNED' ? 'Request received. Dwello will assign a content creator shortly.' : "Request submitted. We're finding a content creator near you.");
      qc.invalidateQueries({ queryKey: ['owner'] });
      navigate('/owner');
    },
  });

  const err = (k: keyof FormValues) => errors[k]?.message as string | undefined;
  const now = Date.now() + 2 * 3600_000;
  const slotDisabled = (t: string) => { if (!onsiteDate) return true; const [h, m] = t.split(':').map(Number); return istInstant(onsiteDate, h, m).getTime() < now; };

  return (
    <div className="mx-auto max-w-3xl px-4 pb-16 pt-6 sm:px-8 md:pt-10">
      <Link to="/owner" className="inline-flex min-h-[44px] items-center gap-1 text-sm text-ink-muted hover:text-ink"><ChevronLeft className="h-4 w-4" aria-hidden />My properties</Link>
      <h1 className="mt-2 text-[28px] leading-9 text-ink">List your property</h1>
      <p className="mt-1 text-body text-ink-muted">Just the basics. A Dwello content creator visits, photographs, verifies and publishes it for you.</p>

      <div role="note" className="mt-6 flex items-start gap-3 rounded-card border border-teal-line bg-teal-bg p-4 text-sm text-teal-fg">
        <Banknote className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
        <p className="font-medium">{FEE_NOTICE}</p>
      </div>

      <form onSubmit={handleSubmit((v) => submit.mutate(v))} noValidate className="mt-8 flex flex-col gap-8">
        <Group title="Where is it?">
          <Field label="Address" htmlFor="address_line" error={err('address_line')}>
            <Input id="address_line" autoComplete="street-address" placeholder="Flat / house no., building, street" aria-invalid={!!errors.address_line} {...register('address_line')} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Locality" htmlFor="locality_choice" error={err('locality_choice')}>
              <Select id="locality_choice" aria-invalid={!!errors.locality_choice} {...register('locality_choice', {
                onChange: (e) => { const c = CITY_FOR[e.target.value]; if (c) setValue('city', c, { shouldValidate: true }); },
              })}>
                <option value="">Select</option>
                {SERVICE_LOCALITIES.map((l) => <option key={l} value={l}>{l}</option>)}
                <option value="other">Other…</option>
              </Select>
            </Field>
            <Field label="City" htmlFor="city" error={err('city')}>
              <Input id="city" autoComplete="address-level2" aria-invalid={!!errors.city} {...register('city')} />
            </Field>
            <Field label="Pincode" htmlFor="pincode" error={err('pincode')}>
              <Input id="pincode" inputMode="numeric" autoComplete="postal-code" maxLength={6} aria-invalid={!!errors.pincode} {...register('pincode')} />
            </Field>
          </div>
          {locality === 'other' && (
            <Field label="Locality name" htmlFor="locality_other" error={err('locality_other')}
              hint="We'll still take your request. It may take longer to find a content creator outside our current areas.">
              <Input id="locality_other" {...register('locality_other')} />
            </Field>
          )}
          <div>
            <p className="mb-2 text-sm font-medium text-ink">Drop a pin <span className="font-normal text-ink-muted">(optional, helps the creator find you)</span></p>
            <Controller control={control} name="pin" render={({ field }) => <PinPicker value={field.value} onChange={field.onChange} center={center} />} />
          </div>
        </Group>

        <Group title="About the property">
          <Controller control={control} name="property_type" render={({ field }) => (
            <BigRadio label="Property type" value={field.value} onChange={(v) => { field.onChange(v); if (v === 'SHARED') setValue('bhk', null); }} error={err('property_type')}
              className="sm:grid-cols-3" options={[
                { value: 'HOME', title: 'Home', body: 'Independent house or villa', icon: Home },
                { value: 'FLAT', title: 'Flat', body: 'Apartment in a building', icon: Building2 },
                { value: 'SHARED', title: 'Shared', body: 'Rooms rented separately', icon: Users },
              ]} />
          )} />
          {ptype && ptype !== 'SHARED' && (
            <Controller control={control} name="bhk" render={({ field }) => (
              <fieldset>
                <legend className="mb-2 text-sm font-medium text-ink">Bedrooms</legend>
                <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Bedrooms">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button key={n} type="button" role="radio" aria-checked={field.value === n} onClick={() => field.onChange(n)}
                      className={cn('h-11 rounded-full border px-5 text-body transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                        field.value === n ? 'border-primary bg-primary-soft text-primary' : 'border-[#BDBDBD] hover:border-ink')}>
                      {n}{n === 5 ? '+' : ''} BHK
                    </button>
                  ))}
                </div>
                {errors.bhk && <p role="alert" className="mt-1.5 text-xs text-danger">{err('bhk')}</p>}
              </fieldset>
            )} />
          )}
          <Field label="Available from" htmlFor="available_from" error={err('available_from')} className="sm:max-w-[280px]">
            <Input id="available_from" type="date" min={todayIST()} aria-invalid={!!errors.available_from} {...register('available_from')} />
          </Field>
        </Group>

        <Group title="Preferred on-site visit" hint="The content creator visits at this time to verify, photograph and list your property. Times are IST.">
          <div className="grid gap-6 md:grid-cols-[320px_1fr]">
            <Controller control={control} name="onsite_date" render={({ field }) => (
              <div>
                <MonthCalendar value={field.value || undefined} onChange={(d) => { field.onChange(d); setValue('onsite_time', ''); }}
                  minDate={todayIST()} maxDate={format(addDays(parseISO(todayIST()), 30), 'yyyy-MM-dd')} />
                {errors.onsite_date && <p role="alert" className="mt-1.5 text-xs text-danger">{err('onsite_date')}</p>}
              </div>
            )} />
            <Controller control={control} name="onsite_time" render={({ field }) => (
              <div>
                <p className="mb-2 text-sm font-medium text-ink">{onsiteDate ? `Time on ${format(parseISO(onsiteDate), 'EEE, d MMM')}` : 'Pick a date first'}</p>
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="On-site visit time">
                  {SLOTS.map((s) => {
                    const dis = slotDisabled(s.value); const on = field.value === s.value;
                    return (
                      <button key={s.value} type="button" role="radio" aria-checked={on} disabled={dis} onClick={() => field.onChange(s.value)}
                        className={cn('min-h-[44px] rounded-input border text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                          dis ? 'cursor-not-allowed border-line text-ink-muted/50' : on ? 'border-primary bg-primary-soft font-semibold text-primary' : 'border-line hover:border-ink/40')}>
                        {s.label}
                      </button>
                    );
                  })}
                </div>
                {errors.onsite_time && <p role="alert" className="mt-1.5 text-xs text-danger">{err('onsite_time')}</p>}
              </div>
            )} />
          </div>
        </Group>

        <Group title="How do you want to rent it out?">
          <Controller control={control} name="broker_preference" render={({ field }) => (
            <BigRadio label="Broker preference" value={field.value} onChange={field.onChange} error={err('broker_preference')} className="sm:grid-cols-2" large
              options={[
                { value: 'WITH_BROKER', title: 'With a Broker', body: 'A Dwello agent finds and brings tenants.' },
                { value: 'WITHOUT_BROKER', title: 'Without a Broker', body: 'Tenants reserve visits with you directly.' },
              ]} />
          )} />
        </Group>

        <div className="flex flex-col-reverse items-stretch gap-3 border-t border-line pt-6 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-ink-muted">{FEE_NOTICE} No online payment.</p>
          <div className="flex justify-end gap-3">
            <Button type="button" variant="link" onClick={() => navigate('/owner')}>Cancel</Button>
            <Button type="submit" size="lg" loading={submit.isPending}>Submit request</Button>
          </div>
        </div>
      </form>
    </div>
  );
}

function Group({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-4" aria-label={title}>
      <div><h2 className="text-[18px] font-medium leading-6 text-ink">{title}</h2>{hint && <p className="mt-1 text-sm text-ink-muted">{hint}</p>}</div>
      {children}
    </section>
  );
}

type Opt<T extends string> = { value: T; title: string; body: string; icon?: typeof Home };
/** Large radio cards (S16 card language): selected = primary outline + primary-soft fill. */
function BigRadio<T extends string>({ label, value, onChange, options, error, className, large }: {
  label: string; value: T | undefined; onChange: (v: T) => void; options: Opt<T>[]; error?: string; className?: string; large?: boolean;
}) {
  return (
    <div>
      <RadioGroup.Root value={value} onValueChange={(v) => onChange(v as T)} aria-label={label} className={cn('grid gap-3', className)}>
        {options.map((o) => (
          <RadioGroup.Item key={o.value} value={o.value}
            className={cn('flex items-start gap-4 rounded-[20px] border bg-white text-left transition-colors',
              large ? 'min-h-[132px] p-6' : 'p-4',
              'border-[#D0D0D0] hover:border-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
              'data-[state=checked]:border-2 data-[state=checked]:border-primary data-[state=checked]:bg-primary-soft/50')}>
            <span aria-hidden className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border-2 border-ink bg-white">
              <RadioGroup.Indicator className="h-2.5 w-2.5 rounded-full bg-primary" />
            </span>
            <span className="min-w-0">
              <span className={cn('flex items-center gap-2 text-ink', large ? 'text-[20px] leading-7' : 'text-body font-medium')}>
                {o.icon && <o.icon className="h-5 w-5 text-ink-muted" strokeWidth={1.5} aria-hidden />}{o.title}
              </span>
              <span className={cn('mt-1 block text-ink-muted', large ? 'text-[15px]' : 'text-sm')}>{o.body}</span>
            </span>
          </RadioGroup.Item>
        ))}
      </RadioGroup.Root>
      {error && <p role="alert" className="mt-1.5 text-xs text-danger">{error}</p>}
    </div>
  );
}
