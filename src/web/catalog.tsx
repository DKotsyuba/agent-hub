/** Overview, Bridge, Quota and Worktree presentation over v1 observations. */
import { useContext, useEffect, useRef, type ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import type { Overview as OverviewData, Topic, Worktree } from '@agent-hub/domain';
import { badgeVariants } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Progress } from '../components/ui/progress';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { Panel } from '../components/hub-primitives';
import { client, LiveContext, usePagedRead, useRead } from './data';
import { HeldContext } from './held';
import { RedeemButton, RedeemStatus, useRedeem } from './redeem';
import { modelTitle, quotaAccountTitle, quotaAdviceKind, worktreeMeasurements, sessionTitle } from './model';
import { accountTitle, branchLabel, formatBytes, paceAccount as accountPace, paceAccountFocus, paceBinding, paceForSnapshot, paceOrderView, paceReserveView, paceWindow, paceWindowView, projectQuotaSnapshot, projectQuotaStatus, observeOnly, quotaAccountFocus, quotaModelRemaining, quotaResetCredits, quotaWindowForecast, windowSeconds, type PaceAccount, type PaceFocus, type PaceWindowView, type QuotaAccount, type QuotaFocus, type QuotaSnapshot } from '../../packages/view-model/src/index';
import { SystemOverviewWidget } from './system';
import { paceExclusion, forecastDuration, PaceBadge, paceForecast, PaceReserveLine, paceTitle, paceTone, quotaWindowName } from './pace';
import { QuotaPriorityOrder } from './priority';
import { PlanLine, usePlanList, type PlanSource } from './plan';
import { CoverageLine, EmptyRows, Expand, Facts, href, Link, ReadState, relativeTime, sessionHref, SessionStatus, SourceEvidence, Sources, StatusBadge, Text, useEvidence, useWebText } from './ui';

/** URL period bounds are shared with the Bridge and failed execution drill-downs. */
export function period(query: URLSearchParams) {
  return { from: query.get('from'), to: query.get('to') };
}

/** Separately scoped metrics retain bounds and display unknown values explicitly. */
function Metric({ name, value, alarm }: { name: string; value: { kind: string; value: number | null; coverage?: Parameters<typeof CoverageLine>[0]['value'] }; alarm?: number }) {
  const { label, n } = useWebText();
  if (alarm) return <div className="web-metric web-metric-alarm"><span>{label(name)}</span><strong>{n(alarm)}</strong><span className="web-muted">{label('Held alarm')}</span></div>;
  return <div className="web-metric"><span>{label(name)}</span><strong>{value.value === null ? label('Unknown') : (value.kind === 'lower_bound' ? '≥ ' : '') + n(value.value)}</strong><CoverageLine value={value.coverage} /></div>;
}

/** Client-side period input sends inclusive start and exclusive end in epoch milliseconds. */
export function Period({ query, update }: { query: URLSearchParams; update: (values: Record<string, string | null>) => void }) {
  const { label } = useWebText();
  const date = (value: string | null) => value && /^\d+$/.test(value) && +value <= 8.64e15 ? new Date(+value).toISOString().slice(0, 10) : '';
  return <div className="web-controls">
    <label>{label('From')} <input type="date" value={date(query.get('from'))} onChange={event => update({ from: event.target.value ? String(Date.parse(event.target.value)) : null })} /></label>
    <label>{label('Before')} <input type="date" value={date(query.get('to'))} onChange={event => update({ to: event.target.value ? String(Date.parse(event.target.value)) : null })} /></label>
    <Button variant="ghost" onClick={() => update({ from: null, to: null })}>{label('All time')}</Button>
  </div>;
}

/** Short blocks lead the dashboard in a compact grid; the long current-session list closes it. */
export function Overview({ query, filter, now }: { query: URLSearchParams; filter: ReactNode; now: number }) {
  const { label } = useWebText();
  const bounds = period(query);
  const read = useRead(JSON.stringify(bounds), signal => client.get('overview', { query: bounds, signal }), 'overview');
  // Account windows come from the Quota read; it follows the Overview topic because only that topic is subscribed here.
  const quota = useRead('overview-quota', signal => client.get('quota', { signal }), 'overview');
  const held = useContext(HeldContext);
  const bridgeLink = <Link className="web-link" href={href('/incidents', bounds)}>{label('Incidents')}</Link>;
  return <>
    <Sources items={read.value?.observations ?? []} topic="overview" strip bridgeLink={bridgeLink} />
    <ReadState read={read}>{({ data, observations }) => {
      const bridge = data.bridge;
      const snapshot = quota.value?.data.snapshot;
      const pace = paceForSnapshot(quota.value?.data.pace, snapshot);
      return <>
        <SystemOverviewWidget />
        <div className="web-overview">
          <div className="web-overview-stack">
            <Panel title={label('Sessions')} extra={<div className="web-panel-actions">{filter}<Link className="web-link" href={href('/sessions', { ...bounds, status: 'failed' })}>{label('Failed executions')}</Link></div>}>
              <div className="web-panel-body">{data.run ? <div className="web-metrics">
                {(['active', 'started', 'succeeded', 'failed', 'finished'] as const).map(key => <Metric key={key} name={key} value={data.run![key]} />)}
              </div> : <p className="web-empty">{label('Session data unavailable')}</p>}</div>
            </Panel>
            {bridge && (held || Object.values(bridge).some(value => value.value !== null)) &&
              <Panel title="Bridge" extra={bridgeLink}>
                <div className="web-panel-body"><div className="web-metrics">
                  {(['accepted', 'pending', 'incidents'] as const).map(key => <Metric key={key} name={key} value={bridge[key]} alarm={key === 'pending' ? held?.count : undefined} />)}
                </div></div>
              </Panel>}
          </div>
          <Panel title={label('Quota')} extra={<Link className="web-link" href="/quota">{label('Accounts')}</Link>}>
            <div className="web-panel-body">{data.quota
              ?  <OverviewQuota summary={data.quota} snapshot={snapshot ? projectQuotaSnapshot(snapshot) : null} pace={pace} now={now} />
              : <p className="web-empty">{label('Quota data unavailable')}</p>}</div>
          </Panel>
        </div>
        <Panel className="web-current" title={label('Current sessions')} extra={<Link className="web-link" href="/sessions">{label('All sessions')}</Link>}>
          <div className="web-panel-body">
            {data.run?.current.map(item => <Link className="web-inline-row web-inline-row-lead" key={item.id + item.execution} href={sessionHref(item.id, item.execution)}>
              <SessionStatus row={item} now={now} /><strong title={item.id}>{sessionTitle(item) ?? item.id}</strong></Link>)}
            {data.run && <EmptyRows count={data.run.current.length} observations={observations.filter(item => item.source === 'run')} />}
            {!data.run && <p className="web-empty">{label('Session data unavailable')}</p>}
          </div>
        </Panel>
      </>;
    }}</ReadState>
  </>;
}

