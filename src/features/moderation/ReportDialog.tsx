import * as React from 'react';
import * as RadioGroup from '@radix-ui/react-radio-group';
import { toast } from 'sonner';
import { Button, Dialog, DialogContent } from '@/components/ui';
import { useSubmitReport, type ReportReason } from './api';

/** S17 copy, verbatim. */
const REASONS: { value: ReportReason; label: string }[] = [
  { value: 'SPAM', label: 'Spam or irrelevant messages' },
  { value: 'FAKE_LISTING', label: 'Fake or suspicious listing' },
  { value: 'INAPPROPRIATE', label: 'Inappropriate behaviour' },
  { value: 'OTHER', label: 'Other' },
];

/** S17 report flow: reason → Next → "Tell us more" → Submit report. Works for a conversation or a listing. */
export function ReportDialog({ open, onOpenChange, threadId, listingId }: {
  open: boolean; onOpenChange: (o: boolean) => void; threadId?: string; listingId?: string;
}) {
  const [step, setStep] = React.useState<'reason' | 'details'>('reason');
  const [reason, setReason] = React.useState<ReportReason | ''>('');
  const [details, setDetails] = React.useState('');
  const submit = useSubmitReport();
  React.useEffect(() => { if (open) { setStep('reason'); setReason(''); setDetails(''); submit.reset(); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const title = threadId ? 'Report conversation' : 'Report listing';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={title} size="xs" layout="plain" className="sm:max-w-[460px]">
        {step === 'reason' ? (
          <>
            <RadioGroup.Root value={reason} onValueChange={(v) => setReason(v as ReportReason)} aria-label="Reason" className="flex flex-col px-6 pt-2">
              {REASONS.map((r) => (
                <label key={r.value} className="flex min-h-[44px] cursor-pointer items-center gap-3 text-[15px] text-ink">
                  <RadioGroup.Item value={r.value}
                    className="grid h-5 w-5 shrink-0 place-items-center rounded-full border-2 border-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2">
                    <RadioGroup.Indicator className="h-2.5 w-2.5 rounded-full bg-ink" />
                  </RadioGroup.Item>
                  {r.label}
                </label>
              ))}
            </RadioGroup.Root>
            <Footer onCancel={() => onOpenChange(false)}>
              <Button size="lg" disabled={!reason} onClick={() => setStep('details')}>Next</Button>
            </Footer>
          </>
        ) : (
          <>
            <div className="px-6 pt-2">
              <label htmlFor="report-details" className="text-sm text-ink">Tell us more</label>
              <textarea id="report-details" maxLength={2000} value={details} onChange={(e) => setDetails(e.target.value)} placeholder="Write a message"
                className="mt-3 min-h-[100px] w-full resize-y rounded-card border border-[#BDBDBD] px-4 py-3 text-body placeholder:text-ink-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary" />
              <p className="mt-1 text-xs text-ink-muted">Optional. Only Dwello sees this; the person you report isn't told.</p>
              {submit.error && <p role="alert" className="mt-2 text-sm text-danger">{(submit.error as Error).message}</p>}
            </div>
            <Footer onCancel={() => onOpenChange(false)}>
              <Button size="lg" loading={submit.isPending}
                onClick={() => submit.mutate({ reason: reason as ReportReason, details, threadId, listingId }, {
                  onSuccess: () => { toast.success("Report submitted. Thanks, our team will review it."); onOpenChange(false); },
                })}>Submit report</Button>
            </Footer>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Footer({ onCancel, children }: { onCancel: () => void; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-end gap-6 px-6 pb-6 pt-6">
      <button type="button" onClick={onCancel} className="text-body text-ink underline underline-offset-4 hover:text-primary focus-visible:rounded focus-visible:ring-2 focus-visible:ring-primary">Cancel</button>
      {children}
    </div>
  );
}
