/** Framework-free Memory duplicates model: trend deltas and chart points, label and status tones, repository ordering and reference splitting. */
import type { DuplicateCheck, DuplicateCheckStatus, DuplicateCorpus, DuplicateMode, DuplicateSummary, DuplicateTrendPoint } from '../../domain/src/index.ts';
import { DUPLICATE_LABELS, DUPLICATE_REAL_LABELS } from '../../domain/src/index.ts';
import type { NoteTone } from './memory-notes.ts';

/** Change of one mode between the two newest computations; null without a previous one. Newest first, as the resident lists them. */
export function duplicateDelta(history: readonly DuplicateTrendPoint[], mode: DuplicateMode): number | null {
  return history.length < 2 ? null : history[0][mode] - history[1][mode];
}

/** Tone of a change in group count: fewer duplicates is good, more is a warning, no change is neutral. */
export function deltaTone(delta: number | null): NoteTone {
  return delta === null || delta === 0 ? 'neutral' : delta < 0 ? 'good' : 'warning';
}

/** One plotted point: x and y in a `width` by `height` box, oldest on the left; `value` is the group count of the mode. */
export type TrendPlot = { x: number; y: number; value: number; at: number };

/**
 * Points of one mode's trend for an SVG box with `pad` inside the edges. The resident lists newest first, so the points are
 * reversed; a flat or single-point series is drawn on the middle line, never at a divide-by-zero position.
 */
export function trendPlot(history: readonly DuplicateTrendPoint[], mode: DuplicateMode, width: number, height: number, pad = 4): TrendPlot[] {
  const ordered = [...history].reverse();
  const values = ordered.map(point => point[mode]);
  const low = Math.min(...values), high = Math.max(...values);
  return ordered.map((point, index) => ({
    x: ordered.length === 1 ? width / 2 : pad + index * (width - 2 * pad) / (ordered.length - 1),
    y: high === low ? height / 2 : height - pad - (point[mode] - low) / (high - low) * (height - 2 * pad),
    value: point[mode], at: point.computedAtMs,
  }));
}

/** Whether a check label names a real unification candidate (`same_logic_rewrite` or `near_copy`). */
export function realLabel(label: string): boolean {
  return (DUPLICATE_REAL_LABELS as readonly string[]).includes(label);
}

/** Tone of a check label: the two real ones are warnings to act on, the rest are informative. */
export function labelTone(label: string): NoteTone {
  return realLabel(label) ? 'warning' : 'neutral';
}

/** Whether a label is one the page has a localized name for. */
export function knownLabel(label: string): boolean {
  return (DUPLICATE_LABELS as readonly string[]).includes(label);
}

/** Tone of a semantic check's lifecycle. */
export function checkTone(status: DuplicateCheckStatus): NoteTone {
  return status === 'done' ? 'good' : status === 'failed' ? 'error' : 'active';
}

/** Repository name filter: every repository a summary lists, largest total first, with the groups that touch it. */
export function repoRows(summary: Pick<DuplicateSummary, 'repos'>): DuplicateSummary['repos'] {
  return [...summary.repos].sort((a, b) => b.exact + b.renamed + b.near - (a.exact + a.renamed + a.near) || a.name.localeCompare(b.name));
}

/** A duplicate reference `repo@rev:path:A-B` split into its parts; a reference of another shape (`note-N`, `note-N#slug`) stays whole. */
export type DuplicateReference = { repo: string; revision: string; path: string; range: string | null } | { raw: string };

/** Splits `repo@rev:path:A-B`; a note reference stays raw. */
export function splitDuplicateReference(reference: string): DuplicateReference {
  const match = /^([^@:\s/]+)@([^:\s]+):(.+?)(?::(\d+(?:-\d+)?))?$/.exec(reference);
  return match ? { repo: match[1], revision: match[2], path: match[3], range: match[4] ?? null } : { raw: reference };
}

