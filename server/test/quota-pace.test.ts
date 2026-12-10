/** Quota pace acceptance: the pace view only adds to the Quota and Overview pages, and nothing about it degrades them. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { API_RESPONSES, event, type ApiResponse, type HubEvent, type Topic } from '@agent-hub/domain';
import { paceAt, paceResult } from '../../terminal/test/quota-pace-fixture.ts';
import { createDemoClient } from '../../terminal/src/demo.ts';
import { Events } from '../src/events.ts';
import { createHttp } from '../src/http.ts';
import type { NativeResponse, ObservationClient, ObserverResource } from '../src/observer.ts';
import { shareReads, type SharedReads } from '../src/reads.ts';

const mount = '/api/v1';
/** A copy of the producer's documented pace view, evaluated at a known instant of the test clock. */
const paceCopy = paceAt;

/** The seven-day window of the second Claude account: a burn priority in the fixture, a reliable run-out when edited. */
function lowWeekly(view: Record<string, any>) {
  return view.accounts.find((account: Record<string, any>) => account.account === 'acct-claude-low').windows
    .find((window: Record<string, any>) => window.window === 'seven_day');
}

/** Wraps a fake payload in the native protocol. */
function envelope(resource: ObserverResource, data: unknown, outcome: NativeResponse['outcome'] = 'ok', code = 'synthetic'): NativeResponse {
  return { schema_version: 1, source: 'quota', resource, observed_at_ms: Date.now(), data, outcome,
    error: ['ok', 'partial'].includes(outcome) ? null : { code, message: 'private fixture details' } };
}

/** Serves the demo dataset, a configurable pace read and a snapshot whose primary window runs out in an hour. */
function producer(pace: () => NativeResponse, deficit = true): ObservationClient & { reads: Map<string, number> } {
  const demo = createDemoClient(), start = Math.floor(Date.now() / 1000);
  const reads = new Map<string, number>();
  return {
    reads,
    close: () => demo.close(),
    async read(resource, params = {}, signal) {
      reads.set(resource, (reads.get(resource) ?? 0) + 1);
      if (resource === 'quota.pace') return pace();
      const result = await demo.read(resource, params, signal);
      if (resource === 'quota.snapshot' && deficit) {
        const account = (result.data as Record<string, any>).accounts[0];
        account.windows = [{ ...account.windows[0], valid_until: start + 900, last_remaining_percent: 32, last_reset_at: start + 7200,
          forecast: { known: true, risk: 'high' }, evaluation: { risk: 'high', burn_percent_per_hour: 32 } }];
      }
      return result;
    },
  };
}

/** Creates an isolated HTTP handler without touching a live producer. */
function handler(client: ObservationClient) {
  return createHttp(client, { localHost: 'localhost', publicOrigin: 'https://hub.example', release: 'test', webRoot: '/does-not-exist' });
}

/** Decodes one successful response from the actual route. */
async function get<K extends 'quota' | 'overview'>(http: ReturnType<typeof handler>, route: K, path: string) {
  const response = await http.fetch(new Request('http://localhost' + mount + path, { headers: { Host: 'localhost' } }));
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return API_RESPONSES[route](body) as ApiResponse<K>;
}

/** Collects source-failure log lines while it is installed. */
function logTap() {
  const lines: string[] = [], original = console.error;
  console.error = (...args: unknown[]) => { lines.push(String(args[0])); };
  return { lines, restore: () => { console.error = original; } };
}

/** One event stream over the real shared-read layer. `frames` parses what arrives until `until` holds or the time budget
 * is spent; an outstanding read is kept across calls, so nothing that arrives while nobody waits is lost. */
function stream(native: ObservationClient, topic: Topic, wrap: (reads: SharedReads) => SharedReads = reads => reads) {
  const client = wrap(shareReads(native)), events = new Events(client), controller = new AbortController();
  const reader = events.open([topic], 1, controller.signal).body!.getReader(), decoder = new TextDecoder();
  let buffer = '', pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
  const frames = async (until: (values: HubEvent[]) => boolean, budgetMs: number): Promise<HubEvent[]> => {
    const values: HubEvent[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const budget = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), budgetMs); });
    try {
      while (!until(values)) {
        pending ??= reader.read();
        const chunk = await Promise.race([pending, budget]);
        if (chunk === null) break;
        pending = null;
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          values.push(event(JSON.parse(frame.split('\ndata: ')[1]!)));
        }
      }
    } finally { clearTimeout(timer); }
    return values;
  };
  return { client, frames, close: () => { controller.abort(); events.close(); } };
}

