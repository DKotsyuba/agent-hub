/** The real observer reads Quota's versioned pace view from the synthetic socket; an older or changed service is incompatible, never empty capacity. */
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { createNativeClient, observerPath } from './native-observer-harness.ts';

const binary = process.env.AGENT_HUB_TEST_OBSERVER ?? observerPath();

test('observer reads pace_snapshot as published and reports an older or changed service as incompatible', async () => {
  const directory = await mkdtemp(path.join(process.env.TMPDIR!, 'hub-quota-pace-test-'));
  const socket = path.join(directory, 'quota.sock'), config = path.join(directory, 'connections.json');
  const pace = JSON.parse(await readFile(new URL('./fixtures/quota-pace-v1.json', import.meta.url), 'utf8'));
  const snapshot = JSON.parse(await readFile(new URL('./fixtures/quota-snapshot-v2.json', import.meta.url), 'utf8'));
  // What the service answers to `pace_snapshot`; the other methods keep their own documents.
  let reply: Record<string, unknown> = pace;
  const requests: Record<string, unknown>[] = [];
  const server = net.createServer(connection => {
    let input = '';
    connection.on('data', chunk => {
      input += chunk.toString();
      if (!input.includes('\n')) return;
      const request = JSON.parse(input.split('\n')[0]!);
      requests.push(request);
      connection.end(JSON.stringify(request.method === 'pace_snapshot' ? reply : request.method === 'snapshot' ? snapshot
        : { version: 1, result: { status: 'running', external_collection: [] } }) + '\n');
    });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve); });
  await chmod(socket, 0o660);
  const uid = process.getuid!();
  const previous = process.env.AGENT_HUB_CONFIG;
  process.env.AGENT_HUB_CONFIG = config;
  const client = createNativeClient(binary);
  try {
    await writeFile(config, JSON.stringify({ schema_version: 1, quota: { socket, server_uid: uid } }));
    // One closed Quota method for every account; the result arrives exactly as the producer published it.
    const read = await client.read('quota.pace');
    assert.equal(read.outcome, 'ok');
    assert.deepEqual(read.data, pace.result);
    assert.deepEqual(requests.at(-1), { version: 1, method: 'pace_snapshot', accounts: [] });
    const data = read.data as { schema_version: number; pace_policy_version: number; evaluated_at: number; accounts: { account: string; windows: { pace_state: string }[] }[] };
    assert.deepEqual([data.schema_version, data.pace_policy_version, data.evaluated_at], [1, 1, 1796212800]);
    assert.equal(data.accounts[0]!.windows[1]!.pace_state, 'burn', 'the 13% / 9 h Claude week is a burn priority on the wire');
    // An older service: unavailable pace, which makes the display fall back to today's forecast.
    reply = { version: 1, error: 'unsupported_method' };
    const older = await client.read('quota.pace');
    assert.equal(older.outcome, 'incompatible');
    assert.equal(older.error?.code, 'quota_unsupported_method');
    assert.equal(older.data, null);
    // A changed schema or policy is unavailable pace too, never capacity; a result of the wrong shape is invalid.
    for (const changed of [{ pace_policy_version: 3 }, { schema_version: 2 }]) {
      reply = { version: 1, result: { ...pace.result, ...changed } };
      const read2 = await client.read('quota.pace');
      assert.equal(read2.outcome, 'incompatible');
      assert.equal(read2.error?.code, 'quota_pace_schema', JSON.stringify(changed));
      assert.equal(read2.data, null);
    }
    reply = { version: 1, result: { ...pace.result, accounts: {} } };
    const shaped = await client.read('quota.pace');
    assert.equal(shaped.outcome, 'invalid');
    assert.equal(shaped.error?.code, 'quota_pace_shape');
    assert.equal(shaped.data, null);
    reply = snapshot;
    assert.equal((await client.read('quota.pace')).error?.code, 'quota_pace_schema', 'the snapshot schema is never pace');
    // The read is closed: a renderer can never choose the producer method, and the scope keeps its shape.
    reply = pace;
    assert.equal((await client.read('quota.pace', { method: 'snapshot' })).error?.code, 'authority_denied');
    assert.equal((await client.read('quota.pace', { accounts: 'account' })).error?.code, 'quota_params');
    assert.deepEqual(requests.at(-1), { version: 1, method: 'pace_snapshot', accounts: [] }, 'a rejected read never reaches the socket');
    // The snapshot keeps its own method and schema beside the pace view.
    assert.equal((await client.read('quota.snapshot')).outcome, 'ok');
    assert.deepEqual(requests.at(-1), { version: 1, method: 'snapshot', accounts: [] });
  } finally {
    if (previous === undefined) delete process.env.AGENT_HUB_CONFIG; else process.env.AGENT_HUB_CONFIG = previous;
    await client.close(); server.close(); await rm(directory, { recursive: true, force: true });
  }
});
