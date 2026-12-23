/** Unmounted fixtures for the live transcript refresh: pure merge rules, scheduler and fetch contract. */
import { describe, expect, mock, test } from 'bun:test';

// React and the document renderer are never mounted here.
mock.module('react', () => ({
  useEffect() {}, useLayoutEffect() {}, useRef: (value: unknown) => ({ current: value }),
  useState: (value: unknown) => [value, () => {}],
}));
for (const name of ['react/jsx-runtime', 'react/jsx-dev-runtime']) {
  const element = (type: unknown, props: unknown) => ({ type, props });
  mock.module(name, () => ({ jsx: element, jsxs: element, jsxDEV: element, Fragment: 'fragment' }));
}
mock.module('../src/web/empty', () => ({ EmptyState: () => null }));
mock.module('../src/web/memory-documents', () => ({ DocumentBody: () => null }));

const {
  appendPage, applyRefresh, familyPage, fitHeight, HiddenToggle, listedRoots, loadPage, needsMessageReader, SessionCardIdentity,
  startAutoRefresh, REFRESH_INTERVAL_MS,
} = await import('../src/web/memory-transcripts.tsx');
type Feed = import('../src/web/memory-transcripts.tsx').Feed;

const row = (id: string, session = 's1', at = 1) =>
  ({ id, session, actor: 'a', origin: 'codex', at, text: id, kind: 'message' });
const session = (id: string, title?: string) => ({ id, origin: 'codex', at: 1, ...(title ? { title } : {}) });
const feed = (rows: ReturnType<typeof row>[], over: Partial<Feed> = {}): Feed => ({
  request: { session: '', query: '', before: null },
  rows, sessions: [session('s1', 'One')], nextBefore: rows.at(-1)?.id ?? null, auto: 's1', status: 'ready', ...over,
});
const page = (rows: ReturnType<typeof row>[], next: number | null = 9, sessions = [session('s1', 'One')]) =>
  ({ rows, next, sessions });

