/** Localized empty feedback shared by inventory, analytics and source panels. */
import type { ReactNode } from 'react';
import { Inbox } from 'lucide-react';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '../components/ui/empty';
import { useWebText } from './ui';

/** Explains an empty result and offers an action when one is available. */
export function EmptyState({ title, description = 'No matching data description', action }: {
  title: string; description?: string; action?: ReactNode;
}) {
  const { label } = useWebText();
  return <Empty className="web-empty-state" role="status">
    <EmptyHeader>
      <EmptyMedia variant="icon"><Inbox aria-hidden="true" /></EmptyMedia>
      <EmptyTitle>{label(title)}</EmptyTitle>
      <EmptyDescription>{label(description)}</EmptyDescription>
    </EmptyHeader>
    {action && <EmptyContent>{action}</EmptyContent>}
  </Empty>;
}
