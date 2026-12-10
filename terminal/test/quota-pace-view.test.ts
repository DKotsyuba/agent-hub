/** Quota pace view in the terminal: the producer's pace state replaces the legacy risk reading for every window it judged.
 * The same documented fixture the web renders: Claude at 13% with 9 h to reset is a burn priority, never "AT RISK". */
import assert from 'node:assert/strict';
import test from 'node:test';
import { paceAccount, paceAccountFocus, paceReserveView, paceWindowView, quotaPace, type PaceBinding, type QuotaPace } from '../../packages/view-model/src/index.ts';
import { quotaSnapshot } from '../src/quota.ts';
import { BADGE_TONE, accountView, barText, overviewRows, quotaRows, spansWidth, type Row, type Span } from '../src/quota-view.ts';
import { PACE_BADGE, exclusion, paceForecast, paceLines, reserveLine } from '../src/pace-view.ts';
import { pace, paceAt, snapshotOf } from './quota-pace-fixture.ts';

/** The fixture clock: the second its producer evaluated the pace view. */
const NOW = pace.evaluatedAt;
const snapshot = quotaSnapshot(snapshotOf(pace));
const ACCOUNTS = pace.accounts.map(item => item.account);
const account = (name: string): QuotaPace['accounts'][number] => paceAccount(pace, name)!;
const blockAt = (rows: Row[], name: string) => rows.findIndex(row => row.card && row.spans.some(item => item.tone === 'muted' && item.text.trim() === name));
/** Joins a row's spans to plain text. */
const text = (row: Row): string => row.spans.map(item => item.text).join('');
/** Joins every row to plain text. */
const all = (rows: Row[]): string => rows.map(text).join('\n');
/** The Quota page at `offset` seconds after the fixture clock, judged by `view`. */
const page = (offset = 0, view: QuotaPace | null = pace, width = 140): Row[] => quotaRows(snapshot, NOW + offset, width, view ?? undefined);
/** The Overview at `offset` seconds after the fixture clock. */
const overview = (offset = 0, view: QuotaPace | null = pace) => overviewRows(snapshot, NOW + offset, 10, view ?? undefined);
/** The rows of one account's card, from its header to the card's end. */
function block(rows: Row[], name: string): Row[] {
  const start = blockAt(rows, name);
  assert.ok(start >= 0, `${name} has a card`);
  let end = start + 1;
  while (end < rows.length && rows[end]!.card) end++;
  return rows.slice(start, end);
}
/** The first row of a block whose text starts with `title` after the card padding. */
const rowOf = (rows: Row[], title: string): Row => {
  const row = rows.find(item => text(item).trimStart().startsWith(title));
  assert.ok(row, `a row starting with ${title}`);
  return row;
};
/** The non-blank spans of a row as `[text, tone]` pairs. */
const tagged = (row: Row) => row.spans.filter(item => item.text.trim()).map(item => [item.text, item.tone] as [string, Span['tone']]);
/** Tone of the single span whose trimmed text is `value`. */
const toneOf = (row: Row, value: string): Span['tone'] => {
  const found = row.spans.filter(item => item.text.trim() === value);
  assert.equal(found.length, 1, `one span reading ${value} in "${text(row).trim()}"`);
  return found[0]!.tone;
};
/** The account whose card holds the row at `index`. */
function ownerAt(rows: Row[], index: number): string {
  const name = ACCOUNTS.find(item => index >= blockAt(rows, item) && index < blockAt(rows, item) + block(rows, item).length);
  assert.ok(name, `row ${index} belongs to an account card`);
  return name;
}