/** Distinguishes accounts that share one provider title by their stable position among siblings. */
function quotaAccountTitles(snapshot: QuotaSnapshot, label: (text: string) => string) {
  const titles = snapshot.accounts.map(account => label(quotaAccountTitle(account, snapshot)));
  const siblings = new Map<string, string[]>();
  snapshot.accounts.forEach((account, i) => siblings.set(titles[i], [...siblings.get(titles[i]) ?? [], account.account].sort()));
  return snapshot.accounts.map((account, i) => {
    const ids = siblings.get(titles[i])!;
    return { title: titles[i], discriminator: ids.length > 1 ? label('Account') + ' ' + (ids.indexOf(account.account) + 1) : undefined };
  });
}

/** The window that represents an account in the Overview, with the legacy forecast or the producer's pace view of it. */
interface BriefFocus { window: QuotaAccount['windows'][number]; rank: number; urgency: number; legacy: QuotaFocus | null; pace: PaceFocus | null }

/** Chooses an account's most constraining window. Pace governs whenever the snapshot has the window the producer judged;
 * otherwise the legacy forecast orders it: exhausted first, then the one that runs out soonest, then the lowest balance. */
function briefFocus(account: QuotaAccount, pace: PaceAccount | undefined, now: number): BriefFocus | null {
  const focus = paceAccountFocus(pace, now);
  const twin = focus && account.windows.find(window => window.lane === focus.window.lane && window.source === focus.window.source
    && window.window === focus.window.window);
  if (focus && twin) return { window: twin, rank: focus.rank, urgency: focus.urgency, legacy: null, pace: focus };
  const legacy = quotaAccountFocus(account, now);
  return legacy && { window: legacy.window, rank: legacy.rank, urgency: legacy.urgency, legacy, pace: null };
}

/** One bar per account for its most constraining window, most urgent first; the summary line keeps the model minimum and counts. */
export function OverviewQuota({ summary, snapshot, pace, now }: {
  summary: NonNullable<OverviewData['quota']>; snapshot: QuotaSnapshot | null; pace: ReturnType<typeof paceForSnapshot>; now: number;
}) {
  const { label, percent, n } = useWebText();
  const lowest = summary.lowest;
  const lowestAccount = lowest ? accountTitle(lowest.account, lowest.provider ? [lowest.provider] : []) : null;
  const titles = snapshot ? quotaAccountTitles(snapshot, label) : [];
  // An observe-only subscription is displayed on the Quota page only: Overview ranks the accounts agents use.
  const rows = (snapshot?.accounts ?? []).map((account, i) => ({ account, ...titles[i], observeOnly: observeOnly(account) || observeOnly(accountPace(pace, account.account)),
    focus: briefFocus(account, accountPace(pace, account.account), now / 1000) }))
    .filter(row => !row.observeOnly)
    .sort((a, b) => (a.focus?.rank ?? 9) - (b.focus?.rank ?? 9) || (a.focus?.urgency ?? 0) - (b.focus?.urgency ?? 0));
  const forecast = summary.exhaustion;
  // The producer forecast is repeated only when no account row already announces that account running out.
  const covered = forecast && rows.some(row => row.account.account === forecast.account && row.focus !== null
    && (row.focus.pace ? row.focus.pace.view.runsOut || row.focus.pace.view.state === 'exhausted' : row.focus.rank <= 1));
  return <>
    {rows.length > 0 && <div className="web-quota-brief-list">{rows.map(row => row.focus &&
      <OverviewQuotaRow key={row.account.account} account={row.account} title={row.title} discriminator={row.discriminator} focus={row.focus} now={now} />)}</div>}
    {forecast && !covered && <OverviewExhaustion forecast={forecast} now={now} />}
    <div className="web-quota-brief-foot">
      {lowest && <p><span>{label('Lowest remaining')}</span> <strong>{percent(lowest.remaining)}</strong>
        <span className="web-muted"> · {lowestAccount && lowestAccount !== lowest.account ? label(lowestAccount) + ' · ' : ''}{modelTitle(lowest.model)}</span>
        {lowest.stale && <StatusBadge state="Stale" />}</p>}
      <p className="web-muted">{([['Accounts', summary.accounts], ['Exhausted', summary.exhausted], ['Stale', summary.stale], ['Unknown', summary.unknown]] as const)
        .map(([name, count]) => label(name) + ' ' + n(count)).join(' · ')}</p>
    </div>
  </>;
}

