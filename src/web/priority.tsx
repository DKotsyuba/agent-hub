/** Owner priority controls on the Quota page: a chip and a model dialog per provider row, a small inline editor and the change history.
 * Agent Quota owns the rules and decides who may write; the Hub only proxies the owner's action and refreshes the order. */
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Loading } from './loading';
import { LoaderCircle, SlidersHorizontal } from 'lucide-react';
import { PRIORITY_MULTIPLIERS, type PriorityAuditEntry, type PriorityExpiry, type PriorityRule } from '../../packages/domain/src/index';
import { accountTitle, activePriority, modelSwitch, priorityState, priorityView, type ModelSwitch, type PaceOrderProviderView, type PriorityRuleView,
  type PriorityState, type PriorityView, type QuotaNames } from '../../packages/view-model/src/index';
import { modelTitle } from './model';
import { Button } from '../components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '../components/ui/dialog';
import { HubHttpError, type PriorityList, type PriorityWrite } from './client';
import { LiveContext, priorityClient } from './data';
import { QuotaOrder, type QuotaOrderRow } from './pace';
import { quietReturnFocus } from './quiet-focus';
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

/** One model in the dialog with its current switch. */
export interface ModelRow { model: string; state: ModelSwitch }

/** The models of one provider: how long a switch-off lasts, then one switch per model that acts at once.
 * `working` is the model being saved; without `onChange` the list is read-only. */
export function ModelList({ models, now, working, status, onChange }: {
  models: ModelRow[]; now: number; working: string | null; status: ReactNode;
  onChange: ((model: string, off: 'day' | 'forever' | null) => void) | undefined;
}) {
  const text = useWebText();
  const { label } = text;
  const [expiry, setExpiry] = useState<'day' | 'forever'>('day');
  const providerRule = models.find(({ state }) => state.providerRule)?.state.providerRule;
  return <div className="web-model-list">
    {providerRule && <p className="web-warning text-sm">{label('Model provider wins').replace('{expiry}', () => priorityExpiryText(providerRule, now, text))}</p>}
    {onChange && <div className="web-model-expiry"><span className="web-muted">{label('Model switch off')}</span>
      <div className="web-priority-options" role="radiogroup" aria-label={label('Priority expiry')}>
        {(['day', 'forever'] as const).map(value => <button key={value} type="button" role="radio" aria-checked={expiry === value}
          className="web-priority-option" onClick={() => setExpiry(value)}>{label('Model expiry ' + value)}</button>)}</div></div>}
    <ul>{models.map(({ model, state: { rule } }) => <li key={model}>
      <button type="button" className="web-model-switch" role="switch" aria-checked={!rule} disabled={!onChange}
        aria-disabled={working !== null || undefined} aria-busy={working === model || undefined}
        onClick={() => working === null && onChange?.(model, rule ? null : expiry)}>
        <span>{modelTitle(model)}{rule && <small>{label('Model off') + ' · ' + (rule.expiresAt === null ? label('Model expiry forever') : priorityExpiryText(rule, now, text))}</small>}</span>
        {working === model && <LoaderCircle className="web-spin" size={16} aria-hidden="true" />}
        <i aria-hidden="true" /></button></li>)}</ul>
    {status}
  </div>;
}

