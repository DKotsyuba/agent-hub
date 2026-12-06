/** Renders the Quota pace view over the documented producer fixture in both interface languages. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import { quotaPace as decodePaceDto, type Overview } from '@agent-hub/domain';
import { LocaleProvider } from '../../i18n';
import { createLocaleTools } from '../../locales';
import { accountTitle, paceAccount, paceDto, paceForSnapshot, paceOrderView, paceReserveView, paceWindowView, quotaPace, quotaSnapshot, quotaSummary,
  type PaceBinding, type PaceWindow, type QuotaPace } from '../../../packages/view-model/src/index';
import { pace, paceAt, snapshotOf } from '../../../terminal/test/quota-pace-fixture.ts';

// The shared web client binds a same-origin base URL at module load; the renderer needs no network.
Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { OverviewQuota, QuotaCard } = await import('../catalog');
const { paceForecast, paceRecentNote, PaceReserveLine, QuotaOrder, windowRate } = await import('../pace');
const { english, translations } = await import('../strings');
const { quotaAccountTitle } = await import('../model');

/** The producer evaluated the fixture at this second; every window's evidence is valid for 900 s more. */
const now = pace.evaluatedAt * 1000;

/** Renders in Russian by default and in English when the local preference says so. */
function render(element: ReactElement, locale: 'ru' | 'en' = 'ru') {
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => locale, setItem() {} }, configurable: true });
  return renderToStaticMarkup(<LocaleProvider>{element}</LocaleProvider>);
}

/** The primary display: everything outside the closed technical evidence disclosure. */
function primary(html: string) { return html.replace(/<details[\s\S]*?<\/details>/g, ''); }

/** Renders one account card; `withPace` null is a service without the pace view. */
function card(account: string, at = now, withPace: QuotaPace | null = pace, locale: 'ru' | 'en' = 'ru') {
  const snapshot = quotaSnapshot(snapshotOf(pace));
  return render(<QuotaCard account={snapshot.accounts.find(item => item.account === account)!} title={account} now={at}
    pace={paceAccount(withPace, account)} />, locale);
}

/** Colour tone of the badge whose text is `text`; fails when no badge carries that text. */
function tone(html: string, text: string) {
  const match = new RegExp(`data-tone="([a-z]+)"[^>]*>${text}<`).exec(html);
  assert.ok(match, `no badge reads "${text}"`);
  return match[1]!;
}

/** A copy of the fixture where the five-hour Claude window burns and the steady week holds the burn for both bindings: Agent Quota 0.4.7's report. */
function heldView(edit: (windows: PaceWindow[]) => void = () => {}): QuotaPace {
  const view = structuredClone(pace), claude = paceAccount(view, 'acct-claude')!, [session, week] = claude.windows;
  const ref = (item: PaceWindow) => ({ lane: item.lane, source: item.source, window: item.window });
  Object.assign(session!, { paceState: 'burn', reason: 'surplus_before_reset', surplus: 20, projectedLeft: 30 });
  Object.assign(week!, { paceState: 'steady', reason: 'on_pace' });
  for (const binding of claude.bindings) Object.assign(binding, { bindingWindow: ref(week!), suppressedBurnWindow: ref(session!), paceState: 'steady' });
  edit(claude.windows);
  return view;
}

/** The markup of one window row of a card, from its title to the next row. */
function rowOf(html: string, title: string) {
  const start = html.indexOf(`<strong>${title}</strong>`);
  assert.ok(start >= 0, `a row titled ${title}`);
  const end = html.indexOf('<div class="web-quota-row"', start);
  return html.slice(start, end < 0 ? undefined : end);
}

