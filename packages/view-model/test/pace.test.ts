/** Quota pace view: validation, DTO clocks, evidence ageing, account focus, owner reserve and run-out selection.
 * Every projection renders the same documented fixture, moved to a test clock. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { quotaPace as decodePaceDto } from '../../domain/src/index.ts';
import {
  PACE_TONE, paceAccount, paceAccountFocus, paceBinding, paceDto, paceForSnapshot, paceForView, paceHeldBy, paceOrderView, paceReserveView, paceRunOut,
  paceTooFast, paceWindow, paceWindowView, rateView,
  projectQuotaPace, quotaPace, quotaSnapshot, quotaSummary, observeOnlyProviders, type PaceAccount, type PaceBinding, type PaceWindow, type QuotaPace,
} from '../src/index.ts';
import { pace, paceAt, paceResult, snapshotOf } from '../../../terminal/test/quota-pace-fixture.ts';

const NOW = pace.evaluatedAt;
/** The validated fixture with some of its accounts edited. */
function withAccounts(edit: (accounts: PaceAccount[]) => void): QuotaPace {
  const copy = structuredClone(pace);
  edit(copy.accounts);
  return copy;
}
const account = (name: string) => pace.accounts.find(item => item.account === name)!;
const window = (name: string, lane: string, title: string) => account(name).windows.find(item => item.lane === lane && item.window === title)!;

test('a pace view validates with its clocks in epoch seconds and its numbers exactly as published', () => {
  assert.equal(pace.evaluatedAt, 1796212800);
  assert.equal(pace.reevaluateAt, 1796213100);
  assert.equal(pace.coverageState, 'complete');
  assert.deepEqual(pace.accounts.map(item => item.account), ['acct-claude', 'acct-claude-low', 'acct-claude-stale', 'acct-glm', 'acct-codex', 'acct-opencode', 'acct-codex-done']);
  const weekly = window('acct-claude', 'secondary', 'seven_day');
  assert.equal(weekly.observedAt, 1796212740);
  assert.equal(weekly.validUntil, 1796213700);
  assert.equal(weekly.surplus, 7.643, 'no rounding on the way in');
  assert.equal(weekly.resetAt, 1796245200);
  assert.equal(weekly.lane, 'secondary', 'the identity passes through');
  assert.deepEqual(account('acct-claude').bindings[0]!.reserve, { threshold: 10, status: 'clear', remaining: 13, headroom: 3, projectedHeadroom: 0.3 });
  assert.equal(account('acct-glm').bindings[0]!.reserve, null);
  // The producer's quota-only order: eligible models first, then by effective score.
  assert.deepEqual(pace.order.map(provider => [provider.provider, provider.score, provider.paceState]), [['claude', 2.35, 'burn'], ['glm', 1.24, 'burn'], ['codex', 1, 'steady'], ['opencode-go', 0.511, 'conserve']]);
  assert.deepEqual(pace.order[2]!.models.map(model => [model.model, model.eligibility, model.reason]), [['gpt-5.5-mini', 'eligible', 'on_pace'], ['gpt-5.5', 'blocked', 'exhaustion_latched']]);
  // Each ordered row carries the validity of its evidence; an exhaustion latch publishes its reset there.
  assert.deepEqual(pace.order.flatMap(provider => provider.models).map(model => [model.model, model.validUntil]),
    [['claude-opus-5-5', 1796213700], ['claude-sonnet-5-5', 1796213700], ['glm-5.4', 1796213700], ['gpt-5.5-mini', 1796213700], ['gpt-5.5', 1796216400], ['kimi', 1796213700]]);
});

test('the quota-only order ages like the windows: a badge needs validity that lies ahead, while rank and blocks stay', () => {
  const rows = (offset: number, view: QuotaPace = pace) => paceOrderView(view, NOW + offset)
    .map(({ provider, state, models }) => [provider.provider, state, models.map(item => [item.model.model, item.state, item.model.eligibility])] as [string, string, string[][]]);
  const standing = rows(0);
  assert.deepEqual(standing.map(row => [row[0], row[1]]), [['claude', 'burn'], ['glm', 'burn'], ['codex', 'steady'], ['opencode-go', 'conserve']]);
  assert.deepEqual(standing[2]![2], [['gpt-5.5-mini', 'steady', 'eligible'], ['gpt-5.5', 'exhausted', 'blocked']], 'a latch publishes its reset as the validity of its row');
  assert.deepEqual(rows(899).map(row => row[1]), ['burn', 'burn', 'steady', 'conserve']);
  // The evidence expired: nothing is left to badge, in the same order and with the same eligibility.
  const aged = rows(900);
  assert.deepEqual(aged.map(row => [row[0], row[1]]), [['claude', 'unknown'], ['glm', 'unknown'], ['codex', 'steady'], ['opencode-go', 'unknown']]);
  assert.deepEqual(aged[2]![2], [['gpt-5.5-mini', 'unknown', 'eligible'], ['gpt-5.5', 'exhausted', 'blocked']], 'the latch outlives the other evidence');
  assert.deepEqual(aged.map(row => row[2].map(item => item[2])), standing.map(row => row[2].map(item => item[2])));
  // After the latch's reset its row is unknown too; only the producer lifts the block.
  assert.deepEqual(rows(3600)[2]![2], [['gpt-5.5-mini', 'unknown', 'eligible'], ['gpt-5.5', 'unknown', 'blocked']]);
  // A provider carries the state of its best model: the badge stands while a model with that state does.
  const withOrder = (edit: (order: QuotaPace['order']) => void) => { const copy = structuredClone(pace); edit(copy.order); return copy; };
  const one = withOrder(order => { order[0]!.models[1]!.validUntil = NOW - 1; });
  assert.deepEqual(rows(0, one)[0]!.slice(0, 2), ['claude', 'burn']);
  const none = withOrder(order => { for (const model of order[0]!.models) model.validUntil = NOW - 1; });
  assert.deepEqual(rows(0, none)[0]!.slice(0, 2), ['claude', 'unknown']);
  const other = withOrder(order => { order[0]!.paceState = 'conserve'; });
  assert.deepEqual(rows(0, other)[0]!.slice(0, 2), ['claude', 'unknown'], 'a state no standing model has is not shown');
  assert.deepEqual(paceOrderView(null, NOW), []);
});

