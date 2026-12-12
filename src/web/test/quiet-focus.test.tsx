/** Navigation focus must never open a tooltip on its own: only the page-initiated focus window is silent. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { holdTooltipOnPageFocus, programmaticFocus, quietFocus, quietReturnFocus } from '../quiet-focus';

/** Stand-in for a focus event whose default is reported the way React's synthetic event does. */
function focusEvent() {
  const event = { defaultPrevented: false, preventDefault() { event.defaultPrevented = true; } };
  return event;
}

/** Element double that dispatches its focus handler synchronously inside `focus()`, like the browser's focusin. */
function element(onFocus: () => void) {
  const double = { options: undefined as FocusOptions | undefined, focus(options?: FocusOptions) { double.options = options; onFocus(); } };
  return double as typeof double & HTMLElement;
}

test('a page-initiated focus move marks the trigger event handled, a user focus does not', () => {
  const during = focusEvent();
  const target = element(() => holdTooltipOnPageFocus(during));
  assert.equal(programmaticFocus(), false);
  quietFocus(target, { preventScroll: true });
  assert.equal(during.defaultPrevented, true, 'route focus keeps the Radix tooltip closed');
  assert.deepEqual(target.options, { preventScroll: true });
  assert.equal(programmaticFocus(), false);
  const user = focusEvent();
  holdTooltipOnPageFocus(user);
  assert.equal(user.defaultPrevented, false, 'Tab or pointer focus still opens the tooltip');
});

test('the silent window closes even when focusing throws and when a missing target is skipped', () => {
  assert.throws(() => quietFocus(element(() => { throw new Error('detached'); })), /detached/);
  assert.equal(programmaticFocus(), false);
  assert.doesNotThrow(() => quietFocus(null));
  assert.equal(programmaticFocus(), false);
});

test('a dialog focus return is silent for its synchronous dispatch only', async () => {
  const returning = focusEvent();
  quietReturnFocus();
  holdTooltipOnPageFocus(returning);
  assert.equal(returning.defaultPrevented, true);
  await Promise.resolve();
  assert.equal(programmaticFocus(), false);
  const later = focusEvent();
  holdTooltipOnPageFocus(later);
  assert.equal(later.defaultPrevented, false);
});

test('route and dialog focus in the shell, rail and rows go through the quiet helpers', () => {
  const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
  const lists = readFileSync(new URL('../lists.tsx', import.meta.url), 'utf8');
  const ui = readFileSync(new URL('../ui.tsx', import.meta.url), 'utf8');
  // Route focus restoration and the fallback to the current section never call focus() directly.
  const layout = app.slice(app.indexOf('const snapshot = restore.current'), app.indexOf('useLayoutEffect(() => applyPalette'));
  assert.doesNotMatch(layout, /\.focus\(/);
  assert.match(layout, /quietFocus\(back \?\? current,/);
  assert.match(layout, /quietFocus\(target,/);
  // Every tooltip trigger that route focus or a dialog return can land on is a quiet trigger.
  assert.doesNotMatch(app, /<TooltipTrigger/);
  assert.doesNotMatch(lists, /<TooltipTrigger/);
  assert.doesNotMatch(ui, /<TooltipTrigger/);
  assert.equal(app.match(/<QuietTooltipTrigger asChild>/g)?.length, 2);
  // A click or tap on a route link records its focus key without waking the link's tooltip.
  assert.match(ui, /dataset\.focusKey\) quietFocus\(event\.currentTarget,/);
  assert.match(app, /className="settings-dialog" onCloseAutoFocus=\{quietReturnFocus\}/);
  assert.match(ui, /className="web-info-dialog" showCloseButton=\{false\} onCloseAutoFocus=\{quietReturnFocus\}/);
});
