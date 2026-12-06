/** Account identity (Agent Quota `identity`): tolerant, bounded decoding on both reads and through the v1 DTO. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { accountIdentity, IDENTITY_TEXT_MAX, quotaPace as decodePaceDto } from '../../domain/src/index.ts';
import { accountIdentityView, paceDto, projectQuotaPace, quotaPace, quotaSnapshot, projectQuotaSnapshot } from '../src/index.ts';
import { pace, paceAt, snapshotOf } from '../../../terminal/test/quota-pace-fixture.ts';

const full = { title: 'GLM Coding Pro', email: 'owner@example.com', organization: 'Example Org', plan: 'Team · Max 5x', source: 'claude-config' };

test('identity keeps the well-formed string fields and ignores everything else', () => {
  assert.deepEqual(accountIdentity(full), full);
  assert.deepEqual(accountIdentity({ email: '  owner@example.com ', extra: 1 }), { email: 'owner@example.com' });
  assert.deepEqual(accountIdentity({ email: 5, organization: '', plan: '   ', title: null, source: {} }), undefined);
  assert.equal(accountIdentity({ email: 'x'.repeat(IDENTITY_TEXT_MAX + 1) }), undefined, 'an over-long value is dropped, not truncated');
  assert.deepEqual(accountIdentity({ email: 'x'.repeat(IDENTITY_TEXT_MAX) }), { email: 'x'.repeat(IDENTITY_TEXT_MAX) });
  for (const bad of [undefined, null, 'owner@example.com', 7, [], [full], {}]) assert.equal(accountIdentity(bad), undefined);
});

test('a snapshot account carries its identity; a missing or unreadable one is simply absent', () => {
  const raw = snapshotOf(pace) as { accounts: Record<string, unknown>[] };
  Object.assign(raw.accounts[0]!, { identity: full });
  Object.assign(raw.accounts[1]!, { identity: { email: 'second@example.com', unknown_key: true } });
  Object.assign(raw.accounts[2]!, { identity: 'nope' });
  Object.assign(raw.accounts[3]!, { identity: null });
  const decoded = quotaSnapshot(raw).accounts;
  assert.deepEqual(decoded[0]!.identity, full);
  assert.deepEqual(decoded[1]!.identity, { email: 'second@example.com' });
  for (const index of [2, 3]) assert.ok(!('identity' in decoded[index]!), 'unreadable or null identity never fails the account');
  assert.ok(decoded.slice(4).every(account => !('identity' in account)), 'an absent identity stays absent');
});

test('a pace account carries its identity through the v1 DTO and back', () => {
  const marked = paceAt(pace.evaluatedAt, value => { Object.assign(value.accounts[0], { identity: full }); Object.assign(value.accounts[1], { identity: 3 }); });
  const view = quotaPace(marked);
  assert.deepEqual(view.accounts[0]!.identity, full);
  assert.ok(!('identity' in view.accounts[1]!));
  assert.ok(view.accounts.slice(2).every(account => !('identity' in account)));
  const dto = paceDto(view);
  assert.deepEqual(dto.accounts[0]!.identity, full);
  assert.deepEqual(projectQuotaPace(decodePaceDto(dto)), view);
});

test('the snapshot projection keeps identity across the v1 DTO', () => {
  const raw = snapshotOf(pace) as { accounts: Record<string, unknown>[] };
  Object.assign(raw.accounts[0]!, { identity: full });
  const parsed = quotaSnapshot(raw);
  const dto = { revision: parsed.revision, configRevision: parsed.configRevision, evaluatedAtMs: null, coverage: { ...parsed.coverage, lastCollectionAtMs: null },
    accounts: parsed.accounts.map(account => ({ ...account, models: [], windows: [], latches: [] })) };
  assert.deepEqual(projectQuotaSnapshot(dto as never).accounts[0]!.identity, full);
});

test('the display view is the owner title plus email, organization and plan in that order', () => {
  assert.deepEqual(accountIdentityView(full), { title: 'GLM Coding Pro', details: ['owner@example.com', 'Example Org', 'Team · Max 5x'] });
  assert.deepEqual(accountIdentityView({ email: 'a@example.com', plan: 'Pro' }), { title: null, details: ['a@example.com', 'Pro'] });
  assert.deepEqual(accountIdentityView({ title: 'Mine' }), { title: 'Mine', details: [] });
  assert.equal(accountIdentityView({ source: 'claude-config' }), null, 'the diagnostic source alone names nothing');
  assert.equal(accountIdentityView(undefined), null);
  assert.deepEqual(accountIdentityView(undefined, { email: 'p@example.com' }), { title: null, details: ['p@example.com'] }, 'pace fills in for a missing snapshot identity');
});
