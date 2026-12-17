/** Owner-only Agent Secrets screen with a verified browser tab session. */
import { cloneElement, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { ArrowLeft, ChevronRight, History, KeyRound, Lock, Plus, RefreshCw } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '../components/ui/dialog';
import { Link, useWebText } from './ui';
import {
  type SecretAudit, type SecretError, type SecretMetadata, type SecretMutation, SecretsError,
  ownerToken, secretName, sendSecret, secretGrants, validSecretValue, validSecretDestination,
} from './secrets-client';
import { forgetSecretsTabToken, readSecretsTabToken, verifySecretsTabToken } from './secrets-session';
import './secrets.css';

/** Maps fixed error codes to owner-facing instructions. */
const errors: Record<SecretError, string> = {
  unauthorized: 'Hub rejected the owner token.',
  forbidden: 'Agent Secrets denied this operation.',
  invalid_request: 'Agent Secrets rejected the submitted fields.',
  not_found: 'The secret no longer exists. Refresh the list.',
  conflict: 'The name already exists or the secret changed. Refresh the list.',
  expired: 'The secret has expired.',
  upstream: 'The upstream service failed.',
  unavailable: 'Agent Secrets is unavailable or has not been configured.',
  offline: 'Hub is offline or did not respond in time.',
  invalid_reply: 'Hub returned an unexpected response.',
};

/** Localized operation names. Other producer strings stay out of the audit table. */
const auditOps: ReadonlyMap<string, string> = new Map([
  ['list', 'List'], ['audit', 'Audit'], ['put', 'Create'], ['rotate', 'Rotate'], ['grant', 'Grant'],
  ['revoke', 'Revoke'], ['request', 'Request'], ['env', 'Export to CLI'],
]);

/** Dobi UID shortcuts are explicit additions to the manually entered grants. */
const knownGrants = [[1001, 'Codex'], [1002, 'Claude Code'], [1003, 'Agent Run'], [1004, 'OpenCode']] as const;

/** Shared attributes for credentials and value entry. */
const passwordProps = { type: 'password', autoComplete: 'off', spellCheck: false, autoCorrect: 'off', autoCapitalize: 'none' } as const;

/** Reads and immediately blanks an uncontrolled password input. */
function takePassword(input: HTMLInputElement | null): string {
  const value = input?.value ?? '';
  if (input) input.value = '';
  return value;
}

/** Visible form caption and optional native, associated hint. */
function Field({ title, children, hint }: { title: string; children: ReactElement<{ 'aria-describedby'?: string }>; hint?: string }) {
  const hintId = useId();
  return <div className="secrets-field">
    <label className="secrets-field"><span>{title}</span>{hint ? cloneElement(children, { 'aria-describedby': hintId }) : children}</label>
    {hint && <small id={hintId} className="web-muted">{hint}</small>}
  </div>;
}

/** Writes manual and opt-in grant fields without treating project metadata as authorization. */
function GrantFields({ initial }: { initial: readonly number[] }) {
  const { label } = useWebText();
  return <fieldset className="secrets-form">
    <legend>{label('Unix UID grants')}</legend>
    <p className="secrets-note">{label('A Unix UID grants access across all projects that share it. The project field is for organization only.')}</p>
    <Field title={label('Numeric UIDs')} hint={label('Separate UIDs with commas or spaces. Leave empty for owner-only access.')}>
      <Input name="uids" defaultValue={initial.join(', ')} autoComplete="off" spellCheck={false} />
    </Field>
    <fieldset className="secrets-uids">
      <legend>{label('Known UIDs on Dobi')}</legend>
      {knownGrants.map(([uid, name]) => <label key={uid}><input type="checkbox" name="known_uid" value={uid} /> {name} · {uid}</label>)}
    </fieldset>
  </fieldset>;
}

/** Form for a single explicitly confirmed mutation. */
function SecretForm({ action, item, onSubmit }: {
  action: SecretMutation['op'];
  item?: SecretMetadata;
  onSubmit: (request: SecretMutation) => void;
}) {
  const { label } = useWebText();
  const [mode, setMode] = useState<SecretMetadata['mode']>('protected');
  const [error, setError] = useState('');
  const password = useRef<HTMLInputElement>(null);
  const title = action === 'put' ? 'Create secret' : action === 'rotate' ? 'Rotate value' : action === 'grant' ? 'Save grants' : 'Revoke secret';

  /** Validates one submit and hands off a request at most once. */
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = takePassword(password.current);
    const fields = new FormData(event.currentTarget);
    const grants = secretGrants(String(fields.get('uids') ?? ''), fields.getAll('known_uid').map(Number));
    const valueMode = action === 'rotate' ? item?.mode ?? mode : mode;
    if ((action === 'put' || action === 'rotate') && !validSecretValue(value, valueMode)) {
      setError(valueMode === 'protected' ? 'Enter up to 8192 printable ASCII characters without spaces.'
        : 'Enter a value of up to 8192 UTF-8 bytes without control characters.');
      password.current?.focus();
      return;
    }
    if ((action === 'put' || action === 'grant') && grants === null) {
      setError('Enter up to 64 valid numeric Unix UIDs.');
      event.currentTarget.querySelector<HTMLInputElement>('[name=uids]')?.focus();
      return;
    }
    if (action === 'put' && grants !== null) {
      const url = mode === 'protected' ? String(fields.get('url')) : null;
      const expiry = String(fields.get('expiry') ?? '');
      const expiresAt = expiry ? Math.floor(new Date(expiry).getTime() / 1000) : null;
      if (url !== null && !validSecretDestination(url)) {
        setError('Enter a public DNS HTTPS URL with the default port and no credentials, query, or fragment.');
        event.currentTarget.querySelector<HTMLInputElement>('[name=url]')?.focus();
        return;
      }
      if (expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() / 1000)) {
        setError('Enter a valid future expiry date.');
        event.currentTarget.querySelector<HTMLInputElement>('[name=expiry]')?.focus();
        return;
      }
      onSubmit({ op: action, name: String(fields.get('name')), value, mode, url,
        method: mode === 'protected' ? fields.get('method') === 'GET' ? 'GET' : 'POST' : null,
        description: String(fields.get('description')), project: String(fields.get('project')) || null, uids: grants,
        expires_at: expiresAt });
    } else if (item) {
      const target = { name: item.name, revision: item.revision };
      if (action === 'rotate') onSubmit({ op: action, ...target, value });
      if (action === 'grant' && grants !== null) onSubmit({ op: action, ...target, uids: grants });
      if (action === 'revoke') onSubmit({ op: action, ...target });
    }
  }

  return <form className="secrets-form" autoComplete="off" onSubmit={submit}>
    {action === 'put' && <>
      <Field title={label('Secret name')} hint={label('Use 1–64 uppercase Latin letters, digits or underscores. Start with a letter.')}>
        <Input name="name" required maxLength={64} pattern={secretName.source} spellCheck={false} />
      </Field>
      <Field title={label('Description')}><Input name="description" maxLength={512} /></Field>
      <Field title={label('Project slug (optional)')} hint={label('Use Latin letters, digits, hyphens, underscores or dots.')}>
        <Input name="project" maxLength={64} pattern={'[A-Za-z0-9_.\\-]{1,64}'} spellCheck={false} />
      </Field>
      <Field title={label('Mode')}>
        <select value={mode} onChange={event => setMode(event.currentTarget.value === 'trusted' ? 'trusted' : 'protected')}>
          <option value="protected">{label('Protected')}</option><option value="trusted">{label('Trusted')}</option>
        </select>
      </Field>
      <p className="secrets-note">{label(mode === 'protected' ? 'Protected mode sends the secret to the exact HTTPS endpoint you specify.'
        : 'Trusted mode gives approved Unix users the raw value through a trusted CLI runner. Grant access only to users you trust with the secret.')}</p>
      {mode === 'protected' && <div className="secrets-form-pair">
        <Field title={label('HTTPS endpoint')} hint={label('Use a public DNS hostname with HTTPS.')}>
          <Input name="url" type="url" required maxLength={2048} spellCheck={false} />
        </Field>
        <Field title={label('HTTP method')}><select name="method"><option>POST</option><option>GET</option></select></Field>
      </div>}
      <Field title={label('Expires (local time, optional)')}><Input name="expiry" type="datetime-local" /></Field>
    </>}
    {action === 'grant' && item?.mode === 'trusted' && <p className="secrets-note">
      {label('Trusted mode gives approved Unix users the raw value through a trusted CLI runner. Grant access only to users you trust with the secret.')}
    </p>}
    {(action === 'put' || action === 'grant') && <GrantFields initial={item?.uids ?? []} />}
    {(action === 'put' || action === 'rotate') && <Field title={label(action === 'put' ? 'Secret value' : 'New secret value')}>
      <Input ref={password} {...passwordProps} maxLength={8192} />
    </Field>}
    {error && <p className="web-warning" role="alert">{label(error)}</p>}
    <div className="secrets-actions">
      <DialogClose asChild><Button type="button" variant="outline">{label('Cancel')}</Button></DialogClose>
      <Button type="submit" variant={action === 'revoke' ? 'destructive' : 'default'}>{label(title)}</Button>
    </div>
  </form>;
}

