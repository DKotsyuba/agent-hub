/** Wire validation and safe HTTP refusals for private Agent Memory settings. */
import { resourceId } from '@agent-hub/domain';
import { HubError } from './errors.ts';

export const MEMORY_SETTINGS_PATH = '/api/memory/settings';
export const MEMORY_SETTINGS_HEADER = 'x-agent-hub-settings';

/** The five workspace limits exposed to the owner. */
interface Limits {
  adds_per_hour: number;
  mutations_per_hour: number;
  adds_per_day: number;
  max_live: number;
  max_unverified: number;
}

/** Settings actions carry only the fields used by the resident for that action. */
export type SettingsRequest = { workspace: string } & (
  | { action: 'get' }
  | { action: 'save'; revision: string; limits: Limits }
  | { action: 'migrate'; revision: string; hours: number }
  | { action: 'end' | 'reset'; revision: string }
);

/** Revisioned limits and rolling usage snapshot for one workspace. Times are Unix milliseconds. */
interface SettingsSnapshot {
  workspace: string;
  revision: string;
  defaults: Limits;
  base: Limits;
  effective: Limits;
  expires_at_ms: number | null;
  usage: Limits & { hour_release_ms: number | null; day_release_ms: number | null };
}

const MIGRATION_HOURS = new Set([1, 4, 12, 24, 48, 72]);
const SAVED_LIMIT_MAX = 100_000;
const U32_MAX = 0xffff_ffff;

/** Narrows JSON input to an object suitable for exact field validation. */
function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Revisions are opaque tokens with a bounded UTF-8 representation. */
function isRevision(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= 128;
}

/** Validates integral counters without coercing JSON numbers or accepting imprecise integers. */
function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

/** Validates exactly the five counter keys, with bounds given by the calling contract. */
function counts(value: unknown, min: number, max: number): Limits | null {
  const fields = object(value);
  if (!fields || Object.keys(fields).length !== 5) return null;
  const { adds_per_hour, mutations_per_hour, adds_per_day, max_live, max_unverified } = fields;
  if (!integer(adds_per_hour, min, max) || !integer(mutations_per_hour, min, max)
    || !integer(adds_per_day, min, max) || !integer(max_live, min, max) || !integer(max_unverified, min, max)) return null;
  return { adds_per_hour, mutations_per_hour, adds_per_day, max_live, max_unverified };
}

/** Validates action-specific JSON fields before Hub resolves the resident or workspace. */
export function parseSettingsRequest(value: unknown): SettingsRequest {
  const body = object(value);
  if (!body) throw new HubError('invalid_request');
  const { workspace: rawWorkspace, action, revision, limits, hours, ...extra } = body;
  let workspace: string;
  try { workspace = resourceId(rawWorkspace); } catch { throw new HubError('invalid_request'); }
  if (Object.keys(extra).length > 0) throw new HubError('invalid_request');
  if (action === 'get' && revision === undefined && limits === undefined && hours === undefined) return { workspace, action };
  if (!isRevision(revision)) throw new HubError('invalid_request');
  if (action === 'save' && hours === undefined) {
    const saved = counts(limits, 1, SAVED_LIMIT_MAX);
    if (saved) return { workspace, action, revision, limits: saved };
  }
  if (action === 'migrate' && limits === undefined && typeof hours === 'number' && MIGRATION_HOURS.has(hours)) {
    return { workspace, action, revision, hours };
  }
  if ((action === 'end' || action === 'reset') && limits === undefined && hours === undefined) return { workspace, action, revision };
  throw new HubError('invalid_request');
}

/** Validates a nullable nonnegative Unix timestamp in milliseconds. */
function timestamp(value: unknown): value is number | null {
  return value === null || integer(value, 0, Number.MAX_SAFE_INTEGER);
}

/** Validates one complete resident snapshot, including the selected workspace echo and all usage fields. */
export function parseSettingsSnapshot(workspace: string, data: Record<string, unknown>): SettingsSnapshot {
  const { workspace: echoed, revision, defaults, base, effective, expires_at_ms, usage, ...extra } = data;
  const defaultLimits = counts(defaults, 0, U32_MAX);
  const baseLimits = counts(base, 0, U32_MAX);
  const effectiveLimits = counts(effective, 0, U32_MAX);
  const usageFields = object(usage);
  if (echoed !== workspace || !isRevision(revision) || !defaultLimits || !baseLimits || !effectiveLimits
    || !timestamp(expires_at_ms) || !usageFields || Object.keys(extra).length > 0) throw new HubError('invalid_projection');
  const { hour_release_ms, day_release_ms, ...counters } = usageFields;
  const used = counts(counters, 0, Number.MAX_SAFE_INTEGER);
  if (!used || !timestamp(hour_release_ms) || !timestamp(day_release_ms)) throw new HubError('invalid_projection');
  return { workspace, revision, defaults: defaultLimits, base: baseLimits, effective: effectiveLimits,
    expires_at_ms, usage: { ...used, hour_release_ms, day_release_ms } };
}

/** The stable settings refusal codes and their safe HTTP representation. */
const SETTINGS_ERRORS = {
  invalid_settings: { status: 400, message: 'Invalid workspace settings.' },
  settings_conflict: { status: 409, message: 'Workspace settings changed. Refresh them before saving again.' },
  settings_unavailable: { status: 503, message: 'Workspace settings are unavailable.' },
} as const;

/** A known resident refusal, carrying only its public code. */
export class SettingsError extends Error {
  constructor(readonly code: keyof typeof SETTINGS_ERRORS) { super(code); }
}

/** Converts only recognized settings-specific codes to HTTP errors. */
export function settingsRefusal(code: string): SettingsError | null {
  if (code === 'invalid_settings' || code === 'settings_conflict' || code === 'settings_unavailable') return new SettingsError(code);
  return null;
}

/** Sends the failure without resident diagnostics or a revision that could overwrite concurrent edits on retry. */
export function settingsErrorResponse(error: SettingsError, requestId: string): Response {
  const { status, message } = SETTINGS_ERRORS[error.code];
  return Response.json({ error: { code: error.code, message, requestId, retryable: false } },
    { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}