test('HTTP Quota carries the pace view beside the snapshot, named as its own source observation', async () => {
  // Agent Quota 0.4.7 names the burn window a steady binding holds; the reference crosses the API as published.
  const http = handler(producer(() => envelope('quota.pace', paceCopy(Math.floor(Date.now() / 1000), view => {
    view.accounts[0].bindings[0].suppressed_burn_window = { lane: 'primary', source: 'fixture-source', window: 'five_hour' };
  }))));
  try {
    const quota = (await get(http, 'quota', '/quota')).data;
    assert.equal(quota.snapshot?.accounts.length, 2);
    const evaluatedAtMs = quota.pace!.evaluatedAtMs;
    assert.equal(evaluatedAtMs % 1000, 0);
    // Clocks cross the API in milliseconds; every other figure stays exactly as the producer published it.
    const weekly = quota.pace!.accounts.find(account => account.account === 'acct-claude')!.windows.find(window => window.window === 'seven_day')!;
    assert.deepEqual({ state: weekly.paceState, remaining: weekly.remaining, surplus: weekly.surplus, projected: weekly.projectedLeft,
      resetAtMs: weekly.resetAtMs! - evaluatedAtMs, observedAtMs: weekly.observedAtMs! - evaluatedAtMs },
      { state: 'burn', remaining: 13, surplus: 7.643, projected: 10.3, resetAtMs: 32_400_000, observedAtMs: -60_000 });
    // A binding that names the burn window it holds carries the reference; one that names none carries null.
    assert.deepEqual(quota.pace!.accounts.find(account => account.account === 'acct-claude')!.bindings.map(binding => binding.suppressedBurnWindow),
      [{ lane: 'primary', source: 'fixture-source', window: 'five_hour' }, null]);
    assert.deepEqual(quota.pace!.order.map(provider => provider.provider), ['claude', 'glm', 'codex', 'opencode-go']);
    const observation = (await get(http, 'quota', '/quota')).observations.find(item => item.resource === 'quota.pace');
    assert.equal(observation?.outcome, 'ok');
    assert.equal(observation?.source, 'quota');
    assert.equal(observation?.producerAtMs, quota.pace?.evaluatedAtMs);
  } finally { await http.close(); }
});

test('a Quota without the pace read keeps today\'s page: no pace, no source fault, the legacy forecast', async () => {
  const tap = logTap();
  const http = handler(producer(() => envelope('quota.pace', null, 'incompatible', 'unsupported_method')));
  try {
    const quota = await get(http, 'quota', '/quota');
    assert.equal(quota.data.snapshot?.accounts.length, 2);
    assert.equal(quota.data.pace ?? null, null);
    assert.deepEqual(quota.observations.map(item => item.resource), ['quota.status', 'quota.snapshot']);
    const exhaustion = (await get(http, 'overview', '/overview')).data.quota?.exhaustion;
    assert.equal(exhaustion?.account, 'demo-account');
    assert.equal(exhaustion?.lane, 'primary');
  } finally { await http.close(); tap.restore(); }
  assert.deepEqual(tap.lines.filter(line => line.includes('quota.pace')), []);
});

test('an unknown pace schema is unavailable pace and an unreadable one is a shown source fault; neither fails the page', async () => {
  const start = Math.floor(Date.now() / 1000);
  for (const [outcome, code, data, fault] of [
    ['incompatible', 'quota_pace_schema', { ...paceResult, schema_version: 2 }, null],
    ['incompatible', 'quota_pace_policy', { ...paceResult, pace_policy_version: 3 }, null],
    ['incompatible', 'unsupported_method', null, null],
    ['invalid', 'quota_pace_shape', { schema_version: 1 }, 'invalid'],
    // The observer accepted this one, but a clock before the epoch is not a value a client could be given.
    ['ok', 'synthetic', { ...paceCopy(start), evaluated_at: -1 }, 'invalid_projection'],
  ] as const) {
    const tap = logTap();
    const http = handler(producer(() => envelope('quota.pace', data, outcome, code)));
    try {
      const quota = await get(http, 'quota', '/quota');
      assert.equal(quota.data.pace ?? null, null, code);
      assert.equal(quota.data.snapshot?.accounts.length, 2, code);
      const observation = quota.observations.find(item => item.resource === 'quota.pace');
      // An expected capability answer is not a source state; an unreadable view is, with the producer's own fault named.
      assert.equal(observation?.outcome ?? null, fault === null ? null : 'invalid', code);
      assert.equal(observation?.issue?.code ?? null, outcome === 'invalid' ? 'source_invalid' : null, code);
    } finally { await http.close(); tap.restore(); }
    const lines = tap.lines.filter(line => line.includes('quota.pace'));
    assert.deepEqual(lines.map(line => JSON.parse(line).errorClass), fault === null ? [] : [fault], code);
  }
});

