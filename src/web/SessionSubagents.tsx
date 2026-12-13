/** Subagent tree of one session execution: status, model, effort, usage, task and transcript of every child. */
import { useCallback, useContext, type MouseEvent, type ReactNode } from 'react';
import type { SessionSubagents as SubagentTree, Subagent, SubagentStatus } from '@agent-hub/domain';
import { SUBAGENT_LIVE } from '@agent-hub/domain';
import { Badge } from '../components/ui/badge';
import { client, errorCode } from './data';
import { EmptyState } from './empty';
import { Loading } from './loading';
import { sessionModel } from './model';
import { pollProcess, type ProcessRead, type Subscribe } from './process-poll';
import { useVisibleProcessRead } from './ProcessViewer';
import { SessionContext } from './SessionContext';
import { Transcript } from './history';
import { countNodes, subagentTree, treeUsage, usageTotal, type SubagentNode } from './subagent-tree';
import { Facts, href, Link, Navigation, Text, useWebText } from './ui';

/** Refresh interval while the execution or any child can still change, and the slow one afterwards. */
export const SUBAGENT_POLL_MS = 5_000;
/** Slow refresh of a finished execution, so a late status correction still arrives. */
export const SUBAGENT_IDLE_MS = 60_000;

/** Fixed user-facing states of a failed read; the producer's text is never shown. */
const FAILURES = {
  unsupported: 'Subagents need a newer Run', denied: 'Subagents access denied.',
  stale: 'Subagents stale.', unavailable: 'Could not refresh subagents.',
} as const;

/** Maps sanitized HTTP failures into the viewer states; an unknown Run method is the older-Run state. */
function failure(error: unknown): ProcessRead<never> {
  switch (errorCode(error)) {
    case 'unsupported_capability': return { error: 'unsupported' };
    case 'forbidden': return { error: 'denied' };
    case 'stale_boundary': return { error: 'stale' };
    default: return { error: 'unavailable' };
  }
}

/** Badge tone of a child status; terminal failure is an error and a live child is active. */
function tone(status: SubagentStatus) {
  return status === 'running' || status === 'pending' ? 'active' : status === 'errored' ? 'error'
    : status === 'completed' ? 'good' : status === 'orphaned' || status === 'interrupted' || status === 'unknown' ? 'warning' : 'neutral';
}

/** Localized status of one child, with the reason Run reported for an orphan or closed child. */
function SubagentStatusBadge({ item }: { item: Subagent }) {
  const { label } = useWebText();
  return <Badge variant="outline" className="web-status" data-tone={tone(item.status)}
    title={item.statusReason ? label('Subagent reason ' + item.statusReason) : undefined}>{label('Subagent status ' + item.status)}</Badge>;
}

/** A token count that is unknown stays a dash and never becomes zero. */
function useTokens() {
  const { n } = useWebText();
  return (value: number | null) => value === null ? '—' : n(value);
}

/** Facts of the selected child; unknown values stay dashes. */
function SubagentFacts({ item, byId, hrefFor }: { item: Subagent; byId: ReadonlyMap<string, Subagent>; hrefFor: (id: string | null) => string }) {
  const { label, clock, duration } = useWebText();
  const tokens = useTokens();
  const usage = item.usage;
  const continued = item.continuesId ? byId.get(item.continuesId) : undefined;
  return <>
    <Facts rows={[
      ['Subagent status', <SubagentStatusBadge key="status" item={item} />],
      ...(item.statusReason ? [['Subagent status reason', label('Subagent reason ' + item.statusReason)] as [string, ReactNode]] : []),
      ['Subagent role', item.role], ['Subagent model', sessionModel(item.model, item.effort)],
      ...(item.kind === 'spawn' ? [] : [['Subagent kind', item.kind] as [string, ReactNode]]),
      ['Subagent mode', item.background === null ? null : label(item.background ? 'Subagent mode background' : 'Subagent mode foreground')],
      ['Subagent started', clock(item.startedAtMs)], ['Subagent finished', item.finishedAtMs === null ? null : clock(item.finishedAtMs)],
      ['Subagent duration', item.durationMs === null ? null : duration(item.durationMs)],
      ['Subagent active time', item.activeMs === null ? null : duration(item.activeMs)], ['Subagent turns', item.turnCount],
      ...(item.continuesId ? [['Subagent continues from', <Link key="continues" className="web-link" href={hrefFor(item.continuesId)}>
        {continued ? subagentName(continued, label) : item.continuesId}</Link>] as [string, ReactNode]] : []),
    ]} />
    {usage && <>
      <h3 className="subagent-heading">{label('Subagent usage')}</h3>
      <Facts rows={[
        ['Subagent input tokens', tokens(usage.inputTokens)], ['Subagent output tokens', tokens(usage.outputTokens)],
        ['Subagent cache read tokens', tokens(usage.cacheReadTokens)], ['Subagent cache write tokens', tokens(usage.cacheWriteTokens)],
        ['Subagent reasoning tokens', tokens(usage.reasoningTokens)], ['Subagent total tokens', tokens(usage.totalTokens)],
        ['Subagent usage complete', usage.complete],
      ]} />
    </>}
  </>;
}

