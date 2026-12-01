import * as React from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import * as RadioGroup from '@radix-ui/react-radio-group';
import { ArrowLeft, Check } from 'lucide-react';
import { supabase, unwrap } from '@/lib/supabase';
import { cn } from '@/lib/utils';
import { Button, Dialog, DialogContent, DialogFooter } from '@/components/ui';
import { AgentCharacter, OwnerCharacter } from '@/components/illustrations';
import { usePlaces } from '@/features/search/api';
import { useAuth, MODE_HOME } from './AuthProvider';
import { useAuthModal } from './AuthModal';

/** Dwello's Phase 1 service localities (owners can request in these even before any listing exists). */
export const SERVICE_LOCALITIES = ['Koramangala', 'HSR Layout', 'Indiranagar', 'Whitefield', 'Sector 42', 'Dwarka'];

type ListingRole = 'owner' | 'broker';
const ROLES: Record<ListingRole, { title: string; body: string; cta: string; continueLabel: string }> = {
  owner: { title: "I'm the Owner", body: "This is my property. I'm here to find the right tenant.", cta: 'Join as Owner', continueLabel: 'Continue as Owner' },
  broker: { title: "I'm an Agent", body: 'I list and manage properties on behalf of property owners.', cta: 'Join as Agent', continueLabel: 'Continue as Agent' },
};
const HEADING = 'How are you connected to this property?';
const SUBHEADING = 'Tell us your role so we can verify your listing the right way';

/**
 * Shared logic for S16 (modal) / S19 (page). Only Owner and Agent (broker) are self-serve;
 * creator and admin are assigned by Dwello and never offered here. Writes to user_roles via
 * the `choose_listing_role` RPC (the client can't insert roles directly).
 */
function useChooseRole(onDone?: () => void) {
  const { session, refresh, hasRole } = useAuth();
  const { open: openAuth } = useAuthModal();
  const navigate = useNavigate();
  const [agentStep, setAgentStep] = React.useState(false);

  const mutation = useMutation({
    mutationFn: async (args: { role: ListingRole; localities?: string[] }) =>
      unwrap(await supabase.rpc('choose_listing_role', { p_role: args.role, p_localities: args.localities })),
    onSuccess: async (_d, v) => {
      await refresh();
      toast.success(v.role === 'owner' ? "You're now in listing mode as an Owner" : "You're now in listing mode as an Agent");
      onDone?.();
      navigate(MODE_HOME[v.role]);
    },
  });

  const pick = (role: ListingRole) => {
    const go = () => (role === 'broker' && !hasRole('broker') ? setAgentStep(true) : mutation.mutate({ role }));
    if (!session) { openAuth('Log in to start listing on Dwello.', { onSuccess: go }); return; }
    go();
  };
  return { pick, mutation, agentStep, setAgentStep };
}

