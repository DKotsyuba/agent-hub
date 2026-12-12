/** Renders the Memory duplicates view from the canary fixtures in both interface languages: summary, trend, drilldown, semantic views and degraded states. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { memoryDuplicateCandidates, memoryDuplicateCheck, memoryDuplicateGroups, memoryDuplicates, memoryOverview } from '@agent-hub/domain';
import { fixtureMemory } from '../../../packages/client/fixtures/memory.ts';
import { fixtureMemoryDuplicates } from '../../../packages/client/fixtures/memory-duplicates.ts';
import type { DuplicateCheck } from '@agent-hub/domain';
import type { DuplicateCheckView } from '../../../packages/client/src/duplicates';
import { LocaleProvider } from '../../i18n';
import { english, translations } from '../strings';
import { duplicatesEn, duplicatesRu } from '../memory-duplicates-strings';

Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { MemoryTabs, memoryHref, memoryView } = await import('../memory');
const { CandidatesPageBody, CheckPageBody, DuplicatesBody, DuplicatesView, GroupRow, GroupsPageBody, PairRow } = await import('../memory-duplicates');
const { CheckCardView, startAccepted, startFailure } = await import('../memory-duplicates-card');
const { HubHttpError } = await import('../client');
const { CollapsiblePanel } = await import('../collapsible-panel');

/** Static markup of one element under the chosen locale. */
function render(element: ReactElement, locale: 'ru' | 'en' = 'ru') {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => locale, setItem() {} }, configurable: true });
  try { return renderToStaticMarkup(<LocaleProvider>{element}</LocaleProvider>); }
  finally { if (previous) Object.defineProperty(globalThis, 'localStorage', previous); else delete (globalThis as { localStorage?: unknown }).localStorage; }
}

const now = 1_800_000_000_000;
const overview = memoryOverview(fixtureMemory({ route: 'memory' }, 'populated', now).data);
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const summary = (workspace = 'canary-main', scenario: 'populated' | 'empty' = 'populated') =>
  memoryDuplicates(fixtureMemoryDuplicates({ route: 'memoryDuplicates', workspace, history: 30 }, scenario, now).data);
const groups = (more: Partial<Parameters<typeof fixtureMemoryDuplicates>[0]> = {}) => memoryDuplicateGroups(fixtureMemoryDuplicates(
  { route: 'memoryDuplicateGroups', workspace: 'canary-main', mode: 'exact', crossOnly: false, after: null, ...more } as never, 'populated', now).data);
const candidates = (corpus: 'code' | 'docs' = 'code', workspace = 'canary-main') => memoryDuplicateCandidates(fixtureMemoryDuplicates(
  { route: 'memoryDuplicateCandidates', workspace, corpus, after: null }, 'populated', now).data);
const check = (label: string | null = null, workspace = 'canary-main') => memoryDuplicateCheck(fixtureMemoryDuplicates(
  { route: 'memoryDuplicateCheck', workspace, label: label as never, after: null }, 'populated', now).data);

test('the summary shows the three counts with cross-repository shares, deltas, freshness, thresholds and repositories in Russian', () => {
  const html = render(<DuplicatesBody data={summary()} code={undefined} workspace="canary-main" now={now} />);
  const plain = text(html);
  for (const pattern of [/Сводка дубликатов/, /Точные\s+74/, /С переименованием\s+312/, /Похожие\s+286/, /между репозиториями: 9/, /между репозиториями: 41/,
    /−6 с прошлого расчёта/, /\+12 с прошлого расчёта/, /без изменений с прошлого расчёта/, /Посчитано 3 часа назад по 3\s912 файлам/, /код без изменений проверен 7 минут назад/,
    /блоки от 6 строк/, /функции от 8 строк, сходство от 85%/, /canary-api\s+52\s+221\s+198/, /canary-web\s+28\s+150\s+109/, /canary-docs\s+3\s+12\s+0/]) assert.match(plain, pattern);
  assert.match(html, /aria-pressed="true"[^>]*><span class="dup-tile-name">Точные/);
  assert.match(html, /<svg[^>]*role="img"[^>]*aria-label="Точные: с 40 до 74 за 12 расчётов"/);
  assert.match(plain, /Числа по расчётам/);
});

