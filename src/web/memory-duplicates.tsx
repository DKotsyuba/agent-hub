/**
 * Memory duplicates view: the cached exact, renamed and near counts with their trend, a drilldown into the groups of one mode,
 * semantic candidate pairs and the latest check by meaning.
 *
 * Reads only, except one explicit control: the top card's "scan code and documents" button starts a semantic check after a user click,
 * and only when the Hub reports `canStart` (the workspace opt-in and the operator permission live in Agent Memory and the Hub).
 * Nothing starts by itself. The Groups and By-meaning sections fold to their header with their counts.
 */
import { useState, type ReactNode } from 'react';
import type { DuplicateCheck, DuplicateCopy, DuplicateGroup, DuplicateMode, DuplicatePair, DuplicateResult, DuplicateSide, DuplicateSummary, MemoryDuplicateCandidates, MemoryDuplicateCheck, MemoryDuplicateGroups, MemoryDuplicates } from '@agent-hub/domain';
import { DUPLICATE_CORPORA, DUPLICATE_HISTORY, DUPLICATE_LABELS, DUPLICATE_MODES, type DuplicateCorpus } from '@agent-hub/domain';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Panel } from '../components/hub-primitives';
import { CollapsiblePanel } from './collapsible-panel';
import { DuplicateCheckCard } from './memory-duplicates-card';
import {
  checkTone, deltaTone, duplicateDelta, duplicatesNoticeKey, knownLabel, labelTone, realLabel, repoRows, splitDuplicateReference, trendPlot, type NoteTone,
} from '../../packages/view-model/src/index';
import { client, useRead } from './data';
import { EmptyState } from './empty';
import { Loading } from './loading';
import { ReadState, SegmentedFilter, relativeTime, useWebText } from './ui';

/** The cached counts change only after an index refresh, so one slow look is enough. */
const SUMMARY_POLL_MS = 60_000;
/** A running check moves as its agents finish. */
const CHECK_POLL_MS = 30_000;

/** Status badge with the shared tones. */
function Tone({ tone, children, title }: { tone: NoteTone; children: ReactNode; title?: string }) {
  return <Badge variant="outline" className="web-status" data-tone={tone} title={title}>{children}</Badge>;
}

/** A pinned reference as the file with its line range and revision; a note reference stays whole. */
export function DuplicateRef({ reference }: { reference: string }) {
  const target = splitDuplicateReference(reference);
  return <code className="memory-ref" title={reference}>{'raw' in target ? target.raw
    : <>{target.repo}/{target.path}{target.range && <span>:{target.range}</span>}<small>@{target.revision}</small></>}</code>;
}

/** A signed change since the previous computation: fewer duplicates read as good, more as a warning. */
function Delta({ delta }: { delta: number | null }) {
  const { label, n } = useWebText();
  if (delta === null) return <span className="dup-delta web-muted">{label('Duplicates no previous')}</span>;
  return <span className="dup-delta" data-tone={deltaTone(delta)}>{delta === 0 ? label('Duplicates unchanged') : (delta > 0 ? '+' : '−') + n(Math.abs(delta))}
    <span className="web-muted"> {label('Duplicates since previous')}</span></span>;
}

/** The three mode tiles; each selects the mode the groups below list. */
function ModeTiles({ data, mode, select }: { data: MemoryDuplicates; mode: DuplicateMode; select: (mode: DuplicateMode) => void }) {
  const { label, n } = useWebText();
  const summary = data.summary!;
  return <div className="dup-tiles" role="group" aria-label={label('Duplicates modes')}>
    {DUPLICATE_MODES.map(name => <button key={name} type="button" className="dup-tile" aria-pressed={mode === name} onClick={() => select(name)}>
      <span className="dup-tile-name">{label('Duplicates mode ' + name)}</span>
      <strong className="dup-tile-count">{n(summary.total[name])}</strong>
      <span className="dup-tile-cross web-muted">{label('Duplicates across repos').replace('{count}', n(summary.crossRepo[name]))}</span>
      <Delta delta={duplicateDelta(data.history, name)} />
    </button>)}
  </div>;
}