/** Confines password inputs to a mounted dialog and closes it as soon as a submit is accepted. */
function SecretAction({ action, item, disabled, mutate }: {
  action: SecretMutation['op']; item?: SecretMetadata; disabled: boolean; mutate: (request: SecretMutation) => boolean;
}) {
  const { label } = useWebText();
  const [open, setOpen] = useState(false);
  const titles = { put: 'Create secret', rotate: 'Rotate value', grant: 'Edit UID grants', revoke: 'Revoke secret' };
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button type="button" disabled={disabled} variant={action === 'put' ? 'default' : 'outline'}>
      {action === 'put' && <Plus size={16} aria-hidden="true" />}{label(titles[action])}
    </Button></DialogTrigger>
    <DialogContent className="secrets-dialog" showCloseButton={false}>
      <DialogTitle>{label(titles[action])}{item && <> · <code>{item.name}</code></>}</DialogTitle>
      <DialogDescription className={action === 'put' || action === 'grant' ? 'sr-only' : undefined}>
        {label(action === 'revoke' ? 'The secret and its grants will be removed immediately. This action cannot be undone.'
          : action === 'rotate' ? 'The new value replaces the current one immediately.' : titles[action])}
      </DialogDescription>
      {open && <SecretForm action={action} item={item} onSubmit={request => {
        if (mutate(request)) setOpen(false);
      }} />}
    </DialogContent>
  </Dialog>;
}

