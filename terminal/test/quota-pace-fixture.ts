/** The documented pace fixture, moved to a test clock, and the schema-2 snapshot its service publishes.
 * The web, server and terminal tests share it, so every projection renders the same accounts and decisions. */
import { readFileSync } from 'node:fs';
import { quotaPace, type PaceWindow, type QuotaPace } from '../../packages/view-model/src/index.ts';

/** The producer's pace document as the observer hands it to Hub, under its own clock. */
export const paceDocument: { version: number; result: Record<string, any> } = JSON.parse(readFileSync(new URL('./fixtures/quota-pace-v1.json', import.meta.url), 'utf8'));
/** The fixture's `result`. */
export const paceResult: Record<string, any> = paceDocument.result;
/** The validated fixture at the second its producer evaluated it. */
export const pace: QuotaPace = quotaPace(paceResult);

/** Every clock the document carries, wherever it is nested. */
const CLOCKS = ['evaluated_at', 'reevaluate_at', 'observed_at', 'valid_until', 'reset_at', 'runout_at', 'state_until', 'newest_observed_at'];

/** A deep copy of the fixture with every clock moved so it was evaluated at `evaluatedAt`; `edit` may then change it. */
export function paceAt(evaluatedAt: number, edit: (view: Record<string, any>) => void = () => {}): Record<string, any> {
  const delta = evaluatedAt - paceResult.evaluated_at;
  const walk = (value: unknown): unknown => Array.isArray(value) ? value.map(walk)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) =>
      [key, CLOCKS.includes(key) && typeof item === 'number' ? item + delta : walk(item)])) : value;
  const view = walk(paceResult) as Record<string, any>;
  edit(view);
  return view;
}

/** The wire form of a pace window's optional rate evidence, as Agent Quota 0.5.1 repeats it on the snapshot forecast and model row. */
function rateWire(window: PaceWindow | undefined) {
  const wire = (rate: { percentPerHour: number; spanSeconds: number }) => ({ percent_per_hour: rate.percentPerHour, span_seconds: rate.spanSeconds });
  return { ...(window?.rateCycle ? { rate_cycle: wire(window.rateCycle) } : {}), ...(window?.rateRecent ? { rate_recent: wire(window.rateRecent) } : {}),
    ...(window?.rateBasis ? { rate_basis: window.rateBasis } : {}) };
}

/** Builds the schema-2 snapshot the same service publishes for a pace view's accounts. Every legacy risk is `medium`
 * and every account carries the "pace new requests" advice, which is exactly what the owner's screenshot showed. */
export function snapshotOf(view: QuotaPace) {
  const key = (account: string, window: PaceWindow) => ({ runtime: account, lane: window.lane, window: window.window, target: account, source: window.source });
  return {
    schema_version: 2, source_epoch: '0'.repeat(32), revision: 3, config_revision: 'a'.repeat(64), evaluated_at: view.evaluatedAt,
    coverage: { state: 'complete', unobserved: [], last_collection: { observed_at: view.evaluatedAt, ok: true, error: null, config_revision: 'a'.repeat(64),
      sources: view.accounts.map(account => ({ account: account.account, provider: account.bindings[0]?.provider ?? 'Unknown', source: 'fixture-source',
        status: 'collected', windows: account.windows.length, issues: [] })) } },
    accounts: view.accounts.map(account => ({
      account: account.account, advice_key: 'fixture',
      advice: account.windows.map(window => ({ key: key(account.account, window), known: window.remaining !== null, remaining_percent: window.remaining,
        reset_at: window.resetAt, warmup: false, risk: 'medium', recommendations: [`${account.account} is trending toward exhaustion; pace new requests.`] })),
      latches: [],
      models: account.bindings.map(binding => {
        const ref = binding.bindingWindow;
        const window = account.windows.find(item => ref && item.lane === ref.lane && item.source === ref.source && item.window === ref.window);
        const pool = `${account.account}::${window?.lane ?? 'primary'}`;
        return { provider: binding.provider, model: binding.model, native_model: binding.nativeModel,
          state: window?.paceState === 'exhausted' ? 'exhausted' : window?.remaining === null ? 'unknown' : 'known',
          state_validity: { kind: 'until', at: window?.validUntil ?? view.evaluatedAt }, quota_score: binding.effectiveScore,
          limiting_window: ref ? { pool, source: ref.source, window: ref.window } : null,
          remaining_percent: window?.remaining ?? null, burn_percent_per_hour: window?.burn ?? null, reset_at: window?.resetAt ?? null, risk: 'medium',
          evidence: binding.evidence, newest_observed_at: window?.observedAt ?? null, exhausted_until: null, pools: [pool], ...rateWire(window) };
      }),
      windows: account.windows.map(window => ({ ...key(account.account, window), pool: `${account.account}::${window.lane}`,
        models: window.models ?? account.bindings.map(binding => binding.model), observed_at: window.observedAt, valid_until: window.validUntil,
        last_remaining_percent: window.remaining, last_reset_at: window.resetAt,
        forecast: { key: key(account.account, window), known: window.remaining !== null, remaining_percent: window.remaining, reset_at: window.resetAt,
          observed_at: window.observedAt, warmup: false, burn_percent_per_hour: window.burn, sustainable_percent_per_hour: null, risk: 'medium', burn_span_seconds: null, ...rateWire(window) },
        evaluation: { key: key(account.account, window), remaining_percent: window.remaining, burn_percent_per_hour: window.burn, burn_span_seconds: null,
          reset_at: window.resetAt, projected_percent: null, slack: 0, marker: 'steady', risk: 'medium' } })),
    })),
  };
}
