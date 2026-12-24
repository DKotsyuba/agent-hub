/** Contract of the owner priority controls: Agent Quota's provider priority rules, proxied by the Hub server.
 * Wire objects keep Agent Quota's snake_case field names; times are Unix seconds. */
import { type Decoded, array, bool, count, invalid, nullable, number, object, oneOf, optional, text } from './schema.ts';
import { API_PREFIX } from './common.ts';
import { REDEEM_HEADER } from './redeem.ts';

/** Read route of the current rules; `/audit` reads history, `/set` and `/clear` are the two POST routes. */
export const PRIORITY_PATH = `${API_PREFIX}/quota/priority`;

/** Required on every priority POST, like the redeem header, so a simple cross-site form cannot reach a write. */
export const PRIORITY_HEADER = REDEEM_HEADER;
export const PRIORITY_HEADER_VALUE = 'priority';

/** Factors the owner may choose; Agent Quota accepts any finite factor in 0.5–3.0. */
export const PRIORITY_MULTIPLIERS = [0.5, 0.75, 1.5, 2, 3] as const;

/** How long a rule lasts: until the provider's binding-window reset, 24 hours, or until replaced. */
export const PRIORITY_EXPIRIES = ['until_reset', 'day', 'forever'] as const;
export type PriorityExpiry = typeof PRIORITY_EXPIRIES[number];

/** Upper bound of the optional reason in UTF-8 bytes, as enforced by Agent Quota. */
export const PRIORITY_REASON_LIMIT = 256;

/** Audit page size used by the Hub. */
export const PRIORITY_AUDIT_LIMIT = 20;

/** Upper bound of a model id in UTF-8 bytes accepted by the Hub. */
const MODEL_LIMIT = 256;

/** One stored rule; `multiplier` is null for an exclusion and `expires_at` null for `forever`. A rule of one model
 * carries `model`; a provider rule has no such field. */
export const priorityRule = object({
  provider: text, multiplier: nullable(number), excluded: bool, expiry: oneOf(...PRIORITY_EXPIRIES),
  expires_at: nullable(number), reason: optional(nullable(text)), set_at: number, set_by_uid: count, revision: count,
  status: optional(oneOf('active', 'expired')), model: optional(text),
});
export type PriorityRule = Decoded<typeof priorityRule>;

/** `priority_list`: configured providers in declaration order, every stored provider rule in `rules` and, from an Agent Quota
 * with model rules, each provider's configured `models` and the `model_rules`. */
export const priorityList = object({
  priority_revision: count, evaluated_at: number, writes_enabled: bool, can_write: bool,
  providers: array(object({ provider: text, until_reset_at: nullable(number), models: optional(array(text)) })),
  rules: array(priorityRule), model_rules: optional(array(priorityRule)),
});
export type PriorityList = Decoded<typeof priorityList>;

/** One `priority_audit` entry, newest first. */
export const priorityAuditEntry = object({
  id: count, revision: count, at: number, actor_uid: count, request_id: text, action: oneOf('set', 'clear'),
  provider: text, model: optional(text), old: nullable(priorityRule), new: nullable(priorityRule), expired: optional(bool),
});
export type PriorityAuditEntry = Decoded<typeof priorityAuditEntry>;

/** One `priority_audit` page; `next_before` is the cursor of the next older page. */
export const priorityAudit = object({
  priority_revision: count, evaluated_at: number, entries: array(priorityAuditEntry), next_before: nullable(count),
});
export type PriorityAudit = Decoded<typeof priorityAudit>;

/** Result of an applied write (HTTP 200); `rule` is null after a clear. */
export const priorityApplied = object({
  status: oneOf('applied'), request_id: text, provider: text, model: optional(text), priority_revision: count, audit_id: count,
  previous: nullable(priorityRule), rule: nullable(priorityRule), replayed: bool,
});
export type PriorityApplied = Decoded<typeof priorityApplied>;

