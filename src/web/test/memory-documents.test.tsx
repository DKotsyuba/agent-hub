/** Renders the Memory documents view from the canary fixtures: list rows, empty, filtered, unsupported and unavailable states, the reader, and the tab focus rules. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { API_RESPONSES, type ApiResponse, type Observation } from '@agent-hub/domain';
import { fixtureMemoryDocuments } from '../../../packages/client/fixtures/memory-documents.ts';
import { LocaleProvider } from '../../i18n';

Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { DocumentArticle, DocumentFilters, DocumentResults, DocumentRow } = await import('../memory-documents');

/** Static markup of one element under the chosen locale. */
function render(element: ReactElement, locale: 'ru' | 'en' = 'ru') {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => locale, setItem() {} }, configurable: true });
  try { return renderToStaticMarkup(<LocaleProvider>{element}</LocaleProvider>); }
  finally { if (previous) Object.defineProperty(globalThis, 'localStorage', previous); else delete (globalThis as { localStorage?: unknown }).localStorage; }
}

const now = 1_800_000_000_000;
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const listQuery = { route: 'memoryDocuments', workspace: 'canary-main', limit: 20, after: null, kind: null, status: null, label: null } as const;
type ListQuery = { -readonly [K in keyof typeof listQuery]: K extends 'label' ? string | null : (typeof listQuery)[K] };
/** One list response as the client would decode it. */
const list = (workspace = 'canary-main', scenario: 'populated' | 'empty' = 'populated', more: Partial<ListQuery> = {}) =>
  API_RESPONSES.memoryDocuments(fixtureMemoryDocuments({ ...listQuery, workspace, ...more }, scenario, now));
const detail = (id: string): NonNullable<ApiResponse<'memoryDocument'>['data']> =>
  API_RESPONSES.memoryDocument(fixtureMemoryDocuments({ route: 'memoryDocument', workspace: 'canary-main', id }, 'populated', now)).data!;
const stale: Observation[] = [{ source: 'memory', outcome: 'unavailable', producerAtMs: null, observedAtMs: now }];

test('the list is plain rows with title, status, summary, kind, labels and the range', () => {
  for (const locale of ['ru', 'en'] as const) {
    const html = render(<DocumentResults workspace="canary-main" response={list()} filtered={false} />, locale);
    assert.equal((html.match(/class="memory-document-row"/g) ?? []).length, 2);
    assert.match(html, /href="\/memory\?workspace=canary-main&amp;view=documents&amp;document=note-201"/);
    assert.match(html, /<ul class="memory-document-list">/);
    assert.doesNotMatch(html, /web-empty-state/);
  }
  const ru = text(render(<DocumentResults workspace="canary-main" response={list()} filtered={false} />));
  for (const pattern of [/Release checklist/, /Актуальный/, /Черновик/, /Service checks before release\./, /План/, /Спецификация/, /release/, /1–2 из 2/]) assert.match(ru, pattern);
  assert.match(text(render(<DocumentResults workspace="canary-main" response={list()} filtered={false} offset={20} />, 'en')), /21–22 of 2/);
});

test('a resident without document methods reads as unsupported, not as an empty workspace', () => {
  const unsupported = list('canary-old');
  assert.equal(unsupported.data, null);
  const ru = render(<DocumentResults workspace="canary-old" response={unsupported} filtered={false} />);
  assert.match(ru, /web-empty-state/);
  assert.match(text(ru), /Документы не поддерживаются.*не поддерживает документы/);
  assert.doesNotMatch(text(ru), /Документов пока нет/);
  const en = text(render(<DocumentResults workspace="canary-old" response={unsupported} filtered={false} />, 'en'));
  assert.match(en, /Documents are not supported/);
  assert.doesNotMatch(en, /No documents yet/);
});

test('no documents, filtered-away documents and an unavailable source each have their own state', () => {
  const none = list('canary-main', 'empty');
  assert.deepEqual(none.data?.items, []);
  const empty = render(<DocumentResults workspace="canary-main" response={none} filtered={false} />);
  assert.match(empty, /web-empty-state/);
  assert.match(text(empty), /Документов пока нет.*ещё нет документов/);
  assert.match(text(render(<DocumentResults workspace="canary-main" response={none} filtered={false} />, 'en')), /No documents yet/);
  const filtered = render(<DocumentResults workspace="canary-main" response={list('canary-main', 'populated', { label: 'nothing' })} filtered onReset={() => {}} />);
  assert.match(text(filtered), /Ничего не найдено.*Нет документов с такими параметрами/);
  assert.match(filtered, /<button[^>]*>Сбросить фильтры<\/button>/);
  assert.match(text(render(<DocumentResults workspace="canary-main" response={list('canary-main', 'populated', { label: 'nothing' })} filtered onReset={() => {}} />, 'en')), /No filter matches/);
  const down = text(render(<DocumentResults workspace="canary-main" response={{ data: null, observations: stale }} filtered={false} />));
  assert.match(down, /Документы недоступны.*не вернул список/);
  assert.doesNotMatch(down, /не поддерживает/);
});

