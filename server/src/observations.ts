/** Independent Quota, Bridge and Overview projections. */
import { quotaPace as decodeQuotaPace, type Observation, type Overview, type Quota } from '@agent-hub/domain';
import { activeStatus, bridgeData, heldRow, integer, pendingCount, scanDeliveriesNewestFirst, text, usable } from '../../src/live/protocol.ts';
import { quotaSnapshot, quotaStatus } from '../../terminal/src/quota.ts';
import { paceDto, type ProbeFailure, paceForSnapshot, paceRunOut, projectQuotaPace, projectQuotaSnapshot, quotaPace, quotaWindowForecast } from '../../packages/view-model/src/index.ts';
import { digest, type Position } from './cursor.ts';
import { HubError } from './errors.ts';
import { coverage, inPeriod, ms, noPage, observed, records, requireData, type Input, type ReadContext } from './projection.ts';
import { runInventory } from './run.ts';

/** Converts wire failures (seconds) to the Hub DTO (milliseconds); an absent optional field stays absent. */
function failuresDto(failures: readonly ProbeFailure[]) {
  return failures.map(({ code, since, source, updatedAt, loginHint }) => ({ code, sinceMs: ms(since)!,
    ...(source ? { source } : {}), ...(updatedAt === null ? {} : { updatedAtMs: ms(updatedAt)! }), ...(loginHint ? { loginHint } : {}) }));
}

/** Builds a Quota snapshot while preserving nullable values and producer-specific clocks. */
function snapshot(value: unknown): NonNullable<Quota['snapshot']> {
  const parsed = quotaSnapshot(value);
  return {
    revision: parsed.revision, configRevision: parsed.configRevision, evaluatedAtMs: ms(parsed.evaluatedAt),
    coverage: { ...parsed.coverage, lastCollectionAtMs: ms(parsed.coverage.lastCollectionAt) },
    accounts: parsed.accounts.map(account => ({
      account: account.account, advice: account.advice, resetCredits: account.resetCredits, creditBalance: account.creditBalance,
      ...(account.observeOnly ? { observeOnly: true } : {}),
      ...(account.identity ? { identity: account.identity } : {}),
      ...(account.label === undefined ? {} : { label: account.label }),
      ...(account.probeFailures?.length ? { probeFailures: failuresDto(account.probeFailures) } : {}),
      ...(account.plan == null ? {} : { plan: { priceUsd: account.plan.priceUsd, period: account.plan.period, setAtMs: ms(account.plan.setAt), revision: account.plan.revision } }),
      models: account.models.map(({ validity, resetAt, newestObservedAt, exhaustedUntil, ...model }) => ({
        ...model, validity: validity.kind === 'until' ? { kind: 'until', atMs: ms(validity.at)! } : validity,
        resetAtMs: ms(resetAt), newestObservedAtMs: ms(newestObservedAt), exhaustedUntilMs: ms(exhaustedUntil),
      })),
      windows: account.windows.map(({ observedAt, validUntil, lastResetAt, ...window }) => ({
        ...window, observedAtMs: ms(observedAt), validUntilMs: ms(validUntil), lastResetAtMs: ms(lastResetAt),
      })),
      latches: account.latches.map(({ observedAt, resetAt, ...latch }) => ({ ...latch, observedAtMs: ms(observedAt), resetAtMs: ms(resetAt) })),
    })),
  };
}

/** Selects the earliest window that will run out before reset: the producer's reliable projection when a current pace
 * view is available, otherwise the legacy balance forecast behind even pace. */