/** The button of a provider row that opens its models. It names how many are on once any is off. */
function ModelDialog({ title, models, onOpen, children }: { title: string; models: ModelRow[]; onOpen: () => void; children: ReactNode }) {
  const { label } = useWebText();
  const on = models.filter(({ state }) => !state.rule).length;
  return <Dialog onOpenChange={open => { if (open) onOpen(); }}>
    <DialogTrigger asChild><button type="button" className="web-priority-chip web-priority-trigger web-model-trigger"
      aria-label={label('Model dialog').replace('{title}', () => title) + ' · ' + label('Model count').replace('{on}', String(on)).replace('{all}', String(models.length))}>
      <SlidersHorizontal size={13} aria-hidden="true" />{label('Models')}
      {on < models.length && ' · ' + label('Model count').replace('{on}', String(on)).replace('{all}', String(models.length))}</button></DialogTrigger>
    <DialogContent className="web-model-dialog" showCloseButton={false} onCloseAutoFocus={quietReturnFocus}>
      <DialogTitle>{label('Model dialog').replace('{title}', () => title)}</DialogTitle>
      <DialogDescription>{label('Model dialog hint')}</DialogDescription>
      {children}
      <DialogClose asChild><Button variant="outline">{label('Done')}</Button></DialogClose>
    </DialogContent>
  </Dialog>;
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

/** The quota-only order with the owner's priority controls and model dialogs. Without a priority read the order shows
 * unchanged; model switches need an Agent Quota with model rules. */
export function QuotaPriorityOrder({ order, now, source, names }: {
  order: PaceOrderProviderView[]; now: number; source: PrioritySource; names?: QuotaNames;
}) {
  const text = useWebText();
  const { label } = text;
  const { requestRefresh } = useContext(LiveContext);
  const { list, error, reload } = source;
  // The provider whose editor is open.
  const [editing, setEditing] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [status, setStatus] = useState<WriteStatus>({ phase: 'idle' });
  // The model being switched, held until the reloaded rules show the change.
  const [saving, setSaving] = useState<{ provider: string; model: string; revision: number | null } | null>(null);
  const [history, setHistory] = useState<PriorityAuditEntry[] | null | 'error'>(null);
  const historyFor = useRef(-1);
  const view: PriorityView | null = list && priorityView(list, now);
  const settled = saving !== null && saving.revision !== null && (error !== null || (view !== null && view.revision >= saving.revision));
  useEffect(() => { if (settled) setSaving(null); }, [settled]);

  /** Closes the editor and restores keyboard focus to its priority chip. */
  function closeEditor() {
    setEditing(null);
    trigger.current?.focus();
  }

  /** Sends one owner action and returns the revision it produced; a stale revision reloads the rules so the owner can save again. */
  async function write(input: PriorityWrite): Promise<number | null> {
    setStatus({ phase: 'working' });
    try {
      const result = await priorityClient.write(input);
      reload();
      if (result.kind === 'conflict') { setStatus({ phase: 'error', key: 'conflict' }); return null; }
      setStatus({ phase: 'idle' });
      requestRefresh?.();
      return result.value.priority_revision;
    } catch (failure) {
      const code = failure instanceof HubHttpError ? failure.code : 'network_unavailable';
      if (code === 'outcome_unknown') { reload(); requestRefresh?.(); }
      setStatus({ phase: 'error', key: EXPLAINED.has(code) ? code : 'failed' });
      return null;
    }
  }

  /** Saves the provider rule and closes its editor. */
  async function saveProvider(input: PriorityWrite) {
    if (status.phase !== 'working' && await write(input) !== null) closeEditor();
  }

  /** Switches one model off for a while, or back on; the dialog stays open. */
  async function switchModel(provider: string, model: string, off: 'day' | 'forever' | null, revision: number) {
    if (status.phase === 'working' || saving) return;
    setSaving({ provider, model, revision: null });
    const applied = await write(off ? { action: 'set', provider, model, multiplier: null, excluded: true, expiry: off, reason: null, expected_revision: revision }
      : { action: 'clear', provider, model, expected_revision: revision });
    setSaving(applied === null ? null : { provider, model, revision: applied });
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

  const row = (provider: string): QuotaOrderRow => {
    const active = activePriority(view, provider);
    const title = names?.provider(provider) ?? label(accountTitle(provider, [provider]));
    const rule = view?.rules.get(provider);
    const models = view?.modelRules ? (view.providers.find(item => item.provider === provider)?.models ?? [])
      .map(model => ({ model, state: modelSwitch(view, provider, model) })) : [];
    return {
      chip: !view?.canWrite && active && <PriorityChip rule={active} now={now} />,
      action: <>{view?.canWrite && <button type="button" className="web-priority-chip web-priority-trigger" aria-expanded={editing === provider}
        aria-disabled={status.phase === 'working' || undefined}
        aria-label={label('Priority edit') + ' · ' + title} title={label('Priority edit')}
        onClick={event => toggle(provider, event.currentTarget)}>
        {active ? <PriorityChip rule={active} now={now} /> : priorityFactor(1, text.tag)}</button>}
        {view && models.length > 0 && <ModelDialog title={title} models={models} onOpen={() => { if (status.phase === 'error') setStatus({ phase: 'idle' }); }}>
          <ModelList models={models} now={now} working={saving?.provider === provider ? saving.model : null} status={statusLine}
            onChange={view.canWrite ? (model, off) => void switchModel(provider, model, off, view.revision) : undefined} /></ModelDialog>}</>,
      below: view?.canWrite && editing === provider && <PriorityEditor key={provider} title={title} rule={rule}
        untilResetAt={view.providers.find(item => item.provider === provider)?.untilResetAt ?? null} now={now} busy={status.phase === 'working'}
        status={statusLine} onCancel={closeEditor}
        onSave={(choice, expiry, reason) => void saveProvider({ action: 'set', provider, multiplier: choice === 'excluded' ? null : choice,
          excluded: choice === 'excluded', expiry, reason: reason.trim() || null, expected_revision: view.revision })}
        onClear={rule ? () => void saveProvider({ action: 'clear', provider, expected_revision: view.revision }) : undefined} />,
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