/** Counts of every repository: the groups with at least one copy in it. */
function RepoTable({ summary }: { summary: DuplicateSummary }) {
  const { label, n } = useWebText();
  const rows = repoRows(summary);
  if (!rows.length) return null;
  return <table className="dup-repos">
    <caption>{label('Duplicates by repository')}</caption>
    <thead><tr><th scope="col">{label('Duplicates repository')}</th>{DUPLICATE_MODES.map(mode => <th key={mode} scope="col">{label('Duplicates mode ' + mode)}</th>)}</tr></thead>
    <tbody>{rows.map(row => <tr key={row.name}><th scope="row">{row.name}</th>{DUPLICATE_MODES.map(mode => <td key={mode}>{n(row[mode])}</td>)}</tr>)}</tbody>
  </table>;
}

/** One mode's trend over the stored computations, with a table of the same numbers for assistive technology and a precise reading. */
function Trend({ data, mode }: { data: MemoryDuplicates; mode: DuplicateMode }) {
  const { label, n, clock } = useWebText();
  if (data.history.length < 2) return <p className="web-muted dup-trend-none">{label('Duplicates trend short')}</p>;
  const plot = trendPlot(data.history, mode, 320, 76);
  const first = plot[0], last = plot[plot.length - 1];
  const title = label('Duplicates trend title').replace('{mode}', label('Duplicates mode ' + mode)).replace('{from}', n(first.value)).replace('{to}', n(last.value)).replace('{count}', n(plot.length));
  return <figure className="dup-trend">
    <figcaption>{label('Duplicates trend')} · {label('Duplicates mode ' + mode)}</figcaption>
    <svg viewBox="0 0 320 76" role="img" aria-label={title}>
      <path d="M 4 72 H 316" className="speed-baseline" />
      <path className="speed-line" d={plot.map((point, index) => (index ? 'L ' : 'M ') + point.x + ' ' + point.y).join(' ')} />
      {plot.map(point => <circle key={point.at} cx={point.x} cy={point.y} r="3"><title>{`${clock(point.at)} · ${n(point.value)}`}</title></circle>)}
    </svg>
    <div className="speed-chart-times"><span>{clock(first.at)}</span><span>{clock(last.at)}</span></div>
    <details className="dup-trend-table">
      <summary>{label('Duplicates trend numbers')}</summary>
      <table>
        <thead><tr><th scope="col">{label('Duplicates computed')}</th>{DUPLICATE_MODES.map(name => <th key={name} scope="col">{label('Duplicates mode ' + name)}</th>)}</tr></thead>
        <tbody>{data.history.slice(0, 12).map(point => <tr key={point.computedAtMs}><th scope="row">{clock(point.computedAtMs)}</th>
          {DUPLICATE_MODES.map(name => <td key={name}>{n(point[name])}</td>)}</tr>)}</tbody>
      </table>
    </details>
  </figure>;
}

/** Counts, thresholds, freshness and trend of the cached summary. */
function SummaryPanel({ data, mode, select, now }: { data: MemoryDuplicates; mode: DuplicateMode; select: (mode: DuplicateMode) => void; now: number }) {
  const { label, n, tag, duration } = useWebText();
  const summary = data.summary!;
  const age = (ms: number) => relativeTime(ms, Math.max(now, ms), tag);
  return <Panel title={label('Duplicates summary')} className="dup-summary">
    <div className="web-panel-body">
      <ModeTiles data={data} mode={mode} select={select} />
      <p className="web-muted dup-freshness">
        {label('Duplicates computed line').replace('{age}', age(summary.computedAtMs)).replace('{files}', n(summary.files)).replace('{took}', duration(summary.seconds * 1000))}
        {' · '}{label('Duplicates checked line').replace('{age}', age(summary.checkedAtMs))}
      </p>
      <p className="web-muted dup-thresholds">{label('Duplicates thresholds').replace('{lines}', n(summary.minLines)).replace('{near}', n(summary.nearMinLines)).replace('{similarity}', n(summary.similarity))}</p>
      <Trend data={data} mode={mode} />
      <RepoTable summary={summary} />
    </div>
  </Panel>;
}

/** One copy of a duplicated block. */
function Copy({ copy }: { copy: DuplicateCopy }) {
  const { label, n } = useWebText();
  return <li className="dup-copy"><DuplicateRef reference={copy.reference} /><span className="web-muted">{label('Duplicates lines').replace('{count}', n(copy.lines))}</span></li>;
}