describe('applyRefresh', () => {
  test('prepends only rows newer than the first overlap and keeps older rows and cursor', () => {
    const held = feed([row('e3'), row('e2'), row('e1')], { nextBefore: 'e1' });
    const next = applyRefresh(held, page([row('e5'), row('e4'), row('e3'), row('e2')]));
    expect(next.rows.map(r => r.id)).toEqual(['e5', 'e4', 'e3', 'e2', 'e1']);
    expect(next.rows[2]).toBe(held.rows[0]);
    expect(next.nextBefore).toBe('e1');
    expect(new Set(next.rows.map(r => r.id)).size).toBe(next.rows.length);
  });

  test('returns the same object when nothing changed', () => {
    const held = feed([row('e2'), row('e1')]);
    expect(applyRefresh(held, page([row('e2'), row('e1')]))).toBe(held);
  });

  test('refreshes session titles and the source list even without new rows', () => {
    const held = feed([row('e2'), row('e1')]);
    const next = applyRefresh(held, page([row('e2')], 9, [session('s1', 'Renamed'), session('s2')]));
    expect(next.rows).toEqual(held.rows);
    expect(next.sessions.map(s => s.title)).toEqual(['Renamed', undefined]);
  });

  test('refreshes card metadata without replacing rows and keeps identical refreshes stable', () => {
    const root = { ...session('s1', 'One'), origin: 'primary' };
    const initial = feed([row('e1')], { sessions: [root] });
    const identified = { ...root, identity: { client: 'codex' as const, account: 'os-owner', model: 'gpt-6.2' } };
    const next = applyRefresh(initial, page(initial.rows, null, [identified]));
    expect(next.sessions).toEqual([identified]);
    expect(next.rows[0]).toBe(initial.rows[0]);
    const fresh = page(initial.rows, null, [{ ...identified, identity: { ...identified.identity, model: 'gpt-6.2-sol' } }]);
    const revised = applyRefresh(next, fresh);
    expect(revised.sessions[0].identity?.model).toBe('gpt-6.2-sol');
    expect(applyRefresh(revised, fresh)).toBe(revised);
  });

  test('keeps the pinned selection while newer rows from another session arrive', () => {
    const held = feed([row('e2'), row('e1')], { auto: 's1' });
    const next = applyRefresh(held, page([row('e3', 's2'), row('e2')], 9, [session('s1'), session('s2')]));
    expect(next.auto).toBe('s1');
    expect(next.rows[0].id).toBe('e3');
  });

  test('a first page that is the whole result replaces rows and drops deleted ones', () => {
    const held = feed([row('e3'), row('e2'), row('e1')]);
    const next = applyRefresh(held, page([row('e3'), row('e1')], null));
    expect(next.rows.map(r => r.id)).toEqual(['e3', 'e1']);
    expect(next.nextBefore).toBeNull();
  });

  test('no overlap resets to the fresh page with its own cursor and selection', () => {
    const held = feed([row('e2'), row('e1')], { nextBefore: 'e1' });
    const fresh = page([row('n9', 's2'), row('n8', 's2')], 9, [session('s2')]);
    const next = applyRefresh(held, fresh);
    expect(next.rows.map(r => r.id)).toEqual(['n9', 'n8']);
    expect(next.nextBefore).toBe('n8');
    expect(next.auto).toBe('s2');
    expect(next.request).toBe(held.request);
    expect(next.status).toBe('ready');
  });

  test('everything deleted empties a ready feed', () => {
    const next = applyRefresh(feed([row('e1')]), page([], null, []));
    expect(next.rows).toEqual([]);
    expect(next.nextBefore).toBeNull();
    expect(next.auto).toBe('');
  });

  test('a deleted selected session falls back to the unfiltered request and keeps the query', () => {
    const held = feed([row('e1')], { request: { session: 'gone', query: 'q', before: 'x' } });
    const next = applyRefresh(held, page([], null, [session('s1')]));
    expect(next.request).toEqual({ session: '', query: 'q', before: null });
    expect(next.request).not.toBe(held.request);
    expect(next.status).toBe('loading');
    expect(next.rows).toEqual([]);
    expect(next.sessions.map(s => s.id)).toEqual(['s1']);
  });

  test('keeps semantic matching when refresh falls back to the workspace', () => {
    const held = feed([row('e1')], {
      request: { session: 'gone', query: 'выпуск', mode: 'semantic', before: 'e1' },
    });
    const next = applyRefresh(held, page([], null));
    expect(next.request).toEqual({ session: '', query: 'выпуск', mode: 'semantic', before: null });
  });

  test('an existing selected session with an empty first page is not mistaken for deletion', () => {
    const held = feed([], { request: { session: 's1', query: '', before: null } });
    expect(applyRefresh(held, page([], null)).status).toBe('ready');
  });

  test('an unsettled feed is never merged', () => {
    for (const status of ['loading', 'error'] as const) {
      const held = feed([row('e1')], { status });
      expect(applyRefresh(held, page([row('e2'), row('e1')]))).toBe(held);
    }
  });

  test('a replaced auto session that vanished is reselected from the first row', () => {
    const held = feed([row('e2', 's1'), row('e1', 's1')], { auto: 's1' });
    const next = applyRefresh(held, page([row('e3', 's2'), row('e2', 's1')], 9, [session('s2')]));
    expect(next.auto).toBe('s2');
  });
});

describe('appendPage', () => {
  test('adds older rows once, in server order, and advances the cursor', () => {
    const held = feed([row('e3'), row('e2')], { nextBefore: 'e2' });
    const next = appendPage(held, page([row('e2'), row('e1'), row('e0')]));
    expect(next.rows.map(r => r.id)).toEqual(['e3', 'e2', 'e1', 'e0']);
    expect(next.nextBefore).toBe('e0');
    expect(appendPage(next, page([row('e0')], null)).nextBefore).toBeNull();
  });

  test('pins the selection from the first row of an empty feed only', () => {
    const empty = feed([], { auto: '', status: 'loading' });
    const first = appendPage(empty, page([row('e2', 's7')]));
    expect(first.auto).toBe('s7');
    expect(appendPage(first, page([row('e1', 's8')])).auto).toBe('s7');
  });
});

