/** Failed credential probes (Agent Quota 0.5.2) in the terminal: the account card, the Overview rows and the attention line. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { quotaStatus } from '../src/quota.ts';
import { quotaSnapshot } from '../src/quota.ts';
import { BADGE_TONE, attentionLine, overviewRows, quotaRows, type Row } from '../src/quota-view.ts';
import { pace, snapshotOf } from './quota-pace-fixture.ts';

const NOW = pace.evaluatedAt;
const LOGOUT = { source: 'fixture-source', code: 'credential_logged_out', since: NOW - 3600, updated_at: NOW - 60, login_hint: 'run /login' };

/** The fixture snapshot with failures on chosen accounts; an older service has none. */
function snapshotWith(failures: Record<string, unknown[]> = {}) {
  const raw = snapshotOf(pace) as { accounts: Record<string, unknown>[] };
  for (const account of raw.accounts) if (failures[account.account as string]) account.probe_failures = failures[account.account as string];
  return quotaSnapshot(raw);
}
const text = (rows: Row[]) => rows.map(row => row.spans.map(item => item.text).join('')).join('\n');
/** The card of one account: its header (carrying the account name) to the next blank-led card. */
function card(rows: Row[], name: string) {
  const start = rows.findIndex(row => row.card && row.spans.some(item => item.text.trim() === name));
  assert.ok(start >= 0, `a card for ${name}`);
  let end = start + 1;
  while (end < rows.length && rows[end]!.card) end++;
  return rows.slice(start, end);
}

test('a logged-out account says so in its card, with the login hint, instead of "stale"', () => {
  const body = text(card(quotaRows(snapshotWith({ 'acct-claude': [LOGOUT] }), NOW, 140, pace), 'acct-claude'));
  assert.match(body, /\[LOGGED OUT\]/);
  assert.match(body, /! Logged out since \d\d:\d\d — sign in again · run \/login/);
  assert.match(body, /collection failing · figures may be out of date/);
  assert.doesNotMatch(body, /sample is stale|· stale/);
  assert.doesNotMatch(body, /\[(BURN FIRST|EVEN PACE|CONSERVE)\]/, 'the failure replaces the pace badge');
});

test('other codes read as a collection failure with their reason', () => {
  const body = text(card(quotaRows(snapshotWith({ 'acct-claude': [{ code: 'credential_expired', since: NOW - 7200 }] }), NOW, 140, pace), 'acct-claude'));
  assert.match(body, /\[FAILING\]/);
  assert.match(body, /! Collection failing: credential expired since \d\d:\d\d/);
  assert.equal(BADGE_TONE.FAILING, 'error');
  assert.equal(BADGE_TONE['LOGGED OUT'], 'error');
});

test('only the windows of the failing source are dimmed; the rest keep their reading', () => {
  const rows = quotaRows(snapshotWith({ 'acct-claude': [{ ...LOGOUT, source: 'other-source' }] }), NOW, 140, pace);
  // No window carries that source, so every window of the account is treated as failing.
  assert.match(text(card(rows, 'acct-claude')), /collection failing/);
  assert.doesNotMatch(text(card(rows, 'acct-glm')), /collection failing|LOGGED OUT/);
});

test('without the field (an older Quota) nothing changes', () => {
  const plain = text(quotaRows(snapshotWith(), NOW, 140, pace));
  assert.doesNotMatch(plain, /LOGGED OUT|FAILING|Logged out|Collection failing/);
  assert.equal(attentionLine(snapshotWith(), null, NOW), null);
});

test('the Overview leads with the failing account and the attention line names every failing account', () => {
  const snapshot = snapshotWith({ 'acct-codex': [LOGOUT], 'acct-glm': [{ code: 'external_probe_failed', since: NOW - 600 }] });
  const rows = overviewRows(snapshot, NOW, 10, pace);
  assert.deepEqual(rows.slice(0, 2).map(row => row.badge), ['LOGGED OUT', 'FAILING']);
  const line = attentionLine(snapshot, null, NOW)!;
  assert.match(line, /^Needs attention: Codex \(ChatGPT\) — logged out since \d\d:\d\d; Z\.AI GLM — collection failing since \d\d:\d\d$/);
  const legacy = overviewRows(snapshot, NOW, 10);
  assert.equal(legacy[0]!.badge, 'LOGGED OUT', 'failing accounts lead without a pace view too');
});

test('the status names accounts the snapshot does not', () => {
  const status = quotaStatus({ status: 'running', probe_failures: [{ account: 'acct-gone', provider: 'claude', source: 's', code: 'credential_logged_out', since: NOW - 60, updated_at: NOW }] });
  assert.match(attentionLine(snapshotWith(), status, NOW)!, /^Needs attention: Claude subscription — logged out since/);
});

test('the technical details list each failure with its code and age', async () => {
  const { quotaLines } = await import('../src/quota.ts');
  const lines = quotaLines(snapshotWith({ 'acct-claude': [LOGOUT] }), quotaStatus({ status: 'running', probe_failures: [{ ...LOGOUT, account: 'acct-claude', provider: 'claude' }] }), NOW).map(line => line.text);
  assert.equal(lines.filter(line => /probe failure .*credential_logged_out · since 1h 0m ago/.test(line)).length, 2);
});