test('the drilldown lists the groups of the selected mode and a trend table keeps every number reachable', () => {
  const html = render(<DuplicatesBody data={summary()} code={undefined} workspace="canary-main" now={now} />);
  assert.match(text(html), /Группы · Точные/);
  assert.match(html, /aria-label="Область"/);
  assert.match(text(html), /Только между репозиториями/);
  assert.equal(html.match(/<table/g)?.length, 2, 'the repository table and the trend numbers');
});

test('a group row shows copies, cross-repository, similarity, differing lines and the copies beyond the listed ones', () => {
  const near = groups({ mode: 'near' }).groups;
  const html = render(<ul>{near.map((group, index) => <GroupRow key={index} group={group} />)}</ul>);
  const plain = text(html);
  for (const pattern of [/Копий: 2/, /всего строк: 74/, /между репозиториями/, /сходство 91,2%/, /различаются строк: 6/, /canary-api\/src\/ledger\/export\.rs :12-48 @origin\/main/]) assert.match(plain, pattern);
  const exact = render(<ul>{groups({ mode: 'exact' }).groups.map((group, index) => <GroupRow key={index} group={group} />)}</ul>);
  assert.doesNotMatch(text(exact), /сходство|различаются/);
  const wide = groups({ mode: 'exact' }).groups.find(group => group.copiesTotal > group.copies.length)!;
  assert.equal(wide.copies.length, 8);
  assert.match(text(render(<GroupRow group={wide} />)), /ещё копий: 3/);
});

test('groups continue with the resident cursor and an empty mode explains itself', () => {
  const first = groups();
  assert.equal(first.groups.length, 4);
  assert.ok(first.next);
  const html = render(<GroupsPageBody data={first} code={undefined} first more={() => {}} />);
  assert.match(html, /Показать ещё/);
  assert.doesNotMatch(render(<GroupsPageBody data={{ ...first, next: null }} code={undefined} first more={() => {}} />), /Показать ещё/);
  const empty = groups({ workspace: 'canary-lab' });
  assert.match(text(render(<GroupsPageBody data={empty} code={undefined} first more={() => {}} />)), /Групп нет/);
  assert.equal(render(<GroupsPageBody data={empty} code={undefined} first={false} more={() => {}} />), '');
  assert.equal(groups({ crossOnly: true }).groups.every(group => group.crossRepo), true);
});

test('semantic candidates show cosine, ends and the corpus; documentation pairs include notes without a repository', () => {
  const code = text(render(<CandidatesPageBody data={candidates()} code={undefined} first more={() => {}} />));
  for (const pattern of [/Найдено пар: 142 среди 6\s599 единиц, косинус от 0,85, модель text-embedding-canary-1/, /0,957/, /export_rows/, /exportRows/, /между репозиториями/]) assert.match(code, pattern);
  const docs = candidates('docs');
  const html = render(<CandidatesPageBody data={docs} code={undefined} first more={() => {}} />);
  assert.match(text(html), /Settlement rules/);
  assert.match(html, /<code class="memory-ref" title="note-90">note-90<\/code>/);
  assert.match(text(html), /Найдено пар: 31 среди 1\s664 единиц/);
});

test('the last check shows its status, models, label counts, precision and that Hub starts none by itself', () => {
  const data = check();
  const html = render(<CheckPageBody data={data} code={undefined} first more={() => {}} now={now} filtered={false} />);
  const plain = text(html);
  for (const pattern of [/готова/, /код/, /позавчера/, /Размечено пар: 142 из 142/, /настоящих дубликатов 31,7\s?%/, /opencode-go\/deepseek-v4\.1-flash:max → glm\/glm-5\.4:low/,
    /та же логика\s+21/, /почти копия\s+24/, /форк шаблона\s+38/, /обёртка или заглушка\s+17/, /только та же тема\s+42/, /Отказы: opencode-go\/deepseek-v4\.1-flash:max: quota_exhausted/,
    /Hub запускает замер только по вашей кнопке «Замерить ещё раз» и никогда сам/, /уверенность 3 из 3/, /Both export the same ledger rows/]) assert.match(plain, pattern);
  assert.match(html, /data-label="same_logic_rewrite"/);
  assert.doesNotMatch(html, /<button[^>]*>[^<]*(?:Замерить|Запустить)/, 'the results list itself carries no start control');
  const filtered = check('near_copy');
  assert.equal(filtered.results.every(result => result.label === 'near_copy'), true);
  const none = check('wrapper_or_stub');
  assert.equal(none.results.length, 1);
});

