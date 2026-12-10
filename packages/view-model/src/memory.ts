/** Framework-free Memory page model: workspace selection, state tones, progress parts, references and cost. */
import type { MemoryEntry, MemoryProgress, MemoryState, Observation } from '../../domain/src/index.ts';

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