/** Agent onboarding: localities they serve (lead eligibility uses broker_profiles.localities). */
function AgentLocalities({ onBack, onSubmit, loading, className }: {
  onBack: () => void; onSubmit: (localities: string[]) => void; loading: boolean; className?: string;
}) {
  const places = usePlaces();
  const [selected, setSelected] = React.useState<string[]>([]);
  const options = React.useMemo(() => {
    const fromListings = (places.data ?? []).filter((p) => p.kind === 'locality').map((p) => p.name);
    return [...new Set([...SERVICE_LOCALITIES, ...fromListings])];
  }, [places.data]);
  return (
    <div className={cn('flex flex-col gap-6', className)}>
      <div>
        <h2 className="text-h3">Which areas do you cover?</h2>
        <p className="mt-1 text-sm text-ink-muted">Dwello offers leads to agents who serve the listing's locality. You can change this later.</p>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Localities you serve">
        {options.map((l) => {
          const on = selected.includes(l);
          return (
            <button key={l} type="button" aria-pressed={on}
              onClick={() => setSelected((s) => (on ? s.filter((x) => x !== l) : [...s, l]))}
              className={cn('inline-flex h-11 items-center gap-1.5 rounded-full border px-4 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                on ? 'border-primary bg-primary-soft text-primary' : 'border-[#BDBDBD] hover:border-ink')}>
              {on && <Check className="h-4 w-4" aria-hidden />}{l}
            </button>
          );
        })}
      </div>
      <div className="flex items-center justify-between gap-3">
        <Button variant="ghost" onClick={onBack}><ArrowLeft className="h-4 w-4" aria-hidden />Back</Button>
        <Button size="lg" disabled={!selected.length} loading={loading} onClick={() => onSubmit(selected)}>Join as Agent</Button>
      </div>
    </div>
  );
}

/** S19: full-page role picker. Two bordered cards, each with its own Join button. */
export function RolePickerPage() {
  const { hasRole } = useAuth();
  const { pick, mutation, agentStep, setAgentStep } = useChooseRole();
  return (
    <main className="mx-auto flex min-h-[calc(100vh-64px)] max-w-[700px] flex-col px-4 py-10 md:min-h-screen md:justify-center md:py-16">
      {agentStep ? (
        <AgentLocalities className="mx-auto w-full max-w-[560px]" onBack={() => setAgentStep(false)} loading={mutation.isPending}
          onSubmit={(localities) => mutation.mutate({ role: 'broker', localities })} />
      ) : (
        <>
          <h1 className="text-center text-[22px] font-medium leading-[30px] tracking-[-0.01em] text-ink">{HEADING}</h1>
          <p className="mt-2 text-center text-body text-ink-muted">{SUBHEADING}</p>
          <div className="mx-auto mt-10 grid w-full max-w-[637px] gap-5 sm:mt-16 sm:grid-cols-2">
            {(Object.keys(ROLES) as ListingRole[]).map((role) => {
              const r = ROLES[role];
              const joined = hasRole(role);
              return (
                <section key={role} aria-labelledby={`role-${role}`} className="flex flex-col rounded-[20px] border border-ink p-4">
                  <div className="grid h-[200px] place-items-center overflow-hidden rounded-[20px] bg-[#F3F3F3] sm:h-[264px]">
                    {role === 'owner' ? <OwnerCharacter size={150} /> : <AgentCharacter size={150} />}
                  </div>
                  <h2 id={`role-${role}`} className="mt-7 text-center text-[22px] font-normal leading-7 tracking-[-0.01em]">{r.title}</h2>
                  <p className="mx-auto mt-2 max-w-[240px] text-center text-[15px] leading-[21px] text-ink">{r.body}</p>
                  <Button size="lg" className="mt-6 h-[52px] w-full text-body font-normal" onClick={() => pick(role)}
                    loading={mutation.isPending && mutation.variables?.role === role} disabled={mutation.isPending}>
                    {joined ? `Continue as ${role === 'owner' ? 'Owner' : 'Agent'}` : r.cta}
                  </Button>
                </section>
              );
            })}
          </div>
        </>
      )}
    </main>
  );
}

/** S16: modal role picker opened from "Switch to listing mode". Select a card, then Continue. */
export function RolePickerDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [role, setRole] = React.useState<ListingRole>('owner');
  const { pick, mutation, agentStep, setAgentStep } = useChooseRole(() => onOpenChange(false));
  React.useEffect(() => { if (open) { setRole('owner'); setAgentStep(false); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={agentStep ? 'Join as an Agent' : HEADING} description={SUBHEADING} size="lg" layout="plain">
        {agentStep ? (
          <AgentLocalities className="px-6 pb-6 pt-4" onBack={() => setAgentStep(false)} loading={mutation.isPending}
            onSubmit={(localities) => mutation.mutate({ role: 'broker', localities })} />
        ) : (
          <>
            <RadioGroup.Root value={role} onValueChange={(v) => setRole(v as ListingRole)} aria-label="Your role"
              className="grid gap-6 px-6 pb-8 pt-6 sm:grid-cols-2">
              {(Object.keys(ROLES) as ListingRole[]).map((r) => (
                <RadioGroup.Item key={r} value={r}
                  className={cn('group flex min-h-[260px] flex-col items-center justify-center rounded-[24px] border bg-white px-6 py-8 text-center transition-colors sm:min-h-[376px]',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
                    'border-[#D0D0D0] hover:border-ink data-[state=checked]:border-2 data-[state=checked]:border-primary data-[state=checked]:bg-primary-soft/40')}>
                  {r === 'owner' ? <OwnerCharacter size={84} /> : <AgentCharacter size={84} />}
                  <span className="mt-6 text-[22px] leading-7 tracking-[-0.01em] text-ink">{ROLES[r].title}</span>
                  <span className="mt-2 max-w-[230px] text-[15px] leading-5 text-ink-muted">{ROLES[r].body}</span>
                  <RadioGroup.Indicator className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-primary">
                    <Check className="h-3.5 w-3.5" aria-hidden />Selected
                  </RadioGroup.Indicator>
                </RadioGroup.Item>
              ))}
            </RadioGroup.Root>
            <DialogFooter className="justify-end">
              <Button size="lg" className="font-normal" onClick={() => pick(role)} loading={mutation.isPending}>{ROLES[role].continueLabel}</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
