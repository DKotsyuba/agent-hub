/** Synthetic contract tests for the Markdown migration preview. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryMigration, applicableMigrationPlan, requestMigration } from '../memory-migration';

const workspace = 'owner/project & notes';
const plan = 'a'.repeat(64);
const snapshot = {
  workspace, state: 'ready' as const, plan, can_scan: true, can_apply: true,
  files: 1, sections: 2, adds: 1, duplicates: 0, review: 1, protected: 1, error: null, next: 1,
  rows: [{ repo: 'docs', path: 'README.md', line: 12, heading: 'Design', category: 'decision',
    title: 'Design', action: 'add' as const, reason: 'Unique section', protected: false, note: null }],
};

/** Keeps every request inside the test and restores fetch afterward. */
async function withFetch(fetcher: typeof fetch, run: () => void | Promise<void>) {
  const previous = globalThis.fetch;
  globalThis.fetch = fetcher;
  try { await run(); }
  finally { globalThis.fetch = previous; }
}

test('the initial markup shows the localized start button and quota warning before status is known', async () => {
  await withFetch(async () => { assert.fail('Unexpected request'); }, () => {
    const en = renderToStaticMarkup(<MemoryMigration workspace={workspace} ru={false} />);
    const ru = renderToStaticMarkup(<MemoryMigration workspace={workspace} ru />);
    assert.match(en, /<button[^>]*aria-disabled="true"[^>]*>Start migration<\/button>/);
    assert.match(ru, /<button[^>]*aria-disabled="true"[^>]*>Начать миграцию<\/button>/);
    assert.match(en, /An analysis scan may use model quota\./);
    assert.match(ru, /Анализ может расходовать квоту моделей\./);
    for (const markup of [en, ru]) {
      const describedBy = /<button[^>]*aria-describedby="([^"]+)"/.exec(markup)?.[1];
      assert.ok(describedBy);
      assert.ok(markup.includes(`<p id="${describedBy}"`));
      assert.doesNotMatch(markup, /<details|Apply eligible rows|Применить подходящие записи/);
    }
  });
});

test('status pagination encodes the workspace and mutation requests send only the guarded contract', async () => {
  const calls: Array<{ url: string; options: RequestInit }> = [];
  const signal = new AbortController().signal;
  await withFetch(async (url, options) => {
    assert.ok(options);
    calls.push({ url: String(url), options });
    return Response.json(String(url).endsWith('offset=1') ? { ...snapshot, next: null } : snapshot);
  }, async () => {
    assert.deepEqual(await requestMigration(workspace, { offset: 0 }, signal), snapshot);
    assert.equal((await requestMigration(workspace, { offset: 1 }, signal)).next, null);
    await requestMigration(workspace, { action: 'scan' }, signal);
    await requestMigration(workspace, { action: 'apply', plan }, signal);
  });

  assert.equal(calls.length, 4);
  assert.equal(calls[0].url, '/api/v1/memory/migration?workspace=owner%2Fproject+%26+notes&offset=0');
  assert.equal(calls[0].options.body, undefined);
  assert.match(calls[1].url, /&offset=1$/);
  for (const { options } of calls) {
    assert.equal(options.mode, 'same-origin');
    assert.equal(options.redirect, 'error');
    assert.equal(options.signal, signal);
  }
  for (const { url, options } of calls.slice(2)) {
    assert.equal(url, '/api/v1/memory/migration');
    assert.equal(options.method, 'POST');
    assert.equal(new Headers(options.headers).get('X-Agent-Hub-Duplicates'), '1');
  }
  assert.deepEqual(JSON.parse(String(calls[2].options.body)), { workspace, action: 'scan' });
  assert.deepEqual(JSON.parse(String(calls[3].options.body)), { workspace, action: 'apply', plan });
});

test('invalid plans, stale workspaces, malformed evidence and repeating cursors are rejected', async () => {
  for (const data of [
    { ...snapshot, workspace: 'other' },
    { ...snapshot, plan: 'bad plan' },
    { ...snapshot, rows: [{ ...snapshot.rows[0], action: 'delete' }] },
    { ...snapshot, next: 0 },
  ]) {
    await withFetch(async () => Response.json(data), () =>
      assert.rejects(requestMigration(workspace, { offset: 0 }, new AbortController().signal), /^Error: Invalid migration status$/));
  }
});

