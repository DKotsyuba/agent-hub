/** Shared web presentation primitives for source evidence and navigable read views. */
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import { createContext, useContext } from 'react';
import { Info, LoaderCircle } from 'lucide-react';
import type { Coverage, Observation, Session, Topic } from '@agent-hub/domain';
import { useLocale } from '../i18n';
import { ru } from '../locales';
import { EmptyState } from './empty';
import { createPortal } from 'react-dom';
import { Button } from '../components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '../components/ui/dialog';
import { Tooltip, TooltipContent, TooltipProvider } from '../components/ui/tooltip';
import { QuietTooltipTrigger, quietFocus, quietReturnFocus } from './quiet-focus';
import { Loading } from './loading';
import { Badge } from '../components/ui/badge';
import { english, translations } from './strings';
import { LiveContext, type Read } from './data';
import { sessionPhase, waitingText } from './model';

/** Localizes authored v1 chrome and typed tokens; callers render producer prose directly. */
export function useWebText() {
  const tools = useLocale();
  const label = (text: string) => {
    const catalog = tools.locale === 'ru' ? translations : english;
    if (Object.hasOwn(catalog, text)) return catalog[text];
    return tools.locale === 'ru' && Object.hasOwn(ru, text) ? ru[text as keyof typeof ru] : text;
  };
  return { ...tools, label,
    clock: (ms: number | null | undefined) => ms == null ? '—' : new Date(ms).toLocaleString(tools.tag, { dateStyle: 'medium', timeStyle: 'short' }),
    // Short local clock time for names and wait labels; the long form stays in `clock`.
    at: (ms: number) => tools.time(new Date(ms).toISOString()) };
}

/** Link navigation stays native for modified clicks and new tabs. */
export const Navigation = createContext<(href: string, replace?: boolean, focus?: boolean) => void>(() => {});

/** Same-origin route links participate in local history and focus restoration. */
export function Link({ href, onClick, children, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const go = useContext(Navigation);
  return <a href={href} {...props} onClick={event => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    if (event.currentTarget.dataset.focusKey) quietFocus(event.currentTarget, { preventScroll: true });
    go(href);
  }}>{children}</a>;
}

/** Displays a small, mutually exclusive filter as labelled toggle buttons. */
export function SegmentedFilter({ label, value, options, onChange }: {
  label: string; value: string; options: [string, string][]; onChange: (value: string) => void;
}) {
  return <div className="web-filter-segments" role="group" aria-label={label}>
    {options.map(([key, title]) => <button key={key} type="button" aria-pressed={key === value} onClick={() => onChange(key)}>{title}</button>)}
  </div>;
}

/** Builds a shareable route from current filters or filters supplied by a related source. */
export function href(path: string, query: Record<string, string | number | null | undefined> = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value != null && value !== '') params.set(key, String(value));
  return path + (params.size ? '?' + params : '');
}

/** Retains stable Run ID and opaque execution selection in related links. */
export function sessionHref(id: string, execution?: string | null) {
  return href('/sessions/' + encodeURIComponent(id), { execution });
}

/** Read failure and loading are independent from retained content. */
export function ReadState<T>({ read, children, pending = <Loading /> }: { read: Read<T>; children: (value: T) => ReactNode; pending?: ReactNode }) {
  const { label, clock } = useWebText();
  const { unreachable } = useContext(LiveContext);
  const error = unreachable && read.error === 'network_unavailable' && read.value === null ? null : read.error;
  return <>{error && <p className="web-warning" role="status">{label(error)}{read.failedAt && read.value ? ' · ' + label('Retained since') + ' ' + clock(read.failedAt) : ''}</p>}
    {read.value !== null ? children(read.value) : read.loading && pending}</>;
}

/** Empty is an observed value rather than an unavailable or unsupported state. */
export function EmptyRows({ count, observations, title = 'No records', action }: { count: number; observations?: Observation[]; title?: string; action?: ReactNode }) {
  if (count || observations?.some(item => item.outcome !== 'ok')) return null;
  return <EmptyState title={title} action={action} />;
}

/** Scoped coverage is kept visible wherever a count or retained boundary is shown. */
export function CoverageLine({ value }: { value?: Coverage }) {
  const { label, clock } = useWebText();
  if (!value) return null;
  return <span className="web-muted">{label(value.scope)} · {label(value.state)}
    {value.consistency && ' · ' + label(value.consistency)}
    {value.scanned !== undefined && ' · ' + label('Scanned') + ' ' + value.scanned}
    {value.reportedTotal != null && ' / ' + value.reportedTotal}
    {(value.fromMs != null || value.toMs != null) && ' · ' + clock(value.fromMs) + ' → ' + clock(value.toMs)}
    {value.reason && ' · ' + value.reason}</span>;
}

