/** System tab model: readable names, agent attribution, sorting, filtering and the route contract. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { API_RESPONSES, parseApiRequest, type SystemProcess } from '../../domain/src/index.ts';
import { attributeAgents, defaultDirection, filterProcesses, processName, processStateName, selectProcesses, sortProcesses, toggleSort } from '../src/index.ts';
import { fixtureSystem, fixtureSystemRows } from '../../client/fixtures/system.ts';

const now = 1_800_000_000_000;

test('names replace truncated or generic kernel names with something readable', () => {
  assert.equal(processName('systemd', '/sbin/init splash'), 'systemd');
  assert.equal(processName('kworker/3:2', null), 'kworker/3:2');
  assert.equal(processName('agent-run-broke', '/home/u/.local/bin/agent-run-broker serve'), 'agent-run-broker');
  assert.equal(processName('node', 'node /home/u/agent-hub/server/src/main.ts'), 'node · agent-hub server');
  assert.equal(processName('bun', '/usr/local/bin/bun run --no-env-file src/service/main.ts'), 'bun · service');
  assert.equal(processName('python3.12', 'python3.12 -m pytest -q'), 'python3.12 · pytest');
  assert.equal(processName('node', 'node /opt/x/node_modules/.bin/vite --port 4173'), 'node · vite');
  assert.equal(processName('node', 'node /opt/x/node_modules/vite/bin/vite.js'), 'node · vite');
  assert.equal(processName('node', 'node'), 'node');
  assert.equal(processName('node-MainThread', '/x/context7-mcp/bin/node /x/context7-mcp/node_modules/@upstash/context7-mcp/dist/index.js'), 'node · context7-mcp');
  assert.equal(processName('2.1.322', '/home/a/.local/share/claude/versions/2.1.322 --print'), 'claude 2.1.322');
  assert.equal(processName('Web Content', 'firefox -contentproc'), 'Web Content');
  assert.ok(processName('node', 'node ' + '/a'.repeat(10) + '/' + 'b'.repeat(80) + '.js').length <= 48);
  assert.deepEqual(['R', 'S', 'D', 'I', 'T', 't', 'Z', 'W'].map(processStateName),
    ['running', 'sleeping', 'disk', 'idle', 'stopped', 'stopped', 'zombie', 'other']);
});

test('attribution covers the agent process and its descendants and rejects a reused PID', () => {
  const rows = [
    { pid: 1, ppid: 0, startedAtMs: now - 1e6 },
    { pid: 10, ppid: 1, startedAtMs: now - 5000 },
    { pid: 11, ppid: 10, startedAtMs: now - 4000 },
    { pid: 12, ppid: 11, startedAtMs: now - 3000 },
    { pid: 20, ppid: 1, startedAtMs: now - 1000 },
    { pid: 30, ppid: 30, startedAtMs: null },
  ];
  const agent = { id: 'ag-1', name: 'one', model: null, runtime: null };
  const owners = attributeAgents(rows, [
    { pid: 10, startedAtMs: now - 5500, agent },
    // PID 20 now belongs to a process started long after the one Run reported.
    { pid: 20, startedAtMs: now - 60_000, agent: { ...agent, id: 'ag-2' } },
    { pid: 99, startedAtMs: null, agent },
  ]);
  assert.equal(owners.get(10)?.via, 'process');
  assert.equal(owners.get(11)?.via, 'descendant');
  assert.equal(owners.get(12)?.id, 'ag-1');
  assert.equal(owners.has(1), false);
  assert.equal(owners.has(20), false);
  assert.equal(owners.has(30), false);
});

test('sorting keeps unknown values last, breaks ties by PID and toggles direction', () => {
  const rows = fixtureSystemRows(now);
  const memory = sortProcesses(rows, 'memory', 'desc');
  assert.equal(memory[0].pid, 3151);
  assert.equal(memory.at(-1)!.memoryBytes, null);
  assert.equal(sortProcesses(rows, 'memory', 'asc').at(-1)!.memoryBytes, null);
  assert.deepEqual(sortProcesses(rows, 'pid', 'asc').slice(0, 3).map(row => row.pid), [1, 2, 311]);
  assert.equal(sortProcesses(rows, 'agent', 'asc')[0].agent?.runtime, 'codex');
  assert.equal(sortProcesses(rows, 'agent', 'desc').at(-1)!.agent, null);
  assert.deepEqual(toggleSort({ sort: 'cpu', dir: 'desc' }, 'cpu'), { sort: 'cpu', dir: 'asc' });
  assert.deepEqual(toggleSort({ sort: 'cpu', dir: 'desc' }, 'name'), { sort: 'name', dir: 'asc' });
  assert.equal(defaultDirection('memory'), 'desc');
  assert.equal(defaultDirection('user'), 'asc');
});

test('filters match quick scopes, names, users, PIDs and agents', () => {
  const rows: SystemProcess[] = fixtureSystemRows(now);
  assert.deepEqual(filterProcesses(rows, 'agents', '', 1000).map(row => row.pid).sort((a, b) => a - b), [3100, 3150, 3151, 3300, 3310]);
  assert.ok(filterProcesses(rows, 'mine', '', 1000).every(row => row.uid === 1000));
  assert.deepEqual(filterProcesses(rows, 'mine', '', null), []);
  assert.deepEqual(filterProcesses(rows, 'all', 'POSTGRES', null).map(row => row.pid), [1210]);
  assert.deepEqual(filterProcesses(rows, 'all', '3150', null).map(row => row.pid), [3150, 3151]);
  assert.deepEqual(filterProcesses(rows, 'all', 'gpt-6', null).map(row => row.pid), [3300, 3310]);
  const selected = selectProcesses(rows, { sort: 'cpu', dir: 'desc', filter: 'all', q: '', limit: 3 }, 1000);
  assert.equal(selected.matched, rows.length);
  assert.deepEqual(selected.items.map(row => row.pid), [3151, 3100, 3310]);
});

test('the route parses bounded selection parameters and decodes fixture and unavailable answers', () => {
  const url = (query: string) => new URL('http://hub.test/api/v1/system' + query);
  assert.deepEqual(parseApiRequest(url('')), { route: 'system', sort: 'cpu', dir: 'desc', filter: 'all', q: '', limit: 200 });
  assert.deepEqual(parseApiRequest(url('?sort=memory&dir=asc&filter=agents&q=%20node%20&limit=5000')),
    { route: 'system', sort: 'memory', dir: 'asc', filter: 'agents', q: 'node', limit: 2000 });
  for (const bad of ['?sort=x', '?dir=up', '?filter=root', '?limit=0', '?limit=-1', '?extra=1']) assert.throws(() => parseApiRequest(url(bad)), bad);
  const query = parseApiRequest(url('?limit=4')) as Extract<ReturnType<typeof parseApiRequest>, { route: 'system' }>;
  const ok = API_RESPONSES.system(fixtureSystem(query, 'populated', now));
  assert.equal(ok.data!.items.length, 4);
  assert.equal(ok.data!.matched, 14);
  const unavailable = API_RESPONSES.system(fixtureSystem(query, 'incompatible', now));
  assert.equal(unavailable.data, null);
  assert.equal(unavailable.observations[0].outcome, 'incompatible');
  assert.throws(() => API_RESPONSES.system({ ...ok, data: { ...ok.data, load: [1, 2] } }), /three load averages/);
});
