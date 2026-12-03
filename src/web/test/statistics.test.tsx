/** Statistics section: the address names the tab, former pages move to it, and the tab bar is one data-driven list. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { statisticsHref, statisticsRoute, statisticsTabs, statisticsTitle } from '../stats-route';

Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { Statistics } = await import('../statistics');
const { LocaleProvider } = await import('../../i18n');

test('each statistics address names one tab; bare, unknown and former addresses redirect to it', () => {
  assert.deepEqual(statisticsTabs.map(([key]) => key), ['speed', 'tasks']);
  assert.deepEqual(statisticsRoute('stats', 'speed'), { tab: 'speed', redirect: null });
  assert.deepEqual(statisticsRoute('stats', 'tasks'), { tab: 'tasks', redirect: null });
  assert.deepEqual(statisticsRoute('stats', undefined), { tab: 'speed', redirect: '/stats/speed' });
  assert.deepEqual(statisticsRoute('stats', 'unknown'), { tab: 'speed', redirect: '/stats/speed' });
  assert.deepEqual(statisticsRoute('model-speed', undefined), { tab: 'speed', redirect: '/stats/speed' });
  assert.deepEqual(statisticsRoute('tasks', undefined), { tab: 'tasks', redirect: '/stats/tasks' });
  for (const other of ['', 'quota', 'system', 'sessions', 'pools', 'incidents']) assert.equal(statisticsRoute(other, undefined), null, other);
  assert.equal(statisticsHref('tasks'), '/stats/tasks');
  assert.equal(statisticsTitle('tasks'), 'Tasks');
  assert.equal(statisticsTitle('speed'), 'Model speed');
  assert.equal(statisticsTitle(null), 'Statistics');
});

test('renders one tab per entry as an accessible link tab with only the active page', () => {
  const html = renderToStaticMarkup(<LocaleProvider><Statistics tab="tasks" select={() => {}} /></LocaleProvider>);
  assert.match(html, /role="tablist"[^>]*aria-label="Разделы статистики"/);
  assert.equal(html.match(/ role="tab"/g)?.length, statisticsTabs.length);
  assert.ok(html.includes('href="/stats/speed" type="button" role="tab" aria-selected="false"'));
  assert.ok(html.includes('href="/stats/tasks" type="button" role="tab" aria-selected="true"'));
  assert.ok(html.includes('class="panel tasks-panel"'));
  assert.doesNotMatch(html, /class="panel speed-panel"/);
});

test('desktop and phone layouts: one sidebar entry, a self-scrolling tab bar, captions only in phone cards', () => {
  const css = readFileSync(new URL('../web.css', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
  assert.ok(app.includes(`['stats', STATISTICS_PATH, 'Statistics', ChartNoAxesCombined]`));
  assert.doesNotMatch(app, /'\/model-speed'|'\/tasks'/);
  assert.match(css, /\.web-phone-nav \{\s*display: grid;\s*grid-template-columns: repeat\(7, minmax\(44px, 1fr\)\);/);
  assert.match(css, /\.web-stats-bar \{ flex: none; max-width: 100%; overflow-x: auto; \}/);
  assert.match(css, /\.web-stats-tabs a \{[^}]*white-space: nowrap; \}/);
  assert.match(css, /\.speed-filters \.choice-trigger \{[^}]*min-width: max-content; white-space: nowrap;/);
  /** Desktop: the cell-caption rule skips the phone captions, which stay hidden outside the phone block. */
  assert.match(css, /\.tasks-cell > :is\(strong, small, span, div\):not\(\.tasks-mobile-label\) \{ display: block; \}/);
  const phone = css.slice(css.indexOf('.tasks-mobile-label { display: none; }'));
  assert.match(phone, /\.tasks-mobile-label \{ display: none; \}/);
  assert.match(phone, /\.tasks-table \.tasks-row td\.tasks-cell:not\(\[data-primary\]\) \{ display: none; \}/);
  assert.match(phone, /\.tasks-row\[data-open\] td\.tasks-cell \{ display: block; \}/);
  assert.match(css, /\.tasks-key \{ position: sticky; left: 0;[^}]*white-space: nowrap;/);
});
