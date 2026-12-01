import * as React from 'react';
import * as Popover from '@radix-ui/react-popover';
import { useNavigate } from 'react-router-dom';
import { formatDistanceToNowStrict } from 'date-fns';
import { Bell, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button, ErrorState, Skeleton } from '@/components/ui';
import { Mailbox } from '@/components/illustrations';
import { useShell } from '@/components/layout/ShellContext';
import { FallbackIcon, NOTIFY } from './copy';
import { useMarkAllRead, useNotifications, useUnreadCount } from './api';

/**
 * In-app notifications: lead offers, acceptances, scheduling, unlocks, creator requests, wallet.
 * Opening the panel marks everything read; items unread at open time keep a dot until it closes.
 */
export function NotificationBell({ compact }: { compact?: boolean }) {
  const [open, setOpen] = React.useState(false);
  const [unreadAtOpen, setUnreadAtOpen] = React.useState<Set<string>>(new Set());
  const unread = useUnreadCount();
  const list = useNotifications(open);
  const markAll = useMarkAllRead();
  const shell = useShell();
  const navigate = useNavigate();
  const count = unread.data ?? 0;

  React.useEffect(() => {
    if (!open || !list.data) return;
    const ids = list.data.filter((n) => !n.read_at).map((n) => n.id);
    if (ids.length) { setUnreadAtOpen(new Set(ids)); markAll.mutate(); }
  }, [open, list.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (type: string, payload: Record<string, unknown>) => {
    const dest = NOTIFY[type]?.href(payload) ?? '/';
    setOpen(false);
    if (typeof dest === 'string') navigate(dest); else shell.openMessages(dest.thread);
  };

  return (
    <Popover.Root open={open} onOpenChange={(o) => { setOpen(o); if (!o) setUnreadAtOpen(new Set()); }}>
      <Popover.Trigger
        aria-label={count ? `Notifications, ${count} unread` : 'Notifications'} title="Notifications"
        className={cn('relative grid place-items-center rounded-[10px] text-ink transition-colors hover:bg-surface-band',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
          open && 'bg-primary text-white hover:bg-primary', compact ? 'h-9 w-12' : 'h-[58px] w-[58px]')}>
        <Bell className="h-6 w-6" strokeWidth={1.5} aria-hidden />
        {count > 0 && (
          <span aria-hidden className={cn('absolute grid min-w-[18px] place-items-center rounded-full bg-danger px-1 text-[11px] font-semibold leading-[18px] text-white',
            compact ? 'right-1.5 top-0' : 'right-2.5 top-2.5')}>{count > 9 ? '9+' : count}</span>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side={compact ? 'top' : 'right'} align={compact ? 'center' : 'start'} sideOffset={compact ? 10 : 14} collisionPadding={16}
          className="z-[70] flex max-h-[min(560px,calc(100vh-120px))] w-[calc(100vw-32px)] max-w-[380px] flex-col overflow-hidden rounded-card border border-line bg-white shadow-[0_8px_28px_rgba(0,0,0,0.18)] focus-visible:outline-none">
          <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
            <h2 className="text-h3">Notifications</h2>
            <Popover.Close aria-label="Close notifications"
              className="-mr-2 grid h-9 w-9 place-items-center rounded-full hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
              <X className="h-5 w-5" strokeWidth={1.5} />
            </Popover.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {list.isLoading && <div className="space-y-3 p-5" aria-busy>{[0, 1, 2].map((i) => <Skeleton key={i} className="h-14" />)}</div>}
            {list.error && <ErrorState error={list.error} onRetry={() => list.refetch()} />}
            {list.data && list.data.length === 0 && (
              <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
                <Mailbox size={96} />
                <p className="font-medium">You're all caught up</p>
                <p className="text-sm text-ink-muted">Lead offers, visit updates and contact unlocks will show up here.</p>
              </div>
            )}
            {list.data && list.data.length > 0 && (
              <ul className="divide-y divide-line">
                {list.data.map((n) => {
                  const meta = NOTIFY[n.type];
                  const p = (n.payload ?? {}) as Record<string, unknown>;
                  const Icon = meta?.icon ?? FallbackIcon;
                  const isNew = unreadAtOpen.has(n.id) || !n.read_at;
                  const body = meta?.body?.(p);
                  return (
                    <li key={n.id}>
                      <button type="button" onClick={() => go(n.type, p)}
                        className="flex w-full items-start gap-3 px-5 py-3.5 text-left hover:bg-surface-muted focus-visible:bg-surface-muted focus-visible:outline-none">
                        <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary-soft text-primary"><Icon className="h-[18px] w-[18px]" aria-hidden /></span>
                        <span className="min-w-0 flex-1">
                          <span className={cn('block text-sm text-ink', isNew && 'font-semibold')}>{meta?.title(p) ?? 'Update from Dwello'}</span>
                          {body && <span className="mt-0.5 block text-sm text-ink-muted">{body}</span>}
                          <span className="mt-1 block text-xs text-ink-muted">{formatDistanceToNowStrict(new Date(n.created_at), { addSuffix: true })}</span>
                        </span>
                        {isNew && <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-primary" aria-label="New" />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          {list.data && list.data.length > 0 && (
            <div className="border-t border-line px-5 py-2 text-right">
              <Button variant="link" size="none" className="min-h-[40px] text-sm" onClick={() => { setOpen(false); navigate('/settings/notifications'); }}>
                Notification settings
              </Button>
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