test('unknown schema, policy, states and unusable numbers reject the whole pace view', () => {
  const rejects = (edit: (value: Record<string, any>) => void) => assert.throws(() => quotaPace(paceAt(NOW, edit)), Error);
  rejects(value => { value.schema_version = 2; });
  rejects(value => { value.pace_policy_version = 3; });
  rejects(value => { value.accounts[0].windows[1].pace_state = 'overflow'; });
  rejects(value => { value.accounts[0].bindings[0].eligibility = 'paused'; });
  rejects(value => { value.accounts[0].windows[1].remaining_percent = '13'; });
  rejects(value => { value.accounts[0].windows[1].remaining_percent = 13; value.accounts[0].windows[1].even_remaining_percent = '5.357'; });
  rejects(value => { value.accounts[0].bindings[0].reserve = 'owner'; });
  rejects(value => { value.accounts[0].windows[1].projected_left_pp = Number.NaN; });
  rejects(value => { value.accounts[0].bindings[0].reserve.threshold_percent = Number.POSITIVE_INFINITY; });
  // A clock before the epoch is unusable wherever it is nested.
  rejects(value => { value.accounts[0].windows[1].reset_at = -1; });
  rejects(value => { value.accounts[2].bindings[0].newest_observed_at = -60; });
  rejects(value => { value.evaluated_at = -1; });
  rejects(value => { delete value.capacity; });
  // An ordered row without the validity of its evidence cannot be aged.
  rejects(value => { delete value.capacity.providers[0].models[0].valid_until; });
  rejects(value => { value.capacity.providers[0].models[0].valid_until = -1; });
  assert.throws(() => quotaPace(null));
  assert.throws(() => quotaPace({ version: 1, result: paceResult }), 'an envelope is not a pace view');
  // A service without accounts publishes an empty view; that is a reading, not a fault.
  const empty = quotaPace(paceAt(NOW, value => { value.accounts = []; value.capacity.providers = []; }));
  assert.deepEqual([empty.accounts, empty.order], [[], []]);
  // Fields this view does not read, such as the revision fence, neither break nor change it.
  const extra = paceAt(NOW, value => { value.accounts[0].windows[0].future_field = 'kept by the producer'; });
  assert.equal(quotaPace(extra).accounts[0]!.windows.length, 2);
  // An unknown balance is a valid reading; the display keeps it unknown rather than calling it zero.
  const unread = quotaPace(paceAt(NOW, value => { value.accounts[0].windows[1].remaining_percent = null; })).accounts[0]!.windows[1]!;
  assert.equal(unread.remaining, null);
  assert.equal(paceWindowView(unread, NOW).known, false);
});

test('the v1 DTO round-trips with millisecond clocks and the view with seconds', () => {
  const dto = paceDto(pace);
  assert.equal(dto.evaluatedAtMs, 1796212800000);
  assert.equal(dto.accounts[0]!.windows[1]!.resetAtMs, 1796245200000);
  assert.equal(dto.accounts[0]!.bindings[0]!.newestObservedAtMs, 1796212740000);
  assert.equal(dto.accounts[2]!.bindings[0]!.newestObservedAtMs, 1796200000000);
  assert.equal(dto.accounts[2]!.bindings[0]!.validUntilMs, null);
  assert.equal(dto.order[2]!.models[1]!.validUntilMs, 1796216400000);
  assert.deepEqual(projectQuotaPace(dto), pace);
  assert.equal(projectQuotaPace(null as never), null as never, 'nothing in, nothing out');
});

test('pace older than its snapshot yields to the snapshot; both reads may differ by up to five minutes', () => {
  const at = (offset: number) => ({ evaluatedAtMs: (NOW + offset) * 1000 });
  assert.equal(paceForSnapshot(null, at(0)), null);
  assert.equal(paceForSnapshot(undefined, at(0)), null);
  // Without a snapshot clock nothing can prove the pace view older, so it is kept.
  assert.deepEqual(paceForSnapshot(paceDto(pace), null), pace);
  assert.deepEqual(paceForSnapshot(paceDto(pace), { evaluatedAtMs: null }), pace);
  assert.deepEqual(paceForSnapshot(paceDto(pace), at(300)), pace);
  assert.equal(paceForSnapshot(paceDto(pace), at(301)), null, 'the balance moved on without the pace view');
  assert.deepEqual(paceForSnapshot(paceDto(pace), at(-3600)), pace, 'a pace view newer than its snapshot is still about its balances');
  assert.equal(paceForView(pace, { evaluatedAt: NOW + 300 }), pace, 'the terminal compares views without rebuilding them');
  assert.equal(paceForView(pace, { evaluatedAt: NOW + 301 }), null);
  assert.equal(paceForView(pace, { evaluatedAt: null }), pace);
  assert.equal(paceForView(null, { evaluatedAt: NOW }), null);
});

test('every state has one tone: burn is the priority colour, warning stays with genuine depletion', () => {
  assert.deepEqual(PACE_TONE, { burn: 'priority', steady: 'text', conserve: 'warn', exhausted: 'error', unknown: 'muted' });
  assert.equal(PACE_TONE[window('acct-claude', 'secondary', 'seven_day').paceState], 'priority');
  assert.equal(PACE_TONE[window('acct-opencode', 'primary', 'monthly').paceState], 'warn');
  assert.equal(PACE_TONE[window('acct-codex-done', 'primary', 'five_hour').paceState], 'error');
  assert.equal(PACE_TONE[window('acct-claude-stale', 'secondary', 'seven_day').paceState], 'muted');
});