test('the 13% Claude week with 9 h to reset is a burn priority in the priority colour, never a risk', () => {
  const rows = page(), claude = block(rows, 'acct-claude'), weekly = rowOf(claude, 'Weekly (7d)');
  const bar = claude[claude.indexOf(weekly) + 1]!, note = claude[claude.indexOf(weekly) + 2]!;
  // Account badge: the pace state of the window that represents the account, in the priority colour.
  assert.match(text(claude[0]!), /Claude subscription {2}acct-claude +updated 1m ago {2}\[BURN FIRST\]$/);
  assert.equal(toneOf(claude[0]!, '[BURN FIRST]'), 'priority');
  // Window row: balance and state badge in the priority colour, the reset clock dim.
  assert.match(text(weekly), /^ {2}Weekly \(7d\) {2}13% left +\[BURN FIRST\] {2}Resets in 9h 0m$/);
  assert.equal(toneOf(weekly, '13% left'), 'priority');
  assert.equal(toneOf(weekly, '[BURN FIRST]'), 'priority');
  assert.equal(toneOf(weekly, 'Resets in 9h 0m'), 'muted');
  // Bar: the fill in the priority colour, the even-pace marker where an even burn would be (5.357% of the cells).
  assert.match(text(bar), /^ {2}█+┃█+░+$/);
  assert.deepEqual([...new Set(bar.spans.filter(item => item.text.includes('█')).map(item => item.tone))], ['priority']);
  assert.equal(bar.spans.find(item => item.text === '┃')!.bold, true);
  // Forecast: why it is a priority, what expires unused, and that the limit lasts.
  assert.deepEqual(tagged(note), [
    ['burn priority', 'priority'], [' · ', 'muted'], ['~8 pp above even pace', 'priority'], [' · ', 'muted'],
    ['~10.3% expires at reset', 'priority'], [' · ', 'muted'], ['lasts until reset', 'priority'],
  ]);
  // Nothing of the legacy risk reading survives for a window the producer judged.
  assert.doesNotMatch(all(claude), /AT RISK|\[OK\]|in reserve|in deficit|runs out|trending toward exhaustion|pace new requests|stale/);
  assert.doesNotMatch(all(rows), /AT RISK/, 'no account falls back to the legacy badge while its pace is known');
  // The owner reserve is its own neutral line: the balance is 3 pp above it.
  assert.match(text(claude[2]!), /^ {4}Owner reserve 10% · ~3 pp above$/);
  assert.equal(toneOf(claude[2]!, 'Owner reserve 10% · ~3 pp above'), 'text');
  // The session window is even: neutral, with the same forecast shape.
  assert.match(text(rowOf(claude, 'Session (5h)')), /38% left +\[EVEN PACE\] {2}Resets in 2h 0m$/);
  assert.equal(toneOf(rowOf(claude, 'Session (5h)'), '38% left'), 'text');
});

test('a burn every binding of the account holds reads HELD in the even-pace colour and claims no priority', () => {
  // Agent Quota 0.4.7: the Claude five-hour window burns, and the steady week holds the burn for both bindings.
  const held = structuredClone(pace), claude = held.accounts.find(item => item.account === 'acct-claude')!, [session, week] = [claude.windows[0]!, claude.windows[1]!];
  const ref = (item: typeof session) => ({ lane: item.lane, source: item.source, window: item.window });
  Object.assign(session, { paceState: 'burn', reason: 'surplus_before_reset', surplus: 20, projectedLeft: 30 });
  Object.assign(week, { paceState: 'steady', reason: 'on_pace' });
  for (const binding of claude.bindings) Object.assign(binding, { bindingWindow: ref(week), suppressedBurnWindow: ref(session), paceState: 'steady' });
  const rows = page(0, held), card = block(rows, 'acct-claude'), five = rowOf(card, 'Session (5h)'), note = card[card.indexOf(five) + 2]!;
  // Window row: the balance and the HELD badge in the even-pace colour, the reset clock dim, as for any window.
  assert.match(text(five), /^ {2}Session \(5h\) {2}38% left +\[HELD\] {2}Resets in 2h 0m$/);
  assert.equal(toneOf(five, '38% left'), 'text');
  assert.equal(toneOf(five, '[HELD]'), 'text');
  assert.equal(toneOf(five, 'Resets in 2h 0m'), 'muted');
  // The note names the window that holds it, dim: no priority, no leftover, no distance from an even burn.
  assert.deepEqual(tagged(note), [['surplus, but the Weekly (7d) is on pace — no need to burn', 'muted']]);
  assert.doesNotMatch(all(card), /BURN FIRST|expires at reset|above even pace/);
  assert.equal(card.some(row => row.spans.some(item => item.tone === 'priority')), false, 'nothing in the card wears the priority colour');
  // The account follows its lowest balance, the even week: even pace. The Overview ranks it with even pace, after the accounts that burn.
  assert.match(text(card[0]!), /Claude subscription {2}acct-claude +updated 1m ago {2}\[EVEN PACE\]$/);
  const lead = overview(0, held);
  assert.deepEqual(lead.map(row => `${row.badge} ${row.text}`), [
    'EXHAUSTED 0% left · resets in 1h 0m', 'CONSERVE 3% left · resets in 21d 0h', 'BURN FIRST 9% left · resets in 4h 0m', 'BURN FIRST 74% left · resets in 3d 12h',
    'EVEN PACE 13% left · resets in 9h 0m', 'EVEN PACE 100% left · resets in 4h 30m', 'UNKNOWN Unknown · pace unknown · resets in 10h 20m',
  ]);
  assert.deepEqual(lead.map(row => row.window), ['Session (5h)', 'Monthly', 'Weekly (7d)', 'Weekly (7d)', 'Weekly (7d)', 'Session (5h)', 'Weekly (7d)']);
  assert.deepEqual(lead.map(row => row.badgeTone), ['error', 'warn', 'priority', 'priority', 'text', 'text', 'muted']);
  // With more left in the week the held window represents the account: still even pace, never a burn priority.
  Object.assign(week, { remaining: 60, lastRemaining: 60 });
  const represented = overview(0, held)[4]!;
  assert.equal(`${represented.window} ${represented.badge} ${represented.text}`, 'Session (5h) EVEN PACE 38% left · resets in 2h 0m');
  assert.equal(represented.badgeTone, 'text');
});

