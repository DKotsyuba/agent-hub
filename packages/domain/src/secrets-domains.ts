/** Agent Secrets host rules, shared by the wire decoders and the owner form. */

/** Most hosts one key can allow. */
export const SECRETS_DOMAIN_LIMIT = 32;

/**
 * Accepts an exact lowercase DNS name with at least one dot, as the producer does. A final label that
 * starts with a letter excludes every numeric spelling of an IPv4 address. Nothing is normalized.
 */
export function isSecretsDomain(host: string): boolean {
  const labels = host.split('.');
  return host.length <= 253 && labels.length > 1 && /^[a-z]/.test(labels[labels.length - 1])
    && labels.every(label => label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.exec(label)?.[0] === label);
}

/**
 * Accepts an allowed host: an exact name, or `*.` before a name that has a dot itself. The star stands for
 * exactly one label. Usage records always carry an exact name.
 */
export function isSecretsDomainRule(rule: string): boolean {
  return rule.length <= 253 && isSecretsDomain(rule.startsWith('*.') ? rule.slice(2) : rule);
}