/** Localization key for the notice shown when a duplicate read gave nothing to list: older resident or a refusal code. */
export function duplicatesNoticeKey(support: 'ok' | 'unsupported' | undefined, code: string | null | undefined): string {
  if (support === 'unsupported') return 'Duplicates unsupported';
  return code === 'invalid_workspace' ? 'Memory code invalid_workspace' : 'Duplicates unavailable';
}

/** Whether a check is still being made (starting or running); a new one must not be started meanwhile. */
export function checkInFlight(check: Pick<DuplicateCheck, 'status'> | null | undefined): boolean {
  return check?.status === 'starting' || check?.status === 'running';
}

/** Pairs a check judged to be real duplicates (`same_logic_rewrite` plus `near_copy`); null while nothing is labelled. */
export function confirmedDuplicates(check: Pick<DuplicateCheck, 'counts' | 'labelled'>): number | null {
  return check.labelled === 0 && check.counts.length === 0 ? null
    : check.counts.reduce((sum, item) => sum + (realLabel(item.label) ? item.count : 0), 0);
}

/**
 * The models that actually judged pairs: those of agents that finished a batch without an error, in the order they ran, and the
 * configured chain only when no agent reports one. A model that refused or failed is not listed as having run.
 */
export function actualModels(check: Pick<DuplicateCheck, 'agents' | 'models'>): string[] {
  const ran = check.agents.filter(agent => agent.model && !agent.error && agent.status !== 'failed').map(agent => agent.model as string);
  const unique = [...new Set(ran)];
  return unique.length ? unique : check.models;
}

/** The latest-check read as the card needs it: the latest check, the latest completed one and whether a start is allowed. */
export type DuplicateCheckCardInput = { check: DuplicateCheck | null; lastCompleted?: DuplicateCheck | null; completedByCorpus?: Partial<Record<DuplicateCorpus, DuplicateCheck | null>>; canStart?: boolean };

/** What the compact card shows for one corpus. */
export interface DuplicateCard {
  /** The latest attempt for the corpus (running, failed or done); null when the latest check belongs to the other corpus or none exists. */
  latest: DuplicateCheck | null;
  /** The newest completed check of the corpus: the latest itself when done, otherwise the last completed one of the same corpus. */
  completed: DuplicateCheck | null;
  /** A check of either corpus is being made, so no start is offered. */
  busy: boolean;
  /** The corpus of the check being made when it is not the selected one. */
  busyElsewhere: DuplicateCheck['corpus'] | null;
}

/** Picks the checks of the selected corpus; a check of the other corpus never stands in for it, so "Код" and "Документы" never mix. */
export function duplicateCard(page: DuplicateCheckCardInput, corpus: DuplicateCorpus): DuplicateCard {
  const latest = page.check && page.check.corpus === corpus ? page.check : null;
  const completed = [latest, page.completedByCorpus?.[corpus], page.lastCompleted]
    .find(check => check?.status === 'done' && check.corpus === corpus) ?? null;
  const busy = checkInFlight(page.check);
  return { latest, completed, busy, busyElsewhere: busy && page.check && page.check.corpus !== corpus ? page.check.corpus : null };
}

/** Whether the manual start button is usable: the Hub allows it, no check is in flight and no request of this page is outstanding. */
export type DuplicateStartGate = 'ready' | 'busy' | 'denied' | 'old';

/** `old` is a Hub that publishes no `canStart` at all, `denied` one that says no, `busy` an active check or an outstanding request. A running check takes precedence because it makes `canStart` false. */
export function duplicateStartGate(page: Pick<DuplicateCheckCardInput, 'check' | 'canStart'>, pending: boolean): DuplicateStartGate {
  if (page.canStart === undefined) return 'old';
  if (checkInFlight(page.check)) return 'busy';
  if (!page.canStart) return 'denied';
  return pending ? 'busy' : 'ready';
}

/** The part of a check that changes when a new one begins; compares equal for the same check read twice. */
export function checkSignature(check: DuplicateCheck | null): string {
  return check ? [check.corpus, check.status, check.startedAtMs, check.finishedAtMs].join('|') : '';
}
