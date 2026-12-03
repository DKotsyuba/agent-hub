/** Contract of the owner plan prices: Agent Quota's subscription price per account, proxied by the Hub server.
 * Wire objects keep Agent Quota's snake_case field names; times are Unix seconds. A plan is informational only. */
import { type Decoded, array, bool, count, invalid, nullable, number, object, oneOf, optional, text } from './schema.ts';
import { API_PREFIX } from './common.ts';
import { REDEEM_HEADER } from './redeem.ts';

/** Read route of the current plans; `/audit` reads history, `/set` and `/clear` are the two POST routes. */
export const PLAN_PATH = `${API_PREFIX}/quota/plans`;

/** Required on every plan POST, like the redeem header, so a simple cross-site form cannot reach a write. */
export const PLAN_HEADER = REDEEM_HEADER;
export const PLAN_HEADER_VALUE = 'plan';

/** Billing periods Agent Quota knows; only `month` is written today. */
export const PLAN_PERIODS = ['month', 'year'] as const;
export type PlanPeriod = typeof PLAN_PERIODS[number];

/** Price bounds in US dollars, as enforced by Agent Quota: above zero, at most two decimals. */
export const PLAN_PRICE_MAX = 10000;

/** Upper bound of the optional note in UTF-8 bytes, as enforced by Agent Quota. */
export const PLAN_NOTE_LIMIT = 256;

/** Audit page size used by the Hub. */
export const PLAN_AUDIT_LIMIT = 20;

/** One stored plan as `plan_list`, write results and audit carry it. */
export const planObject = object({
  account: text, price_usd: number, period: oneOf(...PLAN_PERIODS), note: optional(nullable(text)),
  set_at: number, set_by_uid: count, revision: count,
});
export type PlanObject = Decoded<typeof planObject>;

/** A plan as a `snapshot` / `pace_snapshot` account carries it: no account name, actor or note. */
export const accountPlan = object({ price_usd: number, period: oneOf(...PLAN_PERIODS), set_at: number, revision: count });
export type AccountPlan = Decoded<typeof accountPlan>;

/** `plan_list`: configured accounts in declaration order with their plan or null, and every stored plan. */
export const planList = object({
  plan_revision: count, evaluated_at: optional(number), writes_enabled: bool, can_write: bool,
  accounts: array(object({ account: text, plan: nullable(planObject) })), plans: array(planObject),
});
export type PlanList = Decoded<typeof planList>;

/** One `plan_audit` entry, newest first. */
export const planAuditEntry = object({
  id: count, revision: count, at: number, actor_uid: count, request_id: text, action: oneOf('set', 'clear'),
  account: text, old: nullable(planObject), new: nullable(planObject),
});
export type PlanAuditEntry = Decoded<typeof planAuditEntry>;

/** One `plan_audit` page; `next_before` is the cursor of the next older page. */
export const planAudit = object({ plan_revision: count, evaluated_at: optional(number), entries: array(planAuditEntry), next_before: nullable(count) });
export type PlanAudit = Decoded<typeof planAudit>;

/** Result of an applied write (HTTP 200); `plan` is null after a clear. */
export const planApplied = object({
  status: oneOf('applied'), request_id: text, account: text, plan_revision: count, audit_id: count,
  previous: nullable(planObject), plan: nullable(planObject), replayed: bool,
});
export type PlanApplied = Decoded<typeof planApplied>;

/** Result of a stale `expected_revision` (HTTP 409): nothing was stored; re-read and retry with `plan_revision`. */
export const planConflict = object({
  status: oneOf('conflict'), request_id: text, account: text, expected_revision: count, plan_revision: count, plan: nullable(planObject), replayed: bool,
});
export type PlanConflict = Decoded<typeof planConflict>;

/** Agent Quota refusals passed through as public machine codes with their HTTP statuses. */
export const PLAN_ERROR_STATUS = {
  priority_writes_disabled: 403, unauthorized: 403, unknown_account: 404, request_conflict: 409, storage_error: 503, outcome_unknown: 502,
} as const;
export type PlanErrorCode = keyof typeof PLAN_ERROR_STATUS;

/** A validated owner write as accepted by the Hub; the server adds `request_id`. */
export type PlanWrite =
  | { action: 'set'; account: string; price_usd: number; period: PlanPeriod; note: string | null; expected_revision: number }
  | { action: 'clear'; account: string; expected_revision: number };

/** Account names are bounded printable tokens, as provider aliases are; paths and whitespace never qualify. */
function accountName(value: unknown, path: string): string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,127}$/.test(value) ? value : invalid(path, 'account name');
}

/** True for a finite price above zero, at most `PLAN_PRICE_MAX` and with at most two decimals. */
export function validPlanPrice(value: number): boolean {
  return Number.isFinite(value) && value > 0 && value <= PLAN_PRICE_MAX && Math.abs(Math.round(value * 100) - value * 100) < 1e-6;
}

/** Byte length of a note after trimming, or -1 when it has a control character. */
export function planNoteBytes(note: string): number {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f-\u009f]/.test(note) ? -1 : new TextEncoder().encode(note).length;
}

/** Validates a strict POST body for `set` or `clear`; unknown fields, an off-range price and a long note are rejected. */
export function planWriteRequest(action: 'set' | 'clear', value: unknown): PlanWrite {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('$', 'object');
  const fields = value as Record<string, unknown>;
  const allowed = action === 'set' ? ['account', 'price_usd', 'period', 'note', 'expected_revision'] : ['account', 'expected_revision'];
  for (const key of Object.keys(fields)) if (!allowed.includes(key)) invalid('$.' + key, 'no such field');
  const account = accountName(fields.account, '$.account');
  const expected_revision = count(fields.expected_revision, '$.expected_revision');
  if (action === 'clear') return { action, account, expected_revision };
  const price_usd = number(fields.price_usd, '$.price_usd');
  if (!validPlanPrice(price_usd)) invalid('$.price_usd', 'price with at most two decimals');
  const period = oneOf(...PLAN_PERIODS)(fields.period, '$.period');
  const raw = fields.note === undefined || fields.note === null ? '' : text(fields.note, '$.note');
  const note = raw.trim();
  // Control characters are refused here so Agent Quota never receives them.
  if (planNoteBytes(note) < 0 || planNoteBytes(note) > PLAN_NOTE_LIMIT) invalid('$.note', 'short note');
  return { action, account, price_usd, period, note: note || null, expected_revision };
}
