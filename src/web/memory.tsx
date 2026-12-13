/** Memory page for workspace status, search, documents, transcripts, and quota settings. */
import { lazy, Suspense, useState, type FormEvent, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import type { MemoryEntry, MemoryHit, MemoryMember, MemoryVacuumRun, MemoryWorkspace, Observation } from '@agent-hub/domain';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Progress } from '../components/ui/progress';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { Panel } from '../components/hub-primitives';
import {
  knownMemoryPhase, knownVacuumState, memoryCodeKey, memoryNotice, memoryProgressParts, memoryTone, memoryUsd, selectMemoryWorkspace, shortRevision, splitMemoryReference,
  vacuumDuration, vacuumInProgress, vacuumOperationKey, vacuumSections, vacuumTone,
} from '../../packages/view-model/src/index';
import { client, useRead } from './data';
import { EmptyState } from './empty';
import { bytes } from './format';
import { Loading } from './loading';
import { MemorySettings } from './memory-settings';
import { MemoryTranscripts } from './memory-transcripts';
import { NotesView } from './memory-notes';
import { DuplicatesView } from './memory-duplicates';
import { MemoryMigration } from './memory-migration';
import { Facts, Link, ReadState, SegmentedFilter, relativeTime, useWebText } from './ui';

/** Load the Markdown renderer only when the documents view is opened. */
const DocumentsView = lazy(() => import('./memory-documents').then(module => ({ default: module.DocumentsView })));

/** Sections of one workspace. */
export type MemoryView = 'index' | 'notes' | 'documents' | 'duplicates' | 'transcripts' | 'settings';

/** The page address of one workspace tab and section; the URL stays the only owner of the selection. */
export const memoryHref = (name: string, view: MemoryView = 'index') => '/memory?workspace=' + encodeURIComponent(name) + (view === 'index' ? '' : '&view=' + view);

/** The section an address asks for, defaulting to the index. */
export const memoryView = (value: string | null): MemoryView => value === 'notes' || value === 'documents' || value === 'duplicates' || value === 'transcripts' || value === 'settings' ? value : 'index';

/** Workspace status refreshes while the page is visible; a build in progress is the reason to look again soon. */
const POLL_MS = 10_000;

/** Lifecycle badge with the shared status tones. */
function StateBadge({ state }: { state: MemoryWorkspace['state'] }) {
  const { label } = useWebText();
  return <Badge variant="outline" className="web-status" data-tone={memoryTone(state)}>{label('Memory state ' + state)}</Badge>;
}

/** Notice for a Memory source that gave no workspace data: absent socket, refusal, an unknown protocol or no list. */
export function MemoryNotice({ observation, configured }: { observation: Observation | undefined; configured: boolean }) {
  const key = memoryNotice(observation, configured);
  return <EmptyState title={key} description={key + ' description'} />;
}

/** Running build: a determinate bar when the resident reports a percent, otherwise only its phase and counters. */
function BuildProgress({ workspace }: { workspace: MemoryWorkspace }) {
  const { label, n, duration } = useWebText();
  const progress = workspace.progress;
  if (!progress) return null;
  const phase = progress.phase === null ? null : knownMemoryPhase(progress.phase) ? label('Memory phase ' + progress.phase) : progress.phase;
  const parts = memoryProgressParts(progress);
  return <div className="memory-progress">
    {progress.percent !== null
      ? <Progress value={progress.percent} aria-label={label('Memory build progress')} />
      : <div className="memory-progress-pending" role="progressbar" aria-label={label('Memory build progress')} aria-valuetext={label('Memory progress unknown')} />}
    <p className="memory-progress-line">
      {progress.percent !== null && <strong>{progress.percent}%</strong>}
      {phase && <span>{phase}</span>}
      {parts.map(part => <span key={part.kind}>{part.total === null
        ? n(part.done ?? 0) + ' ' + label('Memory counter ' + part.kind)
        : n(part.done ?? 0) + ' / ' + n(part.total) + ' ' + label('Memory counter ' + part.kind)}</span>)}
      {progress.elapsedMs !== null && <span>{label('Memory elapsed')} {duration(progress.elapsedMs)}</span>}
      {progress.etaMs !== null && <span>{label('Memory eta')} {duration(progress.etaMs)}</span>}
    </p>
    {!workspace.structured && <p className="web-muted">{label('Memory legacy progress')}</p>}
  </div>;
}

