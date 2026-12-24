/** Owner account names on the Quota page: the account id line of a card and a small inline editor.
 * Agent Quota owns the names and decides who may write; the Hub only proxies the owner's action and refreshes the page.
 * A name is untrusted text and is only ever rendered as text. */
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';
import { validLabel, type LabelWrite } from '../../packages/domain/src/index';
import { labelView, type LabelView } from '../../packages/view-model/src/index';
import { Button } from '../components/ui/button';
import { HubHttpError, type LabelList } from './client';
import { LiveContext, labelClient } from './data';
import { useWebText } from './ui';

/** Machine codes with an owner-facing explanation; anything else is "not saved". */
const EXPLAINED = new Set(['priority_writes_disabled', 'unauthorized', 'unknown_account', 'outcome_unknown', 'conflict']);

/** Outcome line of the latest write. */
type WriteStatus = { phase: 'idle' } | { phase: 'working' } | { phase: 'error'; key: string };

/** Loads the names, follows the page refresh generation and reloads after each owner action. The view is null while
 * loading, after a failure, or with an Agent Quota that lacks the methods. */
export function useLabelList() {
  const { refresh } = useContext(LiveContext);
  const [view, setView] = useState<LabelView | null>(null);
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    labelClient.list(controller.signal).then((list: LabelList) => setView(labelView(list)), () => {
      if (!controller.signal.aborted) setView(null);
    });
    return () => controller.abort();
  }, [refresh, generation]);
  return { view, reload: () => setGeneration(value => value + 1) };
}

/** The names of the page with the reload that follows a write. */
export type LabelSource = ReturnType<typeof useLabelList>;

/** The inline editor of one account's custom name; Enter saves. */
export function LabelEditor({ title, name, busy, status, onSave, onClear, onCancel }: {
  title: string; name: string | null; busy: boolean; status: ReactNode;
  onSave: (name: string) => void; onClear: (() => void) | undefined; onCancel: () => void;
}) {
  const { label } = useWebText();
  const [value, setValue] = useState(name ?? '');
  const trimmed = value.trim();
  const ok = validLabel(trimmed);
  return <form className="web-priority-editor" aria-label={label('Label edit') + ' · ' + title}
    onSubmit={event => { event.preventDefault(); if (ok && !busy) onSave(trimmed); }}>
    <label className="web-plan-field"><span>{label('Label name')}</span>
      <input className="web-priority-reason" type="text" dir="auto" maxLength={64} value={value} disabled={busy} autoFocus
        aria-invalid={trimmed !== '' && !ok || undefined} onChange={event => setValue(event.target.value)} /></label>
    {trimmed !== '' && !ok && <p className="web-warning text-sm">{label('Label invalid')}</p>}
    <div className="web-priority-actions">
      <Button type="submit" size="sm" disabled={busy || !ok} aria-busy={busy || undefined}>
        {busy && <LoaderCircle className="web-spin" aria-hidden="true" />}{busy ? label('Label saving') : label('Label save')}</Button>
      {onClear && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onClear}>{label('Label clear')}</Button>}
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>{label('Cancel')}</Button>
    </div>
    {status}
  </form>;
}

/** The muted account id under a card title with the rename button. It shows only for a named account, where the title no
 * longer says which account it is, or when the owner may rename it. */
export function LabelLine({ account, title, name, source, onSaved }: {
  account: string; title: string; name: string | null; source: LabelSource | undefined; onSaved: () => void;
}) {
  const { label } = useWebText();
  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState<WriteStatus>({ phase: 'idle' });
  const trigger = useRef<HTMLButtonElement | null>(null);
  const view = source?.view ?? null;
  const editable = view?.canWrite === true && view.accounts.includes(account);
  if (!name && !editable) return null;

  /** Closes the editor and restores keyboard focus to the rename button. */
  function close() {
    setEditing(false);
    trigger.current?.focus();
  }

  /** Sends one owner action; a stale revision reloads the names so the owner can save again. */
  async function write(input: LabelWrite) {
    if (status.phase === 'working') return;
    setStatus({ phase: 'working' });
    try {
      const result = await labelClient.write(input);
      source?.reload();
      if (result.kind === 'conflict') { setStatus({ phase: 'error', key: 'conflict' }); return; }
      setStatus({ phase: 'idle' });
      close();
      onSaved();
    } catch (failure) {
      const code = failure instanceof HubHttpError ? failure.code : 'network_unavailable';
      if (code === 'outcome_unknown') { source?.reload(); onSaved(); }
      setStatus({ phase: 'error', key: EXPLAINED.has(code) ? code : 'failed' });
    }
  }

  const statusLine = status.phase === 'error'
    ? <p className="web-warning text-sm" role="status" aria-live="polite">{label('Label error ' + status.key)}</p> : null;
  return <>
    <p className="web-plan-line">
      <span className="web-muted web-account-id">{account}</span>
      {editable && <button ref={trigger} type="button" className="web-priority-edit" aria-expanded={editing}
        aria-label={label('Label edit') + ' · ' + title} title={label('Label edit')}
        onClick={() => { setStatus({ phase: 'idle' }); setEditing(!editing); }}>
        {label('Rename')}</button>}
    </p>
    {editable && editing && <LabelEditor key={account} title={title} name={view.labels.get(account) ?? null} busy={status.phase === 'working'}
      status={statusLine} onCancel={close}
      onSave={value => void write({ action: 'set', account, label: value, expected_revision: view.revision })}
      onClear={view.labels.has(account) ? () => void write({ action: 'clear', account, expected_revision: view.revision }) : undefined} />}
  </>;
}
