/** Subagent tree: nesting, selection, truthful empty and untracked states, usage honesty, both locales. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SessionSubagents, Subagent } from '@agent-hub/domain';
import { fixtureSubagents } from '../../../packages/client/fixtures/subagents';
import { LocaleProvider } from '../../i18n';
import { subagentTree, treeUsage, usageTotal } from '../subagent-tree';

// The shared web client binds a same-origin base URL at module load; the renderer needs no network.
Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { SubagentTreeView } = await import('../SessionSubagents');

/** Renders under one locale inside the required provider. */
function render(element: ReactElement, locale: 'ru' | 'en' = 'ru') {
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: (key: string) => key === 'agent-hub-locale' ? locale : null, setItem() {} }, configurable: true });
  return renderToStaticMarkup(<LocaleProvider>{element}</LocaleProvider>);
}

const tree = fixtureSubagents['demo-inspect'];
const hrefFor = (id: string | null) => '/sessions/demo-inspect/subagents?execution=exec-inspect' + (id ? '&subagent=' + id : '');

/** Mounts the viewer around one tree with the given selection and an inert transcript. */
function view(value: SessionSubagents, selected: string | null = null, locale: 'ru' | 'en' = 'ru') {
  return render(<SubagentTreeView tree={value} selected={selected} hrefFor={hrefFor} select={() => {}}
    transcript={item => <div data-transcript={item.id} />} />, locale);
}

/** One minimal row for the pure helpers. */
const row = (id: string, parentId: string | null, extra: Partial<Subagent> = {}): Subagent => ({
  id, parentId, depth: 1, kind: 'spawn', label: null, role: null, model: null, effort: null, background: null, status: 'running', statusReason: null,
  startedAtMs: null, finishedAtMs: null, durationMs: null, activeMs: null, turnCount: null, task: null, taskComplete: true, finalAnswer: null,
  finalAnswerComplete: true, usage: null, transcriptRows: null, transcriptComplete: true, continuesId: null, ...extra,
});

test('children are nested under their parent, keep deep links and mark the selected row', () => {
  const html = view(tree, 'sa-fixture-read');
  assert.match(html, /<nav aria-label="Дерево субагентов"><ul class="subagent-tree">/);
  assert.match(html, /sa-fixture-map[\s\S]*?<ul class="subagent-children">[\s\S]*?sa-fixture-read/);
  assert.match(html, /href="\/sessions\/demo-inspect\/subagents\?execution=exec-inspect&amp;subagent=sa-fixture-read"[^>]*aria-current="true"/);
  assert.equal(html.match(/aria-current="true"/g)?.length, 1);
  assert.match(html, /Map session history/);
  assert.match(html, /model-beta · medium/);
  assert.match(html, /data-transcript="sa-fixture-read"/);
  assert.doesNotMatch(html, /data-transcript="sa-fixture-map"/);
});

test('statuses, reasons and unknown values are labelled in both locales without inventing finish times', () => {
  const ru = view(tree, 'sa-fixture-lost');
  for (const text of ['Работает', 'Завершён', 'Простаивает', 'Ошибка', 'Потерян родитель', 'супервизор потерян']) assert.ok(ru.includes(text), text);
  assert.match(ru, /Текст сокращён источником\./);
  assert.match(ru, /История этого субагента пуста\./);
  assert.doesNotMatch(ru, /data-transcript="sa-fixture-lost"/);
  const en = view(tree, 'sa-fixture-fail', 'en');
  for (const text of ['Running', 'Completed', 'Idle', 'Errored', 'Orphaned', 'Subagent tree', 'Final answer', 'The read failed with stale_boundary.']) assert.ok(en.includes(text), text);
});

test('only a tracked execution may say that no subagent was started', () => {
  const none = view(fixtureSubagents['demo-index']);
  assert.match(none, /В этом исполнении субагенты не запускались\./);
  assert.doesNotMatch(none, /<nav/);
  const untracked = view(fixtureSubagents['demo-finished']);
  assert.match(untracked, /Для этого запуска субагенты не отслеживаются\./);
  assert.match(untracked, /пустой список не означает, что субагенты не запускались/);
  assert.doesNotMatch(untracked, /В этом исполнении субагенты не запускались/);
  const english = view(fixtureSubagents['demo-index'], null, 'en');
  assert.match(english, /No subagents were started in this execution\./);
});

test('summary totals are lower bounds while any usage is missing, and a truncated tree says so', () => {
  const html = view({ ...tree, truncated: true });
  assert.match(html, /не меньше/);
  assert.match(html, /Расход неполный/);
  assert.match(html, /Дерево сокращено: показаны первые 5 субагентов\./);
  const complete = view({ tracking: 'codex_v1', truncated: false, items: [row('sa-a', null, { usage: { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, totalTokens: 3, complete: true } })] });
  assert.doesNotMatch(complete, /не меньше|Расход неполный/);
  assert.match(complete, /Токенов всего/);
});

test('a selection outside the tree is reported instead of silently showing another subagent', () => {
  assert.match(view(tree, 'sa-gone'), /Выбранного субагента нет в текущем дереве\./);
  assert.match(view(tree), /Выберите субагента/);
  assert.doesNotMatch(view(tree, 'sa-gone'), /data-transcript/);
});

test('rows that cannot be placed stay visible at the top level and cycles do not loop', () => {
  const rows = [row('sa-1', null), row('sa-2', 'sa-1'), row('sa-3', 'sa-missing'), row('sa-4', 'sa-5'), row('sa-5', 'sa-4'), row('sa-6', 'sa-6')];
  const roots = subagentTree(rows);
  assert.deepEqual(roots.map(node => node.item.id).sort(), ['sa-1', 'sa-3', 'sa-4', 'sa-5', 'sa-6']);
  assert.deepEqual(roots.find(node => node.item.id === 'sa-1')?.children.map(node => node.item.id), ['sa-2']);
  const all = (nodes: typeof roots): string[] => nodes.flatMap(node => [node.item.id, ...all(node.children)]);
  assert.deepEqual(all(roots).sort(), rows.map(item => item.id).sort());
});

test('usage helpers never turn unknown counters into zero', () => {
  const full = { inputTokens: 1, outputTokens: 2, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, totalTokens: 10, complete: true };
  assert.deepEqual(treeUsage([row('a', null, { usage: full }), row('b', null, { usage: full })]), { totalTokens: 20, complete: true });
  assert.deepEqual(treeUsage([row('a', null, { usage: full }), row('b', null)]), { totalTokens: 10, complete: false });
  assert.deepEqual(treeUsage([row('a', null)]), { totalTokens: null, complete: false });
  assert.deepEqual(treeUsage([]), { totalTokens: null, complete: false });
  assert.equal(usageTotal(null), null);
  assert.equal(usageTotal({ ...full, totalTokens: null }), 3);
  assert.equal(usageTotal({ ...full, totalTokens: null, outputTokens: null }), null);
});
