/** Renders the localized task statistics using the explicit fixture groups. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { taskStats, type Observation } from '@agent-hub/domain';
import { fixtureTaskGroups, fixtureTasks } from '../../../packages/client/fixtures/tasks.ts';
import { LocaleProvider } from '../../i18n';

Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { TaskTable, TasksNotice } = await import('../tasks');

/** Static markup of one element under the default Russian locale. */
const render = (element: ReactElement) => renderToStaticMarkup(<LocaleProvider>{element}</LocaleProvider>);
/** One producer observation without resource details. */
const observation = (fields: Pick<Observation, 'outcome' | 'issue'>): Observation => ({ source: 'stats', producerAtMs: null, observedAtMs: 1, ...fields });

test('renders task groups in count order with every column, estimates and the outcome breakdown', () => {
  const html = render(<TaskTable data={taskStats({ window: '7d', group_by: 'model', groups: fixtureTaskGroups('model') })} />);
  for (const header of ['Модель', 'Задач', 'Доля успешных', 'Полное время', 'Время модели', 'Время инструментов', 'Выход + размышления, ток.', 'Стоимость задачи',
    'Квота на задачу, 5 ч', 'Квота на задачу, 7 д', 'Итог', 'Вызовы инструментов', 'Перечитывания', 'Повторы тестов без правок', 'Чтения в shell']) {
    assert.ok(html.includes('>' + header + '<'), header);
  }
  assert.equal(html.match(/aria-sort="/g)?.length, 1);
  assert.ok(html.includes('aria-sort="descending"><button type="button">Задач'));
  const row = (model: string) => html.indexOf('<strong>' + model + '</strong>');
  assert.ok(row('glm-5.4') < row('claude-sonnet-5-5') && row('claude-sonnet-5-5') < row('gpt-6.2-sol'));
  assert.ok(row('gpt-6.2-sol') < row('claude-haiku-5-5') && row('claude-haiku-5-5') < row('claude-opus-5'));
  for (const text of ['6 мин 50 с', '25 мин 20 с', 'P10–P90 · 2 мин 3 с – 16 мин 24 с', 'цена есть у 39 из 41', 'цена есть у 0 из 14', 'оценка · погрешность неизвестна',
    'Оценка 0,69', 'оценено 21 из 33', 'Неявный успех 7', 'Принято сразу 12', 'Принято после доработки 2', 'Без оценки 5', 'оценено 0 из 0']) {
    assert.ok(html.includes(text), text);
  }
  for (const pattern of [/87,5\s*%/, /≈ 1,2\s*%/, /оценка · погрешность ~31\s*%/, /оценка · погрешность ~22\s*% · верхняя граница/, /0,31\s*\$/, /1,84\s*\$/,
    /в том числе размышления 12\s000/, /7 дн · с [^·]+ · перцентили точные/]) assert.match(html, pattern, String(pattern));
  assert.ok(html.includes('data-column="wall_s" class="tasks-cell tasks-key-number"><span class="tasks-mobile-label" aria-hidden="true">Полное время</span>'));
  assert.ok(html.includes('>Итог</span><strong>—</strong><small>оценено 0 из 9'));
});

test('names the added grouping dimension and the log-bucket percentile method', () => {
  const html = render(<TaskTable data={taskStats({ window: '30d', group_by: 'model+tier', percentile_method: 'log_buckets_1pct',
    window_start_unix_ns: '1760000000000000000', groups: fixtureTaskGroups('model+tier', true) })} />);
  assert.match(html, /30 дн · с [^·]+ · перцентили из лог-гистограмм с шагом 1\s*%/);
  assert.ok(html.includes('<strong>glm-5.4</strong><small>Уровень C</small>'));
  assert.ok(html.includes('<strong>gpt-6.2-sol</strong><small>Уровень —</small>'));
  assert.ok(html.includes('Вызовы инструментов</span><strong>—</strong>'));
  const providers = render(<TaskTable data={taskStats({ window: '7d', group_by: 'provider+model', groups: fixtureTaskGroups('provider+model') })} />);
  for (const provider of ['<small>zai</small>', '<small>Anthropic</small>', '<small>OpenAI</small>']) assert.ok(providers.includes(provider), provider);
});

test('tells an unsupported producer, missing data and a failed producer apart', () => {
  const notice = (value?: Observation) => render(<TasksNotice observation={value} />);
  assert.match(notice(observation({ outcome: 'unavailable', issue: { code: 'unsupported-method' } })), /class="web-empty" role="status">[^<]*не отдаёт статистику задач/);
  assert.match(notice(observation({ outcome: 'missing' })), /class="web-empty" role="status">Пока мало данных/);
  assert.match(notice(), /class="web-warning" role="status">Статистика задач недоступна/);
  assert.match(notice(observation({ outcome: 'incompatible' })), /class="web-warning" role="status">[^<]*Agent Stats/);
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
