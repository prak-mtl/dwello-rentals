import * as React from 'react';
import * as DM from '@radix-ui/react-dropdown-menu';
import { cn } from '@/lib/utils';

export const Menu = DM.Root;
export const MenuTrigger = DM.Trigger;
export function MenuContent({ className, ...props }: React.ComponentPropsWithoutRef<typeof DM.Content>) {
  return (
    <DM.Portal>
      <DM.Content sideOffset={8} className={cn('z-50 min-w-[220px] overflow-hidden rounded-card border border-line bg-white p-1.5 shadow-pop focus:outline-none focus-visible:ring-0 focus-visible:ring-offset-0',
        'data-[state=open]:animate-in data-[state=open]:fade-in-0', className)} {...props} />
    </DM.Portal>
  );
}
export function MenuItem({ className, danger, ...props }: React.ComponentPropsWithoutRef<typeof DM.Item> & { danger?: boolean }) {
  return <DM.Item className={cn('flex min-h-[44px] cursor-pointer select-none items-center gap-2 rounded-lg px-3 text-sm outline-none',
    'data-[highlighted]:bg-surface-muted data-[disabled]:opacity-50', danger && 'text-danger', className)} {...props} />;
}
export function MenuSeparator() { return <DM.Separator className="my-1 h-px bg-line" />; }
export const MenuLabel = ({ className, ...props }: React.ComponentPropsWithoutRef<typeof DM.Label>) =>
  <DM.Label className={cn('px-3 py-2 text-xs text-ink-muted', className)} {...props} />;