/** Result of a stale `expected_revision` (HTTP 409): nothing was stored; re-read and retry with `priority_revision`. */
export const priorityConflict = object({
  status: oneOf('conflict'), request_id: text, provider: text, model: optional(text), expected_revision: count, priority_revision: count,
  rule: nullable(priorityRule), replayed: bool,
});
export type PriorityConflict = Decoded<typeof priorityConflict>;

/** Agent Quota refusals passed through as public machine codes with their HTTP statuses. */
export const PRIORITY_ERROR_STATUS = {
  priority_writes_disabled: 403, unauthorized: 403, unknown_provider: 404, reset_unavailable: 422,
  unknown_model: 404, request_conflict: 409, storage_error: 503, outcome_unknown: 502,
} as const;
export type PriorityErrorCode = keyof typeof PRIORITY_ERROR_STATUS;

/** A validated owner write as accepted by the Hub; the server adds `request_id`. With `model` it addresses one model of
 * the provider: a `set` is then an exclusion for a day or forever. */
export type PriorityWrite =
  | { action: 'set'; provider: string; model?: string; multiplier: number | null; excluded: boolean; expiry: PriorityExpiry; reason: string | null; expected_revision: number }
  | { action: 'clear'; provider: string; model?: string; expected_revision: number };

/** Provider aliases are bounded printable tokens; paths and whitespace never qualify. */
function providerAlias(value: unknown, path: string): string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,127}$/.test(value) ? value : invalid(path, 'provider alias');
}

/** Model ids are producer configuration names, sent only in a JSON body: bounded and without control characters. */
function modelId(value: unknown, path: string): string {
  return typeof value === 'string' && value !== '' && !/\p{Cc}/u.test(value) && new TextEncoder().encode(value).length <= MODEL_LIMIT
    ? value : invalid(path, 'model id');
}

/** Validates a strict POST body for `set` or `clear`; unknown fields, a factor outside the offered set, a long reason or a
 * model write other than a day or forever exclusion are rejected. */
export function priorityWriteRequest(action: 'set' | 'clear', value: unknown): PriorityWrite {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('$', 'object');
  const fields = value as Record<string, unknown>;
  const allowed = action === 'set' ? ['provider', 'model', 'multiplier', 'excluded', 'expiry', 'reason', 'expected_revision'] : ['provider', 'model', 'expected_revision'];
  for (const key of Object.keys(fields)) if (!allowed.includes(key)) invalid('$.' + key, 'no such field');
  const provider = providerAlias(fields.provider, '$.provider');
  const expected_revision = count(fields.expected_revision, '$.expected_revision');
  const target = fields.model === undefined ? {} : { model: modelId(fields.model, '$.model') };
  if (action === 'clear') return { action, provider, ...target, expected_revision };
  const excluded = fields.excluded === undefined ? false : bool(fields.excluded, '$.excluded');
  const multiplier = fields.multiplier === undefined || fields.multiplier === null ? null : number(fields.multiplier, '$.multiplier');
  if (excluded === (multiplier !== null)) invalid('$', 'exactly one of multiplier and excluded');
  if (multiplier !== null && !(PRIORITY_MULTIPLIERS as readonly number[]).includes(multiplier)) invalid('$.multiplier', 'offered factor');
  const expiry = oneOf(...PRIORITY_EXPIRIES)(fields.expiry, '$.expiry');
  if ('model' in target && (!excluded || expiry === 'until_reset')) invalid('$', 'a model exclusion for a day or forever');
  const raw = fields.reason === undefined || fields.reason === null ? '' : text(fields.reason, '$.reason');
  const reason = raw.trim();
  // Control characters are refused here so Agent Quota never receives them.
  // eslint-disable-next-line no-control-regex
  if (new TextEncoder().encode(reason).length > PRIORITY_REASON_LIMIT || /[\u0000-\u001f\u007f-\u009f]/.test(reason)) invalid('$.reason', 'short reason');
  return { action, provider, ...target, multiplier, excluded, expiry, reason: reason || null, expected_revision };
}
