/** Renders the Memory page sections from the explicit fixture workspaces in both interface languages. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { memoryOverview, memorySearch, type MemoryVacuumRun, type MemoryWorkspace, type Observation } from '@agent-hub/domain';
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

test('the cleanup card separates the refused attempt from the completed batch in Russian', () => {
  const html = render(<WorkspaceView workspace={byName('canary-main')} now={now} />);
  const plain = text(html);
  for (const pattern of [/Очистка заметок/, /Цепочка моделей/, /canary-model-a/, /canary-model-b/, /Окно запуска/, /02:00–05:00/, /Следующий запуск/, /через 5 ч/,
    /Последняя попытка/, /Отклонена/, /Последняя завершённая очистка/, /Завершена/, /Модель \(фактическая\)/, /Операций 14 \/ 60/, /Длительность 3 мин/,
    /обновлено 7/, /помечено 4/, /объединено 3/]) assert.match(plain, pattern);
  assert.match(html, /<section class="memory-vacuum-run" aria-label="Последняя попытка">/);
  assert.match(html, /aria-label="Операции по видам"/);
  assert.doesNotMatch(plain, /Сведений о завершённой очистке нет/);
  assert.equal(plain.match(/Модель \(фактическая\)/g)?.length, 1);
});

test('the cleanup card reads in English, and each empty or older-resident state is plain', () => {
  const plain = text(render(<WorkspaceView workspace={byName('canary-main')} now={now} />, 'en'));
  for (const pattern of [/Note cleanup/, /Model chain/, /Next run/, /Last attempt/, /Refused/, /Last completed cleanup/, /Finished/, /Model \(actual\)/, /merged 3/, /flagged 4/, /updated 7/]) assert.match(plain, pattern);
  assert.doesNotMatch(plain, /Очистка/);
  const lab = text(render(<WorkspaceView workspace={byName('canary-lab')} now={now} />));
  assert.match(lab, /Очистка заметок ещё не запускалась/);
  assert.doesNotMatch(lab, /Следующий запуск|Последняя попытка|Операций/);
  const old = render(<WorkspaceView workspace={byName('canary-old')} now={now} />);
  assert.match(text(old), /Очистка заметок выключена в настройках[^]*Выключена|Выключена[^]*Очистка заметок выключена в настройках/);
  assert.doesNotMatch(text(old), /Следующий запуск|Последняя попытка|Длительность 0/);
  assert.match(text(old), /Операций 0 \/ 60/);
  assert.match(text(old), /Последняя завершённая очистка/);
  const legacy = text(render(<WorkspaceView workspace={byName('canary-legacy')} now={now} />));
  assert.match(legacy, /не сообщает об очистке заметок/);
  assert.doesNotMatch(legacy, /Последняя попытка|Цепочка|Операций/);
});

test('one batch that is both the latest attempt and the completed one is listed once, with unknown names shown as recorded', () => {
  const batch = { state: 'finished', model: 'canary-model-a', startedAtMs: now - 60_000, finishedAtMs: now - 30_000, actions: 2, maxActions: null, byAction: [{ action: 'rebalanced', count: 2 }] };
  const workspace: MemoryWorkspace = { ...byName('canary-main'), vacuum: { enabled: true, models: ['canary-model-a'], window: null, nextAtMs: null, lastRun: batch, lastCompleted: { ...batch } } };
  const html = render(<WorkspaceView workspace={workspace} now={now} />);
  assert.equal(html.match(/class="memory-vacuum-run"/g)?.length, 1);
  const plain = text(html);
  assert.match(plain, /Последняя завершённая очистка/);
  assert.doesNotMatch(plain, /Последняя очистка/);
  assert.match(plain, /Модель canary-model-a/);
  assert.match(plain, /Операций 2(?! \/)/);
  assert.match(plain, /rebalanced 2/);
  assert.match(plain, /Длительность 30 с/);
  assert.doesNotMatch(plain, /Следующий запуск|Окно запуска|Последняя попытка/);
});

test('the scheduler and database records of one pass, a few milliseconds apart, show only the completed cleanup', () => {
  const byAction = [{ action: 'merged', count: 2 }, { action: 'updated', count: 1 }];
  const completed = { state: 'finished', model: 'canary-model-a', startedAtMs: now - 60_000, finishedAtMs: now - 30_000, actions: 3, maxActions: 60, byAction };
  const attempt = { ...completed, startedAtMs: completed.startedAtMs + 34, finishedAtMs: completed.finishedAtMs + 51, byAction: [...byAction].reverse() };
  const workspace = (lastRun: MemoryVacuumRun): MemoryWorkspace => ({ ...byName('canary-main'), vacuum: { enabled: true, models: ['canary-model-a'], window: null, nextAtMs: null, lastRun, lastCompleted: completed } });
  const merged = render(<WorkspaceView workspace={workspace(attempt)} now={now} />);
  assert.equal(merged.match(/class="memory-vacuum-run"/g)?.length, 1);
  assert.match(merged, /aria-label="Последняя завершённая очистка"/);
  assert.doesNotMatch(text(merged), /Последняя попытка|Последняя очистка/);
  // A nearby pass that differs in counters or status stays visible next to the completed one.
  for (const different of [{ ...attempt, actions: 4 }, { ...attempt, state: 'failed' }, { ...attempt, state: 'running', finishedAtMs: null }, { ...attempt, startedAtMs: completed.startedAtMs + 5_000 }]) {
    const html = render(<WorkspaceView workspace={workspace(different)} now={now} />);
    assert.equal(html.match(/class="memory-vacuum-run"/g)?.length, 2);
    assert.match(html, /aria-label="Последняя попытка"/);
    assert.match(html, /aria-label="Последняя завершённая очистка"/);
  }
});

test('a starting or running cleanup shows the in-progress badge in the card header, apart from the last completed batch', () => {
  const completed = { state: 'finished', model: 'canary-model-a', startedAtMs: now - 90_000_000, finishedAtMs: now - 89_900_000, actions: 3, maxActions: 60, byAction: [{ action: 'merged', count: 3 }] };
  const workspace = (lastRun: MemoryVacuumRun): MemoryWorkspace => ({ ...byName('canary-main'), vacuum: { enabled: true, models: ['canary-model-a'], window: null, nextAtMs: null, lastRun, lastCompleted: completed } });
  for (const state of ['starting', 'running']) {
    const html = render(<WorkspaceView workspace={workspace({ ...completed, state, startedAtMs: now - 5_000, finishedAtMs: null, actions: null })} now={now} />);
    const header = /<section class="panel memory-vacuum">\s*<header[^>]*>[^]*?<\/header>/.exec(html)?.[0] ?? '';
    assert.match(header, /Очистка заметок[^]*В процессе/, state);
    assert.equal(html.match(/class="memory-vacuum-run"/g)?.length, 2, state + ': attempt and completed apart');
    assert.match(html, /aria-label="Последняя попытка"/);
    assert.match(html, /aria-label="Последняя завершённая очистка"/);
    assert.match(text(render(<WorkspaceView workspace={workspace({ ...completed, state, finishedAtMs: null })} now={now} />, 'en')), /Note cleanup\s+In progress/);
  }
  const finished = render(<WorkspaceView workspace={workspace({ ...completed })} now={now} />);
  assert.doesNotMatch(finished, /В процессе/);
  assert.doesNotMatch(render(<WorkspaceView workspace={workspace({ ...completed, state: 'failed' })} now={now} />), /В процессе/);
});

test('no Memory view renders Markdown migration markup in either language', () => {
  const tabs = { entries: overview.workspaces, selected: 'canary-main', select: () => {}, now };
  const views = [undefined, 'notes', 'documents', 'duplicates', 'transcripts', 'settings'] as const;
  for (const locale of ['en', 'ru'] as const) {
    for (const view of views) {
      const html = render(<MemoryTabs {...tabs} view={view} />, locale);
      assert.doesNotMatch(html, /memory-migration|migration|Миграци|перенос/i, locale + ' ' + view);
      assert.match(html, /role="tabpanel"[^]*?<div class="web-filter-segments"/, locale + ' ' + view + ': the section still renders');
    }
    const index = render(<MemoryTabs {...tabs} />, locale);
    assert.match(index, /class="panel memory-vacuum"[^]*?<\/section>\s*<section class="panel memory-members"/);
    assert.match(index, /class="panel memory-health"/);
  }
});

test('a write rate is unlimited only when the resident reports the suspended mode and a zero effective rate', async () => {
  const { unlimitedRate } = await import('../memory-settings');
  const zero = { adds_per_hour: 0, mutations_per_hour: 0, adds_per_day: 0, max_live: 0, max_unverified: 0 };
  const mode = (migration_mode?: true, effective = zero) => ({ migration_mode, effective });
  for (const key of ['adds_per_hour', 'mutations_per_hour', 'adds_per_day'] as const) {
    assert.equal(unlimitedRate(mode(true), key), true, key);
    assert.equal(unlimitedRate(mode(undefined), key), false, key + ': a zero alone is not unlimited');
    assert.equal(unlimitedRate(mode(true, { ...zero, [key]: 25 }), key), false, key + ': a rate still in force is shown');
  }
  for (const key of ['max_live', 'max_unverified'] as const) {
    assert.equal(unlimitedRate(mode(true), key), false, key + ': storage limits are not rates');
  }
});

test('every Memory string has a Russian and an English entry', () => {
  const used = ['Memory', 'Tab memory', 'Memory search action', 'Memory unavailable description', 'Memory code unavailable description', 'Memory phase embed', 'Memory fetch failed'];
  for (const key of used) assert.ok(Object.hasOwn(translations, key) || key === 'Memory', key);
  const memoryKeys = (catalog: Record<string, string>) => Object.keys(catalog).filter(key => key.startsWith('Memory ')).sort();
  const ruOnly = memoryKeys(translations).filter(key => !Object.hasOwn(english, key));
  assert.deepEqual(ruOnly, []);
  assert.deepEqual(memoryKeys(english).filter(key => !Object.hasOwn(translations, key)), []);
});