test('an empty or older backend gets its own notice at every level', () => {
  const empty = text(render(<DuplicatesBody data={summary('canary-main', 'empty')} code={undefined} workspace="canary-main" now={now} />));
  assert.match(empty, /Дубликаты ещё не посчитаны/);
  assert.match(empty, /После ближайшего обновления|после ближайшего обновления/);
  const older = summary('canary-old');
  assert.equal(older.support, 'unsupported');
  const html = text(render(<DuplicatesBody data={older} code={undefined} workspace="canary-old" now={now} />));
  assert.match(html, /Дубликаты недоступны/);
  assert.match(html, /новее 0\.8\.18/);
  assert.doesNotMatch(html, /Сводка дубликатов/);
  assert.match(text(render(<DuplicatesBody data={null} code="request_failed" workspace="canary-main" now={now} />)), /Дубликаты не прочитаны/);
  assert.match(text(render(<CandidatesPageBody data={candidates('code', 'canary-lab')} code={undefined} first more={() => {}} />)), /Кандидатов нет/);
  assert.match(text(render(<CheckPageBody data={check(null, 'canary-lab')} code={undefined} first more={() => {}} now={now} filtered={false} />)), /Проверок по смыслу ещё не было/);
  assert.match(text(render(<CheckPageBody data={check(null, 'canary-old')} code={undefined} first more={() => {}} now={now} filtered={false} />)), /Дубликаты недоступны/);
});

test('the view renders its loading state before the read resolves and the tab strip offers the section', () => {
  assert.match(render(<DuplicatesView workspace="canary-main" now={now} />), /dup-view/);
  const html = render(<MemoryTabs entries={overview.workspaces} selected="canary-main" select={() => {}} now={now} view="duplicates" />);
  assert.match(html, /aria-pressed="true"[^>]*>Дубликаты/);
  assert.match(html, /href="\/memory\?workspace=canary-lab&amp;view=duplicates"/);
  assert.equal(memoryHref('a', 'duplicates'), '/memory?workspace=a&view=duplicates');
  assert.equal(memoryView('duplicates'), 'duplicates');
  assert.doesNotMatch(html, /type="search"/);
});

test('the same view reads in English', () => {
  const plain = text(render(<DuplicatesBody data={summary()} code={undefined} workspace="canary-main" now={now} />, 'en'));
  for (const pattern of [/Duplicates summary/, /Exact\s+74/, /Renamed\s+312/, /Near\s+286/, /across repositories: 9/, /−6 since the previous computation/, /\+12 since the previous computation/, /unchanged since the previous computation/,
    /Exact and renamed: blocks of 6\+ lines/, /By meaning/, /Candidates/, /Last check/]) assert.match(plain, pattern);
  assert.doesNotMatch(plain, /Дубликаты|Сводка/);
  const pair = text(render(<PairRow pair={check().results[1]} />, 'en'));
  assert.match(pair, /near copy/);
  assert.match(pair, /confidence 3 of 3/);
  assert.match(text(render(<CheckPageBody data={check()} code={undefined} first more={() => {}} now={now} filtered={false} />, 'en')), /The Hub starts a measurement only from your “Measure again” button, never by itself/);
});

