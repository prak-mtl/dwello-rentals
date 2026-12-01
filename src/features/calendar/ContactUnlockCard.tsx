import { toast } from 'sonner';
import { Copy, Lock, Unlock } from 'lucide-react';
import { formatIST } from '@/lib/utils';
import { useServerNow } from '@/lib/serverTime';
import { Button, Skeleton } from '@/components/ui';
import { useCounterpartContact } from './api';

/** "2d 4h", "3h 05m", "12:04" until a server-time instant. */
export function remaining(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

/**
 * BR-012 contact gate. Before unlock_at the server returns nothing, so this shows a countdown
 * (server clock). At unlock it fetches name + phone: plain text with Copy, never a tel: link (BR-006).
 */
export function ContactUnlockCard({ eventId, unlockAt, handedOff, cancelled }: {
  eventId: string; unlockAt: string | null; handedOff?: boolean; cancelled?: boolean;
}) {
  const now = useServerNow(1000);
  const unlocked = !!unlockAt && now >= new Date(unlockAt).getTime();
  const q = useCounterpartContact(eventId, unlocked && !cancelled);

  if (cancelled) return null;
  if (!unlockAt) return <p className="flex items-center gap-2 text-sm text-ink-muted"><Lock className="h-4 w-4" aria-hidden />Contact details unlock 4 hours before the visit, once it's scheduled.</p>;
  if (!unlocked) {
    return (
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-card bg-surface-muted px-3 py-2.5 text-sm text-ink" role="timer" aria-live="off">
        <Lock className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
        <span>Contact details unlock at <span className="font-medium">{formatIST(unlockAt, "EEE d MMM, h:mm a")}</span></span>
        <span className="tabular-nums text-ink-muted">· in {remaining(new Date(unlockAt).getTime() - now)}</span>
      </p>
    );
  }
  if (q.isLoading) return <Skeleton className="h-24" />;
  const c = q.data;
  if (!c) return <p className="text-sm text-ink-muted">Contact details aren't available for this visit.</p>;
  const role = c.counterpart_role === 'broker' ? 'agent' : c.counterpart_role;
  const copy = async (v: string, what: string) => {
    try { await navigator.clipboard.writeText(v); toast.success(`${what} copied`); } catch { toast.error('Copy failed. Select the text instead.'); }
  };
  return (
    <div className="rounded-card border border-[#B7E4C7] bg-success-soft/40 p-4">
      <p className="flex items-center gap-2 text-sm text-ink"><Unlock className="h-4 w-4 text-success" aria-hidden />
        Your {role}: <span className="font-medium">{[c.first_name, c.last_name].filter(Boolean).join(' ')}</span></p>
      <dl className="mt-2 space-y-1 text-sm">
        {c.phone && <div className="flex items-center justify-between gap-2"><dt className="text-ink-muted">Phone</dt>
          <dd className="flex items-center gap-1"><span className="select-all font-medium tabular-nums">{c.phone}</span>
            <Button variant="ghost" size="icon" aria-label="Copy phone number" onClick={() => copy(c.phone!, 'Phone number')}><Copy className="h-4 w-4" /></Button></dd></div>}
        {c.email && <div className="flex items-center justify-between gap-2"><dt className="text-ink-muted">Email</dt>
          <dd className="flex min-w-0 items-center gap-1"><span className="select-all truncate font-medium">{c.email}</span>
            <Button variant="ghost" size="icon" aria-label="Copy email" onClick={() => copy(c.email!, 'Email')}><Copy className="h-4 w-4" /></Button></dd></div>}
      </dl>
      <p className="mt-2 text-sm text-ink">Coordinate your visit directly. Everything from here happens offline.</p>
      {handedOff && <p className="mt-1 text-xs text-ink-muted">This visit has been handed off. Dwello's part is done.</p>}
    </div>
  );
}
