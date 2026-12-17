/** Passkey and recovery controls for the owner-only Secrets view. */
import { useEffect, useEffectEvent, useRef, useState, type FormEvent, type RefObject } from 'react';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '../components/ui/dialog';
import { useWebText } from './ui';
import { canUsePasskeys, confirmVaultPasskey, createVaultPasskey, newRecoveryCode, PasskeyError, readVaultPasskey, secureVaultContext, type NewVaultPasskey } from './secrets-passkey';
import { vaultHex, type VaultChange, type VaultEnrollment } from './secrets-vault-client';
import type { SecretError } from './secrets-client';

/** Fixed error codes from native prompts or the guarded Secrets endpoint. */
export type VaultFailure = SecretError | PasskeyError['code'];

/** Shares the Secrets request lock, optionally releasing it when the operation's scope aborts. */
export type VaultRun = (work: (signal: AbortSignal) => Promise<void>, onError?: (code: VaultFailure) => boolean | void, scope?: AbortSignal) => boolean;

/** Ephemeral ID and derived key from the first enrollment assertion. */
type Enrollment = Pick<VaultEnrollment, 'id' | 'key'>;
/** Steps within an open management dialog. */
type PanelStep = 'menu' | 'backup' | 'create' | 'first' | 'verify' | 'remove';

/** Controls for inventory and changes in a verified vault session. */
type VaultManagement = {
  load: (signal: AbortSignal) => Promise<string[]>;
  change: (request: VaultChange, signal: AbortSignal) => Promise<void>;
};

/** Shared recovery and passkey prompts in either enrollment or management. */
type VaultPanelProps = { busy: boolean; run: VaultRun } & (
  | { management: VaultManagement; setup?: never }
  | { management?: never; setup: VaultPanelSetup }
);

/** Callbacks for paired enrollment, including the public name of the credential created in the browser. */
type VaultPanelSetup = {
  description: string;
  named: (name: string) => void;
  save: (draft: VaultEnrollment, signal: AbortSignal) => Promise<void>;
  cancel: () => void;
};

/** Clears an uncontrolled recovery field as soon as the draft is read. */
function takeCode(input: HTMLInputElement | null): string {
  const code = input?.value.trim() ?? '';
  if (input) input.value = '';
  return code;
}

/** Recovery codes use explicit entry, without password or OTP autofill semantics. */
function RecoveryInput({ input, caption, disabled }: { input: RefObject<HTMLInputElement | null>; caption: string; disabled: boolean }) {
  return <label className="secrets-field"><span>{caption}</span>
    <Input ref={input} data-secrets-recovery type="text" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
      data-1p-ignore="" data-lpignore="true" data-bwignore="" data-protonpass-ignore="true"
      className="secrets-recovery-input" maxLength={96} required disabled={disabled} />
  </label>;
}

/** Renders entry by a user-selected passkey or an offline recovery code. */
export function VaultUnlock({ locked, busy, unlock }: { locked: boolean; busy: boolean; unlock: (getKey: (signal: AbortSignal) => Promise<string>) => void }) {
  const { label } = useWebText();
  const [recovery, setRecovery] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => { if (recovery) input.current?.focus(); }, [recovery]);

  /** Blanks the draft and submits only an exact 32-byte code. */
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = takeCode(input.current);
    setInvalid(!vaultHex(code));
    if (vaultHex(code)) unlock(async () => code);
    else input.current?.focus();
  }

  return <>
    {locked && <p className="secrets-note">{label('The vault is locked. Agents cannot access secrets until you unlock it.')}</p>}
    {!canUsePasskeys() && <p className="web-muted">{label('Passkeys need HTTPS or localhost and a browser and authenticator that support WebAuthn PRF.')}</p>}
    <div className="secrets-actions">
      <Button data-secrets-entry disabled={busy || !canUsePasskeys()} type="button" onClick={() => unlock(async signal => (await readVaultPasskey(signal)).key)}>
        {label('Use a passkey')}
      </Button>
      <Button disabled={busy || !secureVaultContext()} data-secrets-entry variant="outline" type="button"
        aria-expanded={recovery} onClick={event => {
          if (recovery) event.currentTarget.focus();
          setInvalid(false);
          setRecovery(open => !open);
        }}>
        {label('Use recovery code')}
      </Button>
    </div>
    {recovery && <form className="secrets-form" autoComplete="off" onSubmit={submit}>
      <p className="web-muted">{label('Lost your passkey? Unlock with your saved recovery code, then add a replacement in Manage passkeys.')}</p>
      <RecoveryInput input={input} caption={label('Recovery code')} disabled={busy} />
      {invalid && <p className="web-warning" role="alert">{label('Enter the 64-character lowercase hexadecimal recovery code.')}</p>}
      <Button type="submit" disabled={busy}>{label('Unlock with recovery code')}</Button>
    </form>}
  </>;
}

