/** Shared owner process list and plain-text tail UI. */
import { InfoDialog, InfoSection } from './ui';
import { Loading } from './loading';
import { EmptyState } from './empty';
import { useCallback, useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Choice } from '../components/hub-primitives';
import { Button } from '../components/ui/button';
import { useWebText } from './ui';
import { formatCpu } from './format';
import { ariaSort, sortRows, usePersistedSort, type SortValue } from './sort';
import { SortButton } from './tables';
import type { ProcessRow, ProcessSnapshot, ProcessTail } from '../../packages/domain/src/processes';
import type { ProcessRead, Subscribe } from './process-poll';

/** Subscribes while mounted and visible, hiding previous results immediately when the resource scope changes. */
export function useVisibleProcessRead<T>(subscribe: Subscribe<T>, scope?: string): ProcessRead<T> | null {
  const [result, setResult] = useState<{ scope: string | undefined; read: ProcessRead<T> } | null>(null);
  useEffect(() => {
    let stop: (() => void) | null = null;
    /** Invalidates callbacks immediately, including late transport completions. */
    function hide() { stop?.(); stop = null; }
    /** Reopens the selected resource only after the document is visible. */
    function show() {
      if (document.hidden) { hide(); return; }
      if (stop) return;
      let active = true;
      const dispose = subscribe(read => { if (active) setResult({ scope, read }); });
      stop = () => { active = false; dispose(); };
    }
    show();
    document.addEventListener('visibilitychange', show);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    return () => {
      hide();
      document.removeEventListener('visibilitychange', show);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
    };
  }, [subscribe, scope]);
  return result && result.scope === scope ? result.read : null;
}

const stateLabels = {
  running: 'Running', sleeping: 'Sleeping', stopped: 'Stopped', zombie: 'Zombie', exited: 'Exited', unknown: 'Unknown state',
} as const;
const attributionLabels = {
  harness: 'Harness', descendant: 'Descendant', cgroup: 'Control group', watch: 'Explicit watch',
} as const;
const sourceLabels = {
  watch_log: 'Watch log', stdout: 'Standard output', stderr: 'Standard error',
  claude_task: 'Claude task output', codex_unified_exec: 'Codex command output',
} as const;
const errorLabels = {
  unsupported: 'Process observation is unsupported or disabled.', denied: 'Process observation access denied.',
  stale: 'The selected execution changed. Process data is unavailable.', unavailable: 'Could not refresh process observation.',
} as const;
const reasonLabels: Record<string, string> = {
  enumeration_partial: 'Partial process enumeration',
  account_observation_partial: 'Limited access to the execution account',
  observation_budget: 'Observation budget reached',
  ambiguous_attribution: 'Ambiguous process ownership',
  watch_observation_unavailable: 'Watch observation unavailable',
  metrics_unavailable: 'Metrics unavailable',
  clock_changed: 'Source clock changed',
  prior_identity_unconfirmed: 'Prior process identity unconfirmed',
};

/** Binds fixed process labels to the current interface locale. */
function useProcessText() {
  const { label, datetime, duration, n, size, tag } = useWebText();
  return { l: label, datetime, duration, n, size, tag };
}

/** Renders source text through React's text escaping without interpreting ANSI or markup. */
export function ProcessOutputText({ value, label }: { value: string; label: string }) {
  const plain = value
    .replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]|[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
  return <pre className="source-text process-output" role="region" aria-label={label}>{plain}</pre>;
}

/** Owns source and line selection for one process incarnation and execution. */
function Tail({ row, boundary, subscribe }: {
  row: ProcessRow; boundary: string; subscribe: TailSubscribe;
}) {
  const { l } = useProcessText();
  const [selected, setSelected] = useState('');
  const [lines, setLines] = useState(80);
  const sources = row.sources.filter(source => source.availability === 'available');
  const source = sources.find(item => item.source_id === selected) ?? sources[0];
  return <section className="process-tail">
    {source && <div className="process-tail-controls">
      {sources.length > 1 ? <div className="process-tail-field">
        <span aria-hidden="true">{l('Output source')}</span>
        <Choice label={l('Output source')} value={source.source_id}
          options={sources.map(item => [item.source_id, l(sourceLabels[item.kind])])} onChange={setSelected} />
      </div> : <span className="muted">{l(sourceLabels[source.kind])}</span>}
      <div className="process-tail-field">
        <span aria-hidden="true">{l('Tail lines')}</span>
        <Choice label={l('Tail lines')} value={String(lines)}
          options={['40', '80', '120', '200'].map(size => [size, size])} onChange={value => setLines(Number(value))} />
      </div>
    </div>}
    {source ? <Output key={source.source_id + ':' + lines} {...{ boundary, process: row.process_id, source: source.source_id, lines, subscribe }} />
      : <p className="muted">{l('No eligible output source.')}</p>}
  </section>;
}

