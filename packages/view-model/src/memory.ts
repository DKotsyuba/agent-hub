/** Framework-free Memory page model: workspace selection, state tones, progress parts, references and cost. */
import type { MemoryEntry, MemoryProgress, MemoryState, MemoryVacuum, MemoryVacuumRun, Observation } from '../../domain/src/index.ts';

/** Tone of each lifecycle state, matching the shared status badges. */
export function memoryTone(state: MemoryState): 'good' | 'active' | 'error' | 'neutral' {
  return state === 'ready' ? 'good' : state === 'building' ? 'active' : state === 'failed' ? 'error' : 'neutral';
}

/**
 * Picks the workspace to show: the requested one when listed, otherwise the first that needs attention
 * (building, failed or unbuilt) so a problem is visible without a click, otherwise the first.
 */
export function selectMemoryWorkspace(entries: readonly MemoryEntry[], requested: string | null): string | null {
  if (requested && entries.some(entry => entry.name === requested)) return requested;
  const attention = entries.find(entry => entry.workspace === null || entry.workspace.state !== 'ready');
  return (attention ?? entries[0])?.name ?? null;
}

/** One counter of a running build, for example `2711 / 4214` files. */
export type MemoryProgressPart = { kind: 'files' | 'inputs' | 'chunks'; done: number | null; total: number | null };

/**
 * Counters worth showing next to the bar, in reading order. A legacy resident reports only chunks; a structured one adds
 * files and embedding inputs once their totals are known. A total of zero means "not known yet" and hides the pair.
 */
export function memoryProgressParts(progress: MemoryProgress): MemoryProgressPart[] {
  const parts: MemoryProgressPart[] = [];
  if (progress.filesTotal) parts.push({ kind: 'files', done: progress.filesDone, total: progress.filesTotal });
  if (progress.inputsTotal) parts.push({ kind: 'inputs', done: progress.inputsDone, total: progress.inputsTotal });
  if (progress.chunks) parts.push({ kind: 'chunks', done: progress.chunks, total: null });
  return parts;
}

/** The resident's machine phase names, which the page localizes; an unknown or legacy label is shown as received. */
export const MEMORY_PHASES = ['check', 'scan', 'parse', 'graph', 'embed', 'link', 'publish'] as const;

/** Whether a phase name is one the page has a localized label for. */
export function knownMemoryPhase(phase: string | null): phase is (typeof MEMORY_PHASES)[number] {
  return phase !== null && (MEMORY_PHASES as readonly string[]).includes(phase);
}

/** Leading characters of a revision hash, as Git abbreviates it. */
export function shortRevision(revision: string): string {
  return revision.slice(0, 10);
}

/** A source reference split into its file path, line range and pinned revision; any part may be absent. */
export type MemoryReference = { path: string; range: string | null; revision: string | null };

/** Splits `repo/path.rs:10-30@origin/main` without assuming a range or a revision. */
export function splitMemoryReference(reference: string): MemoryReference {
  const at = reference.lastIndexOf('@');
  const revision = at > 0 ? reference.slice(at + 1) || null : null;
  const head = at > 0 ? reference.slice(0, at) : reference;
  const range = /:(\d+(?:-\d+)?)$/.exec(head);
  return { path: range ? head.slice(0, range.index) : head, range: range?.[1] ?? null, revision };
}

/** Approximate embedding cost in US dollars: tiny amounts keep their significant digits, zero stays zero. */
export function memoryUsd(value: number, tag: string): string {
  if (value === 0) return new Intl.NumberFormat(tag, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol' }).format(0);
  const digits = value < 0.01 ? 5 : value < 1 ? 4 : 2;
  return new Intl.NumberFormat(tag, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: 2, maximumFractionDigits: digits }).format(value);
}

/** Localization key for the notice shown when the Memory source gave no workspace data. */
export function memoryNotice(observation: Pick<Observation, 'outcome'> | undefined, configured: boolean): string {
  switch (observation?.outcome) {
    case 'incompatible': return 'Memory incompatible';
    case 'invalid': return 'Memory invalid';
    case 'missing': return configured ? 'Memory no workspaces' : 'Memory not configured';
    case 'ok': case 'partial': return configured ? 'Memory no workspaces' : 'Memory not configured';
    default: return 'Memory unavailable';
  }
}

/** Localization key for a resident refusal code shown beside one workspace or a search; unknown codes read as unavailable. */
export function memoryCodeKey(code: string | null | undefined): string {
  switch (code) {
    case 'invalid_workspace': return 'Memory code invalid_workspace';
    case 'index_building': return 'Memory code index_building';
    case 'index_not_ready': return 'Memory code index_not_ready';
    case 'resident_busy': return 'Memory code resident_busy';
    case 'unauthorized': return 'Memory code unauthorized';
    case 'invalid_query': return 'Memory code invalid_query';
    default: return 'Memory code unavailable';
  }
}

/** Run states of the notes cleanup scheduler that the page has a localized label for; any other word is shown as received. */
export const MEMORY_VACUUM_STATES = ['starting', 'running', 'finished', 'refused', 'failed', 'skipped'] as const;

/** Whether a cleanup run state is one the page has a localized label for. */
export function knownVacuumState(state: string): state is (typeof MEMORY_VACUUM_STATES)[number] {
  return (MEMORY_VACUUM_STATES as readonly string[]).includes(state);
}

