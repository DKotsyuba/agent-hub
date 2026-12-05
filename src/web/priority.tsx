/** Owner priority controls on the Quota page: a chip per provider row, a small inline editor and the change history.
 * Agent Quota owns the rules and decides who may write; the Hub only proxies the owner's action and refreshes the order. */
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';
import { PRIORITY_MULTIPLIERS, type PriorityAuditEntry, type PriorityExpiry, type PriorityRule } from '../../packages/domain/src/index';
import { accountTitle, activePriority, priorityState, priorityView, type PaceOrderProviderView, type PriorityRuleView,
  type PriorityState, type PriorityView } from '../../packages/view-model/src/index';
import { Button } from '../components/ui/button';
import { HubHttpError, type PriorityList, type PriorityWrite } from './client';
import { LiveContext, priorityClient } from './data';
import { QuotaOrder, type QuotaOrderRow } from './pace';
import { useWebText } from './ui';

type Text = Pick<ReturnType<typeof useWebText>, 'label' | 'tag'>;

/** A factor as the owner reads it: `×2`, `×0.75` (locale decimal separator). */
export function priorityFactor(multiplier: number, tag: string) {
  return '×' + new Intl.NumberFormat(tag, { maximumFractionDigits: 2 }).format(multiplier);
}

/** Local HH:MM for a time today, otherwise a short date with HH:MM. Seconds since the epoch. */
export function priorityTime(seconds: number, now: number, tag: string) {
  const at = new Date(seconds * 1000), today = new Date(now * 1000);
  const sameDay = at.getFullYear() === today.getFullYear() && at.getMonth() === today.getMonth() && at.getDate() === today.getDate();
  return new Intl.DateTimeFormat(tag, sameDay ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
    : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
}

/** Names what a rule state does: `×2`, «не использовать» or «обычный». */
export function priorityStateText(state: PriorityState, text: Text) {
  return state.kind === 'multiplier' ? priorityFactor(state.multiplier, text.tag) : text.label(state.kind === 'excluded' ? 'Priority excluded' : 'Priority normal');
}

/** How long a rule lasts: «до 04:59» or «навсегда». */
export function priorityExpiryText(rule: Pick<PriorityRuleView, 'expiresAt'>, now: number, text: Text) {
  return rule.expiresAt === null ? text.label('Priority forever')
    : text.label('Priority until').replace('{time}', () => priorityTime(rule.expiresAt!, now, text.tag));
}

/** The active rule next to a provider name, e.g. "×2 · до 04:59" or "не использовать · навсегда". */
export function PriorityChip({ rule, now }: { rule: PriorityRuleView; now: number }) {
  const text = useWebText();
  const value = priorityStateText(rule.state, text) + ' · ' + priorityExpiryText(rule, now, text);
  return <span className="web-priority-chip" data-kind={rule.state.kind} title={rule.reason ? value + ' · ' + rule.reason : value}>{value}</span>;
}

/** A local choice in the editor: a factor or an exclusion. */
type Choice = number | 'excluded';

/** The inline editor of one provider rule. */
export function PriorityEditor({ title, rule, untilResetAt, now, busy, status, onSave, onClear, onCancel }: {
  title: string; now: number; rule: PriorityRuleView | undefined; untilResetAt: number | null; busy: boolean; status: ReactNode;
  onSave: (choice: Choice, expiry: PriorityExpiry, reason: string) => void; onClear: (() => void) | undefined; onCancel: () => void;
}) {
  const text = useWebText();
  const { label } = text;
  const current = rule?.active ? rule.state : undefined;
  const [choice, setChoice] = useState<Choice | null>(current?.kind === 'excluded' ? 'excluded' : current?.kind === 'multiplier' ? current.multiplier : null);
  const resetKnown = untilResetAt !== null;
  const [expiry, setExpiry] = useState<PriorityExpiry>(rule?.active && (rule.expiry !== 'until_reset' || resetKnown) ? rule.expiry : resetKnown ? 'until_reset' : 'day');
  const [reason, setReason] = useState(rule?.active ? rule.reason ?? '' : '');
  const option = (selected: boolean, onClick: () => void, children: ReactNode, disabled = false) =>
    <button type="button" role="radio" aria-checked={selected} className="web-priority-option" disabled={busy || disabled} onClick={onClick}>{children}</button>;
  return <div className="web-priority-editor" role="group" aria-label={label('Priority edit') + ' · ' + title}>
    <div className="web-priority-options" role="radiogroup" aria-label={label('Priority factor')}>
      {PRIORITY_MULTIPLIERS.map(value => <span key={value} className="contents">
        {option(choice === value, () => setChoice(value), priorityFactor(value, text.tag))}</span>)}
      {option(choice === 'excluded', () => setChoice('excluded'), label('Priority excluded'))}
    </div>
    <div className="web-priority-options" role="radiogroup" aria-label={label('Priority expiry')}>
      {option(expiry === 'until_reset', () => setExpiry('until_reset'), resetKnown ? label('Priority expiry until_reset') + ' · '
        + priorityTime(untilResetAt!, now, text.tag) : label('Priority expiry until_reset'), !resetKnown)}
      {option(expiry === 'day', () => setExpiry('day'), label('Priority expiry day'))}
      {option(expiry === 'forever', () => setExpiry('forever'), label('Priority expiry forever'))}
    </div>
    <input className="web-priority-reason" type="text" maxLength={120} value={reason} disabled={busy}
      placeholder={label('Priority reason')} aria-label={label('Priority reason')} onChange={event => setReason(event.target.value)} />
    <div className="web-priority-actions">
      <Button type="button" size="sm" disabled={busy || choice === null} aria-busy={busy || undefined}
        onClick={() => choice !== null && onSave(choice, expiry, reason)}>
        {busy && <LoaderCircle className="web-spin" aria-hidden="true" />}{busy ? label('Priority saving') : label('Priority save')}</Button>
      {onClear && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onClear}>{label('Priority clear')}</Button>}
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>{label('Cancel')}</Button>
    </div>
    {status}
  </div>;
}