test('Overview announces the run-out of a current pace view and falls back to the snapshot forecast for an older one', async () => {
  const start = Math.floor(Date.now() / 1000);
  let evaluatedAt = start;
  const http = handler(producer(() => envelope('quota.pace', paceCopy(evaluatedAt, view => {
    Object.assign(lowWeekly(view), { pace_state: 'conserve', reason_code: 'projected_runout', projection_status: 'reliable', decision_basis: 'projection',
      projected_left_pp: -4, runout_at: evaluatedAt + 5400 });
  }))));
  try {
    const pace = (await get(http, 'overview', '/overview')).data.quota?.exhaustion;
    assert.equal(pace?.account, 'acct-claude-low');
    assert.equal(pace?.provider, 'claude');
    assert.equal(pace?.window, 'seven_day');
    assert.equal(pace?.lane, lowWeekly(paceResult).lane);
    assert.equal(pace?.atMs, (start + 5400) * 1000);
    assert.equal(pace?.resetAtMs, (start + 14_400) * 1000);
    assert.equal(pace?.validUntilMs, (start + 900) * 1000);
    // Pace evaluated more than five minutes before its snapshot may contradict its balances.
    evaluatedAt = start - 400;
    const legacy = (await get(http, 'overview', '/overview')).data.quota?.exhaustion;
    assert.equal(legacy?.account, 'demo-account');
    assert.equal(legacy?.lane, 'primary');
    assert.ok(Math.abs(legacy!.atMs - (start + 3600) * 1000) < 2000);
    // A projection without a run-out clock, or one that lasts until the reset, announces nothing.
    evaluatedAt = start;
  } finally { await http.close(); }
});

test('events treat an unsupported pace read as absent: unlogged, unstated and never a failed poll', async () => {
  const native = producer(() => envelope('quota.pace', null, 'incompatible', 'unsupported_method'));
  const tap = logTap();
  const events = stream(native, 'quota');
  try {
    const first = await events.frames(values => values.some(value => value.type === 'changed'), 3000);
    assert.deepEqual(first.map(value => value.type), ['ready', 'source-state', 'source-state', 'changed']);
    // An unchanged page stays quiet through the next poll.
    const before = native.reads.get('quota.pace');
    await delay(1300);
    assert.ok((native.reads.get('quota.pace') ?? 0) > before!);
    assert.deepEqual(await events.frames(() => false, 50), []);
  } finally { events.close(); await events.client.close(); tap.restore(); }
  assert.deepEqual(tap.lines.filter(line => line.includes('quota.pace')), []);
});

test('a drifting pace view does not invalidate; a changed state does', async () => {
  let view = paceCopy(Math.floor(Date.now() / 1000));
  const native = producer(() => envelope('quota.pace', view));
  const events = stream(native, 'quota');
  const polls = async (count: number) => {
    const deadline = Date.now() + 4000;
    while ((native.reads.get('quota.pace') ?? 0) < count) {
      assert.ok(Date.now() < deadline, `poll ${count}`);
      await delay(20);
    }
    await delay(150);
  };
  try {
    await events.frames(values => values.some(value => value.type === 'changed'), 3000);
    // Every figure that follows the clock between two samples moves; nothing the page shows as a fact does.
    const windows = view.accounts.flatMap((account: Record<string, any>) => account.windows) as Record<string, any>[];
    for (const window of windows) {
      window.time_share += 0.01; window.even_remaining_percent -= 1; window.pace_ratio += 0.1; window.surplus_pp += 1;
      window.projected_left_pp += 1; window.base_score = window.base_score === null ? null : window.base_score + 0.1; window.valid_until += 900;
    }
    view.reevaluate_at += 300;
    await polls(2);
    assert.deepEqual(await events.frames(() => false, 50), []);
    view = paceCopy(Math.floor(Date.now() / 1000), copy => { Object.assign(copy.accounts[0].windows[1], { pace_state: 'steady', reason_code: 'on_pace' }); });
    const changed = await events.frames(values => values.filter(value => value.type === 'changed').length > 0, 3000);
    assert.deepEqual(changed.map(value => value.type), ['changed']);
  } finally { events.close(); await events.client.close(); }
});

