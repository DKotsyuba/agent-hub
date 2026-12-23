/** Offline owner-protocol and locked-state checks for the Secrets view. */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleProvider } from '../../i18n';
import { domainSupport, sendSecret, secretDomains, secretGrants, validSecretValue } from '../secrets-client';
import { forgetSecretsTabToken, readSecretsTabToken, verifySecretsTabToken } from '../secrets-session';

Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { AuditHistory, LegacyTokenAccess, SecretDetail, SecretForm, Secrets, VaultStatusCheck, secretSubmission } = await import('../Secrets');
const { Dialog } = await import('../../components/ui/dialog');
const { VaultSetup } = await import('../SecretsVaultSetup');
const { UnusedPasskey } = await import('../SecretsVault');

/** Synthetic proof and valid wire metadata for mocked fetches only. */
const token = 'a'.repeat(64);
const row = { name: 'EXAMPLE', description: '', project: null, mode: 'trusted' as const, uids: [], expires_at: null, revision: 1 };

test('all owner operations use one same-origin no-store POST and separate proof', async context => {
  const calls: RequestInit[] = [];
  context.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/v1/secrets');
    calls.push(init);
    const { op } = JSON.parse(String(init.body));
    const data = op === 'list' ? [{ ...row, url: null, method: null }] : op === 'audit' ? [] : { name: row.name };
    return Response.json({ ok: true, data });
  });
  const signal = new AbortController().signal;
  assert.deepEqual(await sendSecret(token, { op: 'list' }, signal), [row]);
  assert.deepEqual(await sendSecret(token, { op: 'audit' }, signal), []);
  const { revision, ...metadata } = row;
  const create = { ...metadata, op: 'put', value: 'sample value' } as const;
  await sendSecret(token, create, signal);
  await sendSecret(token, { op: 'rotate', name: row.name, revision, value: 'new sample value' }, signal);
  await sendSecret(token, { op: 'grant', name: row.name, revision, uids: [1004] }, signal);
  await sendSecret(token, { op: 'revoke', name: row.name, revision }, signal);
  assert.equal(calls.length, 6);
  for (const call of calls) {
    assert.equal(call.method, 'POST');
    assert.equal(call.cache, 'no-store');
    assert.equal(call.mode, 'same-origin');
    assert.equal(call.credentials, 'same-origin');
    assert.equal(call.redirect, 'error');
    assert.equal(call.referrerPolicy, 'strict-origin');
    const headers = new Headers(call.headers);
    assert.equal(headers.get('X-Secrets-Token'), token);
    assert.equal(headers.get('Content-Type'), 'application/json');
    assert.equal(headers.has('Origin'), false);
    assert.ok(!String(call.body).includes(token));
  }
  assert.deepEqual(JSON.parse(String(calls[2].body)), create);
  assert.deepEqual(JSON.parse(String(calls[4].body)), { op: 'grant', name: row.name, revision, uids: [1004] });
});

test('missing proof and agent-only operations never fetch', async context => {
  const fetch = context.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network call'); });
  const signal = new AbortController().signal;
  await assert.rejects(sendSecret('', { op: 'list' }, signal), { message: 'unauthorized' });
  await assert.rejects(sendSecret(token, { op: 'env' } as never, signal), { message: 'invalid_request' });
  await assert.rejects(sendSecret(token, { op: 'request' } as never, signal), { message: 'invalid_request' });
  assert.equal(fetch.mock.callCount(), 0);
});

test('fixed error codes and malformed replies never echo response text or retry', async context => {
  const replies: Array<Response | Error> = [
    new Response('private response', { status: 401 }),
    new Response('private response', { status: 403 }),
    Response.json({ ok: false, error: 'conflict' }, { status: 409 }),
    new Response('private response', { status: 503 }),
    Response.json({ ok: true, data: [{ ...row, value: 'private response' }] }),
    Response.json({ ok: true, data: [{ ...row, revision: Number.MAX_SAFE_INTEGER + 1 }] }),
    new Error('private response'),
  ];
  const fetch = context.mock.method(globalThis, 'fetch', async () => {
    const reply = replies.shift();
    if (reply instanceof Response) return reply;
    throw reply;
  });
  const signal = new AbortController().signal;
  for (const code of ['unauthorized', 'forbidden', 'conflict', 'unavailable', 'invalid_reply', 'invalid_reply', 'offline']) {
    await assert.rejects(sendSecret(token, { op: 'list' }, signal), { message: code });
  }
  assert.equal(fetch.mock.callCount(), 7);
});