/** State, running build and the resident's latest outcome. */
function StatusPanel({ workspace }: { workspace: MemoryWorkspace }) {
  const { label } = useWebText();
  return <Panel title={label('Memory status')} extra={<StateBadge state={workspace.state} />} className="memory-status">
    <div className="web-panel-body">
      {workspace.state === 'building' && <BuildProgress workspace={workspace} />}
      {workspace.state === 'unbuilt' && <p className="web-muted">{label('Memory unbuilt')}</p>}
      {workspace.state === 'failed' && <p className="web-warning" role="status">{label('Memory failed serving')}
        {workspace.failure && <><br /><span className="memory-reason">{workspace.failure}</span></>}</p>}
      {workspace.lastResult && workspace.state !== 'failed' && <p className="web-muted memory-last">{label('Memory last result')}: {workspace.lastResult}</p>}
    </div>
  </Panel>;
}

/** The last completed build: when, how long, what it holds. */
function BuildPanel({ workspace, now }: { workspace: MemoryWorkspace; now: number }) {
  const { label, n, tag, datetime, duration } = useWebText();
  const build = workspace.build;
  if (!build) return null;
  const when = build.builtAtMs === null ? '—' : relativeTime(build.builtAtMs, Math.max(now, build.builtAtMs), tag) + ' · ' + datetime(new Date(build.builtAtMs).toISOString());
  const shown = (value: number | null) => value === null ? '—' : n(value);
  return <Panel title={label('Memory last build')} className="memory-build">
    <div className="web-panel-body">
      <Facts rows={[
        ['Memory built', when],
        ['Memory build mode', build.mode === null ? '—' : ['full', 'incremental', 'unchanged'].includes(build.mode) ? label('Memory mode ' + build.mode) : build.mode],
        ['Memory build took', build.seconds === null ? '—' : duration(build.seconds * 1000)],
        ['Memory chunks', shown(build.chunks)], ['Memory files', shown(build.files)], ['Memory commits', shown(build.commits)],
        ['Memory reports', shown(build.reports)], ['Memory index size', bytes(build.indexBytes, tag)],
      ]} />
      {build.sources.length > 0 && <ul className="memory-kinds" aria-label={label('Memory chunk kinds')}>
        {build.sources.map(item => <li key={item.kind}><span>{item.kind}</span><strong>{n(item.count)}</strong></li>)}
      </ul>}
    </div>
  </Panel>;
}

/** Embedding model, coverage and the approximate cost of the last build. */
function EmbeddingPanel({ workspace }: { workspace: MemoryWorkspace }) {
  const { label, n, tag } = useWebText();
  if (!workspace.build) return null;
  const embedding = workspace.embedding;
  const shown = (value: number | null) => value === null ? '—' : n(value);
  return <Panel title={label('Memory embeddings')} className="memory-embeddings">
    <div className="web-panel-body">
      {!embedding || embedding.embeddedChunks === 0 && !embedding.model
        ? <p className="web-muted">{label('Memory lexical only')}</p>
        : <Facts rows={[
          ['Memory model', embedding.model ?? '—'], ['Memory host', embedding.host ?? '—'],
          ['Memory dimensions', shown(embedding.dimensions)],
          ['Memory embedded chunks', embedding.embeddedChunks === null ? '—'
            : n(embedding.embeddedChunks) + (workspace.build.chunks ? ' / ' + n(workspace.build.chunks) : '')],
          ['Memory reused vectors', shown(embedding.reusedVectors)],
          ['Memory build tokens', shown(embedding.tokens)],
          ['Memory approximate cost', embedding.estimatedUsd === null ? '—' : '≈ ' + memoryUsd(embedding.estimatedUsd, tag)],
        ]} />}
    </div>
  </Panel>;
}

