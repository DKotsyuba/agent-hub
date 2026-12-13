/** Session and Pool details, proof-gated content, and cancellable clipboard actions. */
import { EmptyState } from './empty';
import { HistoryPending, Loading } from './loading';
import { useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Capabilities, Pool, PoolMember, PoolSection, SessionDetail, Topic } from '@agent-hub/domain';
import { Button } from '../components/ui/button';
import { Choice } from '../components/hub-primitives';
import { client, errorCode, LiveContext, usePagedRead, useRead } from './data';
import { readPoolContent, readPoolExport, readPoolRecord, readSessionText } from './content';
import { activeStatus } from '../live/protocol';
import { SessionProcesses } from './SessionProcesses';
import { SessionContextMeter } from './SessionContext';
import { SessionSubagents, useSessionSubagents } from './SessionSubagents';
import { Discussion, Transcript } from './history';
import { memberTitle, mergeChat, sessionModel, poolTitle, sessionTitle } from './model';
import { Row, SessionCard } from './lists';
import { CoverageLine, EmptyRows, Facts, InfoDialog, InfoSection, SourceEvidence, Link, ReadState, sessionHref, SessionFooter, SessionStatus, SourceInfo, StatusBadge, Text, type EvidenceScope, useWebText } from './ui';

/** Clipboard output is only released after the complete read validates; Escape aborts the operation. */
function CopyAction({ title, load }: { title: string; load: (signal: AbortSignal) => Promise<string> }) {
  const { label } = useWebText();
  const { visible } = useContext(LiveContext);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const operation = useRef<AbortController | null>(null);
  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && operation.current) {
        event.preventDefault();
        operation.current.abort();
      }
    };
    window.addEventListener('keydown', cancel);
    return () => {
      window.removeEventListener('keydown', cancel);
      operation.current?.abort();
    };
  }, [visible]);
  return <div className="web-controls">
    <Button variant="outline" disabled={pending} onClick={async () => {
      if (operation.current) return;
      const controller = new AbortController();
      operation.current = controller;
      setPending(true);
      setNotice('');
      try {
        if (!navigator.clipboard) throw new Error('clipboard_unavailable');
        // Promise-backed writes keep browser activation while the fenced read completes.
        const content = load(controller.signal).then(text => {
          controller.signal.throwIfAborted();
          return new Blob([text], { type: 'text/plain' });
        });
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': content })]);
        setNotice('Copied');
      } catch (error) {
        setNotice(controller.signal.aborted ? 'Cancelled' : errorCode(error) === 'invalid_projection' ? 'Copy failed' : errorCode(error));
      } finally {
        operation.current = null;
        setPending(false);
      }
    }}>{label(title)}</Button>
    {pending && <Button variant="ghost" onClick={() => operation.current?.abort()}>{label('Cancel')}</Button>}
    {notice && <span role="status">{label(notice)}</span>}
  </div>;
}

/** Presents proof for historical and current binding scopes separately from raw lifecycle. */
function Lineage({ value }: { value: NonNullable<SessionDetail['lineage']> }) {
  const { label, clock } = useWebText();
  const execution = (fact: typeof value.selected) => fact && <Link className="web-link" href={sessionHref(value.match.sessionId, fact.executionRef)}>#{fact.sequence} · {label(fact.rawStatus)}</Link>;
  return <><Facts rows={[[ 'Match', label(value.match.match)], ['Store fenced', value.storeFenced], ['Pin', label(value.pinState)],
    ['Selected execution', execution(value.selected)], ['Latest retained execution', execution(value.retainedLatest)],
    ['Restart / resume', label(value.restartResume)], ['Lineage terminal', value.lineageTerminal], ['Terminal outcome', value.terminalOutcome && label(value.terminalOutcome)],
    ['Success commit', label(value.successCommit)], ['Cleanup', label(value.cleanup)], ['Pool observation', clock(value.poolObservedAtMs)],
    ['Status observation', clock(value.statusObservedAtMs)], ['Sampled', clock(value.sampledAtMs)]]} /><CoverageLine value={value.coverage} /></>;
}