/** One group: its copies, whether it crosses repositories and how alike near or renamed copies are. */
export function GroupRow({ group }: { group: DuplicateGroup }) {
  const { label, n } = useWebText();
  const more = group.copiesTotal - group.copies.length;
  return <li className="dup-group">
    <div className="dup-group-head">
      <strong>{label('Duplicates copies').replace('{count}', n(group.copiesTotal))}</strong>
      <span className="web-muted">{label('Duplicates lines total').replace('{count}', n(group.total))}</span>
      {group.crossRepo && <Tone tone="active">{label('Duplicates cross repo')}</Tone>}
      {group.similarity !== null && <Tone tone="neutral">{label('Duplicates similar').replace('{percent}', n(group.similarity))}</Tone>}
      {group.differing !== null && group.differing > 0 && <span className="web-muted">{label('Duplicates differing').replace('{count}', n(group.differing))}</span>}
    </div>
    <ul className="dup-copies" aria-label={label('Duplicates copies list')}>
      {group.copies.map((copy, index) => <Copy key={index} copy={copy} />)}
      {more > 0 && <li className="web-muted">{label('Duplicates more copies').replace('{count}', n(more))}</li>}
    </ul>
  </li>;
}

/** A notice for a page that has nothing to list: an older resident, a refusal, or an honest empty result. */
function Notice({ support, code, empty }: { support: 'ok' | 'unsupported' | undefined; code: string | undefined; empty: string }) {
  const key = support === 'ok' ? empty : duplicatesNoticeKey(support, code);
  return <EmptyState title={key} description={key + ' description'} />;
}

/** The rows of one groups page, or the notice that explains why there are none. */
export function GroupsPageBody({ data, code, first, more }: { data: MemoryDuplicateGroups | null; code: string | undefined; first: boolean; more: ((cursor: string) => void) | undefined }) {
  const { label } = useWebText();
  if (!data || data.support === 'unsupported' || !data.groups.length) {
    if (data?.next && more) return <Button variant="outline" className="notes-more" onClick={() => more(data.next!)}>{label('Duplicates more')}</Button>;
    return first ? <Notice support={data?.support} code={code} empty="Duplicates no groups" /> : null;
  }
  return <>
    <ul className="dup-groups" aria-label={label('Duplicates groups list')}>{data.groups.map((group, index) => <GroupRow key={index} group={group} />)}</ul>
    {data.next && more && <Button variant="outline" className="notes-more" onClick={() => more(data.next!)}>{label('Duplicates more')}</Button>}
  </>;
}

/** One page of groups for a mode; a later page renders below it. */
function GroupsPage({ workspace, mode, cross, cursor, more }: { workspace: string; mode: DuplicateMode; cross: boolean; cursor: string | null; more: ((cursor: string) => void) | undefined }) {
  const read = useRead(['memory-duplicate-groups', workspace, mode, cross, cursor].join(':'),
    signal => client.get('memoryDuplicateGroups', { query: { workspace, mode, cross, after: cursor }, signal }));
  return <ReadState read={read} pending={<Loading />}>
    {({ data, observations }) => <GroupsPageBody data={data} code={observations[0]?.issue?.code} first={cursor === null} more={more} />}
  </ReadState>;
}

/** Pages loaded so far; the parent keys the list by mode and filter so a change starts again at the first page. */
function Pages<T extends ReactNode>({ render }: { render: (cursor: string | null, more: ((cursor: string) => void) | undefined) => T }) {
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const add = (next: string) => setCursors(old => old.includes(next) ? old : [...old, next]);
  return <>{cursors.map((cursor, index) => <div key={cursor ?? 'first'}>{render(cursor, index === cursors.length - 1 ? add : undefined)}</div>)}</>;
}

/** Drilldown into the groups of the selected mode; folds to its header, which keeps the real group count of the current filter. */
function GroupsPanel({ workspace, mode, cross, setCross, count }: { workspace: string; mode: DuplicateMode; cross: boolean; setCross: (cross: boolean) => void; count: number }) {
  const { label, n } = useWebText();
  return <CollapsiblePanel title={label('Duplicates groups') + ' · ' + label('Duplicates mode ' + mode)} className="dup-groups-panel"
    extra={<Tone tone="neutral">{label('Duplicates groups count').replace('{count}', n(count))}</Tone>}>
    <div className="web-panel-body">
      <SegmentedFilter label={label('Duplicates scope')} value={cross ? 'cross' : 'all'}
        options={[['all', label('Duplicates scope all')], ['cross', label('Duplicates scope cross')]]} onChange={value => setCross(value === 'cross')} />
      <p className="web-muted">{label('Duplicates mode ' + mode + ' hint')}</p>
      <Pages key={workspace + mode + cross} render={(cursor, more) => <GroupsPage workspace={workspace} mode={mode} cross={cross} cursor={cursor} more={more} />} />
    </div>
  </CollapsiblePanel>;
}