/** Deterministic browser stand-in recording timers and listeners. */
function fakeEnvironment(hidden = false) {
  const state = { hidden, time: 1_000_000, timers: new Map<number, () => void>(), id: 0, handlers: new Map<string, Set<() => void>>() };
  const env = {
    hidden: () => state.hidden,
    now: () => state.time,
    listen(type: 'visibilitychange' | 'focus', handler: () => void) {
      const set = state.handlers.get(type) ?? new Set();
      state.handlers.set(type, set.add(handler));
      return () => { set.delete(handler); };
    },
    setInterval(handler: () => void) { state.timers.set(++state.id, handler); return state.id; },
    clearInterval(handle: unknown) { state.timers.delete(handle as number); },
  };
  const fire = (type: string) => state.handlers.get(type)?.forEach(handler => handler());
  const tick = () => [...state.timers.values()].forEach(handler => handler());
  return { state, env, fire, tick };
}

describe('startAutoRefresh', () => {
  test('uses a 20 second cadence and refreshes on each tick while visible', () => {
    expect(REFRESH_INTERVAL_MS).toBe(20_000);
    const { env, tick, state } = fakeEnvironment();
    let calls = 0;
    const intervals: number[] = [];
    const spy = { ...env, setInterval: (h: () => void, ms: number) => { intervals.push(ms); return env.setInterval(h); } };
    startAutoRefresh(spy, () => { calls++; });
    expect(intervals).toEqual([20_000]);
    expect(calls).toBe(0);
    tick(); tick();
    expect(calls).toBe(2);
    expect(state.timers.size).toBe(1);
  });

  test('creates no timer for a hidden page and starts one with an immediate refresh when shown', () => {
    const { env, fire, state } = fakeEnvironment(true);
    let calls = 0;
    startAutoRefresh(env, () => { calls++; });
    expect(state.timers.size).toBe(0);
    state.hidden = false;
    fire('visibilitychange');
    expect(state.timers.size).toBe(1);
    expect(calls).toBe(1);
  });

  test('clears the timer when hidden and a stray tick stops itself without refreshing', () => {
    const { env, fire, state, tick } = fakeEnvironment();
    let calls = 0;
    startAutoRefresh(env, () => { calls++; });
    const stray = [...state.timers.values()][0];
    state.hidden = true;
    fire('visibilitychange');
    expect(state.timers.size).toBe(0);
    stray();
    tick();
    expect(calls).toBe(0);
    fire('focus');
    expect(calls).toBe(0);
  });

  test('a stray tick after hiding without any event clears the timer', () => {
    const { env, state, tick } = fakeEnvironment();
    let calls = 0;
    startAutoRefresh(env, () => { calls++; });
    state.hidden = true;
    tick();
    expect(calls).toBe(0);
    expect(state.timers.size).toBe(0);
  });

  test('coalesces focus and visibility bursts but refreshes again after the gap', () => {
    const { env, fire, state } = fakeEnvironment();
    let calls = 0;
    startAutoRefresh(env, () => { calls++; });
    fire('visibilitychange'); fire('focus');
    expect(calls).toBe(1);
    state.time += 1_500;
    fire('focus');
    expect(calls).toBe(2);
    expect(state.timers.size).toBe(1);
  });

  test('cleanup removes the timer and listeners', () => {
    const { env, fire, state } = fakeEnvironment();
    let calls = 0;
    const stop = startAutoRefresh(env, () => { calls++; });
    stop();
    fire('focus'); fire('visibilitychange');
    expect(state.timers.size).toBe(0);
    expect(calls).toBe(0);
  });
});