/** Initial task and saved result are queried only through their proof-aware routes. */
function SessionText({ id, execution, initial, evidence = [] }: { id: string; execution: string | null; initial: boolean; evidence?: EvidenceScope[] }) {
  const { label } = useWebText();
  const read = useRead(id + ':' + execution + ':' + initial, signal => readSessionText(initial ? 'initialTask' : 'sessionResult', id, { execution }, signal),
    `session:${id}:${initial ? 'initial-task' : 'result'}`);
  return <ReadState read={read}>{value => <>
    {!initial && <div className="web-info-heading"><h2>{label('result')}</h2>
      <SourceInfo heading={label('result')} items={value.observations} topic={`session:${id}:result`} title="result" additional={evidence} />
    </div>}
    <p className="web-muted">{value.reason ? label('Initial task unverified · see retained history') + ' · ' + value.reason : label(value.provenance)}</p>
    {value.text !== null && <Text>{value.text}</Text>}
    {!initial && value.text !== null && !read.error && <CopyAction title="Copy result" load={async () => value.text!} />}
    {initial && <SourceEvidence items={value.observations} />}

  </>}</ReadState>;
}

/** Shows the verified task proof on demand and leaves unverified history clearly attributed. */
function InitialTaskProof({ id, execution, capabilities }: { id: string; execution: string | null; capabilities?: Capabilities }) {
  const { label } = useWebText();
  const supported = capabilities?.initialTaskCurrent === 'supported' || capabilities?.initialTaskStrict === 'supported';
  return <InfoSection title="Initial task">
    {supported ? <SessionText id={id} execution={execution} initial />
      : <p>{label('Initial task unverified · see retained history')}</p>}
  </InfoSection>;
}

/** Tab selection is rendered through the shell's shareable detail navigation. */
/** `badges` counts the live items of a tab, shown beside its name. */
type DetailTabs = (tabs: string[], content: ReactNode, badges?: Record<string, number>) => ReactNode;

/** The shell supplies actions and focus while details supply source-reported metadata. */
export type DetailHeading = (name?: string, status?: ReactNode, model?: string, options?: { statusFirst?: boolean; info?: ReactNode; context?: ReactNode }) => ReactNode;

/** Detail tabs of a session, in bar order. */
const SESSION_TABS = ['history', 'result', 'details', 'processes', 'subagents'];

/** Counts the running children Run reported for the tab badge; no summary means no badge. */
function badges(row: SessionDetail['session']): Record<string, number> | undefined {
  return row.subagents?.active ? { subagents: row.subagents.active } : undefined;
}