/** Replaces tab storage for one test without accessing a browser profile. */
function mockTabStorage(context: TestContext, getStorage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    value: { get sessionStorage() { return getStorage(); } }, configurable: true,
  });
  context.after(() => {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  });
}

/** Exposes the stored entries so tests can assert the full persistence boundary. */
function memoryTabStorage(context: TestContext) {
  const entries = new Map<string, string>();
  mockTabStorage(context, () => ({
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => { entries.set(key, value); },
    removeItem: key => { entries.delete(key); },
  }));
  return entries;
}

test('only a verified token survives repeat Secrets visits until Lock forgets it', async context => {
  const entries = memoryTabStorage(context);
  let release!: (response: Response) => void;
  const initialReply = new Promise<Response>(resolve => { release = resolve; });
  let requests = 0;
  const fetch = context.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    assert.deepEqual(JSON.parse(String(init.body)), { op: 'list' });
    assert.equal(new Headers(init.headers).get('X-Secrets-Token'), token);
    return ++requests === 1 ? initialReply : Response.json({ ok: true, data: [row] });
  });
  const firstVisit = new AbortController();
  const unlock = verifySecretsTabToken(token, firstVisit.signal);
  assert.equal(entries.size, 0);
  release(Response.json({ ok: true, data: [row] }));
  assert.deepEqual(await unlock, [row]);
  assert.deepEqual([...entries.values()], [token]);
  firstVisit.abort();

  for (let visit = 0; visit < 2; visit += 1) {
    const restored = readSecretsTabToken();
    assert.equal(restored, token);
    const controller = new AbortController();
    assert.deepEqual(await verifySecretsTabToken(restored, controller.signal), [row]);
    controller.abort();
  }
  forgetSecretsTabToken();
  assert.equal(readSecretsTabToken(), null);
  assert.equal(entries.size, 0);
  assert.equal(fetch.mock.callCount(), 3);
});

test('malformed cache and rejected token are never retained', async context => {
  const entries = memoryTabStorage(context);
  const fetch = context.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 401 }));
  for (const malformed of ['', token.toUpperCase(), token + '\n']) {
    entries.set('agent-hub-secrets-token', malformed);
    assert.equal(readSecretsTabToken(), null);
    assert.equal(entries.size, 0);
  }
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(verifySecretsTabToken(token, new AbortController().signal), { message: 'unauthorized' });
  assert.equal(entries.size, 0);
});

test('storage denial allows manual verification without remembering the token', async context => {
  mockTabStorage(context, () => { throw new DOMException('Storage denied', 'SecurityError'); });
  context.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true, data: [row] }));
  assert.equal(readSecretsTabToken(), null);
  assert.deepEqual(await verifySecretsTabToken(token, new AbortController().signal), [row]);
  assert.doesNotThrow(forgetSecretsTabToken);
});

test('transient failure preserves a cached token and an aborted check cannot put it back after Lock', async context => {
  const entries = memoryTabStorage(context);
  entries.set('agent-hub-secrets-token', token);
  let release!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { release = resolve; });
  let offline = true;
  context.mock.method(globalThis, 'fetch', async () => {
    if (offline) throw new Error('offline');
    return pending;
  });
  await assert.rejects(verifySecretsTabToken(token, new AbortController().signal), { message: 'offline' });
  assert.equal(readSecretsTabToken(), token);

  offline = false;
  const controller = new AbortController();
  const stale = verifySecretsTabToken(token, controller.signal);
  controller.abort();
  forgetSecretsTabToken();
  release(Response.json({ ok: true, data: [row] }));
  assert.equal(await stale, null);
  assert.equal(entries.size, 0);
});

test('grants are opt-in and accept only bounded numeric Unix UIDs', () => {
  assert.deepEqual(secretGrants(''), []);
  assert.deepEqual(secretGrants('1001, 2000 0', [1001, 1004]), [1001, 2000, 0, 1004]);
  for (const value of ['1e3', '-1', '4294967295', Array.from({ length: 65 }, (_, i) => String(i)).join(',')]) {
    assert.equal(secretGrants(value), null);
  }
});