describe('loadPage', () => {
  const ok = (body: unknown) => async () => new Response(JSON.stringify(body));
  test('accepts legacy and identified primary sessions and rejects malformed identity', async () => {
    const root = { ...session('s1'), origin: 'primary' };
    const identified = { ...root, identity: { client: 'claude', account: 'os-owner', model: 'claude-opus-5-5' } };
    const request = { session: '', query: '', before: null };
    const signal = new AbortController().signal;
    for (const item of [root, identified]) {
      const body = page([], null, [item]);
      expect(await loadPage('ws', request, signal, ok(body) as unknown as typeof fetch)).toEqual(body);
    }
    for (const item of [
      { ...identified, origin: 'native_child' },
      { ...root, identity: { client: 'unknown' } },
      { ...root, identity: { client: 'codex', model: 42 } },
    ]) {
      const body = page([], null, [item]);
      await expect(loadPage('ws', request, signal, ok(body) as unknown as typeof fetch)).rejects.toThrow();
    }
  });
  test('requests the newest page without a cursor and forwards filters and the signal', async () => {
    const urls: string[] = [];
    let seen: RequestInit | undefined;
    const fetcher = (async (url: string, init?: RequestInit) => {
      urls.push(url); seen = init;
      return new Response(JSON.stringify(page([row('e1')])));
    }) as unknown as typeof fetch;
    const signal = new AbortController().signal;
    await loadPage('ws', { session: 's1', query: 'q', before: null }, signal, fetcher);
    const params = new URL(urls[0], 'http://x').searchParams;
    expect(params.get('workspace')).toBe('ws');
    expect(params.get('order')).toBe('desc');
    expect(params.get('limit')).toBe('50');
    expect(params.get('session')).toBe('s1');
    expect(params.get('query')).toBe('q');
    expect(params.has('mode')).toBe(false);
    expect(params.has('before')).toBe(false);
    expect(seen?.signal).toBe(signal);
    expect(seen?.cache).toBe('no-store');
  });

  test('sends the cursor only when present', async () => {
    let url = '';
    const fetcher = (async (u: string) => { url = u; return new Response(JSON.stringify(page([]))); }) as unknown as typeof fetch;
    await loadPage('ws', { session: '', query: '', before: 'event:9' }, new AbortController().signal, fetcher);
    expect(new URL(url, 'http://x').searchParams.get('before')).toBe('event:9');
  });

  test('sends semantic mode for text with the selected session and cursor, and omits it for blank input', async () => {
    const requests: URLSearchParams[] = [];
    const fetcher = (async (input: string) => {
      requests.push(new URL(input, 'https://test.invalid').searchParams);
      return Response.json(page([]));
    }) as unknown as typeof fetch;
    const signal = new AbortController().signal;
    const request = { session: 's1', query: 'новая версия', mode: 'semantic', before: 'event:9' } as const;
    await loadPage('ws', request, signal, fetcher);
    expect(Object.fromEntries(requests[0])).toEqual({
      workspace: 'ws', order: 'desc', limit: '50', session: 's1', query: 'новая версия',
      mode: 'semantic', before: 'event:9',
    });
    for (const query of ['', '\u2003']) {
      await loadPage('ws', { ...request, query }, signal, fetcher);
      expect(requests.at(-1)?.has('mode')).toBe(false);
    }
  });

  test('rejects malformed payloads and HTTP errors', async () => {
    const signal = new AbortController().signal;
    const req = { session: '', query: '', before: null };
    await expect(loadPage('ws', req, signal, ok({ rows: 1 }) as unknown as typeof fetch)).rejects.toThrow();
    await expect(loadPage('ws', req, signal,
      (async () => new Response('', { status: 500 })) as unknown as typeof fetch)).rejects.toThrow();
  });
});

test('card metadata keeps client names and localizes the account and last-model descriptions', () => {
  const identity = { client: 'claude' as const, account: 'os-owner', model: 'claude-opus-5-5' };
  const en = JSON.stringify(SessionCardIdentity({ identity, ru: false }));
  expect(en).toContain('Claude Code · OS account · os-owner');
  expect(en).toContain('Last observed model · claude-opus-5-5');
  const ru = JSON.stringify(SessionCardIdentity({ identity, ru: true }));
  expect(ru).toContain('Claude Code · Учётная запись ОС · os-owner');
  expect(ru).toContain('Последняя зафиксированная модель · claude-opus-5-5');
  const partial = JSON.stringify(SessionCardIdentity({ identity: { client: 'codex' }, ru: true }));
  expect(partial).toContain('Codex');
  expect(partial).not.toContain('Учётная запись');
  expect(partial).not.toContain('модель');
});

describe('fitHeight', () => {
  test('fills the container below the viewer top and above its bottom padding', () => {
    expect(fitHeight({ clientHeight: 900, paddingBottom: 20, top: 180.6 }, 288)).toBe(699);
  });
  test('never drops below the floor so a tiny pane scrolls the page instead', () => {
    expect(fitHeight({ clientHeight: 300, paddingBottom: 20, top: 250 }, 288)).toBe(288);
  });
  test('follows a taller shell above the viewer', () => {
    const base = { clientHeight: 800, paddingBottom: 0 };
    expect(fitHeight({ ...base, top: 300 }, 100)).toBe(fitHeight({ ...base, top: 200 }, 100) - 100);
  });
});

