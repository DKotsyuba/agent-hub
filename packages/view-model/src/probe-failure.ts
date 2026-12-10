/** Failed credential probes (Agent Quota 0.5.2) shared by the web and terminal views: wire parsing, the display kind of each
 * code and the per-account attention list. Clocks use epoch seconds like the rest of the Quota view model. */
import type { ProbeFailure as ProbeFailureDto, StatusProbeFailure as StatusProbeFailureDto } from '../../domain/src/index.ts';

/** One failed probe of an account. `code` is open: a code this view does not know is a generic failure. */
export interface ProbeFailure { code: string; since: number; source: string | null; updatedAt: number | null; loginHint: string | null }
/** A failed probe named by account in the service status. */
export interface StatusProbeFailure extends ProbeFailure { account: string; provider: string | null }

/** Longest text kept; longer or empty values are dropped rather than truncated. */
const TEXT_MAX = 200;
/** Reads one bounded, trimmed string, or null. */
function bounded(value: unknown): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed && trimmed.length <= TEXT_MAX ? trimmed : null;
}
/** Reads one non-negative finite clock in epoch seconds, or null. */
function clock(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}
/** Reads one wire failure, or null when its code or `since` clock is unusable. */
function failure(value: unknown): ProbeFailure | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>, code = bounded(raw.code), since = clock(raw.since);
  return code && since !== null ? { code, since, source: bounded(raw.source), updatedAt: clock(raw.updated_at), loginHint: bounded(raw.login_hint) } : null;
}
/** Reads an account's optional `probe_failures` (snapshot, pace) tolerantly: unusable entries are dropped and an older service,
 * which omits the field, yields an empty list. It never throws, so a malformed failure cannot hide the account's windows. */
export function probeFailures(value: unknown): ProbeFailure[] {
  return Array.isArray(value) ? value.flatMap(item => failure(item) ?? []) : [];
}
/** Reads the status's optional `probe_failures`, each naming its account; same tolerance as {@link probeFailures}. */
export function statusProbeFailures(value: unknown): StatusProbeFailure[] {
  return Array.isArray(value) ? value.flatMap((item): StatusProbeFailure[] => {
    const read = failure(item), account = bounded((item as Record<string, unknown> | null)?.account);
    return read && account ? [{ ...read, account, provider: bounded((item as Record<string, unknown>).provider) }] : [];
  }) : [];
}

/** Projects Hub DTO failures (milliseconds, optional fields) into the seconds model; absent stays an empty list. */
export function projectProbeFailures(dtos: readonly ProbeFailureDto[] | undefined): ProbeFailure[] {
  return (dtos ?? []).map(dto => ({ code: dto.code, since: dto.sinceMs / 1000, source: dto.source ?? null,
    updatedAt: dto.updatedAtMs === undefined ? null : dto.updatedAtMs / 1000, loginHint: dto.loginHint ?? null }));
}
/** The status variant of {@link projectProbeFailures}. */
export function projectStatusProbeFailures(dtos: readonly StatusProbeFailureDto[] | undefined): StatusProbeFailure[] {
  return (dtos ?? []).map(dto => ({ ...projectProbeFailures([dto])[0]!, account: dto.account, provider: dto.provider ?? null }));
}

/** The failure codes whose short reason is known; any other code is shown as a generic failure. */
export const FAILURE_REASONS = {
  credential_unavailable: 'credential unavailable',
  credential_expired: 'credential expired',
  credential_refresh_failed: 'credential refresh failed',
  credential_refresh_limited: 'credential refresh rate-limited',
  credential_refresh_unsupported_host: 'credential refresh unsupported on this host',
  credential_refresh_cleanup_unconfirmed: 'credential refresh cleanup unconfirmed',
  external_probe_failed: 'probe failed',
  external_config_invalid: 'probe configuration invalid',
  external_source_unavailable: 'source unavailable',
  collector_output_invalid: 'collector output invalid',
  collector_output_empty: 'collector output empty',
  collector_output_contains_credential: 'collector output rejected',
} as const;
/** A recognised failure code of {@link FAILURE_REASONS}. */
export type FailureReasonCode = keyof typeof FAILURE_REASONS;