test('every Duplicates string has a Russian and an English entry and both catalogs include them', () => {
  assert.deepEqual(Object.keys(duplicatesRu).sort(), Object.keys(duplicatesEn).sort());
  for (const key of Object.keys(duplicatesRu)) { assert.equal(translations[key], duplicatesRu[key], key); assert.equal(english[key], duplicatesEn[key], key); }
  for (const key of Object.keys(duplicatesRu)) assert.ok(key === 'Duplicates' || key.startsWith('Duplicates '), key);
  // Placeholders must match between the languages.
  for (const key of Object.keys(duplicatesRu)) assert.deepEqual(duplicatesRu[key].match(/\{\w+\}/g)?.sort() ?? [], duplicatesEn[key].match(/\{\w+\}/g)?.sort() ?? [], key);
});

/** The latest-check read of the card with the extra fields a current Hub publishes. */
const page = (over: Partial<DuplicateCheckView> = {}): DuplicateCheckView => ({ ...check(), canStart: true, lastCompleted: check().check, ...over });
const card = (data: DuplicateCheckView, corpus: 'code' | 'docs' = 'code', start: Parameters<typeof CheckCardView>[0]['start'] = { phase: 'idle' }, locale: 'ru' | 'en' = 'ru') =>
  render(<CheckCardView page={data} corpus={corpus} setCorpus={() => {}} start={start} onStart={() => {}} />, locale);
const latest = (over: Partial<DuplicateCheck>): DuplicateCheck => ({ ...check().check!, ...over });
const startButton = (html: string) => /<button[^>]*>(?:<[^>]+>)*Замерить ещё раз<\/button>|<button[^>]*>(?:<[^>]+>)*Measure again<\/button>/.exec(html)?.[0] ?? '';

test('the top card shows the date, the actual models, reviewed pairs and confirmed duplicates of a finished check, with an enabled manual button', () => {
  const html = card(page());
  const plain = text(html);
  for (const pattern of [/Замер по смыслу/, /Дата/, /Модель \(фактическая\)\s+opencode-go\/deepseek-v4\.1-flash:max → glm\/glm-5\.4:low/, /Проверено пар\s+142/, /Подтверждено дубликатов\s+45/, /готова/]) assert.match(plain, pattern);
  assert.doesNotMatch(plain, /В процессе|Последний завершённый замер/);
  assert.match(html, /aria-label="Набор"/);
  assert.match(html, /aria-pressed="true">Код<\/button><button type="button" aria-pressed="false">Документы<\/button>/);
  assert.ok(startButton(html), 'the retry button is rendered');
  assert.doesNotMatch(startButton(html), / disabled=""/);
  assert.match(text(card(page(), 'code', { phase: 'idle' }, 'en')), /Pairs reviewed\s+142[^]*Confirmed duplicates\s+45[^]*Measure again/);
});

test('a starting or running check shows the in-progress badge in the header, keeps the last completed result apart and disables the button', () => {
  for (const status of ['starting', 'running'] as const) {
    const html = card(page({ check: latest({ status, finishedAtMs: null, labelled: 0, counts: [], precision: null }), lastCompleted: check().check }));
    assert.match(html, /<header class="panel-heading"><h2>Замер по смыслу<\/h2>[^]*?В процессе[^]*?<\/header>/, status + ': the badge sits in the header');
    assert.match(html, /data-tone="active"[^>]*>В процессе/);
    assert.match(text(html), /Последний завершённый замер[^]*Проверено пар\s+142[^]*Подтверждено дубликатов\s+45/, status + ': completed result stays distinct');
    assert.match(startButton(html), / disabled=""/);
    assert.match(text(html), /Замер уже идёт/);
    assert.match(card(page({ check: latest({ status, finishedAtMs: null }) }), 'code', { phase: 'idle' }, 'en'), /In progress/);
  }
});

test('a failed attempt shows its error beside the last completed result and the button is enabled again', () => {
  const html = card(page({ check: latest({ status: 'failed', error: 'all models refused', finishedAtMs: null }) }));
  assert.match(text(html), /не удалась[^]*all models refused[^]*Последний завершённый замер[^]*Подтверждено дубликатов\s+45/);
  assert.doesNotMatch(startButton(html), / disabled=""/);
  assert.doesNotMatch(html, /В процессе/);
});

