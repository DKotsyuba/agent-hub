/** Owner priority controls on the Quota page: a chip per provider row, a switch per model, small inline editors and the change history.
 * Agent Quota owns the rules and decides who may write; the Hub only proxies the owner's action and refreshes the order. */
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Loading } from './loading';
import { LoaderCircle } from 'lucide-react';
import { PRIORITY_MULTIPLIERS, type PriorityAuditEntry, type PriorityExpiry, type PriorityRule } from '../../packages/domain/src/index';
import { accountTitle, activePriority, modelSwitch, priorityState, priorityView, type ModelSwitch, type PaceOrderProviderView, type PriorityRuleView,
  type PriorityState, type PriorityView, type QuotaNames } from '../../packages/view-model/src/index';
import { modelTitle } from './model';
import { Button } from '../components/ui/button';
import { HubHttpError, type PriorityList, type PriorityWrite } from './client';
import { LiveContext, priorityClient } from './data';
import { QuotaOrder, type QuotaOrderRow } from './pace';
import { InfoDialog, InfoSection, useWebText } from './ui';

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

/** How a model reads: «вкл.», «выкл. · до 04:59», «выкл. · навсегда» or «выкл. · правило провайдера». The provider rule wins. */
export function modelSwitchText({ rule, providerRule }: ModelSwitch, now: number, text: Text) {
  if (providerRule) return text.label('Model off') + ' · ' + text.label('Model off provider');
  return rule ? text.label('Model off') + ' · ' + priorityExpiryText(rule, now, text) : text.label('Model on');
}

/** The inline editor of one model: how long to switch it off, or switch it back on. */
export function ModelSwitchEditor({ title, state, now, busy, status, onOff, onOn, onCancel }: {
  title: string; state: ModelSwitch; now: number; busy: boolean; status: ReactNode;
  onOff: (expiry: 'day' | 'forever') => void; onOn: (() => void) | undefined; onCancel: () => void;
}) {
  const text = useWebText();
  const { label } = text;
  const [expiry, setExpiry] = useState<'day' | 'forever'>(state.rule?.expiry === 'forever' ? 'forever' : 'day');
  const option = (value: 'day' | 'forever') => <button type="button" role="radio" aria-checked={expiry === value} className="web-priority-option"
    disabled={busy} onClick={() => setExpiry(value)}>{label('Model expiry ' + value)}</button>;
  return <div className="web-priority-editor" role="group" aria-label={label('Model switch') + ' · ' + title}>
    {state.providerRule && <p className="web-warning text-sm">{label('Model provider wins')
      .replace('{expiry}', () => priorityExpiryText(state.providerRule!, now, text))}</p>}
    {state.rule && <p className="web-muted text-sm">{label('Model switched off').replace('{expiry}', () => priorityExpiryText(state.rule!, now, text))}</p>}
    <div className="web-priority-options" role="radiogroup" aria-label={label('Priority expiry')}>{option('day')}{option('forever')}</div>
    <div className="web-priority-actions">
      <Button type="button" size="sm" disabled={busy} aria-busy={busy || undefined} onClick={() => onOff(expiry)}>
        {busy && <LoaderCircle className="web-spin" aria-hidden="true" />}{busy ? label('Priority saving') : label('Model switch off')}</Button>
      {onOn && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onOn}>{label('Model switch on')}</Button>}
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>{label('Cancel')}</Button>
    </div>
    {status}
  </div>;
}

/** Old → new of one audit entry, with the new rule's expiry and reason. */
function historyLine(entry: PriorityAuditEntry, now: number, text: Text) {
  const state = (rule: PriorityRule | null) => entry.model === undefined ? priorityStateText(priorityState(rule), text)
    : text.label(rule ? 'Model off' : 'Model on');
  const parts = [state(entry.old) + ' → ' + (entry.action === 'clear' && entry.model === undefined ? text.label('Priority cleared') : state(entry.new))];
  if (entry.new) parts.push(priorityExpiryText({ expiresAt: entry.new.expires_at }, now, text) + (entry.expired ? ' (' + text.label('Priority expired') + ')' : ''));
  if (entry.new?.reason) parts.push(entry.new.reason);
  return parts.join(' · ');
}

