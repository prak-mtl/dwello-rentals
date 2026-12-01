import { Heart } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuth } from '@/features/auth/AuthProvider';
import { useAuthModal } from '@/features/auth/AuthModal';
import { useFavouriteIds, useToggleFavourite } from './api';

export function FavouriteButton({ listingId, label, className, withText }: {
  listingId: string; label?: string; className?: string; withText?: boolean;
}) {
  const { session } = useAuth();
  const { open } = useAuthModal();
  const ids = useFavouriteIds();
  const toggle = useToggleFavourite();
  const on = toggle.isPending ? !!toggle.variables?.on : ids.has(listingId);
  const name = label ?? 'this home';
  return (
    <button type="button" aria-pressed={on}
      aria-label={on ? `Remove ${name} from favourites` : `Save ${name} to favourites`}
      onClick={(e) => {
        e.preventDefault(); e.stopPropagation();
        if (!session) {
          // Resume the save once they've logged in, without leaving the page.
          open('Log in to save homes to your favourites.', { onSuccess: () => toggle.mutate({ listingId, on: true }) });
          return;
        }
        toggle.mutate({ listingId, on: !on });
      }}
      className={cn('inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-2 rounded-full focus-visible:ring-2 focus-visible:ring-primary',
        withText && 'px-2 text-sm font-medium underline underline-offset-2 hover:text-primary', className)}>
      <Heart className={cn(withText ? 'h-[18px] w-[18px]' : 'h-6 w-6', on ? 'fill-[#FFD9D9] text-[#E5484D]' : 'text-ink')} strokeWidth={1.5} aria-hidden />
      {withText && (on ? 'Saved' : 'Mark as favourite')}
    </button>
  );
}
