/** Memory notes view: read-only counters, the unverified review queue and per-category lists of agent notes with anchors, tasks and the task priority editor. */
import { createContext, useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { MemoryNotesDigest, MemoryNotesPage, MemoryWorkspace, NoteAnchor, NoteItem, NoteStateFilter } from '@agent-hub/domain';
import { NOTE_STATES, NOTE_LIMITS, NOTE_PRIORITIES } from '@agent-hub/domain';
import type { NotePriority } from '@agent-hub/domain';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Panel } from '../components/hub-primitives';
import { CollapsiblePanel } from './collapsible-panel';
import {
  anchorTone, knownNoteCategory, noteAgeDays, noteCategoryCounts, notePriorityTone, noteStateTone, noteStatusTone, noteStatuses, notesNoticeKey,
  splitAnchorTarget, type NoteTone,
} from '../../packages/view-model/src/index';
import { client, useRead } from './data';
import { NotePriorityError, requestNotePriority, type PriorityOutcome } from './note-priority';
import { EmptyState } from './empty';
import { DependencyBadges, DependencyWarningList } from './memory-dependency-warnings';
import { Loading } from './loading';
import { ReadState, SegmentedFilter, useWebText } from './ui';

/** Filters of one notes list; `label` and `assignee` are applied text, the rest are choices. */
export interface NotesFilters { category: string | null; state: NoteStateFilter; label: string; status: string | null; assignee: string }

/** The unfiltered view: active notes of every category. */
export const NOTES_DEFAULT: NotesFilters = { category: null, state: 'active', label: '', status: null, assignee: '' };

/** Category fields the page has a localized name for; any other field name is shown as received. */
const FIELD_LABELS = ['severity', 'symptom', 'trigger', 'workaround', 'rationale', 'alternatives', 'strength', 'command', 'verified_at', 'verified_by', 'prereqs', 'decided_by', 'decided_at', 'source_hint', 'status',
  'subject', 'hypothesis', 'code_version', 'dataset_id', 'dataset_version', 'period_start', 'period_end', 'methodology', 'parameters', 'metrics',
  'limitations', 'verdict', 'market_regime', 'cost_model'];

/** Status badge with the shared tones. */
function Tone({ tone, children, title }: { tone: NoteTone; children: ReactNode; title?: string }) {
  return <Badge variant="outline" className="web-status" data-tone={tone} title={title}>{children}</Badge>;
}

/** A note date such as `2026-12-07` as a day-granular relative phrase next to the date itself. */
function useNoteDate(now: number) {
  const { label, tag } = useWebText();
  return (date: string | null | undefined) => {
    const days = noteAgeDays(date, now);
    if (!date) return '—';
    if (days === null) return date;
    return days === 0 ? label('Notes today') : new Intl.RelativeTimeFormat(tag, { numeric: 'auto' }).format(-days, 'day');
  };
}

/** One localized word of the resident's vocabulary, shown as received when the page has no translation. */
function useWord() {
  const { label } = useWebText();
  return (prefix: string, word: string) => { const key = prefix + ' ' + word; const text = label(key); return text === key ? word : text; };
}

/** One anchor: a status dot, the pinned file with its line range and revision, or the raw target of another kind. */
export function AnchorLine({ anchor }: { anchor: NoteAnchor }) {
  const word = useWord();
  const target = splitAnchorTarget(anchor.target);
  return <li className="note-anchor" data-status={anchor.status}>
    <Tone tone={anchorTone(anchor.status)}>{word('Notes anchor', anchor.status)}</Tone>
    <code className="memory-ref" title={anchor.target}>{'raw' in target ? target.raw
      : <>{target.repo}/{target.path}{target.range && <span>:{target.range}</span>}<small>@{target.revision}</small></>}</code>
    <span className="web-muted note-anchor-kind">{anchor.kind}</span>
    {anchor.excerpt.length > 0 && <pre className="memory-lines">{anchor.excerpt.join('\n')}</pre>}
  </li>;
}