/** A tappable account line: title and balance, a slim paced bar, then the window name with its pace state and reset hint. */
function OverviewQuotaRow({ account, title, discriminator, focus, now }: {
  account: QuotaAccount; title: string; discriminator?: string; focus: BriefFocus; now: number;
}) {
  const { label, percent, n, clock } = useWebText();
  const legacy = focus.pace ? null : focus.legacy!.forecast;
  const view = focus.pace?.view ?? null;
  // Pace is authoritative for a window the producer judged: its state and colour replace the legacy risk forecast.
  const value = view ? view.known ? view.window.remaining : view.window.lastRemaining : legacy!.remaining;
  const even = view ? view.known ? view.window.evenRemaining : null : legacy!.known && !legacy!.stale ? legacy!.pace : null;
  const stale = view ? view.state === 'unknown' : focus.rank === 3;
  const window = quotaWindowName(focus.window, label, false);
  const seconds = now / 1000;
  const duration = (left: number) => forecastDuration(Math.max(0, left), label, n);
  const toReset = view ? view.toReset : legacy!.resetAt !== null && legacy!.resetAt > seconds ? legacy!.resetAt - seconds : null;
  const untilReset = toReset === null ? null : label('Time until reset').replace('{time}', duration(toReset));
  const runsOut = view ? view.runsOut ? label(view.runsOutAt !== null && view.runsOutAt > seconds ? 'Runs out in' : 'Pace runs out before reset')
    .replace('{time}', duration((view.runsOutAt ?? seconds) - seconds)) : null
    : focus.rank === 1 ? label('Runs out in').replace('{time}', duration(focus.urgency)) : null;
  const state = view?.state;
  const hint = runsOut ?? (state ? state === 'exhausted' ? label('Exhausted') + (untilReset ? ' · ' + untilReset : '')
    : state === 'unknown' ? label('Quota pace unknown') + (untilReset ? ' · ' + untilReset : '') : untilReset ?? label('Reset unknown')
    : focus.rank === 0 && untilReset ? label('Exhausted') + ' · ' + untilReset : untilReset ?? label(focus.rank === 0 ? 'Exhausted' : 'Reset unknown'));
  const credits = quotaResetCredits(account.resetCredits);
  return <Link className="web-quota-brief" href={href('/quota', { account: account.account })} data-stale={stale || undefined}>
    <span className="web-quota-brief-line"><strong>{title}{discriminator && <span className="web-muted"> · {discriminator}</span>}</strong>
      <span className="web-quota-reading">
        {credits.count !== null && credits.count > 0 && <span className={badgeVariants({ variant: 'outline', className: 'shrink-0 whitespace-nowrap' })}
          title={creditExpiry(credits.soonestExpiryMs, now, label, n)}>
          <span className="sr-only">{label('Banked resets')} </span><RotateCcw aria-hidden="true" className="mr-1 size-3" />{n(credits.count)}
        </span>}
        {!view && account.latches.some(latch => latch.active) && focus.rank !== 0 && <StatusBadge state="exhausted" />}
        {view && (state === 'burn' || state === 'conserve' || state === 'unknown') && <PaceBadge state={state} held={view.held !== null} />}
        {value === null ? <span className="web-muted">{label('quota unknown')}</span> : <span className="web-quota-value">{percent(value)}</span>}</span></span>
    {value !== null && <span className="web-quota-bar" data-tone={view ? paceTone(view.tone) : stale ? undefined : legacy!.tone}>
      <Progress value={Math.max(0, Math.min(value, 100))} aria-label={title + ' · ' + window + ' · ' + label('Remaining')}
        aria-valuetext={percent(value) + (view ? ' · ' + paceTitle(view.state, label, view.held !== null) : '')
          + (even === null ? '' : ' · ' + label('Expected remaining') + ' ' + percent(even))} />
      {even !== null && <span className="web-quota-pace-marker" aria-hidden="true"
        style={{ insetInlineStart: `clamp(1px, ${even}%, calc(100% - 1px))` }} />}
    </span>}
    {(value !== null || view) && <span className="web-quota-brief-line web-quota-brief-meta"><span>{window}</span>
      {view ? <span data-tone={view.runsOut || state === 'exhausted' ? 'error' : undefined}
          title={toReset === null ? undefined : label('Reset') + ' · ' + clock((seconds + toReset) * 1000)}>{hint}</span>
        : stale ? <StatusBadge state="Stale" />
          : <span data-tone={focus.rank <= 1 ? 'error' : undefined} title={legacy!.resetAt === null || untilReset === null ? undefined : label('Reset') + ' · ' + clock(legacy!.resetAt * 1000)}>
            {hint}</span>}</span>}
  </Link>;
}

/** A route-controlled continuation preserves incident filters. */
export function Next({ cursor, update }: { cursor?: string | null; update: (cursor: string) => void }) {
  const { label } = useWebText();
  return cursor ? <Button variant="outline" className="web-next" onClick={() => update(cursor)}>{label('Next page')}</Button> : null;
}

