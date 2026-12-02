/** The terminal renders the producer's pace view end to end, in Overview and Quota tab.
 * The documented 13% / 9 h Claude window is a burn priority in the priority colour, never the orange "AT RISK" the same snapshot shows without pace. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestRenderer } from '@opentui/core/testing';
import type { CapturedFrame } from '@opentui/core';
import { createDemoClient } from '../src/demo.ts';
import { mountHub } from '../src/hub.ts';
import type { ObservationClient, ReadResponse, Resource } from '../src/api.ts';
import { quotaPace, type QuotaPace } from '../../packages/view-model/src/index.ts';
import { paceAt, snapshotOf } from './quota-pace-fixture.ts';

/** Returns the foreground color of one terminal cell. */
function foregroundAt(frame: CapturedFrame, row: number, column: number): number[] {
  let position = 0;
  for (const span of frame.lines[row]!.spans) {
    if (column < position + span.width) return span.fg.toInts().slice(0, 3);
    position += span.width;
  }
  throw new Error('Cell is outside the captured frame');
}

/** The demo client with Quota's snapshot and pace view replaced by the documented fixture. It was evaluated two seconds ago, so every
 * duration the page counts down from the fixture clock reads one minute less: 9 h is "8h 59m" for the minute the test runs in. */
function pacedClient(): ObservationClient & { view: QuotaPace } {
  const demo = createDemoClient(), evaluatedAt = Math.floor(Date.now() / 1000) - 2;
  const view = quotaPace(paceAt(evaluatedAt));
  const receipt = (resource: Resource, data: unknown): ReadResponse =>
    ({ schema_version: 1, resource, source: 'quota', observed_at_ms: evaluatedAt * 1000, outcome: 'ok', data, error: null });
  return {
    view,
    async read(resource, params, signal) {
      if (resource === 'quota.snapshot') return receipt(resource, snapshotOf(view));
      if (resource === 'quota.pace') return receipt(resource, paceAt(evaluatedAt));
      return demo.read(resource, params, signal);
    },
    async close() { await demo.close(); },
  };
}

for (const [theme, priority, warn] of [['dark', [180, 140, 255], [229, 192, 123]], ['light', [106, 47, 192], [138, 90, 0]]] as const) {
  test(`Overview card shows the 13% / 9 h Claude account as a burn priority in the ${theme} theme`, async () => {
    const setup = await createTestRenderer({ width: 140, height: 40 });
    const client = pacedClient();
    const unmount = mountHub(setup.renderer, client, 'demo', () => {}, { theme, async save() {} });
    try {
      const text = await setup.waitForFrame(value => value.includes('Agent Quota') && value.includes('[BURN FIRST]') && value.includes('13% left · resets in 8h 59m'));
      const rows = text.split('\n'), frame = setup.captureSpans();
      // Exhausted, conserve, then burn by score: the Claude week (not its steady session window) represents the account.
      const claude = rows.find(row => row.includes('Claude subscription') && row.includes('13% left'))!;
      assert.match(claude, /Claude subscription +[█┃█░]+ +13% left · resets in 8h 59m · Weekly \(7d\) +\[BURN FIRST\] *$/);
      assert.match(rows.find(row => row.includes('Claude subscription') && row.includes('9% left'))!, /9% left · resets in 3h 59m · Weekly \(7d\) +\[BURN FIRST\]/);
      assert.match(rows.find(row => row.includes('OpenCode Go') && row.includes('% left'))!, /3% left · resets in 20d 23h · Monthly +\[CONSERVE\]/);
      assert.match(rows.find(row => row.includes('Codex (ChatGPT)') && row.includes('0% left'))!, /0% left · resets in 59m · Session \(5h\) +\[EXHAUSTED\]/);
      assert.ok(rows.findIndex(row => row.includes('Codex (ChatGPT)') && row.includes('0% left')) < rows.findIndex(row => row.includes('OpenCode Go')), 'exhaustion leads');
      assert.match(text, /\+3 more accounts · 7 accounts · coverage complete/);
      assert.doesNotMatch(text, /\[AT RISK\]|Средний/, 'no risk badge anywhere on the frame');
      // Colour follows the state: burn is the priority colour in each theme, never the warning or the old accent.
      const line = rows.indexOf(claude), badge = claude.indexOf('[BURN FIRST]');
      assert.deepEqual(foregroundAt(frame, line, badge + 1), priority, 'the badge');
      assert.deepEqual(foregroundAt(frame, line, claude.indexOf('13% left')), priority, 'the balance');
      assert.deepEqual(foregroundAt(frame, line, claude.indexOf('█')), priority, 'the bar fill');
      assert.notDeepEqual(priority, warn);
      const conserve = rows.findIndex(row => row.includes('OpenCode Go') && row.includes('% left'));
      assert.deepEqual(foregroundAt(frame, conserve, rows[conserve]!.indexOf('[CONSERVE]') + 1), warn, 'conserve keeps the warning colour');
    } finally { unmount(); await client.close(); await setup.dispose(); }
  });
}