test('trusted values allow Unicode and spaces within the byte limit', () => {
  for (const value of ['phrase with spaces', 'A'.repeat(8192), 'ф'.repeat(4096)]) {
    assert.equal(validSecretValue(value), true);
  }
  for (const value of ['', 'x\n', 'x\u0000', 'x\u007f', 'ф'.repeat(4097), 'A'.repeat(8193)]) {
    assert.equal(validSecretValue(value), false);
  }
});

test('legacy metadata is accepted without retaining endpoints and request audit rows are preserved', async context => {
  const legacy = { ...row, mode: 'protected' };
  const entry = { at: 1, uid: 1001, op: 'request', name: row.name, ok: true };
  context.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const { op } = JSON.parse(String(init.body));
    const data = op === 'list' ? [
      { ...legacy, url: 'https://service.example', method: 'GET' },
      { ...legacy, url: null, method: null },
      legacy,
    ] : [entry];
    return Response.json({ ok: true, data });
  });
  const signal = new AbortController().signal;
  assert.deepEqual(await sendSecret(token, { op: 'list' }, signal), [legacy, legacy, legacy]);
  assert.deepEqual(await sendSecret(token, { op: 'audit' }, signal), [entry]);
});

/** Renders the view for one locale without contacting Hub or touching browser storage. */
function renderLocalized(element: ReactElement, locale = 'en') {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: (key: string) => key === 'agent-hub-locale' ? locale : null }, configurable: true,
  });
  try { return renderToStaticMarkup(<LocaleProvider>{element}</LocaleProvider>); }
  finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
}

test('deep-link view checks mode before offering credentials and fixtures stay isolated', () => {
  const query = new URLSearchParams('name=EXAMPLE');
  /** Renders the initial route under a chosen preference without starting effects. */
  const render = (mode: 'live' | 'fixture', locale = 'en') =>
    renderLocalized(<Secrets mode={mode} query={query} back={() => {}} />, locale);
  const locked = render('live');
  assert.match(locked, /Check vault status/);
  assert.doesNotMatch(locked, /type="password"|EXAMPLE|Rotate value|Revoke secret/);
  assert.doesNotMatch(render('fixture'), /type="password"|Check vault status/);
  assert.match(render('live', 'ru'), /Проверить состояние хранилища/);
});

test('the legacy detail shows a localized disabled state and only offers revocation', () => {
  const detail = <SecretDetail item={{ ...row, mode: 'protected' }} busy={false} needsRefresh={false}
    refresh={() => {}} mutate={() => false} back={() => {}} />;
  const en = renderLocalized(detail);
  assert.match(en, /Legacy protected secret is disabled/);
  assert.match(en, /Revoke secret/);
  assert.doesNotMatch(en, /Rotate value|Edit UID grants|HTTPS endpoint/);
  assert.match(renderLocalized(detail, 'ru'), /Устаревший защищённый секрет отключён/);
});

test('a refused status check shows browser recovery and retry without credential controls', () => {
  const error = 'Vault status request was refused. Open Hub in your browser at the same private HTTPS address and try again.';
  const view = <VaultStatusCheck busy={false} error={error} retry={() => {}} />;
  const en = renderLocalized(view);
  assert.match(en, /role="alert">Vault status request was refused\. Open Hub in your browser at the same private HTTPS address and try again\.<\/p>/);
  assert.match(en, />Check vault status<\/button>/);
  assert.doesNotMatch(en, /Check vault status to continue|<input/);
  const ru = renderLocalized(view, 'ru');
  assert.match(ru, /role="alert">Запрос состояния отклонён\. Откройте Hub в браузере по тому же HTTPS-адресу и повторите проверку\.<\/p>/);
  assert.match(ru, />Проверить состояние хранилища<\/button>/);
  assert.doesNotMatch(ru, /чтобы продолжить|<input/);
});