/** Starts the independent tail stream for an exact process, source and line limit. */
function Output({ boundary, process, source, lines, subscribe }: {
  boundary: string; process: string; source: string; lines: number; subscribe: TailSubscribe;
}) {
  const { l } = useProcessText();
  const connect = useCallback<Subscribe<ProcessTail>>(accept =>
    subscribe(boundary, process, source, lines, accept), [boundary, process, source, lines, subscribe]);
  const read = useVisibleProcessRead(connect);
  if (!read) return <Loading count={2} />;
  if ('error' in read) return <p role="status">{l(errorLabels[read.error])}</p>;
  const tail = read.value;
  if (tail.availability !== 'available' || tail.text === null) return <p role="status">{l(tail.reason === 'file_output_disabled' ? 'Process output is disabled.' : 'Process output is unavailable.')}</p>;
  return <>{tail.truncated && <p className="muted">{l('Output tail is truncated.')}</p>}
    {tail.text ? <ProcessOutputText value={tail.text} label={l('Process output')} /> : <p>{l('Output is empty.')}</p>}</>;
}

/** Opens one exact process tail through the active transport. */
export type TailSubscribe = (
  boundary: string, process: string, source: string, lines: number,
  accept: (result: ProcessRead<ProcessTail>) => void,
) => () => void;

/** Shows the selected execution's bounded visible list and maintains its process selection. */
export function ProcessViewer({ list, tail }: {
  list: Subscribe<ProcessSnapshot>; tail: TailSubscribe;
}) {
  const { l } = useProcessText();
  const read = useVisibleProcessRead(list);
  const [selection, setSelection] = useState<{ boundary: string; process: string | null } | null>(null);
  if (!read) return <Loading />;
  if ('error' in read) return <p role="status">{l(errorLabels[read.error])}</p>;
  const { boundary } = read.value;
  return <ProcessRows key={boundary} snapshot={read.value} tail={tail}
    selected={selection?.boundary === boundary ? selection.process : null}
    select={process => setSelection({ boundary, process })} />;
}

/** Sortable columns of the process list: name, elapsed time, CPU and memory; the largest memory comes first by default. */
const PROCESS_SORT = { keys: ['process', 'time', 'cpu', 'memory'], first: { time: 'desc', cpu: 'desc', memory: 'desc' }, fallback: { key: 'memory', dir: 'desc' } } as const;
/** Value of each sortable column; an unobserved metric sorts last. */
const processAccessors: Record<(typeof PROCESS_SORT.keys)[number], (row: ProcessRow) => SortValue> = {
  process: row => row.program || row.label || '', time: row => row.elapsed_ms, cpu: row => row.cpu_percent, memory: row => row.rss_bytes,
};

