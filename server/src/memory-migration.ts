/** Validates the HTTP and resident data for the Agent Memory Markdown migration. */
import { migrationMetadata, resourceId, type MigrationMetadata } from '@agent-hub/domain';
import { HubError } from './errors.ts';
import { clean, record, whole } from './memory-text.ts';

export const MEMORY_MIGRATION_PATH = '/api/v1/memory/migration';
/** Maximum preview frame in bytes, including the NDJSON delimiter. */
export const MIGRATION_REPLY_LIMIT = 256 * 1024 + 1;
/** Bounds projection work within a single frame. */
const MAX_ROWS = 256;
/** Matches the resident inventory limit on repository-relative Git paths in UTF-8 bytes. */
const MAX_PATH_BYTES = 4096;
const UNSAFE_DISPLAY = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u;

/** The action-specific arguments sent to the resident. */
export type MigrationArguments =
  | { action: 'status'; offset: number }
  | { action: 'scan' }
  | { action: 'apply'; plan: string };

/** A migration request with its workspace as a separate resident selection. */
export type MigrationRequest = { workspace: string } & MigrationArguments;

/** One source section in the preview, with display text and a repository-relative location. */
interface MigrationRow {
  repo: string;
  path: string;
  line: number;
  heading: string;
  category: string;
  status?: string | null;
  title: string;
  action: 'add' | 'duplicate' | 'review';
  reason: string;
  note: string | null;
  protected: boolean;
}

const migrationFailures = ['section_limit', 'inventory', 'policy', 'classification', 'matching',
  'source_changed', 'validation', 'quota', 'commit', 'coverage', 'interrupted', 'storage'] as const;

/** One snapshot with bounded preview rows and optional safe metadata for a failed migration. */
export interface MigrationPage extends MigrationMetadata {
  workspace: string;
  state: 'idle' | 'running' | 'ready' | 'applied' | 'failed';
  plan: string | null;
  can_scan: boolean;
  can_apply: boolean;
  files: number;
  sections: number;
  adds: number;
  duplicates: number;
  review: number;
  protected: number;
  rows: MigrationRow[];
  next: number | null;
  failure?: typeof migrationFailures[number];
  section_limit?: number;
  error: null;
}

/** The digest is an opaque 64-digit hexadecimal token. Preserve its case for exact comparisons. */
function isPlan(value: unknown): value is string {
  return typeof value === 'string' && value.length === 64 && /^[0-9a-f]+$/i.test(value);
}

/** Validates a workspace name without exposing validation internals. */
function requestWorkspace(value: unknown): string {
  try { return resourceId(value); } catch { throw new HubError('invalid_request'); }
}

/** Accepts exactly one workspace and an optional nonnegative safe-integer offset (default zero). */
export function parseMigrationQuery(query: URLSearchParams): MigrationRequest & { action: 'status' } {
  const workspace = requestWorkspace(query.get('workspace'));
  const raw = query.get('offset');
  if ([...query.keys()].some(key => key !== 'workspace' && key !== 'offset')
    || query.getAll('workspace').length !== 1 || query.getAll('offset').length > 1
    || raw !== null && !/^(?:0|[1-9][0-9]{0,15})$/.test(raw)) throw new HubError('invalid_request');
  const offset = whole(raw === null ? 0 : Number(raw));
  if (offset === null) throw new HubError('invalid_request');
  return { workspace, action: 'status', offset };
}

/** Allows only an explicit scan or an apply carrying the owner's exact plan token. */
export function parseMigrationAction(value: unknown): Exclude<MigrationRequest, { action: 'status' }> {
  const { workspace: raw, action, plan, ...extra } = record(value);
  const workspace = requestWorkspace(raw);
  if (Object.keys(extra).length === 0) {
    if (action === 'scan' && plan === undefined) return { workspace, action };
    if (action === 'apply' && isPlan(plan)) return { workspace, action, plan };
  }
  throw new HubError('invalid_request');
}

/** Projects bounded prose after stripping display controls and URL credentials. */
function displayText(value: unknown): string {
  if (typeof value !== 'string') throw new HubError('invalid_projection');
  const flat = value.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]+/gu, ' ');
  return clean(flat.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#]*@/gi, '$1'));
}