/** Task facts that belong on the row itself: status, priority, assignee and parent. */
function TaskFacts({ item }: { item: NoteItem }) {
  const { label } = useWebText();
  const info = item.detail;
  return <span className="note-task">
    {item.status && <Tone tone={noteStatusTone(item.status)}>{label('Notes status ' + item.status)}</Tone>}
    {info?.priority && <Tone tone={notePriorityTone(info.priority)} title={label('Notes priority')}>{info.priority}</Tone>}
    <span className="web-muted">{label('Notes assignee')}: {info?.assignee ?? label('Notes unassigned')}</span>
    {info?.parent && <span className="web-muted">{label('Notes parent')}: <code>{info.parent}</code></span>}
  </span>;
}

/** Where a task priority may be written: the listed workspace and the list's reload after a saved change. Absent on a list that only reads. */
export const PriorityScope = createContext<{ workspace: string; changed: () => void } | null>(null);

/** The priority of a task as this page last read it; a value outside `p0`–`p3` is shown but cannot be chosen again. */
function currentPriority(item: NoteItem): NotePriority | null {
  const value = item.detail?.priority;
  return NOTE_PRIORITIES.find(priority => priority === value) ?? null;
}

/**
 * Sets or clears the priority of one task. The choice alone sends nothing: the button is the explicit action, disabled while
 * a request is in flight. A saved change, or one with an unknown outcome, reloads the list; a refusal keeps the form and says so.
 */
function PriorityEditor({ item }: { item: NoteItem }) {
  const { label } = useWebText();
  const scope = useContext(PriorityScope);
  const [draft, setDraft] = useState<NotePriority | ''>(currentPriority(item) ?? '');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<'quota' | 'conflict' | 'forbidden' | 'failed' | null>(null);
  const current = currentPriority(item);
  const revision = item.detail?.revision ?? null;
  const pending = draft !== (current ?? '');
  const save = async () => {
    if (!scope || busy || !pending || revision === null) return;
    setBusy(true);
    let outcome: 'saved' | 'unknown' | PriorityOutcome;
    try {
      await requestNotePriority({ workspace: scope.workspace, id: item.id, expect_revision: revision, priority: draft || null }, AbortSignal.timeout(15_000));
      outcome = 'saved';
    } catch (error) {
      outcome = error instanceof NotePriorityError ? error.outcome : 'unknown';
    }
    // A saved or unknown change reloads the list, so a next choice starts from the task's new revision; a refusal keeps the form and its message.
    if (outcome === 'saved' || outcome === 'unknown') scope.changed();
    else setResult(outcome === 'quota' || outcome === 'conflict' || outcome === 'forbidden' ? outcome : 'failed');
    setBusy(false);
  };
  if (!scope) return null;
  const message = { quota: 'Notes priority quota', conflict: 'Notes priority conflict', forbidden: 'Notes priority forbidden', failed: 'Notes priority failed' } as const;
  return <form className="note-priority" aria-label={label('Notes priority')} onSubmit={event => { event.preventDefault(); void save(); }}>
    <label htmlFor={'priority-' + item.id}>{label('Notes priority')}</label>
    <select id={'priority-' + item.id} className="note-priority-choice" value={draft} disabled={busy || revision === null}
      onChange={event => { setDraft(event.target.value as NotePriority | ''); setResult(null); }}>
      <option value="">{label('Notes priority none')}</option>
      {NOTE_PRIORITIES.map(priority => <option key={priority} value={priority}>{priority}</option>)}
    </select>
    <Button type="submit" variant="outline" disabled={busy || !pending || revision === null}>{label('Notes priority save')}</Button>
    {result && <p className="web-muted note-priority-result" role="alert">{label(message[result])}</p>}
  </form>;
}

