/** Presentation model of the Quota tab and Overview card: per-account blocks, per-window bars and pace.
 * Pure and renderer-independent: it maps the already validated snapshot to rows of toned spans.
 * Unknown stays Unknown (dim, empty bar) and is never converted to zero capacity.
 * Where the producer's pace view judges a window, its state replaces the legacy risk reading; without one the
 * snapshot keeps the balance forecast of an older service. */
import { accountTitle, failingAccounts, failureClause, failureHeadline, failureView, leadFailure, paceAccount, paceAccountFocus, paceBinding, paceForView, paceOrderView, paceWindow, paceWindowView, quotaModelRemaining, quotaNames, quotaResetCredits,
  quotaWindowForecast, windowSeconds, type PaceAccount, type PaceBinding, type ProbeFailure, type StatusProbeFailure, type PaceOrderProviderView, type QuotaNames, type PaceState, type PaceWindowView, type QuotaPace } from '../../packages/view-model/src/index.ts';
import stringWidth from 'string-width';
import { span } from './quota.ts';
import { PACE_BADGE, exclusion, paceForecast, paceTextTone, reserveLine, windowBadge, type PaceBadge, type PaceText } from './pace-view.ts';
import type { QuotaAccount, QuotaModel, QuotaSnapshot, QuotaSource, QuotaWindow, Tone } from './quota.ts';
export { accountTitle, exhaustion, paceNote, paceRemaining, windowSeconds } from '../../packages/view-model/src/index.ts';

/** One run of identically styled text inside a row. */
export interface Span { text: string; tone: Tone; bold?: boolean }
/** One rendered terminal row; card rows sit on the raised surface, other rows on the page. */
export interface Row { spans: Span[]; card: boolean }
/** Overall account state shown as a badge: the legacy reading, or the pace state of the window that represents the account. */
export type Badge = 'OK' | 'AT RISK' | 'LOGGED OUT' | 'FAILING' | PaceBadge;
/** Colour of each badge. The legacy `OK` and `AT RISK` keep theirs; burn is the distinct priority colour, which a held burn does not wear. */
export const BADGE_TONE: Record<Badge, Tone> = { OK: 'good', 'AT RISK': 'warn', 'LOGGED OUT': 'error', FAILING: 'error', 'BURN FIRST': 'priority', 'HELD': 'text', 'EVEN PACE': 'text', CONSERVE: 'warn', EXHAUSTED: 'error', UNKNOWN: 'muted' };
/** Badge of an account's urgency rank: 0 exhausted · 1 conserve or at risk · 2 burn priority · 3 even pace or fine · 4 unknown. */
function rankBadge(rank: number, paced: boolean): Badge {
  return rank === 0 ? 'EXHAUSTED' : rank === 1 ? paced ? 'CONSERVE' : 'AT RISK' : rank === 2 ? 'BURN FIRST' : rank === 3 ? paced ? 'EVEN PACE' : 'OK' : 'UNKNOWN';
}

/** Filled, empty and marker glyphs of a progress bar. */
export const BAR_FILLED = '█', BAR_EMPTY = '░', BAR_PACE = '┃';
/** Formats a window length such as 5h, 7d or 30m. */
function shortDuration(seconds: number): string {
  if (seconds % 86400 === 0) return `${seconds / 86400}d`;
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  return `${Math.round(seconds / 60)}m`;
}
/** Capitalizes the first letter. */
function capital(value: string): string { return value ? value[0]!.toUpperCase() + value.slice(1) : value; }
/** Names a window for people: Session (5h), Weekly (7d), Fable weekly (7d); unknown names are shown as reported. */
export function windowTitle(window: string, lane: string): string {
  const length = windowSeconds(window);
  const base = length === 18000 ? 'Session' : length === 7 * 86400 ? 'Weekly' : length === 86400 ? 'Daily' : capital(window.replace(/_/g, ' '));
  const model = lane.startsWith('model:') && lane.length > 6 ? lane.slice(6) : null;
  const name = model ? `${capital(model)} ${base.toLowerCase()}` : base;
  return length === null ? name : `${name} (${shortDuration(length)})`;
}

/** Cell layout of one bar: `filled` cells carry the remaining share, `marker` is the even-pace cell. */
export interface BarLayout { width: number; filled: number; marker: number | null; known: boolean }
/** Lays out a bar of `width` cells; Unknown is entirely empty and never carries a marker.
 * Partial values never round to a completely empty or completely full bar. */