test('a window is judged again at the page clock: the 13% Claude week is a burn priority with a valid forecast', () => {
  const view = paceWindowView(window('acct-claude', 'secondary', 'seven_day'), NOW);
  assert.equal(view.state, 'burn');
  assert.equal(view.tone, 'priority');
  assert.equal(view.fresh, true);
  assert.equal(view.reliable, true);
  assert.equal(view.known, true);
  assert.equal(view.ahead, 8);
  assert.equal(view.behind, null);
  assert.equal(view.leftover, 10.3);
  assert.equal(view.runsOut, false);
  assert.equal(view.runsOutAt, null, 'the producer publishes a run-out clock past the reset; it is no run-out');
  assert.equal(view.toReset, 9 * 3600);
  assert.equal(view.age, 60);
  // The same window one second before its evidence expires keeps its state; afterwards it is unknown, never a kept burn.
  const late = paceWindowView(window('acct-claude', 'secondary', 'seven_day'), NOW + 899);
  assert.equal(late.state, 'burn');
  assert.equal(late.toReset, 9 * 3600 - 899);
  assert.equal(late.age, 959);
  const aged = paceWindowView(window('acct-claude', 'secondary', 'seven_day'), NOW + 900);
  assert.equal(aged.state, 'unknown');
  assert.equal(aged.tone, 'muted');
  assert.equal(aged.fresh, false);
  assert.equal(aged.reliable, false);
  assert.equal(aged.known, false);
  assert.equal(aged.leftover, null);
  assert.equal(aged.ahead, null);
  assert.equal(aged.toReset, 9 * 3600 - 900, 'the reset clock is still known');
});

test('a thin projection states its pace but no forecast; unknown evidence keeps its age', () => {
  const thin = paceWindowView(window('acct-glm', 'primary', 'seven_day'), NOW);
  assert.equal(thin.state, 'burn');
  assert.equal(thin.known, true);
  assert.equal(thin.reliable, false);
  assert.equal(thin.ahead, 24);
  assert.equal(thin.leftover, null);
  assert.equal(thin.runsOut, false);
  const behind = paceWindowView(window('acct-opencode', 'primary', 'monthly'), NOW);
  assert.equal(behind.state, 'conserve');
  assert.equal(behind.reliable, false, 'a projected deficit without history is no run-out');
  assert.equal(behind.behind, 67);
  assert.equal(behind.runsOut, false);
  const stale = paceWindowView(window('acct-claude-stale', 'secondary', 'seven_day'), NOW);
  assert.equal(stale.state, 'unknown');
  assert.equal(stale.tone, 'muted');
  assert.equal(stale.known, false);
  assert.equal(stale.age, 12800);
  assert.equal(stale.toReset, 37200);
  const sampled = paceWindowView({ ...window('acct-claude', 'secondary', 'seven_day'), paceState: 'unknown', reason: 'no_sample', observedAt: null, remaining: null }, NOW);
  assert.equal(sampled.age, null, 'no evidence has no age');
  assert.equal(sampled.known, false);
});

test('an exhaustion latch holds until its reset, other evidence until it expires; a passed reset waits for a sample', () => {
  const latched = window('acct-codex-done', 'primary', 'five_hour');
  assert.equal(latched.latched, true);
  assert.equal(latched.validUntil, NOW + 900, 'the evidence expires before the reset does');
  const held = paceWindowView(latched, NOW + 1800);
  assert.equal(held.state, 'exhausted');
  assert.equal(held.tone, 'error');
  assert.equal(held.fresh, true);
  assert.equal(held.known, true);
  assert.equal(held.toReset, 1800);
  assert.equal(paceWindowView(latched, NOW + 3600).state, 'unknown', 'the reset passed: nothing claims a sample that was not taken');
  assert.equal(paceWindowView(latched, NOW + 3600).toReset, null);
  // The same window without a latch ages with its evidence like any other.
  assert.equal(paceWindowView({ ...latched, latched: false }, NOW + 900).state, 'unknown');
  // A reset that passed also ends evidence that would otherwise still be valid.
  const resetPassed = { ...window('acct-claude', 'secondary', 'seven_day'), validUntil: NOW + 7200, resetAt: NOW + 3600 };
  assert.equal(paceWindowView(resetPassed, NOW + 3600).state, 'unknown');
});

test('a reliable projection that reaches zero before the reset is a run-out with its clock', () => {
  const base = window('acct-claude', 'secondary', 'seven_day');
  const runsOut = paceWindowView({ ...base, paceState: 'conserve', reason: 'runs_out_before_reset', surplus: -9, projectedLeft: -4.5, runoutAt: NOW + 5400 }, NOW);
  assert.equal(runsOut.runsOut, true);
  assert.equal(runsOut.runsOutAt, NOW + 5400);
  assert.equal(runsOut.leftover, 0);
  assert.equal(runsOut.behind, 9);
  assert.equal(runsOut.toReset, 32400);
  // Without a reliable projection the deficit is a state, not a forecast.
  assert.equal(paceWindowView({ ...base, paceState: 'conserve', projectedLeft: -4.5, runoutAt: NOW + 5400, projection: 'insufficient_history' }, NOW).runsOut, false);
  assert.equal(paceWindowView({ ...base, paceState: 'conserve', surplus: -9, projectedLeft: -4.5, runoutAt: null }, NOW).runsOutAt, null);
  // Exactly zero is left over nothing, not a run-out.
  assert.equal(paceWindowView({ ...base, projectedLeft: 0 }, NOW).runsOut, false);
});

