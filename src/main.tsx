import React from 'react';
import ReactDOM from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { queryClient } from '@/lib/queryClient';
import { AuthProvider } from '@/features/auth/AuthProvider';
import { router } from '@/app/router';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <RouterProvider router={router} />
        <Toaster position="top-center" gap={8}
          toastOptions={{
            className: 'font-sans',
            // S15 "New code sent": small teal outlined toast.
            classNames: { success: '!border !border-teal-line !bg-teal-bg !text-teal-fg !shadow-none' },
          }} />
      </AuthProvider>
    </QueryClientProvider>
  </React.StrictMode>,
);
