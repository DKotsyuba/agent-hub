/** Owner account names (`label_list` and the `label` of a snapshot account) as pages show them. A name is presentation only:
 * untrusted text that replaces a built-in title and is never used as an identity or key of anything else. */
import { validLabel, type LabelList } from '../../domain/src/index.ts';
import type { QuotaSnapshot } from './quota.ts';

/** The stored names with the write capability and compare-and-set revision. */
export interface LabelView {
  revision: number;
  /** The configuration names a writer at all. */
  writesEnabled: boolean;
  /** This Hub server is one of the writers. */
  canWrite: boolean;
  /** Configured accounts in declaration order. */
  accounts: string[];
  /** Usable names by account. */
  labels: Map<string, string>;
}

/** Projects a `label_list` result for display; an unusable stored name is left out. */
export function labelView(list: LabelList): LabelView {
  return {
    revision: list.label_revision, writesEnabled: list.writes_enabled, canWrite: list.writes_enabled && list.can_write,
    accounts: list.accounts.map(item => item.account),
    labels: new Map(list.labels.filter(item => validLabel(item.label)).map(item => [item.account, item.label])),
  };
}

/** The custom names of a page: by account, and by provider for titles that stand for a whole provider. */
export interface QuotaNames {
  /** The account's custom name, or null for the built-in title. */
  account(account: string): string | null;
  /** The custom name of the provider's only account; null when it has none, several accounts or none. */
  provider(provider: string): string | null;
}

/** Resolves names from the snapshot. A loaded `label_list` is newer for the accounts it covers, a cleared name included.
 * A provider's accounts are those whose models or collection sources name it. */
export function quotaNames(snapshot: Pick<QuotaSnapshot, 'accounts'> & Partial<Pick<QuotaSnapshot, 'coverage'>> | null | undefined, stored?: LabelView | null): QuotaNames {
  const account = (id: string) => stored && (stored.accounts.includes(id) || stored.labels.has(id)) ? stored.labels.get(id) ?? null
    : snapshot?.accounts.find(item => item.account === id)?.label ?? null;
  return {
    account,
    provider(provider) {
      const ids = new Set([
        ...(snapshot?.accounts ?? []).filter(item => item.models.some(model => model.provider === provider)).map(item => item.account),
        ...(snapshot?.coverage?.sources ?? []).filter(item => item.provider === provider).map(item => item.account),
      ]);
      return ids.size === 1 ? account([...ids][0]!) : null;
    },
  };
}