test('every pace state renders its own label, colour and words, and warning colours stay with genuine depletion', () => {
  const rows = page();
  const expected: [name: string, title: string, badge: string, tone: Span['tone'], note: string][] = [
    ['acct-claude', 'Weekly (7d)', '[BURN FIRST]', 'priority', 'burn priority · ~8 pp above even pace · ~10.3% expires at reset · lasts until reset'],
    ['acct-claude-low', 'Session (5h)', '[BURN FIRST]', 'priority', 'burn priority · ~20 pp above even pace · ~50% expires at reset · lasts until reset'],
    ['acct-glm', 'Weekly (7d)', '[BURN FIRST]', 'priority', 'burn priority · ~24 pp above even pace · no forecast yet: thin history'],
    ['acct-codex', 'Session (5h)', '[EVEN PACE]', 'text', 'lasts until reset'],
    ['acct-opencode', 'Monthly', '[CONSERVE]', 'warn', '~67 pp below even pace · no forecast yet: thin history'],
    ['acct-codex-done', 'Session (5h)', '[EXHAUSTED]', 'error', 'exhausted · 1h 0m until reset'],
    ['acct-claude-stale', 'Weekly (7d)', '[UNKNOWN]', 'muted', 'pace unknown · sampled 3h 33m ago'],
  ];
  for (const [name, title, badge, tone, note] of expected) {
    const card = block(rows, name), row = rowOf(card, title);
    assert.equal(text(row).match(/\[[A-Z ]+\]/)?.[0], badge, `${name} ${title} names its state in text`);
    assert.equal(toneOf(row, badge), tone, `${name} ${title} badge tone`);
    assert.equal(toneOf(row, text(row).match(/(?:Unknown|[\d.]+% left)/)![0]), tone, `${name} ${title} balance tone`);
    assert.equal(text(card[card.indexOf(row) + 2]!), `  ${note}`, `${name} ${title} forecast`);
    assert.ok(card[card.indexOf(row) + 1]!.spans.filter(item => item.text.includes('█')).every(item => item.tone === tone), `${name} ${title} bar tone`);
    const view = accountView(snapshot.accounts.find(item => item.account === name)!, snapshot.coverage.sources, NOW, account(name));
    assert.equal(view.windows.find(item => item.title === title)!.tone, tone);
    assert.equal(view.badgeTone, BADGE_TONE[view.badge]);
  }
  // Account badges: the legacy pair, and one per producer state.
  assert.deepEqual(Object.keys(PACE_BADGE).sort(), ['burn', 'conserve', 'exhausted', 'steady', 'unknown']);
  assert.deepEqual(BADGE_TONE, { OK: 'good', 'AT RISK': 'warn', 'LOGGED OUT': 'error', FAILING: 'error', 'BURN FIRST': 'priority', HELD: 'text', 'EVEN PACE': 'text', CONSERVE: 'warn', EXHAUSTED: 'error', UNKNOWN: 'muted' });
  // Warning and error colours appear only in the conserve and exhausted cards, and in reserves that block starts.
  const warning = new Set<Span['tone']>(['warn', 'error']);
  const seen: string[] = [];
  for (const [index, row] of rows.entries()) {
    if (!row.card || !row.spans.some(item => warning.has(item.tone))) continue;
    const name = ownerAt(rows, index), state = paceAccountFocus(account(name), NOW)!.view.state;
    seen.push(name);
    if (text(row).includes('Owner reserve')) assert.match(text(row), /new starts are blocked$/, `${name}: only a reserve that blocks starts warns`);
    else assert.ok(state === 'conserve' || state === 'exhausted', `${name}: "${text(row).trim()}" is painted in a warning colour`);
  }
  assert.deepEqual([...new Set(seen)], ['acct-claude-low', 'acct-claude-stale', 'acct-opencode', 'acct-codex-done']);
});