test('a burn window that the steady longer window holds reads «Сдержано» with a muted line, never a spending priority', () => {
  const view = heldView(), body = primary(card('acct-claude', now, view)), session = rowOf(body, 'Окно 5 ч');
  assert.equal(tone(session, 'Сдержано'), 'neutral');
  assert.match(session, /title="Расход сдержан: запас есть, но более длинное окно идёт ровно">Сдержано</);
  assert.match(session, /<p class="web-quota-forecast"[^>]*>запас есть, но окно 7 дн\. идёт ровно — дожигать не нужно<\/p>/);
  // No priority colour, priority word or leftover claim survives on the window; its balance, reset and burn rate stay.
  assert.doesNotMatch(session, /data-tone="priority"|Дожечь|приоритет расхода|сгорит при сбросе|выше равномерного/);
  assert.match(session, /web-quota-value">38\s%</);
  assert.match(session, /<div class="web-quota-bar" data-pace="held">/);
  assert.match(session, /aria-valuetext="38\s% · Расход сдержан: запас есть, но более длинное окно идёт ровно[^"]*"/);
  assert.match(session, /<div class="web-quota-row-meta"><time [^>]*>[^<]*2[^<]*<\/time><span>расход [^<]*%\/мин<\/span>/, 'the reset clock and the burn rate stay');
  // The week is simply even, and so are the models the held window governs: nothing in the card claims a priority.
  assert.doesNotMatch(rowOf(body, 'Окно 7 дн.'), /Сдержано/);
  assert.doesNotMatch(body, /data-tone="priority"|Дожечь|приоритет расхода/);
  // The same card reads "Held" in English.
  const english = primary(card('acct-claude', now, view, 'en'));
  assert.equal(tone(english, 'Held'), 'neutral');
  assert.match(english, /title="Spending priority held: a longer window is on pace, so there is no need to burn">Held</);
  assert.match(english, /<p class="web-quota-forecast"[^>]*>surplus, but the weekly window is on pace — no need to burn<\/p>/);
  assert.match(english, /aria-valuetext="38\s?% · Spending priority held[^"]*"/);
  assert.doesNotMatch(english, /Burn first|burn priority|data-tone="priority"|expires at reset/);
  // The Overview no longer ranks the account as a burn priority: it follows the accounts that burn, led by its even week.
  const summary: NonNullable<Overview['quota']> = { accounts: 7, known: 6, unknown: 1, exhausted: 1, stale: 1, lowest: null };
  const page = (paced: QuotaPace) => render(<OverviewQuota summary={summary} snapshot={quotaSnapshot(snapshotOf(pace))} pace={paced} now={now} />);
  const accounts = (html: string) => [...html.matchAll(/href="\/quota\?account=([^"]+)"/g)].map(match => match[1]);
  const overview = page(view);
  assert.deepEqual(accounts(overview), ['acct-codex-done', 'acct-opencode', 'acct-claude-low', 'acct-glm', 'acct-claude', 'acct-codex', 'acct-claude-stale']);
  const week = new RegExp('<a [^>]*href="/quota\\?account=acct-claude"[\\s\\S]*?</a>').exec(overview)![0];
  assert.match(week, /Окно 7 дн\./);
  assert.match(week, /до сброса 9 ч/);
  assert.doesNotMatch(week, /Сдержано|Дожечь|data-tone="priority"/);
  // With more left in the week the held window represents the account: the held badge, a neutral bar and its reset.
  const led = new RegExp('<a [^>]*href="/quota\\?account=acct-claude"[\\s\\S]*?</a>').exec(page(heldView(windows => Object.assign(windows[1]!, { remaining: 60, lastRemaining: 60 }))))![0];
  assert.match(led, /Окно 5 ч/);
  assert.equal(tone(led, 'Сдержано'), 'neutral');
  assert.match(led, /<span class="web-quota-bar" data-pace="held">/);
  assert.match(led, /до сброса 2 ч/);
  assert.doesNotMatch(led, /Дожечь|data-tone="priority"/);
});

test('the 13% / 9 h Claude window is a burn priority, never an orange "Средний"', () => {
  const body = primary(card('acct-claude'));
  assert.match(body, /data-tone="priority"[^>]*>Дожечь</);
  assert.match(body, /title="Приоритет расхода: лимит сгорит при сбросе"/);
  assert.match(body, /приоритет расхода · на ~8 % выше равномерного · сгорит при сбросе: ~10,3\s% · хватит до сброса/);
  assert.match(body, /Запас владельца 10\s% · выше на 3 %/);
  assert.doesNotMatch(body, /Средний/);
  assert.doesNotMatch(body, /data-tone="warning"/);
  assert.doesNotMatch(body, /Сократите частоту/);
  // The five-hour window on pace keeps its neutral state; the weekly balance stays 13 %.
  assert.equal(tone(body, 'Ровно'), 'neutral');
  assert.match(body, /web-quota-value">13\s%</);
  // The accessible value names the state and the even-pace point; colour is never the only signal.
  assert.match(body, /aria-valuetext="13\s% · Приоритет расхода: лимит сгорит при сбросе · Остаток при равномерном расходе [\d,]+\s%"/);
});

test('the same window reads "Burn first" in English', () => {
  const body = primary(card('acct-claude', now, pace, 'en'));
  assert.match(body, /data-tone="priority"[^>]*>Burn first</);
  assert.match(body, /title="Spending priority: the limit would expire unused at reset"/);
  // British English sets no space before the percent sign; Russian sets a narrow one.
  assert.match(body, /burn priority · ~8 % above even pace · ~10\.3\s?% expires at reset · lasts until reset/);
  assert.match(body, /Owner reserve 10\s?% · 3 % above/);
  assert.equal(tone(body, 'Even pace'), 'neutral');
  assert.doesNotMatch(body, /Medium/);
  assert.doesNotMatch(body, /data-tone="warning"/);
  assert.doesNotMatch(body, /Pace new requests/);
});

test('every state has its own label and colour, and each coloured badge carries its text', () => {
  const expect = (account: string, label: string, color: string, line: RegExp) => {
    const body = primary(card(account));
    assert.equal(tone(body, label), color, account);
    assert.match(body, line);
    // Every badge in that colour carries its text: one badge, one label.
    assert.equal((body.match(new RegExp(`web-status[^\\"]*" data-tone="${color}"`, 'g')) ?? []).length, body.split(`>${label}<`).length - 1,
      `${account}: ${color} badges`);
    return body;
  };
  expect('acct-claude', 'Дожечь', 'priority', /приоритет расхода · на ~8 %/);
  // Thin history keeps the priority and states that there is no forecast.
  expect('acct-glm', 'Дожечь', 'priority', /приоритет расхода · на ~24 % выше равномерного · прогноз пока неизвестен: мало истории/);
  expect('acct-opencode', 'Беречь', 'warning', /на ~67 % ниже равномерного · прогноз пока неизвестен: мало истории/);
  expect('acct-codex-done', 'Исчерпано', 'error', /Исчерпано · до сброса 1 ч/);
  expect('acct-codex', 'Ровно', 'neutral', /хватит до сброса/);
  // Unknown evidence is neutral and keeps its age. Its block is the producer's standing decision, not aged evidence.
  const unknown = expect('acct-claude-stale', 'Нет данных', 'neutral', /темп неизвестен · замер 4 ч назад/);
  assert.match(unknown, /Запас владельца не подтверждён: нет свежего остатка — новые запуски заблокированы/);
  assert.match(unknown, /web-quota-reserve" data-tone="warning"/);
});

test('the owner reserve is an independent label with its own exclusions', () => {
  const html = card('acct-claude-low'), body = primary(html);
  // The weekly window is still a burn priority while every start is blocked by the reserve.
  assert.equal(tone(body, 'Дожечь'), 'priority');
  assert.match(body, /Запас владельца 10\s%: ниже на 1 % — новые запуски заблокированы/);
  assert.match(body, /web-quota-reserve" data-tone="warning"/);
  assert.doesNotMatch(html, /Модели ·/);
  assert.match(html, /aria-label="Сведения"/);
  assert.doesNotMatch(body, /Средний/);
});

test('aged evidence becomes unknown, a latched exhaustion holds until its reset, and a run-out stays one', () => {
  const later = (seconds: number) => now + seconds * 1000;
  const aged = primary(card('acct-claude', later(960)));
  assert.doesNotMatch(aged, /Дожечь/);
  assert.doesNotMatch(aged, /data-tone="(priority|warning)"/);
  assert.match(aged, />Нет данных</);
  assert.match(aged, /темп неизвестен · замер 17 мин назад/);
  // The owner's threshold survives; the "clear" the aged evidence no longer proves does not.
  assert.match(aged, /Запас владельца 10\s%/);
  assert.doesNotMatch(aged, /выше на/);
  assert.doesNotMatch(aged, /web-quota-reserve" data-tone/);
  // The producer's reset clock outlives the evidence: it needs no balance and keeps counting.
  assert.match(aged, /web-quota-value">13\s%<\/span>[\s\S]*Сброс · через 9 часов/);
  assert.match(aged, /web-quota-value">38\s%<\/span>[\s\S]*Сброс · через 2 часа/);
  assert.doesNotMatch(aged, /Сброс неизвестен|выше равномерного|сгорит при сброса|хватит до сброса/, 'no pace or forecast survives its evidence');
  // A latch outlives its evidence validity (900 s) until the reset an hour after evaluation, in the row and the card header.
  const latched = card('acct-codex-done', later(1000));
  assert.equal(tone(primary(latched), 'Исчерпано'), 'error');
  assert.match(latched, /web-panel-actions"><span[^>]*data-tone="error"[^>]*>Исчерпано</);
  const reset = primary(card('acct-codex-done', (pace.evaluatedAt + 3660) * 1000));
  assert.doesNotMatch(reset, /Исчерпано/);
  assert.match(reset, />Нет данных</);
  assert.match(reset, /темп неизвестен · ждём замер после сброса/);

  const text = { ...createLocaleTools('ru'), label: (key: string) => translations[key] ?? key };
  const window = paceAccount(pace, 'acct-opencode')!.windows[0]!;
  const runningOut = { ...window, paceState: 'conserve' as const, reason: 'projected_runout', projection: 'reliable' as const, projectedLeft: -5, surplus: -9 };
  // A run-out keeps the warning colour and names how far behind even pace the window is.
  assert.equal(paceForecast(paceWindowView({ ...runningOut, runoutAt: pace.evaluatedAt + 7200 }, pace.evaluatedAt), text, pace.evaluatedAt), 'закончится через ~2 ч · темп с начала окна (за 12 д): 0,00083 %/мин · на ~9 % ниже равномерного');
  assert.equal(paceForecast(paceWindowView({ ...runningOut, runoutAt: pace.evaluatedAt - 60 }, pace.evaluatedAt), text, pace.evaluatedAt), 'закончится раньше сброса · темп с начала окна (за 12 д): 0,00083 %/мин · на ~9 % ниже равномерного');
  // A reliable projection that lasts and a thin one differ only by the forecast they may claim.
  const steady = { ...window, paceState: 'steady' as const, projection: 'reliable' as const, projectedLeft: 4, surplus: 1 };
  assert.equal(paceForecast(paceWindowView(steady, pace.evaluatedAt), text, pace.evaluatedAt), 'хватит до сброса');
});

test('the Overview orders accounts by what needs attention and shows the Claude account as a burn priority', () => {
  const summary: NonNullable<Overview['quota']> = { accounts: 7, known: 6, unknown: 1, exhausted: 1, stale: 1, lowest: null };
  const html = render(<OverviewQuota summary={summary} snapshot={quotaSnapshot(snapshotOf(pace))} pace={pace} now={now} />);
  const row = (account: string) => new RegExp(`<a [^>]*href="/quota\\?account=${account}"[\\s\\S]*?</a>`).exec(html)?.[0] ?? assert.fail(account);
  // Exhausted, then conserve, then burn by score, steady, and unknown evidence last.
  assert.deepEqual([...html.matchAll(/href="\/quota\?account=([^"]+)"/g)].map(match => match[1]),
    ['acct-codex-done', 'acct-opencode', 'acct-claude-low', 'acct-claude', 'acct-glm', 'acct-codex', 'acct-claude-stale']);
  // The weekly window, not the steady five-hour one, represents the Claude account.
  const claude = row('acct-claude');
  assert.match(claude, /Окно 7 дн\./);
  assert.doesNotMatch(claude, /Окно 5 ч/);
  assert.equal(tone(claude, 'Дожечь'), 'priority');
  assert.match(claude, /до сброса 9 ч/);
  assert.doesNotMatch(claude, /data-tone="warning"/);
  // Conserve warns; without a reliable run-out it stays short of the run-out colour.
  assert.equal(tone(row('acct-opencode'), 'Беречь'), 'warning');
  assert.match(row('acct-opencode'), /web-quota-bar" data-pace="conserve" data-tone="warn"/);
  assert.doesNotMatch(row('acct-opencode'), /data-tone="error"/);
  assert.match(row('acct-codex-done'), /Исчерпано · до сброса 1 ч/);
  // Unknown evidence is neutral, says so with its age, and keeps the producer's reset clock.
  const stale = row('acct-claude-stale');
  assert.equal(tone(stale, 'Нет данных'), 'neutral');
  assert.match(stale, /data-stale/);
  assert.match(stale, /title="Сброс[^"]*">темп неизвестен · до сброса 10 ч<\/span>/);
  assert.equal(stale.split('web-status').length - 1, 1, 'one badge per row');
  assert.doesNotMatch(row('acct-codex'), /web-status/);
  assert.doesNotMatch(html, /Средний/);
  // The same clock move as in the cards: every state but the latched exhaustion is unknown, which reorders the card.
  const late = (seconds: number) => render(<OverviewQuota summary={summary} snapshot={quotaSnapshot(snapshotOf(pace))} pace={pace} now={now + seconds * 1000} />);
  const aged = late(960);
  assert.deepEqual([...aged.matchAll(/href="\/quota\?account=([^"]+)"/g)].map(match => match[1]), ['acct-codex-done', 'acct-claude', 'acct-claude-low', 'acct-claude-stale', 'acct-glm', 'acct-codex', 'acct-opencode']);
  assert.match(aged, /data-tone="error"[^>]*>Исчерпано · до сброса 44 мин/);
  assert.equal(aged.split('data-tone="neutral" data-pace="unknown" title="Темп расхода неизвестен">Нет данных').length - 1, 6);
  assert.doesNotMatch(aged, /data-tone="(priority|warning)"/);
  assert.match(new RegExp('<a [^>]*href="/quota\\?account=acct-claude"[\\s\\S]*?</a>').exec(aged)![0], /темп неизвестен · до сброса 2 ч/);
  // A reset that passed is no countdown: the row waits for a sample.
  const passed = late(3660);
  assert.match(new RegExp('<a [^>]*href="/quota\\?account=acct-codex-done"[\\s\\S]*?</a>').exec(passed)![0], /title="Темп расхода неизвестен">Нет данных[\s\S]*темп неизвестен<\/span>/, 'the same short unknown text as the terminal');
});

test('the owner reserve line states the headroom held today, and a projection below it by the reset', () => {
  const base = paceAccount(pace, 'acct-claude')!.bindings[0]!;
  const line = (binding: Partial<PaceBinding>, fresh = true, locale: 'ru' | 'en' = 'ru') =>
    render(<PaceReserveLine fresh={fresh} reserve={paceReserveView({ ...paceAccount(pace, 'acct-claude')!, bindings: [{ ...base, ...binding }] })!} />, locale);
  const cleared = (headroom: number, projected: number) => ({ reserve: { threshold: 10, status: 'clear' as const, remaining: 10 + headroom, headroom, projectedHeadroom: projected } });
  assert.match(line(cleared(3, 0.3)), /^<p class="web-quota-reserve">Запас владельца 10\s% · выше на 3 %<\/p>$/);
  // The amount is the headroom now; the projection only says that it dips below the reserve by the reset.
  assert.match(line(cleared(3, -2)), /Запас владельца 10\s% · выше на 3 %, к сбросу будет ниже/);
  assert.doesNotMatch(line(cleared(3, -2)), /data-tone/);
  assert.match(line(cleared(3, -2), true, 'en'), /Owner reserve 10\s?% · 3 % above, below by reset/);
  assert.match(line(cleared(0.4, -2)), /Запас владельца 10\s% · на границе, к сбросу будет ниже/);
  assert.match(line(cleared(0.4, -2), true, 'en'), /Owner reserve 10\s?% · at the threshold, below by reset/);
  assert.match(line(cleared(0.4, 1)), /Запас владельца 10\s% · на границе<\/p>/);
  // Aged evidence proves no headroom: the owner's threshold stays, muted.
  assert.match(line(cleared(3, 0.3), false), /^<p class="web-quota-reserve">Запас владельца 10\s%<\/p>$/);
  // A block is never lifted by age and warns with its side of the threshold.
  // The producer's binding decides: a block is read from the bindings it blocked, never from the counter alone.
  const blocked = (headroom: number | null, reason: 'owner_reserve' | 'owner_reserve_unverified' = 'owner_reserve') => ({ eligibility: 'blocked' as const, reason,
    reserve: { threshold: 10, status: reason === 'owner_reserve' ? 'blocked' as const : 'unverified' as const, remaining: headroom === null ? null : 10 + headroom, headroom, projectedHeadroom: -1 } });
  assert.match(line(blocked(-1)), /data-tone="warning">Запас владельца 10\s%: ниже на 1 % — новые запуски заблокированы/);
  assert.match(line(blocked(0)), /data-tone="warning">Запас владельца 10\s%: на границе — новые запуски заблокированы/);
  assert.match(line(blocked(0), false, 'en'), /data-tone="warning">Owner reserve 10\s?%: at the threshold — new starts are blocked/);
  assert.match(line(blocked(null, 'owner_reserve_unverified'), false, 'en'), /data-tone="warning">Owner reserve unverified: no fresh balance — new starts are blocked/);
});

test('the Overview repeats the run-out forecast only for a row that does not already announce it', () => {
  const summaryFor = (account: string, window: string): NonNullable<Overview['quota']> => ({ accounts: 7, known: 6, unknown: 1, exhausted: 1, stale: 1, lowest: null,
    exhaustion: { account, window, lane: 'primary', atMs: now + 3_600_000, resetAtMs: now + 7_200_000, validUntilMs: now + 900_000 } });
  const page = (summary: NonNullable<Overview['quota']>) => render(<OverviewQuota summary={summary} snapshot={quotaSnapshot(snapshotOf(pace))} pace={pace} now={now} />);
  // A conserve row without a reliable projection does not cover the forecast.
  assert.match(page(summaryFor('acct-opencode', 'monthly')), /web-quota-overview-forecast[\s\S]*Прогноз исчерпания/);
  // An exhausted row already says it.
  assert.doesNotMatch(page(summaryFor('acct-codex-done', 'five_hour')), /web-quota-overview-forecast/);
});

test('the quota-only order leads with usable models and names every exclusion', () => {
  const html = render(<QuotaOrder order={paceOrderView(pace, pace.evaluatedAt)} />);
  assert.match(html, /Порядок по квоте/);
  assert.deepEqual([...html.matchAll(/web-quota-order-head"><strong>([^<]+)<\/strong>/g)].map(match => match[1]),
    ['Подписка Claude', 'Z.AI GLM', 'Codex (ChatGPT)', 'OpenCode Go']);
  assert.match(html, /data-tone="priority"[^>]*>Дожечь</);
  assert.match(html, /Claude Opus 5\.5 · Claude Sonnet 5\.5/);
  assert.match(html, /GLM-5\.4/);
  assert.match(html, /исключён: исчерпано/);
  assert.doesNotMatch(html, /Medium|Средний/);
  assert.equal(tone(html, 'Дожечь'), 'priority');
  assert.equal(tone(html, 'Беречь'), 'warning');
  assert.equal(html.split('data-tone="priority"').length - 1, 2, 'one badge per provider row: Claude and GLM');
  // The order ages with the window evidence: badges go, rank, scores and exclusions stay.
  const aged = render(<QuotaOrder order={paceOrderView(pace, pace.evaluatedAt + 900)} />);
  assert.doesNotMatch(aged.replace(/<ul class="web-quota-legend"[\s\S]*?<\/ul>/, ''), /data-tone|Дожечь|Беречь|Исчерпано<\/div>/);
  assert.match(aged, /исключён: исчерпано/);
  assert.deepEqual([...aged.matchAll(/web-quota-order-head"><strong>([^<]+)<\/strong>/g)].map(match => match[1]),
    ['Подписка Claude', 'Z.AI GLM', 'Codex (ChatGPT)', 'OpenCode Go']);
  // The producer's scores are technical details: a row names its rank, state and exclusions only.
  // The state badge sits in one fixed column per provider row; model lines carry no badges.
  const states = (page: string) => [...page.matchAll(/web-quota-order-state">([\s\S]*?)<\/span><\/li>/g)].map(match => match[1]!.replace(/<[^>]+>/g, ''));
  assert.deepEqual(states(html), ['Дожечьокно 7 дн.', 'Дожечьокно 7 дн.', '', 'Беречьмесячное окно']);
  assert.deepEqual(states(aged), ['', '', '', '']);
});

test('provider badges identify a five-hour or model-scoped binding in both locales', () => {
  const view = structuredClone(pace);
  const glm = paceAccount(view, 'acct-glm')!;
  const claude = paceAccount(view, 'acct-claude')!;
  const fiveHour = { ...glm.windows[0]!, window: 'five_hour' };
  const fable = { ...claude.windows.find(window => window.window === 'seven_day')!, lane: 'model:fable' };
  glm.windows.push(fiveHour);
  claude.windows.push(fable);
  glm.bindings[0]!.bindingWindow = fiveHour;
  claude.bindings[0]!.bindingWindow = fable;
  const order = paceOrderView(view, view.evaluatedAt);
  const ru = render(<QuotaOrder order={order} />);
  const en = render(<QuotaOrder order={order} />, 'en');
  assert.match(ru, /Дожечь<.*?>окно 5 ч</);
  assert.match(ru, /Дожечь<.*?>Fable · окно 7 дн\.</);
  assert.match(en, /Burn first<.*?>five-hour window</);
  assert.match(en, /Burn first<.*?>Fable · weekly window</);
});

test('burn per minute keeps two significant digits instead of flooring small rates, and zero stays exact', () => {
  const small = structuredClone(pace);
  paceAccount(small, 'acct-claude')!.windows.find(window => window.window === 'seven_day')!.burn = 0.9;
  assert.match(primary(card('acct-claude', now, small)), /расход ~0,015 %\/мин/);
  assert.match(primary(card('acct-claude', now, small, 'en')), /burn ~0\.015 %\/min/);
  paceAccount(small, 'acct-claude')!.windows.find(window => window.window === 'seven_day')!.burn = 74;
  assert.match(primary(card('acct-claude', now, small)), /расход ~1,2 %\/мин/);
  const zero = structuredClone(pace);
  paceAccount(zero, 'acct-claude')!.windows.find(window => window.window === 'seven_day')!.burn = 0;
  assert.match(primary(card('acct-claude', now, zero)), /расход ~0 %\/мин/);
  assert.match(primary(card('acct-claude', now, zero, 'en')), /burn ~0 %\/min/);
  assert.doesNotMatch(primary(card('acct-claude', now, zero)), /&lt;/);
});

test('a run-out forecast names the rate it rests on in percent per minute', () => {
  const text = { ...createLocaleTools('ru'), label: (key: string) => translations[key] ?? key };
  const window = paceAccount(pace, 'acct-opencode')!.windows[0]!;
  const runningOut = { ...window, paceState: 'conserve' as const, reason: 'projected_runout', projection: 'reliable' as const, projectedLeft: -5, surplus: -9, burn: 0.9, runoutAt: pace.evaluatedAt + 7200 };
  assert.match(paceForecast(paceWindowView(runningOut, pace.evaluatedAt), text, pace.evaluatedAt), /закончится через ~2 ч · при текущем темпе 0,015 %\/мин/);
  const none = paceForecast(paceWindowView({ ...runningOut, burn: 0 }, pace.evaluatedAt), text, pace.evaluatedAt);
  assert.doesNotMatch(none, /при текущем темпе/);
});

/** The Claude week of the fixture running out within two hours, with the rate evidence edited. */
function runOutWeek(edit: Partial<PaceWindow> & { clear?: boolean } = {}) {
  const { clear, ...fields } = edit;
  const week = { ...paceAccount(pace, 'acct-claude')!.windows.find(item => item.window === 'seven_day')!, paceState: 'conserve' as const, reason: 'projected_runout',
    projection: 'reliable' as const, projectedLeft: -5, surplus: -9, runoutAt: pace.evaluatedAt + 7200, ...fields };
  // Behind the even-spend marker, as `surplus` says: the red shortfall, not the fast-pace status.
  week.evenRemaining = fields.evenRemaining ?? (week.remaining ?? 0) + 9;
  if (clear) { delete week.rateCycle; delete week.rateRecent; delete week.rateBasis; }
  return week;
}

/** The Claude week as a run-out at `remaining` with the even-spend marker at 48 %, rendered as a card with the snapshot to match. */
function weekCard(remaining: number, locale: 'ru' | 'en' = 'ru') {
  const view = structuredClone(pace), claude = paceAccount(view, 'acct-claude')!;
  const index = claude.windows.findIndex(item => item.window === 'seven_day');
  claude.windows[index] = runOutWeek({ clear: true, remaining, lastRemaining: remaining, evenRemaining: 48, surplus: remaining - 48, burn: 1.2,
    runoutAt: pace.evaluatedAt + 2 * 86400 + 8 * 3600 });
  const snapshot = quotaSnapshot(snapshotOf(view));
  return primary(render(<QuotaCard account={snapshot.accounts.find(item => item.account === 'acct-claude')!} title="acct-claude" now={now}
    pace={claude} />, locale));
}

test('a projected run-out ahead of the even-spend marker reads «Быстрый темп»; behind it the red shortfall stays', () => {
  const ahead = rowOf(weekCard(66), 'Окно 7 дн.');
  assert.equal(tone(ahead, 'Быстрый темп'), 'fast');
  assert.match(ahead, /data-pace="fast"/);
  assert.doesNotMatch(ahead, /Не хватит до сброса|data-pace="exhausted"|data-tone="error"/);
  assert.match(ahead, /<p class="web-quota-forecast" data-pace="fast"[^>]*>при таком темпе закончится через ~2 д 8 ч · при текущем темпе 0,02 %\/мин/);
  assert.match(rowOf(weekCard(66, 'en'), 'Weekly window'), />Fast pace</);
  // On the marker is not yet past it; below it the existing red status returns.
  assert.equal(tone(rowOf(weekCard(48), 'Окно 7 дн.'), 'Быстрый темп'), 'fast');
  const behind = rowOf(weekCard(30), 'Окно 7 дн.');
  assert.equal(tone(behind, 'Не хватит до сброса'), 'error');
  assert.match(behind, /data-pace="exhausted"/);
  assert.match(behind, /<p class="web-quota-forecast" data-pace="exhausted"[^>]*>закончится через ~2 д 8 ч/);
  assert.doesNotMatch(behind, /Быстрый темп|data-pace="fast"/);
  // Without a projected run-out the window keeps its own status.
  const steady = rowOf(primary(card('acct-claude')), 'Окно 7 дн.');
  assert.doesNotMatch(steady, /Быстрый темп|Не хватит до сброса|data-pace="fast"/);
});

test('a run-out names the rate since the window began with its span, and a noticeably different recent rate as a second note', () => {
  const ru = { ...createLocaleTools('ru'), label: (key: string) => translations[key] ?? key };
  const en = { ...createLocaleTools('en'), label: (key: string) => english[key] ?? translations[key] ?? key };
  const at = pace.evaluatedAt, forecast = (window: PaceWindow, text = ru) => paceForecast(paceWindowView(window, at), text, at);
  const recent = (window: PaceWindow, text = ru) => paceRecentNote(windowRate(window), text);
  const week = runOutWeek({ burn: 0.38, rateCycle: { percentPerHour: 0.38, spanSeconds: 3 * 86400 + 14 * 3600 }, rateRecent: { percentPerHour: 1, spanSeconds: 86400 } });
  assert.equal(forecast(week), 'закончится через ~2 ч · темп с начала окна (за 3 д 14 ч): 0,0063 %/мин · на ~9 % ниже равномерного');
  assert.equal(recent(week), 'за последние 24 ч: 0,017 %/мин');
  assert.equal(forecast(week, en), 'runs out in ~2 h · rate since the window began (over 3 d 14 h): 0.0063 %/min · ~9 % below even pace');
  assert.equal(recent(week, en), 'over the last 24 h: 0.017 %/min');
  // A recent rate close to the cycle rate adds nothing; a much slower one is noted too.
  assert.equal(recent({ ...week, rateRecent: { percentPerHour: 0.4, spanSeconds: 86400 } }), null);
  assert.equal(recent({ ...week, rateRecent: { percentPerHour: 0.12, spanSeconds: 5 * 3600 } }), 'за последние 5 ч: 0,002 %/мин');
  // Little history on a week: the span is named and the estimate is flagged, with no second rate.
  const young = { ...week, rateCycle: { percentPerHour: 0.38, spanSeconds: 5 * 3600 }, rateRecent: { percentPerHour: 1, spanSeconds: 5 * 3600 } };
  assert.equal(forecast(young), 'закончится через ~2 ч · темп 0,0063 %/мин, оценка по последним 5 ч, данных пока мало · на ~9 % ниже равномерного');
  assert.equal(recent(young), null);
  assert.match(forecast(young, en), /rate 0\.0063 %\/min, estimated from the last 5 h, little data so far/);
  // A payload without the evidence reads exactly as before, in both languages.
  const old = runOutWeek({ burn: 0.38, clear: true });
  assert.equal(forecast(old), 'закончится через ~2 ч · при текущем темпе 0,0063 %/мин · на ~9 % ниже равномерного');
  assert.equal(forecast(old, en), 'runs out in ~2 h · at the current rate of 0.0063 %/min · ~9 % below even pace');
  assert.equal(recent(old), null);
  // Evidence that does not match the burn the projection uses never shows a second number.
  assert.match(forecast({ ...week, burn: 0.9 }), /при текущем темпе 0,015 %\/мин/);
  // A five-hour window measures both rates the same way: the span is named, there is no thin flag and no second rate.
  const session = { ...runOutWeek(), window: 'five_hour', periodSeconds: 18000, burn: 12, rateCycle: { percentPerHour: 12, spanSeconds: 1800 }, rateRecent: { percentPerHour: 30, spanSeconds: 1800 } };
  assert.equal(forecast(session), 'закончится через ~2 ч · темп с начала окна (за 30 мин): 0,2 %/мин · на ~9 % ниже равномерного');
  assert.equal(recent(session), null);
});

test('the Quota card shows the cycle basis and the recent note under a run-out, and nothing new for an older payload', () => {
  const run = (edit: (week: Record<string, any>) => void) => quotaPace(paceAt(pace.evaluatedAt, view => {
    const week = view.accounts[0].windows.find((item: Record<string, any>) => item.window === 'seven_day');
    Object.assign(week, { pace_state: 'conserve', reason_code: 'projected_runout', surplus_pp: -9, even_remaining_percent: 22, projected_left_pp: -5, runout_at: pace.evaluatedAt + 7200, burn_percent_per_hour: 0.38 });
    edit(week);
  }));
  const rate = (percent_per_hour: number, span_seconds: number) => ({ percent_per_hour, span_seconds });
  const html = primary(card('acct-claude', now, run(week => { week.rate_cycle = rate(0.38, 302400 + 7200); week.rate_recent = rate(1, 86400); })));
  assert.match(html, /web-quota-forecast"[^>]*>закончится через ~2 ч · темп с начала окна \(за 3 д 14 ч\): 0,0063 %\/мин/);
  assert.match(html, /<p class="web-quota-forecast web-quota-rate-recent">за последние 24 ч: 0,017 %\/мин<\/p>/);
  // The %/мин line is the same published burn in its own labelled unit.
  assert.match(html, /расход ~0,0063 %\/мин/);
  const thin = primary(card('acct-claude', now, run(week => { week.rate_cycle = rate(0.38, 3 * 3600); week.rate_recent = rate(1, 3 * 3600); })));
  assert.match(thin, /темп 0,0063 %\/мин, оценка по последним 3 ч, данных пока мало/);
  assert.doesNotMatch(thin, /web-quota-rate-recent/);
  const old = primary(card('acct-claude', now, run(week => { delete week.rate_cycle; delete week.rate_recent; delete week.rate_basis; })));
  assert.match(old, /закончится через ~2 ч · при текущем темпе 0,0063 %\/мин/);
  assert.doesNotMatch(old, /web-quota-rate-recent|с начала окна|данных пока мало/);
  assert.match(primary(card('acct-claude', now, run(week => { week.rate_cycle = rate(0.38, 302400); week.rate_recent = rate(1, 86400); }), 'en')),
    /rate since the window began \(over 3 d 12 h\): 0\.0063 %\/min[\s\S]*over the last 24 h: 0\.017 %\/min/);
});

test('an observe-only subscription is shown for what it is and stays out of the order, the Overview and the summary', () => {
  const accounts = (html: string) => [...html.matchAll(/href="\/quota\?account=([^"]+)"/g)].map(match => match[1]);
  const order = (html: string) => [...html.matchAll(/web-quota-order-head"><strong>([^<]+)<\/strong>/g)].map(match => match[1]);
  const summary: NonNullable<Overview['quota']> = { accounts: 7, known: 6, unknown: 1, exhausted: 1, stale: 1, lowest: null };
  // The snapshot and the pace view both mark the account, as the producer publishes the flag in both reads.
  const raw = snapshotOf(pace) as Record<string, any>;
  Object.assign(raw.accounts[0], { observe_only: true });
  for (const model of raw.accounts[0].models) model.provider = 'claude-owner';
  for (const source of raw.coverage.last_collection.sources) if (source.account === 'acct-claude') source.provider = 'claude-owner';
  const snapshot = quotaSnapshot(raw), personal = snapshot.accounts[0]!, title = quotaAccountTitle(personal, snapshot);
  const view = structuredClone(pace);
  // The fixture offers `claude` from three accounts; the order drops a name only when no normal account offers it.
  for (const name of ['acct-claude', 'acct-claude-low', 'acct-claude-stale']) paceAccount(view, name)!.observeOnly = true;
  assert.equal(personal.observeOnly, true);
  assert.equal(snapshot.accounts[1]!.observeOnly, undefined, 'an account without the flag stays ordinary');
  assert.equal(title, 'Claude subscription (personal)');
  const body = primary(card('acct-claude', now, view));
  const marked = (html: string) => render(<QuotaCard account={personal} title={html} now={now} pace={paceAccount(view, 'acct-claude')} />, html === title ? 'en' : 'ru');
  const ru = marked('Подписка Claude (личная)'), en = marked(title);
  assert.equal(tone(ru, 'только наблюдение'), 'neutral');
  assert.match(ru, /title="Подписка видна в Hub, но Agent Run её не использует"/);
  assert.equal(tone(en, 'observe only'), 'neutral');
  assert.match(en, /title="Shown in Hub; Agent Run does not use it"/);
  // The card keeps its windows, bars and pace text, priority or not: it is only never offered.
  assert.match(primary(card('acct-claude', now, view)), /Окно 5 ч/);
  assert.match(rowOf(body, 'Окно 7 дн.'), /Дожечь/);
  // Another observe-only provider keeps its provider title and carries the same badge.
  const generic = structuredClone(pace);
  paceAccount(generic, 'acct-glm')!.observeOnly = true;
  assert.equal(accountTitle('acct-glm', ['glm']), 'Z.AI GLM');
  assert.match(primary(card('acct-glm', now, generic)), /только наблюдение/);
  // The order drops the provider no normal account offers, so it gets no rank and no pace badge ...
  assert.deepEqual(order(render(<QuotaOrder order={paceOrderView(view, view.evaluatedAt)} />)), ['Z.AI GLM', 'Codex (ChatGPT)', 'OpenCode Go']);
  assert.doesNotMatch(render(<QuotaOrder order={paceOrderView(view, view.evaluatedAt)} />), /claude|Подписка/);
  // ... but a name that normal accounts share keeps its row, as they decide the provider's order.
  const shared = structuredClone(pace);
  for (const name of ['acct-claude-low', 'acct-claude-stale']) paceAccount(shared, name)!.observeOnly = true;
  assert.deepEqual(order(render(<QuotaOrder order={paceOrderView(shared, shared.evaluatedAt)} />)), ['Подписка Claude', 'Z.AI GLM', 'Codex (ChatGPT)', 'OpenCode Go']);
  // Overview omits the account, and the summary ranks and counts the accounts agents use only.
  const page = render(<OverviewQuota summary={summary} snapshot={snapshot} pace={view} now={now} />);
  assert.ok(!accounts(page).includes('acct-claude'));
  assert.ok(accounts(render(<OverviewQuota summary={summary} snapshot={quotaSnapshot(snapshotOf(pace))} pace={pace} now={now} />)).includes('acct-claude'), 'only a marked account is omitted');
  const counted = quotaSummary(quotaSnapshot(snapshotOf(pace)));
  assert.equal(counted.accounts, 7);
  assert.equal(quotaSummary(snapshot).accounts, 6);
});

test('producer pace windows tolerate additive effective remaining fields', () => {
  const extra = { usable_percent: 5, effective_remaining_percent: 4, capped_by: ['reserve'] };
  const producer = paceAt(pace.evaluatedAt, value => Object.assign(value.accounts[0].windows[0], extra));
  assert.deepEqual(quotaPace(producer), pace);
  const dto = paceDto(pace);
  Object.assign(dto.accounts[0]!.windows[0]!, extra);
  assert.deepEqual(decodePaceDto(dto), paceDto(pace));
});

test('without pace the card keeps today\'s display, and pace older than its snapshot is not used', () => {
  const legacy = primary(card('acct-claude', now, null));
  assert.match(legacy, /data-tone="warning"[^>]*>Средний</);
  assert.match(legacy, /Сократите частоту/);
  assert.doesNotMatch(legacy, /Дожечь/);
  assert.doesNotMatch(legacy, /web-quota-reserve/);
  const dto = paceDto(pace);
  assert.ok(paceForSnapshot(dto, { evaluatedAtMs: now + 300_000 }));
  assert.equal(paceForSnapshot(dto, { evaluatedAtMs: now + 301_000 }), null);
  assert.ok(paceForSnapshot(dto, { evaluatedAtMs: null }));
  assert.ok(paceForSnapshot(dto, null));
  assert.equal(paceForSnapshot(null, { evaluatedAtMs: now }), null);
});

test('every pace string exists in both catalogs with the same placeholders', () => {
  const placeholders = (text: string) => [...text.matchAll(/\{[a-z]+\}/g)].map(match => match[0]).sort();
  const keys = Object.keys(translations).filter(key => /^(Pace |Owner reserve|Burn priority|Excluded|Fallback |quota\.pace$|Quota order|Provider unavailable)/.test(key));
  assert.ok(keys.length > 30);
  for (const key of keys) {
    assert.ok(Object.hasOwn(english, key), `missing English: ${key}`);
    assert.deepEqual(placeholders(english[key]!), placeholders(translations[key]!), key);
  }
});

test('an account card names its subscription: owner title as headline, e-mail · organization · plan with full-value tooltips', () => {
  const raw = snapshotOf(pace) as { accounts: Record<string, unknown>[] };
  const email = 'a.very.long.address.for.the.owner@example.com';
  Object.assign(raw.accounts[0]!, { identity: { title: 'Claude Max 5x', email, organization: 'Example Org', plan: 'Team · Max 5x', source: 'claude-config' } });
  Object.assign(raw.accounts[3]!, { identity: { email: 'glm@example.com' } });
  const snapshot = quotaSnapshot(raw);
  const shown = (index: number, locale: 'ru' | 'en' = 'en') => render(<QuotaCard account={snapshot.accounts[index]!} title="Provider title" now={now}
    pace={paceAccount(pace, snapshot.accounts[index]!.account)} />, locale);
  const html = shown(0);
  assert.match(html, /<h2>Claude Max 5x<\/h2>/);
  assert.match(html, /class="web-account-identity web-muted"/);
  assert.ok(html.includes(`<span title="${email}">${email}</span>`), 'the full e-mail is the tooltip');
  assert.ok(html.includes('<span title="Example Org">Example Org</span>') && html.includes('<span title="Team · Max 5x">Team · Max 5x</span>'));
  assert.ok(html.indexOf(email) < html.indexOf('Example Org') && html.indexOf('Example Org') < html.indexOf('Team · Max 5x'));
  // The diagnostic source is never part of the primary display.
  assert.ok(!primary(html).includes('claude-config'));
  // Without an owner title the provider headline stays; only the details line is added.
  const second = shown(3);
  assert.match(second, /<h2>Provider title<\/h2>/);
  assert.ok(second.includes('<span title="glm@example.com">glm@example.com</span>'));
  // An account without identity renders as before.
  assert.ok(!shown(1).includes('web-account-identity'));
  // Observe-only keeps its badge next to the identity.
  Object.assign(raw.accounts[2]!, { observe_only: true, identity: { email: 'me@example.com' } });
  const owner = quotaSnapshot(raw).accounts[2]!;
  const observed = render(<QuotaCard account={owner} title="Provider title" now={now} pace={paceAccount(pace, owner.account)} />, 'ru');
  assert.ok(observed.includes('только наблюдение') && observed.includes('me@example.com'));
});
