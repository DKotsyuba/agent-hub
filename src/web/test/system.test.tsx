/** Renders the System tab table, totals and notices from the explicit fixture rows. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { fixtureSystem } from '../../../packages/client/fixtures/system.ts';
import { LocaleProvider } from '../../i18n';

Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { ProcessTable, SystemNotice, SystemTotals, appendPoint, cpuTime, sparkPaths, sparkTop } = await import('../system');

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
  assert.match(html, /aria-haspopup="dialog"/);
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
  assert.match(html, />28,1\u00a0%</);
  assert.match(html, /13,5 ГБ из 64 ГБ/);
  assert.match(html, /2,31 · 1,74 · 1,12/);
  assert.match(html, /ядер: 12/);
  assert.equal(html.match(/class="system-spark-line"/g)?.length, 2);
  assert.equal(cpuTime(3_723_000), '1:02:03');
  assert.equal(cpuTime(999), '0:00:00');
});

test('the disk tile shows used of total, free space, the share and other mounts', () => {
  const html = renderToStaticMarkup(<LocaleProvider><SystemTotals data={data} history={[]} /></LocaleProvider>);
  assert.match(html, /Диск<\/span><strong>226 ГБ из 436 ГБ<\/strong><span class="web-muted">свободно 210 ГБ · 52 %/);
  assert.match(html, /class="system-bar" role="img" aria-label="Диск из 436 ГБ"><span style="width:51\.8%/);
  assert.match(html, /title="\/mnt\/data">\/mnt\/data 931 ГБ из 1,8 ТБ</);
  const missing = renderToStaticMarkup(<LocaleProvider><SystemTotals data={{ ...data, disk: null, disks: null }} history={[]} /></LocaleProvider>);
  assert.match(missing, /Диск<\/span><strong>—<\/strong><span class="web-muted">—/);
  assert.doesNotMatch(missing, /system-disk-others/);
  const empty = renderToStaticMarkup(<LocaleProvider><SystemTotals data={{ ...data, disk: { ...data.disk!, totalBytes: 0 } }} history={[]} /></LocaleProvider>);
  assert.match(empty, /свободно 210 ГБ · —/);
  assert.match(empty, /style="width:0\.0%"/);
});

test('unsupported and unavailable sources have distinct notices', () => {
  const unsupported = renderToStaticMarkup(<LocaleProvider><SystemNotice outcome="incompatible" /></LocaleProvider>);
  assert.match(unsupported, /не на Linux/);
  assert.match(unsupported, /web-empty/);
  const unavailable = renderToStaticMarkup(<LocaleProvider><SystemNotice outcome="unavailable" /></LocaleProvider>);
  assert.match(unavailable, /Данные системы недоступны/);
  assert.match(unavailable, /web-warning/);
});

test('state labels are short and the name column has no width cap of its own', () => {
  const html = renderToStaticMarkup(<LocaleProvider><ProcessTable rows={data.items} sort="cpu" dir="desc" onSort={() => {}} now={now} /></LocaleProvider>);
  assert.match(html, /data-column="state"><span class="system-mobile-label" aria-hidden="true">Состояние<\/span>Работает</);
  assert.match(html, />Спит</);
  assert.match(html, />Диск</);
  assert.match(html, />Зомби</);
  assert.doesNotMatch(html, /Ожидает|Выполняется|Ввод-вывод/);
  assert.match(html, /<th scope="col" data-column="name"/);
  assert.match(html, />Время работы</);
});

test('sparklines stretch the available history across the full width and draw one sample flat', () => {
  const pick = (point: { cpu: number }) => point.cpu;
  assert.equal(sparkPaths([], pick), null);
  assert.equal(sparkPaths([{ at: 5, cpu: 50, memory: 0 }], pick)!.line, 'M 0.0 16.5 L 120.0 16.5');
  const two = sparkPaths([{ at: 1000, cpu: 0, memory: 0 }, { at: 3000, cpu: 100, memory: 0 }], pick)!;
  assert.equal(two.line, 'M 0.0 31.0 L 120.0 2.0');
  assert.equal(two.area, 'M 0.0 31.0 L 120.0 2.0 L 120 31 L 0 31 Z');
  const html = renderToStaticMarkup(<LocaleProvider><SystemTotals data={data} history={[{ at: 1, cpu: 10, memory: 20 }]} /></LocaleProvider>);
  assert.equal(html.match(/class="system-spark-line"/g)?.length, 2);
});

test('sparklines use the smallest range that holds the peak and name it when it is narrower than 0-100%', () => {
  const pick = (point: { cpu: number }) => point.cpu;
  const series = (...values: number[]) => values.map((cpu, at) => ({ at: at * 1000, cpu, memory: 0 }));
  assert.equal(sparkTop([], pick), 10);
  assert.equal(sparkTop(series(5, 7), pick), 10);
  assert.equal(sparkTop(series(8, 9), pick), 25);
  assert.equal(sparkTop(series(20, 30), pick), 50);
  assert.equal(sparkTop(series(40, 60), pick), 100);
  assert.equal(sparkTop(series(40, 100), pick), 100);
  assert.equal(sparkPaths(series(0, 25), pick, 25)!.line, sparkPaths(series(0, 100), pick)!.line);
  const html = renderToStaticMarkup(<LocaleProvider><SystemTotals data={data} history={[{ at: 1, cpu: 10, memory: 20 }, { at: 2, cpu: 12, memory: 22 }]} /></LocaleProvider>);
  assert.match(html, /class="system-spark-scale"[^>]*>0–25\u00a0%</);
  assert.match(html, /class="system-spark-scale"[^>]*>0–50\u00a0%</);
  const flat = renderToStaticMarkup(<LocaleProvider><SystemTotals data={data} history={[{ at: 1, cpu: 10, memory: 20 }]} /></LocaleProvider>);
  assert.match(flat, /data-collecting="true"/);
  assert.doesNotMatch(flat, /system-spark-scale/);
});