function earliestExhaustion(snapshot: NonNullable<Quota['snapshot']>, pace: Quota['pace'], now: number): NonNullable<Overview['quota']>['exhaustion'] {
  // The same rule the page applies: pace older than its snapshot yields to the snapshot's own forecast.
  if (paceForSnapshot(pace, snapshot)) {
    const runOut = paceRunOut(projectQuotaPace(pace!), now / 1000);
    if (!runOut) return undefined;
    return { account: runOut.account, ...(runOut.provider === null ? {} : { provider: runOut.provider }), window: runOut.window.window,
      lane: runOut.window.lane, atMs: Math.round(runOut.at * 1000), resetAtMs: Math.round(now + runOut.toReset * 1000), validUntilMs: ms(runOut.window.validUntil) };
  }
  let earliest: NonNullable<Overview['quota']>['exhaustion'];
  for (const account of projectQuotaSnapshot(snapshot).accounts) {
    // An observe-only subscription is the owner's own: Overview ranks and announces only the accounts agents use.
    if (account.observeOnly) continue;
    for (const window of account.windows) {
      const { stale, note, exhaust, resetAt } = quotaWindowForecast(window, now / 1000);
      if (stale || note.kind !== 'deficit' || exhaust.kind !== 'runs_out' || exhaust.seconds === null || resetAt === null) continue;
      const atMs = Math.round(now + exhaust.seconds * 1000);
      if (earliest && earliest.atMs <= atMs) continue;
      const provider = account.models.find(model => window.models.includes(model.model))?.provider
        ?? snapshot.coverage.sources.find(source => source.account === account.account)?.provider;
      earliest = { account: account.account, provider, window: window.window, lane: window.lane, atMs,
        resetAtMs: ms(resetAt)!, validUntilMs: ms(window.validUntil) };
    }
  }
  return earliest;
}

/** Reads status, snapshot and pace independently and keeps a useful sibling after a failure. Pace only adds: a
 * service without the read, an unknown policy or an unreadable view leaves it null and the legacy forecast. */
export async function quota(ctx: ReadContext) {
  const [statusRead, snapshotRead, paceRead] = await Promise.all([ctx.read('quota.status'), ctx.read('quota.snapshot'),
    // A failed pace read never fails the page: the legacy forecast is shown instead.
    ctx.read('quota.pace').catch(() => null)]);
  const observations = [observed(statusRead), observed(snapshotRead)];
  let status: Quota['status'] = null, data: Quota['snapshot'] = null, pace: Quota['pace'] = null;
  if (usable(statusRead)) {
    try {
      const { startedAt, lastCollectionAt, external, probeFailures, ...parsed } = ctx.project(statusRead, quotaStatus);
      status = { ...parsed, ...(probeFailures?.length ? { probeFailures: probeFailures.map(({ account, provider, ...failure }) => ({
        ...failuresDto([failure])[0]!, account, ...(provider ? { provider } : {}) })) } : {}), startedAtMs: ms(startedAt), lastCollectionAtMs: ms(lastCollectionAt),
        external: external.map(({ acceptedAt, ...row }) => ({ ...row, acceptedAtMs: ms(acceptedAt) })) };
      observations[0].producerAtMs = status.lastCollectionAtMs;
    } catch { observations[0].outcome = 'invalid'; }
  }
  if (usable(snapshotRead)) {
    try {
      data = ctx.project(snapshotRead, snapshot);
      observations[1] = observed(snapshotRead, data.evaluatedAtMs, coverage('source_snapshot', data.coverage.state === 'complete', 'snapshot'));
    } catch { observations[1].outcome = 'invalid'; }
  }
  // An older service answers `unsupported_method`, which is an expected incompatible read and never a page failure.
  if (paceRead && usable(paceRead)) {
    try {
      // The result is decoded again as the DTO clients receive, so a value they would reject never leaves the server.
      pace = ctx.project(paceRead, value => decodeQuotaPace(paceDto(quotaPace(value))));
      observations.push(observed(paceRead, pace.evaluatedAtMs, coverage('source_snapshot', pace.coverageState === 'complete', 'snapshot')));
    } catch { observations.push({ ...observed(paceRead), outcome: 'invalid' }); }
  }
  // A view the observer could not read is a source fault worth showing; an unsupported or unavailable one is not.
  else if (paceRead?.outcome === 'invalid') observations.push(observed(paceRead));
  if (!status && !data) {
    if (observations.some(value => value.outcome === 'invalid')) throw new HubError('invalid_projection');
    requireData(snapshotRead);
  }
  return { data: { status, snapshot: data, pace }, observations };
}

