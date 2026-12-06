/** Sortable System tables: ordering rules, persisted choice, Docker projects and image filters, CPU format. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runProcesses } from '../../../packages/domain/src/processes';
import fixtures from '../../../packages/client/fixtures/run-processes-v1.json';
import { LocaleProvider } from '../../i18n';
import { TooltipProvider } from '../../components/ui/tooltip';
import { decodeDocker, decodeDiskTree } from '../system-data';
import { diskFixture, dockerFixture } from '../system-fixture';
import { ariaSort, nextSort, readSort, sortRows, writeSort } from '../sort';
import { filterImages, imageFilterSummary } from '../docker-view';
import { formatCpu } from '../format';

Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { ImagesTable, ProjectsTable, VolumesTable } = await import('../DockerTables');
const { ProcessRows } = await import('../ProcessViewer');
const { orderDiskChildren, DISK_SORT } = await import('../SystemStorage');

/** Renders under the Russian locale with an empty saved-sort store. */
function render(element: ReactElement, saved: Record<string, string> = {}) {
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: (key: string) => saved[key] ?? (key === 'agent-hub-locale' ? 'ru' : null), setItem() {} }, configurable: true });
  return renderToStaticMarkup(<LocaleProvider><TooltipProvider>{element}</TooltipProvider></LocaleProvider>);
}

test('a header click flips the active column and starts a new one in its natural direction', () => {
  const first = { size: 'desc', name: 'asc' } as const;
  assert.deepEqual(nextSort({ key: 'size', dir: 'desc' }, 'size', first), { key: 'size', dir: 'asc' });
  assert.deepEqual(nextSort({ key: 'size', dir: 'asc' }, 'size', first), { key: 'size', dir: 'desc' });
  assert.deepEqual(nextSort({ key: 'size', dir: 'desc' }, 'name', first), { key: 'name', dir: 'asc' });
  assert.deepEqual(nextSort({ key: 'name', dir: 'asc' }, 'size', first), { key: 'size', dir: 'desc' });
  assert.equal(ariaSort({ key: 'size', dir: 'desc' }, 'size'), 'descending');
  assert.equal(ariaSort({ key: 'size', dir: 'asc' }, 'size'), 'ascending');
  assert.equal(ariaSort({ key: 'size', dir: 'asc' }, 'name'), undefined);
});

test('rows sort numerically and by locale, keep equal rows in place and put missing values last either way', () => {
  const rows = [{ n: 'b10', v: 5 }, { n: 'b2', v: null }, { n: 'a', v: 5 }, { n: 'c', v: 9 }];
  const accessors = { n: (row: typeof rows[number]) => row.n, v: (row: typeof rows[number]) => row.v };
  assert.deepEqual(sortRows(rows, { key: 'v', dir: 'desc' }, accessors).map(row => row.n), ['c', 'b10', 'a', 'b2']);
  assert.deepEqual(sortRows(rows, { key: 'v', dir: 'asc' }, accessors).map(row => row.n), ['b10', 'a', 'c', 'b2']);
  assert.deepEqual(sortRows(rows, { key: 'n', dir: 'asc' }, accessors).map(row => row.n), ['a', 'b2', 'b10', 'c']);
  assert.deepEqual(rows.map(row => row.n), ['b10', 'b2', 'a', 'c'], 'the input is not mutated');
});

test('the saved sort is read back, validated and ignored when it names an unknown column', () => {
  const store = new Map<string, string>();
  const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } };
  const fallback = { key: 'size', dir: 'desc' } as const;
  assert.deepEqual(readSort('t', fallback, ['size', 'name'], storage), fallback);
  writeSort('t', { key: 'name', dir: 'asc' }, storage);
  assert.deepEqual(readSort('t', fallback, ['size', 'name'], storage), { key: 'name', dir: 'asc' });
  assert.deepEqual(readSort('t', fallback, ['size'], storage), fallback);
  store.set('agent-hub-sort:t', '{"key":"size","dir":"sideways"}');
  assert.deepEqual(readSort('t', fallback, ['size', 'name'], storage), fallback);
  store.set('agent-hub-sort:t', 'not json');
  assert.deepEqual(readSort('t', fallback, ['size', 'name'], storage), fallback);
  assert.deepEqual(readSort('t', fallback, ['size', 'name'], { getItem() { throw new Error('blocked'); } }), fallback);
});

test('CPU shares show one decimal with the locale separator', () => {
  assert.equal(formatCpu(0.16803480783176217, 'ru-RU'), '0,2 %');
  assert.equal(formatCpu(12, 'ru-RU'), '12,0 %');
  assert.equal(formatCpu(0.04, 'en-GB'), '0.0 %');
  assert.equal(formatCpu(null, 'ru-RU'), '—');
});

test('image filters keep used and unused images and total each chip once per image id', () => {
  const images = [
    { id: 'a', reference: 'app:1', size_bytes: 100, created_at_ms: null, containers: 2 },
    { id: 'a', reference: 'app:latest', size_bytes: 100, created_at_ms: null, containers: 0 },
    { id: 'b', reference: 'db:1', size_bytes: 300, created_at_ms: null, containers: 0 },
  ];
  assert.deepEqual(filterImages(images, 'all').length, 3);
  assert.deepEqual(filterImages(images, 'used').map(image => image.reference), ['app:1']);
  assert.deepEqual(filterImages(images, 'unused').map(image => image.reference), ['app:latest', 'db:1']);
  assert.deepEqual(imageFilterSummary(images), { all: { count: 3, bytes: 400 }, used: { count: 1, bytes: 100 }, unused: { count: 2, bytes: 400 } });
});

