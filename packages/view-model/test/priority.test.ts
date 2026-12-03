/** Owner priority rules as decoded from `priority_list` and seen at the page clock. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { activePriority, parsePriorityList, priorityState } from '../src/index.ts';

const rule = { provider: 'glm', multiplier: 2, excluded: false, expiry: 'until_reset', expires_at: 1000, reason: 'burn before reset',
  set_at: 500, set_by_uid: 1000, revision: 4, status: 'active' };
const list = { priority_revision: 6, evaluated_at: 900, writes_enabled: true, can_write: false,
  providers: [{ provider: 'claude', until_reset_at: 2000 }, { provider: 'glm', until_reset_at: null }],
  rules: [rule, { ...rule, provider: 'claude', multiplier: null, excluded: true, expiry: 'forever', expires_at: null, reason: null, revision: 6 },
    { ...rule, provider: 'old', status: 'expired', expires_at: 800 }] };

test('priority_list decodes into per-provider rule states with the write capability', () => {
  const view = parsePriorityList(list, 900);
  assert.equal(view.revision, 6);
  assert.equal(view.writesEnabled, true);
  assert.equal(view.canWrite, false);
  assert.deepEqual(view.providers, [{ provider: 'claude', untilResetAt: 2000 }, { provider: 'glm', untilResetAt: null }]);
  assert.deepEqual(view.rules.get('glm'), { provider: 'glm', state: { kind: 'multiplier', multiplier: 2 }, expiry: 'until_reset', expiresAt: 1000,
    reason: 'burn before reset', active: true });
  assert.deepEqual(view.rules.get('claude')?.state, { kind: 'excluded' });
  assert.equal(view.rules.get('old')?.active, false);
  assert.equal(activePriority(view, 'claude')?.expiresAt, null);
  assert.equal(activePriority(view, 'old'), undefined);
  assert.equal(activePriority(view, 'codex'), undefined);
});

test('a rule stops applying at its end by the page clock, and can_write needs writes enabled', () => {
  const later = parsePriorityList(list, 1000);
  assert.equal(activePriority(later, 'glm'), undefined);
  assert.ok(activePriority(later, 'claude'));
  assert.equal(parsePriorityList({ ...list, writes_enabled: false, can_write: true }, 900).canWrite, false);
});

test('states: exclusion overrides a factor, no rule is normal, and malformed payloads are refused', () => {
  assert.deepEqual(priorityState({ excluded: true, multiplier: 2 }), { kind: 'excluded' });
  assert.deepEqual(priorityState(null), { kind: 'normal' });
  assert.deepEqual(priorityState({ excluded: false, multiplier: 0.75 }), { kind: 'multiplier', multiplier: 0.75 });
  assert.throws(() => parsePriorityList({ ...list, priority_revision: -1 }, 0));
  assert.throws(() => parsePriorityList({ ...list, rules: [{ ...rule, expiry: 'week' }] }, 0));
  assert.throws(() => parsePriorityList({ ...list, can_write: undefined }, 0));
});
