/** Offline wire contract and native WebAuthn option checks for vault lifecycle operations. */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { confirmVaultPasskey, createVaultPasskey, readVaultPasskey } from '../secrets-passkey';
import { revalidateSecretsTab } from '../secrets-session';
import { normalizePairingCode, sendVault, type VaultChange } from '../secrets-vault-client';
import { VaultSetupAttempt } from '../secrets-vault-setup';

const token = 'a'.repeat(64);
const key = 'b'.repeat(64);
const recovery = 'c'.repeat(64);
const id = 'd'.repeat(64);
const pairingCode = '0a1b2c3d4e5f6789';
const ticket = 'e'.repeat(64);

test('vault operations use exact same-origin bodies and omit proof for public operations', async context => {
  const calls: RequestInit[] = [];
  context.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/v1/secrets');
    calls.push(init);
    const { op } = JSON.parse(String(init.body));
    const data = op === 'vault_status' ? { mode: 'legacy', locked: false }
      : op === 'vault_activate' || op === 'vault_unlock' ? { session: token }
      : op === 'vault_keys' ? { ids: [id] } : { done: true };
    return Response.json({ ok: true, data });
  });
  const signal = new AbortController().signal;
  assert.deepEqual(await sendVault({ op: 'vault_status' }, signal), { mode: 'legacy', locked: false });
  assert.deepEqual(await sendVault({ op: 'vault_unlock', key }, signal), { session: token });
  assert.deepEqual(await sendVault({ op: 'vault_activate', id, key, recovery }, signal, token), { session: token });
  assert.deepEqual(await sendVault({ op: 'vault_keys' }, signal, token), { ids: [id] });
  const changes: VaultChange[] = [
    { op: 'vault_add', id, key }, { op: 'vault_remove', id }, { op: 'vault_recovery', recovery },
    { op: 'vault_logout' }, { op: 'vault_lock' },
  ];
  for (const change of changes) assert.deepEqual(await sendVault(change, signal, token), { done: true });
  assert.deepEqual(calls.map(call => JSON.parse(String(call.body))), [
    { op: 'vault_status' }, { op: 'vault_unlock', key }, { op: 'vault_activate', id, key, recovery },
    { op: 'vault_keys' }, ...changes,
  ]);
  for (const [index, call] of calls.entries()) {
    assert.equal(call.method, 'POST');
    assert.equal(call.mode, 'same-origin');
    assert.equal(call.credentials, 'same-origin');
    assert.equal(call.cache, 'no-store');
    assert.equal(call.redirect, 'error');
    assert.equal(call.referrerPolicy, 'strict-origin');
    const headers = new Headers(call.headers);
    assert.equal(headers.get('Content-Type'), 'application/json');
    assert.equal(headers.has('Origin'), false);
    assert.equal(headers.get('X-Secrets-Token'), index < 2 ? null : token);
  }
});

test('vault rejects unsafe fields and unsuccessful or malformed responses without retrying', async context => {
  const replies: Response[] = [
    Response.json({ ok: true, data: { mode: 'legacy', locked: false, ids: [id] } }),
    Response.json({ ok: true, data: { session: token + '\n' } }),
    Response.json({ ok: true, data: { ids: [id, id] } }),
    Response.json({ ok: true, data: { ids: [] } }),
    Response.json({ ok: true, data: { done: false } }),
    new Response('private response', { status: 403 }),
    new Response('private response', { status: 403 }),
  ];
  const fetch = context.mock.method(globalThis, 'fetch', async () => replies.shift());
  const signal = new AbortController().signal;
  await assert.rejects(sendVault({ op: 'vault_activate', id, key, recovery: key }, signal, token), { message: 'invalid_request' });
  await assert.rejects(sendVault({ op: 'vault_unlock', key: '0'.repeat(64) }, signal), { message: 'invalid_request' });
  await assert.rejects(sendVault({ op: 'vault_add', id, key }, signal, ''), { message: 'unauthorized' });
  await assert.rejects(sendVault({ op: 'vault_lock', extra: true } as VaultChange, signal, token), { message: 'invalid_request' });
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(sendVault({ op: 'vault_status' }, signal), { message: 'invalid_reply' });
  await assert.rejects(sendVault({ op: 'vault_unlock', key }, signal), { message: 'invalid_reply' });
  await assert.rejects(sendVault({ op: 'vault_keys' }, signal, token), { message: 'invalid_reply' });
  await assert.rejects(sendVault({ op: 'vault_keys' }, signal, token), { message: 'invalid_reply' });
  await assert.rejects(sendVault({ op: 'vault_lock' }, signal, token), { message: 'invalid_reply' });
  await assert.rejects(sendVault({ op: 'vault_unlock', key }, signal), { message: 'forbidden' });
  await assert.rejects(sendVault({ op: 'vault_status' }, signal), { message: 'forbidden' });
  assert.equal(fetch.mock.callCount(), 7);
});