test('filters are segmented selectors with group names and a labelled tag input, and have no Apply button', () => {
  const noop = () => {};
  const props = { kind: '', status: '', label: '', onKind: noop, onStatus: noop, onLabel: noop, onReset: noop };
  const idle = render(<DocumentFilters {...props} filtered={false} />);
  assert.match(idle, /aria-label="Фильтры документов"/);
  assert.match(idle, /role="group" aria-label="Тип"/);
  assert.match(idle, /role="group" aria-label="Статус"/);
  assert.doesNotMatch(idle, /<select/);
  for (const name of ['Тип', 'Статус', 'Метка', 'Все', 'План', 'Спецификация', 'Черновик', 'Актуальный', 'Заменён']) assert.match(text(idle), new RegExp(name));
  assert.match(idle, /aria-pressed="true"[^>]*>Все</);
  assert.match(idle, /<input[^>]*aria-label="Фильтр по метке"[^>]*placeholder="Метка, например release"/);
  assert.doesNotMatch(idle, /type="submit"|Применить|Сбросить фильтры|aria-label="Очистить метку"/);
  const set = render(<DocumentFilters {...props} kind="plan" label="release" filtered />, 'en');
  assert.match(set, /Reset filters/);
  assert.match(set, /aria-pressed="true"[^>]*>Plan</);
  assert.match(set, /aria-label="Filter by label"[^>]*placeholder="Label, e\.g\. release"[^>]*value="release"/);
  assert.match(set, /aria-label="Clear label"/);
  assert.match(text(set), /Type.*Status.*Label/);
});

/** A synthetic reader document with many sections, each long enough to scroll the pane. */
function longDocument(count = 12) {
  const base = detail('note-202');
  const sections = Array.from({ length: count }, (_, index) => ({ title: 'Section ' + (index + 1), slug: 'section-' + (index + 1) }));
  const markdown = sections.map((section, index) => '## ' + section.title + '\n\n' + Array.from({ length: 8 }, (_, line) => 'Paragraph ' + line + ' of section ' + (index + 1) + '.').join('\n\n')).join('\n\n');
  const outline = sections.map((section, index) => ({ ...section, level: 2, line: index * 18 + 1 }));
  return { ...base, title: 'Operations handbook', markdown, outline };
}

test('the download action is localized and the current source action is absent in archive view', () => {
  const props = { workspace: 'canary-main', data: detail('note-202') };
  const current = render(<DocumentArticle {...props} />, 'en');
  assert.match(current, /<button[^>]*type="button"[^>]*>.*Download \.md<\/button>/);
  assert.match(render(<DocumentArticle {...props} />), /Скачать \.md/);
  const archive = render(<DocumentArticle {...props} revision={1} archive={<p>Archived body</p>} />, 'en');
  assert.doesNotMatch(archive, /Download \.md/);
  assert.match(archive, /Archived body/);
});

test('the reader starts with the back link and the title once, with no standalone Document heading', () => {
  const html = render(<DocumentArticle workspace="canary-main" data={detail('note-202')} />);
  const back = html.indexOf('memory-document-back');
  const title = html.indexOf('<h2>Rollback guide</h2>');
  assert.ok(back >= 0 && title > back, 'back link precedes the title');
  assert.match(html, /<a href="\/memory\?workspace=canary-main&amp;view=documents"[^>]*memory-document-back[^>]*>.*Все документы<\/a>/);
  assert.equal((html.match(/Rollback guide/g) ?? []).length, 1);
  assert.equal((html.match(/<h2>Rollback guide<\/h2>/g) ?? []).length, 1);
  assert.doesNotMatch(html, /<h2[^>]*>Документ<\/h2>/);
  assert.doesNotMatch(text(html), /^\s*Документ\s/);
});

