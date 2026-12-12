/** Agent Memory projections: workspace status and compact search results, shared by the server, fixtures and browser. */
import { resourceId } from './common.ts';
import { memoryNotesSummary } from './memory-notes.ts';
import { array, bool, count, nullable, number, object, oneOf, optional, text, type Decoded } from './schema.ts';

/** Result count bounds of one search; the resident accepts 1 through 20 primary hits. */
export const MEMORY_SEARCH = { default: 8, max: 20 } as const;

/** Lifecycle of one workspace index: serving a completed build, building now, last refresh failed, or no build yet. */
export const memoryState = oneOf('ready', 'building', 'failed', 'unbuilt');
/** Lifecycle of one workspace index. */
export type MemoryState = Decoded<typeof memoryState>;

/**
 * Progress of the build running now. A resident older than 0.7.5 publishes only a phase label, elapsed time and
 * chunk count in its status line, so every field is nullable and absence never claims zero.
 */
export const memoryProgress = object({
  phase: nullable(text), percent: nullable(count), elapsedMs: nullable(count),
  filesDone: nullable(count), filesTotal: nullable(count), chunks: nullable(count),
  inputsDone: nullable(count), inputsTotal: nullable(count), etaMs: nullable(count),
});
export type MemoryProgress = Decoded<typeof memoryProgress>;

/** The last completed build: when, how long, what it holds and how large the index is. */
export const memoryBuild = object({
  builtAtMs: nullable(count), mode: nullable(text), seconds: nullable(number),
  chunks: nullable(count), files: nullable(count), commits: nullable(count), reports: nullable(count), indexBytes: nullable(count),
  sources: array(object({ kind: text, count })),
});
export type MemoryBuild = Decoded<typeof memoryBuild>;

/** Outcome of the latest `git fetch` of one member's base ref. */
export const memoryFetchOutcome = oneOf('pending', 'updated', 'unchanged', 'failed');
export type MemoryFetchOutcome = Decoded<typeof memoryFetchOutcome>;

/** One member repository: its base ref, the revisions its snapshot pins and its latest fetch; the resident reports the fetch age coarsely. */
export const memoryMember = object({
  name: text, base: nullable(text), revisions: array(text),
  fetch: nullable(object({ outcome: memoryFetchOutcome, ageSeconds: nullable(count), error: nullable(text) })),
});
export type MemoryMember = Decoded<typeof memoryMember>;

/** Pool observer health of the last build; absent when that build did not read the Pool source. */
export const memoryPool = object({
  reachable: bool, poolsSeen: nullable(count), poolsInScope: nullable(count), poolsLinked: nullable(count), runAttestations: nullable(count),
});
export type MemoryPool = Decoded<typeof memoryPool>;

/** Embedding model, coverage and the approximate price of the last build. */
export const memoryEmbedding = object({
  model: nullable(text), host: nullable(text), dimensions: nullable(count),
  embeddedChunks: nullable(count), reusedVectors: nullable(count), tokens: nullable(count), estimatedUsd: nullable(number),
});
export type MemoryEmbedding = Decoded<typeof memoryEmbedding>;

/**
 * One scheduler attempt or completed batch of the notes cleanup (vacuum). `state` is the resident's own word and may be
 * one the page does not know; every other field is null when unknown. `actions` and `byAction` count operations, not
 * bytes or unique notes, and `byAction` keeps the operation names exactly as the resident recorded them.
 */
export const memoryVacuumRun = object({
  state: text, model: nullable(text), startedAtMs: nullable(count), finishedAtMs: nullable(count),
  actions: nullable(count), maxActions: nullable(count),
  byAction: nullable(array(object({ action: text, count }))),
});
export type MemoryVacuumRun = Decoded<typeof memoryVacuumRun>;

/**
 * Notes cleanup of one workspace: its configuration, the next scheduled time, the latest scheduler attempt (which may
 * have been refused or skipped) and the latest completed real batch when the resident can tell it.
 */
export const memoryVacuum = object({
  enabled: bool, models: array(text), window: nullable(text), nextAtMs: nullable(count),
  lastRun: nullable(memoryVacuumRun), lastCompleted: nullable(memoryVacuumRun),
});
export type MemoryVacuum = Decoded<typeof memoryVacuum>;

/** One workspace as the resident's status page describes it. */
export const memoryWorkspace = object({
  name: text, state: memoryState,
  /** The resident's own service line, kept for display when no structured field covers it. */
  summary: text, lastResult: nullable(text), failure: nullable(text),
  /** False for a resident that does not publish the structured `Progress` line (older than 0.7.5). */
  structured: bool, progress: nullable(memoryProgress),
  build: nullable(memoryBuild), members: array(memoryMember),
  fetch: nullable(object({ seconds: nullable(count), disabled: bool })),
  warnings: array(text), pool: nullable(memoryPool), embedding: nullable(memoryEmbedding),
  /** Counters of the resident's notes; null when its status page carries no notes line, absent from a Hub that predates them. */
  notes: optional(nullable(memoryNotesSummary)),
  /** Notes cleanup read from the first status page's `data.vacuum`; absent when the resident does not publish it. */
  vacuum: optional(memoryVacuum),
});
export type MemoryWorkspace = Decoded<typeof memoryWorkspace>;

/** One configured workspace: its status, or the safe resident code that stopped the read. */
export const memoryEntry = object({ name: resourceId, code: nullable(text), workspace: nullable(memoryWorkspace) });
export type MemoryEntry = Decoded<typeof memoryEntry>;

/** Every workspace the Hub knows; `configured` tells whether the list comes from Hub configuration or the resident itself. */
export const memoryOverview = object({ configured: bool, workspaces: array(memoryEntry) });
export type MemoryOverview = Decoded<typeof memoryOverview>;

/** One search hit: rank, role, the pinned reference and the first lines of its evidence. */
export const memoryHit = object({
  rank: count, role: text, reference: text, current: bool,
  lines: array(object({ line: nullable(count), text })),
});
export type MemoryHit = Decoded<typeof memoryHit>;

/** Compact search result; `more` is true when the resident held back further evidence behind a continuation. */
export const memorySearch = object({ workspace: resourceId, query: text, hits: array(memoryHit), more: bool });
export type MemorySearch = Decoded<typeof memorySearch>;
