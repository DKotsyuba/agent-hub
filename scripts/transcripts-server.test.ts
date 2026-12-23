/** Standalone fixture for the release server's transcript route. */
import { expect, mock, test } from 'bun:test';

const page = {
  rows: [{ id: 'event:older' }],
  next: 7,
  sessions: [{ id: 'visible', origin: 'codex' }, { id: 'mismatch', origin: 'claude' }],
};
const commands: string[][] = [];
const requests: unknown[] = [];
let indexPresent = true;

mock.module('node:child_process', () => ({
  execFile(program: string, args: string[], _options: unknown,
    callback: (error: Error | null, stdout: string) => void) {
    commands.push([program, ...args]);
    return {
      stdin: {
        on() {},
        end(input: string) {
          requests.push(JSON.parse(input));
          queueMicrotask(() => callback(null, JSON.stringify(page)));
        },
      },
    };
  },
}));

mock.module('node:fs/promises', () => ({
  async lstat(path: string) {
    if (path.endsWith('/absent.toml')) throw Object.assign(new Error(), {code: 'ENOENT'});
    if (path.endsWith('/denied.toml')) throw Object.assign(new Error(), {code: 'EACCES'});
    return {};
  },
  async readFile(path: string) {
    expect(path).toBe('/etc/agent-memory/hub/fixture.titles.json');
    if (!indexPresent) throw Object.assign(new Error(), {code: 'ENOENT'});
    return JSON.stringify({
      visible: { origin: 'codex', title: '  Synthetic title  ' },
      root: { origin: 'primary', title: 'Main', identity: { client: 'codex', account: 'os-owner', model: 'gpt-6.2-sol', cwd: '/private' } },
      partial: { origin: 'primary', identity: { client: 'claude', account: '../private', model: 'prompt text' } },
      invalidClient: { origin: 'primary', identity: { client: 'unknown', account: 'os-owner' } },
      worker: { origin: 'run', parent_session: 'root', identity: { client: 'codex', model: 'gpt-run' } },
      orphan: { origin: 'native_child', parent_session: 'hidden', identity: { client: 'claude', model: 'claude-child' } },
      mismatch: { origin: 'codex', title: 'Wrong origin', identity: { client: 'codex', account: 'os-owner' } },
      probe: { origin: 'primary', interactive: false },
      person: { origin: 'primary', interactive: true },
      unsure: { origin: 'primary', interactive: 'false' },
      quietChild: { origin: 'native_child', interactive: false },
      hidden: { origin: 'primary', title: 'Outside the page', identity: { client: 'claude', account: 'os-owner' } },
    });
  },
}));

const { readTranscripts } = await import('../server/src/transcripts.ts');

test('forwards the descending page and an opaque event ID continuation', async () => {
  const params = new URLSearchParams({
    workspace: 'fixture', order: 'desc', session: 'visible', query: 'example', limit: '20',
  });
  await readTranscripts(params);
  expect(requests.at(-1)).toEqual({
    op: 'browse', workspace: 'fixture',
    args: { order: 'desc', session: 'visible', query: 'example', limit: 20 },
  });

  params.set('before', ' event:é/+ ');
  expect(await readTranscripts(params)).toEqual({
    ...page,
    sessions: [{ id: 'visible', origin: 'codex', title: 'Synthetic title' }, page.sessions[1]],
  });
  expect(requests.at(-1)).toEqual({
    op: 'browse', workspace: 'fixture',
    args: { order: 'desc', session: 'visible', query: 'example', limit: 20, before: ' event:é/+ ' },
  });
  expect(commands.at(-1)).toEqual([
    '/usr/local/bin/agent-memory', 'conversations', 'request',
    '--config', '/etc/agent-memory/hub/fixture.toml',
  ]);
});

test('preserves order-less offset requests', async () => {
  await readTranscripts(new URLSearchParams('workspace=fixture&offset=001&limit=5'));
  expect(requests.at(-1)).toEqual({
    op: 'browse', workspace: 'fixture', args: { offset: 1, limit: 5 },
  });
});

test('forwards a descending semantic query through browse with its session and cursor', async () => {
  await readTranscripts(new URLSearchParams({
    workspace: 'fixture', order: 'desc', mode: 'semantic', query: 'новая версия',
    session: 'visible', before: 'event:9', limit: '20',
  }));
  expect(requests.at(-1)).toEqual({
    op: 'browse', workspace: 'fixture', args: {
      order: 'desc', mode: 'semantic', query: 'новая версия', session: 'visible', before: 'event:9', limit: 20,
    },
  });
});

