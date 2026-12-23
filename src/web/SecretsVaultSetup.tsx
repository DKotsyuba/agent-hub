/** Owner pairing and first-time passkey setup for a fresh or legacy vault. */
import { useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode, type Ref } from 'react';
import { Clock, Copy } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '../components/ui/dialog';
import { UnusedPasskey, VaultPanel, type VaultRun } from './SecretsVault';
import { normalizePairingCode, sendVault, type VaultEnrollment } from './secrets-vault-client';
import { VaultSetupAttempt } from './secrets-vault-setup';
import { SecretsError } from './secrets-client';
import { canUsePasskeys } from './secrets-passkey';
import { useWebText } from './ui';

const initCommand = 'agent-secrets init';
const expired = 'Setup time expired. Run the command again for a new code.';
const canceled = 'Setup canceled. Run the command again for a new code.';

/** Lets the migration dialog cancel first so the owner can see cleanup guidance. */
type VaultSetupHandle = { cancelPairing: () => boolean };

/** Hooks into the Secrets request lock and accepts only a session returned after setup. */
type VaultSetupProps = {
  legacy: boolean;
  busy: boolean;
  run: VaultRun;
  accept: (session: string, signal: AbortSignal) => Promise<void>;
  unconfirmed: () => void;
  recheck: () => void;
  secondary?: ReactNode;
  setupRef?: Ref<VaultSetupHandle>;
};

/** Tracks the browser's deadline, with the credential itself held only in a ref. */
type SetupPhase = { stage: 'enter' } | { stage: 'enroll'; deadline: number } | { stage: 'saving' };

