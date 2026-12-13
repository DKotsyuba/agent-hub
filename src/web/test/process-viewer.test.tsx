/** Versioned process data, safe tail rendering and visibility polling contracts. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { runProcessOutput, runProcesses } from '../../../packages/domain/src/processes';
import fixtures from '../../../packages/client/fixtures/run-processes-v1.json';
import { pollProcess, PROCESS_LIST_MS, PROCESS_TAIL_MS, type ProcessRead } from '../process-poll';

Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { ProcessOutputText } = await import('../ProcessViewer');

test('Run snapshots preserve partial coverage and distinguish reused PIDs by process incarnation', () => {
  const snapshot = runProcesses(fixtures.snapshot);
  assert.deepEqual(snapshot.coverage, { complete: false, truncated: false, reasons: ['account_observation_partial'] });
  assert.equal(snapshot.items[0].pid, snapshot.items[1].pid);
  assert.notEqual(snapshot.items[0].process_id, snapshot.items[1].process_id);
  assert.equal(snapshot.items[1].exit?.code, 7);
  assert.throws(() => runProcesses({ ...snapshot, items: [snapshot.items[0], snapshot.items[0]] }), /distinct process/);
  assert.throws(() => runProcesses({ ...snapshot, items: Array(65).fill(snapshot.items[0]) }), /64 process rows/);
});

test('Run output is bounded and renders HTML and ANSI as inert plain text', () => {
  const tail = runProcessOutput(fixtures.tail);
  assert.equal(tail.truncated, true);
  const html = renderToStaticMarkup(<ProcessOutputText value={tail.text! + '\x1b]8;;https://example.test\x07label\x1b]8;;\x07'} label="Process output" />);
  assert.match(html, /&lt;svg onload=alert\(1\)&gt;/);
  assert.match(html, /fixture output ✓/);
  assert.doesNotMatch(html, /<svg|\x1b|\[31m|https:\/\/example.test/);
  assert.throws(() => runProcessOutput({ ...tail, text: '✓'.repeat(5462) }), /bounded process output/);
  assert.throws(() => runProcessOutput({ ...tail, availability: 'unavailable', reason: 'source_missing' }), /consistent availability/);
});

test('switching a visible tab or agent aborts the old fetch and drops a late response', async () => {
  const accepted: string[] = [];
  let signal: AbortSignal | undefined;
  let resolve!: (value: ProcessRead<string>) => void;
  const cancel = pollProcess<string>(input => {
    signal = input;
    return new Promise(next => { resolve = next; });
  }, PROCESS_LIST_MS, () => accepted.push('old'));
  cancel();
  assert.equal(signal?.aborted, true);
  const stop = pollProcess<string>(async () => ({ value: 'new' }), PROCESS_LIST_MS, value => {
    if ('value' in value) accepted.push(value.value);
  });
  resolve({ value: 'obsolete' });
  await Promise.resolve();
  await Promise.resolve();
  stop();
  assert.deepEqual(accepted, ['new']);
});

test('polling starts immediately, spaces completed reads, and backs off independently per resource', async () => {
  const originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout;
  const timers = new Map<number, { run: () => void; delay: number }>();
  let id = 0;
  globalThis.setTimeout = ((run: () => void, delay: number) => {
    timers.set(++id, { run, delay });
    return id;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((timer: number) => { timers.delete(timer); }) as typeof clearTimeout;
  const stops: (() => void)[] = [];
  let attempts = 0;
  try {
    stops.push(pollProcess(async () => ++attempts === 1 ? { error: 'unavailable' } : { value: true }, PROCESS_LIST_MS, () => {}));
    stops.push(pollProcess(async () => ({ value: true }), PROCESS_TAIL_MS, () => {}));
    assert.equal(timers.size, 0);
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual([...timers.values()].map(item => item.delay), [10_000, 2_000]);
    const [listId, listTimer] = [...timers][0];
    timers.delete(listId);
    listTimer.run();
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual([...timers.values()].map(item => item.delay), [2_000, 5_000]);
  } finally {
    stops.forEach(stop => stop());
    globalThis.setTimeout = originalSet;
    globalThis.clearTimeout = originalClear;
  }
  assert.equal(timers.size, 0);
});