/** A fresh known window at the fixture clock; overrides describe the case under test. */
function judged(extra: Partial<PaceWindow> = {}): PaceWindow {
  return {
    lane: 'primary', source: 'fixture-source', window: 'seven_day', label: '7d', scope: 'shared', models: null, latched: false,
    observedAt: NOW - 60, validUntil: NOW + 900, resetAt: NOW + 86400, runoutAt: null, lastRemaining: 50, stateUntil: NOW + 900,
    paceState: 'steady', reason: 'on_pace', remaining: 50, periodSeconds: 604800, periodBasis: 'standard', timeShare: 0.5, evenRemaining: 50,
    ratio: 1, surplus: 0, burn: 1, projectedLeft: 50, projection: 'reliable', basis: 'projection', score: 1, ...extra,
  };
}
test('a projected run-out is a fast pace while the balance is at or above the even-spend marker, a shortfall only below it', () => {
  const view = (extra: Partial<PaceWindow>) => paceWindowView(judged({ paceState: 'conserve', reason: 'runs_out_before_reset', projection: 'reliable', projectedLeft: -4.5,
    runoutAt: NOW + 5400, ...extra }), NOW);
  // 66 % left with the marker at 48 %: ahead of the marker.
  const ahead = view({ remaining: 66, lastRemaining: 66, evenRemaining: 48, surplus: 18 });
  assert.equal(ahead.runsOut, true);
  assert.equal(paceTooFast(ahead), true);
  // Exactly on the marker is not yet crossed.
  assert.equal(paceTooFast(view({ remaining: 48, evenRemaining: 48, surplus: 0 })), true);
  // Below the marker the usage crossed it: the shortfall stays.
  const behind = view({ remaining: 30, lastRemaining: 30, evenRemaining: 48, surplus: -18 });
  assert.equal(behind.runsOut, true);
  assert.equal(paceTooFast(behind), false);
  // The balance the bar draws decides, not a second copy of it.
  assert.equal(paceTooFast(ahead, 40), false);
  assert.equal(paceTooFast(behind, 60), true);
  // No projected run-out, no marker, a held burn and an exhausted window never take the status.
  assert.equal(paceTooFast(view({ remaining: 66, evenRemaining: 48, projectedLeft: 5, runoutAt: null })), false);
  assert.equal(paceTooFast(view({ remaining: 66, evenRemaining: null })), false);
  assert.equal(paceTooFast(view({ paceState: 'exhausted', remaining: 66, evenRemaining: 48 })), false);
  assert.equal(paceTooFast(view({ projection: 'insufficient_history', remaining: 66, evenRemaining: 48 })), false);
  assert.equal(paceTooFast(paceWindowView(judged({ remaining: 66, evenRemaining: 48 }), NOW + 901)), false, 'aged evidence');
  assert.equal(paceTooFast({ ...ahead, held: { lane: 'primary', source: 'fixture-source', window: 'five_hour' } }), false);
});

const UNKNOWN: Partial<PaceWindow> = { paceState: 'unknown', reason: 'stale_observation', remaining: null, surplus: null, projectedLeft: null, projection: 'unavailable', score: null };
/** Window name, rank and urgency of the window that represents the account. */
function focusOf(...windows: PaceWindow[]) {
  const focus = paceAccountFocus({ account: 'synthetic', windows, bindings: [] }, NOW);
  return focus && [focus.window.window, focus.rank, focus.urgency];
}

test('the account focus picks the most constraining window: exhausted, conserve, burn, even pace, then unknown', () => {
  const focus = (name: string) => { const found = paceAccountFocus(account(name), NOW)!; return [found.window.window, found.rank, found.urgency, found.view.state]; };
  assert.deepEqual(focus('acct-codex-done'), ['five_hour', 0, 3600, 'exhausted'], 'exhausted leads with its time to reset');
  assert.deepEqual(focus('acct-opencode'), ['monthly', 1, 3, 'conserve']);
  // 13% with 9 h to reset outranks the even session window: an under-used limit is the spending priority.
  assert.deepEqual(focus('acct-claude'), ['seven_day', 2, -2.3502, 'burn']);
  assert.deepEqual(focus('acct-claude-low'), ['seven_day', 2, -3.714, 'burn'], 'of two burn windows the higher producer score decides');
  assert.deepEqual(focus('acct-glm'), ['seven_day', 2, -1.24, 'burn']);
  assert.deepEqual(focus('acct-codex'), ['five_hour', 3, 100, 'steady']);
  assert.deepEqual(focus('acct-claude-stale'), ['seven_day', 4, 0, 'unknown']);
  assert.equal(paceAccountFocus(undefined, NOW), null);
  assert.equal(paceAccountFocus({ account: 'empty', windows: [], bindings: [] }, NOW), null);
});

test('inside a rank the soonest run-out, the lowest balance, the highest score, the account lane and the shorter window decide', () => {
  // Conserve: the soonest reliable run-out, then the lowest balance.
  const conserve = (name: string, extra: Partial<PaceWindow>) => judged({ window: name, paceState: 'conserve', reason: 'runs_out_before_reset', ...extra });
  assert.equal(focusOf(conserve('a', { remaining: 30, lastRemaining: 30, runoutAt: NOW + 5000, projectedLeft: -1 }), conserve('b', { remaining: 5, lastRemaining: 5, runoutAt: NOW + 1000, projectedLeft: -1 }))![0], 'b');
  assert.equal(focusOf(conserve('a', { remaining: 30, lastRemaining: 30 }), conserve('b', { remaining: 5, lastRemaining: 5 }))![0], 'b');
  // Burn: the highest producer score; even pace: the lowest balance.
  assert.equal(focusOf(judged({ window: 'a', paceState: 'burn', reason: 'surplus_before_reset', score: 1.2 }), judged({ window: 'b', paceState: 'burn', reason: 'surplus_before_reset', score: 3.7 }))![0], 'b');
  assert.equal(focusOf(judged({ window: 'a', remaining: 60, lastRemaining: 60 }), judged({ window: 'b', remaining: 20, lastRemaining: 20 }))![0], 'b');
  // Equal urgency: the account-wide lane, then the shorter period.
  assert.equal(focusOf(judged({ window: 'a', lane: 'model:opus' }), judged({ window: 'b', lane: 'secondary' }))![0], 'b');
  assert.equal(focusOf(judged({ window: 'a', periodSeconds: 604800 }), judged({ window: 'b', periodSeconds: 18000 }))![0], 'b');
  assert.equal(focusOf(judged({ window: 'a', periodSeconds: null }), judged({ window: 'b', periodSeconds: 18000 }))![0], 'b', 'an unknown period is the least urgent');
  // Unknown is shown only when nothing else is known.
  assert.equal(focusOf(judged({ window: 'a' }), judged({ window: 'b', ...UNKNOWN }))![0], 'a');
});

