/** Failed-probe signal of Agent Quota 0.5.2: the badge of an account card and the Overview attention row. */
import { TriangleAlert } from 'lucide-react';
import { failureView, leadFailure, type FailingAccount, type ProbeFailure } from '../../packages/view-model/src/index';
import { href, Link, useWebText } from './ui';

/** The failure text shown for a code, and the time it began. A failure older than a day carries its date. */
export function useProbeText() {
  const { label, at, clock } = useWebText();
  /** `HH:MM` for a failure that began within a day, otherwise the date and time. */
  const since = (failure: ProbeFailure, now: number) => {
    const ms = failure.since * 1000;
    return now - ms < 20 * 3_600_000 ? at(ms) : clock(ms);
  };
  /** The short reason of a failing (not logged-out) code. */
  const reason = (code: string) => {
    const view = failureView(code);
    return label(view.reason ? 'Probe reason ' + view.reason : 'Probe reason unknown');
  };
  /** The headline of one failure: the logout notice, or the collection error with its reason. */
  const headline = (failure: ProbeFailure, now: number) => failureView(failure.code).kind === 'logged_out'
    ? label('Probe logged out').replace('{time}', since(failure, now))
    : label('Probe failing').replace('{reason}', reason(failure.code)) + ' · ' + label('Probe failing since').replace('{time}', since(failure, now));
  /** The compact clause used by the Overview attention row. */
  const clause = (failure: ProbeFailure, now: number) => label(failureView(failure.code).kind === 'logged_out' ? 'Probe attention logged out' : 'Probe attention failing')
    .replace('{time}', since(failure, now));
  return { headline, clause, since };
}

/** The most failures a badge lists; the rest are counted. */
const BADGE_LINES = 3;

/** Prominent notice on an account card while a probe of the account is failing: what failed since when, and the owner's login hint. */
export function ProbeFailureBadge({ failures, now }: { failures: readonly ProbeFailure[]; now: number }) {
  const { label, n } = useWebText();
  const { headline } = useProbeText();
  const lead = leadFailure(failures);
  if (!lead) return null;
  // One line per distinct failure: the leading one first, the others by how long they have lasted.
  const seen = new Set<string>(), lines = [lead, ...[...failures].sort((a, b) => a.since - b.since)].filter(item => {
    const key = item.code + '\n' + (item.loginHint ?? '');
    return seen.has(key) ? false : !!seen.add(key);
  });
  const shown = lines.slice(0, BADGE_LINES), hidden = lines.length - shown.length;
  return <section className="web-probe-failure" role="alert" aria-label={label('Probe failure title')}>
    <TriangleAlert size={16} aria-hidden="true" />
    <div className="web-probe-failure-body">
      {shown.map((item, i) => <div key={i} className="web-probe-failure-line" data-kind={failureView(item.code).kind}>
        <strong>{headline(item, now)}</strong>
        {item.loginHint && <span className="web-probe-failure-hint">{label('Probe sign in').replace('{hint}', item.loginHint)}</span>}
      </div>)}
      {hidden > 0 && <span className="web-probe-failure-hint">{label('Probe more').replace('{count}', n(hidden))}</span>}
    </div>
  </section>;
}

/** One Overview row listing the accounts whose probe is failing, linking to the first of them on the Quota page. */
export function ProbeFailureAttention({ accounts, now }: { accounts: readonly (FailingAccount & { title: string })[]; now: number }) {
  const { label } = useWebText();
  const { clause } = useProbeText();
  if (!accounts.length) return null;
  return <Link className="web-probe-attention" role="status" href={href('/quota', { account: accounts[0]!.account })}>
    <TriangleAlert size={16} aria-hidden="true" />
    <span><strong>{label('Probe attention')}:</strong>{' '}{accounts.map((item, i) => <span key={item.account} className="web-probe-attention-item">
      {i > 0 && '; '}{item.title} — {clause(item.lead, now)}</span>)}</span>
  </Link>;
}