test('the owner reserve is an independent line; aged evidence withdraws a "clear" and never lifts a block', () => {
  const rows = page();
  assert.equal(rows.filter(row => text(row).includes('Owner reserve')).length, 3, 'only accounts with a reserve carry the line');
  // Directly under the reset credits, before any window.
  for (const name of ['acct-claude', 'acct-claude-low', 'acct-claude-stale']) assert.match(text(block(rows, name)[1]!), /^ {2}Resets: /);
  const low = block(rows, 'acct-claude-low'), stale = block(rows, 'acct-claude-stale');
  const blocked = 'Owner reserve 10%: ~1 pp below — new starts are blocked', unverified = 'Owner reserve unverified: no fresh balance — new starts are blocked';
  assert.equal(text(low[2]!), `    ${blocked}`);
  assert.equal(toneOf(low[2]!, blocked), 'warn');
  assert.equal(text(stale[2]!), `    ${unverified}`);
  assert.equal(toneOf(stale[2]!, unverified), 'warn');
  // A model that is not a normal choice is named as such under the window that governs it, nowhere else.
  const weekly = rowOf(low, 'Weekly (7d)'), model = low[low.indexOf(weekly) + 3]!;
  assert.match(text(model), /^ {2}  ↳ claude-opus-5-5 {2}9% left · resets in 4h 0m {2}· excluded: owner reserve$/);
  assert.equal(toneOf(model, '9% left · resets in 4h 0m'), 'priority', 'the model row takes the colour of the window that governs it');
  assert.equal(toneOf(model, '· excluded: owner reserve'), 'muted');
  assert.equal(low.slice(0, low.indexOf(weekly)).filter(row => text(row).includes('↳')).length, 0, 'the session window lists the model normally');
  assert.match(text(block(rows, 'acct-codex-done').at(-2)!), /^ {4}↳ gpt-5\.5 {2}exhausted {2}· excluded: exhausted$/);
  assert.match(text(stale.at(-2)!), /^ {4}↳ claude-opus-5-5 {2}Unknown {2}· excluded: owner reserve unverified$/);
  // Eligible models stay in the compact list: no per-model rows for them.
  assert.match(text(rowOf(block(rows, 'acct-claude'), 'models:')), /^ {2}models: claude-opus-5-5, claude-sonnet-5-5$/);
  for (const name of ['acct-claude', 'acct-glm', 'acct-codex']) assert.equal(block(rows, name).filter(row => text(row).includes('↳')).length, 0, name);
  // Fifteen minutes later the evidence has aged: the clear reserve states only the owner's threshold, the block stays.
  const aged = page(900);
  assert.match(text(block(aged, 'acct-claude')[2]!), /^ {4}Owner reserve 10%$/);
  assert.equal(toneOf(block(aged, 'acct-claude')[2]!, 'Owner reserve 10%'), 'muted');
  assert.equal(text(block(aged, 'acct-claude-low')[2]!), `    ${blocked}`);
  assert.equal(toneOf(block(aged, 'acct-claude-low')[2]!, blocked), 'warn');
  assert.equal(text(block(aged, 'acct-claude-stale')[2]!), `    ${unverified}`);
  assert.equal(toneOf(block(aged, 'acct-claude-stale')[2]!, unverified), 'warn');
});

