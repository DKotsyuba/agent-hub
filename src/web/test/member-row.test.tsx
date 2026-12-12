/** Renders a Pool member as a session-style row with its live status and transcript link. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import type { PoolMember } from '@agent-hub/domain';
import { TooltipProvider } from '../../components/ui/tooltip';
import { LocaleProvider } from '../../i18n';

// The shared web client binds a same-origin base URL at module load; the renderer needs no network.
Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { Member } = await import('../details');
const { SessionCard } = await import('../lists');

/** A linked member whose Run row is currently working. */
const working: PoolMember = {
  id: 'm-seat-00', name: 'Worker', role: 'implement', task: 'Исследователь (лидер): проверь план', state: 'active', runtime: 'claude-code',
  seat: { id: 'seat-00', profile: 'лидер', admission: 'admitted', joined: true },
  session: { sessionId: 'ag-20261107-002455-e0caf0d956', execution: null, match: 'unverified' },
  run: {
    id: 'ag-20261107-002455-e0caf0d956', execution: null, sequence: 1, status: 'running', runtime: 'claude-code',
    model: 'claude-sonnet-5-5', effort: 'high', profile: 'implement', name: null,
    summary: 'Исследователь (лидер): проверь план', workdir: '/home/pluto/projects/strategy-lab', projectId: null, projectInferred: false,
    phase: 'running', phaseStartedAtMs: 0, idleMs: null, createdAtMs: 0, finishedAtMs: null, observedAtMs: 0,
    progressAtMs: null, elapsedMs: 0, silenceMs: null, lastAction: null, failureKind: null, failureText: null, answerAvailable: null,
  },
  lineage: null,
};

/** Render Russian strings independently of the preceding test file's locale. */
function renderRussian(tree: ReactNode) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => 'ru' }, configurable: true });
  try { return renderToStaticMarkup(tree); }
  finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
}

/** Renders one member row inside the required locale provider and returns its markup. */
function markup(item: PoolMember, now: number) {
  return renderRussian(<LocaleProvider><TooltipProvider><Member item={item} now={now} /></TooltipProvider></LocaleProvider>);
}

test('a working member renders exactly its Sessions row: status, title, model and folder, footer and transcript link', () => {
  const now = Date.UTC(2026, 10, 26, 13, 17);
  const item = { ...working, run: { ...working.run!, phaseStartedAtMs: now - 720_000, observedAtMs: now } };
  const html = markup(item, now);
  assert.match(html, /href="\/sessions\/ag-20261107-002455-e0caf0d956"/);
  assert.match(html, /web-spin/);
  assert.match(html, />Выполняется · 12 мин/);
  assert.match(html, /Claude Sonnet 5\.5 · high · strategy-lab/);
  assert.match(html, /Запущен/);
  assert.doesNotMatch(html, /Подробнее/);
});

test('a member without a Run row keeps a neutral state badge and is not a link', () => {
  const item: PoolMember = {
    ...working, session: null, run: null,
    seat: { id: 'seat-01', profile: 'review', admission: 'pending', joined: false }, state: 'pending',
  };
  const html = markup(item, 0);
  assert.match(html, /data-tone="neutral"/);
  assert.match(html, />Ожидает</);
  assert.match(html, /Сессия не привязана/);
  assert.doesNotMatch(html, /<a /);
});

test('waiting rows share the warning badge while active rows and old source rows omit it', () => {
  const now = Date.UTC(2026, 10, 27, 10, 0);
  const heldMessages = { count: 3, oldestAtMs: Date.UTC(2026, 10, 27, 9, 38) };
  const run = { ...working.run!, phase: 'idle' };
  const expected = /data-tone="warning">недоставлено: 3 с 10:38/;
  assert.match(markup({ ...working, run, heldMessages }, now), expected);
  assert.doesNotMatch(markup({ ...working, run }, now), /недоставлено/);
  assert.doesNotMatch(markup({ ...working, heldMessages }, now), /недоставлено/);
  assert.match(renderRussian(<LocaleProvider><TooltipProvider>
    <SessionCard row={{ ...run, heldMessages }} now={now} />
  </TooltipProvider></LocaleProvider>), expected);
});