/** Expanded detail of a note: its text, remaining fields, every anchor, history and attribution. */
function NoteDetailView({ item, now }: { item: NoteItem; now: number }) {
  const { label } = useWebText();
  const info = item.detail;
  const date = useNoteDate(now);
  if (!info) return <p className="web-muted">{label('Notes detail unavailable')}</p>;
  return <div className="note-detail">
    {item.category === 'task' && <PriorityEditor key={item.id + ':' + (info.revision ?? '')} item={item} />}
    {info.body && <p className="note-body" aria-label={label('Notes body')}>{info.body}</p>}
    {info.fields.length > 0 && <dl className="web-facts note-fields">
      {info.fields.map(field => <div key={field.name}><dt>{FIELD_LABELS.includes(field.name) ? label('Notes field ' + field.name) : field.name}</dt><dd>{field.value}</dd></div>)}
    </dl>}
    {info.anchors.length > 0 && <div><h3>{label('Notes anchors')}</h3><ul className="note-anchors">{info.anchors.map((anchor, index) => <AnchorLine key={index} anchor={anchor} />)}</ul></div>}
    <p className="web-muted note-trail">
      {label('Notes created')} {info.createdAt ?? '—'} · {label('Notes updated')} {info.updatedAt ?? '—'} ({date(info.updatedAt)})
      {info.revision !== null && <> · {label('Notes revision')} {info.revision}</>}
      {info.repo && <> · {label('Notes repo')} {info.repo}</>}
      {info.authorKind && <> · {info.authorKind}{info.verified !== null && ', ' + label(info.verified ? 'Notes attribution verified' : 'Notes attribution unverified')}</>}
      {info.client && <> · {info.client}</>}
    </p>
    {(info.supersededBy || info.supersedes.length > 0) && <p className="web-muted note-trail">
      {info.supersededBy && <>{label('Notes superseded by')} <code>{info.supersededBy}</code></>}
      {info.supersedes.length > 0 && <>{label('Notes supersedes')} {info.supersedes.map(id => <code key={id}>{id} </code>)}</>}
    </p>}
    {info.revisions.length > 0 && <p className="web-muted note-trail">{label('Notes revisions')}: {info.revisions.join(' · ')}</p>}
  </div>;
}

/** One note as a disclosure: title, state, stale reason, task facts, anchors, labels and warning badges stay visible; the body and warning traces open on demand. */
export function NoteRow({ item, now, showCategory }: { item: NoteItem; now: number; showCategory: boolean }) {
  const { label } = useWebText();
  const word = useWord();
  const date = useNoteDate(now);
  const info = item.detail;
  const anchors = info?.anchors ?? [];
  const shown = anchors.slice(0, 2);
  const stale = item.stale ?? info?.staleReason ?? null;
  const task = item.category === 'task';
  return <li className="note" data-state={item.state} data-stale={stale ? 'true' : undefined}>
    <details>
      <summary>
        <span className="note-head">
          <code className="note-id">{item.id}</code>
          {showCategory && <Badge variant="outline" className="web-status" data-tone="neutral">{knownNoteCategory(item.category) ? label('Notes kind ' + item.category) : item.category}</Badge>}
          {item.state !== 'active' && <Tone tone={noteStateTone(item.state)}>{word('Notes badge', item.state)}</Tone>}
          {stale && <Tone tone="warning" title={info?.staleSince ? label('Notes stale since') + ' ' + info.staleSince : undefined}>{label('Notes badge stale')} · {stale}</Tone>}
          <DependencyBadges warnings={item.dependency_warnings} />
          {!task && item.status && <Tone tone={noteStatusTone(item.status)}>{word('Notes status', item.status)}</Tone>}
        </span>
        <span className="note-title">{item.title}</span>
        {task && <TaskFacts item={item} />}
        {info?.unverifiedReason && <span className="note-reason"><strong>{label('Notes queue reason')}:</strong> {info.unverifiedReason}</span>}
        <span className="note-meta web-muted">
          <span>{item.author || '—'}</span><span title={item.updated}>{date(item.updated)}</span>
          {item.labels.map(name => <span key={name} className="note-label">{name}</span>)}
        </span>
        {shown.length > 0 && <ul className="note-anchors note-anchors-short" aria-label={label('Notes anchors')}>
          {shown.map((anchor, index) => <AnchorLine key={index} anchor={{ ...anchor, excerpt: [] }} />)}
          {anchors.length > shown.length && <li className="web-muted">{label('Notes anchors more').replace('{count}', String(anchors.length - shown.length))}</li>}
        </ul>}
      </summary>
      {item.dependency_warnings && item.dependency_warnings.length > 0 && <div className="note-detail">
        <DependencyWarningList warnings={item.dependency_warnings} />
      </div>}
      <NoteDetailView item={item} now={now} />
    </details>
  </li>;
}