/** Sessions display one selected execution, independent lineage evidence, and its retained transcript. */
export function SessionDetails({ id, execution, tab, tabs, heading, now, subagent = null }: {
  id: string; execution: string | null; tab: string; tabs: DetailTabs; heading: DetailHeading; now: number; subagent?: string | null;
}) {
  const { label, clock, duration } = useWebText();
  const read = useRead(id + ':' + execution, signal => client.get('session', { params: { id }, query: { execution }, signal }), `session:${id}:detail`);
  const detail = read.value;
  const session = detail?.data.session;
  const selectedExecution = execution ?? session?.execution ?? null;
  const sessionContext = session?.context;
  const treeSequence = tab === 'subagents' || sessionContext == null ? session?.sequence ?? null : null;
  const subagents = useSessionSubagents(id, selectedExecution, treeSequence,
    !!session && (activeStatus(session.status) || (session.subagents?.active ?? 0) > 0));
  const treeContext = subagents && 'value' in subagents ? subagents.value.context : null;
  const context = <SessionContextMeter context={sessionContext} fallback={treeContext} />;
  const info = detail && (tab === 'details' || tab === 'result' && detail.capabilities?.verifiedResult !== 'supported')
    ? <SourceInfo heading={session && sessionTitle(session) || label('Session detail')} items={detail.observations} topic={`session:${id}:detail`} title="Details">
      {tab === 'details' && <>
        {detail.data.lineage && <InfoSection title="Execution lineage"><Lineage value={detail.data.lineage} /></InfoSection>}
        {(['executionUsage', 'cumulativeUsage', 'toolCounts'] as const).map(key =>
          <InfoSection key={key} title={key}><Facts rows={detail.data[key].map(item => [item.metric, item.count])} /></InfoSection>)}
        <InitialTaskProof id={id} execution={execution} capabilities={detail.capabilities} />
      </>}
    </SourceInfo> : undefined;
  // The tab bar and the history feed do not wait for the detail read: they stay mounted while another agent loads, so the
  // layout does not jump. Only the tabs that show detail fields wait for it.
  const body = (loaded: NonNullable<typeof read.value> | null) => {
    const row = loaded?.data.session;
    return <>
      {tab === 'processes' && (!loaded || !row ? <Loading /> : row.sequence === null ? <p>{label('unsupported_capability')}</p> : <SessionProcesses id={id} execution={execution ?? row.execution} sequence={row.sequence} />)}
      {tab === 'subagents' && (!loaded || !row ? <Loading /> : row.sequence === null ? <p>{label('unsupported_capability')}</p>
        : <SessionSubagents id={id} execution={selectedExecution} selected={subagent} read={subagents} />)}
      {tab === 'history' && <Transcript id={id} execution={execution} />}
      {tab === 'result' && (!loaded ? <Loading /> : loaded.capabilities?.verifiedResult === 'supported' ? <SessionText id={id} execution={execution} initial={false} evidence={[{ title: 'Details', topic: `session:${id}:detail`, items: loaded.observations }]} />
        : <p className="web-warning">{label('unsupported_capability')}</p>)}
      {tab === 'details' && (!loaded || !row ? <Loading /> : <>
        <Text>{row.summary}</Text>
        <Facts rows={[[ 'Execution', row.sequence], ['Project', row.projectId && row.projectId + (row.projectInferred ? ' · ' + label('Inferred') : '')],
          ['Working directory', row.workdir], ['Profile', row.profile], ['Phase', row.phase], ['Phase started', clock(row.phaseStartedAtMs)],
          ['Created', clock(row.createdAtMs)], ['Finished', clock(row.finishedAtMs)], ['Observed', clock(row.observedAtMs)],
          ['Last progress', clock(row.progressAtMs)], ['Elapsed', duration(row.elapsedMs)], ['Silence', duration(row.silenceMs)], ['Last action', row.lastAction],
          ['Failure kind', row.failureKind], ['Failure', row.failureText], ['Delivery', loaded.data.delivery], ['Cleanup', loaded.data.cleanup],
          ['History attribution', label(loaded.data.historyAttribution)], ['Answer attribution', label(loaded.data.answerAttribution)]]} />
        <CopyAction title="Copy retained history" load={async signal => {
          const value = await readSessionText('sessionExport', id, { execution, mode: 'retained' }, signal);
          return label('Retained history') + ' · ' + label(value.coverage?.state ?? 'Unknown') + '\n\n' + value.text;
        }} />
        {loaded.capabilities?.exactExport === 'supported' && execution && loaded.data.lineage?.storeFenced && loaded.data.lineage.pinState === 'active' && <CopyAction title="Copy exact execution" load={async signal =>
          (await readSessionText('sessionExport', id, { execution, mode: 'exact' }, signal)).text!} />}
      </>)}
    </>;
  };
  return <>{heading(session && sessionTitle(session), session && <SessionStatus row={session} now={now} />,
    session && [sessionModel(session.model, session.effort), session.runtime].filter(Boolean).join(' · '), { statusFirst: true, info, context })}
    <ReadState read={read} pending={tabs(SESSION_TABS, body(null))}>{loaded => tabs(SESSION_TABS, body(loaded), badges(loaded.data.session))}</ReadState></>;
}

/** A member row leads with what the linked Run agent is doing, then its role, task and times. */
export function Member({ item, now }: { item: PoolMember; caps?: Capabilities; now: number }) {
  const { label } = useWebText();
  // A member with a readable Run agent is shown exactly like its row in Sessions.
  if (item.run) return <SessionCard row={item.run} now={now} heldMessages={item.run.id === item.session?.sessionId ? item.heldMessages : undefined} />;
  const session = item.session;
  const state = item.state ?? item.seat?.admission ?? 'unknown';
  return <Row id={item.id} target={session ? sessionHref(session.sessionId, session.execution) : undefined} selected={false}
    title={memberTitle(item) ?? item.id} hint={session?.sessionId ?? item.id} status={<StatusBadge state={state} />}
    heldMessages={state === 'pending' ? item.heldMessages : undefined}>
    {item.task && <span className="web-record-preview" title={item.task}>{item.task}</span>}
    {!session && <span className="web-muted">{label('No linked session')}</span>}
  </Row>;
}