/** Tone of a cleanup run state: finished is good, a start or run in progress is active, a failure is an error, the rest is neutral. */
export function vacuumTone(state: string): 'good' | 'active' | 'error' | 'neutral' {
  return state === 'finished' ? 'good' : state === 'running' || state === 'starting' ? 'active' : state === 'failed' ? 'error' : 'neutral';
}

/** Whether the scheduler reports a cleanup as starting or running; the card header then shows the in-progress badge. */
export function vacuumInProgress(vacuum: Pick<MemoryVacuum, 'lastRun'> | null | undefined): boolean {
  const state = vacuum?.lastRun?.state.trim().toLowerCase();
  return state === 'starting' || state === 'running';
}

/** Wall time of a cleanup run in milliseconds; null unless both ends are known and in order, so a running or unknown run shows no length. */
export function vacuumDuration(run: Pick<MemoryVacuumRun, 'startedAtMs' | 'finishedAtMs'>): number | null {
  const { startedAtMs: start, finishedAtMs: end } = run;
  return start !== null && end !== null && end >= start ? end - start : null;
}

/**
 * Largest gap, in milliseconds, between the start (and between the finish) of a scheduler attempt and of the database record of the same batch.
 * Live data shows 34 to 51 ms; anything near a second would already be a different pass, so the bound stays sub-second.
 */
export const VACUUM_EQUIVALENT_MS = 500;

/** A cleanup run that may carry a stable identifier when the producer publishes one; no current producer does. */
export type MemoryVacuumRunWithId = MemoryVacuumRun & { id?: string | null };

/** Operation counts of a run as a name-sorted list without zero entries, so equal counts compare equal in any order. */
function vacuumOperationCounts(run: MemoryVacuumRun): string[] {
  return (run.byAction ?? []).filter(item => item.count > 0).map(item => item.action.toLowerCase() + '=' + item.count).sort();
}

/** Whether two moments are both unknown or both known and within the equivalence bound. */
function nearMoment(a: number | null, b: number | null): boolean {
  return a === null || b === null ? a === b : Math.abs(a - b) <= VACUUM_EQUIVALENT_MS;
}

/**
 * Whether two cleanup runs describe the same completed batch, so the card shows it once instead of as attempt and completed.
 * A shared identifier decides alone when both runs carry one. Otherwise the runs must both be `finished` (a running, refused,
 * failed or skipped attempt is never merged), with the same model and counters, and start and finish within a sub-second bound:
 * the scheduler and the database record the same pass a few milliseconds apart.
 */
export function sameVacuumRun(a: MemoryVacuumRun | null, b: MemoryVacuumRun | null): boolean {
  if (a === null || b === null) return false;
  const left = (a as MemoryVacuumRunWithId).id, right = (b as MemoryVacuumRunWithId).id;
  if (typeof left === 'string' && left && typeof right === 'string' && right) return left === right;
  const state = a.state.trim().toLowerCase();
  if (state !== 'finished' || state !== b.state.trim().toLowerCase()) return false;
  if (a.model !== b.model || a.actions !== b.actions || a.maxActions !== b.maxActions) return false;
  if (a.startedAtMs === null || a.finishedAtMs === null || b.startedAtMs === null || b.finishedAtMs === null) return false;
  if (!nearMoment(a.startedAtMs, b.startedAtMs) || !nearMoment(a.finishedAtMs, b.finishedAtMs)) return false;
  const leftCounts = vacuumOperationCounts(a), rightCounts = vacuumOperationCounts(b);
  return leftCounts.length === rightCounts.length && leftCounts.every((item, index) => item === rightCounts[index]);
}

/** The runs the cleanup card describes: the completed batch alone when the latest attempt is that same batch, otherwise attempt and completed apart. */
export type MemoryVacuumSections = { kind: 'attempt' | 'completed'; run: MemoryVacuumRun }[];

/** Splits the history into sections; equivalent runs yield only the completed one (the authoritative record), and both runs unknown yield none. */
export function vacuumSections(vacuum: MemoryVacuum): MemoryVacuumSections {
  const { lastRun, lastCompleted } = vacuum;
  if (lastRun && lastCompleted && sameVacuumRun(lastRun, lastCompleted)) return [{ kind: 'completed', run: lastCompleted }];
  return [...lastRun ? [{ kind: 'attempt' as const, run: lastRun }] : [], ...lastCompleted ? [{ kind: 'completed' as const, run: lastCompleted }] : []];
}

/**
 * Operation names the resident is known to record, mapped to their localization key suffix. A name outside this list is
 * shown exactly as recorded; the numbers are never regrouped.
 */
const VACUUM_OPERATIONS: Record<string, string> = {
  merge: 'merge', merged: 'merge', update: 'update', updated: 'update', flag: 'flag', flagged: 'flag',
  forget: 'forget', forgotten: 'forget', supersede: 'supersede', superseded: 'supersede',
};

/** Localization key of a recorded operation name, or null when the name should be shown as received. */
export function vacuumOperationKey(action: string): string | null {
  const name = action.toLowerCase();
  return Object.hasOwn(VACUUM_OPERATIONS, name) ? 'Memory vacuum op ' + VACUUM_OPERATIONS[name] : null;
}
