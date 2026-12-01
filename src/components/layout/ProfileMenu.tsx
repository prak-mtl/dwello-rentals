import * as React from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { ArrowLeftRight, Briefcase, Camera, LogOut, Settings, ShieldCheck, UserRound, X, type LucideIcon } from 'lucide-react';
import { supabase, unwrap } from '@/lib/supabase';
import { cn } from '@/lib/utils';
import { Avatar, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui';
import { useAuth, MODE_HOME, MODE_LABEL, type ActiveMode } from '@/features/auth/AuthProvider';
import { useAuthModal } from '@/features/auth/AuthModal';
import { useShell } from './ShellContext';

function Item({ icon: Icon, children, onSelect, danger }: { icon: LucideIcon; children: React.ReactNode; onSelect: () => void; danger?: boolean }) {
  return (
    <MenuItem onSelect={onSelect} danger={danger} className="min-h-[52px] gap-4 px-4 text-body">
      <Icon className="h-6 w-6 shrink-0" strokeWidth={1.5} aria-hidden />{children}
    </MenuItem>
  );
}

/** S14 profile menu: "Currently in · name · role", Switch to listing mode, Settings, Log out. */
export function ProfileMenu({ compact }: { compact?: boolean }) {
  const { session, profile, activeMode, hasRole, refresh, signOut } = useAuth();
  const { open: openAuth } = useAuthModal();
  const { setRolePickerOpen } = useShell();
  const navigate = useNavigate();
  const [open, setOpen] = React.useState(false);

  const switchMode = useMutation({
    mutationFn: async (mode: ActiveMode) => unwrap(await supabase.rpc('set_active_mode', { p_mode: mode })),
    onSuccess: async (_d, mode) => { await refresh(); navigate(MODE_HOME[mode]); },
  });

  if (!session) {
    return (
      <button onClick={() => openAuth()} aria-label="Log in or sign up" title="Log in or sign up"
        className={cn('grid place-items-center rounded-full border border-line bg-white text-ink hover:bg-surface-muted',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2', compact ? 'h-8 w-8' : 'h-10 w-10')}>
        <UserRound className={compact ? 'h-4 w-4' : 'h-5 w-5'} strokeWidth={1.5} aria-hidden />
      </button>
    );
  }

  // "Switch to listing mode" → the user's listing role (owner first, then agent), or the S16 picker if they have none.
  const listingRole: ActiveMode | null = hasRole('owner') ? 'owner' : hasRole('broker') ? 'broker' : null;
  const inListing = activeMode === 'owner' || activeMode === 'broker';
  const name = [profile?.first_name, profile?.last_name].filter(Boolean).join(' ') || session.user.email || 'Your account';

  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
        aria-label={`Profile menu for ${name}`}>
        <Avatar first={profile?.first_name} last={profile?.last_name} src={profile?.avatar_url} size={compact ? 32 : 40} />
      </MenuTrigger>
      <MenuContent side={compact ? 'top' : 'right'} align={compact ? 'end' : 'center'} sideOffset={compact ? 8 : 16}
        className="w-[calc(100vw-32px)] max-w-[375px] rounded-card p-2 pb-3">
        <div className="flex items-center justify-between px-4 pt-3">
          <p className="text-sm text-ink-muted">Currently in</p>
          <button type="button" onClick={() => setOpen(false)} aria-label="Close menu"
            className="-mr-2 grid h-9 w-9 place-items-center rounded-full text-ink hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
            <X className="h-5 w-5" strokeWidth={1.5} aria-hidden />
          </button>
        </div>
        <div className="flex items-center gap-3 px-4 pb-3 pt-2">
          <Avatar first={profile?.first_name} last={profile?.last_name} src={profile?.avatar_url} size={56} />
          <div className="min-w-0">
            <p className="truncate text-[18px] leading-6 text-ink">{name}</p>
            <p className="text-sm text-ink-muted">{MODE_LABEL[activeMode]}</p>
          </div>
        </div>
        {inListing ? (
          <Item icon={ArrowLeftRight} onSelect={() => switchMode.mutate('tenant')}>Switch to renting</Item>
        ) : (
          <Item icon={ArrowLeftRight} onSelect={() => (listingRole ? switchMode.mutate(listingRole) : setRolePickerOpen(true))}>Switch to listing mode</Item>
        )}
        {hasRole('owner') && hasRole('broker') && inListing && (
          <Item icon={Briefcase} onSelect={() => switchMode.mutate(activeMode === 'owner' ? 'broker' : 'owner')}>
            Switch to {activeMode === 'owner' ? 'Agent' : 'Owner'}
          </Item>
        )}
        {hasRole('creator') && activeMode !== 'creator' && <Item icon={Camera} onSelect={() => switchMode.mutate('creator')}>Creator workspace</Item>}
        {hasRole('admin') && activeMode !== 'admin' && <Item icon={ShieldCheck} onSelect={() => switchMode.mutate('admin')}>Admin console</Item>}
        <Item icon={Settings} onSelect={() => navigate('/settings/personal')}>Settings</Item>
        {(hasRole('creator') || hasRole('admin')) && <MenuSeparator />}
        <Item icon={LogOut} onSelect={async () => { await signOut(); navigate('/'); }}>Log out</Item>
      </MenuContent>
    </Menu>
  );
}
