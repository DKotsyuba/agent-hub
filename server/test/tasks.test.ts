/** The v1 tasks route against a framed Unix socket producer. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { API_RESPONSES } from '@agent-hub/domain';
import { fixtureTaskGroups } from '../../packages/client/fixtures/tasks.ts';
import { createHttp } from '../src/http.ts';

test('tasks route sends one versioned read operation and projects typed outcomes', async () => {
  const directory = await mkdtemp(join(process.env.TMPDIR!, 'ht-'));
  const path = join(directory, 's');
  const calls: unknown[] = [];
  const server = createServer(socket => {
    let input = '';
    socket.setEncoding('utf8').on('data', chunk => {
      input += chunk;
      if (!input.endsWith('\n')) return;
      const request = JSON.parse(input);
      calls.push(request);
      const { window, group_by } = request;
      const response = group_by === 'harness+model' ? { version: 1, ok: false, error: 'unsupported_method' }
        : group_by === 'model+effort' ? { version: 2 }
        : group_by === 'model+tier' ? { version: 1, ok: false, error: 'query_too_large' }
        : window === '30d' ? { version: 1, ok: true, data: { window: '7d', group_by, groups: fixtureTaskGroups(group_by) } }
        : { version: 1, ok: true, data: { window, group_by, groups: window === '90d' ? [] : fixtureTaskGroups(group_by) } };
      socket.write(JSON.stringify(response));
      socket.end('\n');
    });
  });
  const http = createHttp({ async read() { throw new Error('Unexpected native observer call'); }, async close() {} },
    { localHost: 'hub.test', release: 'test', webRoot: directory, statsSocket: path });
  /** Fetches a valid authority over the real HTTP handler. */
  const get = (query: string) => http.fetch(new Request('http://hub.test/api/v1/tasks' + query, { headers: { host: 'hub.test' } }));
  try {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(path, resolve));
    await writeFile(join(directory, 'index.html'), '<title>Hub fixture</title>');
    const page = await http.fetch(new Request('http://hub.test/tasks', { headers: { host: 'hub.test' } }));
    assert.equal(await page.text(), '<title>Hub fixture</title>');
    const summary = await get('?window=7d&group_by=provider%2Bmodel');
    assert.equal(summary.status, 200, await summary.clone().text());
    assert.equal(API_RESPONSES.tasks(await summary.json()).data?.groups.length, 5);
    assert.deepEqual(calls, [{ version: 1, op: 'task_stats', window: '7d', group_by: 'provider+model' }]);
    for (const [query, outcome, code] of [
      ['?group_by=harness%2Bmodel', 'unavailable', 'unsupported-method'], ['?group_by=model%2Beffort', 'incompatible', undefined],
      ['?group_by=model%2Btier', 'partial', undefined], ['?window=30d', 'invalid', undefined], ['?window=90d', 'missing', undefined],
    ] as const) {
      const result = await (await get(query)).json();
      assert.equal(result.observations[0].outcome, outcome);
      assert.equal(result.observations[0].issue?.code, code);
      if (outcome === 'missing') assert.equal(result.data.groups.length, 0);
      else assert.equal(result.data, null);
    }
    assert.equal((await get('?window=all')).status, 400);
    assert.equal((await get('?group_by=tier')).status, 400);
    // The two rejected queries never reach the socket: five outcome reads follow the summary.
    assert.equal(calls.length, 6);
    await new Promise<void>(resolve => server.close(() => resolve()));
    const unavailable = API_RESPONSES.tasks(await (await get('')).json());
    assert.equal(unavailable.data, null);
    assert.equal(unavailable.observations[0]?.outcome, 'unavailable');
  } finally {
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    await http.close();
    await rm(directory, { recursive: true, force: true });
  }
});