/** Old → new of one audit entry, with the new rule's expiry and reason. */
function historyLine(entry: PriorityAuditEntry, now: number, text: Text) {
  const state = (rule: PriorityRule | null) => priorityStateText(priorityState(rule), text);
  const parts = [state(entry.old) + ' → ' + (entry.action === 'clear' ? text.label('Priority cleared') : state(entry.new))];
  if (entry.new) parts.push(priorityExpiryText({ expiresAt: entry.new.expires_at }, now, text) + (entry.expired ? ' (' + text.label('Priority expired') + ')' : ''));
  if (entry.new?.reason) parts.push(entry.new.reason);
  return parts.join(' · ');
}

/** The last audit entries, loaded when the disclosure opens and again after each change. */
export function PriorityHistory({ revision, now, entries, onOpen }: {
  revision: number; now: number; entries: PriorityAuditEntry[] | null | 'error'; onOpen: (revision: number) => void;
}) {
  const text = useWebText();
  const { label } = text;
  const [open, setOpen] = useState(false);
  useEffect(() => { if (open) onOpen(revision); }, [open, revision]); // eslint-disable-line react-hooks/exhaustive-deps
  return <details className="web-expand web-priority-history" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{label('Priority history')}</summary>
    {entries === 'error' ? <p className="web-muted">{label('Priority unavailable')}</p>
      : entries === null ? <p className="web-muted"><LoaderCircle className="web-spin inline" size={14} aria-hidden="true" /></p>
      : entries.length === 0 ? <p className="web-muted">{label('Priority history empty')}</p>
      : <ol>{entries.map(entry => <li key={entry.id}>
        <time dateTime={new Date(entry.at * 1000).toISOString()}>{priorityTime(entry.at, now, text.tag)}</time>
        {' · '}<strong>{label(accountTitle(entry.provider, [entry.provider]))}</strong>{' · '}{historyLine(entry, now, text)}</li>)}</ol>}
  </details>;
}

/** Outcome line of the latest write. */
type WriteStatus = { phase: 'idle' } | { phase: 'working' } | { phase: 'error'; key: string };

/** Machine codes with an owner-facing explanation; anything else is "not saved". */
const EXPLAINED = new Set(['reset_unavailable', 'priority_writes_disabled', 'unauthorized', 'unknown_provider', 'outcome_unknown', 'conflict']);

/** Loads the rules, follows the page refresh generation and reloads after each owner action. */
function usePriorityList() {
  const { refresh } = useContext(LiveContext);
  const [state, setState] = useState<{ list: PriorityList | null; error: string | null }>({ list: null, error: null });
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    priorityClient.list(controller.signal).then(list => setState({ list, error: null }), error => {
      if (!controller.signal.aborted) setState(current => ({ list: current.list, error: error instanceof HubHttpError ? error.code : 'source_unavailable' }));
    });
    return () => controller.abort();
  }, [refresh, generation]);
  return { ...state, reload: () => setGeneration(value => value + 1) };
}