test('an unreadable pace view is shown as a source fault once and never slows the probes the page depends on', async () => {
  // The observer reports the first as unreadable; the second only fails Hub's own decode of an accepted envelope.
  for (const [serve, logged] of [
    [() => envelope('quota.pace', null, 'invalid', 'quota_pace_shape'), 'invalid'],
    [() => envelope('quota.pace', { schema_version: 1 }), null],
  ] as const) {
    const native = producer(serve);
    let projections = 0;
    const events = stream(native, 'quota', reads => ({ ...reads, projectionFailure() { projections++; } }));
    const tap = logTap();
    try {
      const first = await events.frames(values => values.some(value => value.type === 'changed'), 3000);
      const pace = first.find(value => value.type === 'source-state' && value.observation.resource === 'quota.pace');
      assert.equal(pace?.type, 'source-state');
      assert.equal(pace?.type === 'source-state' ? pace.observation.outcome : null, 'invalid');
      assert.equal(pace?.type === 'source-state' ? pace.observation.issue?.code ?? null : null, logged ? 'source_invalid' : null);
      // Later polls keep the normal cadence, repeat neither the fault nor the invalidation, and stay out of the backoff.
      const deadline = Date.now() + 4000;
      while ((native.reads.get('quota.pace') ?? 0) < 3) { assert.ok(Date.now() < deadline, 'polls continue'); await delay(20); }
      await delay(100);
      assert.deepEqual(await events.frames(() => false, 50), []);
      assert.equal(projections, 0);
      const lines = tap.lines.filter(line => line.includes('quota.pace'));
      // A producer-reported fault is logged once, when its outcome changes; a decode that only Hub notices is not logged per poll.
      assert.deepEqual(lines.map(line => JSON.parse(line).errorClass), logged ? [logged] : []);
      if (logged) assert.match(lines[0]!, /"route":"events"/);
    } finally { events.close(); await events.client.close(); tap.restore(); }
  }
});

test('HTTP Quota carries probe failures in milliseconds on the snapshot and the status; an older Quota carries none', async () => {
  const failure = { source: 'claude-oauth-usage', code: 'credential_logged_out', since: 1796209200.5, updated_at: 1796212500, login_hint: 'run /login' };
  const demo = createDemoClient();
  const withFailures: ObservationClient = {
    close: () => demo.close(),
    async read(resource, params = {}, signal) {
      const result = await demo.read(resource, params, signal);
      if (resource === 'quota.snapshot') (result.data as Record<string, any>).accounts[0].probe_failures = [failure, { code: 7 }];
      if (resource === 'quota.status') (result.data as Record<string, any>).probe_failures = [{ ...failure, account: 'acct', provider: 'claude' }];
      return result;
    },
  };
  const http = handler(withFailures), plain = handler(createDemoClient());
  try {
    const quota = (await get(http, 'quota', '/quota')).data;
    assert.deepEqual(quota.snapshot!.accounts[0]!.probeFailures, [{ code: 'credential_logged_out', sinceMs: 1796209200500, source: 'claude-oauth-usage',
      updatedAtMs: 1796212500000, loginHint: 'run /login' }]);
    assert.ok(!('probeFailures' in quota.snapshot!.accounts[1]!));
    assert.deepEqual(quota.status!.probeFailures, [{ code: 'credential_logged_out', sinceMs: 1796209200500, source: 'claude-oauth-usage',
      updatedAtMs: 1796212500000, loginHint: 'run /login', account: 'acct', provider: 'claude' }]);
    const older = (await get(plain, 'quota', '/quota')).data;
    assert.ok(older.snapshot!.accounts.every(account => !('probeFailures' in account)));
    assert.ok(!('probeFailures' in older.status!));
  } finally { await http.close(); await plain.close(); }
});
