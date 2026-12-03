/** Renders the owner priority chip, inline editor, history and the owner exclusion text in both interface languages. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import { priorityAudit } from '@agent-hub/domain';
import { LocaleProvider } from '../../i18n';
import { paceOrderView, parsePriorityList } from '../../../packages/view-model/src/index';
import { pace } from '../../../terminal/test/quota-pace-fixture.ts';

// The shared web client binds a same-origin base URL at module load; the renderer needs no network.
Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { paceExclusion, QuotaOrder } = await import('../pace');
const { PriorityChip, PriorityEditor, PriorityHistory, priorityFactor } = await import('../priority');
const { english, translations } = await import('../strings');

/** 3 Dec 2026 01:00 local time; the until-reset rule ends at 04:59 the same day. */
const now = new Date(2026, 11, 3, 1, 0).getTime() / 1000;
const resetAt = new Date(2026, 11, 3, 4, 59).getTime() / 1000;
const rule = { provider: 'glm', multiplier: 2, excluded: false, expiry: 'until_reset', expires_at: resetAt, reason: 'burn before reset',
  set_at: now - 60, set_by_uid: 1000, revision: 4, status: 'active' };
const list = { priority_revision: 5, evaluated_at: now, writes_enabled: true, can_write: true,
  providers: [{ provider: 'claude', until_reset_at: null }, { provider: 'glm', until_reset_at: resetAt }],
  rules: [rule, { ...rule, provider: 'claude', multiplier: null, excluded: true, expiry: 'forever', expires_at: null, reason: null, revision: 5 }] };
const view = parsePriorityList(list, now);

/** Renders in Russian by default and in English when the local preference says so. */
function render(element: ReactElement, locale: 'ru' | 'en' = 'ru') {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => locale, setItem() {} }, configurable: true });
  // Other test files share this process and expect their own locale default.
  try { return renderToStaticMarkup(<LocaleProvider>{element}</LocaleProvider>); }
  finally { if (previous) Object.defineProperty(globalThis, 'localStorage', previous); else delete (globalThis as { localStorage?: unknown }).localStorage; }
}

test('an active rule shows as a compact chip with a local expiry or "forever"', () => {
  assert.match(render(<PriorityChip rule={view.rules.get('glm')!} now={now} />), />×2 · до 04:59</);
  assert.match(render(<PriorityChip rule={view.rules.get('claude')!} now={now} />), />не использовать · навсегда</);
  assert.match(render(<PriorityChip rule={view.rules.get('claude')!} now={now} />, 'en'), />do not use · forever</);
  assert.match(render(<PriorityChip rule={{ ...view.rules.get('glm')!, expiresAt: resetAt + 86400 }} now={now} />), />×2 · до 4 дек\.?,? 04:59</);
  assert.equal(priorityFactor(0.75, 'ru-RU'), '×0,75');
  assert.equal(priorityFactor(1.5, 'en-GB'), '×1.5');
});

test('the order row carries the chip next to the name while the badge column keeps its place', () => {
  const order = paceOrderView(pace, pace.evaluatedAt);
  const html = render(<QuotaOrder order={order} row={provider => provider === 'claude'
    ? { chip: <PriorityChip rule={view.rules.get('claude')!} now={now} />, action: <button type="button">edit</button> } : {}} />);
  assert.match(html, /web-quota-order-head"><strong>Подписка Claude<\/strong><span class="web-priority-chip" data-kind="excluded"[^>]*>не использовать · навсегда<\/span>/);
  const states = [...html.matchAll(/web-quota-order-state">([\s\S]*?)<\/span><\/li>/g)].map(match => match[1]!.replace(/<[^>]+>/g, ''));
  assert.deepEqual(states, ['Дожечь· окно 7 дн.', 'Дожечь· окно 7 дн.', '', 'Беречь· месячное окно']);
});

test('the editor offers the factors, "do not use", three expiries, a reason and Save/Reset/Cancel', () => {
  const html = render(<PriorityEditor title="Z.AI GLM" rule={view.rules.get('glm')} untilResetAt={resetAt} now={now} busy={false} status={null}
    onSave={() => {}} onClear={() => {}} onCancel={() => {}} />);
  const options = [...html.matchAll(/role="radio" aria-checked="(true|false)"[^>]*>([^<]+)</g)].map(match => [match[2], match[1]]);
  assert.deepEqual(options, [['×0,5', 'false'], ['×0,75', 'false'], ['×1,5', 'false'], ['×2', 'true'], ['×3', 'false'], ['не использовать', 'false'],
    ['до сброса · 04:59', 'true'], ['на сутки', 'false'], ['навсегда', 'false']]);
  assert.match(html, /placeholder="Причина \(необязательно\)"[^>]*value="burn before reset"|value="burn before reset"[^>]*placeholder/);
  assert.match(html, />Сохранить<\/button>/);
  assert.match(html, />Сбросить<\/button>/);
  assert.match(html, />Отмена<\/button>/);
  // Without a fresh reset, "until reset" is unavailable and "for a day" is preselected.
  const noReset = render(<PriorityEditor title="Claude" rule={undefined} untilResetAt={null} now={now} busy={false} status={null}
    onSave={() => {}} onClear={undefined} onCancel={() => {}} />, 'en');
  assert.match(noReset, /aria-checked="false"[^>]*disabled=""[^>]*>until reset</);
  assert.match(noReset, /aria-checked="true"[^>]*>for a day</);
  assert.doesNotMatch(noReset, />Reset<\/button>/);
  assert.match(noReset, /<button[^>]*disabled=""[^>]*>Save<\/button>/, 'nothing to save before a choice');
});

test('the history lists time, provider, old → new, expiry and reason', () => {
  const { entries } = priorityAudit({ priority_revision: 5, evaluated_at: now, next_before: null, entries: [
    { id: 18, revision: 5, at: now - 30, actor_uid: 1000, request_id: 'x', action: 'set' as const, provider: 'claude', old: null,
      new: { ...rule, provider: 'claude', multiplier: null, excluded: true, expiry: 'forever' as const, expires_at: null, reason: null }, expired: false },
    { id: 17, revision: 4, at: now - 60, actor_uid: 1000, request_id: 'y', action: 'clear' as const, provider: 'glm',
      old: { ...rule, expiry: 'until_reset' as const }, new: null, expired: false },
  ] });
  const html = render(<PriorityHistory revision={5} now={now} entries={entries} onOpen={() => {}} />);
  assert.match(html, /<summary>История изменений<\/summary>/);
  assert.match(html, /00:59<\/time> · <strong>Подписка Claude<\/strong> · обычный → не использовать · навсегда/);
  assert.match(html, /<strong>Z\.AI GLM<\/strong> · ×2 → сброшено/);
  assert.match(render(<PriorityHistory revision={5} now={now} entries={[]} onOpen={() => {}} />, 'en'), /No changes/);
});

test('an owner exclusion is named in both languages, and every new string has both translations', () => {
  const ru = (key: string) => translations[key] ?? key, en = (key: string) => english[key] ?? key;
  const model = { eligibility: 'blocked', reason: 'owner_excluded', paceState: 'burn' };
  assert.equal(paceExclusion(model, ru), 'исключено владельцем');
  assert.equal(paceExclusion(model, en), 'excluded by owner');
  for (const key of Object.keys(translations).filter(key => key.startsWith('Priority '))) assert.ok(Object.hasOwn(english, key), key);
});