/** The last audit entries, loaded when the disclosure opens and again after each change. */
export function PriorityHistory({ revision, now, entries, onOpen, name }: {
  revision: number; now: number; entries: PriorityAuditEntry[] | null | 'error'; onOpen: (revision: number) => void;
  name?: (provider: string) => string | null;
}) {
  const text = useWebText();
  const { label } = text;
  const load = useRef(onOpen);
  load.current = onOpen;
  useEffect(() => { load.current(revision); }, [revision]);
  return <div className="web-priority-history">
    {entries === 'error' ? <p className="web-muted">{label('Priority unavailable')}</p>
      : entries === null ? <Loading count={2} />
      : entries.length === 0 ? <p className="web-muted">{label('Priority history empty')}</p>
      : <ol>{entries.map(entry => <li key={entry.id}>
        <time dateTime={new Date(entry.at * 1000).toISOString()}>{priorityTime(entry.at, now, text.tag)}</time>
        {' · '}<strong>{name?.(entry.provider) ?? label(accountTitle(entry.provider, [entry.provider]))}</strong>
        {entry.model !== undefined && ' · ' + modelTitle(entry.model)}{' · '}{historyLine(entry, now, text)}</li>)}</ol>}
  </div>;
}

/** Outcome line of the latest write. */
type WriteStatus = { phase: 'idle' } | { phase: 'working' } | { phase: 'error'; key: string };

/** Machine codes with an owner-facing explanation; anything else is "not saved". */
const EXPLAINED = new Set(['reset_unavailable', 'priority_writes_disabled', 'unauthorized', 'unknown_provider', 'unknown_model', 'outcome_unknown', 'conflict']);

/** Loads the rules, follows the page refresh generation and reloads after each owner action. */
export function usePriorityList() {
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

/** The rules of the page with the reload that follows a write. */
export type PrioritySource = ReturnType<typeof usePriorityList>;

/** The quota-only order with the owner's priority controls and model switches. Without a priority read the order shows
 * unchanged; model switches need an Agent Quota with model rules. */
export function QuotaPriorityOrder({ order, now, source, names }: {
  order: PaceOrderProviderView[]; now: number; source: PrioritySource; names?: QuotaNames;
}) {
  const text = useWebText();
  const { label } = text;
  const { requestRefresh } = useContext(LiveContext);
  const { list, error, reload } = source;
  // The open editor: a provider, or a provider and model.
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
  /** Opens or closes one editor, remembering its trigger for focus. */
  function toggle(key: string, button: HTMLButtonElement) {
    if (status.phase === 'working') return;
    trigger.current = button;
    setStatus({ phase: 'idle' });
    setEditing(editing === key ? null : key);
  }

  /** The switch of one model: a read-only chip, or a trigger with its editor. */
  const modelRow = (provider: string) => (model: string) => {
    const state = modelSwitch(view, provider, model);
    const off = !!(state.rule || state.providerRule);
    const value = modelSwitchText(state, now, text);
    const key = provider + '\u0000' + model;
    const title = modelTitle(model);
    const chip = <span className="web-priority-chip" data-kind={off ? 'excluded' : undefined}>{value}</span>;
    if (!view?.canWrite) return { off, control: chip };
    const stored = view.modelRules?.get(provider)?.get(model);
    return {
      off,
      control: <button type="button" className="web-priority-chip web-priority-trigger" aria-expanded={editing === key}
        aria-disabled={status.phase === 'working' || undefined} aria-label={label('Model switch') + ' · ' + title + ' · ' + value}
        title={label('Model switch')} onClick={event => toggle(key, event.currentTarget)}>{chip}</button>,
      below: editing === key && <ModelSwitchEditor key={key} title={title} state={state} now={now} busy={status.phase === 'working'}
        status={statusLine} onCancel={closeEditor}
        onOff={expiry => void write({ action: 'set', provider, model, multiplier: null, excluded: true, expiry, reason: null, expected_revision: view.revision })}
        onOn={stored?.active ? () => void write({ action: 'clear', provider, model, expected_revision: view.revision }) : undefined} />,
    };
  };

  const row = (provider: string): QuotaOrderRow => {
    const active = activePriority(view, provider);
    const title = names?.provider(provider) ?? label(accountTitle(provider, [provider]));
    const rule = view?.rules.get(provider);
    const models = view?.providers.find(item => item.provider === provider)?.models ?? [];
    return {
      ...(view?.modelRules && models.length > 0 ? { model: modelRow(provider), extraModels: models } : {}),
      chip: !view?.canWrite && active && <PriorityChip rule={active} now={now} />,
      action: view?.canWrite && <button type="button" className="web-priority-chip web-priority-trigger" aria-expanded={editing === provider}
        aria-disabled={status.phase === 'working' || undefined}
        aria-label={label('Priority edit') + ' · ' + title} title={label('Priority edit')}
        onClick={event => toggle(provider, event.currentTarget)}>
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
  return <QuotaOrder order={order} row={row} notice={notice} name={names?.provider}
    extra={view && <InfoDialog title={label('Quota order')}><InfoSection title="Priority history">
      <PriorityHistory revision={view.revision} now={now} entries={history} onOpen={loadHistory} name={names?.provider} />
    </InfoSection></InfoDialog>} />;
}
