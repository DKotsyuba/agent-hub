/** Owner plan prices as decoded from `plan_list` and from a snapshot account. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { httpAccountPlan, parsePlanList, planView, producerAccountPlan, quotaSnapshot, type QuotaPace } from '../src/index.ts';
import { pace, snapshotOf } from '../../../terminal/test/quota-pace-fixture.ts';

const plan = { account: 'claude-acct', price_usd: 200, period: 'month' as const, note: 'Max', set_at: 500, set_by_uid: 1000, revision: 4 };
const list = { plan_revision: 6, evaluated_at: 900, writes_enabled: true, can_write: false,
  accounts: [{ account: 'claude-acct', plan }, { account: 'glm-acct', plan: null }], plans: [plan] };

test('plan_list decodes into per-account plans with the write capability', () => {
  const view = parsePlanList(list);
  assert.equal(view.revision, 6);
  assert.equal(view.canWrite, false);
  assert.deepEqual(view.accounts, ['claude-acct', 'glm-acct']);
  assert.deepEqual(view.plans.get('claude-acct'), { priceUsd: 200, period: 'month', note: 'Max', setAt: 500, revision: 4 });
  assert.equal(view.plans.get('glm-acct'), undefined);
  assert.equal(planView({ ...list, writes_enabled: true, can_write: true }).canWrite, true);
  assert.throws(() => parsePlanList({ ...list, plan_revision: -1 }));
  assert.throws(() => parsePlanList({ ...list, plans: [{ ...plan, period: 'week' }] }));
});

test("a snapshot account's plan is read tolerantly: absent, null, unreadable or well-formed", () => {
  assert.equal(producerAccountPlan(undefined), undefined);
  assert.equal(producerAccountPlan(null), null);
  assert.equal(producerAccountPlan({ price_usd: 'x' }), undefined);
  assert.equal(producerAccountPlan({ price_usd: 0, period: 'month', set_at: 1, revision: 1 }), undefined);
  assert.equal(producerAccountPlan({ price_usd: 5, period: 'month', set_at: 1, revision: -1 }), undefined);
  assert.deepEqual(producerAccountPlan({ price_usd: 200, period: 'month', set_at: 500, revision: 4 }), { priceUsd: 200, period: 'month', note: null, setAt: 500, revision: 4 });
  const raw = snapshotOf(pace as unknown as QuotaPace) as { accounts: Record<string, unknown>[] };
  assert.ok(raw.accounts.every(account => !('plan' in account)), 'the fixture carries no plan');
  Object.assign(raw.accounts[0]!, { plan: { price_usd: 12.5, period: 'month', set_at: 7, revision: 2 } });
  Object.assign(raw.accounts[1]!, { plan: null });
  Object.assign(raw.accounts[2]!, { plan: { price_usd: 'nope' } });
  const decoded = quotaSnapshot(raw).accounts;
  assert.deepEqual(decoded[0]!.plan, { priceUsd: 12.5, period: 'month', note: null, setAt: 7, revision: 2 });
  assert.equal(decoded[1]!.plan, null);
  assert.ok(!('plan' in decoded[2]!), 'an unreadable plan is missing, not an error');
  assert.ok(decoded.slice(3).every(account => !('plan' in account)), 'an absent plan stays absent');
});

test('the v1 HTTP plan DTO converts to the same view', () => {
  assert.deepEqual(httpAccountPlan({ priceUsd: 200, period: 'month', setAtMs: 500000, revision: 4 }), { priceUsd: 200, period: 'month', note: null, setAt: 500, revision: 4 });
  assert.equal(httpAccountPlan(null), null);
  assert.equal(httpAccountPlan(undefined), undefined);
  assert.equal(httpAccountPlan({ priceUsd: 'nope' }), undefined);
});
