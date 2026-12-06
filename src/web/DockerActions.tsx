/** Docker management actions: the row buttons, the confirmation dialog and the shared pending/status state of the tab. */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';
import { Loader2, Play, RotateCw, Square, Trash2, type LucideIcon } from 'lucide-react';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../components/ui/alert-dialog';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/ui/tooltip';
import { LiveContext } from './data';
import {
  actionKey, needsConfirmation, projectOutcome, refusalKey, typedNameMatches, typedNameRequired, type Availability, type DockerAction,
} from './docker-view';
import { bytes } from './format';
import type { DockerActionResult } from './system-data';
import { useWebText } from './ui';

/** Sends one action; resolves with the server's verdict and throws only on a transport failure. */
export type DockerActionRunner = (action: DockerAction) => Promise<DockerActionResult>;
/** The latest outcome shown above the tables. */
export interface ActionStatus { tone: 'ok' | 'warning'; text: string; lines: string[] }

interface ActionsApi {
  /** Targets with a request in flight; their buttons are disabled. */
  pending: ReadonlySet<string>;
  /** Starts an action, asking for confirmation first when it needs one. */
  request: (action: DockerAction) => void;
}

const noActions: ActionsApi = { pending: new Set(), request: () => {} };
const ActionsContext = createContext<ActionsApi>(noActions);

/** Row buttons use this to read pending state and to start actions. */
export function useDockerActions() {
  return useContext(ActionsContext);
}

const ICONS: Record<string, LucideIcon> = { start: Play, stop: Square, restart: RotateCw, remove: Trash2, prune: Trash2 };

/** Fills the `{name}`-style placeholders of a catalog text. */
export function fill(text: string, values: Record<string, string | number>) {
  return text.replace(/\{(\w+)\}/g, (match, key: string) => key in values ? String(values[key]) : match);
}

/** Tooltip of a disabled button: the reason, with the blocking container names when there are any. */
export function reasonText(label: (key: string) => string, availability: Extract<Availability, { enabled: false }>) {
  if (availability.reason === 'Docker reason in use' && availability.names.length === 0) return label('Docker reason in use unnamed');
  return fill(label(availability.reason), { names: availability.names.join(', ') });
}

/**
 * Anchor of a tooltip around something that cannot take focus itself (a disabled button, an info icon). It is the only
 * focusable non-button of the Docker tab; `focusable` false keeps the pointer-only wrapper of an enabled button.
 */
export function TipAnchor({ focusable, className, children, ...props }: { focusable: boolean; className?: string; children: ReactNode } & HTMLAttributes<HTMLSpanElement>) {
  return focusable ? <span className={className} tabIndex={0} {...props}>{children}</span> : <span className={className} {...props}>{children}</span>;
}

/** One always-visible, muted icon button with a tooltip; a disabled one explains why instead of hiding. */
export function ActionButton({ action, availability, rowKey }: { action: DockerAction; availability: Availability; rowKey?: string }) {
  const { label } = useWebText();
  const { pending, request } = useDockerActions();
  const busy = pending.has(rowKey ?? actionKey(action));
  const Icon = ICONS[action.op] ?? Trash2;
  const verb = label(action.op === 'remove' && action.tag !== undefined ? 'Docker op untag' : 'Docker op ' + action.op);
  const name = verb + ' · ' + action.name;
  const unavailable = !availability.enabled;
  const hint = !availability.enabled ? reasonText(label, availability) : busy ? label('Docker op pending') : verb;
  // A disabled button gets no pointer events, so the tooltip hangs on a wrapper that keeps hover and keyboard focus.
  return <Tooltip><TooltipTrigger asChild>
    <TipAnchor className="docker-action-wrap" focusable={unavailable}>
      <Button type="button" variant="ghost" size="icon-sm" className="docker-action" data-op={action.op} aria-label={name}
        disabled={unavailable || busy} aria-busy={busy || undefined} onClick={() => request(action)}>
        {busy ? <Loader2 className="docker-spin" aria-hidden="true" /> : <Icon aria-hidden="true" />}
      </Button>
    </TipAnchor>
  </TooltipTrigger><TooltipContent>{hint}</TooltipContent></Tooltip>;
}

/** Right-most cell content: the buttons of one row; the header cell next to it carries only an sr-only label. */
export function RowActions({ children }: { children: ReactNode }) {
  return <span className="docker-actions">{children}</span>;
}

