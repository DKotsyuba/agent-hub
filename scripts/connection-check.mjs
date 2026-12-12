/**
 * Browser checks of the full-screen connection-loss view against `scripts/connection-fixture.mjs` (run `vite build` first).
 * The fixture process is owned here: killing it is a real connection refusal, restarting it is the recovery.
 * Usage: node scripts/connection-check.mjs [PORT=4190]
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createBrowser, setViewport, screenshot } from './browser-support.mjs';

const port = process.argv[2] ?? '4190';
const origin = 'http://127.0.0.1:' + port;
const deepLink = origin + '/sessions/demo-inspect/history?execution=exec-inspect&x=1#h';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
/** Fixture server child; `start` waits until it answers. */
let child = null;
async function start() {
  child = spawn('bun', ['--no-install', 'scripts/connection-fixture.mjs', port], { stdio: 'ignore' });
  for (let i = 0; i < 50; i += 1) { if (await fetch(origin + '/api/v1/health').then(r => r.ok, () => false)) return; await wait(100); }
  throw new Error('fixture did not start');
}
/** Kills the fixture: the next connection is refused. */
async function stop() { child?.kill(); child = null; await wait(300); }
/** Switches a runtime failure mode of the running fixture. */
const mode = name => fetch(origin + '/__fixture/' + name);
const browser = await createBrowser();
/** Lost view visible, with the shell absent. */
const lost = () => browser.execute(() => !!document.querySelector('.web-lost') && !document.querySelector('nav'));
/** Application visible again. */
const shell = () => browser.execute(() => !!document.querySelector('nav') && !document.querySelector('.web-lost'));
const until = (fn, timeout = 25000) => browser.waitUntil(fn, { timeout, interval: 200 });
const report = [];

try {
  await start();
  await setViewport(browser, 1100, 720);
  await browser.url(deepLink);
  await browser.execute(() => localStorage.setItem('agent-hub-locale', 'ru'));
  await browser.url(deepLink);
  await until(shell);
  const entries = await browser.execute(() => window.history.length);

  // 1. Real refusal while on a deep link: only the interruption remains, the address is untouched.
  await stop();
  await browser.execute(() => window.dispatchEvent(new Event('offline')));
  await until(lost);
  assert.equal(await browser.$('h1').getText(), 'Нет соединения с сервером');
  assert.equal(await browser.execute(() => document.querySelectorAll('button').length), 1, 'one control');
  assert.equal(await browser.execute(() => document.querySelectorAll('a, nav, input, [role=dialog], [tabindex]:not(button)').length), 0, 'no navigation or inputs');
  assert.equal(await browser.execute(() => document.activeElement?.classList.contains('web-lost-retry')), true, 'focus on Retry');
  await browser.keys(['1']); await browser.keys(['r']); await browser.keys(['?']); await browser.keys(['/']);
  assert.equal(await browser.getUrl(), deepLink, 'shortcuts do nothing; the address is untouched');
  assert.equal(await browser.execute(() => history.length), entries, 'no history entries');
  await screenshot(browser, 'connection-lost');
  report.push('refusal: single-button view, no navigation, address and history untouched');

  // 2. Manual retry while still down keeps the view and says so.
  await browser.$('.web-lost-retry').click();
  await until(() => browser.$('.web-lost-status').getText().then(text => text === 'Сервер по-прежнему недоступен.'), 8000);
  report.push('manual retry: busy then "still unreachable"');

  // 3. Recovery: automatic, same deep link, no new history entries.
  await start();
  await until(shell);
  assert.equal(await browser.getUrl(), deepLink);
  assert.equal(await browser.execute(() => history.length), entries);
  report.push('autoresume to the same path, query and hash');

  // 4. Plain-text 503 on health is a loss and leaves through the Retry button.
  await mode('health503');
  await browser.execute(() => window.dispatchEvent(new Event('online')));
  await until(lost);
  await mode('up');
  await browser.$('.web-lost-retry').click();
  await until(shell, 8000);
  assert.equal(await browser.getUrl(), deepLink);
  report.push('health 503: view shown, Retry restores');

  // 5. 401/403 on health and one failing producer never take the shell away.
  for (const name of ['health401', 'health403', 'sessions503']) {
    await mode(name);
    for (let i = 0; i < 3; i += 1) { await browser.execute(() => window.dispatchEvent(new Event('online'))); await wait(1300); }
    assert.equal(await shell(), true, name + ' keeps the application');
  }
  await mode('up');
  report.push('401/403 and a failing producer keep the application and its navigation');

  // 6. Probes never overlap, however many triggers fire.
  const stats = await (await fetch(origin + '/__fixture/stats')).json();
  assert.equal(stats.healthMaxParallel, 1);
  report.push('at most one health probe in flight');
  console.log(JSON.stringify({ ok: true, report }, null, 2));
} finally {
  await browser.deleteSession().catch(() => {});
  await stop();
}
