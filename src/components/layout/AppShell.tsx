import * as React from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Calendar, Heart, Home, Map, MessageCircle, Wallet, Inbox, Camera, ShieldCheck, type LucideIcon } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { cn } from '@/lib/utils';
import { PottedPlant, ShieldLogo } from '@/components/illustrations';
import { useAuth, MODE_HOME, type ActiveMode } from '@/features/auth/AuthProvider';
import { RolePickerDialog } from '@/features/auth/RolePicker';
import { FavouritesDrawer } from '@/features/favourites/FavouritesDrawer';
import { MessagesDrawer } from '@/features/messaging/MessagesDrawer';
import { ProfileMenu } from './ProfileMenu';
import { NotificationBell } from '@/features/notifications/NotificationBell';
import { NOTIFY } from '@/features/notifications/copy';
import { useShell } from './ShellContext';

type RailItem = { label: string; icon: LucideIcon; to?: string; drawer?: 'favourites' | 'messages' };

function railItems(mode: ActiveMode): RailItem[] {
  const home: RailItem = { label: 'Home', icon: Home, to: MODE_HOME[mode] };
  const messages: RailItem = { label: 'Messages', icon: MessageCircle, drawer: 'messages' };
  const calendar: RailItem = { label: 'Calendar', icon: Calendar, to: '/calendar' };
  switch (mode) {
    case 'broker': return [{ ...home, label: 'Leads', icon: Inbox }, { label: 'Wallet', icon: Wallet, to: '/broker/wallet' }, messages, calendar];
    case 'owner': return [home, messages, calendar];
    case 'creator': return [{ ...home, label: 'Requests', icon: Camera }];
    case 'admin': return [{ ...home, label: 'Admin', icon: ShieldCheck }];
    default: return [home, { label: 'Favourites', icon: Heart, drawer: 'favourites' }, messages, calendar, { label: 'Map', icon: Map, to: '/map' }];
  }
}


/** Realtime: in-app toasts + cache refresh when a notification lands. */
function useNotificationStream() {
  const { userId } = useAuth();
  const qc = useQueryClient();
  React.useEffect(() => {
    if (!userId) return;
    const ch = supabase.channel(`notifications:${userId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` },
        (p) => {
          const type = (p.new as { type: string }).type;
          // chat has its own Realtime stream; just refresh the thread list (unread badges)
          if (type === 'NEW_MESSAGE') { qc.invalidateQueries({ queryKey: ['threads'] }); return; }
          const meta = NOTIFY[type];
          if (meta) toast(meta.title((p.new as { payload?: Record<string, unknown> }).payload ?? {}));
          qc.invalidateQueries();
        })
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [userId, qc]);
}

/**
 * Tenant/owner/broker shell: fixed 64px icon rail on desktop, bottom tab bar on mobile.
 * Favourites + Messages open as ~400px left drawers over the content.
 */
export function AppShell() {
  const { activeMode, session } = useAuth();
  const shell = useShell();
  const location = useLocation();
  useNotificationStream();
  const items = railItems(session ? activeMode : 'tenant');
  React.useEffect(() => { shell.closeDrawer(); }, [location.pathname]); // eslint-disable-line react-hooks/exhaustive-deps

  const itemClass = (active: boolean, mobile: boolean) => cn(
    'grid place-items-center transition-colors',
    mobile ? 'h-9 w-12 rounded-[10px]' : 'h-[58px] w-[58px] rounded-[10px]',
    active ? 'bg-primary text-white' : 'text-ink hover:bg-surface-band');

  // Home ⇄ Map keep the same search/filters (Phase 1 params apply on the map too).
  const searchable = location.pathname === '/' || location.pathname === '/map';
  const carrySearch = (to: string) => (searchable && (to === '/' || to === '/map') ? { pathname: to, search: location.search } : to);

  const renderItem = (it: RailItem, mobile = false) => {
    const Icon = it.icon;
    const focus = 'rounded-[10px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2';
    const content = (active: boolean) => (
      <span className={cn('flex flex-col items-center gap-0.5', mobile && 'min-w-[56px]')}>
        <span className={itemClass(active, mobile)}><Icon className="h-6 w-6" strokeWidth={1.5} aria-hidden /></span>
        {mobile && <span className={cn('text-[11px]', active ? 'font-medium text-primary' : 'text-ink-muted')}>{it.label}</span>}
      </span>
    );
    if (it.drawer) {
      const active = shell.drawer === it.drawer;
      return (
        <button key={it.label} aria-label={it.label} aria-pressed={active} title={it.label} className={focus}
          onClick={() => (it.drawer === 'favourites' ? shell.openFavourites() : active ? shell.closeDrawer() : shell.openMessages())}>
          {content(active)}
        </button>
      );
    }
    return (
      <NavLink key={it.label} to={carrySearch(it.to!)} end={it.to === '/' || it.to === MODE_HOME[activeMode]} aria-label={it.label} title={it.label}
        className={focus} onClick={() => shell.closeDrawer()}>
        {({ isActive }) => content(isActive && !shell.drawer)}
      </NavLink>
    );
  };

  return (
    <div className="min-h-screen bg-white">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[60] focus:rounded focus:bg-white focus:px-3 focus:py-2">Skip to content</a>
      {/* S01 rail: logo top, nav + avatar centred, decorative plant bleeding off the bottom-left */}
      <nav aria-label="Primary" className="fixed inset-y-0 left-0 z-50 hidden w-rail flex-col items-center border-r border-[#BDBDBD] bg-white md:flex">
        <NavLink to={MODE_HOME[activeMode]} aria-label="Dwello home" className="mt-6 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
          <ShieldLogo size={28} />
        </NavLink>
        <div className="flex flex-1 flex-col items-center justify-center gap-[2px] pb-28">
          <div className="flex flex-col items-center gap-1">{items.map((i) => renderItem(i))}</div>
          {session && <div className="mt-1"><NotificationBell /></div>}
          <div className="mt-3"><ProfileMenu /></div>
        </div>
        <PottedPlant size={76} className="pointer-events-none absolute -left-1 bottom-0" />
      </nav>
      <nav aria-label="Primary" className="fixed inset-x-0 bottom-0 z-50 flex h-16 items-center justify-around border-t border-line bg-white px-1 pb-[env(safe-area-inset-bottom)] md:hidden">
        {items.slice(0, 4).map((i) => renderItem(i, true))}
        {session && <div className="flex min-w-[56px] flex-col items-center gap-0.5"><NotificationBell compact /><span className="text-[11px] text-ink-muted">Alerts</span></div>}
        <div className="flex min-w-[56px] flex-col items-center gap-0.5"><ProfileMenu compact /><span className="text-[11px] text-ink-muted">Profile</span></div>
      </nav>
      <main id="main" className="pb-20 md:pb-0 md:pl-rail">
        <Outlet />
      </main>
      <FavouritesDrawer open={shell.drawer === 'favourites'} onOpenChange={(o) => !o && shell.closeDrawer()} />
      <MessagesDrawer open={shell.drawer === 'messages'} onOpenChange={(o) => !o && shell.closeDrawer()}
        threadId={shell.threadId} onThreadChange={shell.setThreadId} />
      <RolePickerDialog open={shell.rolePickerOpen} onOpenChange={shell.setRolePickerOpen} />
    </div>
  );
}
