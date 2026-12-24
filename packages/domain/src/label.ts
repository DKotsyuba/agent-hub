/** Contract of the owner account names: Agent Quota's custom display name per account, proxied by the Hub server.
 * Wire objects keep Agent Quota's snake_case field names; times are Unix seconds. A label is presentation only:
 * it is never an identity, key or URL part. */
import { type Decoded, array, bool, count, invalid, nullable, number, object, oneOf, optional, text } from './schema.ts';
import { API_PREFIX } from './common.ts';
import { REDEEM_HEADER } from './redeem.ts';

/** Read route of the current names; `/audit` reads history, `/set` and `/clear` are the two POST routes. */
export const LABEL_PATH = `${API_PREFIX}/quota/labels`;

/** Required on every label POST, like the redeem header, so a simple cross-site form cannot reach a write. */
export const LABEL_HEADER = REDEEM_HEADER;
export const LABEL_HEADER_VALUE = 'label';

/** Upper bound of a name in UTF-8 bytes, as enforced by Agent Quota. */
export const LABEL_LIMIT = 64;

/** Audit page size used by the Hub. */
export const LABEL_AUDIT_LIMIT = 20;

/** True for a trimmed name of 1 to `LABEL_LIMIT` UTF-8 bytes without control or bidirectional formatting characters. */
export function validLabel(value: string): boolean {
  return value !== '' && value.trim() === value && !/[\p{Cc}\p{Bidi_Control}]/u.test(value)
    && new TextEncoder().encode(value).length <= LABEL_LIMIT;
}

/** Reads the optional `label` of a snapshot or pace account: null is no name, and anything unusable is absent so a
 * bad name never hides the account's windows. */
export function accountLabel(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === 'string' && validLabel(value) ? value : undefined;
}

/** One stored name as `label_list`, write results and audit carry it. */
export const labelObject = object({ account: text, label: text, set_at: number, set_by_uid: count, revision: count });
export type LabelObject = Decoded<typeof labelObject>;

/** `label_list`: configured accounts in declaration order with their name or null, and every stored name. */
export const labelList = object({
  label_revision: count, evaluated_at: optional(number), writes_enabled: bool, can_write: bool,
  accounts: array(object({ account: text, label: nullable(labelObject) })), labels: array(labelObject),
});
export type LabelList = Decoded<typeof labelList>;

/** One `label_audit` entry, newest first. */
export const labelAuditEntry = object({
  id: count, revision: count, at: number, actor_uid: count, request_id: text, action: oneOf('set', 'clear'),
  account: text, old: nullable(labelObject), new: nullable(labelObject),
});
export type LabelAuditEntry = Decoded<typeof labelAuditEntry>;

/** One `label_audit` page; `next_before` is the cursor of the next older page. */
export const labelAudit = object({ label_revision: count, evaluated_at: optional(number), entries: array(labelAuditEntry), next_before: nullable(count) });
export type LabelAudit = Decoded<typeof labelAudit>;

/** Result of an applied write (HTTP 200); `label` is null after a clear. */
export const labelApplied = object({
  status: oneOf('applied'), request_id: text, account: text, label_revision: count, audit_id: count,
  previous: nullable(labelObject), label: nullable(labelObject), replayed: bool,
});
export type LabelApplied = Decoded<typeof labelApplied>;

/** Result of a stale `expected_revision` (HTTP 409): nothing was stored; re-read and retry with `label_revision`. */
export const labelConflict = object({
  status: oneOf('conflict'), request_id: text, account: text, expected_revision: count, label_revision: count, label: nullable(labelObject), replayed: bool,
});
export type LabelConflict = Decoded<typeof labelConflict>;

/** Agent Quota refusals passed through as public machine codes with their HTTP statuses (the plan codes). */
export const LABEL_ERROR_STATUS = {
  priority_writes_disabled: 403, unauthorized: 403, unknown_account: 404, request_conflict: 409, storage_error: 503, outcome_unknown: 502,
} as const;
export type LabelErrorCode = keyof typeof LABEL_ERROR_STATUS;

/** A validated owner write as accepted by the Hub; the server adds `request_id`. */
export type LabelWrite =
  | { action: 'set'; account: string; label: string; expected_revision: number }
  | { action: 'clear'; account: string; expected_revision: number };

/** Account names are bounded printable tokens, as for plan prices; paths and whitespace never qualify. */
function accountName(value: unknown, path: string): string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,127}$/.test(value) ? value : invalid(path, 'account name');
}

/** Validates a strict POST body for `set` or `clear`; unknown fields and an unusable name are rejected. The name is trimmed. */
export function labelWriteRequest(action: 'set' | 'clear', value: unknown): LabelWrite {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('$', 'object');
  const fields = value as Record<string, unknown>;
  const allowed = action === 'set' ? ['account', 'label', 'expected_revision'] : ['account', 'expected_revision'];
  for (const key of Object.keys(fields)) if (!allowed.includes(key)) invalid('$.' + key, 'no such field');
  const account = accountName(fields.account, '$.account');
  const expected_revision = count(fields.expected_revision, '$.expected_revision');
  if (action === 'clear') return { action, account, expected_revision };
  const label = text(fields.label, '$.label').trim();
  if (!validLabel(label)) invalid('$.label', 'short name without control characters');
  return { action, account, label, expected_revision };
}