/** Reads a fixed Bridge watermark, validates ordering and caps filtered scans. */
async function bridgeScan(ctx: ReadContext, resource: 'bridge.incidents' | 'bridge.deliveries', from: number, through: number | null, limit: number, includeClosed = false, maxPages = 5) {
  const isIncident = resource === 'bridge.incidents';
  const field = isIncident ? 'incidents' : 'deliveries';
  const seq = isIncident ? 'incident_seq' : 'acceptance_seq';
  const items: Record<string, unknown>[] = [];
  let after = from, next: number | null = null;
  let observation: Observation | undefined;
  let scanPartial = false;
  for (let index = 0; index < maxPages; index++) {
    const envelope = await ctx.read(resource, { limit, after_seq: after, ...(through === null ? {} : { through_seq: through }),
      ...(isIncident ? { include_closed: includeClosed } : {}) });
    const page = ctx.project(envelope, value => bridgeData(value, isIncident ? 'incident_page' : 'delivery_page'));
    const upper = integer(page.through_seq);
    if (through !== null && through !== upper) throw new HubError('stale_boundary');
    through = upper;
    scanPartial ||= envelope.outcome !== 'ok' || page.scan_partial === true;
    observation ??= observed(envelope);
    let last = after;
    for (const row of records(page[field])) {
      const position = integer(row[seq]);
      if (position <= last || position > upper) throw new HubError('invalid_projection');
      last = position;
      items.push({ ...row, receiptAtMs: envelope.observed_at_ms });
    }
    next = page.next_after_seq === null ? null : integer(page.next_after_seq);
    if (next === null) break;
    if (next !== last || next <= after || next >= upper) throw new HubError('invalid_projection');
    after = next;
  }
  const complete = next === null && !scanPartial;
  const scope = coverage('retained', complete, 'snapshot');
  return { items, next, through: through!, observation: { ...observation!, coverage: scope, outcome: !complete && observation?.outcome === 'ok' ? 'partial' as const : observation!.outcome } };
}

/** Filters within the fixed incident journal and uses producer positions for continuation. */
export async function incidents(ctx: ReadContext, query: Input<'incidents'>, position: Position | null) {
  const at = Number(position?.at ?? 0);
  const result = await bridgeScan(ctx, 'bridge.incidents', at, position?.through === undefined ? null : Number(position.through),
    Math.min(query.limit, 100), query.includeClosed, 1);
  const items = result.items.filter(item => inPeriod(query, item.created_ms == null ? null : integer(item.created_ms))).map(item => ({
    id: 'incident-' + integer(item.incident_seq), publisher: text(item.publisher), eventId: text(item.event_id), state: item.state,
    closed: ['closed', 'resolved', 'authorized', 'disposed'].includes(String(item.state)) ? true : item.state === 'open' ? false : null,
    createdAtMs: item.created_ms ?? null, updatedAtMs: item.updated_ms ?? null, detail: text(item.detail ?? item.reason),
  }));
  const next = result.next === null ? null : ctx.cursors.encode(query, { at: result.next, direction: 'newer', fence: null, through: String(result.through) });
  return { data: { items }, page: { ...noPage, next }, observations: [result.observation], capabilities: { bridgeIncidents: 'supported' } };
}

/**
 * Lists accepted-but-undelivered Bridge messages. The total comes from the observer overview `counts` (`pending`), so a new
 * hold is counted whatever the history size; the rows come from a newest-first windowed scan of `bridge.deliveries`
 * (`limit: 1` probe for `through_seq`, then `{ limit: 100, after_seq: upper - 100, through_seq: upper }` windows, five at most).
 * Age and thresholds are a client concern. An overview an older Bridge cannot answer leaves `pending` absent.
 */
