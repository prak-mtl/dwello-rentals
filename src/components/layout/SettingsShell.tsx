import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { Ban, Bell, CircleHelp, UserRound, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Wordmark } from '@/components/illustrations';
import { RequireAuth } from '@/features/auth/guards';

const NAV: { to: string; label: string; icon: LucideIcon }[] = [
  { to: '/settings/personal', label: 'Personal information', icon: UserRound },
  { to: '/settings/notifications', label: 'Notifications', icon: Bell },
  { to: '/settings/blocked', label: 'Blocked users', icon: Ban },
  { to: '/settings/help', label: 'Help & support', icon: CircleHelp },
];

/**
 * S20–S27 account settings: serif wordmark + "Home > Account settings" on one line, left nav with
 * outline icons and an underlined active item. S24 (delete) drops the nav and centres its content.
 */
export function SettingsShell() {
  const { pathname } = useLocation();
  const deleting = pathname.startsWith('/settings/delete-account');
  return (
    <div className="min-h-screen bg-white">
      <header className="flex min-h-[72px] flex-wrap items-center gap-x-9 gap-y-1 px-4 py-4 sm:px-7">
        <Link to="/" aria-label="Dwello home" className="rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
          <Wordmark className="text-[20px]" />
        </Link>
        <nav aria-label="Breadcrumb">
          <ol className="flex flex-wrap items-center gap-1 text-[15px] text-ink">
            <li><Link to="/" className="hover:underline">Home</Link></li>
            <li aria-hidden>&gt;</li>
            <li>{deleting ? <Link to="/settings/personal" className="hover:underline">Account settings</Link> : <span aria-current="page">Account settings</span>}</li>
            {deleting && (<><li aria-hidden>&gt;</li><li aria-current="page">Delete my account</li></>)}
          </ol>
        </nav>
      </header>
      <RequireAuth reason="Log in to manage your account.">
        {deleting ? (
          <main id="main" className="px-4 pb-16 pt-10 sm:pt-24"><Outlet /></main>
        ) : (
          <div className="flex flex-col gap-6 px-4 pb-16 pt-2 sm:px-7 md:flex-row md:gap-0 md:pt-8">
            <nav aria-label="Account settings"
              className="-mx-4 flex shrink-0 gap-5 overflow-x-auto border-b border-line px-4 md:mx-0 md:w-[300px] md:flex-col md:gap-2 md:border-b-0 md:px-0">
              {NAV.map(({ to, label, icon: Icon }) => (
                <NavLink key={to} to={to} className={({ isActive }) => cn(
                  'flex min-h-[44px] shrink-0 items-center gap-4 whitespace-nowrap rounded text-body text-ink',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                  isActive ? '[&>span]:underline [&>span]:underline-offset-4' : '[&>span]:hover:underline [&>span]:underline-offset-4')}>
                  <Icon className="h-[22px] w-[22px] shrink-0" strokeWidth={1.25} aria-hidden />
                  <span>{label}</span>
                </NavLink>
              ))}
            </nav>
            <main id="main" className="min-w-0 max-w-[800px] flex-1"><Outlet /></main>
          </div>
        )}
      </RequireAuth>
    </div>
  );
}

/** Page title + subtitle used by every settings section (S20/S25/S26). */
export function SettingsHeading({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div>
      <h1 className="text-[24px] font-semibold leading-8 tracking-[-0.01em] text-ink">{title}</h1>
      <p className="mt-1.5 max-w-[420px] text-[15px] leading-5 text-ink">{subtitle}</p>
    </div>
  );
}