/** Each section paginates its own revision and optional proposal selection. */
function PoolSectionView({ id, section, capabilities, proposal, select, evidence, now }: {
  id: string; section: PoolSection; capabilities?: Capabilities; proposal: string | null; select: (id: string) => void; evidence: EvidenceScope[]; now: number;
}) {
  const { label, clock } = useWebText();
  const [cursor, setCursor] = useState<string | null>(null);
  const selection = section === 'members' || section === 'deliveries' ? null : proposal;
  const read = usePagedRead([id, section, selection], cursor, (cursor, signal) => client.get('poolSection', { params: { id, section }, query: { cursor, proposal: selection }, signal }), `pool:${id}:${section}`);
  return <>
    {cursor && <Button variant="ghost" onClick={() => setCursor(null)}>{label('Beginning')}</Button>}
    <ReadState read={read}>{({ data, observations, page, capabilities: own }) => <>
    <div className="web-info-heading"><h2>{label(section)}</h2>
      <SourceInfo heading={label(section)} items={observations} topic={`pool:${id}:${section}`} title={section} additional={evidence}>
        <InfoSection title="Revision"><p>{data.revision ?? '—'}</p></InfoSection>
      </SourceInfo>
    </div>
    <EmptyRows count={data.items.length} observations={observations} title={'Pool empty ' + section} />
    {data.section === 'members' ? <div className="web-records">{data.items.map(item => <Member key={item.id} item={item} caps={own ?? capabilities} now={now} />)}</div>
      : data.items.map(item => <article className="web-subcard" key={item.id}>
        <div className="web-info-heading"><h3>{('title' in item ? item.title : null) ?? item.id}</h3>
          {'formerLineage' in item && item.formerLineage && (own ?? capabilities)?.runProofs === 'supported' &&
            <InfoDialog title={item.id}><InfoSection title="Execution lineage"><Lineage value={item.formerLineage} /></InfoSection></InfoDialog>}
        </div>
        {'voters' in item ? <>
          <Facts rows={[[ 'State', item.state], ['Roster key', item.rosterKey], ['Voters', item.voters.join(', ')],
            ['Criteria', item.criteriaText], ['Snapshot bytes', item.snapshotBytes], ['Time', clock(item.atMs)]]} />
          <Text>{item.resultPreview}</Text><Button variant="outline" onClick={() => select(item.id)}>{label('Select proposal')}</Button>
        </> : 'choice' in item ? <>
          <Facts rows={[[ 'Proposal', item.proposalId], ['Member', item.memberId], ['Vote', item.choice], ['Validity', item.validity],
            ['Checks met', item.checksMet], ['Checks complete', item.checksComplete], ['Checks reported', item.checksReported],
            ['Event ID', item.voteEventId], ['Time', clock(item.atMs)], ['Evidence', item.evidence]]} />
          {item.criteria.map(finding => <Facts key={finding.id} rows={[[ 'Criterion', finding.title ?? finding.id], ['State', finding.state], ['Text', finding.text], ['Evidence', finding.evidence]]} />)}
        </> : 'formerSession' in item ? <>
          <Facts rows={[[ 'Member', item.memberId], ['State', item.state], ['Kind', item.kind], ['Former member', item.formerMemberId], ['Time', clock(item.atMs)]]} />
          <Text>{item.text}</Text>
          {item.formerSession && (own ?? capabilities)?.formerMember === 'supported' && <Link className="web-link" href={sessionHref(item.formerSession.sessionId, item.formerSession.execution)}>{item.formerSession.sessionId} · {label(item.formerSession.match)}</Link>}
        </> : <><Facts rows={[[ 'Proposal', item.proposalId], ['State', item.state], ['Time', clock(item.atMs)], ['Evidence', item.evidence]]} /><Text>{item.text}</Text></>}
      </article>)}
    {page.next && <Button variant="outline" onClick={() => setCursor(page.next)}>{label('Next page')}</Button>}

  </>}</ReadState></>;
}