test('the image tab offers three chips with counts and sizes and orders by size by default', () => {
  const { images } = decodeDocker(dockerFixture) as Extract<ReturnType<typeof decodeDocker>, { available: true }>;
  const html = render(<ImagesTable images={images} />);
  for (const name of ['Все', 'Используемые', 'Неиспользуемые']) assert.match(html, new RegExp('aria-pressed="(true|false)"[^>]*>' + name + '<span class="docker-filter-count">\\d+ · '));
  assert.match(html, /aria-pressed="true"[^>]*>Все</);
  assert.doesNotMatch(html, /Только неиспользуемые/);
  const sizes = images.map(image => image.size_bytes).sort((a, b) => b - a);
  const shown = [...html.matchAll(/<td[^>]*docker-mono[^>]*>([^<]+)<\/td>/g)].map(match => match[1]);
  assert.equal(shown[0], images.find(image => image.size_bytes === sizes[0])!.reference);
  assert.match(html, /aria-sort="descending"[^>]*>.*?Размер/);
  // A saved choice wins over the default.
  const byName = render(<ImagesTable images={images} />, { 'agent-hub-sort:docker-images': '{"key":"reference","dir":"asc"}' });
  assert.match(byName, /aria-sort="ascending"[^>]*>.*?Образ/);
  assert.equal([...byName.matchAll(/<td[^>]*docker-mono[^>]*>([^<]+)<\/td>/g)][0]![1], [...images.map(image => image.reference)].sort()[0]);
});

test('Compose projects are an aligned table: container count, state, one-decimal CPU, memory bar and volumes, largest memory first', () => {
  const { projects } = decodeDocker(dockerFixture) as Extract<ReturnType<typeof decodeDocker>, { available: true }>;
  const html = render(<ProjectsTable projects={[
    { ...projects[0]!, name: 'small', cpu_percent: 0.16803480783176217, memory_bytes: 1_000_000 },
    { ...projects[0]!, name: 'big', cpu_percent: 3.94, memory_bytes: 9_000_000 },
  ]} />);
  assert.ok(html.indexOf('>big<') < html.indexOf('>small<'));
  assert.match(html, /docker-num">0,2\u00a0%</);
  assert.match(html, />3,9 %</);
  assert.doesNotMatch(html, /0\.168|0,168/);
  assert.match(html, /\d+ контейнер/);
  assert.match(html, /aria-expanded="false"/);
  for (const name of ['Проект', 'Состояние', 'ЦП', 'Память', 'Тома']) assert.match(html, new RegExp('<button[^>]*>' + name + '<svg'));
  // The largest project fills its bar, a smaller one is proportional.
  const widths = [...html.matchAll(/class="size-bar"[^>]*><span style="width:([\d.]+)%"/g)].map(match => Number(match[1]));
  assert.deepEqual(widths, [100, 11.1]);
  assert.equal(html.match(/aria-sort="descending"/g)?.length, 1);
});

test('volumes sort by size and offer name, project and size headers', () => {
  const html = render(<VolumesTable volumes={[
    { name: 'a', project: 'p', size_bytes: 10, containers: [] }, { name: 'b', project: null, size_bytes: 90, containers: ['x'] }, { name: 'c', project: 'q', size_bytes: null, containers: [] },
  ]} />);
  assert.deepEqual([...html.matchAll(/<td[^>]*docker-mono[^>]*>([^<]+)<\/td>/g)].map(match => match[1]), ['b', 'a', 'c']);
  for (const name of ['Том', 'Проект', 'Размер']) assert.match(html, new RegExp('<button[^>]*>' + name + '<svg'));
});

test('folders keep openable-first grouping under every sort and sort inside each group', () => {
  const tree = decodeDiskTree(diskFixture);
  const child = (name: string, size_bytes: number, files: number, has_children: boolean) => ({ ...tree.children[0]!, name, path: '/' + name, size_bytes, files, has_children, modified_at_ms: size_bytes });
  const children = [child('b', 5, 1, false), child('a', 9, 3, true), child('z', 2, 7, true), child('m', 8, 2, false)];
  const names = (key: (typeof DISK_SORT.keys)[number], dir: 'asc' | 'desc') => orderDiskChildren(children, { key, dir }).map(item => item.name);
  assert.deepEqual(names('size', 'desc'), ['a', 'z', 'm', 'b']);
  assert.deepEqual(names('size', 'asc'), ['z', 'a', 'b', 'm']);
  assert.deepEqual(names('name', 'asc'), ['a', 'z', 'b', 'm']);
  assert.deepEqual(names('files', 'desc'), ['z', 'a', 'm', 'b']);
  assert.deepEqual(names('modified', 'desc'), ['a', 'z', 'm', 'b']);
  assert.deepEqual(names('share', 'desc'), names('size', 'desc'));
});

test('session processes sort by memory first, show one-decimal CPU and expose aria-sort headers', () => {
  const snapshot = runProcesses(fixtures.snapshot);
  const items = snapshot.items.map((item, index) => ({ ...item, cpu_percent: 0.16803480783176217 + index, rss_bytes: 1000 * (index + 1) }));
  const html = render(<ProcessRows snapshot={{ ...snapshot, boundary: 'boundary', items }} tail={() => () => {}} selected={null} select={() => {}} />);
  assert.match(html, /role="columnheader" aria-sort="descending"><button[^>]*>Память/);
  assert.match(html, /0,2 %/);
  assert.doesNotMatch(html, /0\.168|0,168/);
  const byCpu = render(<ProcessRows snapshot={{ ...snapshot, boundary: 'boundary', items }} tail={() => () => {}} selected={null} select={() => {}} />, { 'agent-hub-sort:session-processes': '{"key":"cpu","dir":"asc"}' });
  assert.match(byCpu, /role="columnheader" aria-sort="ascending"><button[^>]*>ЦП/);
});