export function barLayout(width: number, remaining: number | null, pace: number | null): BarLayout {
  const cells = Math.max(1, Math.floor(Number.isFinite(width) ? width : 1));
  if (remaining === null || !Number.isFinite(remaining)) return { width: cells, filled: 0, marker: null, known: false };
  const share = Math.min(100, Math.max(0, remaining));
  let filled = Math.round(share / 100 * cells);
  if (share > 0 && filled < 1) filled = 1;
  if (share < 100 && filled >= cells && cells > 1) filled = cells - 1;
  const marker = pace === null || !Number.isFinite(pace) || cells < 3 ? null : Math.min(cells - 1, Math.max(0, Math.round(Math.min(100, Math.max(0, pace)) / 100 * cells)));
  return { width: cells, filled, marker, known: true };
}
/** Renders a bar as plain text, the marker replacing the cell it sits on. */
export function barText(bar: BarLayout): string {
  let out = '';
  for (let index = 0; index < bar.width; index++) out += index === bar.marker ? BAR_PACE : index < bar.filled ? BAR_FILLED : BAR_EMPTY;
  return out;
}
/** Renders a bar as toned spans: filled in `tone`, empty dim, marker emphasized. */
export function barSpans(bar: BarLayout, tone: Tone): Span[] {
  const spans: Span[] = [];
  const push = (text: string, spanTone: Tone, bold?: boolean) => {
    const last = spans[spans.length - 1];
    if (last && last.tone === spanTone && !!last.bold === !!bold) last.text += text; else spans.push({ text, tone: spanTone, ...bold ? { bold } : {} });
  };
  for (let index = 0; index < bar.width; index++) {
    if (index === bar.marker) push(BAR_PACE, 'text', true);
    else if (index < bar.filled) push(BAR_FILLED, bar.known ? tone : 'muted');
    else push(BAR_EMPTY, 'muted');
  }
  return spans;
}

/** Formats the share left without hiding small or nearly full values: 0%, <1%, 99%, 100%; Unknown otherwise. */
export function percentLeft(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return 'Unknown';
  if (value <= 0) return '0%';
  if (value < 1) return '<1%';
  if (value >= 100) return '100%';
  return `${Math.min(99, Math.round(value))}%`;
}

/** Per-model row, shown only when a model's value differs from the window it is listed under or its binding is excluded. */
export interface ModelRowView { model: string; text: string; tone: Tone; note?: string }
/** One provider window prepared for display. */
export interface WindowView {
  id: string; title: string; known: boolean; remaining: number | null; pace: number | null; stale: boolean;
  tone: Tone; leftText: string; resetText: string; sub: Span[]; models: string[]; divergent: ModelRowView[]; resetAt: number | null;
  /** The producer's pace decision, aged to now; null for a window it did not judge. */
  judged: PaceWindowView | null;
  /** A probe of the window's source is failing: its figures are dimmed and its forecast withheld. */
  failing: boolean;
}
/** One account prepared for display. */
export interface AccountView {
  account: string; provider: string; sources: string[]; badge: Badge; badgeTone: Tone; updatedAt: number | null; stale: boolean;
  resets: ReturnType<typeof quotaResetCredits>;
  windows: WindowView[]; orphans: ModelRowView[]; warnings: { text: string; tone: Tone }[]; constraining: WindowView | null;
  /** Urgency rank of the account (-2 logged out · -1 probe failing · 0 exhausted · 1 conserve or at risk · 2 burn priority · 3 fine · 4 unknown) and the producer's order inside it. */
  rank: number; urgency: number;
  /** The owner reserve of the account's bindings, independent of pace. */
  reserve: PaceText | null;
  /** The producer's pace view ranks this account; without it the account keeps the legacy reading and its warnings. */
  paced: boolean;
  /** Failed credential probes of the account (Agent Quota 0.5.2); empty when none failed or the service is older. */
  failures: ProbeFailure[];
}

/** Tone severity used to pick the most constraining window of a legacy snapshot. */
const SEVERITY: Record<Tone, number> = { error: 3, warn: 2, accent: 1, text: 1, priority: 1, good: 0, muted: -1 };

