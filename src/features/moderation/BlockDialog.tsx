import { toast } from 'sonner';
import { Button, Dialog, DialogContent } from '@/components/ui';
import { useBlockUser } from './api';

function Footer({ onCancel, children }: { onCancel: () => void; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-end gap-6 px-6 pb-6 pt-6">
      <button type="button" onClick={onCancel} className="text-body text-ink underline underline-offset-4 hover:text-primary focus-visible:rounded focus-visible:ring-2 focus-visible:ring-primary">Cancel</button>
      {children}
    </div>
  );
}

/**
 * S18 "Block <name>" confirm. Design copy, with gender-neutral "they" (we don't know the person's pronouns)
 * and the "receive" typo fixed. Enforcement is server-side (messages trigger + dispatch eligibility).
 */
export function BlockDialog({ open, onOpenChange, userId, name, firstName }: {
  open: boolean; onOpenChange: (o: boolean) => void; userId: string; name: string; firstName?: string;
}) {
  const m = useBlockUser();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={`Block ${name}`} size="xs" layout="plain" className="sm:max-w-[420px]">
        <div className="flex flex-col gap-4 px-6 pt-3 text-[15px] leading-[22px] text-ink">
          <p>You won't receive messages from {firstName ?? name}, and they won't be able to message you on Dwello.</p>
          <p>You can unblock this person anytime from your settings.</p>
        </div>
        <Footer onCancel={() => onOpenChange(false)}>
          <Button size="lg" loading={m.isPending}
            onClick={() => m.mutate({ userId, block: true }, { onSuccess: () => { toast.success(`You've blocked ${firstName ?? name}`); onOpenChange(false); } })}>
            Block user
          </Button>
        </Footer>
      </DialogContent>
    </Dialog>
  );
}

/** "Unblock this user?" (S14). Used from chat and Settings → Blocked users. */
export function UnblockDialog({ open, onOpenChange, userId, name }: { open: boolean; onOpenChange: (o: boolean) => void; userId: string; name: string }) {
  const m = useBlockUser();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Unblock this user?" size="xs" layout="plain" className="sm:max-w-[420px]">
        <p className="px-6 pt-3 text-[15px] leading-[22px] text-ink">{name} will be able to message you again, and can be matched with you for visits.</p>
        <Footer onCancel={() => onOpenChange(false)}>
          <Button size="lg" loading={m.isPending}
            onClick={() => m.mutate({ userId, block: false }, { onSuccess: () => { toast.success(`${name} unblocked`); onOpenChange(false); } })}>
            Unblock
          </Button>
        </Footer>
      </DialogContent>
    </Dialog>
  );
}
