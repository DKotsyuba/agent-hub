/** Renders the localized task statistics using the explicit fixture groups. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { taskStats, type Observation } from '@agent-hub/domain';
import { fixtureTaskGroups, fixtureTasks } from '../../../packages/client/fixtures/tasks.ts';
import { LocaleProvider } from '../../i18n';

Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { TaskCards, TasksNotice } = await import('../tasks');

/** Static markup of one element under the default Russian locale. */
const render = (element: ReactElement) => renderToStaticMarkup(<LocaleProvider>{element}</LocaleProvider>);
/** One producer observation without resource details. */
const observation = (fields: Pick<Observation, 'outcome' | 'issue'>): Observation => ({ source: 'stats', producerAtMs: null, observedAtMs: 1, ...fields });

test('renders sorted metric cards and a compact accessible sorting control', () => {
  const html = render(<TaskCards data={taskStats({ window: '7d', group_by: 'model', groups: fixtureTaskGroups('model') })} />);
  assert.match(html, /role="combobox"[^>]*aria-label="Сортировка"|aria-label="Сортировка"[^>]*role="combobox"/);
  assert.match(html, /aria-label="По возрастанию"/);
  assert.doesNotMatch(html, /<thead|<summary/);
  const position = (model: string) => html.indexOf('>' + model + '</h3>');
  assert.ok(position('glm-5.4') < position('claude-sonnet-5-5'));
  const text = html.replace(/<[^>]+>/g, '');
  assert.match(text, /P10–P90 · 2 мин 3 с – 16 мин 24 с/);
  for (const pattern of [/Успешность/, /87,5\s*%/, /оценено 21 из 33/, /0,69/, /Время задачи/, /6 мин 50 с/,
    /0,31\s*\$/, /погрешность ~22\s*% · верхняя граница/,
    /50\s*тыс\./, /[0-9]+ принято/, /[0-9]+ отклонено/]) assert.match(html, pattern);
  assert.equal(html.match(/aria-haspopup="dialog"/g)?.length, fixtureTaskGroups('model').length);
  // One stacked bar per card whose segments carry the exact outcome in a tooltip.
  assert.equal(html.match(/class="task-outcome-bar"/g)?.length, fixtureTaskGroups('model').filter(group => group.count > 0 && group.outcome.rated + group.outcome.pending + group.outcome.no_signal > 0).length);
  assert.match(html, /title="Принято сразу · 12 \/ 33"|title="Принято сразу · [0-9]+ \/ [0-9]+"/);
});

test('labels missing data and keeps the selected grouping dimension and method', () => {
  const empty = render(<TaskCards data={taskStats({ window: '7d', group_by: 'model', groups: [] })} />);
  assert.match(empty, /Стоимость появится после задания цен · Оценок пока нет/);
  const grouped = render(<TaskCards data={taskStats({ window: '30d', group_by: 'model+tier', percentile_method: 'log_buckets_1pct',
    window_start_unix_ns: '1760000000000000000', groups: fixtureTaskGroups('model+tier', true) })} />);
  assert.match(grouped, /30 дн · с [^·]+ · перцентили из лог-гистограмм с шагом 1\s*%/);
  assert.match(grouped, /glm-5\.4<small> · Уровень C/);
  assert.match(grouped, /gpt-6\.2-sol<small> · Уровень —/);
});

test('tells an unsupported producer, missing data and a failed producer apart', () => {
  const notice = (value?: Observation) => render(<TasksNotice observation={value} />);
  assert.match(notice(observation({ outcome: 'unavailable', issue: { code: 'unsupported-method' } })), /data-slot="empty-title"[^>]*>[^<]*не отдаёт статистику задач/);
  assert.match(notice(observation({ outcome: 'missing' })), /data-slot="empty-title"[^>]*>Пока мало данных/);
  assert.match(notice(), /data-slot="empty-title"[^>]*>Статистика задач недоступна/);
  assert.match(notice(observation({ outcome: 'incompatible' })), /data-slot="empty-title"[^>]*>[^<]*Agent Stats/);
});

test('fixture scenarios project missing, unavailable and incompatible producers', () => {
  const query = { route: 'tasks', window: '7d', group_by: 'model' } as const;
  const empty = fixtureTasks(query, 'empty', 1_000);
  assert.equal(empty.observations[0]?.outcome, 'missing');
  assert.equal(empty.data?.groups.length, 0);
  for (const scenario of ['unavailable', 'incompatible'] as const) {
    const result = fixtureTasks(query, scenario, 1_000);
    assert.equal(result.data, null);
    assert.equal(result.observations[0]?.outcome, scenario);
  }
});
