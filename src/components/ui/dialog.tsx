import * as React from 'react';
import * as D from '@radix-ui/react-dialog';
import { X, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

export const Dialog = D.Root;
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

type DialogLayout = 'default' | 'centered' | 'plain';

/**
 * Centered white modal, 16px radius, 40% black overlay. Full-screen sheet below sm.
 * - `default`: left-aligned title row with a divider (S05, S17).
 * - `centered`: S15 auth style: centered title + optional subtitle, circled ✕ top-right, no divider.
 * - `plain`: S16 style: left title, circled ✕, no divider.
 */
export function DialogContent({ className, children, title, description, subtitle, hideTitle, size = 'md', layout = 'default', ...props }:
  React.ComponentPropsWithoutRef<typeof D.Content> & {
    title: React.ReactNode; description?: React.ReactNode; subtitle?: React.ReactNode; hideTitle?: boolean;
    size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl'; layout?: DialogLayout;
  }) {
  const width = { xs: 'sm:max-w-[400px]', sm: 'sm:max-w-[440px]', md: 'sm:max-w-[560px]', lg: 'sm:max-w-[836px]', xl: 'sm:max-w-[1040px]' }[size];
  const circled = layout !== 'default';
  const close = (
    <D.Close aria-label="Close"
      className={cn('grid h-11 w-11 shrink-0 place-items-center rounded-full text-ink hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        layout === 'centered' ? 'absolute right-3 top-3' : '-mr-3')}>
      {circled ? <XCircle className="h-5 w-5" strokeWidth={1.5} aria-hidden /> : <X className="h-5 w-5" aria-hidden />}
    </D.Close>
  );
  return (
    <D.Portal>
      <D.Overlay className="fixed inset-0 z-50 bg-black/40 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
      <D.Content
        className={cn('fixed z-50 flex flex-col bg-white shadow-pop focus:outline-none',
          'inset-0 sm:inset-auto sm:left-1/2 sm:top-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 sm:max-h-[90vh] sm:w-[calc(100%-32px)] sm:rounded-modal',
          layout === 'centered' && 'sm:rounded-[24px]',
          'data-[state=open]:animate-in data-[state=open]:fade-in-0 sm:data-[state=open]:zoom-in-95', width, className)}
        {...props}>
        {layout === 'centered' ? (
          <div className={cn('relative px-12 pb-2 pt-10 text-center', hideTitle && 'sr-only')}>
            <D.Title className="text-[22px] font-normal leading-[30px] tracking-[-0.01em] text-ink">{title}</D.Title>
            {subtitle && <D.Description className="mx-auto mt-2 max-w-[320px] text-sm text-ink-muted">{subtitle}</D.Description>}
            {close}
          </div>
        ) : (
          <div className={cn('flex items-center justify-between gap-4 px-6', layout === 'plain' ? 'pb-2 pt-6' : 'border-b border-line py-4', hideTitle && 'sr-only')}>
            <D.Title className={cn(layout === 'plain' ? 'text-[22px] font-normal leading-[30px] tracking-[-0.01em]' : 'text-h3')}>{title}</D.Title>
            {close}
          </div>
        )}
        {!(layout === 'centered' && subtitle) && (
          <D.Description className="sr-only">{description ?? (typeof subtitle === 'string' ? subtitle : typeof title === 'string' ? title : 'Dialog')}</D.Description>
        )}
        <div className="flex-1 overflow-y-auto">{children}</div>
      </D.Content>
    </D.Portal>
  );
}

export function DialogFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex items-center justify-between gap-3 border-t border-line px-6 py-4', className)} {...props} />;
}

/** ~400px left drawer over content (S03/S04). Full-screen sheet on mobile. */
export function DrawerContent({ className, children, title, ...props }:
  React.ComponentPropsWithoutRef<typeof D.Content> & { title: string }) {
  return (
    <D.Portal>
      <D.Overlay className="fixed inset-0 z-40 bg-black/20 md:left-rail data-[state=open]:animate-in data-[state=open]:fade-in-0" />
      <D.Content
        className={cn('fixed z-40 flex flex-col bg-white shadow-pop focus:outline-none',
          'inset-0 bottom-16 md:bottom-0 md:left-rail md:right-auto md:w-[400px] md:border-r md:border-line',
          'data-[state=open]:animate-in data-[state=open]:slide-in-from-left-4', className)}
        {...props}>
        <D.Title className="sr-only">{title}</D.Title>
        <D.Description className="sr-only">{title}</D.Description>
        {children}
      </D.Content>
    </D.Portal>
  );
}
