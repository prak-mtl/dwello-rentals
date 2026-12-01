import * as React from 'react';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import * as SliderPrimitive from '@radix-ui/react-slider';
import * as RadioGroup from '@radix-ui/react-radio-group';
import { AlertCircle, Loader2 } from 'lucide-react';
import { cn, initials } from '@/lib/utils';
import { avatarUrl } from '@/lib/media';
import { Button } from './button';

export type PillTone = 'success' | 'info' | 'neutral' | 'warn' | 'danger' | 'primary';
/**
 * Status Pill (S14/S03): soft fill + 1px tone outline, fully rounded. Always carries text,
 * so colour is never the only signal. `md` is the card size from the designs; `sm` is for dense tables.
 */
export function StatusPill({ tone = 'neutral', size = 'sm', children, className }: {
  tone?: PillTone; size?: 'sm' | 'md'; children: React.ReactNode; className?: string;
}) {
  const tones: Record<PillTone, string> = {
    success: 'border-[#079455] bg-success-soft text-success',
    info: 'border-[#2E6FD8] bg-info-soft text-[#1B3F86]',
    neutral: 'border-[#475467] bg-neutral-soft text-ink',
    warn: 'border-[#DC6803] bg-warn-soft text-warn',
    danger: 'border-danger bg-danger-soft text-ink',
    primary: 'border-primary bg-primary-soft text-primary',
  };
  const sizes = { sm: 'px-2.5 py-0.5 text-xs font-medium', md: 'h-8 px-4 text-sm' };
  return <span className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-full border', sizes[size], tones[tone], className)}>{children}</span>;
}

export function Switch({ className, ...props }: React.ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root className={cn('peer inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors',
      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60',
      'data-[state=checked]:bg-primary data-[state=unchecked]:bg-line', className)} {...props}>
      <SwitchPrimitive.Thumb className="pointer-events-none block h-6 w-6 rounded-full bg-white shadow transition-transform data-[state=checked]:translate-x-5 data-[state=unchecked]:translate-x-0" />
    </SwitchPrimitive.Root>
  );
}

export function RangeSlider({ className, ...props }: React.ComponentPropsWithoutRef<typeof SliderPrimitive.Root>) {
  const count = (props.value ?? props.defaultValue ?? [0]).length;
  return (
    <SliderPrimitive.Root className={cn('relative flex h-6 w-full touch-none select-none items-center', className)} {...props}>
      <SliderPrimitive.Track className="relative h-1 w-full grow rounded-full bg-line">
        <SliderPrimitive.Range className="absolute h-full rounded-full bg-primary" />
      </SliderPrimitive.Track>
      {Array.from({ length: count }).map((_, i) => (
        <SliderPrimitive.Thumb key={i} aria-label={i === 0 ? 'Minimum' : 'Maximum'}
          className="block h-6 w-6 rounded-full border-2 border-primary bg-white shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary" />
      ))}
    </SliderPrimitive.Root>
  );
}

export const RadioCards = RadioGroup.Root;
/** Selectable card; selected = primary-soft bg + primary border (S05/S12). */
export function RadioCard({ className, children, ...props }: React.ComponentPropsWithoutRef<typeof RadioGroup.Item>) {
  return (
    <RadioGroup.Item className={cn('flex w-full items-start gap-3 rounded-card border border-line bg-white p-4 text-left transition-colors',
      'hover:border-ink/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
      'data-[state=checked]:border-primary data-[state=checked]:bg-primary-soft', className)} {...props}>
      <span aria-hidden className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border-2 border-ink-muted data-[state=checked]:border-primary group-data-[state=checked]:border-primary">
        <RadioGroup.Indicator className="h-2.5 w-2.5 rounded-full bg-primary" />
      </span>
      <span className="min-w-0 flex-1">{children}</span>
    </RadioGroup.Item>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn('animate-pulse rounded-card bg-surface-band', className)} />;
}

export function Spinner({ className, label = 'Loading' }: { className?: string; label?: string }) {
  return <div role="status" className={cn('flex items-center justify-center p-8 text-ink-muted', className)}>
    <Loader2 className="h-6 w-6 animate-spin" aria-hidden /><span className="sr-only">{label}</span></div>;
}

export function EmptyState({ illustration, title, body, action, className }: {
  illustration?: React.ReactNode; title: string; body?: React.ReactNode; action?: React.ReactNode; className?: string;
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-3 px-6 py-12 text-center', className)}>
      {illustration}
      <h3 className="text-h3">{title}</h3>
      {body && <p className="max-w-sm text-sm text-ink-muted">{body}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ error, onRetry, className }: { error: unknown; onRetry?: () => void; className?: string }) {
  return (
    <div role="alert" className={cn('flex flex-col items-center gap-3 px-6 py-10 text-center', className)}>
      <AlertCircle className="h-8 w-8 text-danger" aria-hidden />
      <p className="text-sm text-ink">{error instanceof Error ? error.message : 'Something went wrong.'}</p>
      {onRetry && <Button variant="secondary" size="sm" onClick={onRetry}>Try again</Button>}
    </div>
  );
}

/**
 * Photo, or initials on a circle. `tone="teal"` is the S20/S24 account avatar: one initial on a teal circle.
 */
export function Avatar({ first, last, src, size = 40, className, tone = 'ink' }: {
  first?: string | null; last?: string | null; src?: string | null; size?: number; className?: string; tone?: 'ink' | 'teal';
}) {
  const url = avatarUrl(src);
  return (
    <span className={cn('inline-grid shrink-0 place-items-center overflow-hidden rounded-full text-white',
      tone === 'teal' ? 'bg-[#4A8D9D] font-normal' : 'bg-ink font-semibold', className)}
      style={{ width: size, height: size, fontSize: tone === 'teal' ? size * 0.26 : size * 0.38 }}>
      {url ? <img src={url} alt="" className="h-full w-full object-cover" loading="lazy" />
        : tone === 'teal' ? (first?.trim()?.[0] ?? '?').toUpperCase() : initials(first, last)}
    </span>
  );
}

/** "Details" table rows (S09 style) */
export function DetailRows({ rows, className }: { rows: [React.ReactNode, React.ReactNode][]; className?: string }) {
  return (
    <dl className={cn('divide-y divide-line rounded-card border border-line', className)}>
      {rows.map(([k, v], i) => (
        <div key={i} className="flex items-start justify-between gap-4 px-4 py-3 text-sm">
          <dt className="text-ink-muted">{k}</dt><dd className="text-right font-medium text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function PageHeader({ title, subtitle, actions, className }: { title: React.ReactNode; subtitle?: React.ReactNode; actions?: React.ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-wrap items-end justify-between gap-4', className)}>
      <div><h1 className="text-display">{title}</h1>{subtitle && <p className="mt-1 text-sm text-ink-muted">{subtitle}</p>}</div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}