/** Uses the shared visual tones for session, source and quota states; `tone` and `title` override a state's defaults. */
export function StatusBadge({ state, tone: forced, title, pace }: { state: string; tone?: string; title?: string; pace?: string }) {
  const { label } = useWebText();
  const tone = forced ?? (['ok', 'succeeded', 'ready', 'low'].includes(state) ? 'good'
    : ['running', 'starting', 'open', 'pool:live'].includes(state) ? 'active'
    : ['failed', 'timed_out', 'exhausted', 'invalid', 'high', 'critical'].includes(state) ? 'error'
    : ['partial', 'unavailable', 'incompatible', 'missing', 'Stale', 'medium'].includes(state) ? 'warning' : 'neutral');
  return <Badge variant="outline" className="web-status" data-tone={tone} data-pace={pace} title={title}>{label(state)}</Badge>;
}

/** Shows what a session is doing before its name: working, waiting with its duration, or the lifecycle status. */
export function SessionStatus({ row, now }: {
  row: Pick<Session, 'status' | 'phase' | 'phaseStartedAtMs' | 'idleMs' | 'observedAtMs'>; now: number;
}) {
  const { label, duration, at } = useWebText();
  const phase = sessionPhase(row, now);
  if (phase.kind === 'status') return <StatusBadge state={row.status} />;
  if (phase.kind === 'waiting') return <Badge variant="outline" className="web-status web-status-phase" data-tone="neutral">
    {waitingText(phase.waitMs, phase.sinceMs, { label, duration, at })}</Badge>;
  if (phase.kind === 'working') return <Badge variant="outline" className="web-status web-status-phase" data-tone="active">
    <LoaderCircle size={12} className="web-spin" aria-hidden="true" />{waitingText(phase.waitMs, phase.sinceMs, { label, duration, at }, 'Working')}</Badge>;
  return <Badge variant="outline" className="web-status web-status-phase" data-tone="neutral">{label(phase.phase)}</Badge>;
}

/** Session-style lifecycle footer: launch and run time, or finish time and duration. */
export function SessionFooter({ row, now }: { row: Pick<Session, 'createdAtMs' | 'finishedAtMs' | 'elapsedMs'>; now: number }) {
  const { label, clock, duration } = useWebText();
  return <span>{row.finishedAtMs != null
    ? [label('Finished at') + ' ' + clock(row.finishedAtMs), row.elapsedMs != null && label('took') + ' ' + duration(row.elapsedMs)].filter(Boolean).join(' · ')
    : [label('Launched') + ' ' + clock(row.createdAtMs), row.createdAtMs != null && label('running for') + ' ' + duration(Math.max(0, now - row.createdAtMs))].filter(Boolean).join(' · ')}</span>;
}

/** Chooses one source badge from its independent resource observations. */
function sourceState(group: Observation[]) {
  const unavailable = group.find(item => !['ok', 'partial'].includes(item.outcome));
  if (unavailable) return group.some(item => ['ok', 'partial'].includes(item.outcome)) ? 'partial' : unavailable.outcome;
  if (group.some(item => item.staleSinceMs != null)) return 'Stale';
  return group.some(item => item.outcome === 'partial') ? 'partial' : 'ok';
}

/** Keeps each resource's original timestamps and coverage inside its source disclosure. */
export function SourceEvidence({ items }: { items: Observation[] }) {
  const { label, clock } = useWebText();
  return <ul className="web-source-evidence">{items.map((item, i) => <li key={i}>
    {item.resource && <strong>{label(item.resource)} · </strong>}<StatusBadge state={item.outcome} />
    <div>{label('Producer time')} {clock(item.producerAtMs)} · {label('Observed')} {clock(item.observedAtMs)}</div>
    {item.staleSinceMs != null && <div>{label('Retained since')} {clock(item.staleSinceMs)}</div>}
    <CoverageLine value={item.coverage} />
    {item.issue && <div>{item.issue.message ?? item.issue.code}</div>}
  </li>)}</ul>;
}

/** Labels finite receipts and live updates by the route topic that produced them. */
export type EvidenceScope = { title?: string; topic?: Topic; items: Observation[] };

/** Keeps live probes separate from finite receipts and their coverage. */
export function useEvidence(scopes: EvidenceScope[]) {
  const { visible, sourceEvents } = useContext(LiveContext);
  return scopes.flatMap((scope): (EvidenceScope & { probe?: boolean })[] => {
    const probes = visible && scope.topic ? sourceEvents?.get(scope.topic) ?? [] : [];
    return probes.length ? [
      { ...scope, title: scope.title ?? 'Read receipt' },
      { title: scope.title ? scope.title : 'Live probe', probe: true, items: [...probes] },
    ] : [scope];
  });
}

