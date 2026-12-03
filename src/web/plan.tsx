/** Owner plan prices on the Quota page: one compact line per account card and a small inline editor.
 * Agent Quota owns the plans and decides who may write; the Hub only proxies the owner's action and refreshes the card. */
import { useContext, useEffect, useState, type ReactNode } from 'react';
import { Pencil, LoaderCircle } from 'lucide-react';
import { PLAN_NOTE_LIMIT, planNoteBytes, validPlanPrice, type PlanPeriod, type PlanWrite } from '../../packages/domain/src/index';
import { planView, type PlanPrice, type PlanView } from '../../packages/view-model/src/index';
import { Button } from '../components/ui/button';
import { HubHttpError, type PlanList } from './client';
import { LiveContext, planClient } from './data';
import { useWebText } from './ui';

type Text = Pick<ReturnType<typeof useWebText>, 'label' | 'tag'>;

/** A price as the owner reads it: `$200/мес`, `$199,50/мес` (locale decimal separator). */
export function planPriceText(plan: Pick<PlanPrice, 'priceUsd' | 'period'>, text: Text) {
  return '$' + new Intl.NumberFormat(text.tag, { maximumFractionDigits: 2 }).format(plan.priceUsd) + text.label('Plan per ' + plan.period);
}

/** Machine codes with an owner-facing explanation; anything else is "not saved". */
const EXPLAINED = new Set(['priority_writes_disabled', 'unauthorized', 'unknown_account', 'outcome_unknown', 'conflict']);

/** Outcome line of the latest write. */
type WriteStatus = { phase: 'idle' } | { phase: 'working' } | { phase: 'error'; key: string };

/** Loads the plans, follows the page refresh generation and reloads after each owner action. */
export function usePlanList() {
  const { refresh } = useContext(LiveContext);
  const [state, setState] = useState<{ view: PlanView | null; failed: boolean }>({ view: null, failed: false });
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    planClient.list(controller.signal).then((list: PlanList) => setState({ view: planView(list), failed: false }), error => {
      if (!controller.signal.aborted) setState({ view: null, failed: true });
    });
    return () => controller.abort();
  }, [refresh, generation]);
  return { ...state, reload: () => setGeneration(value => value + 1) };
}

/** The plans of the page: null while loading, after a failure, or with an Agent Quota that lacks the methods. */
export type PlanSource = ReturnType<typeof usePlanList>;

/** The inline editor of one account's plan price. */
export function PlanEditor({ title, plan, busy, status, onSave, onClear, onCancel }: {
  title: string; plan: PlanPrice | null; busy: boolean; status: ReactNode;
  onSave: (priceUsd: number, note: string) => void; onClear: (() => void) | undefined; onCancel: () => void;
}) {
  const text = useWebText();
  const { label } = text;
  const [price, setPrice] = useState(plan ? String(plan.priceUsd) : '');
  const [note, setNote] = useState(plan?.note ?? '');
  const value = Number(price);
  const priceOk = price.trim() !== '' && validPlanPrice(value);
  const noteBytes = planNoteBytes(note.trim());
  return <div className="web-priority-editor" role="group" aria-label={label('Plan edit') + ' · ' + title}>
    <label className="web-plan-field"><span>{label('Plan price')}</span>
      <input className="web-priority-reason" type="number" inputMode="decimal" min="0.01" max="10000" step="0.01" value={price}
        disabled={busy} aria-invalid={price.trim() !== '' && !priceOk || undefined}
        onChange={event => setPrice(event.target.value)} /></label>
    <label className="web-plan-field"><span>{label('Plan note')}</span>
      <input className="web-priority-reason" type="text" maxLength={PLAN_NOTE_LIMIT} value={note} disabled={busy}
        aria-invalid={noteBytes < 0 || noteBytes > PLAN_NOTE_LIMIT || undefined} onChange={event => setNote(event.target.value)} /></label>
    <div className="web-priority-actions">
      <Button type="button" size="sm" disabled={busy || !priceOk || noteBytes < 0 || noteBytes > PLAN_NOTE_LIMIT} aria-busy={busy || undefined}
        onClick={() => onSave(value, note.trim())}>
        {busy && <LoaderCircle className="web-spin" aria-hidden="true" />}{busy ? label('Plan saving') : label('Plan save')}</Button>
      {onClear && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onClear}>{label('Plan clear')}</Button>}
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>{label('Cancel')}</Button>
    </div>
    {status}
  </div>;
}

/** The plan line of one account card: «Подписка: $200/мес» or a muted "not set", with the editor behind a small button.
 * The stored plan of `plan_list` wins over the plan the snapshot carries; a just-saved plan shows before the list reloads. */
export function PlanLine({ account, title, view, snapshotPlan, reload, onSaved }: {
  account: string; title: string; view: PlanView | null; snapshotPlan: PlanPrice | null | undefined; reload: () => void; onSaved: () => void;
}) {
  const text = useWebText();
  const { label } = text;
  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState<WriteStatus>({ phase: 'idle' });
  const [applied, setApplied] = useState<{ plan: PlanPrice | null; revision: number } | null>(null);
  const stored = view?.plans.get(account) ?? null;
  const plan = applied && (view === null || view.revision < applied.revision) ? applied.plan : stored ?? snapshotPlan ?? null;
  const editable = view?.canWrite === true && view.accounts.includes(account);

  /** Sends one owner action; a stale revision reloads the plans so the owner can save again. */
  async function write(input: PlanWrite) {
    if (status.phase === 'working') return;
    setStatus({ phase: 'working' });
    try {
      const result = await planClient.write(input);
      reload();
      if (result.kind === 'conflict') { setStatus({ phase: 'error', key: 'conflict' }); return; }
      const saved = result.value.plan;
      setApplied({ plan: saved ? { priceUsd: saved.price_usd, period: saved.period, note: saved.note ?? null, setAt: saved.set_at, revision: saved.revision } : null,
        revision: result.value.plan_revision });
      setStatus({ phase: 'idle' });
      setEditing(false);
      onSaved();
    } catch (failure) {
      const code = failure instanceof HubHttpError ? failure.code : 'network_unavailable';
      if (code === 'outcome_unknown') { reload(); onSaved(); }
      setStatus({ phase: 'error', key: EXPLAINED.has(code) ? code : 'failed' });
    }
  }

  const statusLine = status.phase === 'error'
    ? <p className="web-warning text-sm" role="status" aria-live="polite">{label('Plan error ' + status.key)}</p> : null;
  return <>
    <p className="web-plan-line" data-set={plan ? true : undefined}>
      <span>{label('Plan label')}</span>
      {plan ? <span className="web-plan-price" title={plan.note || undefined}>{planPriceText(plan, text)}</span>
        : <span className="web-muted">{label('Plan unset')}</span>}
      {editable && <button type="button" className="web-priority-edit" aria-expanded={editing}
        aria-label={label('Plan edit') + ' · ' + title} title={label('Plan edit')}
        onClick={() => { setStatus({ phase: 'idle' }); setEditing(editing ? false : true); }}>
        <Pencil size={16} aria-hidden="true" /></button>}
    </p>
    {editable && editing && <PlanEditor key={account} title={title} plan={stored ?? snapshotPlan ?? null} busy={status.phase === 'working'}
      status={statusLine} onCancel={() => setEditing(false)}
      onSave={(priceUsd, note) => void write({ action: 'set', account, price_usd: priceUsd, period: 'month', note: note || null, expected_revision: view.revision })}
      onClear={plan ? () => void write({ action: 'clear', account, expected_revision: view.revision }) : undefined} />}
  </>;
}
