/** Renders the System tab table, totals and notices from the explicit fixture rows. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { fixtureSystem } from '../../../packages/client/fixtures/system.ts';
import { LocaleProvider } from '../../i18n';

Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { ProcessTable, SystemNotice, SystemTotals, appendPoint, cpuTime } = await import('../system');

const now = 1_800_000_000_000;
const query = { route: 'system', sort: 'cpu', dir: 'desc', filter: 'all', q: '', limit: 200 } as const;
const data = fixtureSystem(query, 'populated', now).data!;

test('the table marks the sorted column, links agents and shows Russian headers', () => {
  const html = renderToStaticMarkup(<LocaleProvider><ProcessTable rows={data.items} sort="cpu" dir="desc" onSort={() => {}} now={now} /></LocaleProvider>);
  for (const header of ['Процесс', 'PID', 'Пользователь', '% ЦП', 'Время ЦП', 'Потоки', 'Память', 'Агент']) assert.match(html, new RegExp('>' + header + '<'));
  assert.equal(html.match(/aria-sort="descending"/g)?.length, 1);
  assert.match(html, /aria-sort="descending"><button type="button">% ЦП/);
  assert.ok(html.indexOf('rustc') < html.indexOf('claude'));
  assert.match(html, /href="\/sessions\/ag-20261203-101500-a1b2c3d4e5"/);
  assert.match(html, />hub-sysmon</);
  assert.match(html, />187,4</);
  assert.match(html, /1,3 ГБ/);
  assert.match(html, /node · vite/);
  assert.match(html, /title="python3.12 -m pytest -q tests"/);
  assert.match(html, /aria-expanded="false"/);
  const ascending = renderToStaticMarkup(<LocaleProvider><ProcessTable rows={data.items} sort="name" dir="asc" onSort={() => {}} now={now} /></LocaleProvider>);
  assert.match(ascending, /aria-sort="ascending"><button type="button">Процесс/);
});

test('totals show CPU, memory, load and counts with sparklines', () => {
  const history = appendPoint(appendPoint([], { ...data, sampledAtMs: now - 2000 }), data);
  assert.equal(history.length, 2);
  assert.equal(appendPoint(history, data).length, 2);
  assert.equal(appendPoint(history, { ...data, sampledAtMs: now + 6 * 60_000 }).length, 1);
  const html = renderToStaticMarkup(<LocaleProvider><SystemTotals data={data} history={history} /></LocaleProvider>);
  assert.match(html, /Загрузка ЦП/);
  assert.match(html, />28 %</);
  assert.match(html, /13,5 ГБ из 64 ГБ/);
  assert.match(html, /2,31 · 1,74 · 1,12/);
  assert.match(html, /ядер: 12/);
  assert.equal(html.match(/class="system-spark-line"/g)?.length, 2);
  assert.equal(cpuTime(3_723_000), '1:02:03');
  assert.equal(cpuTime(999), '0:00:00');
});

test('unsupported and unavailable sources have distinct notices', () => {
  const unsupported = renderToStaticMarkup(<LocaleProvider><SystemNotice outcome="incompatible" /></LocaleProvider>);
  assert.match(unsupported, /не на Linux/);
  assert.match(unsupported, /web-empty/);
  const unavailable = renderToStaticMarkup(<LocaleProvider><SystemNotice outcome="unavailable" /></LocaleProvider>);
  assert.match(unavailable, /Данные системы недоступны/);
  assert.match(unavailable, /web-warning/);
});
