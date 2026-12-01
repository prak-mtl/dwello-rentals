import { Link } from 'react-router-dom';
import { Button, EmptyState } from '@/components/ui';
import { Mailbox } from '@/components/illustrations';

export function NotFound() {
  return <EmptyState className="min-h-[60vh]" illustration={<Mailbox />} title="We couldn't find that page"
    body="The link may be broken, or the page may have moved." action={<Button asChild><Link to="/">Go home</Link></Button>} />;
}