/** Shows secret metadata and revision-checked actions for one selection. */
function SecretDetail({ item, busy, needsRefresh, refresh, mutate, back }: {
  item: SecretMetadata; busy: boolean; needsRefresh: boolean; refresh: () => void;
  mutate: (request: SecretMutation) => boolean; back: () => void;
}) {
  const { label, clock } = useWebText();
  return <section className="secrets-card secrets-detail" aria-labelledby="secrets-detail-title">
    <Button className="secrets-back" data-focus-key="back" type="button" variant="ghost" onClick={back}><ArrowLeft size={16} aria-hidden="true" />{label('Back')}</Button>
    <h2 id="secrets-detail-title" tabIndex={-1} data-secrets-detail><code>{item.name}</code></h2>
    {item.description && <p>{item.description}</p>}
    <dl className="web-facts">
      <div><dt>{label('Mode')}</dt><dd>{label(item.mode === 'protected' ? 'Protected' : 'Trusted')}</dd></div>
      <div><dt>{label('Project')}</dt><dd>{item.project ?? label('Global')}</dd></div>
      <div><dt>{label('Expires')}</dt><dd>{item.expires_at === null ? label('No expiry') : <>
        {clock(item.expires_at * 1000)} {item.expires_at * 1000 <= Date.now() && <span className="web-caution">· {label('Expired')}</span>}
      </>}</dd></div>
      <div><dt>{label('Unix UID grants')}</dt><dd>{item.uids.join(', ') || label('Owner only')}</dd></div>
      {item.url && <div className="secrets-endpoint"><dt>{label('HTTPS endpoint')}</dt><dd><code>{item.method} {item.url}</code></dd></div>}
    </dl>
    <div className="secrets-actions">
      {(['rotate', 'grant', 'revoke'] as const).map(action => <SecretAction key={action} action={action} item={item} disabled={busy || needsRefresh} mutate={mutate} />)}
      {needsRefresh && <Button type="button" variant="outline" disabled={busy} onClick={refresh}>{label('Refresh list')}</Button>}
    </div>
  </section>;
}