/** Bridge retains producer detail and shows open and closed incidents independently. */
export function Incidents({ query, next }: { query: URLSearchParams; next: (cursor: string | null) => void }) {
  const { label, clock } = useWebText();
  const params = { ...period(query), includeClosed: true };
  const cursor = query.get('cursor');
  const read = usePagedRead(params, cursor, (cursor, signal) => client.get('incidents', { query: { ...params, cursor }, signal }), 'incidents');
  return <>
    {cursor && <Button variant="ghost" onClick={() => next(null)}>{label('Beginning')}</Button>}
    <ReadState read={read}>{({ data, observations, page }) => <>
    <EmptyRows count={data.items.length} observations={observations} />
    {!!data.items.length && <div className="panel web-incidents">
      <Table aria-label={label('Bridge incidents')} className="web-incident-table">
        <TableHeader><TableRow><TableHead>{label('Incident')}</TableHead><TableHead>{label('Status')}</TableHead></TableRow></TableHeader>
        <TableBody>{data.items.map(item => <TableRow key={item.id}>
          <TableCell><strong>#{item.id}</strong><Text>{item.detail}</Text>
            <Facts rows={[[ 'Publisher', item.publisher], ['Event ID', item.eventId], ['Created', clock(item.createdAtMs)], ['Updated', clock(item.updatedAtMs)]]} />
          </TableCell>
          <TableCell><StatusBadge state={item.state} /><Facts rows={[[ 'Closed', item.closed]]} /></TableCell>
        </TableRow>)}</TableBody>
      </Table>
    </div>}
    <Next cursor={page.next} update={next} /><Sources items={observations} topic="incidents" />
  </>}</ReadState></>;
}

/** Formats a reported expiry against the current millisecond clock. */
function creditExpiry(at: number | null, now: number, label: (key: string) => string, n: (amount: number) => string) {
  if (at === null) return label('Credit expiry unknown');
  if (at <= now) return label('Credit expired');
  return label('Credit expires in').replace('{time}', forecastDuration((at - now) / 1000, label, n));
}

/** Names the window or model refilled by a banked reset. */
function creditScope(scope: string, label: (key: string) => string) {
  switch (scope) {
    case 'all': return label('Credit scope all');
    case 'five_hour': return label('Credit scope five hours');
    case 'seven_day': return label('Credit scope week');
    default: return scope.startsWith('model:') && scope.length > 6
      ? label('Credit scope model').replace('{model}', () => scope.slice(6)) : '—';
  }
}

/** Localizes the providers' generic credit names; specific provider labels stay verbatim. */
function creditLabel(text: string, label: (key: string) => string) {
  if (text === 'Banked Reset Credit') return label('Reset credit generic');
  if (text === 'Full reset') return label('Reset credit full');
  return text;
}

