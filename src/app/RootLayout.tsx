import { Outlet, ScrollRestoration } from 'react-router-dom';
import { AuthModalProvider } from '@/features/auth/AuthModal';
import { ShellProvider } from '@/components/layout/ShellContext';
import { DemoPersonaSwitcher } from '@/components/layout/DemoPersonaSwitcher';

/** Providers that need router context (navigate) live inside the router. */
export function RootLayout() {
  return (
    <AuthModalProvider>
      <ShellProvider>
        <Outlet />
        <DemoPersonaSwitcher />
        <ScrollRestoration />
      </ShellProvider>
    </AuthModalProvider>
  );
}
