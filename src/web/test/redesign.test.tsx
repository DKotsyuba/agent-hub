/** Redesign contracts for persisted palettes, collector decoding and the System tab names. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleProvider } from '../../i18n';
import { decodeDiskTree, decodeDocker, decodeScan } from '../system-data';
import { diskFixture, dockerFixture } from '../system-fixture';
import { palettes, savedPalette } from '../palette';

test('the palette survives a preference read and unknown values select Neutral', () => {
  for (const palette of palettes) {
    const storage = { getItem(key: string) { return key === 'agent-hub-palette' ? palette : null; } };
    assert.equal(savedPalette(storage), palette);
  }
  assert.equal(savedPalette({ getItem: () => 'light' }), 'neutral');
  assert.equal(savedPalette({ getItem() { throw new Error('blocked'); } }), 'neutral');
});

test('the disk decoder validates access, size, path and accepted scans', () => {
  const decoded = decodeDiskTree(diskFixture);
  assert.equal(decoded.children[0].access, 'ok');
  assert.equal(decodeDiskTree({ ...diskFixture, scanned_at_ms: null }).scanned_at_ms, null);
  assert.throws(() => decodeDiskTree({ ...diskFixture, path: 'relative' }), /absolute path/);
  assert.throws(() => decodeDiskTree({ ...diskFixture, children: [{ ...diskFixture.children[0], access: 'other' }] }), /children\[0\].access/);
  assert.throws(() => decodeDiskTree({ ...diskFixture, size_bytes: -1 }), /size_bytes/);
  assert.deepEqual(decodeScan({ scan_started_at_ms: 20 }), { scan_started_at_ms: 20 });
});

test('the Docker decoder keeps unavailable and compose-less inventory distinct', () => {
  const unavailable = decodeDocker({ schema_version: 1, observed_at_ms: 20, available: false, error: 'permission denied' });
  assert.equal(unavailable.available, false);
  assert.equal(unavailable.error, 'permission denied');
  const data = decodeDocker({ ...dockerFixture, projects: [{ ...dockerFixture.projects[0], name: null, compose: false }] });
  assert.ok(data.available);
  assert.equal(data.projects[0].name, null);
  assert.equal(data.projects[0].containers[0].memory_limit_bytes, null);
  assert.equal(data.images[0].containers, 0);
  assert.throws(() => decodeDocker({ ...dockerFixture, totals: null }), /totals/);
});

test('the System card exposes three named tabs and stays expanded', async () => {
  Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
  const { SystemMonitor } = await import('../system');
  const html = renderToStaticMarkup(<LocaleProvider><SystemMonitor fixture /></LocaleProvider>);
  assert.equal(html.match(/role="tab"/g)?.length, 3);
  assert.match(html, /Дерево диска/);
  assert.match(html, />Процессы</);
  assert.match(html, />Docker</);
  assert.doesNotMatch(html, /aria-controls="system-collector-body"/);
});

test('disk tiles compress large allocations and group tiny folders at both viewport sizes', async () => {
  Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
  const { planDiskMap } = await import('../SystemStorage');
  for (const sizes of [
    [117e9, 6.7e9, 5.25e9, 3.8e9, .46e9, 6.7e6, 3e6, 4000, 3000],
    [4.26e9, 471e6, 332e6, 190e6, 5e6, 2e6, 5000, 4000, 3000],
  ]) for (const width of [320, 1100]) {
    const folders = sizes.map((size_bytes, index) => ({
      ...diskFixture.children[0], access: 'ok' as const, size_bytes, path: '/' + index, name: String(index),
    }));
    const rows = planDiskMap(folders, 73e9, width);
    const tiles = rows.flatMap(row => row.tiles);
    assert.ok(rows.length <= 2 && tiles.length <= 8);
    assert.equal(tiles.at(-1)?.weight, Math.sqrt(73e9));
    assert.ok(tiles.some(tile => tile.omitted > 0));
    assert.equal(tiles.reduce((sum, tile) => sum + tile.size, 0), 73e9 + sizes.reduce((sum, size) => sum + size, 0));
    for (const row of rows) {
      assert.ok(row.tiles.length * 72 + (row.tiles.length - 1) * 3 <= width);
      assert.ok(row.tiles.every(tile => !tile.folder || (width - (row.tiles.length - 1) * 3) * tile.weight / row.sum >= 72));
    }
  }
});

test('keyboard focus never draws an outline or ring and no container takes focus', () => {
  const css = readFileSync(new URL('../../app.css', import.meta.url), 'utf8');
  assert.match(css, /\* \{\s*outline: none !important;\s*--tw-ring-shadow: 0 0 #0000 !important;/);
  assert.doesNotMatch(css, /:focus-visible \{ outline/);
  assert.match(css, /:focus-visible \{\s*background-color: var\(--focus-fill/);
  // Inputs and selects keep their resting border instead of the ring colour.
  assert.match(css, /\[data-slot=input\], \[data-slot=select-trigger\][^{]*\):focus-visible[^{]*\{\s*border-color: var\(--border\)/);
  // The Secrets detail heading only receives focus during navigation. It stays out of the tab order.
  const secrets = readFileSync(new URL('../Secrets.tsx', import.meta.url), 'utf8');
  assert.match(secrets, /<h2[^>]*tabIndex=\{-1\} data-secrets-detail>/);
  // Only the established tooltip anchors have other explicit focus targets.
  const sources = readdirSync(new URL('..', import.meta.url)).filter(name => /\.tsx$/.test(name));
  const focusable = sources.flatMap(name => {
    const source = readFileSync(new URL('../' + name, import.meta.url), 'utf8');
    const withoutNavigationHeadings = name === 'Secrets.tsx'
      ? source.replace(/<h2[^>]*tabIndex=\{-1\} data-secrets-detail>/, '')
      : name === 'SecretsVault.tsx' ? source.replace(/<h3 ref=\{heading\} tabIndex=\{-1\}>/g, '') : source;
    return [...withoutNavigationHeadings.matchAll(/tabIndex=\{(-?\d+)\}/g)].map(() => name);
  });
  assert.deepEqual(focusable.sort(), ['DockerActions.tsx', 'SystemStorage.tsx']);
});

test('one status colour table names every pace state and the legend sits under the order', async () => {
  const css = readFileSync(new URL('../../app.css', import.meta.url), 'utf8');
  assert.match(css, /--status-burn: oklch\(0\.70 0\.15 250\);/);
  assert.match(css, /--status-conserve: oklch\(0\.80 0\.16 80\);/);
  assert.match(css, /--status-exhausted: oklch\(0\.70 0\.19 22\);/);
  assert.match(css, /--status-fast: oklch\(0\.74 0\.17 52\);/);
  assert.match(css, /--status-steady: oklch\(0\.92 0 0\);/);
  assert.match(css, /--status-muted: oklch\(0\.67 0 0\);/);
  const { QuotaOrder } = await import('../pace');
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => 'ru', setItem() {} }, configurable: true });
  const html = renderToStaticMarkup(<LocaleProvider><QuotaOrder order={[]} /></LocaleProvider>);
  const legend = /<ul class="web-quota-legend"[^>]*>([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? '';
  assert.deepEqual([...legend.matchAll(/data-pace="(\w+)"/g)].map(match => match[1]), ['burn', 'conserve', 'fast', 'exhausted', 'steady', 'held']);
  for (const word of ['Дожечь', 'Беречь', 'Быстрый темп', 'Исчерпано', 'Ровно', 'Сдержано']) assert.match(legend, new RegExp(word));
});

test('disk children list openable folders first, then plain ones, each by size', async () => {
  const { orderDiskChildren, drillable } = await import('../SystemStorage');
  const child = (name: string, size_bytes: number, has_children: boolean, access: 'ok' | 'denied' | 'partial' = 'ok') =>
    ({ ...diskFixture.children[0], name, path: '/' + name, size_bytes, has_children, access });
  const ordered = orderDiskChildren([child('bin', 900, false), child('lib', 50, true), child('opt', 300, true), child('sbin', 400, false),
    child('root', 700, true, 'denied'), child('home', 800, true)]);
  // 'root' is unreadable, so it is a plain folder even though it has entries.
  assert.deepEqual(ordered.map(item => item.name), ['home', 'opt', 'lib', 'bin', 'root', 'sbin']);
  assert.deepEqual(ordered.filter(drillable).map(item => item.name), ['home', 'opt', 'lib']);
  assert.equal(orderDiskChildren([]).length, 0);
});

test('the files directly in a folder are its size minus its child directories and never negative', async () => {
  const { diskRemainder } = await import('../SystemStorage');
  const node = (size_bytes: number, files: number, sizes: number[]) =>
    ({ size_bytes, files, children: sizes.map((size, index) => ({ ...diskFixture.children[0], access: 'ok' as const, size_bytes: size, files: 10, path: '/' + index })) });
  assert.deepEqual(diskRemainder(node(1000, 50, [400, 300]), true), { bytes: 300, files: 30 });
  assert.deepEqual(diskRemainder(node(1000, 50, [600, 400]), true), { bytes: 0, files: 30 });
  assert.deepEqual(diskRemainder(node(500, 5, [400, 300]), true), { bytes: 0, files: 0 });
  // A hidden filter drops children from the response, so their bytes would be mistaken for files.
  assert.deepEqual(diskRemainder(node(1000, 50, [400]), false), { bytes: 0, files: 0 });
});

test('the files tile joins the treemap only when it is large enough', async () => {
  const { planDiskMap, FILES_TILE_PATH } = await import('../SystemStorage');
  const folder = (name: string, size_bytes: number) => ({ ...diskFixture.children[0], access: 'ok' as const, name, path: '/' + name, size_bytes });
  const files = (size_bytes: number) => ({ ...folder('files', size_bytes), path: FILES_TILE_PATH, has_children: false });
  const folders = [folder('a', 50e9), folder('b', 20e9), folder('c', 8e9)];
  const tiles = (rows: ReturnType<typeof planDiskMap>) => rows.flatMap(row => row.tiles);
  assert.ok(tiles(planDiskMap(folders, 0, 1100, files(10e9))).some(tile => tile.folder?.path === FILES_TILE_PATH));
  const small = tiles(planDiskMap(folders, 0, 1100, files(1000)));
  assert.ok(!small.some(tile => tile.folder?.path === FILES_TILE_PATH));
  assert.ok(small.every(tile => tile.omitted === 0), 'a table-only remainder never feeds the grouped tile');
  assert.equal(small.reduce((sum, tile) => sum + tile.size, 0), 78e9);
});