/** Preserves a relative location exactly or rejects it when it would be unsafe or ambiguous to display. */
function relativeLocation(value: unknown): string {
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > MAX_PATH_BYTES || UNSAFE_DISPLAY.test(value) || value.includes('\\')
    || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value) || value.split('/').some(part => part === '' || part === '.' || part === '..')) {
    throw new HubError('invalid_projection');
  }
  return value;
}

/** Projects the documented row fields, rejecting a malformed row rather than presenting a partial plan. */
function parseRow(value: unknown): MigrationRow {
  const { repo, path, line: rawLine, heading, category, status, title, action, reason, note, protected: protectedRow } = record(value);
  const line = whole(rawLine);
  if (line === null || line < 1 || (action !== 'add' && action !== 'duplicate' && action !== 'review')
    || typeof protectedRow !== 'boolean') throw new HubError('invalid_projection');
  return { repo: relativeLocation(repo), path: relativeLocation(path), line, heading: displayText(heading),
    category: displayText(category), ...(status == null ? {} : { status: displayText(status) }), title: displayText(title), action, reason: displayText(reason),
    note: note === null ? null : displayText(note), protected: protectedRow };
}

/** Validates the snapshot and projects only recognized failure codes and safe numeric limits. */
export function parseMigrationPage(workspace: string, offset: number, data: Record<string, unknown>): MigrationPage {
  const { workspace: echoed, state, plan, can_scan, can_apply, rows, next: rawNext, error } = data;
  if (echoed !== workspace || (state !== 'idle' && state !== 'running' && state !== 'ready' && state !== 'applied' && state !== 'failed')
    || (plan !== null && !isPlan(plan)) || typeof can_scan !== 'boolean' || typeof can_apply !== 'boolean'
    || (can_apply && (state !== 'ready' || plan === null)) || !Array.isArray(rows) || rows.length > MAX_ROWS) {
    throw new HubError('invalid_projection');
  }
  const files = whole(data.files), sections = whole(data.sections), adds = whole(data.adds);
  const duplicates = whole(data.duplicates), review = whole(data.review), protectedCount = whole(data.protected);
  const next = whole(rawNext);
  if (files === null || sections === null || adds === null || duplicates === null || review === null || protectedCount === null
    || (rawNext !== null && (next === null || next <= offset))) throw new HubError('invalid_projection');
  if (typeof error === 'string') {
    if (error === 'stale_plan') throw new MigrationError('stale_boundary');
    throw new MigrationError('migration_failed');
  }
  if (error !== null) throw new HubError('invalid_projection');
  const failure = state === 'failed' || (state === 'ready' && data.failure === 'quota') ? migrationFailures.find(code => code === data.failure) : undefined;
  const sectionLimit = state === 'failed' ? whole(data.section_limit) : null;
  return { workspace, state, plan, can_scan, can_apply, files, sections, adds, duplicates, review,
    protected: protectedCount, rows: rows.map(parseRow), next, error: null,
    ...migrationMetadata(data, state, sections, adds, offset, rows.length, next),
    ...(failure === undefined ? {} : { failure }),
    ...(sectionLimit === null ? {} : { section_limit: sectionLimit }) };
}

const MIGRATION_ERRORS = {
  stale_boundary: { status: 409, message: 'Markdown migration plan changed or can no longer be applied. Refresh its status.' },
  migration_failed: { status: 503, message: 'Markdown migration failed.' },
  outcome_unknown: { status: 502, message: 'Markdown migration outcome unknown. Refresh its status before taking another action.' },
} as const;

/** A migration failure with a server-owned, non-retryable classification. */
export class MigrationError extends Error {
  /** Carries an allowlisted code without retaining diagnostic text. */
  constructor(readonly code: keyof typeof MIGRATION_ERRORS) { super(code); }
}

/** Produces the standard HTTP error body with only server-owned values. */
export function migrationErrorResponse(error: MigrationError, requestId: string): Response {
  const { status, message } = MIGRATION_ERRORS[error.code];
  return Response.json({ error: { code: error.code, message, requestId, retryable: false } },
    { status, headers: { 'Cache-Control': 'no-store' } });
}
