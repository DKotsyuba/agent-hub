/** Read inventories with URL filters, stable related links and scoped pagination. */
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from '../components/ui/button';
import { Badge } from '../components/ui/badge';
import { Tooltip, TooltipContent } from '../components/ui/tooltip';
import { QuietTooltipTrigger } from './quiet-focus';
import { Input } from '../components/ui/input';
import { Choice } from '../components/hub-primitives';
import { client, usePagedRead } from './data';
import { sessionModel, poolBadge, poolTitle, sessionPhase, sessionTitle } from './model';
import { Next, period, Period } from './catalog';
import { EmptyRows, InfoSection, href, Link, ReadState, SessionFooter, SessionStatus, sessionHref, SourceInfo, StatusBadge, useWebText } from './ui';
import type { Session } from '@agent-hub/domain';

export type Inventory = 'sessions' | 'pools';

/** Passes only the contract filters for the selected inventory. */
function filters(kind: Inventory, query: URLSearchParams) {
  const cursor = query.get('cursor');
  const q = query.get('q');
  const project = query.get('project');
  if (kind === 'sessions') return { ...period(query), status: query.get('status') ?? 'active', q, project, cursor };
  return { state: query.get('state') ?? 'live', q, cursor };
}

/** A stable record link or static row with an optional custody warning and focus tooltip. */
export function Row({ id, target, selected, title, hint, status, heldMessages, children }: {
  id: string; target?: string; selected: boolean; title: string; hint?: string; status?: ReactNode; heldMessages?: Session['heldMessages']; children?: ReactNode;
}) {
  const { label, locale, n, at } = useWebText();
  const oldest = heldMessages && new Date(heldMessages.oldestAtMs);
  const iso = oldest && Number.isFinite(oldest.getTime()) ? oldest.toISOString() : null;
  const count = iso && heldMessages && heldMessages.count > 0 ? n(heldMessages.count) : null;
  const detail = iso && count && label('Held messages detail').replace('{count}', count).replace('{time}', iso);
  const content = <>
    <div className="web-record-heading">{status && <span className="web-record-status">{status}</span>}<strong title={hint ?? title}>{title}</strong></div>
    <div className="web-record-copy">
      {iso && count && heldMessages && <Badge variant="outline" className="web-status web-held-badge" data-tone="warning">
        {label('Held messages badge').replace('{count}', count).replace('{time}',
          locale === 'ru' ? at(heldMessages.oldestAtMs) : iso.slice(11, 16) + 'Z')}
      </Badge>}
      {children}
    </div>
  </>;
  const record = target
    ? <Link href={target} data-focus-key={id} aria-current={selected ? 'page' : undefined} className="web-record">{content}</Link>
    : <div className="web-record" data-focus-key={id}>{content}</div>;
  return <Tooltip>
    <QuietTooltipTrigger asChild>{record}</QuietTooltipTrigger>
    {detail && <TooltipContent className="web-held-tooltip">{detail}</TooltipContent>}
  </Tooltip>;
}

