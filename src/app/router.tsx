import { lazy, Suspense, type ReactNode } from 'react';
import { createBrowserRouter, Navigate } from 'react-router-dom';
import { Spinner } from '@/components/ui';
import { AppShell } from '@/components/layout/AppShell';
import { SettingsShell } from '@/components/layout/SettingsShell';
import { RequireAuth, RequireRole } from '@/features/auth/guards';
import { SignUpPage } from '@/features/auth/SignUpPage';
import { RolePickerPage } from '@/features/auth/RolePicker';
import { HomePage } from '@/features/search/HomePage';
import { NotFound } from './NotFound';
import { RootLayout } from './RootLayout';

// Persona areas are code-split; the tenant home + shell stay in the main bundle.
const MapPage = lazy(() => import('@/features/search/MapPage').then((m) => ({ default: m.MapPage })));
const ListingDetailPage = lazy(() => import('@/features/listings/ListingDetailPage').then((m) => ({ default: m.ListingDetailPage })));
const PhotoTourPage = lazy(() => import('@/features/listings/PhotoTourPage').then((m) => ({ default: m.PhotoTourPage })));
const CalendarPage = lazy(() => import('@/features/calendar/CalendarPage').then((m) => ({ default: m.CalendarPage })));
const OwnerDashboard = lazy(() => import('@/features/owner/OwnerDashboard').then((m) => ({ default: m.OwnerDashboard })));
const OwnerRequestForm = lazy(() => import('@/features/owner/OwnerRequestForm').then((m) => ({ default: m.OwnerRequestForm })));
const CreatorDashboard = lazy(() => import('@/features/creator/CreatorDashboard').then((m) => ({ default: m.CreatorDashboard })));
const CreatorTaskPage = lazy(() => import('@/features/creator/CreatorTaskPage').then((m) => ({ default: m.CreatorTaskPage })));
const BrokerDashboard = lazy(() => import('@/features/leads/BrokerDashboard').then((m) => ({ default: m.BrokerDashboard })));
const WalletPage = lazy(() => import('@/features/wallet/WalletPage').then((m) => ({ default: m.WalletPage })));
const AdminConsole = lazy(() => import('@/features/admin/AdminConsole').then((m) => ({ default: m.AdminConsole })));
const PersonalInfoPage = lazy(() => import('@/features/settings/PersonalInfoPage').then((m) => ({ default: m.PersonalInfoPage })));
const NotificationsPage = lazy(() => import('@/features/settings/NotificationsPage').then((m) => ({ default: m.NotificationsPage })));
const BlockedUsersPage = lazy(() => import('@/features/settings/BlockedUsersPage').then((m) => ({ default: m.BlockedUsersPage })));
const DeleteAccountPage = lazy(() => import('@/features/settings/DeleteAccountPage').then((m) => ({ default: m.DeleteAccountPage })));
const HelpPage = lazy(() => import('@/features/settings/HelpPage').then((m) => ({ default: m.HelpPage })));
const S = (el: ReactNode) => <Suspense fallback={<Spinner />}>{el}</Suspense>;

export const router = createBrowserRouter([{ element: <RootLayout />, children: [
  { path: '/signup', element: <SignUpPage /> },
  {
    path: '/settings',
    element: <SettingsShell />,
    children: [
      { index: true, element: <Navigate to="personal" replace /> },
      { path: 'personal', element: S(<PersonalInfoPage />) },
      { path: 'notifications', element: S(<NotificationsPage />) },
      { path: 'blocked', element: S(<BlockedUsersPage />) },
      { path: 'help', element: S(<HelpPage />) },
      { path: 'delete-account', element: S(<DeleteAccountPage />) },
    ],
  },
  {
    element: <AppShell />,
    children: [
      { path: '/', element: <HomePage /> },
      { path: '/map', element: S(<MapPage />) },
      { path: '/listing/:id', element: S(<ListingDetailPage />) },
      { path: '/listing/:id/photos', element: S(<PhotoTourPage />) },
      { path: '/join', element: <RolePickerPage /> },
      { path: '/calendar', element: S(<RequireAuth reason="Log in to see your visits."><CalendarPage /></RequireAuth>) },
      { path: '/owner', element: S(<RequireRole role="owner"><OwnerDashboard /></RequireRole>) },
      { path: '/owner/new', element: S(<RequireRole role="owner"><OwnerRequestForm /></RequireRole>) },
      { path: '/creator', element: S(<RequireRole role="creator"><CreatorDashboard /></RequireRole>) },
      { path: '/creator/assignment/:id', element: S(<RequireRole role="creator"><CreatorTaskPage /></RequireRole>) },
      { path: '/broker', element: S(<RequireRole role="broker"><BrokerDashboard /></RequireRole>) },
      { path: '/broker/wallet', element: S(<RequireRole role="broker"><WalletPage /></RequireRole>) },
      { path: '/admin', element: S(<RequireRole role="admin"><AdminConsole /></RequireRole>) },
      { path: '*', element: <NotFound /> },
    ],
  },
] }], { basename: import.meta.env.BASE_URL.replace(/\/$/, '') || '/' });
