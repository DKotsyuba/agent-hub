/** Renders the Memory notes view from the canary fixtures in both interface languages: counters, queue, rows, tasks, anchors and degraded states. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { memoryNotesDigest, memoryNotesPage, memoryOverview, type MemoryNotesPage, type MemoryWorkspace } from '@agent-hub/domain';
import { fixtureMemory } from '../../../packages/client/fixtures/memory.ts';
import { fixtureMemoryNotes, fixtureMemoryNotesDigest } from '../../../packages/client/fixtures/memory-notes.ts';
import { LocaleProvider } from '../../i18n';
import { english, translations } from '../strings';
import { notesEn, notesRu } from '../memory-notes-strings';

Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { MemoryTabs, memoryHref, memoryView } = await import('../memory');
const { AnchorLine, NoteRow, NotesPageBody, NotesView, ReviewQueue, NOTES_DEFAULT } = await import('../memory-notes');

/** Static markup of one element under the chosen locale. */
function render(element: ReactElement, locale: 'ru' | 'en' = 'ru') {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => locale, setItem() {} }, configurable: true });
  try { return renderToStaticMarkup(<LocaleProvider>{element}</LocaleProvider>); }
  finally { if (previous) Object.defineProperty(globalThis, 'localStorage', previous); else delete (globalThis as { localStorage?: unknown }).localStorage; }
}

const now = 1_800_000_000_000;
const overview = memoryOverview(fixtureMemory({ route: 'memory' }, 'populated', now).data);
const main: MemoryWorkspace = overview.workspaces.find(entry => entry.name === 'canary-main')!.workspace!;
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const query: Parameters<typeof fixtureMemoryNotes>[0] = { route: 'memoryNotes', workspace: 'canary-main', category: null, state: 'active', label: null, status: null, assignee: null, after: null, limit: 10 };
const page = (more: Partial<typeof query> = {}): MemoryNotesPage => memoryNotesPage(fixtureMemoryNotes({ ...query, ...more }, 'populated', now).data);
/** One canary note by id, from the active or the unverified list. */
const row = (id: string) => (['active', 'unverified'] as const).flatMap(state => page({ state, limit: 20 }).items).find(item => item.id === id)!;

test('the notes view shows counters, category chips with counts and the read-only reminder in Russian', () => {
  const html = render(<NotesView workspace={main} now={now} />);
  const plain = text(html);
  for (const pattern of [/Заметки агентов/, /Действующих\s+18/, /Непроверенных\s+4/, /Устаревших\s+5/, /Открытых задач\s+3/, /Все\s+18/, /Факты\s+3/, /Решения\s+3/, /Соглашения\s+1/,
    /Подводные камни\s+3/, /Инструкции\s+2/, /Todo\s+2/, /Задачи\s+4/, /Hub только показывает заметки/]) assert.match(plain, pattern);
  assert.match(html, /aria-pressed="true"[^>]*><span>Все<\/span>/);
  assert.match(html, /role="group"[^>]*aria-label="Категории заметок"/);
  // Read-only: no review, undo or write control anywhere.
  assert.doesNotMatch(plain, /Подтвердить|Откатить|Удалить|Исправить|Confirm|Undo|Forget/);
  assert.equal(html.match(/<button[^>]*type="submit"/g)?.length, 1);
});

test('the same view reads in English', () => {
  const plain = text(render(<NotesView workspace={main} now={now} />, 'en'));
  for (const pattern of [/Agent notes/, /Live\s+18/, /Unverified\s+4/, /Stale\s+5/, /Open tasks\s+3/, /Gotchas\s+3/, /Tasks\s+4/, /Hub only displays notes/]) assert.match(plain, pattern);
  assert.doesNotMatch(plain, /Заметки|Действующих/);
});