/** Pairs a one-time code and hands off to the existing verified enrollment prompts. */
export function VaultSetup({ legacy, busy, run, accept, unconfirmed, recheck, secondary, setupRef }: VaultSetupProps) {
  const { label, tag } = useWebText();
  const hint = useId();
  const errorId = useId();
  const verified = useId();
  const expiry = useId();
  const input = useRef<HTMLInputElement>(null);
  const focusCode = useRef(false);
  const attempt = useRef<VaultSetupAttempt | null>(null);
  const [phase, setPhase] = useState<SetupPhase>({ stage: 'enter' });
  const [feedback, setFeedback] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  const [discardedName, setDiscardedName] = useState('');
  const supported = canUsePasskeys();
  const deadline = phase.stage === 'enroll' ? phase.deadline : null;

  /** Aborts an unspent pairing and shows how to remove its unused credential. */
  const restart = useCallback((message: string, name = attempt.current?.passkeyName ?? '') => {
    const pairing = attempt.current;
    attempt.current = null;
    pairing?.abandon();
    focusCode.current = true;
    setFeedback(message);
    setDiscardedName(name);
    setPhase({ stage: 'enter' });
  }, []);

  useLayoutEffect(() => () => {
    attempt.current?.abandon();
    attempt.current = null;
  }, []);

  useImperativeHandle(setupRef, () => ({
    cancelPairing() {
      if (!attempt.current) return false;
      restart(canceled);
      return true;
    },
  }), [restart]);

  useEffect(() => {
    if (deadline === null) return;
    const pairing = attempt.current;
    const timer = window.setTimeout(() => {
      if (pairing && attempt.current === pairing) restart(expired);
    }, Math.max(0, deadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [deadline, restart]);

  useEffect(() => {
    if (!busy && focusCode.current) {
      input.current?.focus();
      focusCode.current = false;
    }
  }, [busy, deadline]);

  /** Copies only the invocation. The owner enters the terminal's code separately. */
  async function copyCommand() {
    try {
      await navigator.clipboard.writeText(initCommand);
      setCopyStatus('Command copied.');
    } catch {
      setCopyStatus('Select and copy the command above.');
    }
  }

  /** Clears the field on submit and sends one canonical, headerless pairing request. */
  function pair(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !supported || !input.current) return;
    const code = normalizePairingCode(input.current.value);
    input.current.value = '';
    setInvalid(code === null);
    if (code === null) {
      setFeedback('Enter the 16 letters and digits shown in your terminal.');
      input.current.focus();
      return;
    }
    if (run(async signal => {
      const started = Date.now();
      const result = await sendVault({ op: 'vault_pair', code }, signal);
      if (signal.aborted) return;
      const deadline = started + result.expires_in * 1000;
      attempt.current = new VaultSetupAttempt(result.ticket, deadline);
      setPhase({ stage: 'enroll', deadline });
    }, failure => {
      focusCode.current = true;
      const refused = failure === 'forbidden' || failure === 'unauthorized';
      setInvalid(refused);
      setFeedback(refused ? 'Hub could not accept this code. Check it or run the command again for a new one.'
        : failure === 'conflict' ? 'The vault state changed. Check vault status before continuing.'
        : 'Hub could not confirm the code. Run the command again for a new one, or check vault status.');
      return true;
    })) setFeedback('');
  }

  /** Spends the temporary proof once and reconciles failures by fresh pairing or a status read. */
  async function save(draft: VaultEnrollment, signal: AbortSignal) {
    const pairing = attempt.current;
    const proof = pairing?.takeTicket(Date.now());
    if (!pairing || !proof) {
      restart(expired);
      return;
    }
    attempt.current = null;
    setPhase({ stage: 'saving' });
    try {
      const { session } = await sendVault({ op: 'vault_setup', ...draft }, signal, proof);
      if (!signal.aborted) await accept(session, signal);
    } catch (failure) {
      if (signal.aborted) return;
      if (failure instanceof SecretsError && (failure.code === 'unauthorized' || failure.code === 'forbidden')) {
        restart('Hub could not use this setup authorization. Run the command again for a new code.', pairing.passkeyName);
      } else {
        unconfirmed();
      }
    }
  }

  if (phase.stage === 'saving') return <p role="status">{label('Saving passkey access…')}</p>;
  const pairing = attempt.current;
  if (phase.stage === 'enroll') return <div className="secrets-setup">
    <h3 id={verified}>{label('One-time code verified')}</h3>
    <p id={expiry} className="secrets-setup-time"><Clock size={16} aria-hidden="true" />
      {label('Setup expires at')} <time dateTime={new Date(phase.deadline).toISOString()}>
        {new Date(phase.deadline).toLocaleTimeString(tag, { timeStyle: 'medium' })}
      </time>
    </p>
    <VaultPanel busy={busy} run={(work, onError) => !!pairing && run(work, onError, pairing.signal)} setup={{
      description: `${verified} ${expiry}`,
      named: name => { if (pairing) pairing.passkeyName = name; },
      save,
      cancel: () => restart(canceled),
    }} />
  </div>;

  return <div className="secrets-setup">
    <p>{label(legacy
      ? 'Switch to a passkey and recovery code. Your secrets and access grants carry over.'
      : 'Protect your secrets with a passkey and an offline recovery code.')}</p>
    <p className="secrets-note">{label('After the service restarts, unlock the vault with your passkey or recovery code before agents can use secrets.')}</p>
    <div className="secrets-setup-instructions">
      <p>{label('On the machine running Agent Secrets, open a terminal as the service owner and run this command.')}</p>
      <div className="secrets-setup-command"><code>{initCommand}</code>
        <Button type="button" className="secrets-start" size="sm" variant="outline" onClick={copyCommand}>
          <Copy size={16} aria-hidden="true" />{label('Copy command')}
        </Button>
      </div>
      <p className="secrets-feedback web-muted" role="status">{copyStatus && label(copyStatus)}</p>
    </div>
    {!supported && <p className="secrets-note">{label('Passkeys need HTTPS or localhost and a browser and authenticator that support WebAuthn PRF.')}</p>}
    <form className="secrets-form" autoComplete="off" onSubmit={pair}>
      <label className="secrets-field"><span>{label('One-time setup code')}</span>
        <Input ref={input} data-secrets-entry data-1p-ignore="" data-lpignore="true" data-bwignore="" data-protonpass-ignore="true"
          className="secrets-setup-code" type="password" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          required placeholder="XXXX-XXXX-XXXX-XXXX" disabled={busy || !supported} aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${hint} ${errorId}` : hint} />
      </label>
      <p id={hint} className="web-muted">{label('Paste or type the code displayed in the terminal. It works once and expires in 10 minutes.')}</p>
      {feedback && <p id={errorId} className="web-warning" role="alert">{label(feedback)}</p>}
      <UnusedPasskey name={discardedName} />
      <div className="secrets-actions">
        <Button type="submit" disabled={busy || !supported}>{label(busy ? 'Working…' : 'Verify setup code')}</Button>
        {feedback && <Button variant="ghost" type="button" disabled={busy} onClick={recheck}>{label('Check vault status')}</Button>}
      </div>
    </form>
    {secondary}
  </div>;
}

/** Offers the same pairing flow from a verified legacy session. */
export function VaultSetupDialog(props: Omit<VaultSetupProps, 'legacy' | 'secondary' | 'setupRef'>) {
  const { label } = useWebText();
  const [open, setOpen] = useState(false);
  const setupRef = useRef<VaultSetupHandle>(null);
  const title = label('Set up passkey access');
  return <Dialog open={open} onOpenChange={value => {
    if (props.busy || (!value && setupRef.current?.cancelPairing())) return;
    setOpen(value);
  }}>
    <DialogTrigger asChild><Button type="button" variant="outline" disabled={props.busy}>{title}</Button></DialogTrigger>
    <DialogContent className="secrets-dialog secrets-setup-dialog" showCloseButton={false}>
      <DialogTitle>{title}</DialogTitle>
      <DialogDescription className="sr-only">{label('Switch to a passkey and recovery code. Your secrets and access grants carry over.')}</DialogDescription>
      {open && <VaultSetup {...props} legacy setupRef={setupRef} recheck={() => { setOpen(false); props.recheck(); }} secondary={
        <DialogClose asChild><Button className="secrets-start" type="button" variant="outline" disabled={props.busy}>{label('Close')}</Button></DialogClose>
      } />}
    </DialogContent>
  </Dialog>;
}