test('fresh and legacy setup lead with the command and one-time code in English and Russian', () => {
  const setup = { busy: false, run: () => false, accept: async () => {}, unconfirmed: () => {}, recheck: () => {} };
  const fresh = renderLocalized(<VaultSetup {...setup} legacy={false} />);
  const secondary = <LegacyTokenAccess password={{ current: null }} busy={false} unlock={() => {}} />;
  const legacy = renderLocalized(<VaultSetup {...setup} legacy secondary={secondary} />);
  assert.match(fresh, /agent-secrets init.*Copy command.*One-time setup code.*XXXX-XXXX-XXXX-XXXX.*10 minutes.*Verify setup code/);
  assert.match(fresh, /After the service restarts, unlock the vault with your passkey or recovery code before agents can use secrets\./);
  assert.doesNotMatch(fresh, /hub\.token|Use legacy owner token/);
  assert.match(legacy, /access grants carry over.*10 minutes.*Verify setup code.*aria-expanded="false".*Use legacy owner token/);
  assert.doesNotMatch(legacy, /hub\.token|>Owner token</);
  const ru = renderLocalized(<VaultSetup {...setup} legacy secondary={secondary} />, 'ru');
  assert.match(ru, /После перезапуска службы разблокируйте хранилище ключом доступа или кодом восстановления/);
  assert.match(ru, /agent-secrets init.*Скопировать команду.*Одноразовый код настройки.*10 минут.*Войти по токену владельца/);
});

test('cleanup guidance identifies the unused credential by name', () => {
  const name = 'Agent Secrets · abcd1234';
  assert.equal(renderLocalized(<UnusedPasskey name="" />), '');
  assert.match(renderLocalized(<UnusedPasskey name={name} />), /unused passkey.*<strong>Agent Secrets · abcd1234<\/strong>/);
  assert.match(renderLocalized(<UnusedPasskey name={name} />, 'ru'), /неиспользуемый ключ.*<strong>Agent Secrets · abcd1234<\/strong>/);
});

/** A row as a producer with allowed domains returns it, plus the form fields a browser would submit. */
const scoped = { ...row, domains: ['api.example.com', '*.example.org'], body: false };
function formFields(values: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}

test('both producer shapes are read, and support is judged from the rows', async context => {
  let data: unknown;
  context.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true, data }));
  const signal = new AbortController().signal;
  data = [{ ...scoped, url: null, method: null }];
  const current = await sendSecret(token, { op: 'list' }, signal);
  assert.deepEqual(current, [scoped]);
  data = [row];
  const older = await sendSecret(token, { op: 'list' }, signal);
  assert.equal('domains' in older[0], false);
  assert.equal(domainSupport(current, false), true);
  assert.equal(domainSupport([{ ...scoped, domains: [] }], false), true);
  assert.equal(domainSupport(older, true), false);
  assert.equal(domainSupport([], false), false);
  assert.equal(domainSupport([], true), true);
  for (const bad of [{ ...row, domains: [] }, { ...row, body: false }, { ...scoped, domains: ['A.b'] }, { ...scoped, extra: 1 }]) {
    data = [bad];
    await assert.rejects(sendSecret(token, { op: 'list' }, signal), { message: 'invalid_reply' });
  }
  const use = { at: 1, uid: 1001, op: 'use', name: row.name, ok: false, domain: 'b.example', reason: 'body_not_allowed', count: 3 };
  data = [use];
  assert.deepEqual(await sendSecret(token, { op: 'audit' }, signal), [use]);
  for (const bad of [{ ...use, value: 'x' }, { ...use, domain: '*.example.com' }]) {
    data = [bad];
    await assert.rejects(sendSecret(token, { op: 'audit' }, signal), { message: 'invalid_reply' });
  }
  data = [{ ...use, value: 'x' }];
  await assert.rejects(sendSecret(token, { op: 'audit' }, signal), { message: 'invalid_reply' });
});

test('hosts follow the producer rules and each mistake is explained without rewriting it', () => {
  assert.deepEqual(secretDomains(' api.example.com\nws.example.com, 1.2.example '), { domains: ['api.example.com', 'ws.example.com', '1.2.example'] });
  assert.deepEqual(secretDomains(''), { domains: [] });
  assert.deepEqual(secretDomains('*.example.com api.example.com'), { domains: ['*.example.com', 'api.example.com'] });
  for (const [input, message, suggestion] of [
    ['https://api.example.com/v1?x=1', /without a scheme or path/, 'api.example.com'],
    ['api.example.com:443', /without a port/, 'api.example.com'],
    ['api.example.com/path', /without a path/, 'api.example.com'],
    ['API.example.com', /lowercase/, 'api.example.com'],
    ['api.example.com.', /final dot/, 'api.example.com'],
    ['*.com', /wildcard/, undefined],
    ['api*.example.com', /wildcard/, undefined],
    ['*.*.example.com', /wildcard/, undefined],
    ['https://*.example.com/', /without a scheme/, '*.example.com'],
    ['127.0.0.1', /IP addresses/, undefined],
    ['https://10.0.0.1/', /IP addresses/, undefined],
    ['[::1]', /IP addresses/, undefined],
    ['localhost', /at least one dot/, undefined],
    ['пример.рф', /punycode/, undefined],
    ['a_b.example', /not a valid host/, undefined],
    ['a.example a.example', /listed twice/, undefined],
  ] as const) {
    const result = secretDomains(input);
    assert.ok('problem' in result, input);
    assert.match(result.problem.message, message, input);
    assert.equal(result.problem.suggestion, suggestion, input);
  }
  const hosts = (length: number) => Array.from({ length }, (_, i) => `h${i}.example`).join(' ');
  assert.ok('domains' in secretDomains(hosts(32)));
  assert.ok('problem' in secretDomains(hosts(33)));
});