/** One page of the list for the given filters; a later page renders below it. */
function NotesPage({ workspace, filters, cursor, now, more, unsupported, scope }: {
  workspace: string; filters: NotesFilters; cursor: string | null; now: number; more: ((cursor: string) => void) | undefined; unsupported?: () => void;
  scope: { workspace: string; changed: () => void } | null;
}) {
  const read = useRead(['memory-notes', workspace, filters.category, filters.state, filters.label, filters.status, filters.assignee, cursor].join(':'),
    signal => client.get('memoryNotes', { query: {
      workspace, state: filters.state, category: filters.category, label: filters.label || null, status: filters.status, assignee: filters.assignee || null,
      after: cursor, limit: NOTE_LIMITS.default }, signal }));
  return <ReadState read={read} pending={<Loading />}>
    {({ data, observations }) => <PriorityScope.Provider value={scope}>
      <NotesPageBody data={data} code={observations[0]?.issue?.code} filters={filters} first={cursor === null} now={now} more={more} unsupported={unsupported} />
    </PriorityScope.Provider>}
  </ReadState>;
}

/** The rows of a page, or the notice that explains why there are none. */
export function NotesPageBody({ data, code, filters, first, now, more, unsupported }: {
  data: MemoryNotesPage | null; code: string | undefined; filters: NotesFilters; first: boolean; now: number; more: ((cursor: string) => void) | undefined; unsupported?: () => void;
}) {
  const { label, n } = useWebText();
  const older = data?.support === 'unsupported';
  useEffect(() => { if (older) unsupported?.(); }, [older, unsupported]);
  if (!data || data.support === 'unsupported') {
    const key = notesNoticeKey(data?.support, code);
    return <EmptyState title={key} description={key + ' description'} />;
  }
  if (!data.items.length) {
    // The resident listing may run on past a stretch of rows that are not notes: the page is then empty yet continues.
    if (data.next && more) return <Button variant="outline" className="notes-more" onClick={() => more(data.next!)}>{label('Notes more')}</Button>;
    if (!first) return null;
    const unfiltered = filters.category === null && filters.state === 'active' && !filters.label && !filters.status && !filters.assignee;
    return unfiltered ? <EmptyState title="Notes empty" description="Notes empty description" /> : <EmptyState title="Notes none" description="Notes none description" />;
  }
  // Tasks arrive in the resident's default priority order, which holds across pages; a page is never reordered here.
  const items = data.items;
  return <>
    {first && data.total !== null && <p className="web-muted note-total">{label('Notes total').replace('{count}', n(data.total))}</p>}
    <ul className="notes" aria-label={label('Notes list')}>{items.map(item => <NoteRow key={item.id} item={item} now={now} showCategory={filters.category === null} />)}</ul>
    {data.next && more && <Button variant="outline" className="notes-more" onClick={() => more(data.next!)}>{label('Notes more')}</Button>}
  </>;
}

/** Pages loaded so far for one filter set; the parent keys it by the filters so a new filter starts again at the first page. */
export function NotesPages({ workspace, filters, now, unsupported, priority }: {
  workspace: string; filters: NotesFilters; now: number; unsupported?: () => void;
  /** Enables the task priority editor; absent keeps the list read-only. */
  priority?: { changed: () => void };
}) {
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const add = (next: string) => setCursors(old => old.includes(next) ? old : [...old, next]);
  const scope = priority ? { workspace, changed: priority.changed } : null;
  // Only the last loaded page offers the next one.
  return <>{cursors.map((cursor, index) => <NotesPage key={cursor ?? 'first'} workspace={workspace} filters={filters} cursor={cursor} now={now} unsupported={unsupported} scope={scope}
    more={index === cursors.length - 1 ? add : undefined} />)}</>;
}