test('the outline marks the section being read and keeps anchored links', () => {
  const data = longDocument();
  const first = render(<DocumentArticle workspace="canary-main" data={data} />, 'en');
  assert.equal((first.match(/aria-current="location"/g) ?? []).length, 1);
  assert.match(first, /aria-current="location"[^>]*>Section 1</);
  const deep = render(<DocumentArticle workspace="canary-main" data={data} section="section-7" />, 'en');
  assert.match(deep, /aria-current="location"[^>]*>Section 7</);
  assert.doesNotMatch(deep, /aria-current="location"[^>]*>Section 1</);
  assert.match(deep, /href="\/memory\?workspace=canary-main&amp;view=documents&amp;document=note-202&amp;section=section-3"/);
  assert.match(deep, /<h2 id="document-section-section-7" tabindex="-1">Section 7<\/h2>/);
  assert.match(deep, /<details>.*<summary>Contents<span class="memory-document-toc-current">Section 7<\/span>/);
  assert.match(deep, /class="memory-document-main"/);
  const archived = render(<DocumentArticle workspace="canary-main" data={{ ...longDocument(), ...detail('note-201'), outline: data.outline }} revision={1} archive={<p>Old.</p>} />, 'en');
  assert.doesNotMatch(archived, /aria-current="location"|memory-document-toc/);
  assert.match(archived, /Version history/);
  assert.match(archived, /Old\./);
});

/** The reader body of a synthetic document whose Markdown is `markdown`. */
const bodyOf = (markdown: string, outline: ReturnType<typeof detail>['outline'] = []) =>
  render(<DocumentArticle workspace="canary-main" data={{ ...detail('note-202'), markdown, outline }} />, 'en');

test('GFM pipe tables render as semantic headings and cells inside a local scroll box, with a stored-text-safe delimiter', () => {
  const md = ['# Matrix', '', '| Name | Count | Note |', '|:-----|------:|:----:|', '| `a\\|b` | 12 | left \\| pipe |', '| [Doc](mem:note-5#part) | 7 | ok |', '', 'After.'].join('\n');
  const html = bodyOf(md, [{ title: 'Matrix', slug: 'matrix', level: 1, line: 1 }]);
  assert.match(html, /<div class="memory-document-table"><table><thead><tr><th style="text-align:left">Name<\/th><th style="text-align:right">Count<\/th><th style="text-align:center">Note<\/th><\/tr><\/thead><tbody>/);
  assert.match(html, /<td style="text-align:left"><code>a\|b<\/code><\/td><td style="text-align:right">12<\/td><td style="text-align:center">left \| pipe<\/td>/);
  assert.match(html, /<td style="text-align:left"><a [^>]*href="\/memory\?workspace=canary-main&amp;view=documents&amp;document=note-5&amp;section=part"[^>]*>Doc<\/a><\/td>/);
  assert.doesNotMatch(html, /\|:-----\||\| Name \|/, 'no literal pipe-table source leaks into the page');
  assert.match(html, /<h1 id="document-section-matrix" tabindex="-1">Matrix<\/h1>/, 'outline anchors survive');
  assert.match(html, /<\/div>\s*<p>After\.<\/p>/);
});

test('GFM does not reopen raw HTML, remote images or unsafe links, including inside table cells', () => {
  const md = ['| A | B |', '|---|---|', '| <script>alert(1)</script><b>raw</b> | ![pixel](https://evil.test/p.png) |', '| [js](javascript:alert(1)) | <a@b.test> [ok](https://ok.test/x) |', '', '<img src="https://evil.test/q.png" onerror="x()">', '', 'Visit www.example.test and https://plain.test now.'].join('\n');
  const html = bodyOf(md);
  assert.doesNotMatch(html, /<script|<img|<b>|onerror|javascript:|mailto:|evil\.test/);
  assert.match(html, /<th>A<\/th><th>B<\/th>/);
  assert.match(html, /<a href="https:\/\/ok\.test\/x" rel="noreferrer">ok<\/a>/);
  assert.match(html, /<a href="https:\/\/plain\.test" rel="noreferrer">https:\/\/plain\.test<\/a>/);
  assert.match(html, /<a href="http:\/\/www\.example\.test" rel="noreferrer">www\.example\.test<\/a>/);
});