test('form submission builds the domain operation and adds create fields only when given', () => {
  assert.deepEqual(secretSubmission('domains', scoped, formFields({ domains: 'a.example\nb.example', body: 'on' }), ''),
    { request: { op: 'domains', name: row.name, revision: 1, domains: ['a.example', 'b.example'], body: true } });
  assert.deepEqual(secretSubmission('domains', scoped, formFields({ domains: '' }), ''),
    { request: { op: 'domains', name: row.name, revision: 1, domains: [], body: false } });
  const rejected = secretSubmission('domains', scoped, formFields({ domains: 'https://a.example/x' }), '');
  assert.ok(rejected && 'problem' in rejected && rejected.problem.field === 'domains');
  const create = { name: 'NEW', description: '', project: '', uids: '' };
  const plain = secretSubmission('put', undefined, formFields(create), 'fake');
  assert.ok(plain && 'request' in plain && !('domains' in plain.request) && !('body' in plain.request));
  const full = secretSubmission('put', undefined, formFields({ ...create, domains: 'a.example', body: 'on' }), 'fake');
  assert.ok(full && 'request' in full && full.request.op === 'put');
  assert.deepEqual([full.request.domains, full.request.body], [['a.example'], true]);
});

test('domain controls appear only for a producer that supports them', () => {
  const detail = (item: typeof row | typeof scoped, locale = 'en') => renderLocalized(
    <SecretDetail item={item} busy={false} needsRefresh={false} refresh={() => {}} mutate={() => false} back={() => {}} />, locale);
  assert.doesNotMatch(detail(row), /domain/i);
  assert.match(detail(scoped), /Allowed domains.*api\.example\.com.*Not allowed.*Edit domains/);
  assert.doesNotMatch(detail(scoped), /cannot be used/);
  assert.match(detail({ ...scoped, domains: [] }), /This key cannot be used until you add a domain\./);
  assert.match(detail({ ...scoped, domains: [] }, 'ru'), /Ключом нельзя пользоваться, пока не добавлен домен\./);
  const form = (action: 'put' | 'domains', domains: boolean) => renderLocalized(
    <Dialog><SecretForm action={action} item={action === 'domains' ? scoped : undefined} domains={domains} onSubmit={() => {}} /></Dialog>);
  assert.doesNotMatch(form('put', false), /name="domains"|name="body"/);
  assert.match(form('put', true), /name="domains".*role="switch"/);
  assert.match(form('put', true), /a process never receives the value/);
  assert.doesNotMatch(form('put', true), /checked=""/);
  assert.match(form('domains', true), />api\.example\.com\n\*\.example\.org<\/textarea>/);
});

test('audit history shows the domain, repeat count and a readable refusal', () => {
  const rows = [{ at: 1, uid: 1001, op: 'use', name: row.name, ok: false, domain: 'b.example', reason: 'domain_not_allowed', count: 4 },
    { at: 1, uid: 1001, op: 'domains', name: row.name, ok: false, reason: 'new_code' }];
  const en = renderLocalized(<AuditHistory rows={rows} />);
  assert.match(en, /Use<\/strong>.*b\.example.*Repeats.*4.*The domain is not allowed for this key\./);
  assert.match(en, /Domains<\/strong>.*Unrecognized reason\./);
  assert.doesNotMatch(en, /new_code|domain_not_allowed/);
  assert.match(renderLocalized(<AuditHistory rows={rows} />, 'ru'), /Домен не разрешён для этого ключа\./);
});