test('stale timers: aged evidence becomes unknown with its age, an exhaustion holds until its reset, then waits for a sample', () => {
  // One second before the evidence expires the states stand, with their clocks running.
  const late = page(899);
  assert.match(text(rowOf(block(late, 'acct-claude'), 'Weekly (7d)')), /13% left +\[BURN FIRST\] {2}Resets in 8h 45m$/);
  assert.match(all(late), /^ 1\. Claude subscription {2}\[BURN FIRST\]$/m, 'the order still carries the state one second before the evidence expires');
  assert.equal(text(block(late, 'acct-codex-done')[5]!), '  exhausted · 45m until reset');
  // The evidence expired: every state it supported is unknown, dim, with an empty bar and no marker.
  const aged = page(900), claude = block(aged, 'acct-claude'), weekly = rowOf(claude, 'Weekly (7d)');
  assert.match(text(claude[0]!), /updated 16m ago · stale {2}\[UNKNOWN\]$/);
  assert.equal(toneOf(claude[0]!, 'updated 16m ago · stale'), 'muted', 'aged evidence is a neutral state under pace, not a fault');
  assert.equal(toneOf(claude[0]!, '[UNKNOWN]'), 'muted');
  assert.match(text(weekly), /^ {2}Weekly \(7d\) {2}Unknown +\[UNKNOWN\] {2}Resets in 8h 45m$/, 'the reset clock outlives the evidence');
  assert.equal(toneOf(weekly, 'Unknown'), 'muted');
  assert.equal(text(claude[claude.indexOf(weekly) + 1]!), `  ${'░'.repeat(136)}`, 'no balance is claimed, so the bar is empty without a marker');
  assert.equal(text(claude[claude.indexOf(weekly) + 2]!), '  pace unknown · sampled 16m ago');
  assert.ok(!claude.slice(claude.indexOf(weekly)).slice(0, 3).some(row => /pp above|expires at reset/.test(text(row))), 'no pace and no forecast survive their evidence');
  assert.match(text(rowOf(claude, 'Session (5h)')), /Unknown +\[UNKNOWN\] {2}Resets in 1h 45m$/);
  // Unknown evidence with a published reset clock keeps that clock; without one nothing is claimed.
  const unknown = rowOf(block(page(), 'acct-claude-stale'), 'Weekly (7d)');
  assert.equal(text(unknown).replace(/^.*?\[UNKNOWN\] {2}/, ''), 'Resets in 10h 20m');
  const clockless = quotaRows(snapshot, NOW, 140, { ...pace, accounts: pace.accounts.map(item => item.account === 'acct-claude-stale'
    ? { ...item, windows: item.windows.map(window => ({ ...window, resetAt: null })) } : item) });
  assert.equal(text(rowOf(block(clockless, 'acct-claude-stale'), 'Weekly (7d)')).replace(/^.*?\[UNKNOWN\] {2}/, ''), 'no usable sample');
  // Cards and order agree: no state but the latched exhaustion is claimed anywhere on the page.
  assert.doesNotMatch(all(aged), /\[BURN FIRST\]|\[CONSERVE\]|\[EVEN PACE\]|\[AT RISK\]|\[OK\]/);
  assert.deepEqual([...new Set([...all(aged).matchAll(/\[[A-Z ]+\]/g)].map(match => match[0]))], ['[UNKNOWN]', '[EXHAUSTED]']);
  // The exhaustion latch holds past its evidence until the reset.
  const done = block(aged, 'acct-codex-done');
  assert.match(text(done[0]!), / {2}\[EXHAUSTED\]$/);
  assert.equal(text(done[5]!), '  exhausted · 45m until reset');
  assert.equal(toneOf(done[5]!, 'exhausted'), 'error');
  // The reset passed: the latch ends and the window waits for a new sample, never keeping the old state.
  const passed = page(3600), reset = block(passed, 'acct-codex-done');
  assert.match(text(reset[0]!), / {2}\[UNKNOWN\]$/);
  assert.match(text(rowOf(reset, 'Session (5h)')), /Unknown +\[UNKNOWN\] {2}reset passed 0s ago$/);
  assert.equal(text(reset[5]!), '  pace unknown · waiting for a sample after reset');
  // Unknown evidence keeps counting its age.
  const stale = page(7201), staleWeekly = rowOf(block(stale, 'acct-claude-stale'), 'Weekly (7d)');
  assert.equal(text(stale[stale.indexOf(staleWeekly) + 2]!), '  pace unknown · sampled 5h 33m ago');
});

test('the Overview leads with the most urgent account and names each pace state in its badge', () => {
  const rows = overview();
  // Exhausted, conserve, burn priority (the blocked account's sooner reset, then the producer's score), even pace, unknown.
  assert.deepEqual(rows.map(row => `${row.badge} ${row.text}`), [
    'EXHAUSTED 0% left · resets in 1h 0m', 'CONSERVE 3% left · resets in 21d 0h', 'BURN FIRST 9% left · resets in 4h 0m', 'BURN FIRST 13% left · resets in 9h 0m',
    'BURN FIRST 74% left · resets in 3d 12h', 'EVEN PACE 100% left · resets in 4h 30m', 'UNKNOWN Unknown · pace unknown · resets in 10h 20m',
  ]);
  assert.deepEqual(rows.map(row => row.window), ['Session (5h)', 'Monthly', 'Weekly (7d)', 'Weekly (7d)', 'Weekly (7d)', 'Session (5h)', 'Weekly (7d)']);
  assert.deepEqual(rows.map(row => row.badgeTone), ['error', 'warn', 'priority', 'priority', 'priority', 'text', 'muted']);
  assert.deepEqual(rows.map(row => row.tone), rows.map(row => row.badgeTone), 'the mini bar wears its state colour');
  const claude = rows[3]!;
  assert.equal(claude.bar.known, true);
  assert.equal(barText(claude.bar), `█┃${'░'.repeat(8)}`, 'the 13% case: its fill, then the even-pace marker at 5.357%');
  // Without pace the same snapshot reads the legacy way, which is what the owner's screenshot showed.
  const legacy = overview(0, null);
  assert.equal(legacy[0]!.badge, 'AT RISK');
  assert.equal(legacy[0]!.badgeTone, 'warn');
  assert.equal(legacy[0]!.text, '13% left · resets in 9h 0m');
  assert.deepEqual(legacy.map(row => row.badge), [...ACCOUNTS.map(() => 'AT RISK').slice(0, 6), 'EXHAUSTED']);
  // Aged evidence reorders the card: the latched exhaustion leads while it holds, then everything is unknown.
  assert.deepEqual(overview(900).map(row => row.badge), ['EXHAUSTED', ...ACCOUNTS.slice(1).map(() => 'UNKNOWN')]);
  assert.deepEqual(overview(3600).map(row => row.badge), ACCOUNTS.map(() => 'UNKNOWN'));
  assert.equal(overview(3600).at(-1)!.text, 'Unknown · pace unknown', 'a reset that passed is no countdown');
  assert.equal(overview(900).at(-1)!.text, 'Unknown · pace unknown · resets in 20d 23h');
});

