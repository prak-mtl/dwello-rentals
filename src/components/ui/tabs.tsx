import * as React from 'react';
import * as T from '@radix-ui/react-tabs';
import { cn } from '@/lib/utils';

export const Tabs = T.Root;
export const TabsContent = T.Content;
export function TabsList({ className, ...props }: React.ComponentPropsWithoutRef<typeof T.List>) {
  return <T.List className={cn('flex gap-6 overflow-x-auto border-b border-line', className)} {...props} />;
}
/** Active tab underlined (matches Settings left-nav style) */
export function TabsTrigger({ className, ...props }: React.ComponentPropsWithoutRef<typeof T.Trigger>) {
  return <T.Trigger className={cn('-mb-px min-h-[44px] whitespace-nowrap border-b-2 border-transparent px-0.5 text-sm font-medium text-ink-muted',
    'hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary data-[state=active]:border-ink data-[state=active]:text-ink', className)} {...props} />;
}