/** Unverified queue digest: how long the oldest note waits and the three that wait longest, with the reason each needs review. */
function QueueDigest({ digest, now }: { digest: MemoryNotesDigest; now: number }) {
  const { label } = useWebText();
  const date = useNoteDate(now);
  if (!digest.unverified) return null;
  return <div className="note-digest">
    <h3>{label('Notes queue oldest')}{digest.oldestAt && <span className="web-muted"> · {label('Notes queue age').replace('{age}', date(digest.oldestAt.slice(0, 10)))}</span>}
      {digest.batch && <span className="web-muted"> · {label('Notes queue batch').replace('{batch}', digest.batch)}</span>}</h3>
    <ul className="note-digest-list">
      {digest.sample.map(sample => <li key={sample.id}><code className="note-id">{sample.id}</code>
        <span>{sample.title}</span>{sample.reason && <span className="note-reason">{sample.reason}</span>}</li>)}
    </ul>
  </div>;
}

/** The queue's body: the digest and the unverified notes. Mounted only once the panel has been opened, so a folded queue reads nothing. */
function ReviewQueueBody({ workspace, now }: { workspace: string; now: number }) {
  const { label } = useWebText();
  const read = useRead('memory-notes-digest:' + workspace, signal => client.get('memoryNotesDigest', { query: { workspace }, signal }));
  const queue: NotesFilters = { ...NOTES_DEFAULT, state: 'unverified' };
  return <div className="web-panel-body">
    <p className="web-muted">{label('Notes queue lead')}</p>
    {read.value?.data && <QueueDigest digest={read.value.data} now={now} />}
    <NotesPages key={workspace} workspace={workspace} filters={queue} now={now} />
  </div>;
}

/**
 * The review queue of unverified notes: the header carries the count and a chevron, and the body (oldest, reasons, stale flags,
 * the notes) is folded away until opened, so a long queue does not push the notes list off screen. Read-only, with no review actions.
 */
export function ReviewQueue({ workspace, count, now, defaultOpen = false }: { workspace: string; count: number; now: number; defaultOpen?: boolean }) {
  const { label, n } = useWebText();
  return <CollapsiblePanel title={label('Notes queue')} extra={<Tone tone="warning">{n(count)}</Tone>} defaultOpen={defaultOpen} className="notes-queue">
    <ReviewQueueBody workspace={workspace} now={now} />
  </CollapsiblePanel>;
}

/** Counters and category chips; a chip filters the list below to that category. */
function NotesSummaryPanel({ workspace, filters, apply }: { workspace: MemoryWorkspace; filters: NotesFilters; apply: (next: Partial<NotesFilters>) => void }) {
  const { label, n } = useWebText();
  const summary = workspace.notes ?? null;
  const counts = noteCategoryCounts(summary);
  const stat = (name: string, value: number | null, tone?: NoteTone) => value === null ? null
    : <div key={name} className="note-stat" data-tone={value > 0 ? tone : undefined}><dt>{label(name)}</dt><dd>{n(value)}</dd></div>;
  return <Panel title={label('Notes summary')} className="notes-summary">
    <div className="web-panel-body">
      {summary && <dl className="note-stats">
        {stat('Notes live', summary.live)}{stat('Notes unverified', summary.unverified, 'warning')}{stat('Notes stale', summary.stale, 'warning')}{stat('Notes open tasks', summary.openTasks)}{stat('Notes backlog tasks', summary.backlogTasks)}
      </dl>}
      <div className="note-categories" role="group" aria-label={label('Notes categories')}>
        <button type="button" aria-pressed={filters.category === null} onClick={() => apply({ category: null })}><span>{label('Notes category all')}</span><strong>{summary ? n(summary.live) : ''}</strong></button>
        {counts.map(item => <button key={item.name} type="button" aria-pressed={filters.category === item.name} disabled={summary !== null && item.count === 0 && filters.category !== item.name}
          onClick={() => apply({ category: item.name })}><span>{item.known ? label('Notes category ' + item.name) : item.name}</span>{summary && <strong>{n(item.count)}</strong>}</button>)}
      </div>
      <p className="web-muted note-readonly">{label('Notes read only')}</p>
    </div>
  </Panel>;
}