test('unknown evidence is shown only once nothing else is known', () => {
  assert.deepEqual(focusOf(judged({ window: 'steady' }), judged({ window: 'unknown', ...UNKNOWN })), ['steady', 3, 50]);
  // The same account fifteen minutes later: the even window's evidence expired too, so nothing known is left to lead with.
  const later = paceAccountFocus({ account: 'synthetic', windows: [judged({ window: 'steady' }), judged({ window: 'unknown', ...UNKNOWN })], bindings: [] }, NOW + 900)!;
  assert.equal(later.rank, 4);
  assert.equal(later.view.state, 'unknown');
  assert.equal(later.view.tone, 'muted');
  // An exhaustion outranks everything while its evidence holds, and stops doing so once it has aged.
  const latched = judged({ window: 'latched', paceState: 'exhausted', reason: 'exhaustion_latched', latched: true, remaining: 0, lastRemaining: 0 });
  assert.equal(focusOf(judged({ window: 'steady' }), latched)![0], 'latched');
});

test('the owner reserve stands apart from pace; the most constrained binding of an account decides', () => {
  const reserve = (name: string) => { const view = paceReserveView(account(name))!; return [view.status, view.headroom, view.reserve.threshold, view.reserve.projectedHeadroom]; };
  assert.deepEqual(reserve('acct-claude'), ['clear', 3, 10, 0.3]);
  assert.deepEqual(reserve('acct-claude-low'), ['blocked', -1, 10, -2.2], 'a blocked reserve is blocked whatever the pace state says');
  assert.deepEqual(reserve('acct-claude-stale'), ['unverified', null, 10, null]);
  assert.equal(paceReserveView(account('acct-glm')), null, 'no reserve is published');
  assert.equal(paceReserveView(undefined), null);
  const binding = (reason: string, eligibility: PaceBinding['eligibility'], status: 'clear' | 'blocked' | 'unverified' = 'clear', headroom: number | null = 2): PaceBinding =>
    ({ ...account('acct-claude').bindings[0]!, eligibility, reason, reserve: { threshold: 10, status, remaining: 12, headroom, projectedHeadroom: 1 } });
  const most = (...bindings: ReturnType<typeof binding>[]) => paceReserveView({ account: 'synthetic', windows: [], bindings })!.status;
  assert.equal(most(binding('surplus_before_reset', 'eligible'), binding('owner_reserve', 'blocked', 'blocked', -1)), 'blocked');
  assert.equal(most(binding('owner_reserve_unverified', 'blocked', 'unverified', null), binding('surplus_before_reset', 'eligible')), 'unverified');
  assert.equal(most(binding('surplus_before_reset', 'eligible'), binding('owner_reserve_unverified', 'blocked', 'unverified', null)), 'unverified');
  assert.equal(most(binding('surplus_before_reset', 'eligible')), 'clear');
  // A reserve is read from the bindings the producer cleared or blocked; one blocked for another reason still states its standing.
  assert.equal(most(binding('exhaustion_latched', 'blocked')), 'clear');
  assert.equal(paceReserveView({ account: 'synthetic', windows: [], bindings: [binding('surplus_before_reset', 'eligible', 'clear', 0)] })!.headroom, 0, 'at the threshold');
});

test('the run-out is the earliest reliable projection that reaches zero before a known reset', () => {
  assert.equal(paceRunOut(pace, NOW), null, 'nothing in the fixture runs out');
  assert.equal(paceRunOut(null, NOW), null);
  const deficit = (name: string, extra: Partial<PaceWindow>) => withAccounts(accounts => {
    Object.assign(accounts.find(item => item.account === name)!.windows[0]!, { projection: 'reliable', projectedLeft: -10, runoutAt: NOW + 100_000, ...extra });
  });
  const open = deficit('acct-opencode', {});
  assert.deepEqual(paceRunOut(open, NOW), { account: 'acct-opencode', provider: 'opencode-go', window: paceAccount(open, 'acct-opencode')!.windows[0], at: NOW + 100_000, toReset: 1814400 });
  // Two run-outs: the earlier one, whichever account or window order the producer used.
  const both = deficit('acct-opencode', { runoutAt: NOW + 200_000 });
  Object.assign(paceAccount(both, 'acct-glm')!.windows[0]!, { projection: 'reliable', projectedLeft: -5, runoutAt: NOW + 100_000 });
  assert.equal(paceRunOut(both, NOW)!.account, 'acct-glm');
  Object.assign(paceAccount(both, 'acct-glm')!.windows[0]!, { runoutAt: NOW + 50_000 });
  assert.equal(paceRunOut(both, NOW)!.account, 'acct-glm');
  // Only a reliable projection with a run-out clock and a reset still ahead counts.
  assert.equal(paceRunOut(deficit('acct-opencode', { runoutAt: null }), NOW), null);
  assert.equal(paceRunOut(deficit('acct-opencode', { projection: 'insufficient_history' }), NOW), null);
  assert.equal(paceRunOut(open, NOW + 900), null, 'aged evidence is no forecast');
  assert.equal(paceRunOut(open, NOW + 1_814_400), null, 'the reset passed');
  // A window no binding governs still names its account.
  const orphan = deficit('acct-opencode', {});
  paceAccount(orphan, 'acct-opencode')!.bindings[0]!.governingWindows = [];
  paceAccount(orphan, 'acct-opencode')!.bindings[0]!.bindingWindow = null;
  assert.equal(paceRunOut(orphan, NOW)!.provider, null);
});