/** Keeps page-wide evidence at the end of the owning heading. */
export const PageInfoSlot = createContext<HTMLElement | null>(null);

/** Places an evidence action in the page header without moving the data read. */
export function PageInfo({ children }: { children: ReactNode }) {
  const slot = useContext(PageInfoSlot);
  return slot ? createPortal(children, slot) : null;
}

/** Groups a technical section within an information dialog. */
export function InfoSection({ title, children }: { title: string; children: ReactNode }) {
  const { label } = useWebText();
  return <section className="web-info-section"><h3>{label(title)}</h3>{children}</section>;
}

/** Opens technical content and exposes source problems on the header control. */
export function InfoDialog({ title, children, health }: {
  title: string; children: ReactNode; health?: 'warning' | 'error';
}) {
  const { label } = useWebText();
  return <Dialog>
    <TooltipProvider><Tooltip><QuietTooltipTrigger asChild><DialogTrigger asChild>
      <Button className="web-info-trigger" type="button" variant="ghost" size="icon"
        aria-label={label('Information')} data-health={health}>
        <Info size={16} aria-hidden="true" />
      </Button>
    </DialogTrigger></QuietTooltipTrigger><TooltipContent>{label('Information')}{health && ' · ' + label('Source health')}</TooltipContent></Tooltip></TooltipProvider>
    <DialogContent className="web-info-dialog" showCloseButton={false} onCloseAutoFocus={quietReturnFocus}>
      <DialogTitle>{label('Information title').replace('{title}', () => title)}</DialogTitle>
      <DialogDescription className="sr-only">{label('Information')}</DialogDescription>
      <div className="web-info-body">{children}</div>
      <DialogClose asChild><Button variant="outline">{label('Done')}</Button></DialogClose>
    </DialogContent>
  </Dialog>;
}

/** Combines scoped source receipts and optional technical sections in one action. */
export function SourceInfo({ heading, items, topic, title, additional = [], children }: {
  heading: string; items: Observation[]; topic?: Topic; title?: string; additional?: EvidenceScope[]; children?: ReactNode;
}) {
  const { label } = useWebText();
  const scopes = useEvidence([{ items, topic, title }, ...additional]);
  const groups = new Map<Observation['source'], Observation[]>();
  for (const item of scopes.flatMap(scope => scope.items)) {
    const group = groups.get(item.source) ?? [];
    group.push(item);
    groups.set(item.source, group);
  }
  if (!groups.size && !children) return null;
  const states = [...groups.values()].map(sourceState);
  const health = states.some(state => ['invalid', 'unavailable', 'incompatible'].includes(state)) ? 'error'
    : states.some(state => state !== 'ok') ? 'warning' : undefined;
  return <InfoDialog title={heading} health={health}>
    {groups.size > 0 && <InfoSection title="Source">
      {[...groups].map(([source, group]) => <section key={source}>
        <h4>{label(source)} · <StatusBadge state={sourceState(group)} /></h4>
        {scopes.map((scope, index) => {
          const scoped = scope.items.filter(item => item.source === source);
          return scoped.length > 0 && <div key={index}>
            {scope.title && <p className="web-muted">{label(scope.title)}{scope.probe && scope.title !== 'Live probe' && ' · ' + label('Live probe')}</p>}
            <SourceEvidence items={scoped} />
          </div>;
        })}
      </section>)}
    </InfoSection>}
    {children}
  </InfoDialog>;
}

/** Formats a timestamp against a shared page clock in minutes, hours, or days. */
export function relativeTime(ms: number, now: number, locale: string) {
  const minutes = Math.round((ms - now) / 60_000);
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (Math.abs(minutes) < 60) return formatter.format(minutes, 'minute');
  if (Math.abs(minutes) < 1440) return formatter.format(Math.round(minutes / 60), 'hour');
  return formatter.format(Math.round(minutes / 1440), 'day');
}

/** Metadata list renders nullable values explicitly. */
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  const { label } = useWebText();
  return <dl className="web-facts">{rows.map(([name, value], i) => <div key={name + i}><dt>{label(name)}</dt><dd>{typeof value === 'boolean' ? label(value ? 'Yes' : 'No') : value ?? '—'}</dd></div>)}</dl>;
}

/** Expandable section preserves accessible native interaction on keyboard and touch. */
export function Expand({ title, children }: { title: string; children: ReactNode }) {
  const { label } = useWebText();
  return <details className="web-expand"><summary>{label(title)}</summary>{children}</details>;
}

/** Readable text preserving line breaks and wrapping long producer content. */
export function Text({ children }: { children: ReactNode }) {
  return <div className="web-text">{children}</div>;
}