export async function held(ctx: ReadContext) {
  let first: Observation | undefined, degraded = false;
  const [overviewRead, scanned] = await Promise.allSettled([
    ctx.read('bridge.overview'),
    scanDeliveriesNewestFirst(async (after, through, limit) => {
      const envelope = await ctx.read('bridge.deliveries', { limit, after_seq: after, ...(through === null ? {} : { through_seq: through }) });
      const page = ctx.project(envelope, value => bridgeData(value, 'delivery_page'));
      first ??= observed(envelope);
      degraded ||= envelope.outcome !== 'ok';
      return page;
    }),
  ]);
  if (scanned.status === 'rejected') throw scanned.reason instanceof Error && scanned.reason.message === 'bridge_window' ? new HubError('invalid_projection') : scanned.reason;
  const scan = scanned.value;
  if (!scan || !first) throw new HubError('invalid_projection');
  const complete = scan.reachedStart && !scan.partial && !degraded;
  const observation: Observation = { ...first, coverage: coverage('retained', complete, 'snapshot'),
    outcome: !complete && first.outcome === 'ok' ? 'partial' : first.outcome };
  const pending = overviewRead.status === 'fulfilled' && usable(overviewRead.value) ? pendingCount(overviewRead.value.data) : null;
  const items = scan.rows.flatMap(row => heldRow(row) ?? []);
  return { data: { items, complete, ...(pending === null ? {} : { pending }), oldestScannedAtMs: scan.oldestScannedAtMs }, observations: [observation] };
}

/** Classifies one failed producer without dropping useful sibling data. */
function failed(source: Observation['source'], error: unknown): Observation {
  const code = error instanceof HubError ? error.code : 'invalid_projection';
  const outcome = code === 'unsupported_capability' ? 'incompatible' : code === 'invalid_projection' ? 'invalid' : 'unavailable';
  return { source, outcome, observedAtMs: Date.now(), producerAtMs: null, issue: { code } };
}

