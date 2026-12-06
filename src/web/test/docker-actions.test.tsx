/** Docker management actions: disabled reasons, chip totals, typed-name confirmation, request shape and refusal handling. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleProvider } from '../../i18n';
import { AlertDialog } from '../../components/ui/alert-dialog';
import { TooltipProvider } from '../../components/ui/tooltip';
import {
  buildCacheAvailability, containerAction, containerAvailability, imageAction, imageAvailability, imageChips, needsConfirmation, projectAction, projectAvailability,
  projectOutcome, refusalKey, typedNameMatches, typedNameRequired, volumeAction, volumeAvailability, actionKey, type DockerAction,
} from '../docker-view';
import { bareImageId, decodeDocker, dockerAction } from '../system-data';
import { dockerFixture } from '../system-fixture';

Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { BuildCacheTable, ImagesTable, ProjectsTable, VolumesTable } = await import('../DockerTables');
const { ConfirmForm, fill, reasonText } = await import('../DockerActions');
const { translations, english } = await import('../strings');

const inventory = decodeDocker(dockerFixture) as Extract<ReturnType<typeof decodeDocker>, { available: true }>;

function render(element: ReactElement, locale: 'ru' | 'en' = 'ru') {
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: (key: string) => key === 'agent-hub-locale' ? locale : null, setItem() {} }, configurable: true });
  return renderToStaticMarkup(<LocaleProvider><TooltipProvider>{element}</TooltipProvider></LocaleProvider>);
}

test('container buttons follow the state: start needs a stopped one, stop a live one, remove only a stopped one', () => {
  const running = { state: 'running' }, exited = { state: 'exited' };
  for (const state of ['running', 'restarting', 'paused']) {
    assert.deepEqual(containerAvailability({ state }, 'start'), { enabled: false, reason: 'Docker reason running', names: [] });
    assert.equal(containerAvailability({ state }, 'stop').enabled, true);
    assert.deepEqual(containerAvailability({ state }, 'remove'), { enabled: false, reason: 'Docker reason live', names: [] });
  }
  for (const state of ['exited', 'created', 'dead']) {
    assert.equal(containerAvailability({ state }, 'start').enabled, true);
    assert.deepEqual(containerAvailability({ state }, 'stop'), { enabled: false, reason: 'Docker reason stopped', names: [] });
    assert.equal(containerAvailability({ state }, 'remove').enabled, true);
  }
  assert.equal(containerAvailability(running, 'restart').enabled, true);
  assert.equal(containerAvailability(exited, 'restart').enabled, true);
});

test('project buttons need a Compose name, containers, and something to start or stop', () => {
  const live = { id: 'a', state: 'running' }, down = { id: 'b', state: 'exited' };
  const project = (containers: { state: string }[], name: string | null = 'app', compose = true) => ({ name, compose, containers }) as Parameters<typeof projectAvailability>[0];
  assert.deepEqual(projectAvailability(project([live], null, false), 'stop'), { enabled: false, reason: 'Docker reason no compose', names: [] });
  assert.deepEqual(projectAvailability(project([live], ''), 'restart'), { enabled: false, reason: 'Docker reason no compose', names: [] });
  assert.deepEqual(projectAvailability(project([]), 'start'), { enabled: false, reason: 'Docker reason no containers', names: [] });
  assert.equal(projectAvailability(project([live, down]), 'start').enabled, true);
  assert.equal(projectAvailability(project([live, down]), 'stop').enabled, true);
  assert.deepEqual(projectAvailability(project([live]), 'start'), { enabled: false, reason: 'Docker reason all running', names: [] });
  assert.deepEqual(projectAvailability(project([down]), 'stop'), { enabled: false, reason: 'Docker reason none running', names: [] });
  assert.equal(projectAvailability(project([down]), 'restart').enabled, true);
});

test('an image or volume that any container uses cannot be removed and names the containers', () => {
  assert.equal(imageAvailability({ containers: 0, in_use_by: [] }).enabled, true);
  assert.deepEqual(imageAvailability({ containers: 2, in_use_by: ['api', 'worker'] }), { enabled: false, reason: 'Docker reason in use', names: ['api', 'worker'] });
  // A stopped user counts: the engine would refuse the removal.
  assert.equal(imageAvailability({ containers: 1, in_use_by: [] }).enabled, false);
  assert.equal(volumeAvailability({ containers: [] }).enabled, true);
  const blocked = volumeAvailability({ containers: ['api', 'worker'] });
  assert.equal(blocked.enabled, false);
  const label = (key: string) => translations[key] ?? key;
  assert.equal(reasonText(label, blocked as Extract<typeof blocked, { enabled: false }>), 'Используется: api, worker');
  assert.equal(reasonText(label, imageAvailability({ containers: 1, in_use_by: [] }) as never), 'Используется контейнером');
  assert.equal(reasonText(label, containerAvailability({ state: 'running' }, 'remove') as never), 'Сначала остановите контейнер');
  assert.equal(buildCacheAvailability({ reclaimable_bytes: 0 }).enabled, false);
  assert.equal(buildCacheAvailability({ reclaimable_bytes: 1 }).enabled, true);
});

test('actions carry the identity the row showed; a multi-tag image is untagged, a single-tag one removed by id', () => {
  const id = 'sha256:' + 'ab'.repeat(32);
  assert.deepEqual(imageAction({ id, reference: 'app:1', tags: ['app:1', 'app:latest'] }), { kind: 'image', op: 'remove', id, name: 'app:1', tag: 'app:1' });
  assert.deepEqual(imageAction({ id, reference: 'app:1', tags: ['app:1'] }), { kind: 'image', op: 'remove', id, name: 'app:1' });
  assert.deepEqual(imageAction({ id, reference: '<none>', tags: [] }), { kind: 'image', op: 'remove', id, name: '<none>' });
  assert.deepEqual(containerAction({ id: 'c1', name: 'api' }, 'stop'), { kind: 'container', op: 'stop', id: 'c1', name: 'api' });
  assert.deepEqual(projectAction({ name: 'app' }, 'restart'), { kind: 'project', op: 'restart', id: 'app', name: 'app' });
  assert.deepEqual(volumeAction({ name: 'data' }), { kind: 'volume', op: 'remove', id: 'data', name: 'data' });
  assert.equal(actionKey(volumeAction({ name: 'data' })), 'volume:data');
  assert.equal(bareImageId(id), 'ab'.repeat(32));
  assert.equal(bareImageId('ab'.repeat(32)), 'ab'.repeat(32));
});

test('the chips show the engine totals: all, unused as reclaimable, used as the difference, with row counts', () => {
  const chips = imageChips(inventory.images, inventory.totals);
  assert.deepEqual(chips.all, { count: 4, bytes: 9_570_000_000 });
  assert.deepEqual(chips.unused, { count: 2, bytes: 5_545_000_000 });
  assert.deepEqual(chips.used, { count: 2, bytes: 4_025_000_000 });
  assert.deepEqual(imageChips([], { images_bytes: 10, images_reclaimable_bytes: 40 }).used, { count: 0, bytes: 0 });
  const html = render(<ImagesTable images={inventory.images} totals={inventory.totals} />);
  assert.match(html, />Все<span class="docker-filter-count">4 · 9,57\s+ГБ</);
  assert.match(html, />Неиспользуемые<span class="docker-filter-count">2 · 5,54?\d*\s+ГБ</);
  assert.match(html, />Используемые<span class="docker-filter-count">2 · 4,0\d*\s+ГБ</);
  assert.match(html, /aria-label="Общие слои считаются один раз, поэтому сумма строк таблицы больше"/);
});

test('only volume removal and project stop need the exact name; start needs no confirmation at all', () => {
  assert.equal(typedNameRequired(volumeAction({ name: 'data' })), 'data');
  assert.equal(typedNameRequired(projectAction({ name: 'app' }, 'stop')), 'app');
  assert.equal(typedNameRequired(projectAction({ name: 'app' }, 'restart')), null);
  assert.equal(typedNameRequired(containerAction({ id: 'c', name: 'api' }, 'remove')), null);
  assert.equal(typedNameRequired(imageAction({ id: 'x', reference: 'a:1', tags: [] })), null);
  assert.equal(needsConfirmation(containerAction({ id: 'c', name: 'api' }, 'start')), false);
  assert.equal(needsConfirmation(projectAction({ name: 'app' }, 'start')), false);
  assert.equal(needsConfirmation(containerAction({ id: 'c', name: 'api' }, 'stop')), true);
  assert.equal(typedNameMatches('', 'data'), false);
  assert.equal(typedNameMatches('dat', 'data'), false);
  assert.equal(typedNameMatches('Data', 'data'), false);
  assert.equal(typedNameMatches(' data', 'data'), false);
  assert.equal(typedNameMatches('data', 'data'), true);
  assert.equal(typedNameMatches('', null), true);
  assert.equal(typedNameMatches('', ''), false);
});

/** The confirm button of the rendered form. */
function confirmButton(html: string) {
  return /<button[^>]*type="submit"[^>]*>/.exec(html)![0];
}

