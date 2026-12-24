/** Owner priority rules (`priority_list`) as the Quota page shows them. Clocks use epoch seconds. */
import { priorityList, type PriorityList, type PriorityRule } from '../../domain/src/index.ts';

/** What a provider's rule does: nothing, a factor, or "do not use". */
export type PriorityState = { kind: 'normal' } | { kind: 'multiplier'; multiplier: number } | { kind: 'excluded' };

/** One provider or model rule at the page clock. */
export interface PriorityRuleView {
  provider: string;
  /** Present only on the rule of one model. */
  model?: string;
  state: PriorityState;
  expiry: PriorityRule['expiry'];
  /** Exclusive end in epoch seconds; null for `forever`. */
  expiresAt: number | null;
  reason: string | null;
  /** False once Agent Quota reports it expired or the page clock passed its end; an expired rule no longer applies. */
  active: boolean;
}

/** The rules of every provider with the write capability and compare-and-set revision. */
export interface PriorityView {
  revision: number;
  /** The configuration names a writer at all. */
  writesEnabled: boolean;
  /** This Hub server is one of the writers. */
  canWrite: boolean;
  /** Configured providers with the reset an `until_reset` rule would capture now (null when unavailable). */
  providers: { provider: string; untilResetAt: number | null; models?: string[] }[];
  /** Stored provider rules by provider, including expired ones. */
  rules: Map<string, PriorityRuleView>;
  /** Stored model rules by provider then model, including expired ones; null when Agent Quota has no model rules. */
  modelRules: Map<string, Map<string, PriorityRuleView>> | null;
}

/** The state a stored rule sets: an exclusion overrides any factor. */
export function priorityState(rule: Pick<PriorityRule, 'excluded' | 'multiplier'> | null | undefined): PriorityState {
  if (!rule) return { kind: 'normal' };
  if (rule.excluded) return { kind: 'excluded' };
  return rule.multiplier === null || rule.multiplier === 1 ? { kind: 'normal' } : { kind: 'multiplier', multiplier: rule.multiplier };
}

/** One stored rule at the page clock `now`. */
function ruleView(rule: PriorityRule, now: number): PriorityRuleView {
  return {
    provider: rule.provider, ...(rule.model === undefined ? {} : { model: rule.model }), state: priorityState(rule), expiry: rule.expiry,
    expiresAt: rule.expires_at, reason: rule.reason ?? null,
    active: rule.status !== 'expired' && (rule.expires_at === null || now < rule.expires_at),
  };
}

/** Projects a `priority_list` result for display at the page clock `now`. */
export function priorityView(list: PriorityList, now: number): PriorityView {
  const rules = new Map(list.rules.filter(rule => rule.model === undefined).map(rule => [rule.provider, ruleView(rule, now)]));
  let modelRules: PriorityView['modelRules'] = null;
  if (list.model_rules) {
    modelRules = new Map();
    for (const rule of list.model_rules) {
      if (rule.model === undefined) continue;
      const models = modelRules.get(rule.provider) ?? new Map<string, PriorityRuleView>();
      modelRules.set(rule.provider, models.set(rule.model, ruleView(rule, now)));
    }
  }
  return {
    revision: list.priority_revision, writesEnabled: list.writes_enabled, canWrite: list.writes_enabled && list.can_write,
    providers: list.providers.map(item => ({ provider: item.provider, untilResetAt: item.until_reset_at, ...(item.models ? { models: item.models } : {}) })),
    rules, modelRules,
  };
}

/** Decodes and projects an untrusted `priority_list` payload. */
export function parsePriorityList(value: unknown, now: number): PriorityView {
  return priorityView(priorityList(value), now);
}

/** The active rule of a provider, if any. */
export function activePriority(view: PriorityView | null | undefined, provider: string): PriorityRuleView | undefined {
  const rule = view?.rules.get(provider);
  return rule?.active && rule.state.kind !== 'normal' ? rule : undefined;
}

/** The switch of one model: its own active exclusion and the active exclusion of its whole provider, which wins over it. */
export interface ModelSwitch { rule: PriorityRuleView | undefined; providerRule: PriorityRuleView | undefined }

/** Reads one model's switch; the model is on when both are undefined. */
export function modelSwitch(view: PriorityView | null | undefined, provider: string, model: string): ModelSwitch {
  const rule = view?.modelRules?.get(provider)?.get(model);
  const providerRule = activePriority(view, provider);
  return { rule: rule?.active && rule.state.kind === 'excluded' ? rule : undefined,
    providerRule: providerRule?.state.kind === 'excluded' ? providerRule : undefined };
}