/** Clock time of a cleanup moment: how long ago (or from now) and the local date and time. */
function useMoment(now: number) {
  const { tag, datetime } = useWebText();
  return (ms: number | null) => ms === null ? '—' : relativeTime(ms, now, tag) + ' · ' + datetime(new Date(ms).toISOString());
}

/** One cleanup run: its state, the model that actually ran, when, how long and the operations it recorded; unknown values are hidden or dashed. */
function VacuumRun({ kind, run, now }: { kind: 'attempt' | 'completed'; run: MemoryVacuumRun; now: number }) {
  const { label, n, duration } = useWebText();
  const moment = useMoment(now);
  const length = vacuumDuration(run);
  const heading = label('Memory vacuum ' + kind);
  const state = knownVacuumState(run.state) ? label('Memory vacuum state ' + run.state) : run.state;
  const operations = run.byAction?.filter(item => item.count > 0) ?? [];
  const budget = run.actions === null ? null : run.maxActions === null ? n(run.actions) : n(run.actions) + ' / ' + n(run.maxActions);
  const rows: [string, ReactNode][] = [
    ...run.model === null ? [] : [['Memory vacuum actual model', run.model] as [string, ReactNode]],
    ['Memory vacuum started', moment(run.startedAtMs)],
    ...length === null ? [] : [['Memory build took', duration(length)] as [string, ReactNode]],
    ...budget === null ? [] : [['Memory vacuum operations', budget] as [string, ReactNode]],
  ];
  return <section className="memory-vacuum-run" aria-label={heading}>
    <h3><span>{heading}</span><Badge variant="outline" className="web-status" data-tone={vacuumTone(run.state)}>{state}</Badge></h3>
    <Facts rows={rows} />
    {operations.length > 0 && <ul className="memory-kinds" aria-label={label('Memory vacuum by action')}>
      {operations.map(item => {
        const key = vacuumOperationKey(item.action);
        return <li key={item.action}><span>{key ? label(key) : item.action}</span><strong>{n(item.count)}</strong></li>;
      })}
    </ul>}
  </section>;
}

/**
 * Notes cleanup: the configured chain and schedule, then the latest scheduler attempt and, when it differs, the latest
 * completed batch. A resident that does not report it, a disabled cleanup and an empty history each read plainly; unknown
 * numbers stay hidden and nothing is estimated.
 */
function VacuumPanel({ workspace, now }: { workspace: MemoryWorkspace; now: number }) {
  const { label } = useWebText();
  const moment = useMoment(now);
  const vacuum = workspace.vacuum;
  const sections = vacuum ? vacuumSections(vacuum) : [];
  // The in-progress badge sits in the header so it stays visible whatever the details below say.
  const extra = vacuum && (vacuumInProgress(vacuum) || !vacuum.enabled) ? <>
    {vacuumInProgress(vacuum) && <Badge variant="outline" className="web-status" data-tone="active">{label('Memory vacuum in progress')}</Badge>}
    {!vacuum.enabled && <Badge variant="outline" className="web-status" data-tone="neutral">{label('Memory vacuum off')}</Badge>}
  </> : undefined;
  return <Panel title={label('Memory vacuum')} extra={extra} className="memory-vacuum">
    <div className="web-panel-body">
      {!vacuum ? <p className="web-muted">{label('Memory vacuum unsupported')}</p> : <>
        {!vacuum.enabled && <p className="web-muted">{label('Memory vacuum disabled')}</p>}
        {(vacuum.models.length > 0 || vacuum.window !== null || vacuum.enabled && vacuum.nextAtMs !== null) && <dl className="web-facts">
          {vacuum.models.length > 0 && <div><dt>{label(vacuum.models.length > 1 ? 'Memory vacuum chain' : 'Memory model')}</dt>
            <dd><ol className="memory-vacuum-chain">{vacuum.models.map((model, index) => <li key={index}>{model}</li>)}</ol></dd></div>}
          {vacuum.window !== null && <div><dt>{label('Memory vacuum window')}</dt><dd>{vacuum.window}</dd></div>}
          {vacuum.enabled && vacuum.nextAtMs !== null && <div><dt>{label('Memory vacuum next')}</dt><dd>{moment(vacuum.nextAtMs)}</dd></div>}
        </dl>}
        {sections.length === 0
          ? <p className="web-muted">{label('Memory vacuum no history')}</p>
          : sections.map(section => <VacuumRun key={section.kind} kind={section.kind} run={section.run} now={now} />)}
        {sections.length > 0 && !sections.some(section => section.kind !== 'attempt') && <p className="web-muted">{label('Memory vacuum no completed')}</p>}
      </>}
    </div>
  </Panel>;
}