test('one-time setup uses the canonical code without a header and the ticket only for setup', async context => {
  const calls: RequestInit[] = [];
  const replies = [{ mode: 'uninitialized', locked: true }, { ticket, expires_in: 900 }, { session: token }];
  context.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/v1/secrets');
    calls.push(init);
    return Response.json({ ok: true, data: replies.shift() });
  });
  const signal = new AbortController().signal;
  const code = normalizePairingCode(' 0A1B-2c3d\n4E5F - 6789 ');
  assert.equal(code, pairingCode);
  assert.deepEqual(await sendVault({ op: 'vault_status' }, signal), { mode: 'uninitialized', locked: true });
  const pair = await sendVault({ op: 'vault_pair', code: pairingCode }, signal);
  assert.deepEqual(pair, { ticket, expires_in: 900 });
  assert.deepEqual(await sendVault({ op: 'vault_setup', id, key, recovery }, signal, pair.ticket), { session: token });
  assert.deepEqual(calls.map(call => JSON.parse(String(call.body))), [
    { op: 'vault_status' }, { op: 'vault_pair', code: pairingCode }, { op: 'vault_setup', id, key, recovery },
  ]);
  assert.deepEqual(calls.map(call => new Headers(call.headers).get('X-Secrets-Token')), [null, null, ticket]);
  assert.ok(calls.every(call => call.method === 'POST' && call.mode === 'same-origin'
    && call.cache === 'no-store' && call.referrerPolicy === 'strict-origin'));
});

test('invalid, refused, or ambiguous pairing and setup cannot produce proof or cause a retry', async context => {
  for (const value of ['', '0a1b_2c3d_4e5f_6789', '0a1b-2c3d-4e5f-678g', `${pairingCode}0`]) {
    assert.equal(normalizePairingCode(value), null);
  }
  const replies = [
    Response.json({ ok: true, data: { ticket, expires_in: 901 } }),
    Response.json({ ok: true, data: { ticket: ticket.toUpperCase(), expires_in: 900 } }),
    Response.json({ ok: true, data: { ticket, expires_in: 900, code: pairingCode } }),
    new Response(null, { status: 403 }),
    new Response(null, { status: 403 }),
    Response.json({ ok: true, data: { session: token, ticket } }),
  ];
  const fetch = context.mock.method(globalThis, 'fetch', async () => replies.shift());
  const signal = new AbortController().signal;
  const setup = { op: 'vault_setup', id, key, recovery } as const;
  const pair = { op: 'vault_pair', code: pairingCode } as const;
  await assert.rejects(sendVault({ op: 'vault_pair', code: `${pairingCode}\n` }, signal), { message: 'invalid_request' });
  await assert.rejects(sendVault(setup, signal, 'missing'), { message: 'unauthorized' });
  const nested = { ...setup, ticket };
  await assert.rejects(sendVault(nested, signal, ticket), { message: 'invalid_request' });
  assert.equal(fetch.mock.callCount(), 0);
  for (let i = 0; i < 3; i += 1) await assert.rejects(sendVault(pair, signal), { message: 'invalid_reply' });
  await assert.rejects(sendVault(pair, signal), { message: 'forbidden' });
  await assert.rejects(sendVault(setup, signal, ticket), { message: 'forbidden' });
  await assert.rejects(sendVault(setup, signal, ticket), { message: 'invalid_reply' });
  assert.equal(fetch.mock.callCount(), 6);
});