/** True when the model row repeats the window's own numbers. */
function sameAsWindow(model: QuotaModel, window: QuotaWindow, known: boolean): boolean {
  if (model.state === 'exhausted') return false;
  if (!known) return model.state === 'unknown' && model.remaining === null;
  return model.state === 'known' && model.remaining !== null && window.lastRemaining !== null && Math.abs(model.remaining - window.lastRemaining) <= 0.05;
}
/** Describes one model's own state for a divergent row. Given its pace binding, the row also names why the model is not
 * a normal choice and takes its colour from the binding's governing window instead of the legacy risk. */
function modelRow(model: QuotaModel, now: number, binding?: PaceBinding, judged?: PaceWindowView | null): ModelRowView {
  const note = binding ? exclusion(binding) : undefined;
  const row = (text: string, tone: Tone): ModelRowView => note ? { model: model.model, text, tone, note } : { model: model.model, text, tone };
  if (model.state === 'exhausted') return row(`exhausted${model.exhaustedUntil !== null && model.exhaustedUntil > now ? ` · resets in ${span(model.exhaustedUntil - now)}` : ''}`, 'error');
  const remaining = quotaModelRemaining(model);
  if (remaining === null) return row('Unknown', 'muted');
  const reset = model.resetAt !== null && model.resetAt > now ? ` · resets in ${span(model.resetAt - now)}` : '';
  return row(`${percentLeft(remaining)} left${reset}`, judged ? paceTextTone(judged.tone) : model.risk === 'high' ? 'error' : model.risk === 'medium' ? 'warn' : 'good');
}
/** True when the model's limiting window is this window. */
function limitedBy(model: QuotaModel, window: QuotaWindow): boolean {
  return !!model.window && model.window.pool === window.pool && model.window.source === window.source && model.window.window === window.window;
}
/** The model's pace binding when this window is the one that governs it and the binding is not a normal choice;
 * an exclusion gets its row and is named there, nowhere else. */
function excludedBinding(model: QuotaModel, window: QuotaWindow, pace: PaceAccount | null): PaceBinding | undefined {
  const binding = pace ? paceBinding(pace, model) : undefined, ref = binding?.bindingWindow;
  return binding && ref && ref.lane === window.lane && ref.source === window.source && ref.window === window.window && exclusion(binding) ? binding : undefined;
}