/** Latest fetch of one member: outcome, age and, for a failure, its reason. */
function FetchLine({ member, now }: { member: MemoryMember; now: number }) {
  const { label, tag } = useWebText();
  const fetch = member.fetch;
  if (!fetch) return <span className="web-muted">{label('Memory not fetched')}</span>;
  const tone = fetch.outcome === 'failed' ? 'error' : fetch.outcome === 'pending' ? 'neutral' : 'good';
  return <span className="memory-fetch">
    <Badge variant="outline" className="web-status" data-tone={tone}>{label('Memory fetch ' + fetch.outcome)}</Badge>
    {fetch.ageSeconds !== null && <span className="web-muted">{relativeTime(now - fetch.ageSeconds * 1000, now, tag)}</span>}
    {fetch.error && <span className="memory-reason" role="status">{fetch.error}</span>}
  </span>;
}

/** Members with their base refs, pinned snapshot revisions and last fetch. */
function MembersPanel({ workspace, now }: { workspace: MemoryWorkspace; now: number }) {
  const { label, n } = useWebText();
  if (!workspace.members.length) return null;
  const interval = workspace.fetch === null ? null : workspace.fetch.disabled ? label('Memory fetch disabled')
    : workspace.fetch.seconds === null ? null : label('Memory fetch every').replace('{seconds}', n(workspace.fetch.seconds));
  return <Panel title={label('Memory members')} extra={interval && <span className="web-muted">{interval}</span>} className="memory-members">
    <div className="web-panel-body">
      <ul className="memory-member-list">
        {workspace.members.map(member => <li key={member.name} className="memory-member">
          <div className="memory-member-head"><strong>{member.name}</strong>{member.base && <code>{member.base}</code>}</div>
          <div className="memory-revisions" aria-label={label('Memory revisions')}>
            {member.revisions.length ? member.revisions.map(revision => <code key={revision} title={revision}>{shortRevision(revision)}</code>)
              : <span className="web-muted">{label('Memory no revision')}</span>}
          </div>
          <FetchLine member={member} now={now} />
        </li>)}
      </ul>
    </div>
  </Panel>;
}

