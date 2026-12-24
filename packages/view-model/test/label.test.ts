/** Owner account names and model switches as pages resolve them. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { labelWriteRequest, validLabel } from '../../domain/src/index.ts';
import { labelView, modelSwitch, parsePriorityList, quotaNames, quotaSnapshot } from '../src/index.ts';
import { pace, snapshotOf } from '../../../terminal/test/quota-pace-fixture.ts';

test('a name is 1-64 UTF-8 bytes without control or bidirectional characters, trimmed on write', () => {
  for (const good of ['My GLM', 'я'.repeat(32), 'x'.repeat(64), '<b>$&']) assert.ok(validLabel(good), good);
  for (const bad of ['', ' x', 'x'.repeat(65), 'я'.repeat(33), 'a\u0007', 'a\u200e', 'a\u2069']) assert.ok(!validLabel(bad), JSON.stringify(bad));
  assert.deepEqual(labelWriteRequest('set', { account: 'a', label: '  My  ', expected_revision: 0 }), { action: 'set', account: 'a', label: 'My', expected_revision: 0 });
  assert.throws(() => labelWriteRequest('clear', { account: 'a', label: 'x', expected_revision: 0 }));
});

test('a snapshot account carries its name; an unusable or missing one is left out', () => {
  const raw = structuredClone(snapshotOf(pace)) as { accounts: Record<string, unknown>[] };
  raw.accounts[0]!.label = 'Mine';
  raw.accounts[1]!.label = 'bad\u202ename';
  raw.accounts[2]!.label = null;
  const [named, bad, cleared, old] = quotaSnapshot(raw).accounts;
  assert.equal(named!.label, 'Mine');
  assert.ok(!('label' in bad!) && (old === undefined || !('label' in old)));
  assert.equal(cleared!.label, null);
});

test('a provider takes the name of its only account; a loaded label list wins over the snapshot', () => {
  const account = (id: string, label: string | null, provider: string) => ({ account: id, label, models: [{ provider }] });
  const snapshot = { accounts: [account('glm-1', 'My GLM', 'glm'), account('codex-1', 'A', 'codex'), account('codex-2', 'B', 'codex')],
    coverage: { sources: [] } } as unknown as Parameters<typeof quotaNames>[0];
  const names = quotaNames(snapshot);
  assert.equal(names.provider('glm'), 'My GLM');
  assert.equal(names.provider('codex'), null, 'several accounts keep the provider title');
  assert.equal(names.provider('claude'), null);
  assert.equal(names.account('codex-2'), 'B');
  const stored = labelView({ label_revision: 2, writes_enabled: true, can_write: true, labels: [],
    accounts: [{ account: 'glm-1', label: null }] });
  assert.equal(quotaNames(snapshot, stored).account('glm-1'), null, 'a cleared name hides the older snapshot one');
  assert.equal(quotaNames(snapshot, stored).account('codex-1'), 'A');
});

const rule = { multiplier: null, excluded: true, expiry: 'day', expires_at: 2000, set_at: 1, set_by_uid: 1, revision: 1, status: 'active' } as const;
const list = { priority_revision: 1, evaluated_at: 100, writes_enabled: true, can_write: true,
  providers: [{ provider: 'glm', until_reset_at: null, models: ['glm-5.2', 'glm-4.7'] }, { provider: 'codex', until_reset_at: null, models: ['gpt-6'] }],
  rules: [{ ...rule, provider: 'codex', expiry: 'forever' as const, expires_at: null }],
  model_rules: [{ ...rule, provider: 'glm', model: 'glm-5.2' }, { ...rule, provider: 'codex', model: 'gpt-6' }] };

test('model rules stay apart from provider rules, end on time, and the provider rule wins', () => {
  const view = parsePriorityList(list, 100);
  assert.equal(view.rules.has('glm'), false);
  assert.equal(modelSwitch(view, 'glm', 'glm-5.2').rule?.expiresAt, 2000);
  assert.deepEqual(modelSwitch(view, 'glm', 'glm-4.7'), { rule: undefined, providerRule: undefined });
  assert.ok(modelSwitch(view, 'codex', 'gpt-6').providerRule && modelSwitch(view, 'codex', 'gpt-6').rule);
  assert.equal(modelSwitch(parsePriorityList(list, 3000), 'glm', 'glm-5.2').rule, undefined, 'expired at the page clock');
});

test('an older list without model rules has no switches', () => {
  const { model_rules: _, ...older } = list;
  const view = parsePriorityList({ ...older, providers: [{ provider: 'glm', until_reset_at: null }] }, 100);
  assert.equal(view.modelRules, null);
  assert.equal(view.providers[0]!.models, undefined);
  assert.equal(modelSwitch(view, 'glm', 'glm-5.2').rule, undefined);
});
