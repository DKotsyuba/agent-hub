/** Server-loss detection and recovery polling of the web shell, driven by an injected probe and manual timers. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { HubHttpError } from '../client';
import { HEALTHY_POLL_MS, LOSS_CONFIRMATIONS, PROBE_TIMEOUT_MS, createHealthMonitor, healthProbe, isServerLoss, recoveryDelay } from '../connection';

/** A controllable clock and probe: timers fire only when the test says so. */
function rig(options: { hidden?: () => boolean } = {}) {
  const timers = new Map<number, { callback: () => void; ms: number }>();
  let next = 1;
  const probes: { resolve: (value: string) => void; reject: (error: unknown) => void; signal: AbortSignal }[] = [];
  const monitor = createHealthMonitor<string>({
    probe: signal => new Promise((resolve, reject) => { probes.push({ resolve, reject, signal }); }),
    set: (callback, ms) => { const id = next++; timers.set(id, { callback, ms }); return id; },
    clear: id => { timers.delete(id as number); },
    hidden: options.hidden ?? (() => false),
  });
  /** Settles the newest probe and lets the monitor react. */
  const settle = async (outcome: 'ok' | Error) => {
    const probe = probes.at(-1)!;
    if (outcome === 'ok') probe.resolve('ok'); else probe.reject(outcome);
    await new Promise(resolve => setTimeout(resolve, 0));
  };
  const fire = () => { const [id, timer] = [...timers][0]!; timers.delete(id); timer.callback(); };
  return { monitor, timers, probes, settle, fire };
}
const refused = () => new HubHttpError('network_unavailable', 0);

test('a refused connection and 502/503/504 are server loss, a running server answering 401/403/500 is not', () => {
  assert.equal(isServerLoss(refused()), true);
  for (const status of [502, 503, 504]) {
    assert.equal(isServerLoss(new HubHttpError('http_error', status)), true, 'plain-text gateway answer ' + status);
    assert.equal(isServerLoss(new HubHttpError('unavailable', status, true)), true, 'JSON gateway answer ' + status);
  }
  for (const status of [400, 401, 403, 404, 500]) assert.equal(isServerLoss(new HubHttpError('http_error', status)), false, String(status));
  assert.equal(isServerLoss(new Error('x')), false);
  assert.equal(isServerLoss(new DOMException('aborted', 'AbortError')), false);
});

test('recovery polling doubles from one second and is capped', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 20].map(recoveryDelay), [1000, 2000, 4000, 8000, 10_000, 10_000, 10_000]);
});

test('one failed probe is only suspected; the loss is confirmed by the second, and a success clears it', async () => {
  const { monitor, settle, timers } = rig();
  monitor.start();
  await settle(refused());
  assert.equal(monitor.getState().failures, 1);
  assert.equal(monitor.getState().failures >= LOSS_CONFIRMATIONS, false);
  assert.equal([...timers.values()][0]!.ms, 1000);
  monitor.check();
  await settle(refused());
  assert.equal(monitor.getState().failures, LOSS_CONFIRMATIONS);
  assert.equal([...timers.values()][0]!.ms, 2000);
  monitor.check();
  await settle('ok' as never);
  const state = monitor.getState();
  assert.deepEqual([state.failures, state.error, state.value, state.loading], [0, null, 'ok', false]);
  assert.equal([...timers.values()][0]!.ms, HEALTHY_POLL_MS);
});

test('a first probe still pending is loading, not a loss', async () => {
  const { monitor } = rig();
  monitor.start();
  const state = monitor.getState();
  assert.deepEqual([state.loading, state.checking, state.failures, state.error], [true, true, 0, null]);
});

test('probes never overlap: retry, online and refresh join the one in flight', async () => {
  const { monitor, probes, settle } = rig();
  monitor.start();
  const joined = [monitor.check(), monitor.check(), monitor.check()];
  assert.equal(probes.length, 1);
  await settle(refused());
  await Promise.all(joined);
  assert.equal(monitor.getState().failures, 1, 'one failure, not three');
  monitor.check();
  assert.equal(probes.length, 2);
});

test('exactly one timer is armed at any time, whatever the trigger', async () => {
  const { monitor, timers, settle } = rig();
  monitor.start();
  await settle(refused());
  assert.equal(timers.size, 1);
  monitor.check();
  assert.equal(timers.size, 0, 'a probe in flight has no timer');
  await settle(refused());
  assert.equal(timers.size, 1);
});

test('a timer tick probes; a hidden page postpones it', async () => {
  let hidden = true;
  const { monitor, timers, probes, settle, fire } = rig({ hidden: () => hidden });
  monitor.start();
  await settle(refused());
  fire();
  assert.equal(probes.length, 1, 'hidden: no probe');
  assert.equal(timers.size, 1, 'hidden: timer rearmed');
  hidden = false;
  fire();
  assert.equal(probes.length, 2);
});

test('answers of a running server are kept as codes and are not a loss', async () => {
  const { monitor, settle } = rig();
  monitor.start();
  await settle(new HubHttpError('forbidden', 403));
  assert.deepEqual([monitor.getState().error, monitor.getState().failures], ['forbidden', 0]);
  monitor.check();
  await settle(new HubHttpError('http_error', 401));
  assert.deepEqual([monitor.getState().error, monitor.getState().failures], ['invalid_projection', 0]);
});

test('a plain-text 503 from health is confirmed as loss by the second probe', async () => {
  const { monitor, settle } = rig();
  monitor.start();
  await settle(new HubHttpError('http_error', 503));
  monitor.check();
  await settle(new HubHttpError('http_error', 503));
  assert.equal(monitor.getState().failures >= LOSS_CONFIRMATIONS, true);
});

test('stop aborts the probe in flight and a restarted monitor is not clobbered by it', async () => {
  const { monitor, probes } = rig();
  monitor.start();
  const first = probes[0]!;
  monitor.stop();
  assert.equal(first.signal.aborted, true);
  monitor.start();
  assert.equal(probes.length, 2);
  first.reject(refused());
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(monitor.getState().failures, 0, 'the aborted probe reports nothing');
  assert.equal(monitor.getState().checking, true, 'the new probe is still the one in flight');
  monitor.check();
  assert.equal(probes.length, 2, 'and is still joined');
});

test('a silent server becomes network_unavailable after the probe limit, an aborted read stays an abort', async () => {
  const slow = healthProbe((signal: AbortSignal) => new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))));
  const original = AbortSignal.timeout;
  AbortSignal.timeout = ((ms: number) => { assert.equal(ms, PROBE_TIMEOUT_MS); return original.call(AbortSignal, 5); }) as typeof AbortSignal.timeout;
  try {
    await assert.rejects(slow(new AbortController().signal), (error: unknown) => isServerLoss(error));
    const controller = new AbortController();
    const pending = slow(controller.signal);
    controller.abort();
    await assert.rejects(pending, (error: unknown) => !isServerLoss(error));
  } finally { AbortSignal.timeout = original; }
});