/** One end of a semantic pair: its reference, its name and size. */
function Side({ side }: { side: DuplicateSide }) {
  const { label, n } = useWebText();
  return <div className="dup-side">
    <DuplicateRef reference={side.reference} />
    <span className="dup-side-name">{side.name || '—'}</span>
    <span className="web-muted">{label('Duplicates lines').replace('{count}', n(side.lines))}</span>
  </div>;
}

/** A candidate pair or a labelled result: cosine, repository crossing, both ends, and for a result the label with its reason. */
export function PairRow({ pair }: { pair: DuplicatePair | DuplicateResult }) {
  const { label, tag } = useWebText();
  const result = 'label' in pair ? pair : null;
  return <li className="dup-pair" data-label={result?.label}>
    <div className="dup-pair-head">
      {result?.corpus && <Tone tone="neutral">{label('Duplicates corpus ' + result.corpus)}</Tone>}
      <span className="memory-rank">{pair.rank}</span>
      <Tone tone="neutral" title={label('Duplicates cosine')}>{new Intl.NumberFormat(tag, { minimumFractionDigits: 3, maximumFractionDigits: 3 }).format(pair.similarity)}</Tone>
      {pair.crossRepo && <Tone tone="active">{label('Duplicates cross repo')}</Tone>}
      {result && <Tone tone={labelTone(result.label)}>{knownLabel(result.label) ? label('Duplicates label ' + result.label) : result.label}</Tone>}
      {result?.confidence != null && <span className="web-muted">{label('Duplicates confidence').replace('{level}', String(result.confidence))}</span>}
    </div>
    <div className="dup-sides"><Side side={pair.a} /><Side side={pair.b} /></div>
    {result?.reason && <p className="dup-reason">{result.reason}</p>}
  </li>;
}