/** Returns independent current and period metrics under bounded source scans. */
export async function overview(ctx: ReadContext, query: Input<'overview'>) {
  const [run, active, bridge, deliveries, incidents, quotaResult] = await Promise.allSettled([
    runInventory(ctx), runInventory(ctx, true), ctx.read('bridge.overview'), bridgeScan(ctx, 'bridge.deliveries', 0, null, 100),
    bridgeScan(ctx, 'bridge.incidents', 0, null, 100, true), quota(ctx),
  ]);
  const unknown = { kind: 'unknown', value: null } as const;
  const metric = (value: number, complete: boolean) => ({ kind: complete ? 'exact' as const : 'lower_bound' as const, value });
  const data: Overview = { from: query.from, to: query.to, run: null, bridge: null, quota: null };
  const observations: Observation[] = [];
  if (run.status === 'fulfilled' || active.status === 'fulfilled') {
    const history = run.status === 'fulfilled' ? run.value : null, current = active.status === 'fulfilled' ? active.value : null;
    const rows = history?.rows ?? [];
    const currentRows = current?.rows ?? rows.filter(item => activeStatus(item.status));
    const receipt = history?.observation.observedAtMs ?? 0;
    const bounded = query.from !== null || query.to !== null;
    const observedPeriod = !!history && (query.from === null || receipt >= query.from);
    const coversPeriod = !bounded || query.to === null || query.to > Date.now() || receipt >= query.to;
    /** Accepts only a reported clock within the selected period and observed by the receipt. */
    const counted = (clock: number | null) => !bounded || clock !== null && clock <= receipt && inPeriod(query, clock);
    const finished = rows.filter(item => !activeStatus(item.status));
    const inFinish = finished.filter(item => counted(item.finishedAtMs));
    const exact = history?.observation.coverage?.state === 'complete';
    const exactStarted = exact && coversPeriod && (!bounded || rows.every(item => item.createdAtMs !== null && item.createdAtMs <= receipt));
    const exactFinished = exact && coversPeriod && (!bounded || finished.every(item => item.finishedAtMs !== null && item.finishedAtMs <= receipt));
    data.run = {
      active: metric(currentRows.length, current ? current.observation.coverage?.state === 'complete' : exact), current: currentRows.slice(0, 50),
      started: observedPeriod ? metric(rows.filter(item => counted(item.createdAtMs)).length, exactStarted) : unknown,
      succeeded: observedPeriod ? metric(inFinish.filter(item => item.status === 'succeeded').length, exactFinished) : unknown,
      failed: observedPeriod ? metric(inFinish.filter(item => ['failed', 'lost', 'timed_out'].includes(item.status)).length, exactFinished) : unknown,
      finished: observedPeriod ? metric(inFinish.length, exactFinished) : unknown,
    };
  }
  for (const result of [run, active]) observations.push(result.status === 'fulfilled' ? result.value.observation : failed('run', result.reason));
  const bridgeObservation = bridge.status === 'fulfilled' ? observed(bridge.value) : failed('bridge', bridge.reason);
  let bridgeDataResult = null;
  if (bridge.status === 'fulfilled' && usable(bridge.value)) {
    try { bridgeDataResult = ctx.project(bridge.value, value => bridgeData(value, 'bridge_overview')); }
    catch { bridgeObservation.outcome = 'invalid'; }
  }
  /** Count only rows with producer clocks bounded by their own receipt. */
  const bridgeMetric = (scan: Awaited<ReturnType<typeof bridgeScan>>, field: string) => {
    if (query.from !== null && scan.observation.observedAtMs < query.from) return unknown;
    let complete = scan.observation.coverage?.state === 'complete';
    let count = 0;
    for (const row of scan.items) {
      const at = row[field];
      if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0 || at > Number(row.receiptAtMs)) complete = false;
      else if (inPeriod(query, at)) count++;
    }
    if (query.to !== null && query.to <= Date.now() && scan.observation.observedAtMs < query.to) complete = false;
    return !complete && count === 0 ? unknown : metric(count, complete);
  };
  if (deliveries.status === 'fulfilled' || incidents.status === 'fulfilled' || bridgeDataResult) {
    data.bridge = {
      accepted: deliveries.status === 'fulfilled' ? bridgeMetric(deliveries.value, 'accepted_at_ms') : unknown,
      incidents: incidents.status === 'fulfilled' ? bridgeMetric(incidents.value, 'created_ms') : unknown,
      pending: unknown,
    };
  }
  observations.push(bridgeObservation);
  for (const result of [deliveries, incidents]) observations.push(result.status === 'fulfilled' ? result.value.observation : failed('bridge', result.reason));
  if (quotaResult.status === 'fulfilled') {
    observations.push(...quotaResult.value.observations);
    const snapshot = quotaResult.value.data.snapshot;
    if (snapshot) {
      const accounts = snapshot.accounts.filter(account => !account.observeOnly), now = Date.now();
      const models = accounts.flatMap(account => account.models.map(model => ({
        ...model, account: account.account,
        stale: model.evidence === 'stale' || model.validity.kind === 'until' && model.validity.atMs <= now,
      })));
      const lowest = models.filter(model => model.state !== 'unknown' && model.remaining !== null)
        .sort((a, b) => Number(a.stale) - Number(b.stale) || a.remaining! - b.remaining!)[0];
      data.quota = { accounts: accounts.length, known: models.filter(model => model.state === 'known').length,
        unknown: models.filter(model => model.state === 'unknown').length, exhausted: models.filter(model => model.state === 'exhausted').length,
        stale: models.filter(model => model.stale).length, exhaustion: earliestExhaustion(snapshot, quotaResult.value.data.pace, now),
        lowest: lowest ? { account: lowest.account, model: lowest.model, remaining: lowest.remaining!, provider: lowest.provider, ...(lowest.stale ? { stale: true } : {}) } : null };
    }
  } else observations.push(failed('quota', quotaResult.reason));
  if (!data.run && !data.bridge && !data.quota && quotaResult.status === 'rejected') {
    if (observations.every(row => row.outcome === 'incompatible')) throw new HubError('unsupported_capability');
    if (observations.every(row => row.outcome === 'invalid')) throw new HubError('invalid_projection');
    throw new HubError('source_unavailable');
  }
  return { data, observations };
}