test('the quota-only order leads the page with usable models first and every exclusion named', () => {
  const rows = page(), order = rows.slice(0, rows.findIndex(row => !row.card && text(row).startsWith('█ left')));
  assert.deepEqual(order.map(text), [
    'Quota-only order   usable models first',
    ' 1. Claude subscription  [BURN FIRST]', '       claude-opus-5-5  [BURN FIRST]', '       claude-sonnet-5-5  [BURN FIRST]',
    ' 2. Z.AI GLM  [BURN FIRST]', '       glm-5.4  [BURN FIRST]',
    ' 3. Codex (ChatGPT)', '       gpt-5.5-mini', '       gpt-5.5  excluded: exhausted',
    ' 4. OpenCode Go  [CONSERVE]', '       kimi  [CONSERVE]',
    '',
  ]);
  // Scores are technical details: no row ends with the producer's number.
  assert.doesNotMatch(order.map(text).join('\n'), /score| {2}\d+(\.\d+)?$/m);
  assert.equal(toneOf(order[1]!, '[BURN FIRST]'), 'priority');
  assert.equal(toneOf(order[9]!, '[CONSERVE]'), 'warn');
  assert.equal(toneOf(order[8]!, 'excluded: exhausted'), 'muted');
  // The order ages with the window evidence: expired rows lose their badge and keep their place and exclusions.
  const aged = page(900), agedOrder = aged.slice(0, aged.findIndex(row => !row.card && text(row).startsWith('█ left')));
  assert.deepEqual(agedOrder.map(text), [
    'Quota-only order   usable models first',
    ' 1. Claude subscription', '       claude-opus-5-5', '       claude-sonnet-5-5',
    ' 2. Z.AI GLM', '       glm-5.4',
    ' 3. Codex (ChatGPT)', '       gpt-5.5-mini', '       gpt-5.5  excluded: exhausted',
    ' 4. OpenCode Go', '       kimi',
    '',
  ]);
  // Without pace the page starts with the bar legend.
  assert.match(text(page(0, null)[0]!), /^█ left {3}░ used/);
});

test('an older pace view yields to the snapshot: the page is exactly the legacy one', () => {
  const legacy = quotaRows(snapshot, NOW, 140);
  assert.match(all(legacy), /Claude subscription {2}acct-claude +updated 1m ago {2}\[AT RISK\]/);
  assert.match(all(legacy), /13% left +Resets in 9h 0m/);
  assert.match(all(legacy), /8% in reserve · lasts until reset/);
  assert.match(all(legacy), /! acct-claude is trending toward exhaustion; pace new requests\./);
  assert.doesNotMatch(all(legacy), /BURN FIRST|Owner reserve|Quota-only order/);
  // More than five minutes older than the snapshot the pace view is set aside; otherwise it is applied.
  for (const [offset, yields] of [[-301, true], [-300, false], [0, false], [120, false]] as const) {
    assert.equal(all(page(0, quotaPace(paceAt(NOW + offset))) as Row[]) === all(legacy), yields, `pace evaluated ${Math.abs(offset)} s ${offset < 0 ? 'before' : 'after'} the snapshot`);
  }
  assert.equal(all(page(0, null)), all(legacy), 'no pace view');
  assert.equal(all(quotaRows(snapshot, NOW, 140)), all(legacy), 'the argument is optional');
  assert.deepEqual(overview(0, quotaPace(paceAt(NOW - 400))).map(row => row.badge), overview(0, null).map(row => row.badge), 'the Overview falls back the same way');
});

test('a window the producer did not judge keeps the legacy reading and its warnings', () => {
  // GLM drops out of the pace view: its card is the legacy one, inside an otherwise paced page.
  const partial = structuredClone(pace);
  partial.accounts = partial.accounts.filter(item => item.account !== 'acct-glm');
  const rows = page(0, partial), glm = block(rows, 'acct-glm');
  assert.match(text(glm[0]!), /Z\.AI GLM {2}acct-glm +updated 1m ago {2}\[AT RISK\]$/);
  assert.match(text(rowOf(glm, 'Weekly (7d)')), /74% left +Resets in 3d 12h$/);
  assert.match(all(glm), /24% in reserve/);
  assert.match(all(glm), /! acct-glm is trending toward exhaustion; pace new requests\./);
  assert.match(text(block(rows, 'acct-claude')[0]!), /\[BURN FIRST\]$/);
  assert.doesNotMatch(all(block(rows, 'acct-claude')), /trending toward exhaustion/, 'advice restating the legacy forecast is hidden once pace speaks');
  // An account with a snapshot but no pace account at all falls back the same way.
  assert.match(text(block(page(0, { ...pace, accounts: pace.accounts.filter(item => item.account !== 'acct-codex') }), 'acct-codex')[0]!), / {2}\[AT RISK\]$/);
});

