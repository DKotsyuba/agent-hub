/** Renders the Memory page sections from the explicit fixture workspaces in both interface languages. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { memoryOverview, memorySearch, type MemoryWorkspace, type Observation } from '@agent-hub/domain';
import { fixtureMemory, fixtureMemorySearch } from '../../../packages/client/fixtures/memory.ts';
import { LocaleProvider } from '../../i18n';
import { translations, english } from '../strings';

Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { MemoryNotice, MemoryTabs, SearchHit, WorkspaceView, memoryHref } = await import('../memory');

/** Static markup of one element under the chosen locale. */
function render(element: ReactElement, locale: 'ru' | 'en' = 'ru') {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => locale, setItem() {} }, configurable: true });
  try { return renderToStaticMarkup(<LocaleProvider>{element}</LocaleProvider>); }
  finally { if (previous) Object.defineProperty(globalThis, 'localStorage', previous); else delete (globalThis as { localStorage?: unknown }).localStorage; }
}

const now = 1_800_000_000_000;
const overview = memoryOverview(fixtureMemory({ route: 'memory' }, 'populated', now).data);
const byName = (name: string): MemoryWorkspace => overview.workspaces.find(entry => entry.name === name)!.workspace!;
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('a ready workspace shows its build, embeddings, members with revisions and fetch, pool health and warnings in Russian', () => {
  const html = render(<WorkspaceView workspace={byName('canary-main')} now={now} />);
  const plain = text(html);
  for (const pattern of [/Готово/, /Последняя сборка/, /7 минут назад/, /инкрементальная/, /48\s210/, /3\s912/, /641,73 МБ/, /Эмбеддинги/, /text-embedding-canary-1/,
    /1\s536/, /≈ 0,00084 \$/, /Репозитории/, /fetch каждые 300 с/, /обновлено/, /без изменений/, /ошибка/, /exit status: 128/, /Источник Pool/, /доступен/,
    /пулов: 12, в области: 4, связано: 3/, /skipped worktree/, /2 минуты назад/, /4 минуты назад/]) assert.match(plain, pattern);
  assert.match(html, /<code title="a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1">a1a1a1a1a1<\/code>/);
  assert.match(html, /<code title="b2b2[^"]+">b2b2b2b2b2<\/code>/);
  assert.match(html, /origin\/release/);
  assert.match(plain, /fetch не выполнялся/);
  assert.match(html, /data-tone="good"[^>]*>Готово/);
  assert.match(html, /<ul[^>]*aria-label="Виды фрагментов"/);
  assert.match(html, /aria-label="Предупреждения сборки"/);
  assert.doesNotMatch(html, /role="progressbar"/);
});

test('the same sections read in English', () => {
  const plain = text(render(<WorkspaceView workspace={byName('canary-main')} now={now} />, 'en'));
  for (const pattern of [/Ready/, /Last build/, /7 minutes ago/, /Embeddings/, /Members/, /fetch every 300 s/, /updated/, /Pool source/, /12 pools seen, 4 in scope, 3 linked/, /skipped worktree/, /2 minutes ago/]) assert.match(plain, pattern);
  assert.doesNotMatch(plain, /Память|Готово/);
});

test('a running build draws a determinate bar with phase, counters, elapsed time and ETA', () => {
  const html = render(<WorkspaceView workspace={byName('canary-lab')} now={now} />);
  assert.match(html, /role="progressbar"[^>]*aria-label="Ход сборки"[^>]*aria-valuenow="63"|aria-valuenow="63"[^>]*role="progressbar"/);
  const plain = text(html);
  for (const pattern of [/Идёт сборка/, /63%/, /эмбеддинги/, /2\s711 \/ 4\s214 файлов/, /12\s400 \/ 19\s800 входов/, /20\s500 фрагментов/, /прошло 2 мин/, /осталось 1 мин/]) assert.match(plain, pattern);
  assert.doesNotMatch(html, /Последняя сборка/);
});

test('an older resident shows an indeterminate bar, its legacy phase and a note instead of a percent', () => {
  const html = render(<WorkspaceView workspace={byName('canary-legacy')} now={now} />);
  assert.match(html, /memory-progress-pending/);
  assert.match(html, /aria-valuetext="Процент не сообщается"/);
  const plain = text(html);
  for (const pattern of [/indexing/, /97\s970 фрагментов/, /прошло 23 с/, /не сообщает процент/, /fetch не выполнялся/]) assert.match(plain, pattern);
  assert.doesNotMatch(plain, /Источник Pool|\d+%/);
});