/** The displayed name of one child: its label, else its role, else an explicit unnamed marker. */
function subagentName(item: Subagent, label: (key: string) => string) {
  return item.label || item.role || label('Subagent unnamed');
}

/** One row of the tree and, nested in the same list item, its children. */
function Node({ node, selected, hrefFor, select }: {
  node: SubagentNode; selected: string | null; hrefFor: (id: string | null) => string; select: (id: string, event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const { label } = useWebText();
  const tokens = useTokens();
  const { item } = node;
  const model = sessionModel(item.model, item.effort);
  const total = usageTotal(item.usage);
  return <li className="subagent-item">
    <Link href={hrefFor(item.id)} className="subagent-node" aria-current={selected === item.id ? 'true' : undefined} data-focus-key={'subagent:' + item.id}
      onClick={event => select(item.id, event)}>
      <SubagentStatusBadge item={item} />
      <strong className="subagent-name" title={subagentName(item, label)}>{subagentName(item, label)}</strong>
      <span className="subagent-meta">
        {item.role && item.label && <span>{item.role}</span>}
        {model && <span>{model}</span>}
        {item.background && <span>{label('Subagent background')}</span>}
      </span>
      <span className="subagent-tokens" title={label('Subagent token total')}>{total === null ? '—' : tokens(total)}{!item.usage?.complete && total !== null && '+'}</span>
    </Link>
    {node.children.length > 0 && <ul className="subagent-children">{node.children.map(child =>
      <Node key={child.item.id} node={child} selected={selected} hrefFor={hrefFor} select={select} />)}</ul>}
  </li>;
}

/** Task, context, final answer and transcript of one selected child. */
function Detail({ item, byId, hrefFor, transcript }: {
  item: Subagent; byId: ReadonlyMap<string, Subagent>; hrefFor: (id: string | null) => string; transcript: (item: Subagent) => ReactNode;
}) {
  const { label, n } = useWebText();
  return <section className="subagent-detail" aria-labelledby="subagent-detail-title">
    <h2 id="subagent-detail-title">{subagentName(item, label)}</h2>
    <SubagentFacts item={item} byId={byId} hrefFor={hrefFor} />
    <SessionContext observation={item} />
    <h3 className="subagent-heading">{label('Subagent task')}</h3>
    {item.task ? <Text>{item.task}</Text> : <p className="web-muted">{label('Subagent no task')}</p>}
    {item.task && !item.taskComplete && <p className="web-caution">{label('Subagent text partial')}</p>}
    <h3 className="subagent-heading">{label('Subagent final answer')}</h3>
    {item.finalAnswer ? <Text>{item.finalAnswer}</Text> : <p className="web-muted">{label('Subagent no answer')}</p>}
    {item.finalAnswer && !item.finalAnswerComplete && <p className="web-caution">{label('Subagent text partial')}</p>}
    <h3 className="subagent-heading">{label('Subagent transcript')}</h3>
    <p className="web-muted">
      {item.transcriptRows !== null && label('Subagent transcript rows').replace('{count}', n(item.transcriptRows))}
      {item.transcriptRows !== null && !item.transcriptComplete && ' · '}
      {!item.transcriptComplete && label('Subagent transcript partial')}
    </p>
    {item.transcriptRows === 0 ? <p className="web-muted">{label('Subagent transcript empty')}</p>
      : <div className="subagent-transcript">{transcript(item)}</div>}
  </section>;
}

/**
 * Presents one subagent tree. Run's tracking mode decides what an empty tree means: only a tracked execution can say
 * that nothing was started, while an untracked one never does.
 */
export function SubagentTreeView({ tree, selected, hrefFor, select, transcript }: {
  tree: SubagentTree; selected: string | null; hrefFor: (id: string | null) => string;
  select: (id: string, event: MouseEvent<HTMLAnchorElement>) => void; transcript: (item: Subagent) => ReactNode;
}) {
  const { label, n } = useWebText();
  const tokens = useTokens();
  const roots = subagentTree(tree.items);
  const byId = new Map(tree.items.map(item => [item.id, item]));
  const current = selected ? byId.get(selected) : undefined;
  const usage = treeUsage(tree.items);
  const active = tree.items.filter(item => SUBAGENT_LIVE.has(item.status)).length;
  return <div className="subagent-panel">
    {tree.tracking === 'unavailable' && <div role="status" className="web-warning"><strong>{label('Subagents not tracked')}</strong>{' '}{label('Subagents not tracked description')}</div>}
    {tree.truncated && <p role="status" className="web-warning">{label('Subagent tree truncated').replace('{count}', n(tree.items.length))}</p>}
    {tree.items.length === 0 ? tree.tracking !== 'unavailable' && <EmptyState title="No subagents started" description="No subagents started description" />
      : <>
        <Facts rows={[
          ['Subagent tracking', label('Subagent tracking ' + tree.tracking)], ['Subagent count', countNodes(roots)], ['Subagent active count', active],
          ['Subagent token total', usage.totalTokens === null ? null : usage.complete ? tokens(usage.totalTokens)
            : label('Subagent token lower bound').replace('{count}', tokens(usage.totalTokens))],
        ]} />
        {!usage.complete && <p className="web-muted">{label('Subagent usage incomplete')}</p>}
        <nav aria-label={label('Subagent tree')}>
          <ul className="subagent-tree">{roots.map(node => <Node key={node.item.id} node={node} selected={selected} hrefFor={hrefFor} select={select} />)}</ul>
        </nav>
        {current ? <Detail key={current.id} item={current} byId={byId} hrefFor={hrefFor} transcript={transcript} />
          : <p role="status" className="web-muted">{label(selected ? 'Subagent not listed' : 'Select a subagent')}</p>}
      </>}
  </div>;
}

/** Shares one visibility-scoped tree read between the session header and the Subagents tab. */
export function useSessionSubagents(id: string, execution: string | null, sequence: number | null, live: boolean) {
  const interval = live ? SUBAGENT_POLL_MS : SUBAGENT_IDLE_MS;
  const list = useCallback<Subscribe<SubagentTree>>(accept => {
    if (sequence === null) return () => {};
    return pollProcess(async signal => {
      try {
        const { data } = await client.get('sessionSubagents', { params: { id }, query: { execution, sequence }, signal });
        return { value: data };
      } catch (error) { return failure(error); }
    }, interval, accept);
  }, [id, execution, sequence, interval]);
  return useVisibleProcessRead(list, JSON.stringify([id, execution, sequence]));
}

/** Renders the shared tree read and keeps the chosen child in the address, beside the execution selection. */
export function SessionSubagents({ id, execution, selected, read }: {
  id: string; execution: string | null; selected: string | null; read: ProcessRead<SubagentTree> | null;
}) {
  const { label } = useWebText();
  const go = useContext(Navigation);
  const hrefFor = useCallback((child: string | null) => href('/sessions/' + encodeURIComponent(id) + '/subagents', { execution, subagent: child }), [id, execution]);
  if (!read) return <Loading />;
  if ('error' in read) {
    const text = FAILURES[read.error];
    return read.error === 'unsupported'
      ? <EmptyState title={text} description={text + ' description'} />
      : <p role="status" className="web-warning">{label(text)}</p>;
  }
  return <SubagentTreeView tree={read.value} selected={selected} hrefFor={hrefFor}
    select={(child, event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      go(hrefFor(child), true, false);
    }}
    transcript={item => <Transcript id={id} execution={execution} subagent={item.id} poke={item.transcriptRows ?? 0} />} />;
}
