/** Failed credential probes (Agent Quota 0.5.2): tolerant parsing, the Hub DTO round trip and the attention list. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { accountProbeFailures, statusProbeFailures as statusDto } from '../../domain/src/index.ts';
import { failingAccounts, failureClause, failureHeadline, failureView, leadFailure, probeFailures, projectProbeFailures, projectQuotaSnapshot,
  projectQuotaStatus, quotaSnapshot, quotaStatus, statusProbeFailures } from '../src/index.ts';
import { pace, snapshotOf } from '../../../terminal/test/quota-pace-fixture.ts';

const out = { source: 'claude-oauth-usage', code: 'credential_logged_out', since: 1796209200, updated_at: 1796212500, login_hint: 'run /login' };

test('wire failures keep the well-formed entries and drop everything else', () => {
  assert.deepEqual(probeFailures([out]), [{ code: 'credential_logged_out', since: 1796209200, source: 'claude-oauth-usage', updatedAt: 1796212500, loginHint: 'run /login' }]);
  assert.deepEqual(probeFailures([{ code: 'external_probe_failed', since: 5 }]), [{ code: 'external_probe_failed', since: 5, source: null, updatedAt: null, loginHint: null }]);
  assert.deepEqual(probeFailures([{ code: '', since: 1 }, { code: 'x' }, { code: 'x', since: -1 }, { code: 'x', since: 'now' }, null, 3, []]), []);
  assert.equal(probeFailures([{ code: 'x', since: 1, login_hint: 'x'.repeat(201) }])[0]!.loginHint, null, 'an over-long hint is dropped');
  for (const bad of [undefined, null, 'x', 7, {}]) assert.deepEqual(probeFailures(bad), []);
});

test('the status names the account of each failure; a failure without one is dropped', () => {
  const [row] = statusProbeFailures([{ ...out, account: 'acct', provider: 'claude' }, { ...out }]);
  assert.equal(row!.account, 'acct');
  assert.equal(row!.provider, 'claude');
  assert.equal(statusProbeFailures([{ ...out }]).length, 0);
});

test('snapshot accounts carry failures; an older service without the field is unchanged', () => {
  const raw = snapshotOf(pace) as { accounts: Record<string, unknown>[] };
  Object.assign(raw.accounts[0]!, { probe_failures: [out] });
  Object.assign(raw.accounts[1]!, { probe_failures: 'nope' });
  const accounts = quotaSnapshot(raw).accounts;
  assert.equal(accounts[0]!.probeFailures![0]!.code, 'credential_logged_out');
  assert.ok(accounts.slice(1).every(account => !('probeFailures' in account)), 'absent or unreadable stays absent');
  assert.equal(quotaStatus({ status: 'running' }).probeFailures, undefined, 'a status without the field has none');
  assert.equal(quotaStatus({ status: 'running', probe_failures: [{ ...out, account: 'a', provider: 'claude' }] }).probeFailures![0]!.account, 'a');
});

test('failures cross the Hub DTO in milliseconds and come back as seconds', () => {
  const dto = accountProbeFailures([{ code: 'credential_logged_out', sinceMs: 1796209200000, source: 's', updatedAtMs: 1796212500000, loginHint: 'run /login' }, { code: 1 }])!;
  assert.equal(dto.length, 1);
  assert.deepEqual(projectProbeFailures(dto), [{ code: 'credential_logged_out', since: 1796209200, source: 's', updatedAt: 1796212500, loginHint: 'run /login' }]);
  assert.equal(accountProbeFailures([]), undefined);
  assert.equal(accountProbeFailures(undefined), undefined);
  assert.equal(statusDto([{ code: 'x', sinceMs: 1 }]), undefined, 'a status failure needs its account');
  const parsed = quotaSnapshot(snapshotOf(pace));
  const snapshot = { revision: 1, configRevision: null, evaluatedAtMs: null, coverage: { ...parsed.coverage, lastCollectionAtMs: null },
    accounts: parsed.accounts.slice(0, 1).map(account => ({ ...account, models: [], windows: [], latches: [], probeFailures: dto })) };
  assert.equal(projectQuotaSnapshot(snapshot as never).accounts[0]!.probeFailures![0]!.since, 1796209200);
  const status = { status: 'running', startedAtMs: null, sourceCount: null, lastCollectionAtMs: null, lastCollectionOk: null, external: [],
    probeFailures: statusDto([{ code: 'credential_expired', sinceMs: 5000, account: 'a' }]) };
  assert.equal(projectQuotaStatus(status as never).probeFailures![0]!.since, 5);
});

test('a logout is told apart from other failures and unknown codes are generic', () => {
  assert.deepEqual(failureView('credential_logged_out'), { kind: 'logged_out', reason: null });
  assert.deepEqual(failureView('credential_expired'), { kind: 'failing', reason: 'credential_expired' });
  assert.deepEqual(failureView('credential_refresh_unsupported_host (credential_refresh_policy_cache_unknown)'), { kind: 'failing', reason: 'credential_refresh_unsupported_host' });
  assert.deepEqual(failureView('something_new'), { kind: 'failing', reason: null });
  const now = 1796212800;
  assert.match(failureHeadline(probeFailures([out])[0]!, now), /^Logged out since \d\d:\d\d — sign in again$/);
  assert.match(failureHeadline(probeFailures([{ code: 'something_new', since: now - 60 }])[0]!, now), /^Collection failing: unknown error since \d\d:\d\d$/);
  assert.match(failureClause(probeFailures([out])[0]!, now), /^logged out since \d\d:\d\d$/);
});

test('the leading failure is a logout, then the longest-running one', () => {
  const [a, b, c] = probeFailures([{ code: 'external_probe_failed', since: 10 }, { code: 'credential_expired', since: 5 }, { code: 'credential_logged_out', since: 20 }]);
  assert.equal(leadFailure([a!, b!]), b);
  assert.equal(leadFailure([a!, b!, c!]), c);
  assert.equal(leadFailure([]), null);
});

test('failing accounts merge the snapshot with the status and lead with logouts', () => {
  const failing = failingAccounts([
    { account: 'a', probeFailures: probeFailures([{ code: 'external_probe_failed', since: 1 }]) },
    { account: 'b' },
  ], { probeFailures: statusProbeFailures([{ code: 'credential_logged_out', since: 9, account: 'c', provider: 'codex' }, { code: 'credential_expired', since: 1, account: 'a', provider: 'claude' }]) });
  assert.deepEqual(failing.map(item => [item.account, item.provider, item.count]), [['c', 'codex', 1], ['a', 'claude', 1]]);
  assert.deepEqual(failingAccounts([{ account: 'a' }], null), []);
  assert.deepEqual(failingAccounts([], undefined), []);
});