test('technical codes stay out of the main view and sit in the collapsed details', () => {
  assert.doesNotMatch(all(page()), /surplus_before_reset|behind_even_pace|on_pace|stale_observation|exhaustion_latched|owner_reserve|fixture-source|eligible|pp\/h|coverage/);
  const details = paceLines(pace, NOW);
  assert.equal(details[0]!.text, 'Pace evaluated 0s ago · coverage complete');
  assert.match(details[1]!.text, /^ {2}claude · BURN · eligible · score 2\.35$/);
  assert.match(details[2]!.text, /^ {4}claude-opus-5-5 · BURN · eligible · surplus_before_reset · effective score 2\.35$/);
  assert.match(details.at(-1)!.text, /^ {4}codex\/gpt-5\.5 · EXHAUSTED · blocked · exhaustion_latched · evidence fresh$/);
  assert.ok(details.every(line => line.tone === 'muted'));
  assert.equal(paceLines(pace, NOW + 90)[0]!.text, 'Pace evaluated 1m ago · coverage complete');
});

test('the page fits narrow terminals and keeps the state readable', () => {
  for (const width of [200, 100, 60, 40, 30, 20, 12, 8]) {
    const rows = page(0, pace, width);
    for (const row of rows) assert.ok(spansWidth(row.spans) <= width, `"${text(row)}" fits ${width} columns`);
    // The Claude week: the badge moves under the balance once the row is too narrow for both.
    const at = rows.findIndex(row => /13% left/.test(text(row)));
    if (width >= 30) {
      assert.ok(at >= 9, `the Claude week at ${width}`);
      const week = all(rows.slice(at, at + 4));
      assert.match(week, /13% left[^\n]*\n?\s*\[BURN FIRST\]/, `state beside the balance at ${width}`);
      assert.equal(toneOf(rows[at]!, '13% left'), 'priority', `the balance in the priority colour at ${width}`);
      assert.doesNotMatch(week, /AT RISK/, `no risk badge at ${width}`);
      if (width >= 60) assert.match(week, /burn priority · ~8 pp above even pace/, `the reason at ${width}`);
      if (width >= 100) assert.match(week, /~10\.3% expires at reset · lasts until reset/, `the forecast at ${width}`);
    }
  }
});

test('exclusions and reserve lines name their case in words', () => {
  assert.equal(exclusion({ eligibility: 'eligible', reason: 'surplus_before_reset', paceState: 'burn' }), undefined);
  assert.equal(exclusion({ eligibility: 'unverified', reason: 'owner_reserve_unverified', paceState: 'unknown' }), 'fallback: pace unverified');
  assert.equal(exclusion({ eligibility: 'blocked', reason: 'owner_reserve', paceState: 'burn' }), 'excluded: owner reserve');
  assert.equal(exclusion({ eligibility: 'blocked', reason: 'owner_reserve_unverified', paceState: 'unknown' }), 'excluded: owner reserve unverified');
  assert.equal(exclusion({ eligibility: 'blocked', reason: 'exhaustion_latched', paceState: 'exhausted' }), 'excluded: exhausted');
  assert.equal(exclusion({ eligibility: 'blocked', reason: 'owner_priority', paceState: 'steady' }), 'excluded');
  assert.equal(exclusion({ eligibility: 'blocked', reason: 'owner_excluded', paceState: 'burn' }), 'excluded by owner');
  assert.equal(reserveLine(undefined, true), null);
  assert.equal(reserveLine(account('acct-glm'), true), null, 'no reserve is published');
  assert.equal(paceReserveView(account('acct-claude'))!.status, 'clear');
  const binding = (status: string, eligibility: string, reason: string, headroom: number | null, projected: number | null) =>
    ({ ...account('acct-claude').bindings[0]!, eligibility, reason, reserve: { threshold: 10, status, remaining: 12, headroom, projectedHeadroom: projected } }) as PaceBinding;
  const line = (fresh: boolean, ...bindings: PaceBinding[]) => reserveLine({ ...account('acct-claude'), bindings }, fresh);
  assert.deepEqual(line(true, binding('clear', 'eligible', 'surplus_before_reset', 3, 0.3)), { text: 'Owner reserve 10% · ~3 pp above', tone: 'text' });
  assert.deepEqual(line(true, binding('clear', 'eligible', 'surplus_before_reset', 0.4, 1)), { text: 'Owner reserve 10% · at the threshold', tone: 'text' }, 'within half a point is at the threshold');
  assert.deepEqual(line(true, binding('clear', 'eligible', 'surplus_before_reset', 3, -2)), { text: 'Owner reserve 10% · ~3 pp above, below by reset', tone: 'text' }, 'the headroom held today, not the projected deficit');
  assert.deepEqual(line(true, binding('clear', 'eligible', 'surplus_before_reset', 0.4, -2)), { text: 'Owner reserve 10% · at the threshold, below by reset', tone: 'text' });
  assert.deepEqual(line(true, binding('clear', 'eligible', 'surplus_before_reset', 3, 0.3), binding('clear', 'eligible', 'surplus_before_reset', 5, 1)), { text: 'Owner reserve 10% · ~3 pp above', tone: 'text' }, 'the tighter one');
  assert.deepEqual(line(false, binding('clear', 'eligible', 'surplus_before_reset', 3, 0.3)), { text: 'Owner reserve 10%', tone: 'muted' }, 'aged evidence proves no headroom');
  assert.deepEqual(line(true, binding('clear', 'eligible', 'surplus_before_reset', null, null)), { text: 'Owner reserve 10%', tone: 'muted' }, 'no balance is no headroom');
  assert.deepEqual(line(false, binding('blocked', 'blocked', 'owner_reserve', -1, -2.2)), { text: 'Owner reserve 10%: ~1 pp below — new starts are blocked', tone: 'warn' });
  assert.deepEqual(line(false, binding('blocked', 'blocked', 'owner_reserve', 0, 0)), { text: 'Owner reserve 10%: at the threshold — new starts are blocked', tone: 'warn' });
  assert.deepEqual(line(false, binding('blocked', 'blocked', 'owner_reserve', 2, 1)), { text: 'Owner reserve 10%: at the threshold — new starts are blocked', tone: 'warn' }, 'a block is reported as the producer decided it');
  assert.deepEqual(line(false, binding('unverified', 'blocked', 'owner_reserve_unverified', null, null)), { text: 'Owner reserve unverified: no fresh balance — new starts are blocked', tone: 'warn' });
});

