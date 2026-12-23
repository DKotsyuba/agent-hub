/** Owner-only Agent Secrets screen with a verified browser tab session. */
import { cloneElement, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { ArrowLeft, ChevronRight, History, KeyRound, Lock, Plus, RefreshCw } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '../components/ui/dialog';
import { Link, useWebText } from './ui';
import {
  type SecretAudit, type SecretMetadata, type SecretMutation, SecretsError,
  isHex32, secretName, sendSecret, secretDomains, secretGrants, validSecretValue, domainSupport, type DomainProblem,
} from './secrets-client';
import { forgetSecretsTabToken, readSecretsTabToken, rememberSecretsTabToken, revalidateSecretsTab, verifySecretsTabToken } from './secrets-session';
import { VaultAccess, VaultLock, VaultUnlock, type VaultFailure, type VaultRun } from './SecretsVault';
import { VaultSetup, VaultSetupDialog } from './SecretsVaultSetup';
import { sendVault, type VaultStatus } from './secrets-vault-client';
import { PasskeyError } from './secrets-passkey';
import './secrets.css';

/** Maps fixed error codes to owner-facing instructions. */
const errors: Record<VaultFailure, string> = {
  unauthorized: 'Hub rejected the owner token.',
  forbidden: 'Agent Secrets denied this operation.',
  invalid_request: 'Agent Secrets rejected the submitted fields.',
  not_found: 'The secret no longer exists. Refresh the list.',
  conflict: 'The name already exists or the secret changed. Refresh the list.',
  expired: 'The secret has expired.',
  unavailable: 'Agent Secrets is unavailable or has not been configured.',
  offline: 'Hub is offline or did not respond in time.',
  invalid_reply: 'Hub returned an unexpected response.',
  passkey_unavailable: 'Passkeys need HTTPS or localhost and a browser and authenticator that support WebAuthn PRF.',
  passkey_cancelled: 'The browser did not complete the passkey prompt. Try again.',
  passkey_selection: 'You selected a different passkey. Select the newly created passkey shown above.',
  passkey_prf: 'This passkey did not return a consistent PRF result. Try a different passkey or authenticator.',
};

/** Localized operation names. Other producer strings stay out of the audit table. */
const auditOps: ReadonlyMap<string, string> = new Map([
  ['list', 'List'], ['audit', 'Audit'], ['put', 'Create'], ['rotate', 'Rotate'], ['grant', 'Grant'],
  ['domains', 'Domains'], ['use', 'Use'], ['run', 'Run start'], ['revoke', 'Revoke'], ['request', 'Legacy HTTPS request'], ['env', 'Export to CLI'],
]);

/** Readable refusal codes. An unknown code is never echoed. */
const auditReasons: ReadonlyMap<string, string> = new Map([
  ['domain_not_allowed', 'The domain is not allowed for this key.'],
  ['body_not_allowed', 'Request bodies and WebSocket messages are not allowed for this key.'],
  ['forbidden', 'Access was denied.'], ['expired', 'The secret has expired.'], ['not_found', 'The secret does not exist.'],
  ['conflict', 'The name already exists or the secret changed. Refresh the list.'],
  ['invalid_request', 'The request was invalid.'], ['unavailable', 'Agent Secrets was unavailable.'],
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
function GrantFields({ initial, domains }: { initial: readonly number[]; domains: boolean }) {
  const { label } = useWebText();
  return <fieldset className="secrets-form">
    <legend>{label('Unix UID grants')}</legend>
    <p className="secrets-note">{label('A Unix UID grants access across all projects that share it. The project field is for organization only.')}</p>
    <Field title={label('Numeric UIDs')} hint={label(domains
      ? 'Separate UIDs with commas or spaces. With passkey access, only listed UIDs can use the key, and an empty list allows none.'
      : 'Separate UIDs with commas or spaces. Leave empty for owner-only access.')}>
      <Input name="uids" defaultValue={initial.join(', ')} autoComplete="off" spellCheck={false} />
    </Field>
    <fieldset className="secrets-uids">
      <legend>{label('Known UIDs on Dobi')}</legend>
      {knownGrants.map(([uid, name]) => <label key={uid}><input type="checkbox" name="known_uid" value={uid} /> {name} · {uid}</label>)}
    </fieldset>
  </fieldset>;
}

/** Host list and body switch shared by create and domain editing. Hosts are never rewritten for the owner. */
function DomainFields({ item }: { item?: SecretMetadata }) {
  const { label } = useWebText();
  const noteId = useId();
  return <fieldset className="secrets-form">
    <legend>{label('Allowed domains')}</legend>
    <Field title={label('Host names')} hint={label('One host per line, such as api.example.com, or *.example.com for every host one level below. Add or delete lines; up to 32. A key without domains cannot be used.')}>
      <textarea className="secrets-domains" name="domains" rows={4} defaultValue={item?.domains?.join('\n') ?? ''}
        autoComplete="off" spellCheck={false} autoCorrect="off" autoCapitalize="none" />
    </Field>
    <label className="secrets-switch">
      <input type="checkbox" role="switch" name="body" defaultChecked={item?.body ?? false} aria-describedby={noteId} />
      {label('Request bodies and WebSocket messages')}
    </label>
    <small id={noteId} className="web-muted">{label('When on, the value can also be inserted into request bodies and into WebSocket messages sent to these domains, not only into the address and headers.')}</small>
  </fieldset>;
}

/** A rejected submit: the message, the field to focus and, for hosts, the offending entry. */
type FormProblem = DomainProblem & { field: 'value' | 'uids' | 'expiry' | 'domains' };

/** Validates one submitted form and builds its single request. Create omits destination fields left at their defaults. */
export function secretSubmission(action: SecretMutation['op'], item: SecretMetadata | undefined, fields: FormData, value: string):
  { request: SecretMutation } | { problem: FormProblem } | null {
  const grants = secretGrants(String(fields.get('uids') ?? ''), fields.getAll('known_uid').map(Number));
  const hosts = secretDomains(String(fields.get('domains') ?? ''));
  const body = fields.get('body') !== null;
  if ((action === 'put' || action === 'rotate') && !validSecretValue(value)) {
    return { problem: { field: 'value', message: 'Enter a value of up to 8192 UTF-8 bytes without control characters.' } };
  }
  if ((action === 'put' || action === 'grant') && grants === null) {
    return { problem: { field: 'uids', message: 'Enter up to 64 valid numeric Unix UIDs.' } };
  }
  if ((action === 'put' || action === 'domains') && 'problem' in hosts) {
    return { problem: { field: 'domains', ...hosts.problem } };
  }
  const domains = 'domains' in hosts ? hosts.domains : [];
  if (action === 'put' && grants !== null) {
    const expiry = String(fields.get('expiry') ?? '');
    const expiresAt = expiry ? Math.floor(new Date(expiry).getTime() / 1000) : null;
    if (expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() / 1000)) {
      return { problem: { field: 'expiry', message: 'Enter a valid future expiry date.' } };
    }
    return { request: { op: action, name: String(fields.get('name')), value, mode: 'trusted',
      description: String(fields.get('description')), project: String(fields.get('project')) || null, uids: grants,
      expires_at: expiresAt, ...(domains.length > 0 && { domains }), ...(body && { body }) } };
  }
  if (!item) return null;
  const target = { name: item.name, revision: item.revision };
  if (action === 'rotate') return { request: { op: action, ...target, value } };
  if (action === 'grant' && grants !== null) return { request: { op: action, ...target, uids: grants } };
  if (action === 'domains') return { request: { op: action, ...target, domains, body } };
  return action === 'revoke' ? { request: { op: action, ...target } } : null;
}

/** Button and submit captions for each action. */
const actionTitles: Record<SecretMutation['op'], readonly [open: string, submit: string]> = {
  put: ['Create secret', 'Create secret'], rotate: ['Rotate value', 'Rotate value'], grant: ['Edit UID grants', 'Save grants'],
  domains: ['Edit domains', 'Save domains'], revoke: ['Revoke secret', 'Revoke secret'],
};

/** Form for one explicit trusted create, rotation, grant or domain change, or revocation. */
export function SecretForm({ action, item, domains, onSubmit }: {
  action: SecretMutation['op'];
  item?: SecretMetadata;
  /** The producer has shown that it accepts allowed domains. */
  domains: boolean;
  onSubmit: (request: SecretMutation) => void;
}) {
  const { label } = useWebText();
  const [problem, setProblem] = useState<FormProblem | null>(null);
  const password = useRef<HTMLInputElement>(null);

  /** Validates one submit and hands off a request at most once. */
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = secretSubmission(action, item, new FormData(event.currentTarget), takePassword(password.current));
    if (!result) return;
    if ('request' in result) return onSubmit(result.request);
    setProblem(result.problem);
    const { field } = result.problem;
    if (field === 'value') password.current?.focus();
    else event.currentTarget.querySelector<HTMLElement>('[name=' + field + ']')?.focus();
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
      <Field title={label('Expires (local time, optional)')}><Input name="expiry" type="datetime-local" /></Field>
    </>}
    {(action === 'put' || action === 'grant') && <p className="secrets-note">
      {label('With an Agent Secrets version that supports allowed domains, a process never receives the value: it gets a placeholder, and Agent Secrets inserts the value only into HTTPS and wss requests to the allowed domains. Older versions do not give this protection. Grant access only to Unix users you trust to use the key.')}
    </p>}
    {(action === 'put' || action === 'grant') && <GrantFields initial={item?.uids ?? []} domains={domains || item?.domains !== undefined} />}
    {(action === 'domains' || action === 'put' && domains) && <DomainFields item={item} />}
    {(action === 'put' || action === 'rotate') && <Field title={label(action === 'put' ? 'Secret value' : 'New secret value')}>
      <Input ref={password} {...passwordProps} maxLength={8192} />
    </Field>}
    {problem && <div className="web-warning" role="alert">
      <p>{problem.entry !== undefined && <><code>{problem.entry}</code>{': '}</>}{label(problem.message)}</p>
      {problem.suggestion && <p>{label('Enter this instead:')} <code>{problem.suggestion}</code></p>}
    </div>}
    <div className="secrets-actions">
      <DialogClose asChild><Button type="button" variant="outline">{label('Cancel')}</Button></DialogClose>
      <Button type="submit" variant={action === 'revoke' ? 'destructive' : 'default'}>{label(actionTitles[action][1])}</Button>
    </div>
  </form>;
}

/** Confines password inputs to a mounted dialog and closes it as soon as a submit is accepted. */
function SecretAction({ action, item, domains = false, disabled, mutate }: {
  action: SecretMutation['op']; item?: SecretMetadata; domains?: boolean; disabled: boolean;
  mutate: (request: SecretMutation) => boolean;
}) {
  const { label } = useWebText();
  const [open, setOpen] = useState(false);
  const title = actionTitles[action][0];
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button type="button" disabled={disabled} variant={action === 'put' ? 'default' : 'outline'}>
      {action === 'put' && <Plus size={16} aria-hidden="true" />}{label(title)}
    </Button></DialogTrigger>
    <DialogContent className="secrets-dialog" showCloseButton={false}>
      <DialogTitle>{label(title)}{item && <> · <code>{item.name}</code></>}</DialogTitle>
      <DialogDescription className={action === 'put' || action === 'grant' || action === 'domains' ? 'sr-only' : undefined}>
        {label(action === 'revoke' ? 'The secret and its grants will be removed immediately. This action cannot be undone.'
          : action === 'rotate' ? 'The new value replaces the current one immediately.' : title)}
      </DialogDescription>
      {open && <SecretForm action={action} item={item} domains={domains} onSubmit={request => {
        if (mutate(request)) setOpen(false);
      }} />}
    </DialogContent>
  </Dialog>;
}

/** Shows secret metadata and limits disabled legacy records to revision-checked revocation. */
export function SecretDetail({ item, busy, needsRefresh, refresh, mutate, back }: {
  item: SecretMetadata; busy: boolean; needsRefresh: boolean; refresh: () => void;
  mutate: (request: SecretMutation) => boolean; back: () => void;
}) {
  const { label, clock } = useWebText();
  const legacyProtected = item.mode === 'protected';
  return <section className="secrets-card secrets-detail" aria-labelledby="secrets-detail-title">
    <Button className="secrets-back" data-focus-key="back" type="button" variant="ghost" onClick={back}><ArrowLeft size={16} aria-hidden="true" />{label('Back')}</Button>
    <h2 id="secrets-detail-title" tabIndex={-1} data-secrets-detail><code>{item.name}</code></h2>
    {item.description && <p>{item.description}</p>}
    {legacyProtected && <p className="web-caution">{label('Legacy protected secret is disabled. You can revoke it.')}</p>}
    <dl className="web-facts">
      <div><dt>{label('Project')}</dt><dd>{item.project ?? label('Global')}</dd></div>
      <div><dt>{label('Expires')}</dt><dd>{item.expires_at === null ? label('No expiry') : <>
        {clock(item.expires_at * 1000)} {item.expires_at * 1000 <= Date.now() && <span className="web-caution">· {label('Expired')}</span>}
      </>}</dd></div>
      <div><dt>{label('Unix UID grants')}</dt><dd>{item.uids.join(', ') || label(item.domains ? 'None' : 'Owner only')}</dd></div>
      {!legacyProtected && item.domains && <>
        <div><dt>{label('Allowed domains')}</dt><dd>{item.domains.length
          ? <ul className="secrets-hosts">{item.domains.map(host => <li key={host}><code>{host}</code></li>)}</ul>
          : label('None')}</dd></div>
        <div><dt>{label('Request bodies and WebSocket messages')}</dt><dd>{label(item.body ? 'Allowed' : 'Not allowed')}</dd></div>
      </>}
    </dl>
    {!legacyProtected && item.domains?.length === 0 && <p className="web-caution">{label('This key cannot be used until you add a domain.')}</p>}
    <div className="secrets-actions">
      {!legacyProtected && <>
        <SecretAction action="rotate" item={item} disabled={busy || needsRefresh} mutate={mutate} />
        <SecretAction action="grant" item={item} disabled={busy || needsRefresh} mutate={mutate} />
        {item.domains && <SecretAction action="domains" item={item} disabled={busy || needsRefresh} mutate={mutate} />}
      </>}
      <SecretAction action="revoke" item={item} disabled={busy || needsRefresh} mutate={mutate} />
      {needsRefresh && <Button type="button" variant="outline" disabled={busy} onClick={refresh}>{label('Refresh list')}</Button>}
    </div>
  </section>;
}

/** Renders newest-first usage history with only allowed metadata. */
export function AuditHistory({ rows }: { rows: SecretAudit[] }) {
  const { label, clock } = useWebText();
  if (!rows.length) return <p className="web-muted">{label('No usage recorded.')}</p>;
  return <ul className="secrets-audit" aria-label={label('Usage history')}>
    {rows.map(({ at, uid, op, name, ok, domain, reason, count }, index) => <li key={index}>
      <div><strong>{label(auditOps.get(op) ?? 'Other')}</strong>{name && <> · <code>{name}</code></>}{domain && <> → <code>{domain}</code></>}</div>
      <span className="web-muted">{clock(at * 1000)} · UID {uid}</span>
      {count !== undefined && count > 1 && <span className="web-muted">{label('Repeats')}: {count}</span>}
      <span className={ok ? 'web-muted' : 'web-caution'}>{label(ok ? 'Succeeded' : 'Denied or failed')}
        {reason && <>: {label(auditReasons.get(reason) ?? 'Unrecognized reason.')}</>}</span>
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

/** Shows the status check or its recovery guidance before offering any unlock controls. */
export function VaultStatusCheck({ busy, error, retry }: { busy: boolean; error: string | null; retry: () => void }) {
  const { label } = useWebText();
  return <>
    {error ? <p className="web-warning" role="alert">{label(error)}</p>
      : <p className="web-muted">{label(busy ? 'Checking vault status…' : 'Check vault status to continue.')}</p>}
    {!busy && <Button data-secrets-entry type="button" onClick={retry}>{label('Check vault status')}</Button>}
  </>;
}

/** Reveals the old credential form only when the owner chooses legacy access. */
export function LegacyTokenAccess({ password, busy, unlock }: {
  password: React.RefObject<HTMLInputElement | null>; busy: boolean; unlock: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const { label } = useWebText();
  const [open, setOpen] = useState(false);
  const controls = useId();

  useEffect(() => { if (open) password.current?.focus(); }, [open, password]);

  return <div className="secrets-setup-secondary">
    <Button className="secrets-start" type="button" variant="ghost" disabled={busy} aria-expanded={open}
      aria-controls={open ? controls : undefined} onClick={() => {
        if (open) takePassword(password.current);
        setOpen(!open);
      }}>{label('Use legacy owner token')}</Button>
    {open && <form id={controls} className="secrets-form" autoComplete="off" onSubmit={unlock}>
      <p className="web-muted">{label('On the machine running Agent Secrets, run this command as the owner to get the access token.')}</p>
      <code className="secrets-command">cat ~/.config/agent-secrets/hub.token</code>
      <p className="web-muted">{label('Hub remembers a verified token in this tab when browser storage is available. Use Lock to forget it.')}</p>
      <Field title={label('Owner token')}><Input ref={password} {...passwordProps} maxLength={64} disabled={busy} /></Field>
      <Button className="secrets-start" type="submit" disabled={busy}>{label(busy ? 'Working…' : 'Unlock')}</Button>
    </form>}
  </div>;
}

/** Revalidates the tab credential on entry and owns all unlocked view data for this mount. */
function SecretsSession({ query, back }: { query: URLSearchParams; back: () => void }) {
  const { label } = useWebText();
  const proof = useRef('');
  const password = useRef<HTMLInputElement>(null);
  const current = useRef<AbortController | null>(null);
  const visibilityCheck = useRef<AbortController | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const focusUnlock = useRef(false);
  const [rows, setRows] = useState<SecretMetadata[] | null>(null);
  const [audit, setAudit] = useState<SecretAudit[] | null>(null);
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [remembered, setRemembered] = useState(false);
  const [busy, setBusy] = useState(false);
  const [visibilityFailed, setVisibilityFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [domains, setDomains] = useState(false);
  const selected = query.get('name');
  const historyView = query.get('view') === 'audit';
  const item = !historyView && rows?.find(row => row.name === selected);

  /** Stores a fresh inventory and what it shows about the producer. */
  function showRows(list: SecretMetadata[]) {
    setRows(list);
    setDomains(previous => domainSupport(list, previous));
  }

  /** Aborts an idle visibility read before user work starts or the page exits. */
  function cancelVisibilityCheck() {
    visibilityCheck.current?.abort();
    visibilityCheck.current = null;
  }

  /** Invalidates this mount's active requests and in-memory proof. */
  function cancel() {
    proof.current = '';
    cancelVisibilityCheck();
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
    setDomains(false);
    setBusy(false);
    setVisibilityFailed(false);
    setSaved(false);
    setUncertain(false);
    setNeedsRefresh(false);
    setError(message);
    setRemembered(false);
    setStatus(null);
    setUnlocked(false);
  }

  /** Reopens the view only after checking mode and any cached credential with Hub. */
  const restore = useEffectEvent(() => checkStatus());

  /** Clears rendered data before the browser can freeze this document for back/forward. */
  const hide = useEffectEvent(() => {
    focusUnlock.current = false;
    flushSync(() => reset(false));
  });

  /** Checks an idle, visible tab without taking over focus or touching any valid drafts. */
  const checkVisible = useEffectEvent(() => {
    if (document.visibilityState !== 'visible' || !unlocked || !status || !proof.current
        || current.current || visibilityCheck.current) return;
    const controller = new AbortController();
    visibilityCheck.current = controller;
    void revalidateSecretsTab(status.mode, proof.current, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setVisibilityFailed(false);
      if (result === 'valid') return;
      focusUnlock.current = true;
      if (result === 'expired') {
        reset(true, 'Your vault session ended. Check vault status to sign in again.');
      } else {
        reset(true);
        setStatus(result);
      }
    }).catch(() => {
      if (!controller.signal.aborted) setVisibilityFailed(true);
    }).finally(() => {
      if (visibilityCheck.current === controller) visibilityCheck.current = null;
    });
  });

  // Cancel at unmount commit, before a pending validation can store a late result.
  useLayoutEffect(() => {
    restore();
    /** Revalidates when returning to the same document from the back/forward cache. */
    const show = (event: PageTransitionEvent) => { if (event.persisted) restore(); };
    /** Clears the rendered view on page exit while preserving the tab credential. */
    const pageHide = () => hide();
    /** Checks access when a previously hidden or backgrounded tab becomes visible. */
    const visible = () => checkVisible();
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('pagehide', pageHide);
    window.addEventListener('pageshow', show);
    return () => {
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('pagehide', pageHide);
      window.removeEventListener('pageshow', show);
      cancel();
    };
  }, []);

  useEffect(() => {
    if (focusUnlock.current && !busy) {
      const target = unlocked ? '[data-secrets-lock]' : '[data-secrets-entry]:not(:disabled)';
      const recovery = !unlocked && root.current?.querySelector<HTMLElement>('[data-secrets-recovery]:not(:disabled)');
      (recovery || (!unlocked && password.current) || root.current?.querySelector<HTMLElement>(target))?.focus();
      focusUnlock.current = false;
    }
  }, [unlocked, busy, remembered, status]);

  useEffect(() => {
    if (unlocked && selected) root.current?.querySelector<HTMLElement>('[data-secrets-detail]')?.focus();
  }, [unlocked, selected]);

  /** Runs one operation, releasing the lock on scope abort even if the native prompt is still settling. */
  const run: VaultRun = (work, onError, scope) => {
    if (current.current || scope?.aborted) return false;
    cancelVisibilityCheck();
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setError(null);
    setSaved(false);
    /** Releases only this operation's lock, even if a newer operation already started. */
    const release = () => {
      if (current.current !== controller) return;
      current.current = null;
      setBusy(false);
    };
    /** Stops work in the expired scope and immediately makes room for a new operation. */
    const abort = () => {
      controller.abort();
      release();
    };
    scope?.addEventListener('abort', abort, { once: true, signal: controller.signal });
    void work(controller.signal).catch((failure: unknown) => {
      if (controller.signal.aborted) return;
      const code = failure instanceof SecretsError || failure instanceof PasskeyError ? failure.code : 'invalid_reply';
      if (onError?.(code)) return;
      if (code === 'unauthorized' || code === 'forbidden') {
        focusUnlock.current = true;
        reset(true, status?.mode === 'passkey' ? 'Your vault session ended. Check vault status to sign in again.' : errors[code]);
      } else {
        setError(errors[code]);
      }
    }).finally(() => {
      scope?.removeEventListener('abort', abort);
      release();
    });
    return true;
  };

  /** Checks the credential before revealing metadata or enabling owner actions. */
  async function validate(token: string, signal: AbortSignal, focus = false) {
    const list = await verifySecretsTabToken(token, signal);
    if (list === null) return;
    proof.current = token;
    focusUnlock.current = focus && (!selected || historyView);
    showRows(list);
    setUnlocked(true);
  }

  /** Checks public status before saved access and gives browser recovery guidance on a status refusal. */
  function checkStatus(focus = false) {
    run(async signal => {
      const currentStatus = await sendVault({ op: 'vault_status' }, signal);
      if (signal.aborted) return;
      setStatus(currentStatus);
      focusUnlock.current = focus;
      if (currentStatus.mode === 'uninitialized' || (currentStatus.mode === 'passkey' && currentStatus.locked)) {
        proof.current = '';
        forgetSecretsTabToken();
        setRemembered(false);
        return;
      }
      const token = proof.current || readSecretsTabToken();
      setRemembered(token !== null);
      if (token === null) return;
      try {
        await validate(token, signal, focus);
      } catch (failure) {
        if (signal.aborted) return;
        if (!(failure instanceof SecretsError) || !['unauthorized', 'forbidden'].includes(failure.code)) throw failure;
        proof.current = '';
        forgetSecretsTabToken();
        setRemembered(false);
        setError(currentStatus.mode === 'passkey' ? 'Your vault session ended. Sign in again.' : errors[failure.code]);
      }
    }, code => {
      if (code !== 'forbidden' && code !== 'unauthorized') return false;
      focusUnlock.current = true;
      reset(true, 'Vault status request was refused. Open Hub in your browser at the same private HTTPS address and try again.');
      return true;
    });
  }

  /** Rechecks from the locked screen while preserving any saved access for validation. */
  function recheckSetup() {
    if (current.current) return;
    reset(false);
    checkStatus(true);
  }

  /** Takes a submitted legacy token and checks its format before sending it. */
  function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const token = takePassword(password.current).trim();
    if (!isHex32(token)) {
      setError('Enter the 64-character lowercase hexadecimal owner token.');
      password.current?.focus();
      return;
    }
    run(signal => validate(token, signal, true), code => {
      if (code !== 'unauthorized' && code !== 'forbidden') return false;
      setError(errors[code]);
      focusUnlock.current = true;
      return true;
    });
  }

  /** Accepts a newly issued opaque session even if inventory is temporarily unavailable. */
  async function acceptSession(session: string, signal: AbortSignal) {
    if (signal.aborted) return;
    proof.current = session;
    rememberSecretsTabToken(session);
    setRemembered(true);
    setStatus({ mode: 'passkey', locked: false });
    try {
      await validate(session, signal, true);
    } catch (failure) {
      if (signal.aborted) return;
      if (failure instanceof SecretsError && ['unauthorized', 'forbidden'].includes(failure.code)) {
        reset(true, 'Your vault session ended. Check vault status to sign in again.');
        focusUnlock.current = true;
      } else {
        setError(failure instanceof SecretsError ? errors[failure.code] : errors.invalid_reply);
      }
    }
  }

  /** Gets key material from a native prompt or recovery entry, then unlocks once. */
  function unlockVault(getKey: (signal: AbortSignal) => Promise<string>) {
    run(async signal => {
      const key = await getKey(signal);
      if (signal.aborted) return;
      const { session } = await sendVault({ op: 'vault_unlock', key }, signal);
      await acceptSession(session, signal);
    }, code => {
      focusUnlock.current = true;
      if (code !== 'unauthorized' && code !== 'forbidden') return false;
      setError('The vault rejected that passkey or recovery code. Try another saved credential.');
      return true;
    });
  }

  /** Clears legacy view data before using the newly issued passkey session. */
  async function acceptSetup(session: string, signal: AbortSignal) {
    setUnlocked(false);
    setRows(null);
    setAudit(null);
    setUncertain(false);
    setNeedsRefresh(false);
    await acceptSession(session, signal);
  }

  /** Requires a fresh status read after an unconfirmed setup response. */
  function unconfirmedSetup() {
    focusUnlock.current = true;
    reset(false, 'Passkey setup could not be confirmed. Keep the saved recovery code and check vault status before continuing.');
  }

  /** Forgets the legacy token locally, or ends the current vault session with a single request. */
  function endSession(everyone = false) {
    focusUnlock.current = true;
    if (status?.mode === 'legacy') {
      reset(true);
      setStatus(status);
      return;
    }
    const token = proof.current || readSecretsTabToken();
    const ended = { mode: 'passkey', locked: everyone } as const;
    if (token === null) {
      reset(true);
      return;
    }
    run(async signal => {
      forgetSecretsTabToken();
      await sendVault({ op: everyone ? 'vault_lock' : 'vault_logout' }, signal, token);
      if (signal.aborted) return;
      reset(true);
      setStatus(ended);
    }, code => {
      reset(true, code === 'unauthorized' || code === 'forbidden'
        ? 'Your vault session ended. Check vault status to sign in again.'
        : 'Hub could not confirm the change. Check vault status before continuing.');
      return true;
    });
  }

  /** Updates only the requested read view, allowing recovery after a failed mutation. */
  function refresh(history: boolean) {
    run(async signal => {
      if (history) {
        const records = await sendSecret(proof.current, { op: 'audit' }, signal);
        if (!signal.aborted) setAudit(records);
      } else {
        const list = await sendSecret(proof.current, { op: 'list' }, signal);
        if (signal.aborted) return;
        showRows(list);
        setNeedsRefresh(false);
        setUncertain(false);
      }
    });
  }

  /** Checks the current target before submitting, then refreshes revisions on success. */
  function mutate(request: SecretMutation): boolean {
    if (!proof.current || needsRefresh) return false;
    if ((request.op === 'rotate' || request.op === 'grant' || request.op === 'domains') && !rows?.some(row =>
      row.name === request.name && row.revision === request.revision && row.mode === 'trusted')) return false;
    let applied = false;
    return run(async signal => {
      const result = sendSecret(proof.current, request, signal);
      if ('value' in request) request.value = '';
      await result;
      if (signal.aborted) return;
      applied = true;
      setSaved(true);
      setNeedsRefresh(true);
      setAudit(null);
      if (request.op === 'revoke') setRows(list => list?.filter(row => row.name !== request.name) ?? null);
      const list = await sendSecret(proof.current, { op: 'list' }, signal);
      if (signal.aborted) return;
      showRows(list);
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

  const setup = { busy, run, accept: acceptSetup, unconfirmed: unconfirmedSetup, recheck: recheckSetup };
  const legacy = status?.mode === 'legacy';
  const savedAccess = <>
    <p className="web-muted">{label(busy ? 'Checking saved access…' : 'Hub could not verify the access saved in this tab.')}</p>
    {!busy && <div className="secrets-actions">
      <Button data-secrets-entry type="button" onClick={() => checkStatus(true)}>{label('Check vault status')}</Button>
      <Button type="button" variant="outline" onClick={() => endSession()}>{label(legacy ? 'Lock' : 'Sign out of this tab')}</Button>
    </div>}
  </>;

  return <div className="secrets-page" ref={root}>
    {((status && error) || uncertain) && <p className="web-warning" role="alert">
      {error && label(error)}{error && uncertain && ' '}
      {uncertain && label('Outcome unknown. Refresh the list or history before submitting another change.')}
    </p>}
    {visibilityFailed && <p className="web-warning" role="status">{label('Hub could not recheck this tab’s access. Try again when the connection is available.')}</p>}
    <div className={unlocked ? 'secrets-feedback' : 'sr-only'} role="status">{busy ? label('Working…') : saved ? label('Changes saved.') : ''}</div>
    {!unlocked ? <section className="secrets-card secrets-unlock" aria-labelledby="secrets-unlock-title">
      <div className="secrets-card-heading"><KeyRound size={20} aria-hidden="true" /><h2 id="secrets-unlock-title">
        {label(status?.mode === 'uninitialized' ? 'Set up Secrets' : legacy ? 'Set up passkey access' : 'Unlock Secrets')}
      </h2></div>
      {!status ? <VaultStatusCheck busy={busy} error={error} retry={() => checkStatus(true)} />
        : status.mode === 'passkey' ? (remembered ? savedAccess : <VaultUnlock locked={status.locked} busy={busy} unlock={unlockVault} />)
        : <VaultSetup {...setup} legacy={legacy} secondary={legacy && (remembered
          ? <div className="secrets-setup-secondary">{savedAccess}</div>
          : <LegacyTokenAccess password={password} busy={busy} unlock={unlock} />)} />}
    </section> : <>
      <div className="secrets-toolbar">
        <nav className="secrets-views" aria-label={label('Secrets')}>
          <Link href="/secrets" aria-current={!historyView ? 'page' : undefined}><KeyRound size={16} aria-hidden="true" />{label('Stored secrets')}</Link>
          <Link href="/secrets?view=audit" aria-current={historyView ? 'page' : undefined}><History size={16} aria-hidden="true" />{label('Usage history')}</Link>
        </nav>
        <div className="secrets-actions">
          {legacy ? <VaultSetupDialog {...setup} /> : <VaultAccess busy={busy} run={run}
            load={async signal => (await sendVault({ op: 'vault_keys' }, signal, proof.current)).ids}
            change={async (request, signal) => { await sendVault(request, signal, proof.current); }} />}
          <Button data-secrets-lock type="button" variant="outline" disabled={busy && status?.mode === 'passkey'} onClick={() => endSession()}>
            <Lock size={16} aria-hidden="true" />{label(status?.mode === 'legacy' ? 'Lock' : 'Sign out of this tab')}
          </Button>
          {status?.mode === 'passkey' && <VaultLock busy={busy} lock={() => endSession(true)} />}
        </div>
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
            <SecretAction action="put" domains={domains} disabled={busy || needsRefresh} mutate={mutate} />
            <Button type="button" variant="outline" disabled={busy} onClick={() => refresh(false)}><RefreshCw size={16} aria-hidden="true" />{label('Refresh list')}</Button>
          </div>
          {rows?.length ? <ul>
            {rows.map(row => <li key={row.name}><Link className="secrets-row" data-focus-key={'secrets:' + row.name}
              aria-current={selected === row.name ? 'page' : undefined} href={'/secrets?name=' + row.name}>
              <span><code>{row.name}</code><small>{row.mode === 'protected' && <>{label('Disabled')} · </>}{row.project ?? label('Global')}</small>
                {row.mode === 'trusted' && row.domains && <small className={row.domains.length ? undefined : 'web-caution'}>
                  {row.domains.length ? row.domains.join(', ') : label('No domains: unusable until one is added')}
                </small>}</span>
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