/** The rows of one candidates page. */
export function CandidatesPageBody({ data, code, first, more }: { data: MemoryDuplicateCandidates | null; code: string | undefined; first: boolean; more: ((cursor: string) => void) | undefined }) {
  const { label, n, tag } = useWebText();
  if (!data || data.support === 'unsupported' || !data.pairs.length) return first ? <Notice support={data?.support} code={code} empty="Duplicates no candidates" /> : null;
  return <>
    {first && <p className="web-muted dup-candidates-line">{label('Duplicates candidates line').replace('{found}', data.found === null ? '—' : n(data.found)).replace('{units}', data.units === null ? '—' : n(data.units))
      .replace('{threshold}', data.threshold === null ? '—' : new Intl.NumberFormat(tag, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(data.threshold)).replace('{model}', data.model ?? '—')}</p>}
    <ul className="dup-pairs" aria-label={label('Duplicates candidates list')}>{data.pairs.map(pair => <PairRow key={pair.rank} pair={pair} />)}</ul>
    {data.next && more && <Button variant="outline" className="notes-more" onClick={() => more(data.next!)}>{label('Duplicates more')}</Button>}
  </>;
}

/** The read of one candidates page. */
function useCandidatesRead(workspace: string, corpus: DuplicateCorpus, cursor: string | null) {
  return useRead(['memory-duplicate-candidates', workspace, corpus, cursor].join(':'),
    signal => client.get('memoryDuplicateCandidates', { query: { workspace, corpus, after: cursor }, signal }));
}

/** One page of candidate pairs of a corpus, from a read the caller owns (the first page's read also feeds the section header). */
function CandidatesPage({ read, cursor, more }: { read: ReturnType<typeof useCandidatesRead>; cursor: string | null; more: ((cursor: string) => void) | undefined }) {
  return <ReadState read={read} pending={<Loading />}>
    {({ data, observations }) => <CandidatesPageBody data={data} code={observations[0]?.issue?.code} first={cursor === null} more={more} />}
  </ReadState>;
}

/** A later page of candidates reads for itself. */
function MoreCandidates({ workspace, corpus, cursor, more }: { workspace: string; corpus: DuplicateCorpus; cursor: string; more: ((cursor: string) => void) | undefined }) {
  return <CandidatesPage read={useCandidatesRead(workspace, corpus, cursor)} cursor={cursor} more={more} />;
}

/** The latest check's header: status, when, models, label counts and the real-duplicate share. */
export function CheckSummary({ check, now }: { check: DuplicateCheck; now: number }) {
  const { label, n, tag, percent } = useWebText();
  const when = check.finishedAtMs ?? check.startedAtMs;
  return <div className="dup-check">
    <div className="dup-check-head">
      <Tone tone={checkTone(check.status)}>{label('Duplicates check ' + check.status)}</Tone>
      <span>{label('Duplicates check corpus ' + check.corpus)}</span>
      {when !== null && <span className="web-muted">{relativeTime(when, Math.max(now, when), tag)}</span>}
    </div>
    <p className="web-muted dup-check-line">
      {label('Duplicates check labelled').replace('{labelled}', n(check.labelled)).replace('{pairs}', n(check.pairs))}
      {check.precision !== null && <> · {label('Duplicates check precision').replace('{percent}', percent(check.precision * 100))}</>}
      {check.models.length > 0 && <> · {check.models.join(' → ')}</>}
    </p>
    {check.counts.length > 0 && <ul className="memory-kinds dup-label-counts" aria-label={label('Duplicates label counts')}>
      {check.counts.map(item => <li key={item.label} data-real={realLabel(item.label) || undefined}>
        <span>{knownLabel(item.label) ? label('Duplicates label ' + item.label) : item.label}</span><strong>{n(item.count)}</strong></li>)}
    </ul>}
    {check.error && <p className="web-warning" role="status">{check.error}</p>}
    {check.refusals.length > 0 && <p className="web-muted">{label('Duplicates check refusals')}: {check.refusals.join(' · ')}</p>}
    {check.agents.some(agent => agent.error) && <ul className="web-warnings" aria-label={label('Duplicates check agents')}>
      {check.agents.filter(agent => agent.error).map(agent => <li key={agent.batch}>{label('Duplicates check batch').replace('{batch}', String(agent.batch))}: {agent.error}</li>)}
    </ul>}
    <p className="web-muted dup-readonly">{label('Duplicates check manual only')}</p>
  </div>;
}

/** The rows of one check page; the first page carries the header. */
export function CheckPageBody({ data, code, first, more, now, filtered }: {
  data: MemoryDuplicateCheck | null; code: string | undefined; first: boolean; more: ((cursor: string) => void) | undefined; now: number; filtered: boolean;
}) {
  const { label } = useWebText();
  if (!data || data.support === 'unsupported' || !data.check) return first ? <Notice support={data?.support} code={code} empty="Duplicates no check" /> : null;
  return <>
    {first && <CheckSummary check={data.check} now={now} />}
    {data.results.length > 0 && <ul className="dup-pairs" aria-label={label('Duplicates results list')}>{data.results.map(result => <PairRow key={result.rank} pair={result} />)}</ul>}
    {first && !data.results.length && <p className="web-muted">{label(filtered ? 'Duplicates no results label' : 'Duplicates no results')}</p>}
    {data.next && more && <Button variant="outline" className="notes-more" onClick={() => more(data.next!)}>{label('Duplicates more')}</Button>}
  </>;
}

/** One page of the latest check; its first page polls so a running check moves. */
function CheckPage({ workspace, labelFilter, cursor, more, now }: { workspace: string; labelFilter: string | null; cursor: string | null; more: ((cursor: string) => void) | undefined; now: number }) {
  const read = useRead(['memory-duplicate-check', workspace, labelFilter, cursor].join(':'),
    signal => client.get('memoryDuplicateCheck', { query: { workspace, label: labelFilter, after: cursor }, signal }), undefined, cursor === null ? CHECK_POLL_MS : undefined);
  return <ReadState read={read} pending={<Loading />}>
    {({ data, observations }) => <CheckPageBody data={data} code={observations[0]?.issue?.code} first={cursor === null} more={more} now={now} filtered={labelFilter !== null} />}
  </ReadState>;
}

/**
 * Semantic candidates and the latest check by meaning with a local selector for candidates; folds to its header, which keeps
 * the corpus and the number of candidates found.
 */
function SemanticPanel({ workspace, now }: { workspace: string; now: number }) {
  const [corpus, setCorpus] = useState<DuplicateCorpus>('code');
  const { label, n } = useWebText();
  const [section, setSection] = useState<'candidates' | 'check'>('candidates');
  const [labelFilter, setLabelFilter] = useState<string | null>(null);
  const first = useCandidatesRead(workspace, corpus, null);
  const found = first.value?.data?.support === 'ok' ? first.value.data.found : null;
  return <CollapsiblePanel title={label('Duplicates semantic')} className="dup-semantic" extra={section === 'candidates' && <>
    <Tone tone="neutral">{label('Duplicates corpus ' + corpus)}</Tone>
    {found !== null && <Tone tone="neutral">{label('Duplicates candidates count').replace('{count}', n(found))}</Tone>}
  </>}>
    <div className="web-panel-body">
      <p className="web-muted">{label('Duplicates semantic lead')}</p>
      <SegmentedFilter label={label('Duplicates semantic views')} value={section}
        options={[['candidates', label('Duplicates candidates')], ['check', label('Duplicates last check')]]} onChange={value => setSection(value === 'check' ? 'check' : 'candidates')} />
      {section === 'candidates' && <SegmentedFilter label={label('Duplicates corpus')} value={corpus}
        options={DUPLICATE_CORPORA.map((name): [string, string] => [name, label('Duplicates corpus ' + name)])}
        onChange={value => setCorpus(value === 'docs' ? 'docs' : 'code')} />}
      {section === 'candidates'
        ? <Pages key={workspace + corpus} render={(cursor, more) => cursor === null
          ? <CandidatesPage read={first} cursor={null} more={more} />
          : <MoreCandidates workspace={workspace} corpus={corpus} cursor={cursor} more={more} />} />
        : <>
          <SegmentedFilter label={label('Duplicates label filter')} value={labelFilter ?? ''}
            options={[['', label('Duplicates label all')], ...DUPLICATE_LABELS.map((name): [string, string] => [name, label('Duplicates label ' + name)])]} onChange={value => setLabelFilter(value || null)} />
          <Pages key={workspace + (labelFilter ?? '')} render={(cursor, more) => <CheckPage workspace={workspace} labelFilter={labelFilter} cursor={cursor} more={more} now={now} />} />
        </>}
    </div>
  </CollapsiblePanel>;
}

/** The summary read and everything that depends on it; only candidate browsing needs a corpus selection. */
export function DuplicatesBody({ data, code, workspace, now }: { data: MemoryDuplicates | null; code: string | undefined; workspace: string; now: number }) {
  const [mode, setMode] = useState<DuplicateMode>('exact');
  const [cross, setCross] = useState(false);
  if (!data || data.support === 'unsupported') {
    const key = duplicatesNoticeKey(data?.support, code);
    return <EmptyState title={key} description={key + ' description'} />;
  }
  if (!data.summary) return <>
    <DuplicateCheckCard workspace={workspace} />
    <EmptyState title="Duplicates not computed" description="Duplicates not computed description" />
    <SemanticPanel workspace={workspace} now={now} />
  </>;
  return <>
    <DuplicateCheckCard workspace={workspace} />
    <SummaryPanel data={data} mode={mode} select={setMode} now={now} />
    <GroupsPanel workspace={workspace} mode={mode} cross={cross} setCross={setCross} count={(cross ? data.summary.crossRepo : data.summary.total)[mode]} />
    <SemanticPanel workspace={workspace} now={now} />
  </>;
}

/** The duplicates of one workspace; the parent keys it by workspace name so every workspace starts from the exact mode. */
export function DuplicatesView({ workspace, now }: { workspace: string; now: number }) {
  const read = useRead('memory-duplicates:' + workspace, signal => client.get('memoryDuplicates', { query: { workspace, history: DUPLICATE_HISTORY.default }, signal }), undefined, SUMMARY_POLL_MS);
  return <div className="dup-view">
    <ReadState read={read} pending={<Loading />}>
      {({ data, observations }) => <DuplicatesBody data={data} code={observations[0]?.issue?.code} workspace={workspace} now={now} />}
    </ReadState>
  </div>;
}