describe('full message reader', () => {
  test('shows the action only when the rendered message exceeds its available height', () => {
    const text = 'Message whose wrapping can change with the pane width.';
    expect(needsMessageReader(text, { scrollHeight: 140, clientHeight: 140 })).toBe(false);
    expect(needsMessageReader(text, { scrollHeight: 160, clientHeight: 140 })).toBe(true);
    expect(needsMessageReader(text, { scrollHeight: 160, clientHeight: 160 })).toBe(false);
  });

  test('retains the action for cached excerpts even without visible overflow', () => {
    const preview = { scrollHeight: 48, clientHeight: 48 };
    expect(needsMessageReader('excerpt … [truncated]\n', preview)).toBe(true);
    expect(needsMessageReader('literal … [truncated] inside the message', preview)).toBe(false);
  });


  test('refresh upgrades an old excerpt even when the message id did not change', () => {
    const old = { ...row('same'), text: 'first … [truncated]' };
    const full = { ...old, text: 'first' + 'я'.repeat(15000) + 'last' };
    const cached = feed([old, row('older')]);
    for (const updated of [
      applyRefresh(cached, page([full])),
      applyRefresh(cached, page([full], null)),
      appendPage(cached, page([full])),
    ]) expect(updated.rows[0]).toEqual(full);
    expect(applyRefresh(cached, page([full])).rows[1]).toBe(cached.rows[1]);
  });

  test('reads the exact session and message afresh and refuses a different result', async () => {
    const { fullMessage } = await import('../src/web/memory-transcripts.tsx');
    const selected = row('native:123', 's1');
    const full = { ...selected, text: 'я'.repeat(15000) + 'last' };
    const signal = new AbortController().signal;
    const fetcher = (async (input: string, init: RequestInit) => {
      const params = new URL(input, 'https://test.invalid').searchParams;
      expect(params.get('workspace')).toBe('alpha');
      expect(params.get('query')).toBe(selected.id);
      expect(params.get('session')).toBe(selected.session);
      expect(params.has('mode')).toBe(false);
      expect(init.signal).toBe(signal);
      expect(init.cache).toBe('no-store');
      return Response.json(page([row('other'), row(selected.id, 's2'), full]));
    }) as unknown as typeof fetch;
    expect(await fullMessage('alpha', selected, signal, fetcher)).toEqual(full);
    const wrong = (async () => Response.json(page([row(selected.id, 's2')]))) as unknown as typeof fetch;
    await expect(fullMessage('alpha', selected, signal, wrong)).rejects.toThrow('Message unavailable');
  });
});

describe('primary transcript navigation', () => {
  const sessions = [
    { id: 'run', origin: 'run', at: 9, parent_session: 'one' },
    { id: 'one', origin: 'primary', at: 8 },
    { id: 'child', origin: 'native_child', at: 7, parent_session: 'one' },
    { id: 'grandchild', origin: 'native_child', at: 6, parent_session: 'child' },
    { id: 'two', origin: 'primary', at: 5 },
    { id: 'pool', origin: 'pool', at: 4 },
    { id: 'orphan', origin: 'run', at: 3, parent_session: 'missing' },
    { id: 'loop', origin: 'native_child', at: 2, parent_session: 'loop' },
  ];
  test('keeps both kinds of workers under the selected primary and hides an empty rail', async () => {
    const { families } = await import('../src/web/memory-transcripts.tsx');
    const view = families(sessions, 'grandchild');
    expect(view.roots.map(s => s.id)).toEqual(['one', 'two']);
    expect(view.root).toBe('one');
    expect(view.children.map(s => s.id)).toEqual(['run', 'child', 'grandchild']);
    expect(view.separate.map(s => s.id)).toEqual(['pool', 'orphan', 'loop']);
    expect(families(sessions, 'two').children).toHaveLength(0);
  });
  test('groups a pool with its exact owner and keeps unlinked pools separate', async () => {
    const { families } = await import('../src/web/memory-transcripts.tsx');
    const linked = { id: 'group', origin: 'pool', at: 9, parent_session: 'two' };
    const view = families([...sessions, linked], 'group');
    expect(view.root).toBe('two');
    expect(view.children).toEqual([linked]);
    expect(view.separate.some(item => item.id === 'pool')).toBe(true);
  });
  test('retains the correct primary context when only a grandchild matches', async () => {
    const { families, searchFamilies } = await import('../src/web/memory-transcripts.tsx');
    const hits = searchFamilies(sessions.filter(s => s.id === 'grandchild'), sessions);
    expect(hits.map(s => s.id)).toEqual(['one', 'grandchild']);
    expect(hits[0].contextOnly).toBe(true);
    expect(families(hits, 'grandchild').root).toBe('one');
  });
  test('refresh removes a worker from the old chat when its link changes', async () => {
    const { families } = await import('../src/web/memory-transcripts.tsx');
    const held = feed([row('e', 'one')], { sessions, auto: 'one' });
    const moved = sessions.map(s => s.id === 'run' ? { ...s, parent_session: 'two' } : s);
    const next = applyRefresh(held, { sessions: moved, rows: held.rows, next: 1 });
    expect(families(next.sessions, 'two').children.map(s => s.id)).toEqual(['run']);
  });
});