test('the card follows the chosen corpus and never shows the other corpus result as its own', () => {
  const docs = card(page(), 'docs');
  assert.match(text(docs), /Для этого набора замеров ещё не было/);
  assert.doesNotMatch(text(docs), /Проверено пар/);
  const both = page({ check: latest({ corpus: 'docs', pairs: 31, labelled: 31, counts: [{ label: 'near_copy', count: 7 }] }), lastCompleted: check().check });
  assert.match(text(card(both, 'docs')), /Проверено пар\s+31[^]*Подтверждено дубликатов\s+7/);
  assert.match(text(card(both, 'code')), /Проверено пар\s+142[^]*Подтверждено дубликатов\s+45/);
  const running = page({ check: latest({ corpus: 'docs', status: 'running', finishedAtMs: null }) });
  const other = card(running, 'code');
  assert.match(text(other), /Сейчас идёт замер другого набора/);
  assert.match(other, /В процессе/, 'the header still says a check is running');
  assert.match(startButton(other), / disabled=""/);
});

test('the button is gated by canStart: absent reads as an older Hub, false as not allowed, and neither is clickable', () => {
  const old = card(page({ canStart: undefined }));
  assert.match(startButton(old), / disabled=""/);
  assert.match(text(old), /Эта версия Hub не умеет запускать замеры/);
  const denied = card(page({ canStart: false }));
  assert.match(startButton(denied), / disabled=""/);
  assert.match(text(denied), /не разрешён/);
  assert.doesNotMatch(startButton(card(page({ canStart: true }))), / disabled=""/);
  assert.match(text(card(page({ canStart: false }), 'code', { phase: 'idle' }, 'en')), /not allowed/);
});

test('the start request shows working, accepted, unknown and refused states, and holds the button until the read changes', () => {
  const working = card(page(), 'code', { phase: 'working' });
  assert.match(startButton(working), / disabled=""/);
  assert.match(working, /aria-busy="true"/);
  for (const kind of ['accepted', 'unknown'] as const) {
    const held = card(page(), 'code', { phase: 'held', kind, baseline: 'x' });
    assert.match(startButton(held), / disabled=""/, kind);
    assert.match(held, /role="status"/);
  }
  assert.match(text(card(page(), 'code', { phase: 'held', kind: 'accepted', baseline: 'x' })), /Запрос принят/);
  assert.match(text(card(page(), 'code', { phase: 'held', kind: 'unknown', baseline: 'x' })), /замер мог начаться/);
  for (const [reason, pattern] of [['forbidden', /Hub отказал/], ['unsupported', /не поддерживает запуск/], ['saturated', /Hub занят/], ['running', /уже идёт/], ['disabled', /выключен/], ['unavailable', /не может запустить/], ['candidates', /нет пар-кандидатов/], ['other', /не запущен/]] as const) {
    const failed = card(page(), 'code', { phase: 'failed', reason });
    assert.match(text(failed), pattern, reason);
    assert.doesNotMatch(startButton(failed), / disabled=""/, reason);
  }
});

test('rendering the view and its card sends no request: nothing starts without a click', () => {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => { calls.push((init?.method ?? 'GET') + ' ' + String(input)); return new Response('{}'); }) as typeof fetch;
  try {
    render(<DuplicatesView workspace="canary-main" now={now} />);
    render(<DuplicatesBody data={summary()} code={undefined} workspace="canary-main" now={now} />);
    card(page());
  } finally { globalThis.fetch = original; }
  assert.deepEqual(calls, []);
});

test('the groups and by-meaning sections fold to their header with counts and the common chevron button', () => {
  const html = render(<DuplicatesBody data={summary()} code={undefined} workspace="canary-main" now={now} />);
  const groups = /<section class="panel web-collapsible dup-groups-panel" data-open="true">[^]*?<\/header>/.exec(html)?.[0] ?? '';
  assert.match(text(groups), /Группы · Точные\s+групп: 74/);
  assert.match(groups, /<button type="button" class="web-collapsible-toggle" aria-expanded="true" aria-controls="[^"]+" aria-label="Свернуть раздел · Группы · Точные">/);
  assert.match(html, /<section class="panel web-collapsible dup-semantic" data-open="true">[^]*?По смыслу[^]*?Код[^]*?<button type="button" class="web-collapsible-toggle" aria-expanded="true"[^>]*aria-label="Свернуть раздел · По смыслу"/);
  assert.equal(html.match(/class="web-collapsible-toggle"/g)?.length, 2);
  // The count is the real number of groups of the current filter, not the page size.
  assert.match(text(render(<DuplicatesBody data={{ ...summary(), summary: { ...summary().summary!, crossRepo: { exact: 9, renamed: 41, near: 17 } } }} code={undefined} workspace="canary-main" now={now} />, 'en')), /Groups · Exact\s+74 groups/);
});

