/** Renders custom account names and model switches in both interface languages. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import { LocaleProvider } from '../../i18n';
import { labelView, modelSwitch, paceOrderView, parsePriorityList, quotaNames, quotaSnapshot } from '../../../packages/view-model/src/index';
import { pace, snapshotOf } from '../../../terminal/test/quota-pace-fixture.ts';

// The shared web client binds a same-origin base URL at module load; the renderer needs no network.
Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { QuotaCard } = await import('../catalog');
const { LabelEditor, LabelLine } = await import('../label');
const { ModelList, modelSwitchText } = await import('../priority');
const { QuotaOrder } = await import('../pace');
const { english, translations } = await import('../strings');

/** Renders in Russian by default and in English when the local preference says so. */
function render(element: ReactElement, locale: 'ru' | 'en' = 'ru') {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => locale, setItem() {} }, configurable: true });
  try { return renderToStaticMarkup(<LocaleProvider>{element}</LocaleProvider>); }
  finally { if (previous) Object.defineProperty(globalThis, 'localStorage', previous); else delete (globalThis as { localStorage?: unknown }).localStorage; }
}

const snapshot = quotaSnapshot(snapshotOf(pace));
const account = snapshot.accounts[0]!;
const id = account.account;
const stored = { account: id, label: '<img src=x> $& Мой', set_at: 1, set_by_uid: 1, revision: 1 };
const view = labelView({ label_revision: 1, writes_enabled: true, can_write: true, accounts: [{ account: id, label: stored }], labels: [stored] });
const source = { view, reload: () => {} };
const escaped = '&lt;img src=x&gt; $&amp; Мой';

test('a custom name replaces the card title as text and keeps the account id under it', () => {
  const html = render(<QuotaCard account={account} title="Claude" now={900000} labels={source} />);
  assert.ok(html.includes('<h2>' + escaped + '</h2>'), html.slice(0, 200));
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('web-account-id">' + id + '<'));
  assert.match(html, />Переименовать<\/button>/);
  const bare = render(<QuotaCard account={account} title="Claude" now={900000} />, 'en');
  assert.match(bare, /<h2>Claude<\/h2>/);
  assert.doesNotMatch(bare, /web-account-id/, 'an older Agent Quota changes nothing');
  const snapshotOnly = render(<QuotaCard account={{ ...account, label: 'From snapshot' }} title="Claude" now={900000} />, 'en');
  assert.match(snapshotOnly, /<h2>From snapshot<\/h2>/);
  assert.doesNotMatch(snapshotOnly, />Rename</, 'read-only');
});

test('without write permission the name line has no button; the editor offers save, remove and cancel', () => {
  const readOnly = { view: { ...view, canWrite: false }, reload: () => {} };
  assert.doesNotMatch(render(<LabelLine account={id} title="T" name="N" source={readOnly} onSaved={() => {}} />), /button/);
  const editor = render(<LabelEditor title="T" name="N" busy={false} status={null} onSave={() => {}} onClear={() => {}} onCancel={() => {}} />, 'en');
  assert.match(editor, /aria-label="Rename subscription · T"/);
  assert.match(editor, /<span>Custom name<\/span><input[^>]*value="N"/);
  for (const text of ['Save', 'Remove name', 'Cancel']) assert.ok(editor.includes('>' + text + '</button>'), text);
});

test('the order uses the name for a provider with one account only', () => {
  const order = paceOrderView(pace, pace.evaluatedAt);
  const named = { ...snapshot, accounts: snapshot.accounts.map(item => ({ ...item, label: 'Name of ' + item.account })) };
  const single = render(<QuotaOrder order={order} name={quotaNames(named).provider} />);
  assert.ok(single.includes('<strong>Name of acct-glm</strong>'));
  assert.ok(!single.includes('Name of acct-claude'), 'three accounts keep the provider title');
  const glm = named.accounts.find(item => item.account === 'acct-glm')!;
  const several = render(<QuotaOrder order={order} name={quotaNames({ ...named, accounts: [...named.accounts, { ...glm, account: 'second' }] }).provider} />);
  assert.ok(!several.includes('Name of acct-glm'));
});

const rule = { multiplier: null, excluded: true, expiry: 'forever', expires_at: null, set_at: 1, set_by_uid: 1, revision: 1 } as const;
const rules = parsePriorityList({ priority_revision: 1, evaluated_at: 100, writes_enabled: true, can_write: true,
  providers: [{ provider: 'glm', until_reset_at: null, models: ['glm-5.2'] }, { provider: 'codex', until_reset_at: null, models: ['gpt-6'] }],
  rules: [{ ...rule, provider: 'codex' }], model_rules: [{ ...rule, provider: 'glm', model: 'glm-5.2' }] }, 100);

test('a switched-off model is named with its end, and the provider rule wins in both languages', () => {
  const ru = { tag: 'ru-RU' as const, label: (key: string) => translations[key] ?? key }, en = { tag: 'en-GB' as const, label: (key: string) => english[key] ?? key };
  assert.equal(modelSwitchText(modelSwitch(rules, 'glm', 'glm-5.2'), 100, ru), 'выкл. · навсегда');
  assert.equal(modelSwitchText(modelSwitch(rules, 'glm', 'other'), 100, en), 'on');
  assert.equal(modelSwitchText(modelSwitch(rules, 'codex', 'gpt-6'), 100, en), 'off · provider rule');
  const list = (locale: 'ru' | 'en') => render(<ModelList models={[{ model: 'gpt-6', state: modelSwitch(rules, 'codex', 'gpt-6') }]} now={100} working={null} status={null}
    onChange={() => {}} />, locale);
  assert.match(list('en'), /provider is excluded \(forever\) and its rule wins/);
  assert.match(list('ru'), /Провайдер исключён \(навсегда\)/);
});

test('the model list shows one switch per model, the end of a switch-off and both durations', () => {
  const models = ['glm-5.2', 'other'].map(model => ({ model, state: modelSwitch(rules, 'glm', model) }));
  const html = render(<ModelList models={models} now={100} working="other" status={null} onChange={() => {}} />, 'en');
  assert.deepEqual([...html.matchAll(/role="switch" aria-checked="(true|false)"/g)].map(match => match[1]), ['false', 'true']);
  assert.match(html, /<small>off · until I switch it on again<\/small>/);
  for (const text of ['for 24 hours', 'until I switch it on again']) assert.ok(html.includes('>' + text + '</button>'), text);
  assert.equal([...html.matchAll(/aria-busy="true"/g)].length, 1, 'only the model being saved is busy');
  const readOnly = render(<ModelList models={models} now={100} working={null} status={null} onChange={undefined} />, 'en');
  assert.equal([...readOnly.matchAll(/role="switch"[^>]*disabled=""/g)].length, 2);
  assert.ok(!readOnly.includes('for 24 hours'), 'a reader has no duration to choose');
});

test('every new string has both languages', () => {
  for (const key of Object.keys(translations).filter(key => /^(Label|Model (on|off|switch|expiry|provider|switched))|^Rename$/.test(key))) assert.ok(Object.hasOwn(english, key), key);
});