/** Renders newest-first usage history with only allowed metadata. */
function AuditHistory({ rows }: { rows: SecretAudit[] }) {
  const { label, clock } = useWebText();
  if (!rows.length) return <p className="web-muted">{label('No usage recorded.')}</p>;
  return <ul className="secrets-audit" aria-label={label('Usage history')}>
    {rows.map(({ at, uid, op, name, ok }, index) => <li key={index}>
      <div><strong>{label(auditOps.get(op) ?? 'Other')}</strong>{name && <> · <code>{name}</code></>}</div>
      <span className="web-muted">{clock(at * 1000)} · UID {uid}</span>
      <span className={ok ? 'web-muted' : 'web-caution'}>{label(ok ? 'Succeeded' : 'Denied or failed')}</span>
    </li>)}
  </ul>;
}

/** Leaves the token and owner operations unavailable until live Hub is identified. */
export function Secrets({ mode, query, back }: {
  mode: 'live' | 'fixture' | undefined; query: URLSearchParams; back: () => void;
}) {
  const { label } = useWebText();
  if (mode !== 'live') return <p className="secrets-card web-muted" role="status">
    {label(mode === 'fixture' ? 'Secrets are available only with a live Hub connection.' : 'Checking Hub connection…')}
  </p>;
  return <SecretsSession query={query} back={back} />;
}