test('a collapsed panel renders only its header and the chevron announces expansion; an expanded one keeps its body in place', () => {
  const closed = render(<CollapsiblePanel title="Группы" extra={<b>74</b>} defaultOpen={false}><p>body text</p></CollapsiblePanel>);
  assert.doesNotMatch(closed, /body text/, 'a folded panel mounts nothing until opened');
  assert.match(closed, /aria-expanded="false"/);
  assert.match(closed, /aria-label="Развернуть раздел · Группы"/);
  assert.match(closed, /data-open="false"/);
  assert.match(closed, /class="web-collapsible-body" hidden=""/);
  const open = render(<CollapsiblePanel title="Groups" defaultOpen><p>body text</p></CollapsiblePanel>, 'en');
  assert.match(open, /aria-expanded="true"[^>]*aria-label="Collapse section · Groups"/);
  assert.match(open, /<div id="([^"]+)" class="web-collapsible-body"><p>body text<\/p>/);
  const id = /aria-controls="([^"]+)"/.exec(open)![1];
  assert.match(open, new RegExp('id="' + id + '"'), 'aria-controls points at the body');
  assert.doesNotMatch(open, /web-collapsible-body" hidden/);
});

test('the scope filter stays compact and the collapsible styles exist', async () => {
  const css = (await import('node:fs')).readFileSync(new URL('../web.css', import.meta.url), 'utf8');
  assert.match(css, /\.dup-groups-panel \.web-filter-segments \{ width: fit-content; max-width: 100%; \}/);
  assert.match(css, /\.web-collapsible-toggle \{[^}]*margin-inline-start: auto/);
  assert.match(css, /\.web-collapsible-toggle:focus-visible/);
});

test('Hub start refusals map to a reason, and a lost or unknown outcome holds the button instead of inviting a retry', () => {
  const reason = (code: string, status = 409) => startFailure(new HubHttpError(code, status), 'b');
  assert.deepEqual([reason('check_busy'), reason('check_disabled', 422), reason('check_unavailable', 503), reason('check_no_candidates', 422), reason('check_not_startable', 403), reason('forbidden', 403), reason('weird', 500)],
    [{ phase: 'failed', reason: 'running' }, { phase: 'failed', reason: 'disabled' }, { phase: 'failed', reason: 'unavailable' }, { phase: 'failed', reason: 'candidates' }, { phase: 'failed', reason: 'forbidden' }, { phase: 'failed', reason: 'forbidden' }, { phase: 'failed', reason: 'other' }]);
  assert.deepEqual(reason('outcome_unknown', 502), { phase: 'held', kind: 'unknown', baseline: 'b' });
  assert.deepEqual(startFailure(new HubHttpError('network_unavailable', 0), 'b'), { phase: 'held', kind: 'unknown', baseline: 'b' });
  assert.deepEqual(startFailure(new TypeError('offline'), 'b'), { phase: 'held', kind: 'unknown', baseline: 'b' });
});

test('an accepted start reads the recorded check status: a check that already failed is shown as failed, any other holds the button', () => {
  const accepted = (status: 'starting' | 'running' | 'done' | 'failed') => startAccepted({ check: latest({ status }) }, 'b');
  for (const status of ['starting', 'running', 'done'] as const) assert.deepEqual(accepted(status), { phase: 'held', kind: 'accepted', baseline: 'b' }, status);
  assert.deepEqual(accepted('failed'), { phase: 'failed', reason: 'other' });
});