/** Opens passkey management for an authenticated vault session. */
export function VaultAccess({ busy, run, ...management }: VaultManagement & { busy: boolean; run: VaultRun }) {
  const { label } = useWebText();
  const [open, setOpen] = useState(false);
  const title = label('Manage passkeys');
  return <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value); }}>
    <DialogTrigger asChild><Button type="button" variant="outline" disabled={busy}>{title}</Button></DialogTrigger>
    <DialogContent className="secrets-dialog" showCloseButton={false}>
      <DialogTitle>{title}</DialogTitle>
      <DialogDescription>{label('Add a replacement before removing a lost passkey. Keep your recovery code offline so you can regain access.')}</DialogDescription>
      {open && <VaultPanel busy={busy} run={run} management={management} />}
    </DialogContent>
  </Dialog>;
}

/** Displays a distinct prefix for each digest, extending it if two prefixes match. */
function keyLabel(id: string, ids: string[]): string {
  let length = 12;
  while (ids.some(other => other !== id && other.startsWith(id.slice(0, length)))) length += 4;
  return id.slice(0, length);
}

/** Owns ephemeral recovery and PRF drafts for a paired enrollment or management session. */
export function VaultPanel({ management, busy, run, setup }: VaultPanelProps) {
  const { label } = useWebText();
  const [step, setStep] = useState<PanelStep>('menu');
  const [ids, setIds] = useState<string[] | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [discardedName, setDiscardedName] = useState('');
  const recovery = useRef('');
  const credential = useRef<NewVaultPasskey | undefined>(undefined);
  const first = useRef<Enrollment | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const startButton = useRef<HTMLButtonElement>(null);

  /** Loads fresh digests on entry without replaying any change. */
  const initialize = useEffectEvent(readKeys);

  useEffect(() => {
    initialize();
    return () => {
      recovery.current = '';
      credential.current = undefined;
      first.current = undefined;
    };
  }, []);

  useEffect(() => { heading.current?.focus(); }, [step]);

  useEffect(() => {
    if (step === 'menu' && !busy) startButton.current?.focus();
  }, [step, busy]);

  /** Drops the entire draft, including any earlier PRF result. */
  function clearDraft() {
    recovery.current = '';
    credential.current = undefined;
    first.current = undefined;
    takeCode(input.current);
  }

  /** Maps fixed codes to dialog-local feedback, leaving session revocation to the parent. */
  function fail(code: VaultFailure): boolean {
    if (code === 'unauthorized' || code === 'forbidden') return false;
    setError(code === 'passkey_cancelled' ? 'The browser did not complete the passkey prompt. Try again.'
      : code === 'passkey_selection' ? 'You selected a different passkey. Select the newly created passkey shown above.'
      : code === 'passkey_prf' ? 'This passkey did not return a consistent PRF result. Try a different passkey or authenticator.'
      : code === 'passkey_unavailable' ? 'Passkeys need HTTPS or localhost and a browser and authenticator that support WebAuthn PRF.'
      : code === 'conflict' ? 'The vault refused the change because its current state does not allow it.'
      : 'Hub could not complete the request. Check the vault state before trying again.');
    if (code === 'passkey_prf' && credential.current) {
      setNotice('If you cancel setup, you can discard the unused passkey shown above from your passkey provider.');
    }
    return true;
  }

  /** Starts an operation only for the current dialog and clears old feedback. */
  function start(work: (signal: AbortSignal) => Promise<void>, onError = fail) {
    if (run(work, onError)) {
      setError('');
      setNotice('');
    }
  }

  /** Reads the current passkey inventory without making a change. */
  function readKeys() {
    if (!management) return;
    start(async signal => {
      const current = await management.load(signal);
      if (!signal.aborted) setIds(current);
    });
  }

  /** Generates a recovery code only after the owner has opted into a backup flow. */
  function beginBackup() {
    clearDraft();
    recovery.current = newRecoveryCode();
    setError('');
    setNotice('');
    setStep('backup');
  }

  /** Applies a change once and refreshes the passkey inventory after confirmed success. */
  async function apply(request: VaultChange, signal: AbortSignal) {
    if (!management) return;
    setStep('menu');
    if (request.op !== 'vault_recovery') setIds(null);
    await management.change(request, signal);
    if (signal.aborted) return;
    setNotice('Changes saved.');
    if (request.op === 'vault_recovery') return;
    const current = await management.load(signal);
    if (!signal.aborted) setIds(current);
  }

  /** Verifies the saved copy by exact re-entry before continuing setup or rotating recovery. */
  function confirmBackup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (takeCode(input.current) !== recovery.current) {
      setError('The recovery codes do not match. Enter the saved code again.');
      input.current?.focus();
      return;
    }
    if (setup) {
      setError('');
      setStep('create');
    } else {
      start(signal => {
        const code = recovery.current;
        clearDraft();
        return apply({ op: 'vault_recovery', recovery: code }, signal);
      }, code => {
        setNotice('Keep the newly saved code and your previous code until you can verify which one works.');
        return fail(code);
      });
    }
  }

  /** Starts each WebAuthn prompt from the current step's button and verifies the selected credential before sending any change. */
  function enroll() {
    start(async signal => {
      if (step === 'create') {
        const created = await createVaultPasskey(signal);
        if (signal.aborted) return;
        credential.current = created;
        setup?.named(created.name);
        setStep('first');
        return;
      }
      if (!credential.current) throw new PasskeyError('passkey_prf');
      if (step === 'first') {
        const result = await readVaultPasskey(signal, credential.current.rawId);
        if (signal.aborted) return;
        first.current = result;
        setStep('verify');
        return;
      }
      if (!first.current) throw new PasskeyError('passkey_prf');
      const result = await confirmVaultPasskey(signal, first.current);
      if (signal.aborted) return;
      const code = recovery.current;
      clearDraft();
      if (setup) await setup.save({ ...result, recovery: code }, signal);
      else await apply({ op: 'vault_add', ...result }, signal);
    });
  }

  const prompt = step === 'create' ? 'Create a discoverable passkey'
    : step === 'first' ? 'Check the new passkey' : 'Check it again and save';
  return <div className="secrets-form">
    {step === 'menu' && setup && <>
      {!canUsePasskeys() && <p className="secrets-note">{label('Passkeys need HTTPS or localhost and a browser and authenticator that support WebAuthn PRF.')}</p>}
      <Button ref={startButton} aria-describedby={setup.description} className="secrets-start" type="button"
        disabled={busy || !canUsePasskeys()} onClick={beginBackup}>{label('Generate recovery code')}</Button>
    </>}
    {step === 'menu' && management && <>
      <h3 ref={heading} tabIndex={-1}>{label('Registered passkeys')}</h3>
      {ids && <ul className="secrets-passkeys">
        {ids.map(id => <li key={id}>
          <span>{label('Passkey')} <code>{keyLabel(id, ids)}</code></span>
          {ids.length > 1 && <Button type="button" variant="outline" disabled={busy}
            aria-label={label('Remove passkey') + ' ' + keyLabel(id, ids)} onClick={() => {
              setError(''); setNotice(''); setTarget(id); setStep('remove');
            }}>{label('Remove')}</Button>}
        </li>)}
      </ul>}
      {!canUsePasskeys() && <p className="secrets-note">{label('Passkeys need HTTPS or localhost and a browser and authenticator that support WebAuthn PRF.')}</p>}
      {ids?.length === 1 && <p className="web-muted">{label('Add a second passkey before removing this one.')}</p>}
      {ids?.length === 8 && <p className="web-muted">{label('You can keep up to eight passkeys.')}</p>}
      <div className="secrets-actions secrets-management-actions">
        <Button type="button" variant="outline" disabled={busy} onClick={readKeys}>{label(ids ? 'Refresh passkeys' : 'Show passkeys')}</Button>
        <Button type="button" variant="outline" disabled={busy || !ids || ids.length >= 8 || !canUsePasskeys()} onClick={() => {
          setError(''); setNotice(''); setStep('create');
        }}>{label('Add passkey')}</Button>
        <Button type="button" variant="outline" disabled={busy || !secureVaultContext()} onClick={beginBackup}>{label('Replace recovery code')}</Button>
      </div>
    </>}
    {step === 'backup' && <form className="secrets-form" autoComplete="off" onSubmit={confirmBackup}>
      <h3 ref={heading} tabIndex={-1}>{label('Save your recovery code offline')}</h3>
      <p className="secrets-note">{label('Anyone with this code can unlock the vault. Save it somewhere you can access if you lose your passkeys, then enter your saved copy below.')}</p>
      {!setup && <p>{label('Saving the replacement disables the previous code and signs out other sessions.')}</p>}
      <code className="secrets-command">{recovery.current}</code>
      <RecoveryInput input={input} caption={label('Re-enter saved recovery code')} disabled={busy} />
      <Button className="secrets-start" type="submit" disabled={busy}>{label(setup ? 'Confirm backup and continue' : 'Save new recovery code')}</Button>
    </form>}
    {(step === 'create' || step === 'first' || step === 'verify') && <>
      <h3 ref={heading} tabIndex={-1}>{label(prompt)}</h3>
      <p>{label(step === 'create' ? 'Choose a passkey provider you can use on this Hub hostname.'
        : 'Select the newly created passkey in the browser prompt.')}{credential.current && <> <strong>{credential.current.name}</strong></>}</p>
      <Button className="secrets-start" type="button" disabled={busy} onClick={enroll}>{label(prompt)}</Button>
    </>}
    {step === 'remove' && target && ids && <>
      <h3 ref={heading} tabIndex={-1}>{label('Remove passkey')} <code>{keyLabel(target, ids)}</code></h3>
      <p>{label('This passkey will no longer unlock the vault. Other sessions will be signed out. Make sure a remaining passkey or your recovery code is available.')}</p>
      <Button className="secrets-start" type="button" variant="destructive" disabled={busy}
        onClick={() => start(signal => apply({ op: 'vault_remove', id: target }, signal))}>{label('Confirm removal')}</Button>
    </>}
    {error && <p className="web-warning" role="alert">{label(error)}</p>}
    <UnusedPasskey name={discardedName} />
    <p className="secrets-feedback" role="status">{busy ? label('Working…') : notice && label(notice)}</p>
    <div className="secrets-actions">
      {step !== 'menu' && <Button type="button" variant="outline" disabled={busy} onClick={() => {
        if (setup && credential.current) setDiscardedName(credential.current.name);
        clearDraft(); setTarget(null); setStep('menu'); setError('');
      }}>{label('Back')}</Button>}
      {setup ? <Button type="button" variant="outline" disabled={busy} onClick={setup.cancel}>{label('Cancel setup')}</Button>
        : <DialogClose asChild><Button type="button" variant="outline" disabled={busy}>{label('Close')}</Button></DialogClose>}
    </div>
  </div>;
}