/** Prepares one window; `models` are the account's models for divergence checks and `pace` its account's pace view. */
function windowView(window: QuotaWindow, models: QuotaModel[], now: number, pace: PaceAccount | null = null, failing = false): WindowView {
  const legacy = quotaWindowForecast(window, now);
  // The producer's pace twin replaces the legacy reading: it supplies the balance, the even-pace point, the colour and the note.
  const twin = pace ? paceWindow(pace, window) : undefined, judged = twin ? paceWindowView(twin, now, pace ?? undefined) : null;
  const known = judged ? judged.known : legacy.known;
  const remaining = known ? (judged ? judged.window.remaining : legacy.remaining) : null;
  // Under pace the producer's reset clock stands on its own: it outlives the evidence and needs no balance.
  const resetAt = judged ? judged.window.resetAt : legacy.resetAt;
  const passed = resetAt !== null && resetAt <= now, stale = judged ? !judged.fresh : legacy.stale;
  const pacePoint = known ? (judged ? judged.window.evenRemaining : legacy.pace) : null;
  const resetText = resetAt === null ? known ? 'no reset clock' : 'no usable sample' : passed ? `reset passed ${span(now - resetAt)} ago` : `Resets in ${span(resetAt - now)}`;
  const sub: Span[] = [];
  if (judged) sub.push(...paceForecast(judged, now, held => windowTitle(held.window, held.lane)).map(item => ({ text: item.text, tone: item.tone })));
  else if (!known) sub.push({ text: window.observedAt === null ? 'never sampled' : `last sample ${span(Math.max(0, now - window.observedAt))} ago`, tone: 'muted' });
  else {
    sub.push({ text: legacy.note.text, tone: legacy.note.kind === 'reserve' || legacy.note.kind === 'even' ? 'good' : legacy.note.kind === 'deficit' ? legacy.tone === 'error' ? 'error' : 'warn' : 'muted' });
    if (legacy.exhaust.text && legacy.exhaust.kind !== 'exhausted') sub.push({ text: ' · ', tone: 'muted' }, { text: legacy.exhaust.text, tone: legacy.exhaust.kind === 'runs_out' ? 'error' : 'good' });
    else if (legacy.exhaust.kind === 'exhausted') sub.push({ text: ' · ', tone: 'muted' }, { text: 'exhausted until reset', tone: 'error' });
    if (stale && !failing) sub.push({ text: ' · ', tone: 'muted' }, { text: 'sample is stale', tone: 'error' });
  }
  // A model that is not a normal choice gets its row even when its numbers repeat the window's.
  const excluded = (model: QuotaModel) => excludedBinding(model, window, pace);
  const divergent = models.filter(model => window.models.includes(model.model) && limitedBy(model, window)
    && (!sameAsWindow(model, window, known) || excluded(model) !== undefined))
    .map(model => modelRow(model, now, excluded(model), judged));
  const names = new Set(divergent.map(row => row.model));
  // While a probe of the window's source fails its numbers are old: they are dimmed, and the failure replaces the "stale" reading.
  if (failing) sub.splice(0, sub.length, { text: 'collection failing · figures may be out of date', tone: 'error' });
  return {
    id: `${window.pool}/${window.source}/${window.window}`, title: windowTitle(window.window, window.lane), known, remaining, pace: pacePoint, stale: stale && !failing,
    tone: failing ? 'muted' : judged ? judged.tone : legacy.tone,
    leftText: known ? `${percentLeft(remaining)} left` : 'Unknown', resetText, sub, resetAt, judged, failing,
    models: window.models.filter(name => !names.has(name)), divergent,
  };
}
/** Orders session windows before weekly ones and model-specific lanes last. */
function windowOrder(a: QuotaWindow, b: QuotaWindow): number {
  const model = (window: QuotaWindow) => window.lane.startsWith('model:') ? 1 : 0;
  return model(a) - model(b) || (windowSeconds(a.window) ?? Infinity) - (windowSeconds(b.window) ?? Infinity) || a.lane.localeCompare(b.lane) || a.source.localeCompare(b.source);
}
/** Unique, order-preserving values. */
function unique(values: string[]): string[] { return [...new Set(values)]; }