/** Reads complete revision-fenced Pool text only on explicit request. */
function PoolContentView({ id, field, proposal }: { id: string; field: 'purpose' | 'snapshot'; proposal: string | null }) {
  const { label } = useWebText();
  const [open, setOpen] = useState(false);
  const read = useRead(id + ':' + field + ':' + proposal + ':' + open, signal => open ? readPoolContent(id, field, proposal, signal) : Promise.resolve(''), `pool:${id}:content`);
  return <div className="web-subcard"><Button variant="outline" aria-expanded={open} onClick={() => setOpen(value => !value)}>{label(field === 'purpose' ? 'Full purpose' : 'Proposal snapshot')}</Button>
    {open && <ReadState read={read}>{value => <Text>{value}</Text>}</ReadState>}</div>;
}

/** Distinguishes Pool-recorded agreement from completion with verified content fields. */
function RecordView({ id, record, evidence, now }: { id: string; record: NonNullable<Pool['record']>; evidence: EvidenceScope[]; now: number }) {
  const { label, clock } = useWebText();
  const read = useRead(id + ':' + record.id, signal => readPoolRecord(id, record, signal), `pool:${id}:records`);
  return <ReadState read={read}>{value => <section className="web-subcard">
    <div className="web-info-heading"><h3>{label(value.kind === 'agreement' ? 'Agreement recorded by Pool' : 'Completion record')}</h3>
      <SourceInfo heading={label(value.kind === 'agreement' ? 'Agreement recorded by Pool' : 'Completion record')}
        items={value.observations} topic={`pool:${id}:records`} title="record" additional={evidence}>
        {value.kind !== 'agreement' && <>
      {value.fields.map(([field, text, digest]) => <InfoSection key={field} title={field}><Text>{text}</Text><Facts rows={[[ 'SHA-256', digest]]} /></InfoSection>)}
      <InfoSection title="Members">{value.roster.map(item => <Member key={item.id} item={item} now={now} />)}</InfoSection>
      <InfoSection title="Votes">{value.ballots.map(item => <Facts key={item.id} rows={[[ 'Member', item.memberId], ['Vote', item.choice], ['Checks met', item.checksMet], ['Validity', item.validity]]} />)}</InfoSection>
      <InfoSection title="Execution lineage">{value.facts.map((item, i) => <Lineage key={i} value={item} />)}</InfoSection>
        </>}
      </SourceInfo>
    </div>
    {value.kind === 'agreement' ? <>
      <Facts rows={[[ 'Event ID', value.data.eventId], ['Proposal', value.data.proposalId], ['Roster key', value.data.rosterKey], ['Recorded', clock(value.data.recordedAtMs)]]} />
      <Text>{value.text}</Text>
      {value.seats.map(item => <div key={item.seatId}><Link className="web-link" href={sessionHref(item.session.sessionId, item.session.execution)}>{item.seatId} · {label(item.session.match)}</Link> · {item.voteEventId}</div>)}
    </> : <>
      <Facts rows={[[ 'Record digest', value.data.recordDigest], ['Version', value.data.header.version], ['Commit position', value.data.header.commitPosition],
        ['Proposal', value.data.header.proposalId], ['Leader', value.data.header.leader], ['Roster count', value.data.header.rosterCount],
        ['Ballot count', value.data.header.ballotCount], ['Absent fields', value.data.header.absentFields.map(label).join(', ')], ['Completed', clock(value.data.completedAtMs)]]} />
      <Text>{value.data.notice}</Text>
    </>}
    {!read.error && <CopyAction title="Copy record" load={async () => {
      if (value.kind === 'agreement') return JSON.stringify({ ...value.data, result: value.text, ballots: value.seats }, null, 2);
      return JSON.stringify({ ...value.data, roster: value.roster, ballots: value.ballots, runFacts: value.facts,
        content: Object.fromEntries(value.fields.map(([field, text, sha256]) => [field, { text, sha256 }])) }, null, 2);
    }} />}
  </section>}</ReadState>;
}

