/** Standalone fixture for the release server's transcript route. */
import { expect, mock, test } from 'bun:test';

const page = {
  rows: [{ id: 'event:older' }],
  next: 7,
  sessions: [{ id: 'visible', origin: 'codex' }, { id: 'mismatch', origin: 'claude' }],
};
const commands: string[][] = [];
const requests: unknown[] = [];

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
  async readFile(path: string) {
    expect(path).toBe('/etc/agent-memory/hub/fixture.titles.json');
    return JSON.stringify({
      visible: { origin: 'codex', title: '  Synthetic title  ' },
      mismatch: { origin: 'codex', title: 'Wrong origin' },
      hidden: { origin: 'codex', title: 'Outside the page' },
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
