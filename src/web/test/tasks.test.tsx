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
  /** One cell as a reader sees it: tags dropped, SVG icons dropped. */
  const text = html.replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]+>/g, '¦').replace(/¦+/g, '¦');
  for (const expected of ['6 мин 50 с', '25 мин 20 с', 'Полное время¦6 мин 50 с¦2 мин 3 с – 16 мин 24 с', 'цена есть у 39 из 41', 'цена есть у 0 из 14',
    '0,69', 'оценено 21 из 33', 'оценено 0 из 0', 'Задач¦41¦35¦4¦1¦1']) {
    assert.ok(text.includes(expected), expected);
  }
  /** The percent sign follows a locale space. */
  assert.match(text, /Доля успешных¦87,5\s%/);
  assert.match(text, /Выход \+ размышления, ток\.¦50\sтыс\.¦размышл\. 12\sтыс\./);
  for (const pattern of [/87,5\s*%/, /≈ 1,2\s*%/, /погрешность ~31\s*%/, /погрешность ~22\s*% · верхняя граница/, /0,31\s*\$/, /1,84\s*\$/,
    /7 дн · с [^·]+ · перцентили точные/, /title="успешно 35 · сбой 4 · отменено 1 · потеряно 1"/]) assert.match(html, pattern, String(pattern));
  /** Desktop: the header names each column once; a cell carries no caption a reader can see, and no range prefix in every row. */
  assert.equal(html.match(/data-column="wall_s"/g)?.length, fixtureTaskGroups('model').length + 1);
  assert.equal((html.match(/<th [^>]*data-column="wall_s"/g) ?? []).length, 1);
  assert.doesNotMatch(html, />P10–P90</);
  assert.ok(html.includes('data-column="wall_s" class="tasks-cell tasks-num" data-primary="true"><span class="tasks-mobile-label" aria-hidden="true">Полное время</span><strong'));
  assert.ok(html.includes('>Итог</span><span class="tasks-track" aria-hidden="true"><span style="width:69%"></span></span><strong title="Оценка">0,69</strong>'));
});

test('folds columns without a sample into one note and keeps the phone card to its key numbers', () => {
  const html = render(<TaskTable data={taskStats({ window: '7d', group_by: 'model', groups: [] })} />);
  assert.ok(html.includes('<p class="tasks-notes">Стоимость появится после задания цен · Оценок пока нет</p>'));
  assert.doesNotMatch(html, /data-column="(cost_usd|mean_score|quota:[^"]+)"/);
  assert.equal((html.match(/data-primary="true"/g) ?? []).length, 0);
  const full = render(<TaskTable data={taskStats({ window: '7d', group_by: 'model', groups: fixtureTaskGroups('model') })} />);
  assert.doesNotMatch(full, /tasks-notes/);
  assert.equal(full.match(/class="tasks-cell tasks-num" data-primary="true"/g)?.length, fixtureTaskGroups('model').length * 4);
  assert.equal(full.match(/aria-expanded="false" aria-controls="tasks-more-\d+"/g)?.length, fixtureTaskGroups('model').length);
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