test('windows and bindings are found by their exact identity', () => {
  assert.equal(paceAccount(pace, 'acct-glm'), account('acct-glm'));
  assert.equal(paceAccount(pace, 'acct-missing'), undefined);
  assert.equal(paceAccount(null, 'acct-glm'), undefined);
  const glm = account('acct-glm');
  assert.equal(paceWindow(glm, { lane: 'primary', source: 'fixture-source', window: 'seven_day' }), glm.windows[0]);
  assert.equal(paceWindow(glm, { lane: 'primary', source: 'other-source', window: 'seven_day' }), undefined, 'another source is another window');
  assert.equal(paceWindow(glm, { lane: 'secondary', source: 'fixture-source', window: 'seven_day' }), undefined);
  assert.equal(paceWindow(undefined, { lane: 'primary', source: 'fixture-source', window: 'seven_day' }), undefined);
  assert.equal(paceBinding(glm, { provider: 'glm', model: 'glm-5.4', nativeModel: 'glm-5.4' }), glm.bindings[0]);
  assert.equal(paceBinding(glm, { provider: 'glm', model: 'glm-5.4', nativeModel: null }), glm.bindings[0], 'a snapshot model without a native name matches the offered one');
  assert.equal(paceBinding(glm, { provider: 'glm', model: 'glm-5.4', nativeModel: 'glm-5.4-air' }), undefined);
  assert.equal(paceBinding(glm, { provider: 'other', model: 'glm-5.4', nativeModel: 'glm-5.4' }), undefined);
});

/** The two Claude windows of the fixture, as the references its bindings carry. */
const SESSION = { lane: 'primary', source: 'fixture-source', window: 'five_hour' }, WEEK = { lane: 'secondary', source: 'fixture-source', window: 'seven_day' };

/** A copy of the Claude account as Agent Quota 0.4.7 reports a held burn: the five-hour window burns and the steady week holds it for both bindings. */
function heldAccount(edit: (bindings: PaceBinding[], windows: PaceWindow[]) => void = () => {}): PaceAccount {
  const claude = structuredClone(account('acct-claude')), [session, week] = claude.windows;
  const ref = (item: PaceWindow) => ({ lane: item.lane, source: item.source, window: item.window });
  Object.assign(session!, { paceState: 'burn', reason: 'surplus_before_reset', surplus: 20, projectedLeft: 30 });
  Object.assign(week!, { paceState: 'steady', reason: 'on_pace' });
  for (const binding of claude.bindings) Object.assign(binding, { bindingWindow: ref(week!), suppressedBurnWindow: ref(session!), paceState: 'steady' });
  edit(claude.bindings, claude.windows);
  return claude;
}

test('an observe-only account is decoded from both reads, left out of the order and never announces a run-out', () => {
  // Agent Quota 0.4.9 publishes `observe_only: true`; an older service omits it and `false` is no mark, like any other optional field.
  const marked = paceAt(NOW, value => { Object.assign(value.accounts[0], { observe_only: true }); Object.assign(value.accounts[1], { observe_only: false }); });
  const decoded = quotaPace(marked).accounts;
  assert.equal(decoded[0]!.observeOnly, true);
  assert.equal(decoded[1]!.observeOnly, undefined);
  assert.throws(() => quotaPace(paceAt(NOW, value => { Object.assign(value.accounts[0], { observe_only: 'yes' }); })), /observe_only/);
  assert.equal(account('acct-claude').observeOnly, undefined, 'the fixture carries no flag');
  assert.equal(quotaSnapshot(snapshotOf(pace)).accounts[0]!.observeOnly, undefined);
  const raw = snapshotOf(pace) as Record<string, any>;
  raw.accounts[0].observe_only = true;
  assert.equal(quotaSnapshot(raw).accounts[0]!.observeOnly, true);
  assert.equal(quotaSummary(quotaSnapshot(raw)).accounts, quotaSnapshot(snapshotOf(pace)).accounts.length - 1);
  // The v1 DTO carries the mark both ways.
  const view = withAccounts(accounts => { for (const item of accounts.slice(0, 3)) item.observeOnly = true; }), dto = paceDto(view);
  assert.equal(dto.accounts[0]!.observeOnly, true);
  assert.equal(dto.accounts[3]!.observeOnly, undefined);
  assert.deepEqual(projectQuotaPace(decodePaceDto(dto)), view);
  assert.deepEqual(observeOnlyProviders(view), new Set(['claude']));
  // A provider only observe-only sources offer has no row in the order; one they share with normal accounts keeps it.
  assert.deepEqual(paceOrderView(view, NOW).map(row => row.provider.provider), ['glm', 'codex', 'opencode-go']);
  assert.deepEqual(observeOnlyProviders(pace), new Set());
  assert.deepEqual(observeOnlyProviders(withAccounts(accounts => { accounts[0]!.observeOnly = true; })), new Set());
  // The next run-out is the soonest among the accounts agents use: a reliable run-out of a marked account is not announced.
  const running = (mark: boolean) => withAccounts(accounts => {
    Object.assign(accounts[0]!.windows[0]!, { projection: 'reliable', projectedLeft: -5 });
    if (mark) accounts[0]!.observeOnly = true;
  });
  assert.equal(paceRunOut(running(false), NOW)?.account, 'acct-claude');
  assert.notEqual(paceRunOut(running(true), NOW)?.account, 'acct-claude');
});

test('a binding names the burn window it suppresses; without the reference, as from an older service, nothing is held', () => {
  const producer = (edit: (binding: Record<string, any>) => void) => quotaPace(paceAt(NOW, value => edit(value.accounts[0].bindings[0]))).accounts[0]!.bindings[0]!;
  assert.equal(producer(() => {}).suppressedBurnWindow, null, 'the fixture carries no reference: absence is no hold');
  assert.deepEqual(producer(binding => { binding.suppressed_burn_window = SESSION; }).suppressedBurnWindow, SESSION);
  assert.equal(producer(binding => { binding.suppressed_burn_window = null; }).suppressedBurnWindow, null);
  assert.throws(() => producer(binding => { binding.suppressed_burn_window = { lane: 'primary' }; }), /suppressed_burn_window\.source/);
  assert.throws(() => producer(binding => { binding.suppressed_burn_window = 'five_hour'; }), /suppressed_burn_window/);
  // The v1 DTO carries the reference both ways, and a DTO without it, as an older Hub publishes, still decodes.
  const held = withAccounts(accounts => { accounts[0] = heldAccount(); }), dto = paceDto(held);
  assert.deepEqual(dto.accounts[0]!.bindings[1]!.suppressedBurnWindow, SESSION);
  assert.deepEqual(projectQuotaPace(decodePaceDto(dto)), held);
  const holderOf = (paced: QuotaPace) => paceHeldBy(paceAccount(paced, 'acct-claude'), paced.accounts[0]!.windows[0]!, NOW);
  assert.deepEqual(holderOf(projectQuotaPace(decodePaceDto(dto))), WEEK, 'the hold survives the round trip through the DTO');
  for (const binding of dto.accounts[0]!.bindings) delete binding.suppressedBurnWindow;
  assert.deepEqual(decodePaceDto(dto).accounts[0]!.bindings.map(binding => binding.suppressedBurnWindow), [undefined, undefined]);
  // An older Hub omits the key: the projection leaves it absent, and nothing is held.
  const older = projectQuotaPace(decodePaceDto(dto));
  assert.deepEqual(older.accounts[0]!.bindings.map(binding => binding.suppressedBurnWindow), [undefined, undefined]);
  assert.equal(holderOf(older), null);
});