/** Rounds an exact decimal credit balance to two places with grouping for display. */
function creditAmount(balance: string) {
  const value = Number(balance);
  return Number.isFinite(value) ? value.toLocaleString(document.documentElement.lang || 'ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : balance;
}

/** Shows usable resets grouped by name, scope and expiry; hidden when the inventory is unknown. */
function QuotaResetCredits({ account, title, now }: { account: QuotaAccount; title: string; now: number }) {
  const { label, n } = useWebText();
  const redeem = useRedeem();
  const { count, credits } = quotaResetCredits(account.resetCredits);
  const paid = account.creditBalance;
  if (count === null && !paid) return null;
  const groups = new Map<string, { name: string; scope: string; expiry: string; size: number; usableId: string | null }>();
  for (const credit of credits) {
    const name = creditLabel(credit.label, label);
    const scope = creditScope(credit.scope, label);
    const expiry = creditExpiry(credit.expiresAtMs, now, label, n);
    const key = [name, scope, expiry].join('\u0000');
    // Credits arrive usable-first by expiry, so the first usable id of a group is its soonest-expiring credit.
    const usable = credit.usableNow === true && (credit.expiresAtMs === null || credit.expiresAtMs > now);
    const group = groups.get(key);
    if (group) { group.size += 1; group.usableId ??= usable ? credit.id : null; }
    else groups.set(key, { name, scope, expiry, size: 1, usableId: usable ? credit.id : null });
  }
  const working = redeem.state.phase === 'working';
  return <div className="min-w-0 text-sm">
    {paid && <p className={paid.hasCredits ? undefined : 'web-muted'}>{label('Paid credits')}: {paid.unlimited ? label('unlimited credits') : (paid.balance !== null ? creditAmount(paid.balance) : paid.hasCredits ? label('available') : '0')}</p>}
    {count !== null && <p className={count ? undefined : 'web-muted'}>{label('Banked resets')}: {n(count)}</p>}
    {groups.size > 0 && <ul className="mt-1 space-y-1.5">
      {[...groups.entries()].map(([key, group]) => <li key={key} className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate" title={group.name}>{group.size > 1 && <span className="web-muted">{n(group.size)} × </span>}{group.name}</p>
          <p className="web-muted truncate">{group.scope === '—' ? group.expiry : group.scope + ' · ' + group.expiry}</p>
        </div>
        {group.usableId && <RedeemButton busy={working} onConfirm={redeem.start}
          target={{ account: account.account, accountTitle: title, creditId: group.usableId, name: group.name, scope: group.scope, expiry: group.expiry }} />}
      </li>)}
    </ul>}
    <RedeemStatus state={redeem.state} />
  </div>;
}

/** Identifies the deficit window separately from the model with the lowest balance. */
function OverviewExhaustion({ forecast, now }: { forecast: NonNullable<NonNullable<OverviewData['quota']>['exhaustion']>; now: number }) {
  const { label, clock, n } = useWebText();
  if (forecast.atMs <= now || forecast.resetAtMs <= now || forecast.atMs > 8.64e15
      || forecast.validUntilMs !== null && forecast.validUntilMs <= now) return null;
  const account = accountTitle(forecast.account, forecast.provider ? [forecast.provider] : []);
  const window = quotaWindowName(forecast, label, false);
  return <p className="web-quota-overview-forecast">
    <strong>{label('Expected exhaustion')}</strong>
    <time dateTime={new Date(forecast.atMs).toISOString()} title={clock(forecast.atMs)}>
      {label('Runs out in').replace('{time}', forecastDuration((forecast.atMs - now) / 1000, label, n))}
    </time>
    <span className="web-muted">{account === forecast.account ? window : label(account) + ' · ' + window}</span>
  </p>;
}

/** A window forecast is shared with the TUI. The web renders it only while its evidence is usable. */
type WindowForecast = ReturnType<typeof quotaWindowForecast> & { burn: number | null };

/** The producer's pace decision for one row: `view` is null when pace has no window to judge it by. */
type RowPace = { view: PaceWindowView | null; marker?: boolean; exclusion?: string };

/** Compact quota line keeps the measured value, reset time, and freshness together. */
function QuotaRow({ title, value, reset, now, state, risk, forecast, pace }: {
  title: string; value: number | null; reset: number | null; now: number; state?: string; risk: string; forecast?: WindowForecast; pace?: RowPace;
}) {
  const text = useWebText();
  const { label, clock, percent, tag, n } = text;
  const view = pace?.view ?? null, seconds = now / 1000;
  // Pace replaces the legacy risk badge, colour and forecast for everything the producer judged.
  const judged = pace !== undefined;
  const usable = forecast?.known && !forecast.stale;
  const shown = judged ? view?.known ? value ?? view.window.remaining : value : value;
  const even = judged ? view?.known ? view.window.evenRemaining : null : usable ? forecast.pace : null;
  const tone = judged ? (view ? paceTone(view.tone) : undefined) : forecast?.tone;
  const stale = judged ? pace?.view === null || view?.state === 'unknown' : state === 'Stale';
  const burn = judged ? view?.known ? view.window.burn : null : usable ? forecast.burn : null;
  // The producer's reset clock stands on its own: it outlives the evidence and needs no balance.
  const resetAt = judged ? view?.window.resetAt ?? reset : reset;
  const note = judged || !usable ? null : label({
    reserve: 'Quota pace reserve', deficit: 'Quota pace deficit', even: 'Quota on pace', unknown: 'Quota pace unknown',
  }[forecast.note.kind]).replace('{amount}', percent(forecast.note.points));
  const exhaustion = judged || !usable ? null : forecast.exhaust.kind === 'runs_out' && forecast.exhaust.seconds !== null
    ? label('Runs out in').replace('{time}', forecastDuration(forecast.exhaust.seconds, label, n))
    : forecast.exhaust.kind === 'lasts' ? label('Lasts until reset')
      : forecast.exhaust.kind === 'exhausted' ? label('Exhausted') : null;
  // The legacy line carries the reset time only next to a run-out; the pace line never repeats it.
  const untilReset = judged || !usable || forecast.exhaust.kind !== 'runs_out' || reset === null || reset <= seconds ? null
    : label('Time until reset').replace('{time}', forecastDuration(reset - seconds, label, n));
  const forecastText = judged
    ? [pace!.exclusion, view ? paceForecast(view, text, seconds) : label('Quota pace unknown')].filter(Boolean).join(' · ')
    : forecast && (usable ? [note, exhaustion, untilReset].filter(Boolean).join(' · ') : label('Forecast unknown'));
  // The producer reports %/hour; the owner reads burn in %/minute.
  const perMinute = burn === null ? null : burn / 60;
  const tinyBurn = perMinute !== null && perMinute > 0 && perMinute < 0.01;
  const burnText = perMinute === null ? null : label(tinyBurn ? 'Forecast tiny burn' : 'Forecast burn')
    .replace('{rate}', new Intl.NumberFormat(tag, { maximumFractionDigits: 2 }).format(tinyBurn ? 0.01 : perMinute));
  // The legacy risk badge never labels a window the producer judged: under-use before a reset is a priority, not a risk.
  const riskVisible = !judged && (forecast ? usable && ['low', 'medium', 'high'].includes(risk)
    : value !== null && ['medium', 'high', 'critical'].includes(risk));
  const resetMs = resetAt !== null && Math.abs(resetAt * 1000) <= 8.64e15 ? resetAt * 1000 : null;
  return <div className="web-quota-row" data-stale={stale || undefined}>
    <div className="web-quota-row-heading"><strong>{title}</strong>
      <span className="web-quota-reading">{judged ? view && <PaceBadge state={view.state} held={view.held !== null} /> : riskVisible && <StatusBadge state={risk} />}
        <span className="web-quota-value">{shown !== null ? percent(shown) : label('Unknown')}</span></span></div>
    {shown === null ? <div className="web-quota-track" aria-hidden="true" /> :
      <div className="web-quota-bar" data-tone={tone}>
        <Progress value={Math.max(0, Math.min(shown, 100))} aria-label={title + ' · ' + label('Remaining')}
          aria-valuetext={percent(shown) + (judged ? ' · ' + paceTitle(view?.state ?? 'unknown', label, !!view?.held) : '')
            + (even === null ? '' : ' · ' + label('Expected remaining') + ' ' + percent(even))} />
        {even !== null && pace?.marker !== false && <span className="web-quota-pace-marker" aria-hidden="true"
          style={{ insetInlineStart: `clamp(1px, ${even}%, calc(100% - 1px))` }}
          title={label('Expected remaining') + ' ' + percent(even)} />}
      </div>}
    {forecastText && <p className="web-quota-forecast" data-tone={judged ? tone : usable ? forecast?.tone : undefined}
      title={untilReset ? clock(resetMs) : undefined}>{forecastText}</p>}
    <div className="web-quota-row-meta">
      {!untilReset && (resetMs === null ? <span>{label('Reset unknown')}</span> :
        <time dateTime={new Date(resetMs).toISOString()} title={clock(resetMs)}>{label('Reset')} · {relativeTime(resetMs, now, tag)}</time>)}
      {state && <StatusBadge state={state} />}
      {burnText && <span>{burnText}</span>}
    </div>
  </div>;
}

/** Renders one account with compact samples, a model disclosure and a single evidence section.
 * `pace` is the producer's view of this account; without it the card keeps the legacy balance forecast. */
export function QuotaCard({ account, title, discriminator, now, pace, selected = false, plans, onPlanSaved }: {
  account: QuotaAccount; title: string; discriminator?: string; now: number; pace?: PaceAccount; selected?: boolean;
  /** The owner plan prices of the page; absent, the card only shows what the snapshot carries. */
  plans?: PlanSource; onPlanSaved?: () => void;
}) {
  const { label, clock, percent } = useWebText();
  const body = useRef<HTMLDivElement>(null);
  // An account opened from the Overview is brought into view once; later refreshes do not move the page.
  useEffect(() => { if (selected) body.current?.closest('.panel')?.scrollIntoView({ block: 'start' }); }, [selected]);
  const quotaClock = (seconds: number | null) => clock(seconds === null ? null : seconds * 1000);
  const pct = (value: number | null) => value === null ? null : percent(value);
  const windows = [...account.windows].sort((a, b) => Number(a.lane.startsWith('model:')) - Number(b.lane.startsWith('model:'))
    || (windowSeconds(a.window) ?? Infinity) - (windowSeconds(b.window) ?? Infinity));
  const seconds = now / 1000;
  const samples = windows.map(window => ({ ...quotaWindowForecast(window, seconds), burn: window.burn }));
  // A snapshot window and its pace twin share the exact `(lane, source, window)` identity. Judged with its account's bindings, a burn
  // they all hold is no priority.
  const judged = windows.map(window => { const twin = paceWindow(pace, window); return twin ? paceWindowView(twin, seconds, pace) : undefined; });
  // A model is judged by its binding's governing window; the model's own balance fills the bar.
  const modelPace = account.models.map(model => {
    const binding = paceBinding(pace, model), governing = binding?.bindingWindow ? paceWindow(pace, binding.bindingWindow) : undefined;
    return binding ? { binding, view: governing ? paceWindowView(governing, seconds, pace) : null } : undefined;
  });
  const reserve = paceReserveView(pace);
  // Pace ages an exhaustion with its evidence, so a reset that passed clears it; the legacy snapshot only knows
  // the state it was published with. A window the producer did not judge keeps the legacy reading.
  const emptyWindow = (i: number) => samples[i].remaining === 0 && !samples[i].stale && windows[i].validUntil !== null;
  const exhausted = pace ? [...judged, ...modelPace.map(item => item?.view)].some(view => view?.state === 'exhausted')
      || windows.some((_, i) => !judged[i] && emptyWindow(i))
    : account.latches.some(latch => latch.active) || account.models.some(model => model.state === 'exhausted') || windows.some((_, i) => emptyWindow(i));
  return <Panel title={title} className={selected ? 'web-quota-selected' : ''} extra={<div className="web-panel-actions">
    {(observeOnly(account) || observeOnly(pace)) && <StatusBadge state="Observe only" tone="neutral" title={label('Observe only title')} />}
    {discriminator && <span className="web-muted web-account-discriminator" title={account.account}>{discriminator}</span>}
    {exhausted && <StatusBadge state="exhausted" />}
  </div>}>
    <div className="web-panel-body" ref={body}>
      <PlanLine account={account.account} title={title} view={plans?.view ?? null} snapshotPlan={account.plan}
        reload={plans?.reload ?? (() => {})} onSaved={onPlanSaved ?? (() => {})} />
      <QuotaResetCredits account={account} title={title} now={now} />
      {reserve && <PaceReserveLine reserve={reserve} fresh={judged.some(view => view?.fresh)} />}
      {windows.length === 0 && <p className="web-empty">{label('No account windows reported')}</p>}
      {windows.map((window, i) => <QuotaRow key={i} title={quotaWindowName(window, label, windows.some(other => other !== window && other.window === window.window && !other.lane.startsWith('model:')))}
        value={samples[i].remaining} reset={samples[i].resetAt} now={now} risk={window.risk} forecast={samples[i]}
        state={judged[i] ? undefined : samples[i].stale ? 'Stale' : undefined} pace={judged[i] ? { view: judged[i]! } : undefined} />)}
      {!!account.models.length && <Expand title={label('Models') + ' · ' + account.models.length}>
        {account.models.map((model, i) => <QuotaRow key={i} title={modelTitle(model.model)} value={quotaModelRemaining(model)}
          reset={model.state === 'unknown' ? null : model.resetAt} now={now}
          state={modelPace[i] ? undefined : model.state === 'exhausted' ? model.state : model.evidence === 'stale' ? 'Stale' : undefined} risk={model.risk}
          pace={modelPace[i] && { view: modelPace[i]!.view, marker: false, exclusion: paceExclusion(modelPace[i]!.binding, label) }} />)}
      </Expand>}
      {/* The producer's risk advice restates the legacy forecast; pace already says whether to burn or conserve. */}
      {!pace && [...new Set(account.advice.map(quotaAdviceKind))].map(kind => kind && <p key={kind} className="web-muted web-quota-advice">{label(kind)}</p>)}
      <Expand title="Technical evidence">
        <Facts rows={[[ 'Account', account.account]]} />
        {!!account.advice.length && <><h3>{label('Producer advice')}</h3>{account.advice.map((advice, i) => <Text key={i}>{advice}</Text>)}</>}
        {windows.map((window, i) => <section className="web-subcard" key={i}><h3>{[window.pool, window.source, window.window].join(' · ')}</h3>
          <Facts rows={[[ 'Last sample', quotaClock(window.observedAt)], ['Valid until', quotaClock(window.validUntil)],
            ['Projected reserve', pct(window.projected)], ['Sustainable reserve', pct(window.sustainable)],
            ['Burn', window.burn != null ? Math.round(window.burn / 60 * 100) / 100 + ' ' + label('pp/hour') : null], ['Risk', label(window.risk)],
            ['Models', window.models.join(', ')], ['Forecast known', window.forecastKnown], ['Marker', window.marker]]} /></section>)}
        {account.models.map((model, i) => <section className="web-subcard" key={i}><h3>{modelTitle(model.model)}</h3>
          <Facts rows={[[ 'Native model', model.nativeModel ?? model.model], ['Provider', model.provider], ['Score', model.score],
            ['Evidence', label(model.evidence)], ['Last sample', quotaClock(model.newestObservedAt)], ['Exhausted until', quotaClock(model.exhaustedUntil)],
            ['Validity', model.validity.kind === 'until' ? quotaClock(model.validity.at) : label(model.validity.kind)],
            ['Burn', model.burn != null ? Math.round(model.burn / 60 * 100) / 100 + ' ' + label('pp/hour') : null], ['Risk', label(model.risk)], ['Pools', model.pools.join(', ')],
            ['Window', model.window && [model.window.pool, model.window.source, model.window.window].join(' · ')]]} /></section>)}
        {account.latches.map((latch, i) => <p className="web-warning" key={i}>{label('Exhaustion latch')} · {latch.window} · {label(latch.active ? 'active' : 'Inactive')} · {quotaClock(latch.observedAt)} → {quotaClock(latch.resetAt)}</p>)}
      </Expand>
    </div>
  </Panel>;
}

/** Account samples lead the page; service and coverage diagnostics follow in one disclosure.
 * `account` marks the card opened from an Overview row. */
export function Quota({ now, account: selected }: { now: number; account?: string | null }) {
  const { label, clock, tag } = useWebText();
  const read = useRead('quota', signal => client.get('quota', { signal }), 'quota');
  const quotaClock = (seconds: number | null) => clock(seconds === null ? null : seconds * 1000);
  const evidence = useEvidence([{ topic: 'quota', items: read.value?.observations ?? [] }]);
  const plans = usePlanList();
  const { requestRefresh } = useContext(LiveContext);
  return <ReadState read={read}>{({ data, observations }) => {
    const status = data.status && projectQuotaStatus(data.status);
    const snapshot = data.snapshot && projectQuotaSnapshot(data.snapshot);
    // Pace only annotates a snapshot it is not older than; otherwise the page keeps today's balance forecast.
    const pace = paceForSnapshot(data.pace, data.snapshot);
    const hasPace = snapshot?.accounts.some(account => account.windows.some(window => {
      const forecast = quotaWindowForecast(window, now / 1000);
      return !forecast.stale && forecast.pace !== null;
    }));
    const collected = snapshot?.coverage.lastCollectionAt ?? status?.lastCollectionAt;
    const titles = snapshot ? quotaAccountTitles(snapshot, label) : [];
    return <>
      {(collected != null || snapshot?.coverage.state === 'partial') && <p className="web-muted web-quota-collected">
        {label('Last collection')} · {collected == null ? label('Unknown') : relativeTime(collected * 1000, now, tag)}
        {snapshot?.coverage.state === 'partial' && <StatusBadge state="partial" />}
      </p>}
      {pace ? pace.order.length > 0 && <QuotaPriorityOrder order={paceOrderView(pace, now / 1000)} now={now / 1000} />
        : snapshot && <p className="web-muted web-quota-legacy">{label('Pace legacy')}</p>}
      {hasPace && <p className="web-muted web-quota-legend">{label('Pace marker legend')}</p>}
      {snapshot ? <>
        <EmptyRows count={snapshot.accounts.length} observations={observations.filter(item => item.resource !== 'quota.status')} />
        {/* Two gapless columns: cards alternate left/right and stack under the previous one in their column. */}
        <div className="web-quota-columns">{[0, 1].map(column => <div key={column} className="web-quota-column">
          {snapshot.accounts.map((account, i) => i % 2 !== column ? null : <div key={account.account} className="web-quota-slot" style={{ order: i }}>
            <QuotaCard account={account} pace={accountPace(pace, account.account)}
              title={titles[i].title} discriminator={titles[i].discriminator} now={now} selected={account.account === selected}
              plans={plans} onPlanSaved={() => requestRefresh?.()} /></div>)}
        </div>)}</div>
      </> : <p className="web-warning" role="status">{label('Quota data unavailable')}</p>}
      {(status || snapshot || evidence.some(scope => scope.items.length > 0)) && <Expand title="Quota source evidence">
        {status && <><h2>{label('Service status')}</h2><Facts rows={[[ 'Status', label(status.status)], ['Started', quotaClock(status.startedAt)],
          ['Last collection', quotaClock(status.lastCollectionAt)], ['Collection successful', status.lastCollectionOk], ['Sources', status.sourceCount]]} />
          {!!status.external.length && <Expand title="External collections">{status.external.map((entry, i) => <Facts key={i} rows={[
            ['Account', label(accountTitle(entry.account, [entry.provider]))], ['Provider', entry.provider], ['Source', entry.source],
            ['Accepted', quotaClock(entry.acceptedAt)], ['Revision', entry.revision],
          ]} />)}</Expand>}
        </>}
        {snapshot && <><h2>{label('Collection coverage')}</h2><Facts rows={[[ 'Status', label(snapshot.coverage.state)],
          ['Evaluated', quotaClock(snapshot.evaluatedAt)], ['Last collection', quotaClock(snapshot.coverage.lastCollectionAt)],
          ['Collection successful', snapshot.coverage.lastCollectionOk], ['Unobserved', snapshot.coverage.unobserved.join(', ') || '—']]} />
          {snapshot.coverage.sources.map((entry, i) => <Expand key={i} title={entry.source + ' · ' + label(accountTitle(entry.account, [entry.provider]))}><Facts rows={[
            ['Status', label(entry.status)], ['Provider', entry.provider], ['Windows', entry.windows], ['Issues', entry.issues.join(', ') || '—'],
          ]} /></Expand>)}
        </>}
        {evidence.map((scope, i) => scope.items.length > 0 && <section key={i}>
          <h2>{label(scope.title ?? 'Source observations')}</h2><SourceEvidence items={scope.items} />
        </section>)}
      </Expand>}
    </>;
  }}</ReadState>;
}

/** Worktree probe values preserve lower bounds and distinguish unavailable from pending. */
export function WorktreeFacts({ row }: { row: Worktree }) {
  const { clock, label, n } = useWebText();
  const facts = row.facts;
  const measurements = worktreeMeasurements(row, label, bytes => formatBytes(bytes, n));
  return <Facts rows={[[ 'Changes', measurements.changes], ['Size', measurements.size], ['Class', label('worktree-class:' + row.class)],
    ['Measured', clock(facts.observedAtMs)], ['Expires', clock(facts.expiresAtMs)]]} />;
}

/** Inspects only the selected Worktree and exposes the independent bounded probe evidence. */
export function WorktreeDetails({ id }: { id: string }) {
  const { label, clock } = useWebText();
  const [topic, key]: [Topic, string] = [`worktree:${id}:detail`, id];
  const read = useRead(key, signal => client.get('worktree', { params: { id }, signal }), topic);
  return <ReadState read={read}>{({ data, observations }) => <>
    <h2>{label(branchLabel(data.worktree, true))}</h2>
    <div className="web-row-meta">{data.worktree.integration && <StatusBadge state={data.worktree.integration} />}{data.worktree.activity && <StatusBadge state={data.worktree.activity} />}</div>
    <WorktreeFacts row={data.worktree} />
    {data.warnings.map((warning, i) => <p className="web-warning" key={i}>{warning.message ?? label(warning.code)}</p>)}
    <CoverageLine value={data.coverage} />
    {data.worktree.sessions.map((item, i) => <Link className="web-inline-row web-link" key={i}
      href={sessionHref(item.sessionId, item.execution)}>{item.sessionId} · {label(item.match)}</Link>)}
    <Expand title="Technical evidence"><Facts rows={[
      ['Branch', data.worktree.branch], ['Path', data.worktree.path], ['Head', data.worktree.head], ['Detached', data.worktree.detached],
      ['Activity', data.worktree.activity && label(data.worktree.activity)], ['mtime-derived', data.worktree.mtimeBased],
      ['Integration', data.worktree.integration && label(data.worktree.integration)], ['Removal started', data.worktree.removalStarted], ['Creator', data.worktree.creator],
      ['Repository path', data.repositoryPath], ['Inspected', clock(data.inspectedAtMs)],
      ['HEAD mtime', clock(data.activitySignals?.headMtimeMs)], ['Index mtime', clock(data.activitySignals?.indexMtimeMs)],
      ['Reflog time', clock(data.activitySignals?.reflogAtMs)],
      ...(data.hygiene ?? []).map(item => [item.key, item.value] as [string, ReactNode]),
      ...(data.managedRecord ?? []).map(item => [item.key, item.value] as [string, ReactNode]),
      ...data.probes.map(item => [item.name, [label(item.state), item.code, item.detail].filter(Boolean).join(' · ')] as [string, ReactNode]),
    ]} /></Expand><Sources items={observations} topic={topic} title="Details" />
  </>}</ReadState>;
}