/** Names an unsaved credential the owner can remove from their passkey provider. */
export function UnusedPasskey({ name }: { name: string }) {
  const { label } = useWebText();
  return name ? <p className="secrets-note" role="status">{label('You can remove this unused passkey from your passkey provider.')} <strong>{name}</strong></p> : null;
}

/** Separates global vault lock from tab sign-out and explains the impact on agents. */
export function VaultLock({ busy, lock }: { busy: boolean; lock: () => void }) {
  const { label } = useWebText();
  return <Dialog>
    <DialogTrigger asChild><Button type="button" variant="outline" disabled={busy}>{label('Lock vault for everyone')}</Button></DialogTrigger>
    <DialogContent className="secrets-dialog" showCloseButton={false}>
      <DialogTitle>{label('Lock vault for everyone')}</DialogTitle>
      <DialogDescription>{label('This signs out all Hub sessions. Agents cannot access secrets until the vault is unlocked again.')}</DialogDescription>
      <div className="secrets-actions">
        <DialogClose asChild><Button type="button" variant="outline">{label('Cancel')}</Button></DialogClose>
        <DialogClose asChild><Button type="button" variant="destructive" disabled={busy} onClick={lock}>{label('Confirm vault lock')}</Button></DialogClose>
      </div>
    </DialogContent>
  </Dialog>;
}
