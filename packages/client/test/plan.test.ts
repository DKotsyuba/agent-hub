/** Plan client: request shape, conflict and refusal mapping. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { PLAN_HEADER, PLAN_HEADER_VALUE } from '../../domain/src/index.ts';
import { HubHttpError } from '../src/index.ts';
import { createPlanClient } from '../src/plan.ts';

const plan = { account: 'claude-acct', price_usd: 200, period: 'month', note: null, set_at: 1000, set_by_uid: 1000, revision: 4 };

/** A client whose fetch answers once with `status` and `body`, recording the request. */
function client(status: number, body: unknown) {
  const sent: { url: string; init: RequestInit }[] = [];
  const created = createPlanClient({ baseUrl: 'http://hub.test', fetch: async (url, init) => {
    sent.push({ url: String(url), init: init! });
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  } });
  return { created, sent };
}

test('a write posts the body without the action to its route with the plan header', async () => {
  const { created, sent } = client(200, { status: 'applied', request_id: 'r', account: 'claude-acct', plan_revision: 5, audit_id: 9, previous: null, plan, replayed: false });
  const result = await created.write({ action: 'set', account: 'claude-acct', price_usd: 200, period: 'month', note: 'Max', expected_revision: 4 });
  assert.equal(result.kind, 'applied');
  assert.equal(sent[0]!.url, 'http://hub.test/api/v1/quota/plans/set');
  assert.equal((sent[0]!.init.headers as Record<string, string>)[PLAN_HEADER], PLAN_HEADER_VALUE);
  assert.deepEqual(JSON.parse(sent[0]!.init.body as string), { account: 'claude-acct', price_usd: 200, period: 'month', note: 'Max', expected_revision: 4 });
});

test('a 409 conflict returns the current revision; a refusal throws its machine code', async () => {
  const conflict = client(409, { status: 'conflict', request_id: 'r', account: 'claude-acct', expected_revision: 3, plan_revision: 5, plan, replayed: false });
  const result = await conflict.created.write({ action: 'clear', account: 'claude-acct', expected_revision: 3 });
  assert.equal(result.kind, 'conflict');
  assert.equal(result.value.plan_revision, 5);
  const refused = client(404, { error: { code: 'unknown_account', message: 'x', retryable: false, requestId: 'abc' } });
  await assert.rejects(refused.created.write({ action: 'clear', account: 'nope', expected_revision: 3 }),
    (error: unknown) => error instanceof HubHttpError && error.code === 'unknown_account' && error.status === 404);
});

test('the list is read from the base route and the audit read passes the cursor', async () => {
  const page = { plan_revision: 5, evaluated_at: 1, entries: [], next_before: null };
  const audit = client(200, page);
  await audit.created.audit(40);
  assert.equal(audit.sent[0]!.url, 'http://hub.test/api/v1/quota/plans/audit?before=40');
  const list = client(200, { plan_revision: 5, evaluated_at: 1, writes_enabled: true, can_write: false, accounts: [{ account: 'a', plan: null }], plans: [] });
  const read = await list.created.list();
  assert.equal(read.can_write, false);
  assert.equal(list.sent[0]!.url, 'http://hub.test/api/v1/quota/plans');
});
