import * as React from 'react';
import { Link } from 'react-router-dom';
import * as D from '@radix-ui/react-dialog';
import { toast } from 'sonner';
import { ArrowLeft, Ban, CheckCheck, FileText, Flag, Home, MoreHorizontal, Paperclip, SendHorizontal, X } from 'lucide-react';
import { format, isToday, isYesterday } from 'date-fns';
import { cn, formatIST, toIST } from '@/lib/utils';
import { Avatar, ErrorState, Menu, MenuContent, MenuItem, MenuTrigger, Spinner } from '@/components/ui';
import { SnowGlobeHouse } from '@/components/illustrations';
import { useAuth } from '@/features/auth/AuthProvider';
import { ReportDialog } from '@/features/moderation/ReportDialog';
import { BlockDialog, UnblockDialog } from '@/features/moderation/BlockDialog';
import { attachmentProblem, markThreadRead, useAttachmentUrl, useMessages, useMessagesRealtime, useSendMessage, type Message, type ThreadRow } from './api';
import { ThreadDetailsPanel } from './ThreadDetailsPanel';

const dayLabel = (iso: string) => { const d = toIST(iso); return isToday(d) ? 'Today' : isYesterday(d) ? 'Yesterday' : format(d, 'EEE, d MMM'); };

/**
 * S07–S10 chat (+ S18 block). Contact masking happens server-side in the messages trigger;
 * the client renders plain text only: no linkify, no tel: links (BR-006).
 */
