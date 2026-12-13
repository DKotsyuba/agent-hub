/** Read-only context telemetry shared by the root execution and the selected subagent. */
import { useId } from 'react';
import type { ContextPoint, ContextSnapshot } from '@agent-hub/domain';
import { useWebText } from './ui';

/** Optional context fields of a child response. An absent history has unknown coverage. */
interface ContextObservation {
  context?: ContextSnapshot | null;
  contextHistory?: readonly ContextPoint[];
}

/** Shows the selected session's telemetry, using the tree only when the direct snapshot is absent. */
export function SessionContextMeter({ context, fallback }: { context?: ContextSnapshot | null; fallback?: ContextSnapshot | null }) {
  const { label, n, percent: formatPercent } = useWebText();
  const snapshot = context ?? fallback;
  if (!snapshot) return null;
  const percent = reportedPercent(snapshot);
  const { usedTokens, windowTokens } = snapshot;
  if (percent === null && usedTokens === null && windowTokens === null) return null;
  const ratio = label('Context token ratio');
  return <span className="session-context-compact">
    {percent !== null && <span className="session-context-fill">
      <meter min={0} max={100} value={Math.min(100, percent)} aria-label={label('Context summary')} aria-valuetext={formatPercent(percent)} />
      <span aria-hidden="true">{formatPercent(percent)}</span>
    </span>}
    {(usedTokens !== null || windowTokens !== null) && <span>{ratio
      .replace('{used}', usedTokens === null ? '—' : n(usedTokens))
      .replace('{total}', windowTokens === null ? '—' : n(windowTokens))}</span>}
  </span>;
}

/** Returns the reported percentage when it can be represented by the meter. */
function reportedPercent(context: ContextSnapshot | null | undefined): number | null {
  const percent = context?.usedPct;
  return percent != null && Number.isFinite(percent) && percent >= 0 ? percent : null;
}

/** Shows observed context and history independently, preserving unknown counters and timestamps. */
export function SessionContext({ observation }: { observation: ContextObservation }) {
  const titleId = useId();
  const { label, n, clock, percent: formatPercent } = useWebText();
  const { context, contextHistory } = observation;
  const percent = reportedPercent(context);
  /** Formats a reported token count without turning unknown into zero. */
  const tokens = (key: string, value: number | null) => label(key).replace('{count}', value === null ? label('Context unknown') : n(value));

  return <section className="session-context" aria-labelledby={titleId}>
    <h3 id={titleId}>{label('Subagent context')}</h3>
    {context ? <>
      {percent !== null && <div className="session-context-meter">
        <meter min={0} max={100} value={Math.min(100, percent)} aria-labelledby={titleId} aria-valuetext={formatPercent(percent)} />
        <span aria-hidden="true">{formatPercent(percent)}</span>
      </div>}
      <p className="session-context-values">
        <span>{tokens('Context used tokens', context.usedTokens)}</span>
        <span>{tokens('Context free tokens', context.freeTokens)}</span>
        {context.windowTokens !== null && <span>{tokens('Context window tokens', context.windowTokens)}</span>}
        {context.compactLimitTokens !== null && <span>{tokens('Context compaction limit', context.compactLimitTokens)}</span>}
      </p>
      <p className="web-muted session-context-values">
        <span>{tokens('Context compactions', context.compactions)}</span>
        {context.observedAtMs !== null && <span>{label('Context observed at').replace('{time}', clock(context.observedAtMs))}</span>}
      </p>
    </> : <p className="web-muted">{label('Context usage unavailable')}</p>}
    {contextHistory?.length ? <details><summary>{label('Context timeline')}</summary><ContextTimeline points={contextHistory} /></details>
      : <p className="web-muted">{label(contextHistory === undefined ? 'Context history unavailable' : 'Context history empty')}</p>}
  </section>;
}

/** Shows points in producer order, including compactions without a timestamp. */
function ContextTimeline({ points }: { points: readonly ContextPoint[] }) {
  const { label, n, clock } = useWebText();
  /** Formats a point counter without inferring an unreported value. */
  const tokens = (key: string, value: number | null) => label(key).replace('{count}', value === null ? label('Context unknown') : n(value));
  return <ol className="session-context-timeline">
    {points.map((point, index) => <li key={index}>
      <div className="session-context-values">
        <strong>{label(point.kind === 'compaction' ? 'Context compaction' : point.kind === 'turn' ? 'Context turn' : 'Context observation')}</strong>
        <span className="web-muted">{point.atMs === null ? label('Context time unknown') : clock(point.atMs)}</span>
      </div>
      <div className="session-context-values">
        {point.kind === 'compaction' && <span>{tokens('Context pre-compaction tokens', point.preCompactionTokens)}</span>}
        <span>{tokens('Context used tokens', point.usedTokens)}</span>
        {point.windowTokens !== null && <span>{tokens('Context window tokens', point.windowTokens)}</span>}
      </div>
    </li>)}
  </ol>;
}
