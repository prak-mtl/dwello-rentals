import * as React from 'react';
import { cn } from '@/lib/utils';

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => (
    <input ref={ref}
      className={cn('h-12 w-full rounded-input border border-line bg-white px-3.5 text-body text-ink placeholder:text-ink-muted',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:border-primary',
        'disabled:bg-surface-muted disabled:text-ink-muted aria-[invalid=true]:border-danger', className)}
      {...props} />
  ),
);
Input.displayName = 'Input';

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...props }, ref) => (
    <textarea ref={ref}
      className={cn('min-h-[120px] w-full rounded-input border border-line bg-white px-3.5 py-3 text-body text-ink placeholder:text-ink-muted',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-[invalid=true]:border-danger', className)}
      {...props} />
  ),
);
Textarea.displayName = 'Textarea';

export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, children, ...props }, ref) => (
    <select ref={ref}
      className={cn('h-12 w-full rounded-input border border-line bg-white px-3 text-body text-ink',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-[invalid=true]:border-danger', className)}
      {...props}>{children}</select>
  ),
);
Select.displayName = 'Select';

export function Label({ className, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn('text-sm font-medium text-ink', className)} {...props} />;
}

/** Label + control + hint/error, wired for a11y. */
export function Field({ label, htmlFor, error, hint, children, className }: {
  label: React.ReactNode; htmlFor: string; error?: string; hint?: React.ReactNode; children: React.ReactNode; className?: string;
}) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {error ? <p id={`${htmlFor}-error`} role="alert" className="text-xs text-danger">{error}</p>
        : hint ? <p className="text-xs text-ink-muted">{hint}</p> : null}
    </div>
  );
}

/**
 * S21–S23 outlined input with the label sitting inside, above the value
 * ("Full name on ID", "Enter your new email address", "Enter OTP").
 */
export const FloatingInput = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement> & {
  label: string; error?: string; prefix?: React.ReactNode;
}>(({ label, error, prefix, id, className, ...props }, ref) => (
  <div className={cn('w-full', className)}>
    <div className={cn('flex h-[54px] w-full flex-col justify-center rounded-[12px] border bg-white px-4 transition-shadow',
      'focus-within:ring-2 focus-within:ring-primary', error ? 'border-danger' : 'border-[#3D3D3D]',
      props.disabled && 'border-line bg-surface-muted')}>
      <label htmlFor={id} className="text-[11px] leading-4 text-ink-muted">{label}</label>
      <div className="flex items-center gap-1">
        {prefix && <span className="text-body leading-6 text-ink">{prefix}</span>}
        <input ref={ref} id={id} aria-invalid={!!error || undefined} aria-describedby={error ? `${id}-error` : undefined}
          className="w-full min-w-0 bg-transparent text-body leading-6 text-ink placeholder:text-ink-muted/70 outline-none focus:outline-none focus-visible:outline-none focus-visible:ring-0 focus-visible:ring-offset-0 disabled:text-ink-muted" {...props} />
      </div>
    </div>
    {error && <p id={`${id}-error`} role="alert" className="mt-1.5 text-xs text-danger">{error}</p>}
  </div>
));
FloatingInput.displayName = 'FloatingInput';
