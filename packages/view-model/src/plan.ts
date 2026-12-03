/** Owner plan prices (`plan_list`) as the Quota page shows them. Clocks use epoch seconds. */
import { PLAN_PRICE_MAX, planList, type PlanList, type PlanPeriod } from '../../domain/src/index.ts';

/** One account's subscription plan price; `setAt` is when Agent Quota stored it. */
export interface PlanPrice {
  priceUsd: number;
  period: PlanPeriod;
  note: string | null;
  setAt: number | null;
  revision: number;
}

/** The plans of every configured account with the write capability and compare-and-set revision. */
export interface PlanView {
  revision: number;
  /** The configuration names a writer at all. */
  writesEnabled: boolean;
  /** This Hub server is one of the writers. */
  canWrite: boolean;
  /** Configured accounts in declaration order. */
  accounts: string[];
  /** Stored plans by account, including one of an account removed from the configuration. */
  plans: Map<string, PlanPrice>;
}

/** Projects a `plan_list` result for display. */
export function planView(list: PlanList): PlanView {
  const plans = new Map<string, PlanPrice>();
  for (const plan of list.plans) {
    plans.set(plan.account, { priceUsd: plan.price_usd, period: plan.period, note: plan.note ?? null, setAt: plan.set_at, revision: plan.revision });
  }
  return {
    revision: list.plan_revision, writesEnabled: list.writes_enabled, canWrite: list.writes_enabled && list.can_write,
    accounts: list.accounts.map(item => item.account), plans,
  };
}

/** Decodes and projects an untrusted `plan_list` payload. */
export function parsePlanList(value: unknown): PlanView { return planView(planList(value)); }

/** Reads a producer account's optional `plan` (`price_usd`, `period`, `set_at`, `revision`) tolerantly:
 * absent or unreadable is `undefined`, `null` is no plan, otherwise a plan without a note. */
export function producerAccountPlan(value: unknown): PlanPrice | null | undefined {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { price_usd, period, set_at, revision } = value as Record<string, unknown>;
  if (typeof price_usd !== 'number' || !Number.isFinite(price_usd) || price_usd <= 0 || price_usd > PLAN_PRICE_MAX) return undefined;
  if (period !== 'month' && period !== 'year') return undefined;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) return undefined;
  return { priceUsd: price_usd, period, note: null, setAt: typeof set_at === 'number' && Number.isFinite(set_at) ? set_at : null, revision };
}

/** Reads a v1 HTTP account's optional `plan` DTO (`priceUsd`, `period`, `setAtMs`, `revision`) with the same tolerance. */
export function httpAccountPlan(value: unknown): PlanPrice | null | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value === null ? null : undefined;
  const fields = value as Record<string, unknown>;
  return producerAccountPlan({ price_usd: fields.priceUsd, period: fields.period,
    set_at: typeof fields.setAtMs === 'number' ? fields.setAtMs / 1000 : undefined, revision: fields.revision });
}