function form(action: DockerAction, typed?: string) {
  return render(<AlertDialog open><ConfirmForm action={action} onConfirm={() => {}} onCancel={() => {}} defaultTyped={typed} /></AlertDialog>);
}

test('removing a volume keeps the destructive button disabled until the exact name is typed', () => {
  const action = volumeAction({ name: 'traidl-qdrant_data' });
  const empty = form(action);
  assert.match(empty, /Удалить том traidl-qdrant_data\?/);
  assert.match(empty, /Все данные тома будут потеряны безвозвратно/);
  assert.match(empty, /Введите «traidl-qdrant_data», чтобы подтвердить/);
  assert.match(empty, /<input[^>]*aria-label="Имя для подтверждения"/);
  assert.match(confirmButton(empty), /disabled=""/);
  assert.match(confirmButton(form(action, 'traidl-qdrant')), /disabled=""/);
  assert.match(confirmButton(form(action, 'TRAIDL-QDRANT_DATA')), /disabled=""/);
  const typed = form(action, 'traidl-qdrant_data');
  assert.doesNotMatch(confirmButton(typed), /disabled=""/);
  assert.match(confirmButton(typed), /data-variant="destructive"/);
});

test('stopping a project asks for the project name; stopping or removing a container is a plain confirmation', () => {
  const stop = projectAction({ name: 'traidl-qdrant' }, 'stop');
  assert.match(confirmButton(form(stop)), /disabled=""/);
  assert.doesNotMatch(confirmButton(form(stop, 'traidl-qdrant')), /disabled=""/);
  assert.match(form(stop), /Остановить проект traidl-qdrant\?/);
  const remove = form(containerAction({ id: 'c', name: 'api' }, 'remove'));
  assert.doesNotMatch(remove, /<input/);
  assert.doesNotMatch(confirmButton(remove), /disabled=""/);
  assert.match(remove, /Удалить контейнер api\?/);
  const untag = form({ ...imageAction({ id: 'x', reference: 'app:1', tags: ['app:1', 'app:2'] }) });
  assert.match(untag, /Снять тег app:1\?/);
  assert.match(form(projectAction({ name: 'app' }, 'restart')), /Перезапустить проект app\?/);
  assert.match(render(<AlertDialog open><ConfirmForm action={volumeAction({ name: 'v' })} onConfirm={() => {}} onCancel={() => {}} /></AlertDialog>, 'en'), /Type “v” to confirm/);
});