test('a burn every binding of the account holds is held by the steady window that holds it; anything else keeps its priority', () => {
  // The fixture's Claude week burns and binds: nothing holds it, and a window that does not burn is never held.
  const live = account('acct-claude');
  assert.equal(paceHeldBy(live, live.windows[1]!, NOW), null);
  assert.equal(paceHeldBy(live, live.windows[0]!, NOW), null);
  assert.equal(paceWindowView(live.windows[1]!, NOW, live).tone, 'priority');
  const held = heldAccount(), burn = held.windows[0]!;
  assert.deepEqual(paceHeldBy(held, burn, NOW), WEEK);
  const view = paceWindowView(burn, NOW, held);
  assert.deepEqual(view.held, WEEK);
  assert.equal(view.state, 'burn', 'the producer keeps the window\'s own state and score');
  assert.equal(view.ahead, 20);
  assert.equal(view.tone, 'text', 'never the priority colour');
  // Without its account a window is judged by its own evidence alone.
  assert.equal(paceWindowView(burn, NOW).held, null);
  assert.equal(paceWindowView(burn, NOW).tone, 'priority');
  assert.equal(paceHeldBy(undefined, burn, NOW), null);
  // One binding that binds the burn, holds another window, publishes no reference or no longer stands ends the hold.
  const lifts: [string, (binding: PaceBinding) => void][] = [
    ['binds the burn', binding => { binding.bindingWindow = SESSION; binding.paceState = 'burn'; }],
    ['suppresses another window', binding => { binding.suppressedBurnWindow = WEEK; }],
    ['publishes no reference', binding => { binding.suppressedBurnWindow = null; }],
    ['lost its evidence', binding => { binding.validUntil = NOW; }],
    ['publishes no validity', binding => { binding.validUntil = null; }],
  ];
  for (const [why, lift] of lifts) {
    const lifted = heldAccount(bindings => lift(bindings[1]!));
    assert.equal(paceHeldBy(lifted, lifted.windows[0]!, NOW), null, why);
    assert.equal(paceWindowView(lifted.windows[0]!, NOW, lifted).tone, 'priority', why);
  }
  // A binding that does not govern the window has no say; a window no binding governs is held by no one.
  const outsider = heldAccount(bindings => { bindings.push({ ...bindings[1]!, model: 'other', nativeModel: 'other', governingWindows: [WEEK], suppressedBurnWindow: null }); });
  assert.deepEqual(paceHeldBy(outsider, outsider.windows[0]!, NOW), WEEK);
  const orphan = heldAccount(bindings => { for (const binding of bindings) binding.governingWindows = [WEEK]; });
  assert.equal(paceHeldBy(orphan, orphan.windows[0]!, NOW), null);
  // The hold ages with the evidence: the window's own expiry makes it unknown, the binding's returns it to its own burn state.
  const expired = paceWindowView(burn, NOW + 900, held);
  assert.equal(expired.state, 'unknown');
  assert.equal(expired.held, null);
  const longer = heldAccount((_, windows) => { windows[0] = { ...windows[0]!, validUntil: NOW + 1800 }; });
  const aged = paceWindowView(longer.windows[0]!, NOW + 900, longer);
  assert.equal(aged.state, 'burn');
  assert.equal(aged.held, null, 'the binding that held it no longer stands');
});

test('a held burn ranks with even pace by the lowest balance, while a burn that binds still leads the account', () => {
  const focus = (paced: PaceAccount) => {
    const found = paceAccountFocus(paced, NOW)!;
    return [found.window.window, found.rank, found.urgency, found.view.state, found.view.held];
  };
  // A held 38% against an even 13% week: both rank as even pace, so the lower balance represents the account.
  assert.deepEqual(focus(heldAccount()), ['seven_day', 3, 13, 'steady', null]);
  assert.deepEqual(focus(heldAccount((_, windows) => { Object.assign(windows[1]!, { remaining: 60, lastRemaining: 60 }); })), ['five_hour', 3, 38, 'burn', WEEK]);
  // A window the bindings let burn, here one that no binding governs, is still the spending priority.
  const priority = heldAccount((_, windows) => { windows.push({ ...windows[0]!, lane: 'model:opus', score: 3 }); });
  assert.deepEqual(focus(priority), ['five_hour', 2, -3, 'burn', null]);
});