describe('non-interactive chats', () => {
  const person = { id: 'person', origin: 'primary', at: 8 };
  const probe = { id: 'probe', origin: 'primary', at: 9, interactive: false };
  const request = { session: '', query: '', before: null };

  /** Serves one catalog and records which sessions were requested. */
  function archive(sessions: unknown[]) {
    const asked: (string | null)[] = [];
    const fetcher = (async (url: string) => {
      const chosen = new URL(url, 'http://hub').searchParams.get('session');
      asked.push(chosen);
      return Response.json({ sessions, rows: [row('e1', chosen ?? 'probe')], next: null });
    }) as unknown as typeof fetch;
    return { asked, fetcher };
  }

  test('are left out of the list until shown, and counted', () => {
    const roots = [probe, person];
    expect(listedRoots(roots, { show: false, searching: false })).toEqual({ list: [person], quiet: 1, hidden: 1 });
    expect(listedRoots(roots, { show: true, searching: false })).toEqual({ list: roots, quiet: 1, hidden: 0 });
  });

  test('stay listed as search results and while selected', () => {
    const roots = [probe, person];
    expect(listedRoots(roots, { show: false, searching: true }).list).toEqual(roots);
    expect(listedRoots(roots, { show: false, searching: false, selected: 'probe' }))
      .toEqual({ list: roots, quiet: 1, hidden: 0 });
  });

  test('are not chosen for the landing page unless shown', async () => {
    const hidden = archive([probe, person]);
    await familyPage('w', request, new AbortController().signal, false, hidden.fetcher);
    expect(hidden.asked).toEqual([null, 'person']);
    const shown = archive([probe, person]);
    await familyPage('w', request, new AbortController().signal, true, shown.fetcher);
    expect(shown.asked).toEqual([null]);
  });

  test('leave the landing page empty when a workspace has nothing else', async () => {
    const only = archive([probe]);
    const page = await familyPage('w', request, new AbortController().signal, false, only.fetcher);
    expect(page.rows).toEqual([]);
    expect(page.next).toBeNull();
    expect(page.sessions).toEqual([probe]);
  });

  test('accept only a boolean mark from the server and repaint when it changes', async () => {
    await expect(loadPage('w', request, new AbortController().signal,
      archive([{ ...probe, interactive: 'false' }]).fetcher)).rejects.toThrow('Invalid transcript response');
    const held = feed([row('e1', 'person')], { sessions: [person], auto: 'person' });
    const next = applyRefresh(held, page(held.rows, null, [{ ...person, interactive: false }]));
    expect(next.sessions).toEqual([{ ...person, interactive: false }]);
  });

  test('offer a counted toggle in English and Russian only when there is something to toggle', () => {
    const text = (show: boolean, ru: boolean) => {
      const button = HiddenToggle({ show, quiet: 3, hidden: show ? 0 : 2, ru, toggle() {} }) as unknown as
        { props: { children: unknown[] } };
      return button.props.children.join('');
    };
    expect([text(false, false), text(true, false), text(false, true), text(true, true)]).toEqual([
      'Show hidden · 2', 'Hide non-interactive · 3', 'Показать скрытые · 2', 'Скрыть неинтерактивные · 3',
    ]);
    expect(HiddenToggle({ show: false, quiet: 1, hidden: 0, ru: false, toggle() {} })).toBeNull();
  });
});