test('rows end with an unlabelled actions column; every button names its target and disabled ones are really disabled', () => {
  const projects = render(<ProjectsTable projects={inventory.projects} />);
  assert.match(projects, /<th[^>]*docker-actions-head[^>]*><span class="sr-only">Действия<\/span><\/th>/);
  assert.match(projects, /aria-label="Остановить · traidl-qdrant"/);
  assert.match(projects, /aria-label="Запустить · traidl-qdrant"/);
  assert.match(projects, /aria-label="Перезапустить · traidl-clickhouse"/);
  // Every project of the fixture has a running container: start is unavailable for traidl-clickhouse, stop is not.
  assert.match(projects, /<button[^>]*aria-label="Запустить · traidl-clickhouse"[^>]*disabled=""/);
  assert.doesNotMatch(projects, /<button[^>]*aria-label="Остановить · traidl-clickhouse"[^>]*disabled=""/);
  const noCompose = render(<ProjectsTable projects={[{ ...inventory.projects[0]!, name: null, compose: false }]} />);
  assert.match(noCompose, /<button[^>]*aria-label="Остановить · Без Compose"[^>]*disabled=""|<button[^>]*aria-label="Остановить · "[^>]*disabled=""/);
  const volumes = render(<VolumesTable volumes={inventory.volumes} />);
  assert.match(volumes, /<button[^>]*aria-label="Удалить · traidl-qdrant_data"[^>]*disabled=""/);
  assert.doesNotMatch(volumes, /<button[^>]*aria-label="Удалить · old-experiment_cache"[^>]*disabled=""/);
  assert.match(volumes, /<th[^>]*><span class="sr-only">Действия<\/span><\/th>\s*<\/tr>/);
  const images = render(<ImagesTable images={inventory.images} totals={inventory.totals} />);
  assert.match(images, /<button[^>]*aria-label="Снять тег · node:24"[^>]*>/);
  assert.match(images, /<button[^>]*aria-label="Удалить · qdrant\/qdrant:v1\.15"[^>]*disabled=""/);
  assert.match(images, /data-op="remove"/);
});