test('GFM footnotes link both ways while authored hash links still target outline sections', () => {
  const md = ['## Intro', '', 'Claim[^n] see [Intro](#intro) and [fake](#user-content-fn-n).', '', '[^n]: The note.'].join('\n');
  const html = bodyOf(md, [{ title: 'Intro', slug: 'intro', level: 2, line: 1 }]);
  assert.match(html, /<sup><a href="#user-content-fn-n" id="user-content-fnref-n"[^>]*aria-describedby="footnote-label"[^>]*>1<\/a><\/sup>/);
  assert.match(html, /<li id="user-content-fn-n">/);
  assert.match(html, /<a href="#user-content-fnref-n"[^>]*aria-label="Back to reference 1"[^>]*>↩<\/a>/);
  assert.match(html, /<h2 id="footnote-label" class="sr-only">Footnotes<\/h2>/);
  assert.match(html, /<h2 id="document-section-intro" tabindex="-1">Intro<\/h2>/);
  assert.match(html, /<a href="#document-section-intro" rel="noreferrer">Intro<\/a>/);
  assert.match(html, /<a href="#document-section-user-content-fn-n" rel="noreferrer">fake<\/a>/, 'an authored link cannot masquerade as a footnote link');
});

test('table styles scroll locally with legible cells and never use anywhere-wrapping', () => {
  const css = fs.readFileSync(new URL('../web.css', import.meta.url), 'utf8');
  assert.match(css, /\.memory-document-table \{[^}]*max-width: 100%;[^}]*overflow-x: auto;/);
  assert.match(css, /\.memory-document-table table \{[^}]*width: 100%;[^}]*border-collapse: collapse;[^}]*font-size: \.875rem/);
  assert.match(css, /\.memory-document-table :is\(th, td\) \{[^}]*min-width: 6rem;[^}]*overflow-wrap: break-word/);
  assert.match(css, /\.memory-document-table thead th \{[^}]*font-weight: 600/);
});

test('desktop styles give the body its own scroll, keep the outline beside it and make narrow outlines sticky', () => {
  const css = fs.readFileSync(new URL('../web.css', import.meta.url), 'utf8');
  const wide = css.slice(css.indexOf('@media (min-width: 1024px) {\n  .web-page:has(.memory-document-reader)'));
  assert.match(wide, /\.memory-document-main \{ overflow-y: auto;/);
  assert.match(wide, /\.web-page:has\(\.memory-document-reader\) \{[^}]*overflow: hidden/);
  assert.match(wide, /grid-template-columns: clamp\(200px, 22%, 260px\) minmax\(0, 1fr\)/);
  assert.match(css, /\.memory-document-toc \{ order: -1; position: sticky; top: 0;/);
  assert.match(css, /\.memory-document-reader \{ overflow: clip; \}/);
  assert.match(wide, /\.memory-document-toc ul \{[^}]*flex: 1 1 auto; align-content: start;[^}]*overflow-y: auto/);
  assert.match(css, /\.memory-documents \.memory-document-toc a\[aria-current=location\] \{[^}]*font-weight: 600/);
});

test('a row is one link and carries no extra activation styling of its own', () => {
  const item = list().data!.items[0];
  const html = render(<ul><DocumentRow workspace="canary-main" item={item} /></ul>);
  assert.equal((html.match(/<a /g) ?? []).length, 1);
});

test('tab selection keeps only the solid underline: no dotted underline and no focus fill on tabs, a dim underline preview for keyboard focus', () => {
  const css = fs.readFileSync(new URL('../web.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /underline dotted/);
  assert.match(css, /\.web-stats-tabs a \{ --focus-fill: transparent; \}/);
  assert.match(css, /\.web-stats-tabs a:not\(\[data-state=active\]\):focus-visible::after \{[^}]*height: 2px/);
  assert.doesNotMatch(css, /\.web-stats-tabs a\[data-state=active\]:focus-visible/);
});

test('dependency details sit beside the row link and current warnings do not carry into archived revisions', () => {
  const data = {
    ...detail('note-201'),
    dependency_warnings: [{ issue: 17, possible: false, target: 'dataset:v7', reason: 'Missing rows',
      trace: [{ source: 'note-201@2', kind: 'source', target: 'dataset:v7' }] }],
  };
  const row = render(<DocumentRow workspace="canary-main" item={data} />, 'en');
  assert.match(row, /<\/a><details[^>]*><summary>.*Confirmed dependency issue/);
  assert.match(text(row), /note-201@2 · source → dataset:v7/);
  const current = render(<DocumentArticle workspace="canary-main" data={data} />);
  assert.match(current, /Подтверждённая проблема с зависимостью/);
  const archived = render(<DocumentArticle workspace="canary-main" data={data} revision={1} archive={<p>Archived body</p>} />);
  assert.match(archived, /Archived body/);
  assert.doesNotMatch(archived, /Missing rows/);
});
