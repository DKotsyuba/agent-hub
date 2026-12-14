/** Workspace settings DTOs shared by the Hub server and browser. */
import { resourceId } from './common.ts';

export const MEMORY_SETTINGS_PATH = '/api/memory/settings';
export const MEMORY_SETTINGS_HEADER = 'x-agent-hub-settings';

/** The five workspace limits exposed to the owner. */
export interface SettingsLimits {
  adds_per_hour: number;
  mutations_per_hour: number;
  adds_per_day: number;
  max_live: number;
  max_unverified: number;
}

/** Changes to the saved workspace limits. */
export type SettingsMutation =
  | { action: 'save'; limits: SettingsLimits }
  | { action: 'reset' };

/** A read or a write carrying the previous snapshot's revision. */
export type SettingsOperation = { action: 'get' } | (SettingsMutation & { revision: string });

/** Exact request body of the settings endpoint. */
export type SettingsRequest = { workspace: string } & SettingsOperation;

/** Revisioned limits and rolling usage snapshot for one workspace. Times are Unix milliseconds. `expires_at_ms` is when a
 * timed limit override set outside Hub ends; Hub only reads it and never starts or ends one. `migration_mode` is present only
 * while `agent-memory mode migration` suspends the three note write rates. */
export interface SettingsSnapshot {
  workspace: string;
  revision: string;
  defaults: SettingsLimits;
  base: SettingsLimits;
  effective: SettingsLimits;
  expires_at_ms: number | null;
  migration_mode?: true;
  usage: SettingsLimits & { hour_release_ms: number | null; day_release_ms: number | null };
}

/** Maximum value accepted for a saved quota. */
export const SETTINGS_LIMIT_MAX = 100_000;
const U32_MAX = 0xffff_ffff;

/** Narrows JSON input to an object suitable for exact field validation. */
function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Revisions are opaque tokens with a bounded UTF-8 representation. */
function isRevision(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && new TextEncoder().encode(value).length <= 128;
}

/** Validates integral counters without coercing JSON numbers or accepting imprecise integers. */
function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

/** Validates exactly the five counter keys, with bounds given by the calling contract. */
function counts(value: unknown, min: number, max: number): SettingsLimits | null {
  const fields = object(value);
  if (!fields || Object.keys(fields).length !== 5) return null;
  const { adds_per_hour, mutations_per_hour, adds_per_day, max_live, max_unverified } = fields;
  if (!integer(adds_per_hour, min, max) || !integer(mutations_per_hour, min, max)
    || !integer(adds_per_day, min, max) || !integer(max_live, min, max) || !integer(max_unverified, min, max)) return null;
  return { adds_per_hour, mutations_per_hour, adds_per_day, max_live, max_unverified };
}

/** Validates action-specific JSON fields before Hub resolves the resident or workspace. */
export function decodeSettingsRequest(value: unknown): SettingsRequest {
  const body = object(value);
  if (!body) throw new TypeError('Invalid workspace settings request.');
  const { workspace: rawWorkspace, action, revision, limits, ...extra } = body;
  const workspace = resourceId(rawWorkspace);
  if (Object.keys(extra).length > 0) throw new TypeError('Invalid workspace settings request.');
  if (action === 'get' && revision === undefined && limits === undefined) return { workspace, action };
  if (!isRevision(revision)) throw new TypeError('Invalid workspace settings request.');
  if (action === 'save') {
    const saved = counts(limits, 1, SETTINGS_LIMIT_MAX);
    if (saved) return { workspace, action, revision, limits: saved };
  }
  if (action === 'reset' && limits === undefined) return { workspace, action, revision };
  throw new TypeError('Invalid workspace settings request.');
}

/** Accepts nullable Unix milliseconds representable as a JavaScript date. */
function timestamp(value: unknown): value is number | null {
  return value === null || integer(value, 0, 8.64e15);
}

/** Validates one complete resident snapshot, including the selected workspace echo and all usage fields. */
export function decodeSettingsSnapshot(workspace: string, value: unknown): SettingsSnapshot {
  const data = object(value);
  if (!data) throw new TypeError('Invalid workspace settings snapshot.');
  const { workspace: echoed, revision, defaults, base, effective, expires_at_ms, migration_mode, usage, ...extra } = data;
  if (migration_mode !== undefined && typeof migration_mode !== 'boolean') throw new TypeError('Invalid workspace mode.');
  const defaultLimits = counts(defaults, 0, U32_MAX);
  const baseLimits = counts(base, 0, U32_MAX);
  const effectiveLimits = counts(effective, 0, U32_MAX);
  const usageFields = object(usage);
  if (echoed !== workspace || !isRevision(revision) || !defaultLimits || !baseLimits || !effectiveLimits
    || !timestamp(expires_at_ms) || !usageFields || Object.keys(extra).length > 0) throw new TypeError('Invalid workspace settings snapshot.');
  const { hour_release_ms, day_release_ms, ...counters } = usageFields;
  const used = counts(counters, 0, Number.MAX_SAFE_INTEGER);
  if (!used || !timestamp(hour_release_ms) || !timestamp(day_release_ms)) throw new TypeError('Invalid workspace settings snapshot.');
  return { workspace, revision, defaults: defaultLimits, base: baseLimits, effective: effectiveLimits,
    expires_at_ms, ...(migration_mode ? { migration_mode } : {}), usage: { ...used, hour_release_ms, day_release_ms } };
}