/** The confirmation body. Volume removal and project stop need the exact name typed before the button works. */
export function ConfirmForm({ action, onConfirm, onCancel, defaultTyped = '' }: {
  action: DockerAction; onConfirm: () => void; onCancel: () => void; defaultTyped?: string;
}) {
  const { label } = useWebText();
  const [typed, setTyped] = useState(defaultTyped);
  const required = typedNameRequired(action);
  const slug = action.kind + ' ' + (action.op === 'remove' && action.tag !== undefined ? 'untag' : action.op);
  const values = { name: action.name };
  const verb = label(action.op === 'remove' && action.tag !== undefined ? 'Docker op untag' : 'Docker op ' + action.op);
  return <form className="docker-confirm" onSubmit={event => { event.preventDefault(); if (typedNameMatches(typed, required)) onConfirm(); }}>
    <AlertDialogHeader>
      <AlertDialogTitle>{fill(label('Docker confirm title ' + slug), values)}</AlertDialogTitle>
      <AlertDialogDescription>{fill(label('Docker confirm text ' + slug), values)}</AlertDialogDescription>
    </AlertDialogHeader>
    {required !== null && <label className="docker-confirm-name">
      <span>{fill(label('Docker type name'), { name: required })}</span>
      <Input value={typed} onChange={event => setTyped(event.target.value)} aria-label={label('Docker type name field')}
        autoComplete="off" autoCapitalize="off" spellCheck={false} />
    </label>}
    <AlertDialogFooter>
      <Button type="button" variant="outline" onClick={onCancel}>{label('Docker cancel')}</Button>
      <Button type="submit" variant="destructive" disabled={!typedNameMatches(typed, required)}>{verb}</Button>
    </AlertDialogFooter>
  </form>;
}

/**
 * Owns the pending set, the confirmation dialog and the status line for the tab. Start runs at once, other actions ask first.
 * After any answer from the server the shared refresh is requested so the tables show live Docker state.
 */
export function DockerActionsProvider({ run, memberName, children }: {
  run: DockerActionRunner; memberName: (id: string) => string; children: ReactNode;
}) {
  const { label, tag } = useWebText();
  const { requestRefresh } = useContext(LiveContext);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState<DockerAction | null>(null);
  const [status, setStatus] = useState<ActionStatus | null>(null);
  const inflight = useRef(new Set<string>());
  // A success line is only a receipt and fades; a refusal stays until the next action.
  useEffect(() => {
    if (status?.tone !== 'ok') return;
    const timer = window.setTimeout(() => setStatus(null), 6_000);
    return () => window.clearTimeout(timer);
  }, [status]);

  const refusal = useCallback((error: string, names: readonly string[]) =>
    fill(label(refusalKey(error)), { names: names.join(', ') }), [label]);

  const execute = useCallback(async (action: DockerAction) => {
    const key = actionKey(action);
    if (inflight.current.has(key)) return;
    inflight.current.add(key);
    setPending(new Set(inflight.current));
    setStatus(null);
    try {
      const result = await run(action);
      if (!result.ok) setStatus({ tone: 'warning', text: refusal(result.error, result.detail.containers), lines: [] });
      else if (action.kind === 'project') {
        const outcome = projectOutcome(result.results, memberName);
        setStatus(outcome.failed.length === 0 ? { tone: 'ok', text: label('Docker done') + ' · ' + action.name, lines: [] }
          : { tone: 'warning', text: fill(label('Docker partial'), { done: outcome.done, total: outcome.total }) + ' · ' + action.name,
            lines: outcome.failed.map(item => fill(label('Docker failed member'), { name: item.name, reason: refusal(item.outcome, []) })) });
      } else {
        const reclaimed = result.reclaimed_bytes !== null && result.reclaimed_bytes > 0 ? ' · ' + fill(label('Docker reclaimed'), { size: bytes(result.reclaimed_bytes, tag) }) : '';
        setStatus({ tone: 'ok', text: label('Docker done') + (action.name ? ' · ' + action.name : '') + reclaimed, lines: [] });
      }
    } catch {
      setStatus({ tone: 'warning', text: label('Docker refusal network'), lines: [] });
    } finally {
      inflight.current.delete(key);
      setPending(new Set(inflight.current));
      requestRefresh?.();
    }
  }, [run, memberName, label, tag, refusal, requestRefresh]);

  const request = useCallback((action: DockerAction) => {
    if (needsConfirmation(action)) setConfirming(action); else void execute(action);
  }, [execute]);

  return <ActionsContext.Provider value={{ pending, request }}>
    {status && <div className="docker-status" role="status" data-tone={status.tone}>
      <span>{status.text}</span>{status.lines.map(line => <small key={line}>{line}</small>)}
    </div>}
    {children}
    <AlertDialog open={confirming !== null} onOpenChange={open => { if (!open) setConfirming(null); }}>
      <AlertDialogContent>{confirming && <ConfirmForm key={actionKey(confirming) + confirming.op} action={confirming}
        onCancel={() => setConfirming(null)} onConfirm={() => { const action = confirming; setConfirming(null); void execute(action); }} />}</AlertDialogContent>
    </AlertDialog>
  </ActionsContext.Provider>;
}
