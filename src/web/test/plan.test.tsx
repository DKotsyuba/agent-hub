/** Renders the owner plan price line, inline editor and the card placement in both interface languages. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import { LocaleProvider } from '../../i18n';
import { parsePlanList, quotaSnapshot } from '../../../packages/view-model/src/index';
import { pace, snapshotOf } from '../../../terminal/test/quota-pace-fixture.ts';

// The shared web client binds a same-origin base URL at module load; the renderer needs no network.
Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { QuotaCard } = await import('../catalog');
const { PlanEditor, PlanLine, planPriceText } = await import('../plan');
const { english, translations } = await import('../strings');

const plan = { account: 'acct-claude', price_usd: 200, period: 'month' as const, note: 'Max', set_at: 500, set_by_uid: 1000, revision: 4 };
const list = { plan_revision: 4, evaluated_at: 900, writes_enabled: true, can_write: true,
  accounts: [{ account: 'acct-claude', plan }, { account: 'acct-glm', plan: null }], plans: [plan] };
const view = parsePlanList(list);
const snapshot = quotaSnapshot(snapshotOf(pace));
const none = { reload: () => {} };

/** Renders in Russian by default and in English when the local preference says so. */
function render(element: ReactElement, locale: 'ru' | 'en' = 'ru') {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => locale, setItem() {} }, configurable: true });
  try { return renderToStaticMarkup(<LocaleProvider>{element}</LocaleProvider>); }
  finally { if (previous) Object.defineProperty(globalThis, 'localStorage', previous); else delete (globalThis as { localStorage?: unknown }).localStorage; }
}

test('the plan line shows the monthly price, or a muted note that none is set', () => {
  const line = render(<PlanLine account="acct-claude" title="Claude" view={view} snapshotPlan={undefined} {...none} onSaved={() => {}} />);
  assert.match(line, /web-plan-line" data-set="true"[^>]*><span>Подписка:<\/span><span class="web-plan-price"[^>]*>\$200\/мес<\/span>/);
  assert.match(line, /aria-label="Изменить цену подписки · Claude"/);
  const unset = render(<PlanLine account="acct-glm" title="GLM" view={view} snapshotPlan={undefined} {...none} onSaved={() => {}} />, 'en');
  assert.match(unset, /<span>Subscription:<\/span><span class="web-muted">subscription price not set<\/span>/);
  assert.match(unset, /aria-label="Change subscription price · GLM"/);
  assert.equal(planPriceText({ priceUsd: 199.5, period: 'month' }, { label: (key: string) => translations[key] ?? key, tag: 'ru-RU' }), '$199,5/мес');
  assert.equal(planPriceText({ priceUsd: 199.5, period: 'month' }, { label: (key: string) => english[key] ?? key, tag: 'en-GB' }), '$199.5/mo');
});

test('without a plan read the line shows the snapshot plan or nothing; the edit button needs the write capability', () => {
  const snapshotPlan = { priceUsd: 12.5, period: 'month' as const, note: null, setAt: 5, revision: 1 };
  const shown = render(<PlanLine account="acct-claude" title="Claude" view={null} snapshotPlan={snapshotPlan} {...none} onSaved={() => {}} />);
  assert.match(shown, /\$12,5\/мес/);
  assert.doesNotMatch(shown, /web-priority-edit/, 'no write capability, no editor');
  const readOnly = parsePlanList({ ...list, can_write: false });
  assert.doesNotMatch(render(<PlanLine account="acct-claude" title="Claude" view={readOnly} snapshotPlan={undefined} {...none} onSaved={() => {}} />), /web-priority-edit/);
  const unknown = parsePlanList({ ...list, accounts: [] });
  assert.doesNotMatch(render(<PlanLine account="acct-claude" title="Claude" view={unknown} snapshotPlan={undefined} {...none} onSaved={() => {}} />), /web-priority-edit/,
    'an account Agent Quota does not know is not editable');
  assert.match(render(<PlanLine account="acct-glm" title="GLM" view={view} snapshotPlan={undefined} {...none} onSaved={() => {}} />), /web-priority-edit/,
    'an account without a plan gets the editor');
});

test('the editor has a price in USD per month, an optional note and Save/Clear/Cancel', () => {
  const plan = view.plans.get('acct-claude')!;
  const html = render(<PlanEditor title="Z.AI GLM" plan={plan} busy={false} status={null} onSave={() => {}} onClear={() => {}} onCancel={() => {}} />);
  assert.match(html, /role="group" aria-label="Изменить цену подписки · Z\.AI GLM"/);
  assert.match(html, /<span>Цена, \$ в месяц<\/span><input[^>]*type="number"[^>]*>/);
  assert.match(html, /value="200"/);
  assert.match(html, /<span>Комментарий \(необязательно\)<\/span><input[^>]*value="Max"/);
  assert.match(html, />Сохранить<\/button>/);
  assert.match(html, />Убрать цену<\/button>/);
  assert.match(html, />Отмена<\/button>/);
  const empty = render(<PlanEditor title="GLM" plan={null} busy={false} status={null} onSave={() => {}} onClear={undefined} onCancel={() => {}} />, 'en');
  assert.match(empty, /<button[^>]*disabled=""[^>]*>Save<\/button>/, 'nothing to save before a price');
  assert.doesNotMatch(empty, />Clear price<\/button>/);
  // Every new string has both translations.
  for (const key of Object.keys(translations).filter(key => key.startsWith('Plan '))) assert.ok(Object.hasOwn(english, key), key);
});

test('every account card carries the plan line first, observe-only accounts included', () => {
  const account = snapshot.accounts[0]!;
  const html = render(<QuotaCard account={account} title="T" now={900000} plans={{ view, failed: false, reload: () => {} }} onPlanSaved={() => {}} />);
  assert.match(html, /web-panel-body"><p class="web-plan-line"[^>]*><span>Подписка:<\/span><span class="web-plan-price"[^>]*>\$200\/мес</);
  // An account without a plan shows the muted note next to the editor button.
  const unpriced = render(<QuotaCard account={{ ...account, account: 'acct-glm' }} title="T" now={900000} plans={{ view, failed: false, reload: () => {} }} />);
  assert.match(unpriced, /web-panel-body"><p class="web-plan-line"[^>]*><span>Подписка:<\/span><span class="web-muted">цена подписки не указана<\/span><button type="button" class="web-priority-edit"/);
  const bare = render(<QuotaCard account={account} title="T" now={900000} />, 'en');
  assert.match(bare, /Subscription:<\/span><span class="web-muted">subscription price not set<\/span>/);
  assert.doesNotMatch(bare, /web-priority-edit/);
});
