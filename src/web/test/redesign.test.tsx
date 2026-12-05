/** Redesign contracts for persisted palettes, collector decoding and the System tab names. */
import assert from 'node:assert/strict';
import test from 'node:test';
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

test('the System card exposes three named tabs and a separate collapse control', async () => {
  Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
  const { SystemMonitor } = await import('../system');
  const html = renderToStaticMarkup(<LocaleProvider><SystemMonitor fixture /></LocaleProvider>);
  assert.equal(html.match(/role="tab"/g)?.length, 3);
  assert.match(html, /Дерево диска/);
  assert.match(html, />Процессы</);
  assert.match(html, />Docker</);
  assert.match(html, /aria-expanded="true"[^>]*aria-controls="system-collector-body"/);
});

test('disk tiles split at 58 percent and retain the trailing uncounted allocation', async () => {
  Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
  const { diskMapRows } = await import('../SystemStorage');
  assert.deepEqual(diskMapRows([46, 22, 18, 14]), [
    { start: 0, end: 2, sum: 68 }, { start: 2, end: 4, sum: 32 },
  ]);
  assert.deepEqual(diskMapRows([100]), [{ start: 0, end: 1, sum: 100 }]);
});
