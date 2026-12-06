/** History view contracts: empty assistant turns collapse into their tool rows and the loading placeholder is delayed and stable. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SessionHistory } from '@agent-hub/domain';
import { LocaleProvider } from '../../i18n';

Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { TranscriptEntry } = await import('../history');
const { HistoryPending, HistorySkeleton, SKELETON_DELAY_MS, waitElapsed } = await import('../loading');

type Entry = SessionHistory['entries'][number];
type Part = Entry['head'];
const render = (element: ReactElement) => {
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: (key: string) => key === 'agent-hub-locale' ? 'ru' : null, setItem() {} }, configurable: true });
  return renderToStaticMarkup(<LocaleProvider>{element}</LocaleProvider>);
};
const part = (id: string, role: Part['role'], text: string, extra: Partial<Part> = {}): Part =>
  ({ id, position: id, role, name: null, sourceRef: null, text, atMs: 1_796_500_000_000, error: null, complete: true, ...extra }) as Part;
const entry = (head: Part, calls: Part[] = []): Entry => ({ head, calls, results: [], partialBefore: false, partialAfter: false }) as unknown as Entry;

test('an assistant turn without text shows no empty card or timestamp, while its tool calls still render', () => {
  const call = part('c1', 'tool_call', '{"command":"ls"}', { name: 'command' });
  for (const text of ['', '  \n\t']) {
    const html = render(<TranscriptEntry item={entry(part('a1', 'assistant', text), [call])} />);
    assert.doesNotMatch(html, /<article|web-message/);
    assert.match(html, /class="web-tool-group"/);
    assert.match(html, /web-tool-row/);
    assert.equal(html.match(/<summary>/g)?.length, 1);
  }
  assert.equal(render(<TranscriptEntry item={entry(part('a2', 'assistant', ' '))} />), '');
});

test('assistant text, errors and partial turns keep their card', () => {
  assert.match(render(<TranscriptEntry item={entry(part('a1', 'assistant', 'Готово'))} />), /web-message[\s\S]*Готово/);
  assert.match(render(<TranscriptEntry item={entry(part('a2', 'assistant', '', { error: true }))} />), /web-message/);
  assert.match(render(<TranscriptEntry item={entry(part('a3', 'assistant', '', { complete: false }))} />), /web-message/);
  assert.match(render(<TranscriptEntry item={entry(part('u1', 'user', ''))} />), /web-message/);
});

test('the history placeholder waits 150 ms, then looks like the list, and a following one continues the same wait', () => {
  assert.equal(render(<HistorySkeleton />), '', 'a first render shows nothing: fast loads never flash a skeleton');
  const state = { start: 0, end: 0 };
  assert.equal(waitElapsed(state, 10_000), 0);
  state.end = 10_050;
  assert.equal(waitElapsed(state, 10_100), 100, 'a skeleton mounted right after another one continues its wait');
  state.end = 10_240;
  assert.ok(waitElapsed(state, 10_250) >= SKELETON_DELAY_MS, 'the continued wait is already past the delay, so the second skeleton shows at once');
  state.end = 10_300;
  assert.equal(waitElapsed(state, 20_000), 0, 'a later read starts a new wait');
});

test('the placeholder is top-aligned in the feed container, so the first rows replace it in place', () => {
  const css = readFileSync(new URL('../web.css', import.meta.url), 'utf8');
  const rule = css.match(/^\.web-history-skeleton \{([^}]*)\}/m)?.[1] ?? '';
  assert.match(rule, /padding: 14px 0 48px/, 'same start/end padding as the virtualized list');
  assert.doesNotMatch(rule, /margin-top: auto|margin: auto/, 'never pinned to the bottom of the container');
  assert.doesNotMatch(css, /\.web-transcript:has\(> \.web-history-skeleton\)/, 'the container keeps the list layout');
  assert.match(render(<HistoryPending />), /class="web-transcript"[^>]*><\/div>/, 'the pending frame has the feed container (skeleton is delayed)');
});
