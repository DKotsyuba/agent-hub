/** Skeleton shapes used by pending inventories, cards and collector reads. */
import { useEffect, useState } from 'react';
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

/** A skeleton appears only after a read has been pending this long; faster reads replace nothing and flash nothing. */
export const SKELETON_DELAY_MS = 150;
/** The wait in progress: a skeleton that mounts right after another unmounted continues that wait instead of restarting it. */
const wait = { start: 0, end: 0 };

/** Time already spent waiting: a wait that ended less than 100 ms ago is the same wait, anything older starts at zero. */
export function waitElapsed(state: { start: number; end: number }, now: number): number {
  if (now - state.end > 100) state.start = now;
  return now - state.start;
}

/** Placeholder rows in the order and sizes of a real history: message cards (with their line counts) and compact tool rows. */
const HISTORY_SHAPE: readonly (3 | 2 | 'tool')[] = [3, 'tool', 'tool', 2, 'tool', 3];

/**
 * One stable placeholder for a history feed (transcript or discussion). It has the final list's row heights and widths, sits at
 * the top of the feed where the first rows appear, and is replaced in place by them. Shown only if loading takes longer than 150 ms.
 */
export function HistorySkeleton() {
  const { label } = useWebText();
  const [elapsed, setElapsed] = useState(() => waitElapsed(wait, Date.now()));
  useEffect(() => {
    const timer = elapsed < SKELETON_DELAY_MS ? window.setTimeout(() => setElapsed(SKELETON_DELAY_MS), SKELETON_DELAY_MS - elapsed) : undefined;
    return () => { window.clearTimeout(timer); wait.end = Date.now(); };
  }, []);
  if (elapsed < SKELETON_DELAY_MS) return null;
  return <div role="status" aria-label={label('Loading')} className="web-history-skeleton">
    {HISTORY_SHAPE.map((shape, index) => shape === 'tool'
      ? <div key={index} className="web-skeleton-tool" aria-hidden="true"><Skeleton className="web-skeleton-icon" /><Skeleton className="web-skeleton-name" /><Skeleton className="web-skeleton-code" /></div>
      : <div key={index} className="web-skeleton-message" aria-hidden="true">
        <Skeleton className="web-skeleton-meta" />
        {Array.from({ length: shape }, (_, line) => <Skeleton key={line} className="web-skeleton-line" style={{ width: line === shape - 1 ? '58%' : '100%' }} />)}
      </div>)}
  </div>;
}

/** The history feed's frame (coverage bar and scroll container) around its skeleton, for the wait before a feed component can mount. */
export function HistoryPending() {
  return <section className="web-history">
    <div className="web-history-bar"><span className="web-history-coverage">{'\u00a0'}</span></div>
    <div className="web-history-body"><div className="web-transcript"><HistorySkeleton /></div></div>
  </section>;
}
