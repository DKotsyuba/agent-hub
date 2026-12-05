/** Exercises browser navigation against the extracted archive's isolated smoke origin. */
import assert from 'node:assert/strict';
import { createBrowser, setViewport } from './browser-support.mjs';

const origin = new URL(process.argv[2]);
assert.equal(origin.hostname, '127.0.0.1');
const browser = await createBrowser();
const fixture = '[data-focus-key^="release-fixture:"]';
try {
  await browser.url(origin + 'sessions');
  await browser.execute(() => localStorage.setItem('agent-hub-locale', 'en'));
  for (const [width, height] of [[1440, 900], [1100, 720], [390, 844]]) {
    for (const palette of ['neutral', 'zinc', 'stone']) {
      await setViewport(browser, width, height);
      await browser.execute(value => localStorage.setItem('agent-hub-palette', value), palette);
      await browser.refresh();
      await browser.$(fixture).waitForDisplayed();
      await browser.waitUntil(() => browser.$$('.web-brand-status[data-tone=good]').length.then(count => count > 0));
      assert.equal(await browser.execute(() => document.documentElement.dataset.palette), palette);
      assert.ok(await browser.execute(() => document.documentElement.classList.contains('dark')));
      assert.ok(await browser.execute(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      await browser.execute(selector => document.querySelector(selector).focus(), fixture);
      await browser.keys('Enter');
      await browser.$('.web-detail-pane').waitForDisplayed();
      await browser.waitUntil(() => browser.execute(() => document.activeElement?.matches('.web-detail-pane .web-back')));
      assert.equal(await browser.execute(() => document.querySelector('.web-detail-pane h1')?.hasAttribute('tabindex')), false);
      assert.equal(await browser.execute(() => getComputedStyle(document.activeElement).outlineStyle), 'none');
      assert.equal(await browser.execute(() => getComputedStyle(document.activeElement).boxShadow), 'none');
      await browser.back();
      await browser.waitUntil(() => browser.execute(selector => document.activeElement?.matches(selector), fixture));
    }
  }
  // A syntactically valid cursor from a different Hub lifetime must recover at the first page.
  await browser.url(origin + 'sessions?cursor=' + 'A'.repeat(11) + '.e30.' + 'A'.repeat(43));
  await browser.$(fixture).waitForDisplayed();
  const info = browser.$('.web-list-pane button[aria-label="Information"]');
  await info.click();
  const evidence = browser.$('[role="dialog"]');
  await evidence.waitForDisplayed();
  assert.match(await evidence.getText(), /Sessions — information/);
  assert.match(await evidence.getText(), /Producer time|Observed/);
  await browser.keys('Escape');
  await evidence.waitForDisplayed({ reverse: true });
  await browser.url(origin + 'sessions?q=no-matching-fixture');
  await browser.waitUntil(async () => (await browser.$('main').getText()).includes('No filter matches'));
  await setViewport(browser, 1440, 900);
  await browser.$('.web-rail-toggle').click();
  const sidebar = await browser.$('.web-shell').getAttribute('data-sidebar');
  await browser.refresh();
  assert.equal(await browser.$('.web-shell').getAttribute('data-sidebar'), sidebar);
  await browser.url(origin + 'system');
  const tabs = browser.$('.collector-heading [role="tablist"]');
  assert.equal(await tabs.$$('[role="tab"]').length, 3);
  const processes = tabs.$('button=Processes');
  await processes.click();
  assert.equal(await processes.getAttribute('aria-selected'), 'true');
  const docker = tabs.$('button=Docker');
  await docker.click();
  assert.equal(await docker.getAttribute('aria-selected'), 'true');
  await browser.$('#system-collector-body').waitForDisplayed();
  console.log('Browser smoke passed for all three dark palettes, three viewports, keyboard navigation, sidebar persistence and System tabs.');
} finally {
  await browser.deleteSession();
}