test('pace words come from the shared state and never promise a forecast the evidence cannot carry', () => {
  const window = (name: string, lane: string, title: string) => account(name).windows.find(item => item.lane === lane && item.window === title)!;
  const view = (name: string, lane: string, title: string) => paceWindowView(window(name, lane, title), NOW);
  const words = (judged: ReturnType<typeof paceWindowView>, now = NOW) => paceForecast(judged, now).map(item => item.text);
  const burn = view('acct-claude', 'secondary', 'seven_day');
  assert.deepEqual(words(burn), ['burn priority', ' · ', '~8 pp above even pace', ' · ', '~10.3% expires at reset', ' · ', 'lasts until reset']);
  assert.deepEqual(paceForecast(burn, NOW).map(item => item.tone), ['priority', 'muted', 'priority', 'muted', 'priority', 'muted', 'priority']);
  assert.deepEqual(words(view('acct-glm', 'primary', 'seven_day')), ['burn priority', ' · ', '~24 pp above even pace', ' · ', 'no forecast yet: thin history']);
  assert.deepEqual(words(view('acct-codex', 'primary', 'five_hour')), ['lasts until reset']);
  assert.deepEqual(words(view('acct-opencode', 'primary', 'monthly')), ['~67 pp below even pace', ' · ', 'no forecast yet: thin history'], 'the same order as the web');
  assert.deepEqual(words(view('acct-codex-done', 'primary', 'five_hour')), ['exhausted', ' · ', '1h 0m until reset']);
  assert.deepEqual(words(view('acct-claude-stale', 'secondary', 'seven_day')), ['pace unknown', ' · ', 'sampled 3h 33m ago']);
  assert.deepEqual(words({ ...burn, window: { ...burn.window, observedAt: null }, age: null }), ['burn priority', ' · ', '~8 pp above even pace', ' · ', '~10.3% expires at reset', ' · ', 'lasts until reset'], 'a burn with no sample clock still states its projection');
  // A reliable deficit with a run-out clock names the time; without one, only that it ends before the reset.
  const runOut = (extra: Record<string, unknown>, now = NOW) => paceWindowView({ ...window('acct-claude', 'secondary', 'seven_day'), paceState: 'conserve', reason: 'runs_out_before_reset', surplus: -9, projectedLeft: -4.5, ...extra }, now);
  assert.deepEqual(words(runOut({ runoutAt: NOW + 5400 })), ['runs out in ~1h 30m', ' · ', '~9 pp below even pace'], 'the run-out clock leads the deficit');
  assert.deepEqual(words(runOut({ runoutAt: null })), ['runs out before reset', ' · ', '~9 pp below even pace']);
  assert.deepEqual(words(runOut({ runoutAt: NOW + 5400 }, NOW + 900)), ['pace unknown', ' · ', 'sampled 16m ago'], 'aged evidence is no forecast');
  assert.deepEqual(words(runOut({ runoutAt: NOW + 300 }), NOW + 600), ['runs out before reset', ' · ', '~9 pp below even pace'], 'a run-out clock that passed names no time');
});