/** Pool source health and build warnings. */
function HealthPanel({ workspace }: { workspace: MemoryWorkspace }) {
  const { label, n } = useWebText();
  const pool = workspace.pool;
  if (!pool && !workspace.warnings.length) return null;
  const count = (value: number | null) => value === null ? '—' : n(value);
  return <Panel title={label('Memory sources')} className="memory-health">
    <div className="web-panel-body">
      {pool && <div className="memory-pool"><strong>{label('Memory pool source')}</strong>
        <Badge variant="outline" className="web-status" data-tone={pool.reachable ? 'good' : 'error'}>{label(pool.reachable ? 'Memory reachable' : 'Memory unreachable')}</Badge>
        {pool.reachable && <span className="web-muted">{label('Memory pools seen').replace('{seen}', count(pool.poolsSeen)).replace('{scope}', count(pool.poolsInScope)).replace('{linked}', count(pool.poolsLinked))}
          {pool.runAttestations ? ' · ' + label('Memory run attestations').replace('{count}', n(pool.runAttestations)) : ''}</span>}
      </div>}
      {workspace.warnings.length > 0 && <ul className="web-warnings memory-warnings" aria-label={label('Memory warnings')}>
        {workspace.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
      </ul>}
    </div>
  </Panel>;
}

/** Index cards and maintenance actions for one served workspace. */
export function WorkspaceView({ workspace, now }: { workspace: MemoryWorkspace; now: number }) {
  const { locale } = useWebText();
  return <div className="memory-grid">
    <StatusPanel workspace={workspace} />
    <BuildPanel workspace={workspace} now={now} />
    <EmbeddingPanel workspace={workspace} />
    <VacuumPanel workspace={workspace} now={now} />
    <MemoryMigration workspace={workspace.name} ru={locale === 'ru'} />
    <MembersPanel workspace={workspace} now={now} />
    <HealthPanel workspace={workspace} />
  </div>;
}

/** One search hit: rank, role, the pinned reference and the first evidence lines. */
export function SearchHit({ hit }: { hit: MemoryHit }) {
  const { label } = useWebText();
  const ref = splitMemoryReference(hit.reference);
  return <li className="memory-hit">
    <div className="memory-hit-head">
      <span className="memory-rank">{hit.rank}</span>
      <Badge variant="outline" className="web-status" data-tone="neutral">{hit.role}</Badge>
      {hit.current && <Badge variant="outline" className="web-status" data-tone="good">{label('Memory current')}</Badge>}
    </div>
    <code className="memory-ref" title={hit.reference}>{ref.path}{ref.range && <span>:{ref.range}</span>}{ref.revision && <small>@{ref.revision}</small>}</code>
    {hit.lines.length > 0 && <pre className="memory-lines">{hit.lines.map(line => (line.line === null ? '' : line.line + '  ') + line.text).join('\n')}</pre>}
  </li>;
}

/** Search results for one submitted query; the read is keyed by it, so a newer query replaces an older one. */
function SearchResults({ workspace, query }: { workspace: string; query: string }) {
  const { label } = useWebText();
  const read = useRead('memory-search:' + workspace + ':' + query, signal => client.get('memorySearch', { query: { workspace, q: query, k: 8 }, signal }));
  return <ReadState read={read} pending={<Loading />}>
    {({ data, observations }) => data && data.hits.length > 0
      ? <><ul className="memory-hits">{data.hits.map(hit => <SearchHit key={hit.rank} hit={hit} />)}</ul>
        {data.more && <p className="web-muted">{label('Memory more results')}</p>}</>
      : <EmptyState title={observations[0]?.outcome === 'missing' ? 'Memory no results' : memoryCodeKey(observations[0]?.issue?.code)}
        description={observations[0]?.outcome === 'missing' ? 'Memory no results description' : memoryCodeKey(observations[0]?.issue?.code) + ' description'} />}
  </ReadState>;
}

/** Search box over one workspace; nothing is requested until a query is submitted. */
export function MemorySearch({ workspace, initial = '' }: { workspace: string; initial?: string }) {
  const { label } = useWebText();
  const [draft, setDraft] = useState(initial);
  const [submitted, setSubmitted] = useState<{ workspace: string; query: string } | null>(initial ? { workspace, query: initial } : null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const query = draft.trim();
    setSubmitted(query ? { workspace, query } : null);
  };
  const shown = submitted && submitted.workspace === workspace ? submitted.query : null;
  return <Panel title={label('Memory search')} className="memory-search">
    <div className="web-panel-body">
      <form role="search" className="memory-search-form" onSubmit={submit}>
        <Input type="search" name="q" value={draft} maxLength={200} onChange={event => setDraft(event.target.value)}
          aria-label={label('Memory search query')} placeholder={label('Memory search placeholder')} autoComplete="off" />
        <Button type="submit" disabled={!draft.trim()}><Search size={16} aria-hidden="true" />{label('Memory search action')}</Button>
      </form>
      {shown && <SearchResults key={workspace + ':' + shown} workspace={workspace} query={shown} />}
    </div>
  </Panel>;
}

/** Tab bar and the selected workspace; `select` moves to a workspace address without adding a history entry. */
export function MemoryTabs({ entries, selected, select, now, view = 'index', selectView = () => {}, query }: {
  entries: MemoryEntry[]; selected: string; select: (name: string) => void; now: number; view?: MemoryView; selectView?: (view: MemoryView) => void; query?: URLSearchParams;
}) {
  const { label, n, locale } = useWebText();
  const entry = entries.find(item => item.name === selected)!;
  return <Tabs value={selected} onValueChange={select} className="web-stats memory-tabs" activationMode="manual">
    <div className="web-stats-bar">
      <TabsList variant="line" className="web-stats-tabs" aria-label={label('Memory workspaces')}>
        {entries.map(item => <TabsTrigger key={item.name} value={item.name} asChild><Link href={memoryHref(item.name, view)} onClick={event => {
          if (!(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)) { event.preventDefault(); select(item.name); }
        }}><i className="memory-dot" data-tone={item.workspace ? memoryTone(item.workspace.state) : 'error'} aria-hidden="true" />{item.name}</Link></TabsTrigger>)}
      </TabsList>
    </div>
    <TabsContent tabIndex={undefined} className="web-stats-tab" value={selected}>
      {entry.workspace && <SegmentedFilter label={label('Notes views')} value={view}
        options={[['index', label('Notes view index')], ['notes', label('Notes') + (entry.workspace.notes?.unverified ? ' · ' + n(entry.workspace.notes.unverified) : '')],
          ['documents', label('Documents')], ['duplicates', label('Duplicates')], ['transcripts', locale === 'ru' ? 'Транскрипты' : 'Transcripts'],
          ['settings', locale === 'ru' ? 'Настройки' : 'Settings']]}
        onChange={value => selectView(memoryView(value))} />}
      {entry.workspace && view === 'settings'
        ? <MemorySettings key={selected} workspace={selected} ru={locale === 'ru'} />
        : entry.workspace && view === 'transcripts'
        ? <MemoryTranscripts workspace={selected} ru={locale === 'ru'} />
        : entry.workspace && view === 'notes'
        ? <NotesView key={selected} workspace={entry.workspace} now={now} />
        : entry.workspace && view === 'duplicates'
          ? <DuplicatesView key={selected} workspace={selected} now={now} />
        : entry.workspace && view === 'documents'
          ? <Suspense fallback={<Loading />}><DocumentsView key={selected} workspace={selected} query={query} /></Suspense>
        : entry.workspace
          ? <WorkspaceView workspace={entry.workspace} now={now} />
          : <Panel title={entry.name}><div className="web-panel-body"><p className="web-warning" role="status">{label(memoryCodeKey(entry.code))}</p></div></Panel>}
      {entry.workspace?.build && view === 'index' && <MemorySearch key={selected + ':' + (query?.get('q') ?? '')}
        workspace={selected} initial={query?.get('q')?.trim().slice(0, 200)} />}
    </TabsContent>
  </Tabs>;
}

/** Reads the overview and renders its workspaces; a missing resident, a protocol mismatch or an empty list reads as a notice. */
export function Memory({ workspace, view = 'index', select, selectView, now, query }: {
  workspace: string | null; view?: MemoryView; select: (name: string) => void; selectView: (name: string, view: MemoryView) => void; now: number; query?: URLSearchParams;
}) {
  const { label } = useWebText();
  const read = useRead('memory', signal => client.get('memory', { signal }), undefined, POLL_MS);
  const body = (content: ReactNode) => <div className="memory-page">{content}</div>;
  return body(<ReadState read={read} pending={<Loading />}>
    {({ data, observations }) => {
      const entries = data?.workspaces ?? [];
      const selected = selectMemoryWorkspace(entries, workspace);
      if (!data || selected === null) return <MemoryNotice observation={observations[0]} configured={data?.configured ?? false} />;
      return <>
        {observations[0]?.outcome === 'partial' && <p className="web-warning" role="status">{label('Memory partial')}</p>}
        <MemoryTabs entries={entries} selected={selected} select={select} now={now} view={view} query={query} selectView={next => selectView(selected, next)} />
      </>;
    }}
  </ReadState>);
}