/** The quota-only order with the owner's priority controls. Without a priority read the order shows unchanged. */
export function QuotaPriorityOrder({ order, now }: { order: PaceOrderProviderView[]; now: number }) {
  const text = useWebText();
  const { label } = text;
  const { requestRefresh } = useContext(LiveContext);
  const { list, error, reload } = usePriorityList();
  const [editing, setEditing] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [status, setStatus] = useState<WriteStatus>({ phase: 'idle' });
  const [history, setHistory] = useState<PriorityAuditEntry[] | null | 'error'>(null);
  const historyFor = useRef(-1);
  const view: PriorityView | null = list && priorityView(list, now);

  /** Closes the editor and restores keyboard focus to its priority chip. */
  function closeEditor() {
    setEditing(null);
    trigger.current?.focus();
  }

  /** Sends one owner action; a stale revision reloads the rules so the owner can save again. */
  async function write(input: PriorityWrite) {
    if (status.phase === 'working') return;
    setStatus({ phase: 'working' });
    try {
      const result = await priorityClient.write(input);
      reload();
      if (result.kind === 'conflict') { setStatus({ phase: 'error', key: 'conflict' }); return; }
      setStatus({ phase: 'idle' });
      closeEditor();
      requestRefresh?.();
    } catch (failure) {
      const code = failure instanceof HubHttpError ? failure.code : 'network_unavailable';
      if (code === 'outcome_unknown') { reload(); requestRefresh?.(); }
      setStatus({ phase: 'error', key: EXPLAINED.has(code) ? code : 'failed' });
    }
  }

  /** Loads the newest audit page once per revision while the history is open. */
  function loadHistory(revision: number) {
    if (historyFor.current === revision) return;
    historyFor.current = revision;
    priorityClient.audit().then(page => setHistory(page.entries), () => { historyFor.current = -1; setHistory('error'); });
  }

  const statusLine = status.phase === 'error'
    ? <p className="web-warning text-sm" role="status" aria-live="polite">{label('Priority error ' + status.key)}</p> : null;
  const row = (provider: string): QuotaOrderRow => {
    const active = activePriority(view, provider);
    const title = label(accountTitle(provider, [provider]));
    const rule = view?.rules.get(provider);
    return {
      chip: !view?.canWrite && active && <PriorityChip rule={active} now={now} />,
      action: view?.canWrite && <button type="button" className="web-priority-chip web-priority-trigger" aria-expanded={editing === provider}
        aria-disabled={status.phase === 'working' || undefined}
        aria-label={label('Priority edit') + ' · ' + title} title={label('Priority edit')}
        onClick={event => { if (status.phase === 'working') return; trigger.current = event.currentTarget; setStatus({ phase: 'idle' }); setEditing(editing === provider ? null : provider); }}>
        {active ? <PriorityChip rule={active} now={now} /> : priorityFactor(1, text.tag)}</button>,
      below: view?.canWrite && editing === provider && <PriorityEditor key={provider} title={title} rule={rule}
        untilResetAt={view.providers.find(item => item.provider === provider)?.untilResetAt ?? null} now={now} busy={status.phase === 'working'}
        status={statusLine} onCancel={closeEditor}
        onSave={(choice, expiry, reason) => void write({ action: 'set', provider, multiplier: choice === 'excluded' ? null : choice,
          excluded: choice === 'excluded', expiry, reason: reason.trim() || null, expected_revision: view.revision })}
        onClear={rule ? () => void write({ action: 'clear', provider, expected_revision: view.revision }) : undefined} />,
    };
  };
  const notice = view && !view.canWrite ? <p className="web-muted web-priority-hint">
    {label(view.writesEnabled ? 'Priority read-only unauthorized' : 'Priority read-only disabled')}</p>
    : !view && error && error !== 'unsupported_capability' ? <p className="web-muted web-priority-hint">{label('Priority unavailable')}</p> : null;
  return <QuotaOrder order={order} row={row} notice={notice}
    footer={view && <PriorityHistory revision={view.revision} now={now} entries={history} onOpen={loadHistory} />} />;
}
