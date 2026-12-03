/** Priority client: request shape, conflict and refusal mapping. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { PRIORITY_HEADER, PRIORITY_HEADER_VALUE } from '../../domain/src/index.ts';
import { HubHttpError } from '../src/index.ts';
import { createPriorityClient } from '../src/priority.ts';

const rule = { provider: 'glm', multiplier: 2, excluded: false, expiry: 'day', expires_at: 2000, reason: null, set_at: 1000, set_by_uid: 1000, revision: 4 };

/** A client whose fetch answers once with `status` and `body`, recording the request. */
function client(status: number, body: unknown) {
  const sent: { url: string; init: RequestInit }[] = [];
  const priority = createPriorityClient({ baseUrl: 'http://hub.test', fetch: async (url, init) => {
    sent.push({ url: String(url), init: init! });
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  } });
  return { priority, sent };
}

test('a write posts the body without the action to its route with the priority header', async () => {
  const { priority, sent } = client(200, { status: 'applied', request_id: 'r', provider: 'glm', priority_revision: 5, audit_id: 9, previous: null, rule, replayed: false });
  const result = await priority.write({ action: 'set', provider: 'glm', multiplier: 2, excluded: false, expiry: 'day', reason: null, expected_revision: 4 });
  assert.equal(result.kind, 'applied');
  assert.equal(sent[0]!.url, 'http://hub.test/api/v1/quota/priority/set');
  assert.equal((sent[0]!.init.headers as Record<string, string>)[PRIORITY_HEADER], PRIORITY_HEADER_VALUE);
  assert.deepEqual(JSON.parse(sent[0]!.init.body as string), { provider: 'glm', multiplier: 2, excluded: false, expiry: 'day', reason: null, expected_revision: 4 });
});

test('a 409 conflict returns the current revision; a refusal throws its machine code', async () => {
  const conflict = client(409, { status: 'conflict', request_id: 'r', provider: 'glm', expected_revision: 3, priority_revision: 5, rule, replayed: false });
  const result = await conflict.priority.write({ action: 'clear', provider: 'glm', expected_revision: 3 });
  assert.equal(result.kind, 'conflict');
  assert.equal(result.value.priority_revision, 5);
  const refused = client(422, { error: { code: 'reset_unavailable', message: 'x', retryable: false, requestId: 'abc' } });
  await assert.rejects(refused.priority.write({ action: 'clear', provider: 'glm', expected_revision: 3 }),
    (error: unknown) => error instanceof HubHttpError && error.code === 'reset_unavailable' && error.status === 422);
});

test('the audit read passes the cursor', async () => {
  const { priority, sent } = client(200, { priority_revision: 5, evaluated_at: 1, entries: [], next_before: null });
  await priority.audit(40);
  assert.equal(sent[0]!.url, 'http://hub.test/api/v1/quota/priority/audit?before=40');
});
