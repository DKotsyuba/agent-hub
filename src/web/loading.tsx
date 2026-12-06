/** Skeleton shapes used by pending inventories, cards and collector reads. */
import { Skeleton } from '../components/ui/skeleton';
import { useWebText } from './ui';

/** Mirrors the requested content shape while keeping decoration out of the accessibility tree. */
export function Loading({ shape = 'rows', count = 4 }: { shape?: 'rows' | 'cards' | 'tiles' | 'disk'; count?: number }) {
  const { label } = useWebText();
  return <div role="status" aria-label={label('Loading')} className="web-loading" data-shape={shape}>
    {shape === 'disk' && <Skeleton className="web-loading-map" aria-hidden="true" />}
    {Array.from({ length: count }, (_, index) => <div key={index} className="web-loading-item" aria-hidden="true">
      <Skeleton className="web-loading-title" /><Skeleton className="web-loading-value" /><Skeleton className="web-loading-line" />
    </div>)}
  </div>;
}