/** Renders list coverage and keeps focusable trigger identity stable across refreshes. */
export function ProcessRows({ snapshot, tail, selected, select }: {
  snapshot: ProcessSnapshot; tail: TailSubscribe; selected: string | null; select: (process: string | null) => void;
}) {
  const { l, datetime, duration, size, tag } = useProcessText();
  const [sort, onSort] = usePersistedSort('session-processes', PROCESS_SORT.fallback, PROCESS_SORT.keys, PROCESS_SORT.first);
  const { coverage } = snapshot;
  const items = sortRows(snapshot.items, sort, processAccessors, tag);
  const missing = '—';
  const reasons = coverage.reasons.map(reason => l(reasonLabels[reason] ?? 'Metrics unavailable')).join(' · ');
  return <div className="process-panel">
    <p className="process-coverage" title={reasons || undefined}>
      {l(coverage.complete ? 'Process coverage complete' : 'Partial process coverage')}
      {coverage.truncated && <> · {l('Process list truncated')}</>}
    </p>
    {items.length === 0 ? <EmptyState title="No processes were observed." /> : <div className="process-table" role="table" aria-label={l('System processes')}>
      <div className="process-columns" role="row">
        {([['process', 'Process column'], ['time', 'Process time column'], ['cpu', 'CPU column'], ['memory', 'Process memory column']] as const).map(([key, name]) =>
          <span key={key} role="columnheader" aria-sort={ariaSort(sort, key)}>
            <SortButton direction={ariaSort(sort, key)} onClick={() => onSort(key)}>{l(name)}</SortButton>
          </span>)}
      </div>
      <ul className="process-list" role="rowgroup">{items.map(row => {
        const open = selected === row.process_id;
        const title = row.program || row.label || l('Unnamed process');
        const command = row.command_line !== title ? row.command_line : null;
        const start = row.started_at_ms === null ? null : new Date(row.started_at_ms);
        const state = l(stateLabels[row.state]);
        const elapsed = row.elapsed_ms === null ? missing : duration(row.elapsed_ms);
        const cpu = formatCpu(row.cpu_percent, tag);
        const memory = row.rss_bytes === null ? missing : row.rss_bytes >= 1_073_741_824
          ? new Intl.NumberFormat(tag, { maximumFractionDigits: 1 }).format(row.rss_bytes / 1_073_741_824) + ' ' + l('GiB') : size(row.rss_bytes);
        const exit = row.exit?.code != null ? l('Process exit code short') + ' ' + row.exit.code
          : row.exit?.kind === 'host_reboot' ? l('Host reboot') : null;
        const summary = row.state === 'exited' ? [state, exit].filter(Boolean).join(', ')
          : [elapsed, 'CPU ' + cpu, memory].join(' · ');
        return <li key={row.process_id} className="process-row" role="row">
          <div className="process-heading" role="cell">
          <Button type="button" variant="ghost" className="process-trigger" aria-expanded={open} onClick={() => select(open ? null : row.process_id)}>
            <span className="process-identity">
              <span className="process-state-dot" data-state={row.state} title={state} aria-hidden="true" />
              {row.state !== 'exited' && <span className="sr-only">{state}</span>}
              <strong title={title}>{title}</strong>
              {command && <code className="process-command" title={command}>{command}</code>}
            </span>
            <span className="process-metric"><span className="sr-only">{l('Process time column')} </span>{elapsed}</span>
            <span className="process-metric"><span className="sr-only">CPU </span>{cpu}</span>
            <span className="process-metric"><span className="sr-only">{l('Process memory column')} </span>{memory}</span>
            <span className="process-metric">{row.state === 'exited' && <><span className="sr-only">{state} </span>{exit}</>}</span>
            <ChevronDown className="process-chevron" aria-hidden="true" />
            <span className="process-mobile-summary">{summary}</span>
          </Button>
            <InfoDialog title={title}><InfoSection title="Technical evidence">
            <dl className="process-details">
              {row.label && row.label !== title && <div><dt>{l('Process column')} </dt><dd>{row.label}</dd></div>}
              <div><dt>{l('Attribution')} </dt><dd>{l(attributionLabels[row.attribution])}</dd></div>
              <div><dt>{l('Process start')} </dt><dd>{start && Number.isFinite(start.getTime()) ? datetime(start.toISOString()) : missing}</dd></div>
              <div><dt>PID </dt><dd>{row.pid}</dd></div>
            </dl>
            {row.command_line && <code className="process-command-full">{row.command_line}</code>}
            </InfoSection></InfoDialog>
          </div>
          {open && <div className="process-expanded" role="cell">
            <Tail row={row} boundary={snapshot.boundary} subscribe={tail} />
          </div>}
        </li>;
      })}</ul>
    </div>}
    {selected && !items.some(row => row.process_id === selected) && <p role="status">{l('The selected process is outside this observation window.')}</p>}
  </div>;
}