test('failed snapshots retain observed totals and discard unrecognized failure metadata', async () => {
  const failed = { ...snapshot, state: 'failed', plan: null, can_apply: false, rows: [], next: null, files: 13, sections: 104 };
  const cases = [
    { fields: { failure: 'section_limit', section_limit: 100 }, expected: { failure: 'section_limit', section_limit: 100 } },
    { fields: { failure: 'section_limit' }, expected: { failure: 'section_limit' } },
    { fields: { failure: 'inventory', section_limit: 1.5 }, expected: { failure: 'inventory' } },
    { fields: { failure: '/private/resident diagnostic', section_limit: '100' }, expected: {} },
    { fields: { failure: 'toString' }, expected: {} },
    { fields: { failure: null, section_limit: null }, expected: {} },
    { fields: {}, expected: {} },
  ];
  for (const { fields, expected } of cases) {
    await withFetch(async () => Response.json({ ...failed, ...fields }), async () => {
      assert.deepEqual(await requestMigration(workspace, { offset: 0 }, new AbortController().signal), { ...failed, ...expected });
    });
  }
});

test('a refused mutation never retries and does not expose backend errors', async () => {
  let calls = 0;
  await withFetch(async () => {
    calls += 1;
    return Response.json({ error: 'private backend detail' }, { status: 503 });
  }, () => assert.rejects(requestMigration(workspace, { action: 'scan' }, new AbortController().signal), /^Error: Migration request failed$/));
  assert.equal(calls, 1);
});

test('only a ready, permitted plan with eligible rows can enter confirmation', () => {
  assert.equal(applicableMigrationPlan(snapshot), plan);
  assert.equal(applicableMigrationPlan({ ...snapshot, can_apply: false }), null);
  assert.equal(applicableMigrationPlan({ ...snapshot, state: 'applied' }), null);
  assert.equal(applicableMigrationPlan({ ...snapshot, adds: 0 }), null);
  assert.equal(applicableMigrationPlan({ ...snapshot, adds: 0, duplicates: 2 }), plan);
  assert.equal(applicableMigrationPlan({ ...snapshot, plan: null }), null);
});

test('progress needs a known completed section count and an independently supplied estimate', async () => {
  const running = { ...snapshot, state: 'running', plan: null, can_apply: false, sections: 6205, rows: [], next: null };
  const cases = [
    { values: { classification_sections_done: 5750, classification_eta_seconds: 91, classification_finished: 43, classification_total: 51 }, expected: { classification_sections_done: 5750, classification_eta_seconds: 91, classification_finished: 43, classification_total: 51 } },
    { values: { classification_finished: 52, classification_total: 51 }, expected: {} },
    { values: { classification_sections_done: 0, classification_eta_seconds: 91 }, expected: { classification_sections_done: 0 } },
    { values: { classification_sections_done: 6205, classification_eta_seconds: 0 }, expected: { classification_sections_done: 6205 } },
    { values: { classification_sections_done: 6206, classification_eta_seconds: 91 }, expected: {} },
    { values: { classification_sections_done: 5750, classification_eta_seconds: null }, expected: { classification_sections_done: 5750 } },
    { values: { classification_eta_seconds: 91 }, expected: {} },
    { values: {}, expected: {} },
  ];
  for (const { values, expected } of cases) {
    await withFetch(async () => Response.json({ ...running, ...values }), async () => {
      assert.deepEqual(await requestMigration(workspace, { offset: 0 }, new AbortController().signal), { ...running, ...expected });
    });
  }
});

test('large evidence preserves valid row totals and drops inconsistent optional metadata', async () => {
  const tail = { ...snapshot, sections: 6205, next: null };
  await withFetch(async () => Response.json({ ...tail, rows_total: 6205 }), async () => {
    assert.deepEqual(await requestMigration(workspace, { offset: 6204 }, new AbortController().signal), { ...tail, rows_total: 6205 });
    assert.deepEqual(await requestMigration(workspace, { offset: 6203 }, new AbortController().signal), tail);
  });
});

test('the exact write count is distinct from review and duplicates and must agree with the plan', async () => {
  const ready = { ...snapshot, adds: 5700, duplicates: 400, review: 105, sections: 6205 };
  const ordinary_live_capacity = { limit: 5000, projected: 6100, reached: true };
  await withFetch(async () => Response.json({ ...ready, planned_writes: 5700, write_rate_scope: 'approved_migration', ordinary_live_capacity }), async () => {
    assert.deepEqual(await requestMigration(workspace, { offset: 0 }, new AbortController().signal), {
      ...ready, planned_writes: 5700, write_rate_scope: 'approved_migration', ordinary_live_capacity,
    });
  });
  await withFetch(async () => Response.json({ ...ready, planned_writes: 6100, write_rate_scope: 'approved_migration', ordinary_live_capacity: { ...ordinary_live_capacity, reached: false } }), async () => {
    assert.deepEqual(await requestMigration(workspace, { offset: 0 }, new AbortController().signal), ready);
  });
});