/** Prepares one account: its windows, badge, freshness and warnings. `pace` is the producer's view of this account. */
export function accountView(account: QuotaAccount, sources: QuotaSource[], now: number, pace: PaceAccount | null = null): AccountView {
  const own = sources.filter(source => source.account === account.account);
  const ordered = [...account.windows].sort(windowOrder);
  // A failing probe dims the windows of its source, or all of them when none carries that source.
  const failures = account.probeFailures ?? [];
  const failingSource = (window: QuotaWindow) => failures.some(item => item.source === window.source)
    || failures.length > 0 && !ordered.some(other => failures.some(item => item.source === other.source));
  const windows = ordered.map(window => windowView(window, account.models, now, pace, failingSource(window)));
  const titles = new Map<string, number>();
  for (const view of windows) titles.set(view.title, (titles.get(view.title) ?? 0) + 1);
  windows.forEach((view, index) => { if ((titles.get(view.title) ?? 0) > 1) view.title = `${view.title} · ${ordered[index]!.lane}`; });
  const claimed = new Set(ordered.flatMap(window => window.models));
  const orphans = account.models.filter(model => !claimed.has(model.model) && !ordered.some(window => limitedBy(model, window)))
    .map(model => modelRow(model, now, pace ? paceBinding(pace, model) : undefined));
  const providers = unique(account.models.map(model => model.provider).filter(value => value !== 'Unknown'));
  if (!providers.length) providers.push(...unique(own.map(source => source.provider).filter(value => value !== 'Unknown')));
  const sourceNames = unique([...ordered.map(window => window.source), ...own.map(source => source.source)].filter(value => value !== 'Unknown'));
  const samples = [...ordered.map(window => window.observedAt), ...account.models.map(model => model.newestObservedAt)].filter((value): value is number => value !== null);
  const updatedAt = samples.length ? Math.max(...samples) : null;
  const stale = !failures.length && (account.models.some(model => model.evidence !== 'fresh') || windows.some(view => view.stale));
  const knownWindows = windows.filter(view => view.known);
  const latches = account.latches.filter(latch => latch.active);
  const exhausted = latches.length > 0 || account.models.some(model => model.state === 'exhausted') || knownWindows.some(view => view.remaining! <= 0);
  const risky = knownWindows.some(view => view.tone === 'error' || view.tone === 'warn') || account.models.some(model => model.risk === 'high' || model.risk === 'medium');
  const anyKnown = knownWindows.length > 0 || account.models.some(model => model.state === 'known');
  // Pace ranks by producer state: the window that represents the account decides. A window the producer did not judge keeps
  // the legacy reading, so an exhaustion it still shows is never hidden.
  const focus = pace ? paceAccountFocus(pace, now) : null;
  const unjudged = windows.filter(view => !view.judged);
  const rank = focus ? unjudged.length && exhausted ? 0 : focus.rank : exhausted ? 0 : risky ? 1 : anyKnown ? 3 : 4;
  const lead = leadFailure(failures);
  const badge: Badge = lead ? failureView(lead.code).kind === 'logged_out' ? 'LOGGED OUT' : 'FAILING' : rankBadge(rank, focus !== null);
  const warnings: AccountView['warnings'] = [];
  // The failure leads the account's warnings; the owner's login hint follows the logout notice.
  for (const failure of failures.length ? [lead!, ...failures.filter(item => item !== lead)] : []) {
    warnings.push({ text: failureHeadline(failure, now) + (failure.loginHint ? ` · ${failure.loginHint}` : ''), tone: 'error' });
  }
  const judgedIds = new Set(windows.filter(view => view.judged).map(view => view.id));
  for (const latch of latches) {
    if (judgedIds.has(`${latch.pool}/${latch.source}/${latch.window}`)) continue;
    warnings.push({ text: `Latched: ${latch.window}${latch.models.length ? ` (${latch.models.join(', ')})` : ''} · ${latch.resetAt !== null && latch.resetAt > now ? `resets in ${span(latch.resetAt - now)}` : 'no reset clock'}`, tone: 'error' });
  }
  for (const source of own) if (source.issues.length || source.status === 'failed') warnings.push({ text: `Source ${source.source} ${source.status}${source.issues.length ? `: ${source.issues.join(', ')}` : ''}`, tone: 'error' });
  // The producer's risk advice restates the legacy forecast; pace already says whether to burn or to conserve.
  if (!focus) for (const advice of unique(account.advice)) warnings.push({ text: advice, tone: 'warn' });
  const focusIndex = focus && pace ? ordered.findIndex(window => paceWindow(pace, window) === focus.window) : -1;
  const constraining = focusIndex >= 0 ? windows[focusIndex]!
    : [...knownWindows].sort((a, b) => SEVERITY[b.tone] - SEVERITY[a.tone] || a.remaining! - b.remaining! || (a.resetAt ?? Infinity) - (b.resetAt ?? Infinity))[0] ?? null;
  return {
    account: account.account, resets: quotaResetCredits(account.resetCredits), provider: providers.length ? providers.join(', ') : 'Unknown', sources: sourceNames, badge,
    badgeTone: BADGE_TONE[badge], updatedAt, stale, windows, orphans, warnings, constraining,
    rank: lead ? failureView(lead.code).kind === 'logged_out' ? -2 : -1 : rank, urgency: focus ? focus.urgency : 0, failures, reserve: focus ? reserveLine(pace, windows.some(view => view.judged?.fresh)) : null, paced: focus !== null,
  };
}