/** List pane shows fetched counts as loaded counts, with independent source coverage. */
export function InventoryList({ kind, query, id, now, update }: {
  kind: Inventory; query: URLSearchParams; id: string | null; now: number; update: (values: Record<string, string | null>, keepCursor?: boolean) => void;
}) {
  const { label, n } = useWebText();
  const [technical, setTechnical] = useState(false);
  const { cursor, ...request } = filters(kind, query);
  const read = usePagedRead([kind, request], cursor, (cursor, signal) => client.get(kind, { query: { ...request, cursor }, signal }), kind);
  const keys = kind === 'sessions' ? ['active', 'finished', 'failed', 'all'] : ['live', 'open', 'finished', 'all'];
  const groupKey = kind === 'pools' ? 'state' : 'status';
  const selected = query.get(groupKey) ?? keys[0];
  const folder = query.get('folder') ?? '';
  const detailUrl = (row: string, execution?: string | null) => {
    const target = new URLSearchParams(query);
    target.delete('proposal'); target.delete('execution');
    if (execution) target.set('execution', execution);
    return '/' + kind + '/' + encodeURIComponent(row) + (target.size ? '?' + target : '');
  };
  return <>
    <div className="web-info-heading"><div className="web-list-filters" role="group" aria-label={label('Status')}>
      {(kind === 'pools' && selected === 'closed' ? [...keys, selected] : keys).map(key => {
        const text = label(key === 'active' || key === 'live' ? 'Live' : key === 'finished' ? 'Finished' : key);
        return <Button size="sm" key={key} variant="ghost" aria-label={text} title={text} aria-pressed={selected === key}
          onClick={() => update({ [groupKey]: key })}>{key === 'finished' ? label('Finished short') : text}</Button>;
      })}
    </div>
      {read.value && <SourceInfo heading={label(kind === 'sessions' ? 'Sessions' : 'Pools')} items={read.value.observations} topic={kind} title="Inventory">
        {'totals' in read.value.data && read.value.data.totals && <InfoSection title="Snapshot totals"><p className="web-muted">
          {label('Retained')} {read.value.data.totals.retained} · {label('Live')} {read.value.data.totals.live ?? '—'} · {label('closed')} {read.value.data.totals.closed} · {label('Completed')} {read.value.data.totals.completed ?? '—'} · {label('Unknown')} {read.value.data.totals.unknown}
        </p></InfoSection>}
      </SourceInfo>}
    </div>
    <label className="web-search">{label('Search')}<Input type="search" maxLength={200} value={query.get('q') ?? ''} onChange={event => update({ q: event.target.value })} /></label>
    {kind === 'sessions' && <>
      <Button variant="ghost" size="sm" aria-expanded={technical} onClick={() => setTechnical(value => !value)}>{label('Filters')}</Button>
      {technical && <>
        <Choice label={label('Status')} value={selected} options={[...new Set([...keys, 'created', 'starting', 'running', 'cancelling', 'succeeded', 'timed_out', 'cancelled', 'lost', selected])].map(key => [key, label(key)])}
          onChange={value => update({ status: value })} />
        <label className="web-search">{label('Project ID')}<Input value={query.get('project') ?? ''} onChange={event => update({ project: event.target.value })} /></label>
        <label className="web-search">{label('Working directory')}<Input value={folder} onChange={event => update({ folder: event.target.value })} /></label>
        <Period query={query} update={update} />
        <Button variant="ghost" onClick={() => update({ q: null, project: null, folder: null, from: null, to: null, status: null })}>{label('Reset filters')}</Button>
      </>}
    </>}
    {cursor && <Button variant="ghost" onClick={() => update({ cursor: null }, true)}>{label('Beginning')}</Button>}
    <ReadState read={read}>{response => {
      const { data, observations, page } = response;
      const shown = data.items.filter(row => !('workdir' in row) || !folder || row.workdir === folder);
      return <>
        <p className="web-muted web-loaded">{label('Loaded')} {n(shown.length)}{shown.length !== data.items.length && ' / ' + n(data.items.length)}</p>
        <EmptyRows count={shown.length} observations={observations}
          title={request.q || folder ? 'No filter matches' : selected === keys[0] ? kind === 'sessions' ? 'No active sessions' : 'No active pools' : 'No records'}
          action={(request.q || folder) && <Button variant="outline" onClick={() => update({ q: null, folder: null, cursor: null })}>{label('Reset filters')}</Button>} />
        <div className="web-records">{shown.map(row => {
          if ('workdir' in row) return <SessionCard key={row.id + ':' + row.execution} row={row} now={now} target={detailUrl(row.id, row.execution)}
            selected={id === row.id && (!query.has('execution') || row.execution === query.get('execution'))} />;
          return <Row key={row.id} id={row.id} target={detailUrl(row.id)} selected={id === row.id} title={poolTitle(row) ?? label('Pool detail')} status={<StatusBadge state={poolBadge(row)} />}>
            <span>{row.kind && label(row.kind)}</span><span className="web-record-preview">{row.name && row.purposePreview}</span>
          </Row>;
        })}</div>
        <Next cursor={page.next} update={cursor => update({ cursor }, true)} />

      </>;
    }}</ReadState>
  </>;
}

/** Parent address keeps inventory filters while stripping detail-specific query values. */
export function inventoryHref(kind: Inventory, query: URLSearchParams) {
  return href('/' + kind, { ...filters(kind, query), ...(kind === 'sessions' ? { folder: query.get('folder') } : {}) });
}

/** One session row exactly as the Sessions list shows it; pool members reuse it for their Run agent. */
export function SessionCard({ row, now, selected = false, target, heldMessages = row.heldMessages }: { row: Session; now: number; selected?: boolean; target?: string; heldMessages?: Session['heldMessages'] }) {
  const { label } = useWebText();
  return <Row id={row.id + ':' + row.execution} target={target ?? sessionHref(row.id, row.execution)} selected={selected}
    title={sessionTitle(row) ?? label('Session detail')} hint={row.id} status={<SessionStatus row={row} now={now} />}
    heldMessages={sessionPhase(row, now).kind === 'waiting' ? heldMessages : undefined}>
    <span>{[sessionModel(row.model, row.effort), row.workdir?.split('/').filter(Boolean).at(-1)].filter(Boolean).join(' · ')}</span>
    <span className="web-record-preview">{row.lastAction ?? (row.name ? row.summary : null)}</span>{row.failureKind && <span className="error-text">{row.failureKind}{row.failureText && ' · ' + row.failureText}</span>}
    <SessionFooter row={row} now={now} />
  </Row>;
}