/** State, status, label and assignee filters; text filters apply on submit so each keystroke is not a read. */
function NotesFilterBar({ filters, apply, reset }: { filters: NotesFilters; apply: (next: Partial<NotesFilters>) => void; reset: () => void }) {
  const { label } = useWebText();
  const [draftLabel, setLabel] = useState(filters.label);
  const [draftAssignee, setAssignee] = useState(filters.assignee);
  const statuses = noteStatuses(filters.category);
  const submit = (event: FormEvent) => { event.preventDefault(); apply({ label: draftLabel.trim().toLowerCase(), assignee: draftAssignee.trim() }); };
  const clear = () => { setLabel(''); setAssignee(''); reset(); };
  return <form className="note-filters" role="search" aria-label={label('Notes filters')} onSubmit={submit}>
    <SegmentedFilter label={label('Notes filter state')} value={filters.state} options={NOTE_STATES.map(state => [state, label('Notes state ' + state)])} onChange={state => apply({ state: state as NoteStateFilter })} />
    {statuses.length > 0 && <SegmentedFilter label={label('Notes filter status')} value={filters.status ?? ''}
      options={[['', label('Notes status any')], ...statuses.map((status): [string, string] => [status, label('Notes status ' + status)])]} onChange={status => apply({ status: status || null })} />}
    <div className="note-filter-fields">
      <Input type="text" name="label" value={draftLabel} maxLength={32} onChange={event => setLabel(event.target.value)} aria-label={label('Notes filter label')} placeholder={label('Notes label placeholder')} autoComplete="off" />
      {filters.category === 'task' && <Input type="text" name="assignee" value={draftAssignee} maxLength={80} onChange={event => setAssignee(event.target.value)}
        aria-label={label('Notes filter assignee')} placeholder={label('Notes assignee placeholder')} autoComplete="off" />}
      <Button type="submit">{label('Notes apply')}</Button>
      <Button type="button" variant="outline" onClick={clear}>{label('Notes reset')}</Button>
    </div>
  </form>;
}

/** The notes of one workspace; the parent keys it by workspace name so every workspace starts from the default filters. */
export function NotesView({ workspace, now }: { workspace: MemoryWorkspace; now: number }) {
  const { label } = useWebText();
  const [filters, setFilters] = useState<NotesFilters>(NOTES_DEFAULT);
  // A resident without note methods says so on its first read; counters, queue and filters then have nothing to act on.
  const [older, setOlder] = useState(false);
  const apply = (next: Partial<NotesFilters>) => setFilters(old => {
    const merged = { ...old, ...next };
    // A status or assignee belongs to the category that has it; leaving that category drops it.
    if (next.category !== undefined && next.category !== old.category) { merged.status = null; if (merged.category !== 'task') merged.assignee = ''; }
    return merged;
  });
  const unverified = workspace.notes?.unverified ?? 0;
  const key = JSON.stringify(filters);
  // Bumped after a priority write: the list is read again from its first page, with the tasks' new order and revisions.
  const [version, setVersion] = useState(0);
  return <div className="notes-view">
    {!older && <NotesSummaryPanel workspace={workspace} filters={filters} apply={apply} />}
    {!older && unverified > 0 && <ReviewQueue workspace={workspace.name} count={unverified} now={now} />}
    <Panel title={label(older ? 'Notes' : 'Notes list')} className="notes-list">
      <div className="web-panel-body">
        {!older && <NotesFilterBar key={filters.category ?? 'all'} filters={filters} apply={apply} reset={() => setFilters(NOTES_DEFAULT)} />}
        <NotesPages key={workspace.name + key + ':' + version} workspace={workspace.name} filters={filters} now={now} unsupported={() => setOlder(true)}
          priority={{ changed: () => setVersion(old => old + 1) }} />
      </div>
    </Panel>
  </div>;
}