test('the unverified queue is prominent with its count, the lead and the digest controls', () => {
  const html = render(<NotesView workspace={main} now={now} />);
  assert.match(html, /<section class="panel web-collapsible notes-queue" data-open="false"/);
  assert.match(text(html), /Непроверенное\s+4/);
  // Collapsed by default: header and count only, the lead and the notes are not mounted or read.
  assert.doesNotMatch(text(html), /Эти заметки ждут решения владельца/);
  assert.match(html, /<button type="button" class="web-collapsible-toggle" aria-expanded="false" aria-controls="[^"]+" aria-label="Развернуть раздел · Непроверенное">/);
  assert.match(html, /<div id="[^"]+" class="web-collapsible-body" hidden=""><\/div>/);
  const open = render(<ReviewQueue workspace="canary-main" count={4} now={now} defaultOpen />);
  assert.match(open, /aria-expanded="true"[^>]*aria-label="Свернуть раздел · Непроверенное"/);
  assert.match(text(open), /Эти заметки ждут решения владельца/);
  assert.doesNotMatch(open, /web-collapsible-body" hidden/);
  assert.match(text(render(<ReviewQueue workspace="canary-main" count={4} now={now} defaultOpen />, 'en')), /Unverified 4/);
  const quiet = render(<NotesView workspace={{ ...main, notes: { ...main.notes!, unverified: 0 } }} now={now} />);
  assert.doesNotMatch(quiet, /notes-queue/);
  const none = render(<NotesView workspace={{ ...main, notes: null }} now={now} />);
  assert.doesNotMatch(none, /notes-queue|note-stats/);
});

test('the digest names the oldest waiting notes with their reasons, the batch and the age', () => {
  const digest = memoryNotesDigest(fixtureMemoryNotesDigest({ route: 'memoryNotesDigest', workspace: 'canary-main' }, 'populated', now).data);
  assert.equal(digest.unverified, 4);
  assert.equal(digest.sample.length, 3);
  assert.ok(digest.sample.every(sample => sample.reason));
  assert.equal(memoryNotesDigest(fixtureMemoryNotesDigest({ route: 'memoryNotesDigest', workspace: 'canary-lab' }, 'populated', now).data).unverified, 0);
});

test('a gotcha row shows its state, stale reason, author, labels and the anchor with status, range and revision', () => {
  const html = render(<ul><NoteRow item={row('note-31')} now={now} showCategory /></ul>);
  const plain = text(html);
  for (const pattern of [/note-31/, /подводный камень/, /Pack clamps budgets above 8 KiB/, /устарела · lines-changed/, /session …c01 opus-5-5/, /9 дней назад/, /pack/, /budget/,
    /canary-api\/src\/pack\.rs/, /:88-96/, /@origin\/main/, /triggered_by/]) assert.match(plain, pattern);
  assert.match(html, /data-stale="true"/);
  assert.match(html, /<span[^>]*data-tone="warning"[^>]*>устарела<\/span>/);
  assert.match(html, /title="canary-api@origin\/main:src\/pack\.rs:88-96"/);
  assert.match(html, /<details>/);
  assert.match(text(html), /Pack budgets above 8 KiB are silently clamped/);
});

test('an unverified note leads with the reason it needs review and a fresh anchor reads as fresh', () => {
  const html = render(<ul><NoteRow item={row('note-120')} now={now} showCategory /></ul>);
  assert.match(html, /data-state="unverified"/);
  assert.match(text(html), /не проверена/);
  assert.match(text(html), /Причина: code contradicts: dimensions are now checked at build time/);
  assert.match(html, /data-status="fresh"/);
  assert.match(text(html), /vacuum b-canary-03/);
  const stale = render(<ul><NoteRow item={row('note-121')} now={now} showCategory /></ul>);
  assert.match(stale, /data-status="stale"/);
  assert.match(text(stale), /Причина: author unsure: not reproduced on the current build/);
  assert.match(text(stale), /устарела · lines-changed/);
});

test('a task row shows status, priority, assignee and parent', () => {
  const blocked = text(render(<ul><NoteRow item={row('note-102')} now={now} showCategory={false} /></ul>));
  for (const pattern of [/заблокирована/, /p0/, /Исполнитель: owner/, /Родитель: note-101/, /Backfill historical receipts/]) assert.match(blocked, pattern);
  const progress = text(render(<ul><NoteRow item={row('note-101')} now={now} showCategory={false} /></ul>));
  for (const pattern of [/в работе/, /p1/, /Исполнитель: ag-canary-9c1/]) assert.match(progress, pattern);
  assert.match(text(render(<ul><NoteRow item={row('note-103')} now={now} showCategory={false} /></ul>)), /Исполнитель: не назначена/);
  assert.match(text(render(<ul><NoteRow item={row('note-102')} now={now} showCategory={false} /></ul>, 'en')), /Assignee: owner · Parent: note-101|Assignee: owner.*Parent: note-101/);
});

test('decision rows show their status and the expanded detail shows fields, revisions and attribution', () => {
  const decision = row('note-72');
  const html = render(<ul><NoteRow item={decision} now={now} showCategory /></ul>);
  const plain = text(html);
  for (const pattern of [/принято/, /Решил\s+owner/, /Обоснование\s+avoids rounding drift/, /сдвинулась/, /Ревизия 1/, /claude-code\/2\.1/, /авторство подтверждено Run/]) assert.match(plain, pattern);
  const gotcha = text(render(<ul><NoteRow item={row('note-57')} now={now} showCategory /></ul>));
  assert.match(gotcha, /Серьёзность\s+high/);
  assert.match(gotcha, /Ревизии: r2/);
  assert.match(gotcha, /if uid != access\.owner/);
});

test('a note whose detail could not be read still lists and says so', () => {
  const item = { ...row('note-90'), detail: null };
  const plain = text(render(<ul><NoteRow item={item} now={now} showCategory /></ul>));
  assert.match(plain, /Settlement never writes a negative balance/);
  assert.match(plain, /Подробности заметки не получены/);
});

test('anchor lines keep other target kinds whole', () => {
  const html = render(<ul><AnchorLine anchor={{ kind: 'applies_to', target: 'canary-api:src/handlers/**', status: 'fresh', symbol: null, excerpt: [] }} /></ul>);
  assert.match(html, /canary-api:src\/handlers\/\*\*/);
  assert.match(text(render(<ul><AnchorLine anchor={{ kind: 'touches', target: 'canary-api@origin/main:src/export/csv.rs:1-80', status: 'gone', symbol: null, excerpt: [] }} /></ul>, 'en')), /gone/);
});

test('list pages show their total, a show-more control while a continuation exists and the right empty notice', () => {
  const first = page();
  const html = render(<NotesPageBody data={first} code={undefined} filters={NOTES_DEFAULT} first now={now} more={() => {}} />);
  assert.match(text(html), /Найдено: 14/);
  assert.equal(html.match(/class="note"/g)?.length, 10);
  assert.match(html, /Показать ещё/);
  assert.doesNotMatch(render(<NotesPageBody data={first} code={undefined} filters={NOTES_DEFAULT} first now={now} more={undefined} />), /Показать ещё/);
  const last = page({ after: 'o10' });
  const tail = render(<NotesPageBody data={last} code={undefined} filters={NOTES_DEFAULT} first={false} now={now} more={() => {}} />);
  assert.doesNotMatch(tail, /Показать ещё|Найдено/);
  const empty = page({ category: 'task', label: 'nope' });
  assert.match(text(render(<NotesPageBody data={empty} code={undefined} filters={{ ...NOTES_DEFAULT, category: 'task', label: 'nope' }} first now={now} more={() => {}} />)), /Заметок нет По этим фильтрам/);
  assert.match(text(render(<NotesPageBody data={empty} code={undefined} filters={NOTES_DEFAULT} first now={now} more={() => {}} />)), /Заметок пока нет/);
});

test('documents have no chip, count or label in the notes view: they live in their own tab', () => {
  // A summary that still lists the document category (a resident older than the Hub projection) must not grow a chip.
  const withDocuments: MemoryWorkspace = { ...main, notes: { ...main.notes!, categories: [...main.notes!.categories, { name: 'document', count: 7 }] } };
  for (const locale of ['ru', 'en'] as const) {
    const html = render(<NotesView workspace={withDocuments} now={now} />, locale);
    assert.doesNotMatch(html, /document|Документ|Document/);
    assert.equal(html, render(<NotesView workspace={main} now={now} />, locale));
  }
});

test('a page whose scan ended inside a run of documents still offers the next page, and an unknown total is not claimed', () => {
  const skipped: MemoryNotesPage = { ...page(), items: [], total: 3, next: 'o100' };
  const html = render(<NotesPageBody data={skipped} code={undefined} filters={NOTES_DEFAULT} first now={now} more={() => {}} />);
  assert.match(html, /Показать ещё/);
  assert.doesNotMatch(text(html), /Заметок пока нет|Заметок нет/);
  assert.match(text(render(<NotesPageBody data={{ ...skipped, next: null }} code={undefined} filters={NOTES_DEFAULT} first now={now} more={() => {}} />)), /Заметок пока нет/);
  const unknown = render(<NotesPageBody data={{ ...page(), total: null }} code={undefined} filters={NOTES_DEFAULT} first now={now} more={() => {}} />);
  assert.doesNotMatch(text(unknown), /Найдено/);
  assert.equal(unknown.match(/class="note"/g)?.length, 10);
});

test('an older resident gets a notice, not an empty list, and a failed read gets its own', () => {
  const unsupported = memoryNotesPage(fixtureMemoryNotes({ ...query, workspace: 'canary-old' }, 'populated', now).data);
  assert.equal(unsupported.support, 'unsupported');
  const html = text(render(<NotesPageBody data={unsupported} code={undefined} filters={NOTES_DEFAULT} first now={now} more={() => {}} />));
  assert.match(html, /Заметки недоступны/);
  assert.match(html, /0\.8\.0 или новее/);
  assert.doesNotMatch(html, /Заметок пока нет/);
  assert.match(text(render(<NotesPageBody data={unsupported} code={undefined} filters={NOTES_DEFAULT} first now={now} more={() => {}} />, 'en')), /Notes are unavailable/);
  assert.match(text(render(<NotesPageBody data={null} code="request_failed" filters={NOTES_DEFAULT} first now={now} more={() => {}} />)), /Заметки не прочитаны/);
});

test('filters expose the states, the status chips of tasks and the label field', () => {
  const html = render(<NotesView workspace={main} now={now} />);
  assert.match(text(html), /Действующие Непроверенные Устаревшие Замещённые/);
  assert.match(html, /aria-label="Метка"/);
  assert.doesNotMatch(html, /aria-label="Исполнитель"/);
  assert.doesNotMatch(html, /открыта/);
});

test('the Memory tab strip switches between the index and the notes and keeps the section in its links', () => {
  const index = render(<MemoryTabs entries={overview.workspaces} selected="canary-main" select={() => {}} now={now} />);
  assert.match(index, /role="group"[^>]*aria-label="Раздел памяти"/);
  assert.match(text(index), /Индекс Заметки · 4/);
  assert.match(index, /aria-pressed="true"[^>]*>Индекс/);
  assert.match(index, /type="search"/);
  const notes = render(<MemoryTabs entries={overview.workspaces} selected="canary-main" select={() => {}} now={now} view="notes" />);
  assert.match(notes, /aria-pressed="true"[^>]*>Заметки/);
  assert.match(notes, /href="\/memory\?workspace=canary-lab&amp;view=notes"/);
  assert.doesNotMatch(notes, /type="search"|Последняя сборка/);
  assert.match(text(notes), /Заметки агентов/);
  assert.equal(memoryHref('a b', 'notes'), '/memory?workspace=a%20b&view=notes');
  assert.equal(memoryHref('a'), '/memory?workspace=a');
  assert.deepEqual([memoryView('notes'), memoryView('index'), memoryView(null), memoryView('x')], ['notes', 'index', 'index', 'index']);
  const failed = render(<MemoryTabs entries={[{ name: 'canary-gone', code: 'invalid_workspace', workspace: null }]} selected="canary-gone" select={() => {}} now={now} view="notes" />);
  assert.doesNotMatch(failed, /aria-label="Раздел памяти"/);
});

test('the review queue panel renders its header before the reads resolve and offers no review action', () => {
  const html = render(<ReviewQueue workspace="canary-main" count={4} now={now} defaultOpen />);
  assert.match(text(html), /Непроверенное 4/);
  assert.doesNotMatch(text(html), /Подтвердить|Отклонить|Удалить/);
});

test('every Notes string has a Russian and an English entry and both catalogs include them', () => {
  assert.deepEqual(Object.keys(notesRu).sort(), Object.keys(notesEn).sort());
  for (const key of Object.keys(notesRu)) { assert.equal(translations[key], notesRu[key], key); assert.equal(english[key], notesEn[key], key); }
  for (const key of ['Notes category', 'Notes kind', 'Notes status', 'Notes state', 'Notes anchor']) {
    const keys = Object.keys(notesRu).filter(item => item.startsWith(key + ' '));
    assert.ok(keys.length > 0, key);
  }
});

test('experiment warning badges coexist with note state and traces stay readable when the body is unavailable', () => {
  const item = {
    ...row('note-31'), id: 'note-81', category: 'experiment', state: 'unverified', detail: null,
    dependency_warnings: [
      { issue: 23, possible: true, target: 'dataset:v3', reason: 'Version may be affected', trace: [] },
      { issue: 24, possible: false, target: 'dataset:v2', reason: 'Missing rows',
        trace: [{ source: 'note-81@2', kind: 'source', target: 'dataset:v2' }] },
    ],
  };
  const en = render(<NoteRow item={item} now={now} showCategory />, 'en');
  assert.match(text(en), /experiment.*Unverified.*Confirmed dependency issue.*Possible dependency issue/i);
  assert.match(en, /<\/summary>.*aria-label="Dependency warnings".*Missing rows/);
  assert.match(text(en), /note-81@2 · source → dataset:v2/);
  const ru = render(<NoteRow item={item} now={now} showCategory />);
  assert.match(ru, /Подтверждённая проблема с зависимостью/);
  assert.match(ru, /Возможная проблема с зависимостью/);
  assert.match(ru, /aria-label="Цепочка зависимостей"/);
});