/** Temporarily exposes native API stand-ins without using an authenticator or contacting Hub. */
function mockAuthenticator(context: TestContext, get: (options: CredentialRequestOptions) => unknown) {
  const creates: CredentialCreationOptions[] = [];
  /** Public credential with synthetic ID and per-call extension bytes. */
  class TestCredential {
    constructor(readonly rawId = Uint8Array.of(1, 2, 3).buffer, readonly prf: ArrayBuffer | undefined = undefined) {}
    getClientExtensionResults() { return this.prf ? { prf: { results: { first: this.prf } } } : {}; }
  }
  for (const [name, value] of Object.entries({
    isSecureContext: true,
    PublicKeyCredential: TestCredential,
    navigator: { credentials: {
      create: async (options: CredentialCreationOptions) => { creates.push(options); return new TestCredential(); },
      get: async (options: CredentialRequestOptions) => get(options),
    } },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    context.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  return { creates, TestCredential };
}

test('PRF v1 uses discoverable verified credentials, independent challenges and the fixed derivation vector', async context => {
  const reads: CredentialRequestOptions[] = [];
  const { creates, TestCredential } = mockAuthenticator(context, options => {
    reads.push(options);
    return new TestCredential(undefined, new Uint8Array(32).fill(42).buffer);
  });
  const signal = new AbortController().signal;
  const { rawId, name } = await createVaultPasskey(signal);
  const another = await createVaultPasskey(signal);
  assert.notDeepEqual(creates[0].publicKey?.user.id, creates[1].publicKey?.user.id);
  assert.notEqual(name, another.name);
  assert.match(name, /^Agent Secrets · [a-f0-9]{8}$/);
  assert.equal(creates[0].publicKey?.user.displayName, name);
  for (const creation of creates) {
    assert.equal(creation.signal, signal);
    assert.deepEqual(creation.publicKey?.authenticatorSelection, {
      residentKey: 'required', requireResidentKey: true, userVerification: 'required',
    });
    assert.equal(creation.publicKey?.rp.id, undefined);
  }
  const enrolled = await readVaultPasskey(signal, rawId);
  assert.deepEqual(enrolled, {
    id: '039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81',
    key: '196171400bb665eb6b98f575246b89abde9deeb2a0df9f79f03f2c2e92606419',
  });
  assert.deepEqual(await confirmVaultPasskey(signal, enrolled), enrolled);
  assert.deepEqual(await readVaultPasskey(signal), enrolled);
  assert.deepEqual(reads[0].publicKey?.allowCredentials, [{ type: 'public-key', id: rawId }]);
  assert.equal(reads[1].publicKey?.allowCredentials, undefined);
  assert.equal(reads[2].publicKey?.allowCredentials, undefined);
  for (const read of reads) {
    assert.equal(read.signal, signal);
    assert.equal(read.publicKey?.userVerification, 'required');
    assert.equal(read.publicKey?.rpId, undefined);
    assert.equal(new TextDecoder().decode(read.publicKey?.extensions?.prf?.eval?.first), 'agent-hub:agent-secrets:vault-prf:v1');
  }
  const challenges = [...creates, ...reads].map(options => {
    assert.ok(options.publicKey?.challenge instanceof Uint8Array);
    assert.equal(options.publicKey.challenge.byteLength, 32);
    return Buffer.from(options.publicKey.challenge).toString('hex');
  });
  assert.equal(new Set(challenges).size, 5);
});

test('PRF reads reject missing and short outputs, foreign IDs and aborted prompts', async context => {
  const controller = new AbortController();
  let attempt = 0;
  const { TestCredential } = mockAuthenticator(context, () => {
    attempt += 1;
    if (attempt === 1) return new TestCredential();
    if (attempt === 2) return new TestCredential(undefined, new ArrayBuffer(31));
    if (attempt === 3) return new TestCredential(Uint8Array.of(9).buffer, new ArrayBuffer(32));
    controller.abort();
    return new TestCredential(undefined, new ArrayBuffer(32));
  });
  const { rawId } = await createVaultPasskey(controller.signal);
  for (let i = 0; i < 3; i += 1) {
    await assert.rejects(readVaultPasskey(controller.signal, rawId), { message: 'passkey_prf' });
  }
  await assert.rejects(readVaultPasskey(controller.signal, rawId), { name: 'AbortError' });
  await assert.rejects(readVaultPasskey(controller.signal, rawId), { name: 'AbortError' });
  assert.equal(attempt, 4);
});

test('discoverable verification rejects a different selection or PRF result before activation', async context => {
  let attempt = 0;
  const { TestCredential } = mockAuthenticator(context, options => {
    attempt += 1;
    if (attempt > 1) assert.equal(options.publicKey?.allowCredentials, undefined);
    const rawId = attempt === 2 ? Uint8Array.of(9).buffer : undefined;
    const prf = new Uint8Array(32).fill(attempt === 3 ? 43 : 42).buffer;
    return new TestCredential(rawId, prf);
  });
  const signal = new AbortController().signal;
  const { rawId } = await createVaultPasskey(signal);
  const first = await readVaultPasskey(signal, rawId);
  await assert.rejects(confirmVaultPasskey(signal, first), { message: 'passkey_selection' });
  await assert.rejects(confirmVaultPasskey(signal, first), { message: 'passkey_prf' });
  assert.equal(attempt, 3);
});

test('visible-tab revalidation is read-only and distinguishes current, locked and expired access', async context => {
  const calls: string[] = [];
  let locked = false;
  let expired = false;
  context.mock.method(globalThis, 'fetch', async (_path: string, init: RequestInit) => {
    const { op } = JSON.parse(String(init.body));
    calls.push(op);
    if (op === 'vault_status') {
      assert.equal(new Headers(init.headers).get('X-Secrets-Token'), null);
      return Response.json({ ok: true, data: { mode: 'passkey', locked } });
    }
    assert.equal(op, 'list');
    assert.equal(new Headers(init.headers).get('X-Secrets-Token'), token);
    return expired ? new Response(null, { status: 403 }) : Response.json({ ok: true, data: [] });
  });
  const signal = new AbortController().signal;
  assert.equal(await revalidateSecretsTab('passkey', token, signal), 'valid');
  expired = true;
  assert.equal(await revalidateSecretsTab('passkey', token, signal), 'expired');
  locked = true;
  assert.deepEqual(await revalidateSecretsTab('passkey', token, signal), { mode: 'passkey', locked: true });
  assert.deepEqual(calls, ['vault_status', 'list', 'vault_status', 'list', 'vault_status']);
});

test('a late visibility read cannot proceed after a user action or page exit cancels it', async context => {
  let release!: () => void;
  const fetch = context.mock.method(globalThis, 'fetch', async () => {
    await new Promise<void>(resolve => { release = resolve; });
    return Response.json({ ok: true, data: { mode: 'passkey', locked: false } });
  });
  const controller = new AbortController();
  const result = revalidateSecretsTab('passkey', token, controller.signal);
  controller.abort();
  release();
  await assert.rejects(result, { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 1);
});

test('dismissing a pending discoverable prompt cannot finish enrollment with a late credential', async context => {
  let reply!: (credential: unknown) => void;
  const { TestCredential } = mockAuthenticator(context, () => new Promise(resolve => { reply = resolve; }));
  const controller = new AbortController();
  const verification = confirmVaultPasskey(controller.signal, { id, key });
  controller.abort();
  reply(new TestCredential(undefined, new Uint8Array(32).fill(42).buffer));
  await assert.rejects(verification, { name: 'AbortError' });
});

test('expiry aborts pending pre-submit verification and leaves a sent setup in flight', async context => {
  let reply!: (credential: unknown) => void;
  const { TestCredential } = mockAuthenticator(context, () => new Promise(resolve => { reply = resolve; }));
  const waiting = new VaultSetupAttempt(ticket, 1000);
  const verification = confirmVaultPasskey(waiting.signal, { id, key });
  assert.equal(waiting.takeTicket(1000), null);
  waiting.abandon();
  assert.equal(waiting.signal.aborted, true);
  assert.equal(waiting.takeTicket(999), null);
  reply(new TestCredential(undefined, new Uint8Array(32).fill(42).buffer));
  await assert.rejects(verification, { name: 'AbortError' });

  const sent = new VaultSetupAttempt(ticket, 1000);
  assert.equal(sent.takeTicket(999), ticket);
  sent.abandon();
  assert.equal(sent.signal.aborted, false);
  assert.equal(sent.takeTicket(999), null);
});