test('rejects unknown modes and incomplete semantic requests before spawning the archive client', () => {
  const previous = commands.length;
  for (const query of [
    'order=desc&mode=unknown&query=version',
    'order=desc&mode=semantic&mode=semantic&query=version',
    'order=desc&mode=semantic',
    'order=desc&mode=semantic&query=',
    'order=desc&mode=semantic&query=%E2%80%83',
    'mode=semantic&query=version',
  ]) {
    expect(() => readTranscripts(new URLSearchParams('workspace=fixture&' + query))).toThrow();
  }
  expect(commands).toHaveLength(previous);
});

test('rejects invalid pagination before spawning the archive client', () => {
  const previous = commands.length;
  for (const query of [
    'order=DESC',
    'order=desc&order=desc',
    'before=id',
    'order=desc&before=id&offset=0',
    'order=desc&before=id&before=other',
    'order=desc&before=',
    'order=desc&before=%E2%80%83',
    'order=desc&before=id%C2%85',
    'order=desc&before=' + encodeURIComponent('é'.repeat(257)),
  ]) {
    expect(() => readTranscripts(new URLSearchParams('workspace=fixture&' + query))).toThrow();
  }
  expect(commands).toHaveLength(previous);
});

test('exposes only scoped parents present in the authorized catalog', async () => {
  const original = page.sessions;
  page.sessions = [{ id: 'root', origin: 'primary' }, { id: 'worker', origin: 'run' }, { id: 'orphan', origin: 'native_child' }];
  try {
    const result = await readTranscripts(new URLSearchParams({ workspace: 'fixture' })) as typeof page;
    expect(result.sessions[1]).toHaveProperty('parent_session', 'root');
    expect(result.sessions[2]).not.toHaveProperty('parent_session');
    expect(result.sessions[2]).not.toHaveProperty('identity');
  } finally { page.sessions = original; }
});

test('projects only validated card identity from the matching primary title entry', async () => {
  const original = page.sessions;
  const supplied = { id: 'legacy', origin: 'primary', identity: { client: 'codex', model: 'archive-value' } };
  page.sessions = [
    { id: 'root', origin: 'primary' }, { id: 'partial', origin: 'primary' },
    { id: 'invalidClient', origin: 'primary' }, { id: 'mismatch', origin: 'primary' },
    { id: 'worker', origin: 'run' }, supplied,
  ];
  try {
    const params = new URLSearchParams({ workspace: 'fixture' });
    const result = await readTranscripts(params) as typeof page;
    expect(result.sessions).toEqual([
      { id: 'root', origin: 'primary', title: 'Main', identity: { client: 'codex', account: 'os-owner', model: 'gpt-6.2-sol' } },
      { id: 'partial', origin: 'primary', identity: { client: 'claude' } },
      { id: 'invalidClient', origin: 'primary' }, { id: 'mismatch', origin: 'primary' },
      { id: 'worker', origin: 'run', parent_session: 'root' }, { id: 'legacy', origin: 'primary' },
    ]);
    indexPresent = false;
    expect((await readTranscripts(params) as typeof page).sessions).toEqual([
      ...page.sessions.slice(0, -1), { id: 'legacy', origin: 'primary' },
    ]);
  } finally {
    page.sessions = original;
    indexPresent = true;
  }
});

test('marks only primaries the index explicitly calls non-interactive', async () => {
  const original = page.sessions;
  page.sessions = [
    { id: 'probe', origin: 'primary' }, { id: 'person', origin: 'primary', interactive: false },
    { id: 'unsure', origin: 'primary' }, { id: 'quietChild', origin: 'native_child' },
  ] as typeof page.sessions;
  try {
    const result = await readTranscripts(new URLSearchParams({ workspace: 'fixture' })) as typeof page;
    expect(result.sessions).toEqual([
      { id: 'probe', origin: 'primary', interactive: false }, { id: 'person', origin: 'primary' },
      { id: 'unsure', origin: 'primary' }, { id: 'quietChild', origin: 'native_child' },
    ] as typeof page.sessions);
  } finally { page.sessions = original; }
});

test('only an absent archive configuration produces an unconnected empty page', async () => {
  const count = commands.length;
  expect(await readTranscripts(new URLSearchParams({workspace: 'absent'})))
    .toEqual({rows: [], sessions: [], next: null, configured: false});
  await expect(readTranscripts(new URLSearchParams({workspace: 'denied'}))).rejects.toThrow();
  expect(commands).toHaveLength(count);
});