test('a failed refresh keeps the previous index visible with the reason', () => {
  const html = render(<WorkspaceView workspace={byName('canary-old')} now={now} />);
  const plain = text(html);
  assert.match(html, /data-tone="error"[^>]*>Ошибка/);
  assert.match(plain, /работает предыдущий индекс/);
  assert.match(plain, /embedding provider returned 429/);
  assert.match(plain, /3 дня назад/);
});

test('tabs list every workspace with a state dot and keep the URL as the selection', () => {
  const html = render(<MemoryTabs entries={overview.workspaces} selected="canary-main" select={() => {}} now={now} />);
  assert.equal(html.match(/role="tab"/g)?.length, 4);
  assert.match(html, /href="\/memory\?workspace=canary-main"[^>]*aria-selected="true"|aria-selected="true"[^>]*href="\/memory\?workspace=canary-main"/);
  assert.equal(memoryHref('a b'), '/memory?workspace=a%20b');
  assert.match(html, /aria-label="Поиск по памяти"|Поиск по памяти/);
  assert.match(html, /type="search"/);
  const failed = render(<MemoryTabs entries={[{ name: 'canary-gone', code: 'invalid_workspace', workspace: null }]} selected="canary-gone" select={() => {}} now={now} />);
  assert.match(failed, /Рабочее пространство неизвестно службе/);
  assert.doesNotMatch(failed, /type="search"/);
  // Nothing is searchable before the first build completes.
  assert.doesNotMatch(render(<MemoryTabs entries={overview.workspaces} selected="canary-lab" select={() => {}} now={now} />), /type="search"/);
});

/** One producer observation. */
const observation = (outcome: Observation['outcome']): Observation => ({ source: 'memory', producerAtMs: null, observedAtMs: 1, outcome });

test('notices tell a missing socket, an unknown protocol and an unlisted workspace set apart', () => {
  const title = (outcome: Observation['outcome'], configured = false) => text(render(<MemoryNotice observation={observation(outcome)} configured={configured} />));
  assert.match(title('unavailable'), /Agent Memory недоступна/);
  assert.match(title('incompatible'), /не поддерживается/);
  assert.match(title('missing'), /Список рабочих пространств не задан[^]*memory\.workspaces/);
  assert.match(title('missing', true), /Нет рабочих пространств/);
  assert.match(text(render(<MemoryNotice observation={observation('unavailable')} configured={false} />, 'en')), /Agent Memory is unavailable/);
});

test('a search hit shows rank, role, the pinned reference parts and numbered lines', () => {
  const found = memorySearch(fixtureMemorySearch({ route: 'memorySearch', workspace: 'canary-main', q: 'settle', k: 8 }, 'populated', now).data);
  const html = render(<ul>{found.hits.map(hit => <SearchHit key={hit.rank} hit={hit} />)}</ul>);
  assert.equal(html.match(/class="memory-hit"/g)?.length, 3);
  assert.match(html, /<code class="memory-ref" title="canary-api\/src\/ledger\.rs:120-148@origin\/main">canary-api\/src\/ledger\.rs<span>:120-148<\/span><small>@origin\/main<\/small><\/code>/);
  assert.match(html, /120  pub fn settle\(entry: &amp;Entry\)/);
  assert.match(html, />актуально</);
  assert.match(text(html), /Settlement never writes a negative balance/);
  assert.deepEqual(fixtureMemorySearch({ route: 'memorySearch', workspace: 'w', q: 'nothing', k: 8 }, 'populated', now).observations[0].outcome, 'missing');
});

test('every Memory string has a Russian and an English entry', () => {
  const used = ['Memory', 'Tab memory', 'Memory search action', 'Memory unavailable description', 'Memory code unavailable description', 'Memory phase embed', 'Memory fetch failed'];
  for (const key of used) assert.ok(Object.hasOwn(translations, key) || key === 'Memory', key);
  const memoryKeys = (catalog: Record<string, string>) => Object.keys(catalog).filter(key => key.startsWith('Memory ')).sort();
  const ruOnly = memoryKeys(translations).filter(key => !Object.hasOwn(english, key));
  assert.deepEqual(ruOnly, []);
  assert.deepEqual(memoryKeys(english).filter(key => !Object.hasOwn(translations, key)), []);
});
