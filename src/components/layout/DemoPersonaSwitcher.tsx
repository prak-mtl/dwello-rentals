import * as React from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { FlaskConical, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { cn } from '@/lib/utils';
import { useAuth, MODE_HOME, type ActiveMode } from '@/features/auth/AuthProvider';

/** Visible only when app_config.demo_mode = true. Signs in as seeded accounts (password: dwello-demo). */
const PERSONAS: { email: string; label: string; mode: ActiveMode }[] = [
  { email: 'tenant1@dwello.in', label: 'Ananya · Tenant', mode: 'tenant' },
  { email: 'tenant3@dwello.in', label: 'Kavya · Tenant (unlocked visit)', mode: 'tenant' },
  { email: 'owner1@dwello.in', label: 'Rahul · Owner', mode: 'owner' },
  { email: 'creator1@dwello.in', label: 'Arjun · Creator', mode: 'creator' },
  { email: 'agent1@dwello.in', label: 'Karthik · Agent (top)', mode: 'broker' },
  { email: 'agent4@dwello.in', label: 'Neha · Agent (low wallet)', mode: 'broker' },
  { email: 'admin@dwello.in', label: 'Meera · Admin', mode: 'admin' },
];

export function DemoPersonaSwitcher() {
  const { config, session } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  if (!config?.demo_mode) return null;

  async function switchTo(p: (typeof PERSONAS)[number]) {
    setBusy(p.email);
    await supabase.auth.signOut();
    const { error } = await supabase.auth.signInWithPassword({ email: p.email, password: 'dwello-demo' });
    setBusy(null);
    if (error) { toast.error(error.message); return; }
    setOpen(false);
    toast.success(`Signed in as ${p.label}`);
    navigate(MODE_HOME[p.mode]);
  }

  return (
    <div className="fixed bottom-20 right-4 z-50 md:bottom-4">
      {open && (
        <div className="mb-2 w-72 rounded-card border border-line bg-white p-2 shadow-pop" role="dialog" aria-label="Demo personas">
          <div className="flex items-center justify-between px-2 py-1">
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Demo mode · personas</p>
            <button onClick={() => setOpen(false)} aria-label="Close" className="grid h-8 w-8 place-items-center rounded-full hover:bg-surface-muted"><X className="h-4 w-4" /></button>
          </div>
          {PERSONAS.map((p) => (
            <button key={p.email} onClick={() => switchTo(p)} disabled={!!busy}
              className={cn('flex min-h-[44px] w-full items-center justify-between rounded-lg px-3 text-left text-sm hover:bg-surface-muted',
                session?.user.email === p.email && 'bg-primary-soft text-primary')}>
              {p.label}{busy === p.email && <span className="text-xs text-ink-muted">Signing in…</span>}
            </button>
          ))}
          {session && (
            <button onClick={async () => { await supabase.auth.signOut(); setOpen(false); navigate('/'); }}
              className="mt-1 min-h-[44px] w-full rounded-lg px-3 text-left text-sm text-ink-muted hover:bg-surface-muted">Sign out (browse logged out)</button>
          )}
        </div>
      )}
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open}
        className="ml-auto flex h-11 items-center gap-2 rounded-full bg-ink px-4 text-sm font-medium text-white shadow-pop focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2">
        <FlaskConical className="h-4 w-4" aria-hidden /> Demo
      </button>
    </div>
  );
}