test('rate evidence is optional per window and validated strictly when present', () => {
  const weekly = window('acct-claude', 'secondary', 'seven_day');
  assert.deepEqual(weekly.rateCycle, { percentPerHour: 0.3, spanSeconds: 302400 });
  assert.deepEqual(weekly.rateRecent, { percentPerHour: 0.9, spanSeconds: 86400 });
  assert.equal(weekly.rateBasis, 'cycle');
  // Producer numbers stay exactly as published through the Hub DTO and back.
  const dto = decodePaceDto(paceDto(pace)).accounts[0]!.windows.find(item => item.window === 'seven_day')!;
  assert.deepEqual([dto.rateCycle, dto.rateRecent, dto.rateBasis], [weekly.rateCycle, weekly.rateRecent, 'cycle']);

  const claudeWeek = (view: Record<string, any>) => view.accounts[0].windows.find((item: Record<string, any>) => item.window === 'seven_day');
  const parsed = (edit: (week: Record<string, any>) => void) => quotaPace(paceAt(NOW, view => edit(claudeWeek(view)))).accounts[0]!.windows.find(item => item.window === 'seven_day')!;
  // A window without the fields, or with explicit nulls, has none of the keys: an older payload keeps its exact shape.
  const old = parsed(week => { delete week.rate_cycle; delete week.rate_recent; delete week.rate_basis; });
  assert.deepEqual(['rateCycle', 'rateRecent', 'rateBasis'].filter(key => key in old), []);
  const nulls = parsed(week => { week.rate_cycle = null; week.rate_recent = null; week.rate_basis = null; });
  assert.deepEqual(['rateCycle', 'rateRecent', 'rateBasis'].filter(key => key in nulls), []);
  // Each measurement is independent: a young cycle may have no recent rate.
  const partial = parsed(week => { delete week.rate_recent; });
  assert.equal(partial.rateRecent, undefined);
  assert.deepEqual(partial.rateCycle, { percentPerHour: 0.3, spanSeconds: 302400 });

  const rejects = (edit: (week: Record<string, any>) => void, pattern: RegExp) => assert.throws(() => parsed(edit), pattern);
  rejects(week => { week.rate_cycle = 0.3; }, /rate_cycle/);
  rejects(week => { week.rate_cycle = { percent_per_hour: '0.3', span_seconds: 100 }; }, /rate_cycle\.percent_per_hour/);
  rejects(week => { week.rate_recent = { percent_per_hour: 0.3 }; }, /rate_recent\.span_seconds/);
  rejects(week => { week.rate_recent = { percent_per_hour: 0.3, span_seconds: -1 }; }, /quota_pace_rate/);
  rejects(week => { week.rate_cycle = { percent_per_hour: null, span_seconds: 5 }; }, /rate_cycle\.percent_per_hour/);
  rejects(week => { week.rate_basis = 7; }, /rate_basis/);
});

test('a snapshot window and model carry the same optional rate evidence', () => {
  const snapshot = quotaSnapshot(snapshotOf(pace)), claude = snapshot.accounts.find(item => item.account === 'acct-claude')!;
  const week = claude.windows.find(item => item.window === 'seven_day')!;
  assert.deepEqual([week.rateCycle, week.rateRecent, week.rateBasis], [{ percentPerHour: 0.3, spanSeconds: 302400 }, { percentPerHour: 0.9, spanSeconds: 86400 }, 'cycle']);
  assert.ok(claude.models.some(model => model.rateBasis === 'cycle'));
  // Old payloads have no keys at all.
  const plain = quotaSnapshot(snapshotOf(quotaPace(paceAt(NOW, view => { for (const item of view.accounts) for (const w of item.windows) { delete w.rate_cycle; delete w.rate_recent; delete w.rate_basis; } }))));
  assert.deepEqual(plain.accounts.flatMap(item => [...item.windows, ...item.models]).filter(item => 'rateCycle' in item || 'rateRecent' in item || 'rateBasis' in item), []);
  const bad = structuredClone(snapshotOf(pace)) as any;
  bad.accounts[0].windows[0].forecast.rate_cycle = { percent_per_hour: 1, span_seconds: -3 };
  assert.throws(() => quotaSnapshot(bad), /rate_cycle/);
});

test('the rate view names the cycle rate, flags thin history and notes a noticeably different recent rate', () => {
  const week = 604800, cycle = (percentPerHour: number, spanSeconds: number) => ({ percentPerHour, spanSeconds });
  const view = (burn: number | null, evidence: Parameters<typeof rateView>[1], period: number | null = week) => rateView(burn, evidence, period);
  assert.equal(view(0, {}), null);
  assert.equal(view(null, {}), null);
  // No evidence: the bare burn, as before.
  assert.deepEqual(view(0.3, {}), { basis: { kind: 'legacy', percentPerHour: 0.3 }, recent: null });
  // Evidence that is not the cycle basis, or contradicts the burn, never shows a second number.
  assert.equal(view(0.3, { rateCycle: cycle(0.3, 302400) })!.basis.kind, 'legacy');
  assert.equal(view(0.3, { rateBasis: 'cycle', rateCycle: cycle(0.9, 302400) })!.basis.kind, 'legacy');
  const base = { rateBasis: 'cycle', rateCycle: cycle(0.38, 302400) };
  assert.deepEqual(view(0.38, { ...base, rateRecent: cycle(0.4, 86400) }), { basis: { kind: 'cycle', rate: cycle(0.38, 302400) }, recent: null });
  // More than 1.5x or less than 0.67x of the cycle rate is noticeable.
  assert.deepEqual(view(0.38, { ...base, rateRecent: cycle(1, 86400) })!.recent, cycle(1, 86400));
  assert.deepEqual(view(0.38, { ...base, rateRecent: cycle(0.25, 86400) })!.recent, cycle(0.25, 86400));
  assert.equal(view(0.38, { ...base, rateRecent: cycle(0.57, 86400) })!.recent, null, 'exactly 1.5x is not noticeable');
  assert.equal(view(0.38, { ...base, rateRecent: cycle(0.26, 86400) })!.recent, null);
  assert.deepEqual(view(0.38, { ...base, rateRecent: cycle(0, 86400) })!.recent, cycle(0, 86400));
  // A week with less than a day of history is still building coverage and has no separate recent rate.
  const young = view(0.38, { rateBasis: 'cycle', rateCycle: cycle(0.38, 5 * 3600), rateRecent: cycle(2, 5 * 3600) });
  assert.deepEqual(young, { basis: { kind: 'building', rate: cycle(0.38, 5 * 3600) }, recent: null });
  // Windows shorter than a day measure both rates the same way: no thin flag and no second rate.
  const session = view(12, { rateBasis: 'cycle', rateCycle: cycle(12, 1800), rateRecent: cycle(30, 1800) }, 18000);
  assert.deepEqual(session, { basis: { kind: 'cycle', rate: cycle(12, 1800) }, recent: null });
  assert.equal(view(0.38, { ...base, rateRecent: cycle(2, 86400) }, null)!.recent, null, 'an unknown window length claims no recent rate');
});