/** Display width of a text. */
function cells(text: string): number { return stringWidth(text); }
/** Total display width of spans. */
export function spansWidth(spans: Span[]): number { return spans.reduce((total, item) => total + cells(item.text), 0); }
/** Clips text to `width` cells with an ellipsis. */
export function clipCells(text: string, width: number): string {
  if (width <= 0) return '';
  if (cells(text) <= width) return text;
  let out = '';
  for (const char of Array.from(text)) { if (cells(out + char) > width - 1) break; out += char; }
  return out + '…';
}
/** Clips a span list to `width` cells; the last visible span carries the ellipsis. */
export function fitSpans(spans: Span[], width: number): Span[] {
  if (spansWidth(spans) <= width) return spans;
  const out: Span[] = [];
  let used = 0;
  for (const item of spans) {
    const size = cells(item.text);
    if (used + size <= width) { out.push(item); used += size; continue; }
    const room = width - used;
    if (room > 0) out.push({ ...item, text: clipCells(item.text, room) });
    break;
  }
  return out;
}
/** Greedy word wrap by cells; text beyond `maxLines` is cut with an ellipsis. */
export function wrapCells(text: string, width: number, maxLines = 3): string[] {
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = current ? `${current} ${word}` : word;
    if (cells(next) <= width) { current = next; continue; }
    if (current) lines.push(current);
    current = cells(word) > width ? clipCells(word, width) : word;
  }
  if (current) lines.push(current);
  if (lines.length > maxLines) { lines.length = maxLines; lines[maxLines - 1] = clipCells(`${lines[maxLines - 1]} …`, width); }
  return lines.length ? lines : [''];
}
/** Places `right` flush against the right edge of `width`; when both cannot fit it wraps onto a second row. */
export function leftRight(left: Span[], right: Span[], width: number): Span[][] {
  if (!right.length) return [fitSpans(left, width)];
  const rightWidth = spansWidth(right), leftWidth = spansWidth(left);
  const join = (head: Span[]) => [...head, { text: ' '.repeat(Math.max(1, width - spansWidth(head) - rightWidth)), tone: 'text' as Tone }, ...right];
  if (leftWidth + 2 + rightWidth <= width) return [join(left)];
  if (width - rightWidth - 2 >= 14) return [join(fitSpans(left, width - rightWidth - 2))];
  return [fitSpans(left, width), fitSpans(right, width)];
}

/** Indentation inside a card. */
const PAD = 2;
/** Maximum bar length for extremely wide terminals. */
const MAX_BAR = 240;

/** Builds the rows of one account card at `width` cells (including its padding). */
function accountRows(view: AccountView, width: number, now: number, name: string | null): Row[] {
  const pad = width >= 12 ? PAD : 0, inner = Math.max(1, width - pad * 2), rows: Row[] = [];
  const card = (spans: Span[]) => rows.push({ spans: [...pad ? [{ text: ' '.repeat(pad), tone: 'text' as Tone }] : [], ...fitSpans(spans, inner)], card: true });
  const blank = () => rows.push({ spans: [], card: true });
  const tidy = (list: Span[][]) => { for (const spans of list) card(spans); };
  const updated = view.updatedAt === null ? 'not observed yet' : `updated ${span(Math.max(0, now - view.updatedAt))} ago${view.stale ? ' · stale' : ''}`;
  blank();
  const title = name ?? accountTitle(view.account, view.provider.split(', '));
  tidy(leftRight(
    [{ text: title, tone: 'accent', bold: true }, { text: `  ${title === view.account ? view.provider : view.account}`, tone: 'muted' }],
    // Aged evidence is a neutral state under pace; only the legacy reading reports it as a fault.
    [{ text: updated, tone: view.stale && !view.paced ? 'error' : 'muted' }, { text: '  ', tone: 'text' }, { text: `[${view.badge}]`, tone: view.badgeTone, bold: true }], inner));
  const { count, soonestExpiryMs } = view.resets;
  const expiry = soonestExpiryMs === null ? '' : soonestExpiryMs / 1000 <= now
    ? ' · expired' : ` · expires in ${span(soonestExpiryMs / 1000 - now)}`;
  card([{ text: `Resets: ${count ?? 'no data'}${expiry}`, tone: count ? 'text' : 'muted' }]);
  if (view.reserve) card([{ text: '  ', tone: 'text' } as Span, view.reserve]);
  if (!view.windows.length && !view.orphans.length) { blank(); card([{ text: 'No windows reported.', tone: 'muted' }]); }
  for (const window of view.windows) {
    blank();
    tidy(leftRight(
      [{ text: window.title, tone: 'text', bold: true }, { text: '  ', tone: 'text' }, { text: window.leftText, tone: window.tone, bold: true }],
      // A judged window names its state in text beside the colour; its reset clock is no longer painted as a fault.
      [...(window.judged && !window.failing ? [{ text: `[${windowBadge(window.judged)}]`, tone: BADGE_TONE[windowBadge(window.judged)], bold: true }, { text: '  ', tone: 'text' as Tone }] : []),
        { text: window.resetText, tone: window.stale && !window.judged ? 'error' : 'muted' }], inner));
    card(barSpans(barLayout(Math.min(MAX_BAR, inner), window.remaining, window.pace), window.tone));
    card(window.sub);
    if (window.models.length) for (const [index, line] of wrapCells(`models: ${window.models.join(', ')}`, inner, 2).entries()) card([{ text: index ? `        ${line}`.trimEnd() : line, tone: 'muted' }]);
    for (const row of window.divergent) card([{ text: '  ↳ ', tone: 'muted' }, { text: row.model, tone: 'text' }, { text: `  ${row.text}`, tone: row.tone }, ...(row.note ? [{ text: `  · ${row.note}`, tone: 'muted' as Tone }] : [])]);
  }
  if (view.orphans.length) {
    blank();
    card([{ text: 'No window reported for:', tone: 'muted' }]);
    for (const row of view.orphans) card([{ text: '  ↳ ', tone: 'muted' }, { text: row.model, tone: 'text' }, { text: `  ${row.text}`, tone: row.tone }, ...(row.note ? [{ text: `  · ${row.note}`, tone: 'muted' as Tone }] : [])]);
  }
  const shown = view.warnings.slice(0, 2), hidden = view.warnings.length - shown.length;
  if (view.warnings.length) blank();
  for (const warning of shown) for (const [index, line] of wrapCells(warning.text, inner - 2, 3).entries()) card([{ text: index ? `  ${line}` : `! ${line}`, tone: warning.tone }]);
  if (hidden > 0) card([{ text: `  +${hidden} more · press d for technical details`, tone: 'muted' }]);
  blank();
  return rows;
}

