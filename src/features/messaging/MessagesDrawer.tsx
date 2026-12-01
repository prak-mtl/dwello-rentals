import * as React from 'react';
import * as D from '@radix-ui/react-dialog';
import { Search, X } from 'lucide-react';
import { cn, relativeTime } from '@/lib/utils';
import { mediaUrl } from '@/lib/media';
import { Avatar, Button, DrawerContent, EmptyState, ErrorState, Skeleton } from '@/components/ui';
import { SnowGlobeHouse } from '@/components/illustrations';
import { useAuth } from '@/features/auth/AuthProvider';
import { useAuthModal } from '@/features/auth/AuthModal';
import { useThreads, type ThreadRow } from './api';
import { ChatView } from './ChatView';

/** S04 messages drawer; the chat (S07–S10) opens in the same drawer. */
export function MessagesDrawer({ open, onOpenChange, threadId, onThreadChange }: {
  open: boolean; onOpenChange: (o: boolean) => void; threadId: string | null; onThreadChange: (id: string | null) => void;
}) {
  const { session } = useAuth();
  const { open: openAuth } = useAuthModal();
  const { data: threads, isLoading, error, refetch } = useThreads(open);
  const [q, setQ] = React.useState('');
  const active = threads?.find((t) => t.thread_id === threadId);
  const s = q.trim().toLowerCase();
  const filtered = (threads ?? []).filter((t) => !s || [t.counterpart_first_name, t.listing_title, t.last_message].some((x) => x?.toLowerCase().includes(s)));

  return (
    <D.Root open={open} onOpenChange={onOpenChange} modal={false}>
      <DrawerContent title="Messages" className="md:w-[540px]" onInteractOutside={(e) => e.preventDefault()}>
        {active ? (
          <ChatView thread={active} onBack={() => onThreadChange(null)} />
        ) : (
          <div className="flex h-full flex-col">
            <div className="flex items-center justify-between px-4 pb-2 pt-5">
              <h2 className="text-[20px] font-medium leading-7 text-ink">Messages</h2>
              <D.Close aria-label="Close messages" className="grid h-11 w-11 place-items-center rounded-full text-ink hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                <X className="h-5 w-5" strokeWidth={1.5} aria-hidden />
              </D.Close>
            </div>
            {!session ? (
              <EmptyState illustration={<SnowGlobeHouse />} title="Log in to see your messages"
                body="Chats open once an agent accepts your visit, or when you reserve a visit with an owner." action={<Button onClick={() => openAuth()}>Log in or sign up</Button>} />
            ) : (
              <>
                <div className="relative px-4 py-3">
                  <Search className="pointer-events-none absolute left-8 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-muted" strokeWidth={1.5} aria-hidden />
                  <label htmlFor="msg-search" className="sr-only">Search messages</label>
                  <input id="msg-search" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)}
                    className="h-11 w-full rounded-full border border-[#BDBDBD] bg-white pl-11 pr-4 text-body placeholder:text-ink-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary" />
                </div>
                <div className="flex-1 overflow-y-auto pb-4">
                  {isLoading && <div className="space-y-2 px-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-[100px]" />)}</div>}
                  {error && <ErrorState error={error} onRetry={() => refetch()} />}
                  {threads && threads.length === 0 && (
                    <EmptyState illustration={<SnowGlobeHouse />} title="No messages yet"
                      body="Chats start once an agent accepts your visit request, or when you reserve a visit on an owner-hosted home." />
                  )}
                  {threads && threads.length > 0 && filtered.length === 0 && <p className="px-5 py-8 text-center text-sm text-ink-muted">No conversations match “{q}”.</p>}
                  <ul className="flex flex-col gap-1 px-0.5" aria-label="Conversations">
                    {filtered.map((t) => <ThreadItem key={t.thread_id} t={t} onOpen={() => onThreadChange(t.thread_id)} />)}
                  </ul>
                </div>
              </>
            )}
          </div>
        )}
      </DrawerContent>
    </D.Root>
  );
}

function ThreadItem({ t, onOpen }: { t: ThreadRow; onOpen: () => void }) {
  const unread = t.unread_count > 0;
  return (
    <li>
      <button type="button" onClick={onOpen} aria-label={`${t.counterpart_first_name ?? 'Conversation'}, ${t.counterpart_role}, ${t.listing_title}${unread ? `, ${t.unread_count} unread` : ''}`}
        className={cn('flex w-full items-center gap-4 rounded-lg px-4 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary',
          unread ? 'bg-primary-soft hover:bg-primary-soft/80' : 'hover:bg-surface-muted')}>
        <span className="relative h-[80px] w-[90px] shrink-0">
          <span className="absolute right-0 top-0 h-[80px] w-[80px] overflow-hidden rounded-[10px] bg-surface-band">
            {t.cover_path && <img src={mediaUrl(t.cover_path, 'thumb')} alt="" loading="lazy" className="h-full w-full object-cover" />}
          </span>
          <Avatar first={t.counterpart_first_name} last={t.counterpart_last_initial} src={t.counterpart_avatar} size={40} className="absolute bottom-[-6px] left-0 ring-2 ring-white" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center justify-between gap-2">
            <span className="truncate text-[16px] leading-6 text-ink">{t.counterpart_first_name} {t.counterpart_last_initial ?? ''}
              <span className="ml-1.5 text-xs text-ink-muted">{t.counterpart_role}</span></span>
            {unread && <span className="grid h-6 min-w-6 shrink-0 place-items-center rounded-full bg-ink px-1.5 text-xs font-semibold text-white" aria-hidden>{t.unread_count}</span>}
          </span>
          <span className={cn('block truncate text-[15px] leading-6', unread ? 'text-ink' : 'text-ink-muted')}>{t.last_message ?? 'No messages yet'}</span>
          <span className="flex items-center justify-between gap-2 text-sm text-ink-muted">
            <span className="truncate">{t.listing_title}</span>
            <span className="shrink-0">{relativeTime(t.last_message_at)}</span>
          </span>
        </span>
      </button>
    </li>
  );
}
