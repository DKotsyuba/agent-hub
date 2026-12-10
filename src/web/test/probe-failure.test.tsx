/** Failed credential probes (Agent Quota 0.5.2) on the Quota card, the Overview row and the attention row, in both languages. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import type { Overview } from '@agent-hub/domain';
import { LocaleProvider } from '../../i18n';
import { failingAccounts, paceAccount, quotaSnapshot, statusProbeFailures } from '../../../packages/view-model/src/index';
import { pace, snapshotOf } from '../../../terminal/test/quota-pace-fixture.ts';

Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { OverviewQuota, QuotaCard } = await import('../catalog');
const { ProbeFailureAttention } = await import('../probe-failure');
const { english, translations } = await import('../strings');

const now = pace.evaluatedAt * 1000;
const logout = { source: 'fixture-source', code: 'credential_logged_out', since: pace.evaluatedAt - 3600, updated_at: pace.evaluatedAt, login_hint: 'run /login' };

/** Renders in Russian by default and in English when the local preference says so. */
function render(element: ReactElement, locale: 'ru' | 'en' = 'ru') {
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => locale, setItem() {} }, configurable: true });
  return renderToStaticMarkup(<LocaleProvider>{element}</LocaleProvider>);
}
/** The primary display: everything outside the closed technical evidence disclosure. */
const primary = (html: string) => html.replace(/<details[\s\S]*?<\/details>/g, '');
/** The fixture snapshot with failures on chosen accounts. */
function snapshotWith(failures: Record<string, unknown[]> = {}) {
  const raw = snapshotOf(pace) as { accounts: Record<string, unknown>[] };
  for (const account of raw.accounts) if (failures[account.account as string]) account.probe_failures = failures[account.account as string];
  return quotaSnapshot(raw);
}
function card(account: string, failures: Record<string, unknown[]>, locale: 'ru' | 'en' = 'ru') {
  const snapshot = snapshotWith(failures);
  return render(<QuotaCard account={snapshot.accounts.find(item => item.account === account)!} title={account} now={now} pace={paceAccount(pace, account)} />, locale);
}

test('a logged-out card shows the Russian notice with the login hint and dims its numbers instead of "Устарело"', () => {
  const html = primary(card('acct-claude-stale', { 'acct-claude-stale': [logout] }));
  assert.match(html, /role="alert"[^>]*aria-label="Сбор данных не работает"/);
  assert.match(html, /<strong>Разлогинен с \d\d:\d\d — нужен вход<\/strong>/);
  assert.match(html, /Вход: run \/login/);
  assert.match(html, /<div class="web-quota-row" data-failing="true"/);
  assert.doesNotMatch(html, /data-stale/, 'the failure replaces the stale reading');
});

test('the English card reads "Logged out since HH:MM — sign in again"', () => {
  const html = primary(card('acct-claude', { 'acct-claude': [logout] }, 'en'));
  assert.match(html, /<strong>Logged out since \d\d:\d\d — sign in again<\/strong>/);
  assert.match(html, /Sign in: run \/login/);
});

test('another code reads as a collection failure with its reason and start', () => {
  const html = primary(card('acct-claude', { 'acct-claude': [{ code: 'credential_expired', since: pace.evaluatedAt - 600 }] }));
  assert.match(html, /<strong>Ошибка сбора данных: срок входа истёк · с \d\d:\d\d<\/strong>/);
  assert.doesNotMatch(html, /Разлогинен/);
  const unknown = primary(card('acct-claude', { 'acct-claude': [{ code: 'brand_new_code', since: pace.evaluatedAt - 600 }] }, 'en'));
  assert.match(unknown, /<strong>Collection failing: unknown error · since \d\d:\d\d<\/strong>/);
});

test('without probe_failures (an older Quota) the card is unchanged', () => {
  const html = primary(card('acct-claude-stale', {}));
  assert.doesNotMatch(html, /web-probe-failure|data-failing|Разлогинен/);
  assert.match(html, /data-stale="true"/, 'a stale window is still marked stale');
});

test('the Overview row dims the account and names the failure instead of the pace hint', () => {
  const summary: NonNullable<Overview['quota']> = { accounts: 7, known: 6, unknown: 1, exhausted: 1, stale: 1, lowest: null };
  const html = render(<OverviewQuota summary={summary} snapshot={snapshotWith({ 'acct-claude': [logout] })} pace={pace} now={now} />);
  assert.match(html, /data-failing=""/);
  assert.match(html, /web-probe-clause">разлогинен с \d\d:\d\d</);
  const plain = render(<OverviewQuota summary={summary} snapshot={snapshotWith()} pace={pace} now={now} />);
  assert.doesNotMatch(plain, /data-failing|web-probe-clause/);
});

test('one attention row lists every failing account and links to the first', () => {
  const failing = failingAccounts(snapshotWith({ 'acct-codex': [logout], 'acct-glm': [{ code: 'external_probe_failed', since: pace.evaluatedAt - 60 }] }).accounts, null)
    .map(item => ({ ...item, title: item.account }));
  const html = render(<ProbeFailureAttention accounts={failing} now={now} />);
  assert.equal(html.match(/web-probe-attention"/g)?.length, 1);
  assert.match(html, /href="\/quota\?account=acct-codex"/);
  assert.match(html, /Требуют внимания:<\/strong>[\s\S]*acct-codex — разлогинен с \d\d:\d\d[\s\S]*acct-glm — ошибка сбора с \d\d:\d\d/);
  assert.match(render(<ProbeFailureAttention accounts={failing} now={now} />, 'en'), /Needs attention:<\/strong>[\s\S]*acct-codex — logged out since \d\d:\d\d/);
  assert.equal(render(<ProbeFailureAttention accounts={[]} now={now} />), '');
  const fromStatus = failingAccounts([], { probeFailures: statusProbeFailures([{ ...logout, account: 'acct-x', provider: 'claude' }]) });
  assert.equal(fromStatus[0]!.account, 'acct-x');
});

test('every probe string exists in both languages', () => {
  const keys = Object.keys(english).filter(key => key.startsWith('Probe '));
  assert.ok(keys.length > 20);
  for (const key of keys) assert.ok(Object.hasOwn(translations, key), `Russian text for ${key}`);
  for (const key of Object.keys(translations).filter(key => key.startsWith('Probe '))) assert.ok(Object.hasOwn(english, key), `English text for ${key}`);
});