/** Revalidates the tab credential on entry and owns all unlocked view data for this mount. */
function SecretsSession({ query, back }: { query: URLSearchParams; back: () => void }) {
  const { label } = useWebText();
  const proof = useRef('');
  const password = useRef<HTMLInputElement>(null);
  const current = useRef<AbortController | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const focusUnlock = useRef(false);
  const [rows, setRows] = useState<SecretMetadata[] | null>(null);
  const [audit, setAudit] = useState<SecretAudit[] | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [remembered, setRemembered] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const selected = query.get('name');
  const historyView = query.get('view') === 'audit';
  const item = !historyView && rows?.find(row => row.name === selected);

  /** Invalidates this mount's active request and in-memory proof. */
  function cancel() {
    proof.current = '';
    current.current?.abort();
    current.current = null;
  }

  /** Drops in-memory view data, optionally removing the tab credential. */
  function reset(forget: boolean, message: string | null = null) {
    cancel();
    if (forget) forgetSecretsTabToken();
    takePassword(password.current);
    setRows(null);
    setAudit(null);
    setBusy(false);
    setSaved(false);
    setUncertain(false);
    setNeedsRefresh(false);
    setError(message);
    setRemembered(false);
    setUnlocked(false);
  }

  /** Reopens the view only after checking the cached credential with Hub. */
  const restore = useEffectEvent(() => {
    const token = readSecretsTabToken();
    if (token === null) return;
    setRemembered(true);
    validate(token);
  });

  /** Clears rendered data before the browser can freeze this document for back/forward. */
  const hide = useEffectEvent(() => {
    focusUnlock.current = false;
    flushSync(() => reset(false));
  });

  // Cancel at unmount commit, before a pending validation can store a late result.
  useLayoutEffect(() => {
    restore();
    /** Revalidates when returning to the same document from the back/forward cache. */
    const show = (event: PageTransitionEvent) => { if (event.persisted) restore(); };
    /** Clears the rendered view on page exit while preserving the tab credential. */
    const pageHide = () => hide();
    window.addEventListener('pagehide', pageHide);
    window.addEventListener('pageshow', show);
    return () => {
      window.removeEventListener('pagehide', pageHide);
      window.removeEventListener('pageshow', show);
      cancel();
    };
  }, []);

  useEffect(() => {
    if (focusUnlock.current && !busy) {
      root.current?.querySelector<HTMLElement>(unlocked ? '[data-secrets-lock]' : '[data-secrets-token]')?.focus();
      focusUnlock.current = false;
    }
  }, [unlocked, busy, remembered]);

  useEffect(() => {
    if (unlocked && selected) root.current?.querySelector<HTMLElement>('[data-secrets-detail]')?.focus();
  }, [unlocked, selected]);

  /** Runs one UI operation. Aborted or obsolete results have no effect. */
  function run(work: (request: AbortController) => Promise<void>, onError?: (code: SecretError) => void): boolean {
    if (current.current) return false;
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setError(null);
    setSaved(false);
    void work(controller).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      const code = failure instanceof SecretsError ? failure.code : 'invalid_reply';
      if (code === 'unauthorized' || code === 'forbidden') {
        focusUnlock.current = true;
        reset(true, errors[code]);
      } else {
        setError(errors[code]);
        onError?.(code);
      }
    }).finally(() => {
      if (current.current !== controller) return;
      current.current = null;
      setBusy(false);
    });
    return true;
  }

  /** Checks the token before revealing metadata or enabling owner actions. */
  function validate(token: string, focus = false) {
    run(async controller => {
      const list = await verifySecretsTabToken(token, controller.signal);
      if (list === null || controller.signal.aborted) return;
      proof.current = token;
      focusUnlock.current = focus && (!selected || historyView);
      setRows(list);
      setUnlocked(true);
    });
  }

  /** Takes a submitted draft and starts validation if its format is valid. */
  function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const token = takePassword(password.current).trim();
    if (!ownerToken.test(token)) {
      setError('Enter the 64-character lowercase hexadecimal owner token.');
      password.current?.focus();
      return;
    }
    validate(token, true);
  }

  /** Forgets the credential and returns focus to the locked form. */
  function lock() {
    focusUnlock.current = true;
    reset(true);
  }

  /** Updates only the requested read view, allowing recovery after a failed mutation. */
  function refresh(history: boolean) {
    run(async controller => {
      if (history) {
        const records = await sendSecret(proof.current, { op: 'audit' }, controller.signal);
        if (!controller.signal.aborted) setAudit(records);
      } else {
        const list = await sendSecret(proof.current, { op: 'list' }, controller.signal);
        if (controller.signal.aborted) return;
        setRows(list);
        setNeedsRefresh(false);
        setUncertain(false);
      }
    });
  }

  /** Sends one mutation, then reads revisions afresh after confirmed success. */
  function mutate(request: SecretMutation): boolean {
    if (!proof.current || needsRefresh) return false;
    let applied = false;
    return run(async controller => {
      const result = sendSecret(proof.current, request, controller.signal);
      if ('value' in request) request.value = '';
      await result;
      if (controller.signal.aborted) return;
      applied = true;
      setSaved(true);
      setNeedsRefresh(true);
      setAudit(null);
      if (request.op === 'revoke') setRows(list => list?.filter(row => row.name !== request.name) ?? null);
      const list = await sendSecret(proof.current, { op: 'list' }, controller.signal);
      if (controller.signal.aborted) return;
      setRows(list);
      setNeedsRefresh(false);
    }, code => {
      if (applied) return;
      if (code === 'conflict' || code === 'not_found' || code === 'expired') setNeedsRefresh(true);
      if (code === 'offline' || code === 'unavailable' || code === 'invalid_reply') {
        setNeedsRefresh(true);
        setUncertain(true);
        setAudit(null);
      }
    });
  }

  return <div className="secrets-page" ref={root}>
    {(error || uncertain) && <p className="web-warning" role="alert">
      {error && label(error)}{error && uncertain && ' '}
      {uncertain && label('Outcome unknown. Refresh the list or history before submitting another change.')}
    </p>}
    <div className={unlocked ? 'secrets-feedback' : 'sr-only'} role="status">{busy ? label('Working…') : saved ? label('Changes saved.') : ''}</div>
    {!unlocked ? <section className="secrets-card secrets-unlock" aria-labelledby="secrets-unlock-title">
      <div className="secrets-card-heading"><KeyRound size={20} aria-hidden="true" /><h2 id="secrets-unlock-title">{label('Unlock Secrets')}</h2></div>
      <p className="web-muted">{label('On Dobi, run this command as the owner to get the access token.')}</p>
      <code className="secrets-command">cat ~/.config/agent-secrets/hub.token</code>
      <p className="web-muted">{label('Hub remembers a verified token in this tab when browser storage is available. Use Lock to forget it.')}</p>
      <form className="secrets-form" autoComplete="off" onSubmit={unlock}>
        <Field title={label('Owner token')}><Input ref={password} data-secrets-token {...passwordProps} maxLength={64} disabled={busy} /></Field>
        <Button type="submit" disabled={busy}>{label(busy ? 'Working…' : 'Unlock')}</Button>
        {remembered && <Button type="button" variant="outline" onClick={lock}>{label('Lock')}</Button>}
      </form>
    </section> : <>
      <div className="secrets-toolbar">
        <nav className="secrets-views" aria-label={label('Secrets')}>
          <Link href="/secrets" aria-current={!historyView ? 'page' : undefined}><KeyRound size={16} aria-hidden="true" />{label('Stored secrets')}</Link>
          <Link href="/secrets?view=audit" aria-current={historyView ? 'page' : undefined}><History size={16} aria-hidden="true" />{label('Usage history')}</Link>
        </nav>
        <Button data-secrets-lock type="button" variant="outline" onClick={lock}>
          <Lock size={16} aria-hidden="true" />{label('Lock')}
        </Button>
      </div>
      {historyView ? <section className="secrets-card" aria-labelledby="secrets-audit-title">
        <div className="secrets-card-heading">
          <h2 id="secrets-audit-title">{label('Usage history')}</h2>
          <Button type="button" variant="outline" disabled={busy} onClick={() => refresh(true)}><RefreshCw size={16} aria-hidden="true" />{label(audit ? 'Refresh history' : 'Load history')}</Button>
        </div>
        {audit && <AuditHistory rows={audit} />}
      </section> : <div className="secrets-split" data-selected={!!selected}>
        <section className="secrets-card secrets-list" aria-labelledby="secrets-list-title">
          <div className="secrets-card-heading"><h2 id="secrets-list-title">{label('Stored secrets')}</h2></div>
          <div className="secrets-actions">
            <SecretAction action="put" disabled={busy || needsRefresh} mutate={mutate} />
            <Button type="button" variant="outline" disabled={busy} onClick={() => refresh(false)}><RefreshCw size={16} aria-hidden="true" />{label('Refresh list')}</Button>
          </div>
          {rows?.length ? <ul>
            {rows.map(row => <li key={row.name}><Link className="secrets-row" data-focus-key={'secrets:' + row.name}
              aria-current={selected === row.name ? 'page' : undefined} href={'/secrets?name=' + row.name}>
              <span><code>{row.name}</code><small>{label(row.mode === 'protected' ? 'Protected' : 'Trusted')} · {row.project ?? label('Global')}</small></span>
              <ChevronRight size={16} aria-hidden="true" />
            </Link></li>)}
          </ul> : <p className="web-muted">{label('No secrets stored.')}</p>}
        </section>
        {item ? <SecretDetail key={item.name} item={item} busy={busy} needsRefresh={needsRefresh} refresh={() => refresh(false)} mutate={mutate} back={back} />
          : <section className="secrets-card secrets-detail" aria-label={label('Details')}>
            {selected && <Button className="secrets-back" data-focus-key="back" type="button" variant="ghost" onClick={back}><ArrowLeft size={16} aria-hidden="true" />{label('Back')}</Button>}
            {needsRefresh && selected && <Button type="button" variant="outline" disabled={busy} onClick={() => refresh(false)}>{label('Refresh list')}</Button>}
            <p className="web-muted">{label(selected ? 'This secret is missing from the current list.' : 'Choose a secret to view its settings.')}</p>
          </section>}
      </div>}
    </>}
  </div>;
}