/** Names one unobserved source entry (a JSON object string from the producer) as account/source, else as reported. */
export function unobservedLabel(entry: string): string {
  try {
    const value: unknown = JSON.parse(entry);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      const account = typeof record.account === 'string' ? record.account : null, source = typeof record.source === 'string' ? record.source : null;
      if (account) return source ? `${account}/${source}` : account;
    }
  } catch { /* not JSON: show as reported */ }
  return entry;
}
/** Rows of the quota-only order as it stands at the page clock: usable models first in the producer's order, every exclusion named in text,
 * and a badge only where its evidence has not expired. Scores are technical details and stay out of the primary view. */
function orderRows(order: PaceOrderProviderView[] | undefined, width: number, names: QuotaNames): Row[] {
  if (!order?.length) return [];
  const line = (spans: Span[]): Row => ({ spans: fitSpans(spans, width), card: false });
  // Even pace and unknown need no badge: the text below already says nothing is asked of the account.
  const badge = (state: PaceState): Span[] => [{ text: '  ', tone: 'text' }, { text: `[${PACE_BADGE[state]}]`, tone: BADGE_TONE[PACE_BADGE[state]], bold: true }];
  const badged = (state: PaceState) => state !== 'steady' && state !== 'unknown';
  const rows: Row[] = [line([{ text: 'Quota-only order', tone: 'text', bold: true }, { text: '   usable models first', tone: 'muted' }])];
  order.forEach(({ provider, state, models }, index) => {
    const usable = models.some(({ model }) => model.eligibility === 'eligible');
    const head: Span[] = [{ text: ` ${index + 1}. `, tone: 'muted' }, { text: names.provider(provider.provider) ?? accountTitle(provider.provider, [provider.provider]), tone: 'text', bold: true }];
    if (usable && badged(state)) head.push(...badge(state));
    if (!usable) head.push({ text: '  all models excluded', tone: 'muted' });
    rows.push(line(head));
    for (const { model, state } of models) {
      const excluded = exclusion(model);
      const spans: Span[] = [{ text: '       ', tone: 'text' }, { text: model.model, tone: 'text' }];
      if (model.eligibility === 'eligible' && badged(state)) spans.push(...badge(state));
      if (excluded) spans.push({ text: `  ${excluded}`, tone: 'muted' });
      rows.push(line(spans));
    }
  });
  return [...rows, { spans: [], card: false }];
}

/** Builds the Quota tab body (without technical details) for a terminal of `width` cells. `pace` is the producer's
 * pace view; it leads the page with the quota-only order and judges every window it knows. */
