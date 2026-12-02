/** Shared owner process list and plain-text tail UI. */
import { useCallback, useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Choice } from '../components/hub-primitives';
import { Button } from '../components/ui/button';
import { useWebText } from './ui';
import type { ProcessRow, ProcessSnapshot, ProcessTail } from '../../packages/domain/src/processes';
import type { ProcessRead, Subscribe } from './process-poll';

/** Starts one subscription only while this panel is mounted and the page is visible. */
function useVisibleProcessRead<T>(subscribe: Subscribe<T>): ProcessRead<T> | null {
  const [result, setResult] = useState<ProcessRead<T> | null>(null);
  useEffect(() => {
    let stop: (() => void) | null = null;
    /** Invalidates callbacks immediately, including late transport completions. */
    function hide() { stop?.(); stop = null; }
    /** Reopens the selected resource only after the document is visible. */
    function show() {
      if (document.hidden) { hide(); return; }
      if (stop) return;
      let active = true;
      const dispose = subscribe(read => { if (active) setResult(read); });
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
  }, [subscribe]);
  return result;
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
  const { label, datetime, duration, n, size } = useWebText();
  return { l: label, datetime, duration, n, size };
}

/** Renders source text through React's text escaping without interpreting ANSI or markup. */
export function ProcessOutputText({ value, label }: { value: string; label: string }) {
  const plain = value
    .replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]|[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
  return <pre className="source-text process-output" tabIndex={0} role="region" aria-label={label}>{plain}</pre>;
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
  if (!read) return <p role="status">{l('Loading process output…')}</p>;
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
  if (!read) return <p role="status">{l('Loading processes…')}</p>;
  if ('error' in read) return <p role="status">{l(errorLabels[read.error])}</p>;
  const { boundary } = read.value;
  return <ProcessRows key={boundary} snapshot={read.value} tail={tail}
    selected={selection?.boundary === boundary ? selection.process : null}
    select={process => setSelection({ boundary, process })} />;
}

/** Renders list coverage and keeps focusable trigger identity stable across refreshes. */
function ProcessRows({ snapshot, tail, selected, select }: {
  snapshot: ProcessSnapshot; tail: TailSubscribe; selected: string | null; select: (process: string | null) => void;
}) {
  const { l, datetime, duration, n, size } = useProcessText();
  const { coverage, items } = snapshot;
  const missing = '—';
  return <div className="process-panel">
    <p className="muted">{l(coverage.complete ? 'Observed process coverage is complete.' : 'Process coverage is partial.')}
      {coverage.truncated && <> {l('The process list is truncated.')}</>}
      {coverage.reasons.length > 0 && <> {coverage.reasons.map(reason => l(reasonLabels[reason] ?? 'Metrics unavailable')).join(' · ')}</>}
    </p>
    {items.length === 0 && <p>{l('No processes were observed.')}</p>}
    <ul className="process-list">{items.map(row => {
      const open = selected === row.process_id;
      const title = row.label || row.program || l('Unnamed process');
      const command = row.command_line !== title && row.command_line !== row.program ? row.command_line : null;
      const start = row.started_at_ms === null ? null : new Date(row.started_at_ms);
      const exit = row.exit;
      return <li key={row.process_id} className="process-row">
        <Button type="button" variant="ghost" className="process-trigger" aria-expanded={open} onClick={() => select(open ? null : row.process_id)}>
          <strong>{title}</strong><span>PID {row.pid}</span><ChevronDown aria-hidden="true" />
        </Button>
        {row.program && row.program !== title && <span>{row.program}</span>}
        {command && <code className="process-command">{command}</code>}
        <dl className="process-facts">
          <div><dt>{l('Attribution')}</dt><dd>{l(attributionLabels[row.attribution])}</dd></div>
          <div><dt>{l('Process state')}</dt><dd>{l(stateLabels[row.state])}</dd></div>
          <div><dt>{l('Process start')}</dt><dd>{start && Number.isFinite(start.getTime()) ? datetime(start.toISOString()) : missing}</dd></div>
          <div><dt>{l('Process elapsed')}</dt><dd>{row.elapsed_ms === null ? missing : duration(row.elapsed_ms)}</dd></div>
          <div><dt>CPU</dt><dd>{row.cpu_percent === null ? missing : n(row.cpu_percent) + '%'}</dd></div>
          <div><dt>RSS</dt><dd>{row.rss_bytes === null ? missing : size(row.rss_bytes)}</dd></div>
          {exit && <div><dt>{l('Exit outcome')}</dt><dd>{exit.code != null ? l('Exit code') + ' ' + exit.code : l(exit.kind === 'host_reboot' ? 'Host reboot' : 'Exit observed')}</dd></div>}
        </dl>
        {open && <Tail row={row} boundary={snapshot.boundary} subscribe={tail} />}
      </li>;
    })}</ul>
    {selected && !items.some(row => row.process_id === selected) && <p role="status">{l('The selected process is outside this observation window.')}</p>}
  </div>;
}