/** Pool sections that read their own pages, and every detail tab in bar order. */
const sections = ['members', 'proposals', 'decisions', 'criteria', 'votes', 'deliveries'];
const POOL_TABS = ['discussion', 'members', 'details', ...sections.slice(1), 'record'];

/** Pool metadata stays above section tabs and retains proposal and record provenance. */
export function PoolDetails({ id, tab, tabs, heading, proposal, select, now }: {
  id: string; tab: string; tabs: DetailTabs; heading: DetailHeading; proposal: string | null; select: (id: string | null) => void; now: number;
}) {
  const { label, clock } = useWebText();
  const read = useRead(id, signal => client.get('pool', { params: { id }, signal }), `pool:${id}:detail`);
  const detail = read.value;
  const selected = detail?.data.pool;
  const record = selected?.record &&
    (selected.record.kind === 'agreement' ? detail?.capabilities?.agreementRecord : detail?.capabilities?.completionRecord) === 'supported'
    ? selected.record : null;
  const info = detail && (tab === 'details' || tab === 'record' && !record)
    ? <SourceInfo heading={poolTitle(detail.data.pool) ?? label('Pool detail')} items={detail.observations} topic={`pool:${id}:detail`} title="Details">
      {tab === 'details' && <InfoSection title="Coverage"><CoverageLine value={detail.data.coverage} /></InfoSection>}
    </SourceInfo> : undefined;
  return <>{heading(selected && poolTitle(selected), selected && <StatusBadge state={selected.state} />,
    selected?.kind ? label(selected.kind) : undefined, { info })}
    <ReadState read={read} pending={tabs(POOL_TABS, tab === 'discussion' ? <HistoryPending /> : <Loading />)}>{({ data, observations, capabilities }) => {
      const { pool, proposalId } = data;
      const capable = capabilities?.bidirectionalHistory === 'supported';
      const evidence: EvidenceScope[] = [{ title: 'Details', topic: `pool:${id}:detail`, items: observations }];
      return tabs(POOL_TABS, <>
        {tab === 'discussion' && <Discussion id={id} bidirectional={capable} />}
        {tab === 'details' && <>
          {capable && <CopyAction title="Copy discussion" load={async signal => {
            const value = await readPoolExport(id, signal);
            return [label('Retained history') + ' · ' + label(value.coverage?.state ?? 'Unknown'),
              ...value.rows.reduce((items, page) => mergeChat(items, page), []).map(item =>
                [item.authorId, clock(item.atMs), item.complete && item.valid ? null : label('Partial message'), item.parts.join('')].filter(Boolean).join(' · '))].join('\n\n');
          }} />}
          <Text>{pool.purposePreview}</Text><Facts rows={[[ 'Leader', pool.leader], ['Revision', pool.revision],
            ['Proposal', proposalId], ['Record', pool.record === undefined ? label('Unreported') : pool.record?.id]]} />
          <PoolContentView id={id} field="purpose" proposal={null} />
          {(proposal ?? proposalId) && <PoolContentView id={id} field="snapshot" proposal={proposal ?? proposalId} />}
        </>}
        {tab === 'record' && (record ? <RecordView id={id} record={record} evidence={evidence} now={now} /> : <EmptyState title={pool.record === undefined ? 'Unreported' : pool.record ? 'unsupported_capability' : 'No records'} />)}
        {sections.includes(tab) && <>
          {proposal && tab !== 'members' && tab !== 'deliveries' && <Choice label={label('Proposal')} value={proposal}
            options={[[proposal, proposal], ['all', label('All proposals')]]} onChange={value => { if (value === 'all') select(null); }} />}
          {tab === 'proposals' && (proposal ?? proposalId) && <PoolContentView id={id} field="snapshot" proposal={proposal ?? proposalId} />}
          <PoolSectionView key={tab + ':' + proposal} id={id} section={tab as PoolSection} capabilities={capabilities} evidence={evidence} proposal={tab === 'proposals' ? null : proposal} select={select} now={now} />
        </>}

      </>);
    }}</ReadState></>;
}