export function quotaRows(snapshot: QuotaSnapshot | null, now: number, width: number, pace: QuotaPace | null | undefined = null): Row[] {
  const plain = (text: string, tone: Tone): Row => ({ spans: fitSpans([{ text, tone }], width), card: false });
  const view = paceForView(pace, snapshot);
  const names = quotaNames(snapshot);
  if (!snapshot) return [...orderRows(paceOrderView(view, now), width, names), plain('No Quota snapshot yet. Every value stays Unknown until the service answers.', 'muted')];
  const rows: Row[] = orderRows(paceOrderView(view, now), width, names);
  rows.push(plain(`${BAR_FILLED} left   ${BAR_EMPTY} used   ${BAR_PACE} where an even burn would be now`, 'muted'));
  if (snapshot.coverage.state !== 'complete' || snapshot.coverage.unobserved.length) {
    const missing = snapshot.coverage.unobserved.map(unobservedLabel);
    for (const line of wrapCells(`Coverage ${snapshot.coverage.state}${missing.length ? ` · not yet received: ${missing.join(', ')}` : ''}`, width, 2)) rows.push(plain(line, 'error'));
  }
  if (!snapshot.accounts.length) { rows.push(plain('', 'muted'), plain('No accounts reported by Quota.', 'muted')); return rows; }
  for (const account of snapshot.accounts) {
    rows.push(plain('', 'muted'));
    rows.push(...accountRows(accountView(account, snapshot.coverage.sources, now, paceAccount(view, account.account)), width, now, names.account(account.account)));
  }
  rows.push(plain('', 'muted'), plain('Read-only observations. Unknown means no usable sample, never zero; re-read before any decision.', 'muted'));
  return rows;
}

/** One Overview line: an account's most constraining window. */
export interface OverviewRow { account: string; badge: Badge; badgeTone: Tone; bar: BarLayout; tone: Tone; text: string; window: string | null }
/** Builds one Overview row per account; `barWidth` is the mini bar length in cells. With pace the most urgent account
 * leads (exhausted, conserve, burn priority, even pace, unknown) and the producer's own order decides inside a rank. */
export function overviewRows(snapshot: QuotaSnapshot | null, now: number, barWidth: number, pace: QuotaPace | null | undefined = null): OverviewRow[] {
  if (!snapshot) return [];
  const view = paceForView(pace, snapshot);
  const rows = snapshot.accounts.map((account): OverviewRow & { rank: number; urgency: number } => {
    const state = accountView(account, snapshot.coverage.sources, now, paceAccount(view, account.account)), window = state.constraining;
    const head = { account: account.label ?? accountTitle(state.account, state.provider.split(', ')), badge: state.badge, badgeTone: state.badgeTone, rank: state.rank, urgency: state.urgency };
    if (!window) return { ...head, bar: barLayout(barWidth, null, null), tone: 'muted', text: 'Unknown', window: null };
    const ahead = window.resetAt !== null && window.resetAt > now;
    const reset = window.resetAt === null ? 'no reset clock' : ahead ? `resets in ${span(window.resetAt - now)}` : `reset passed ${span(now - window.resetAt)} ago`;
    // Aged or missing evidence claims no balance and no countdown to a reset that passed; a reset still ahead stays a fact.
    const text = window.judged?.state === 'unknown' ? `Unknown · pace unknown${ahead ? ` · ${reset}` : ''}` : `${window.leftText} · ${reset}`;
    return { ...head, bar: barLayout(barWidth, window.remaining, window.pace), tone: window.tone, text, window: window.title };
  });
  return (view || rows.some(row => row.rank < 0) ? rows.sort((a, b) => a.rank - b.rank || a.urgency - b.urgency) : rows).map(({ rank: _rank, urgency: _urgency, ...row }) => row);
}

/** The Overview attention row: the accounts whose probe is failing, as one English line; null when none is. `status` adds the
 * accounts only the service status names. */
export function attentionLine(snapshot: QuotaSnapshot | null, status: { probeFailures?: readonly StatusProbeFailure[] } | null | undefined, now: number): string | null {
  const failing = failingAccounts(snapshot?.accounts ?? [], status);
  if (!failing.length) return null;
  const providers = (account: string) => unique((snapshot?.accounts.find(item => item.account === account)?.models ?? []).map(model => model.provider).filter(value => value !== 'Unknown'));
  return `Needs attention: ${failing.map(item => `${quotaNames(snapshot).account(item.account) ?? accountTitle(item.account, item.provider ? [item.provider] : providers(item.account))} — ${failureClause(item.lead, now)}`).join('; ')}`;
}