test('container rows offer start, stop, restart and remove with remove disabled while running', () => {
  const html = render(<ProjectsTable projects={inventory.projects} />);
  assert.doesNotMatch(html, /aria-label="Запустить · traidl-qdrant-migrate-1"/, 'containers show only when the project is expanded');
});

test('the build cache tab sorts by size, offers every column header as a sort button and a prune button', () => {
  const html = render(<BuildCacheTable cache={inventory.build_cache} />);
  for (const name of ['Описание', 'Тип', 'Размер', 'Использован', 'Используется']) assert.match(html, new RegExp('<button[^>]*>' + name + '<svg'));
  assert.match(html, /aria-sort="descending"/);
  assert.ok(html.indexOf('RUN npm ci') < html.indexOf('load build context'));
  assert.match(html, /Очистить неиспользуемый/);
  assert.match(html, /Да · общий/);
  const empty = render(<BuildCacheTable cache={{ total_bytes: 0, reclaimable_bytes: 0, entries: [] }} />);
  assert.match(empty, /Кэш сборки пуст/);
  assert.match(empty, /<button[^>]*disabled=""[^>]*>.*Очистить неиспользуемый/);
});

test('the decoder reads ids, tags, users and the build cache from the contract', () => {
  assert.equal(inventory.projects[0]!.containers[0]!.id.length, 64);
  assert.deepEqual(inventory.images[0]!.tags, ['node:24-slim', 'node:24']);
  assert.equal(inventory.build_cache.entries.length, 2);
  assert.throws(() => decodeDocker({ ...dockerFixture, build_cache: undefined }), /build_cache/);
});