export function ChatView({ thread, onBack }: { thread: ThreadRow; onBack: () => void }) {
  const { userId } = useAuth();
  const { data: messages, isLoading, error, refetch } = useMessages(thread.thread_id);
  const send = useSendMessage(thread.thread_id);
  useMessagesRealtime(thread.thread_id);
  const [draft, setDraft] = React.useState('');
  const [file, setFile] = React.useState<File | null>(null);
  const [panel, setPanel] = React.useState<'chat' | 'details'>('chat');
  const [dialog, setDialog] = React.useState<null | 'report' | 'block' | 'unblock'>(null);
  const endRef = React.useRef<HTMLDivElement>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const name = [thread.counterpart_first_name, thread.counterpart_last_initial].filter(Boolean).join(' ') || 'Conversation';

  const count = messages?.length ?? 0;
  const lastIncomingUnread = messages?.some((m) => m.sender_id !== userId && !m.read_at);
  React.useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [count, panel]);
  React.useEffect(() => { if (lastIncomingUnread) markThreadRead(thread.thread_id); }, [lastIncomingUnread, thread.thread_id]);

  const closed = thread.listing_status === 'RENTED' || thread.listing_status === 'INACTIVE';
  const canSend = !closed && !thread.blocked;
  const submit = () => {
    const body = draft.trim();
    if ((!body && !file) || !canSend) return;
    const f = file;
    setDraft(''); setFile(null);
    send.mutate({ body, file: f }, { onError: (e) => { setDraft(body); setFile(f); toast.error((e as Error).message); } });
  };
  const pick = (f: File | undefined) => {
    if (!f) return;
    const problem = attachmentProblem(f);
    if (problem) { toast.error(problem); return; }
    setFile(f);
  };

  const header = (
    <header className="flex items-center gap-3 px-3 pb-2 pt-4">
      <button onClick={panel === 'details' ? () => setPanel('chat') : onBack} aria-label={panel === 'details' ? 'Back to chat' : 'Back to messages'}
        className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-ink hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
        <ArrowLeft className="h-5 w-5" strokeWidth={1.5} aria-hidden />
      </button>
      <Avatar first={thread.counterpart_first_name} last={thread.counterpart_last_initial} src={thread.counterpart_avatar} size={40} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[16px] leading-5 text-ink">{name}</p>
        <p className="truncate text-xs text-ink-muted">{thread.counterpart_role}</p>
      </div>
      <Menu>
        <MenuTrigger aria-label="Conversation options" className="grid h-11 w-11 place-items-center rounded-full text-ink hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
          <MoreHorizontal className="h-5 w-5" aria-hidden />
        </MenuTrigger>
        <MenuContent align="end" className="min-w-[200px]">
          <MenuItem onSelect={() => setPanel('details')}><Home className="h-4 w-4" aria-hidden />View Details</MenuItem>
          {thread.blocked_by_me
            ? <MenuItem onSelect={() => setDialog('unblock')}><Ban className="h-4 w-4" aria-hidden />Unblock</MenuItem>
            : <MenuItem onSelect={() => setDialog('block')} disabled={thread.blocked}><Ban className="h-4 w-4" aria-hidden />Block</MenuItem>}
          <MenuItem onSelect={() => setDialog('report')}><Flag className="h-4 w-4" aria-hidden />Report</MenuItem>
        </MenuContent>
      </Menu>
      <D.Close aria-label="Close messages" className="grid h-11 w-11 place-items-center rounded-full text-ink hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
        <X className="h-5 w-5" strokeWidth={1.5} aria-hidden />
      </D.Close>
    </header>
  );

  const dialogs = (
    <>
      <ReportDialog open={dialog === 'report'} onOpenChange={(o) => !o && setDialog(null)} threadId={thread.thread_id} />
      <BlockDialog open={dialog === 'block'} onOpenChange={(o) => !o && setDialog(null)} userId={thread.counterpart_id} name={name} firstName={thread.counterpart_first_name ?? name} />
      <UnblockDialog open={dialog === 'unblock'} onOpenChange={(o) => !o && setDialog(null)} userId={thread.counterpart_id} name={name} />
    </>
  );

  if (panel === 'details') {
    return <div className="flex h-full flex-col">{header}<ThreadDetailsPanel listingId={thread.listing_id} cover={thread.cover_path} />{dialogs}</div>;
  }

  let lastDay = '';
  const lastMine = [...(messages ?? [])].reverse().find((m) => m.sender_id === userId && !m.pending);
  return (
    <div className="flex h-full flex-col">
      {header}
      <div className="flex-1 overflow-y-auto px-4 pb-4" aria-live="polite" aria-label={`Conversation with ${name}`}>
        <div className={cn('flex flex-col items-center text-center', count ? 'pb-6 pt-4' : 'h-full justify-center')}>
          <SnowGlobeHouse size={count ? 80 : 96} />
          <p className="mt-3 text-[18px] font-semibold leading-6 text-ink">Somewhere out there is<br />your cosy little corner</p>
          <p className="mt-1 max-w-[320px] text-sm text-ink-muted">Ask a question, get to know the place, and see if this could be your somewhere</p>
        </div>
        {isLoading && <Spinner />}
        {error && <ErrorState error={error} onRetry={() => refetch()} />}
        <ol className="flex flex-col gap-3">
          {messages?.map((m) => {
            const mine = m.sender_id === userId;
            const day = dayLabel(m.created_at);
            const sep = day !== lastDay; lastDay = day;
            return (
              <React.Fragment key={m.id}>
                {sep && <li className="py-1 text-center text-sm text-ink" aria-label={day}>{day}</li>}
                <li className={cn('flex items-end gap-2', mine ? 'justify-end' : 'justify-start')}>
                  {!mine && <Avatar first={thread.counterpart_first_name} src={thread.counterpart_avatar} size={36} className="mb-1" />}
                  <div className={cn('max-w-[85%] rounded-[10px] px-3 pb-1.5 pt-2.5 text-[15px] leading-[22px] text-ink',
                    mine ? 'bg-[#D6E4FF]' : 'bg-[#F2F2F2]', m.pending && 'opacity-60')}>
                    {(m.attachment_path || m.localPreview || m.attachment_name) && <Attachment m={m} />}
                    {m.body && <p className="whitespace-pre-wrap break-words">{m.body}</p>}
                    <p className={cn('mt-1 flex items-center gap-1 text-[11px] text-ink-muted', mine && 'justify-end')}>
                      {m.pending ? 'Sending…' : formatIST(m.created_at, 'h:mm a')}
                      {mine && m.id === lastMine?.id && m.read_at && <span className="inline-flex items-center gap-0.5 text-primary"><CheckCheck className="h-3.5 w-3.5" aria-hidden />Seen</span>}
                    </p>
                  </div>
                </li>
              </React.Fragment>
            );
          })}
        </ol>
        <div ref={endRef} />
      </div>

      {closed ? (
        <div role="status" className="mx-4 mb-4 rounded-card border border-teal-line bg-teal-bg px-6 py-3 text-center text-[15px] leading-5 text-teal-fg">
          <p className="font-semibold">Looks like this home has found a tenant.</p>
          <p>This property is no longer available, but your next home might be just around the corner.{' '}
            <Link to="/" className="underline underline-offset-2">Explore other places you'll love.</Link></p>
        </div>
      ) : thread.blocked_by_me ? (
        <div role="status" className="mx-4 mb-4 rounded-card border border-[#F4A9A3] bg-danger-soft px-6 py-3 text-center text-[15px] leading-5 text-danger">
          <p className="font-semibold">You've blocked this person.</p>
          <p>You won't receive messages from them. You can unblock them anytime from <Link to="/settings/blocked" className="underline underline-offset-2">Settings → Blocked users</Link>.</p>
        </div>
      ) : thread.counterpart_deleted ? (
        <p role="status" className="mx-4 mb-4 rounded-card bg-neutral-soft px-4 py-3 text-center text-sm text-ink">This person has left Dwello. You can't message them anymore.</p>
      ) : thread.blocked ? (
        <p role="status" className="mx-4 mb-4 rounded-card bg-neutral-soft px-4 py-3 text-center text-sm text-ink">You can't reply to this conversation.</p>
      ) : (
        <form className="px-4 pb-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          {file && (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-lg bg-surface-muted px-3 py-2 text-sm">
              <span className="flex min-w-0 items-center gap-2"><FileText className="h-4 w-4 shrink-0" aria-hidden /><span className="truncate">{file.name}</span>
                <span className="shrink-0 text-xs text-ink-muted">{(file.size / 1048576).toFixed(1)} MB</span></span>
              <button type="button" aria-label="Remove attachment" onClick={() => setFile(null)} className="grid h-8 w-8 place-items-center rounded-full hover:bg-white"><X className="h-4 w-4" aria-hidden /></button>
            </div>
          )}
          <div className="flex items-end gap-2 rounded-[14px] border border-[#BDBDBD] bg-white px-2 py-1.5 focus-within:ring-2 focus-within:ring-primary">
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" className="sr-only" id={`attach-${thread.thread_id}`}
              onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
            <button type="button" aria-label="Attach a photo or PDF (up to 10 MB)" onClick={() => fileRef.current?.click()}
              className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-ink hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
              <Paperclip className="h-5 w-5" strokeWidth={1.5} aria-hidden />
            </button>
            <label htmlFor={`composer-${thread.thread_id}`} className="sr-only">Message</label>
            <textarea id={`composer-${thread.thread_id}`} rows={1} value={draft} maxLength={4000} placeholder="Write a message"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } }}
              className="max-h-32 min-h-[40px] flex-1 resize-none bg-transparent py-2 text-body text-ink placeholder:text-ink-muted focus:outline-none" />
            <button type="submit" aria-label="Send message" disabled={!draft.trim() && !file}
              className="grid h-9 w-9 shrink-0 place-items-center self-center rounded-full bg-primary text-white transition-opacity disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2">
              <SendHorizontal className="h-4 w-4" aria-hidden />
            </button>
          </div>
          {!thread.unlocked && <p className="mt-2 text-xs text-ink-muted">Phone numbers and emails are hidden until 4 hours before your visit.</p>}
        </form>
      )}
      {dialogs}
    </div>
  );
}

function Attachment({ m }: { m: Message }) {
  const url = useAttachmentUrl(m.attachment_path);
  const isImage = (m.attachment_type ?? '').startsWith('image/');
  const href = url.data;
  if (isImage) {
    const src = m.localPreview ?? href;
    return (
      <a href={href} target="_blank" rel="noreferrer" className="mb-1.5 block overflow-hidden rounded-lg bg-white/60" aria-label={`Open image ${m.attachment_name ?? ''}`}>
        {src ? <img src={src} alt={m.attachment_name ?? 'Attachment'} className="max-h-60 w-full object-cover" /> : <div className="h-32 w-48 animate-pulse" />}
      </a>
    );
  }
  return (
    <a href={href} target="_blank" rel="noreferrer" className="mb-1.5 flex items-center gap-2 rounded-lg bg-white/70 px-3 py-2 text-sm underline-offset-2 hover:underline">
      <FileText className="h-5 w-5 shrink-0" aria-hidden /><span className="truncate">{m.attachment_name ?? 'Document.pdf'}</span>
    </a>
  );
}