/** How a failure reads: the provider ended the login (only a new sign-in helps), or collection is failing for another reason.
 * `reason` is the recognised code (a `credential_refresh_unsupported_host (…)` suffix is ignored), or null for an unknown code. */
export interface FailureView { kind: 'logged_out' | 'failing'; reason: FailureReasonCode | null }
/** Classifies a failure code. */
export function failureView(code: string): FailureView {
  if (code === 'credential_logged_out') return { kind: 'logged_out', reason: null };
  const base = code.split(' ')[0]!;
  return { kind: 'failing', reason: Object.hasOwn(FAILURE_REASONS, base) ? base as FailureReasonCode : null };
}

/** The failure that leads an account's badge: a logout first (only a sign-in helps), then the longest-running one. */
export function leadFailure(failures: readonly ProbeFailure[]): ProbeFailure | null {
  let lead: ProbeFailure | null = null;
  for (const item of failures) {
    const better = !lead || (failureView(item.code).kind === 'logged_out') > (failureView(lead.code).kind === 'logged_out')
      || (failureView(item.code).kind === failureView(lead.code).kind && item.since < lead.since);
    if (better) lead = item;
  }
  return lead;
}

/** An account whose probe is failing, for the attention rows. */
export interface FailingAccount { account: string; provider: string | null; lead: ProbeFailure; count: number }
/** Lists the accounts with a failing probe: each snapshot account's own failures, and the status's for accounts the snapshot
 * does not carry them for (an account missing from the snapshot, or a snapshot from an older service). Logged-out accounts lead. */
export function failingAccounts(accounts: readonly { account: string; probeFailures?: readonly ProbeFailure[] }[],
  status: { probeFailures?: readonly StatusProbeFailure[] } | null | undefined): FailingAccount[] {
  const byAccount = new Map<string, { provider: string | null; failures: ProbeFailure[] }>();
  for (const account of accounts) if (account.probeFailures?.length) byAccount.set(account.account, { provider: null, failures: [...account.probeFailures] });
  for (const item of status?.probeFailures ?? []) {
    const entry = byAccount.get(item.account);
    if (entry && entry.failures.length) { entry.provider ??= item.provider; continue; }
    byAccount.set(item.account, { provider: item.provider, failures: [...byAccount.get(item.account)?.failures ?? [], item] });
  }
  return [...byAccount].flatMap(([account, { provider, failures }]) => {
    const lead = leadFailure(failures);
    return lead ? [{ account, provider, lead, count: failures.length }] : [];
  }).sort((a, b) => Number(failureView(b.lead.code).kind === 'logged_out') - Number(failureView(a.lead.code).kind === 'logged_out') || a.lead.since - b.lead.since);
}

/** Formats when a failure began: `HH:MM` local time within the last 20 hours, else the short date and time. */
export function failureClock(since: number, now: number): string {
  const when = new Date(since * 1000);
  const time = when.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  return now - since < 20 * 3600 ? time : `${when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${time}`;
}
/** The English headline of one failure, as the terminal shows it: the logout notice, or the collection error with its reason. */
export function failureHeadline(failure: ProbeFailure, now: number): string {
  const view = failureView(failure.code), since = failureClock(failure.since, now);
  return view.kind === 'logged_out' ? `Logged out since ${since} — sign in again` : `Collection failing: ${view.reason ? FAILURE_REASONS[view.reason] : 'unknown error'} since ${since}`;
}
/** The compact English clause of a failure for the attention row. */
export function failureClause(failure: ProbeFailure, now: number): string {
  return `${failureView(failure.code).kind === 'logged_out' ? 'logged out' : 'collection failing'} since ${failureClock(failure.since, now)}`;
}