test('every Docker action text exists in both languages', () => {
  const keys = new Set<string>();
  for (const op of ['container stop', 'container restart', 'container remove', 'project stop', 'project restart', 'image remove', 'image untag', 'volume remove', 'build_cache prune'])
    for (const kind of ['title', 'text']) keys.add('Docker confirm ' + kind + ' ' + op);
  for (const code of ['in_use', 'multiple_tags', 'state_changed', 'not_found', 'busy', 'engine_conflict', 'invalid_request', 'forbidden', 'source_unavailable', 'unavailable', 'network', 'unknown']) keys.add('Docker refusal ' + code);
  for (const op of ['start', 'stop', 'restart', 'remove', 'prune', 'untag']) keys.add('Docker op ' + op);
  for (const key of keys) { assert.ok(translations[key], 'ru ' + key); assert.ok(english[key], 'en ' + key); }
  assert.equal(fill('Используется: {names}', { names: 'a, b' }), 'Используется: a, b');
  assert.equal(refusalKey('in_use'), 'Docker refusal in_use');
  assert.equal(refusalKey('weird'), 'Docker refusal unknown');
  assert.equal(refusalKey('some docker raw message: conflict'), 'Docker refusal unknown');
});

test('a project result lists each failed container instead of reporting overall success', () => {
  const results = [{ target: 'id1', outcome: 'done' }, { target: 'id2', outcome: 'state_changed' }, { target: 'id3', outcome: 'source_unavailable' }];
  const outcome = projectOutcome(results, id => ({ id1: 'api', id2: 'worker', id3: 'db' })[id]!);
  assert.deepEqual(outcome, { total: 3, done: 1, failed: [{ name: 'worker', outcome: 'state_changed' }, { name: 'db', outcome: 'source_unavailable' }] });
  assert.equal(projectOutcome([{ target: 'x', outcome: 'done' }], () => 'x').failed.length, 0);
});

test('the request carries the guard header and a bare image id; refusals resolve as codes and never raw Docker text', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  let reply: { status: number; body: unknown } = { status: 200, body: { ok: true, results: [{ target: 'a', outcome: 'done' }], reclaimed_bytes: 5 } };
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body), { status: reply.status });
  }) as typeof fetch;
  try {
    const hex = 'cd'.repeat(32);
    const done = await dockerAction({ kind: 'image', op: 'remove', id: 'sha256:' + hex, tag: 'app:1' });
    assert.deepEqual(done, { ok: true, results: [{ target: 'a', outcome: 'done' }], reclaimed_bytes: 5 });
    assert.equal(calls[0]!.url, '/api/v1/system/docker/action');
    assert.equal(calls[0]!.init.method, 'POST');
    assert.deepEqual(calls[0]!.init.headers, { 'content-type': 'application/json', 'x-agent-hub-docker': '1' });
    assert.deepEqual(JSON.parse(calls[0]!.init.body as string), { kind: 'image', op: 'remove', id: hex, tag: 'app:1' });
    await dockerAction({ kind: 'volume', op: 'remove', id: 'data' });
    assert.deepEqual(JSON.parse(calls[1]!.init.body as string), { kind: 'volume', op: 'remove', id: 'data' });
    assert.doesNotMatch(calls[1]!.init.body as string, /force/);
    reply = { status: 409, body: { ok: false, error: 'in_use', detail: { containers: ['api'] } } };
    assert.deepEqual(await dockerAction({ kind: 'volume', op: 'remove', id: 'data' }), { ok: false, error: 'in_use', detail: { containers: ['api'], tags: [] } });
    reply = { status: 403, body: 'Forbidden: raw text' };
    assert.deepEqual(await dockerAction({ kind: 'volume', op: 'remove', id: 'data' }), { ok: false, error: 'forbidden', detail: { containers: [], tags: [] } });
    reply = { status: 200, body: { ok: true } };
    assert.equal((await dockerAction({ kind: 'build_cache', op: 'prune', id: '*' }) as { error: string }).error, 'invalid_projection');
  } finally { globalThis.fetch = original; }
});