test('Quota tab leads with the quota-only order and shows the percent, reset, pace marker, surplus and forecast of the Claude week', async () => {
  // Tall enough for the whole page of seven accounts, so nothing has to be scrolled into view.
  const setup = await createTestRenderer({ width: 140, height: 120 });
  const client = pacedClient();
  const unmount = mountHub(setup.renderer, client, 'demo', () => {}, { theme: 'dark', async save() {} });
  try {
    await setup.waitForFrame(value => value.includes('Agent Quota') && value.includes('[BURN FIRST]'));
    setup.mockInput.pressKey('3');
    let text = await setup.waitForFrame(value => value.includes('[Quota]') && value.includes('Weekly (7d)') && value.includes('acct-claude'));
    const rows = text.split('\n').map(row => row.trimEnd());
    const at = (needle: RegExp) => rows.findIndex(row => needle.test(row));
    const weekly = at(/Weekly \(7d\) {2}13% left/);
    // The order leads the page with usable models first and every exclusion named in text.
    assert.match(rows[at(/Quota-only order {3}usable models first/)], /Quota-only order {3}usable models first/);
    assert.ok(rows.findIndex(row => /1\. Claude subscription {2}\[BURN FIRST\]$/.test(row)) < weekly);
    assert.match(text, /gpt-5\.5 {2}excluded: exhausted/);
    // Account header, the window the owner saw, its bar with the even-pace marker, and why it is a priority.
    assert.match(rows[at(/Claude subscription {2}acct-claude/)], /Claude subscription {2}acct-claude +updated 1m ago {2}\[BURN FIRST\]$/);
    assert.match(rows[weekly]!, /Weekly \(7d\) {2}13% left +\[BURN FIRST\] {2}Resets in 8h 59m$/);
    assert.match(rows[weekly + 1]!, /^ {4}█+┃█+░+$/, 'fill, even-pace marker inside the filled part, empty rest');
    assert.match(rows[weekly + 2]!, /^ +burn priority · ~8 pp above even pace · ~10\.3% expires at reset · lasts until reset$/);
    assert.match(rows[at(/Owner reserve 10%/)], /Owner reserve 10% · ~3 pp above/);
    // The owner reserve is independent of pace: the other Claude account burns while its starts are blocked.
    assert.match(text, /Owner reserve 10%: ~1 pp below — new starts are blocked/);
    assert.match(text, /9% left · resets in 3h 59m {2}· excluded: owner reserve/);
    // Unknown evidence keeps its neutral state with its age and the reset clock.
    assert.match(text, /Weekly \(7d\) {2}Unknown +\[UNKNOWN\] {2}Resets in 10h 19m/);
    assert.match(text, /pace unknown · sampled 3h 3[34]m ago/);
    // Nothing of the legacy risk reading survives where pace judged the window.
    assert.doesNotMatch(text, /\[AT RISK\]|\[OK\]|in reserve|in deficit|trending toward exhaustion|pace new requests|Pace view not provided/);
    assert.match(text, /Snapshot: /);
    // Technical details stay collapsed; `d` shows the pace evaluation and its evidence.
    assert.match(text, /\[d\] Technical details ▸/);
    assert.doesNotMatch(text, /Pace evaluated|score|evidence/);
    setup.mockInput.pressKey('d');
    text = await setup.waitForFrame(value => value.includes('Technical details') && value.includes('▾'));
    setup.mockInput.pressKey('END');
    text = await setup.waitForFrame(value => value.includes('Pace evaluated'));
    assert.match(text, /Pace evaluated [0-9]+s ago · coverage complete/);
    assert.match(text, /claude-opus-5-5 · BURN · eligible · surplus_before_reset/);
  } finally { unmount(); await client.close(); await setup.dispose(); }
});
