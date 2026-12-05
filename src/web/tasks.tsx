/** Tasks tab: task-level model statistics from Agent Stats `task_stats`, one sortable table per grouping. */
import { Loading } from './loading';
import { useState } from 'react';
import { ArrowDown, ArrowUp, Ban, Check, HelpCircle, Timer, X } from 'lucide-react';
import type { Observation, TaskGroup, TaskStats } from '@agent-hub/domain';
import { Panel } from '../components/hub-primitives';
import {
  sortTaskGroups, taskDuration, taskOutcomes, taskPeriod, taskQuotaPeriods, toggleTaskSort,
  type TaskDirection, type TaskOutcomePart, type TaskSort,
} from '../../packages/view-model/src/index';
import { EmptyState } from './empty';
import { client, useRead } from './data';
import { InfoDialog, InfoSection, Facts, ReadState, SegmentedFilter, useWebText } from './ui';

/** Status-tone dot of each outcome; the text carries identity and the color only repeats it. */
const OUTCOME_TONE: Record<TaskOutcomePart['name'], string> = {
  accepted_first_pass: 'good', accepted_after_rework: 'good', reworked: 'warning', rejected: 'error', replaced: 'error', failed: 'error',
  implicit_ok: 'active', unrated: 'neutral',
};
/** Counters under the tasks count, in display order; a zero counter is not shown. */
const STATUSES = [
  ['succeeded', Check, 'good'], ['failed', X, 'error'], ['timed_out', Timer, 'warning'], ['cancelled', Ban, 'neutral'], ['lost', HelpCircle, 'error'],
] as const;

/** Replaces the `{name}` placeholders of a sentence with their values. */
function fill(text: string, values: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (placeholder: string, name: string) => name in values ? String(values[name]) : placeholder);
}

/** Neutral notice for a window without statistics; unsupported_method reads as "not served yet", not as a failure. */
export function TasksNotice({ observation }: { observation: Observation | undefined }) {
  const outcome = observation?.outcome;
  const unsupported = outcome === 'unavailable' && observation?.issue?.code === 'unsupported-method';
  const message = unsupported ? 'Agent Stats does not serve task statistics yet'
    : outcome === 'missing' || outcome === 'ok' ? 'Not enough data yet'
    : outcome === 'partial' ? 'Agent Stats query too large'
    : outcome === 'invalid' ? 'Agent Stats invalid'
    : outcome === 'incompatible' ? 'Agent Stats incompatible' : 'Task statistics unavailable';
  return <EmptyState title={message} />;
}

/** One sortable table per grouping. The header names each column once; phones keep key numbers on the card and secondary metrics in its dialog. */
export function TaskTable({ data }: { data: TaskStats }) {
  const { label, n, percent, date, tag } = useWebText();
  const [sort, setSort] = useState<{ column: TaskSort; dir: TaskDirection }>({ column: 'count', dir: 'desc' });
  const groups = data.groups;
  const periods = taskQuotaPeriods(groups);
  const hasCost = groups.some(group => (group.priced ?? 0) > 0);
  const hasOutcome = groups.some(group => group.outcome.rated > 0);
  /** A column without a single sample in this result folds into a muted note instead of a column of dashes. */
  const missing = [
    !groups.some(group => (group.priced ?? 0) > 0) && 'Cost will appear once models have prices',
    !groups.some(group => group.outcome.rated > 0) && 'No ratings yet',
  ].filter((text): text is string => !!text);
  const units = { s: label('Duration seconds'), min: label('Duration minutes'), h: label('Duration hours') };
  const whole = new Intl.NumberFormat(tag, { maximumFractionDigits: 0 });
  const compact = new Intl.NumberFormat(tag, { notation: 'compact', maximumFractionDigits: 1 });
  const median = new Intl.NumberFormat(tag, { maximumFractionDigits: 1 });
  const score = new Intl.NumberFormat(tag, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const money = new Intl.NumberFormat(tag, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: 2, maximumFractionDigits: 3 });
  /** Value through a formatter, or an em dash when the group has no sample. */
  const shown = (value: number | null, format: Intl.NumberFormat) => value === null ? '—' : format.format(value);
  const short = { min: label('min short'), hour: label('hour short'), day: label('day short') };
  const quotaTitle = (period: string) => fill(label('Quota per task {window}'), { window: taskPeriod(period, short) });
  /** Human name of the percentile method; a code outside the contract is shown as is. */
  const percentileNote = (method: string | undefined) => method === 'log_buckets_1pct' ? label('Percentiles log_buckets_1pct')
    : method === undefined || method === 'exact' ? label('Percentiles exact') : method;
  const since = data.window_start_unix_ns === undefined ? '—' : date(new Date(Number(BigInt(data.window_start_unix_ns) / 1_000_000n)).toISOString());
  /** Sort button of one column; `aria-sort` names the active column and its direction. `title` explains the column once. */
  const head = (column: TaskSort, text: string, title?: string) => {
    const active = sort.column === column;
    return <th key={column} scope="col" data-column={column} className="tasks-num" title={title}
      aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      <button type="button" onClick={() => setSort(current => toggleTaskSort(column, current))}>
        {text}{active ? sort.dir === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} /> : null}
      </button>
    </th>;
  };
  /** One numeric cell: the value leads, an optional muted note stays on one line. `primary` cells stay on the phone card. */
  const cell = (column: string, text: string, value: string, note?: string, options: { title?: string; primary?: boolean; bar?: number | null } = {}) =>
    <td key={column} data-column={column} className="tasks-cell tasks-num" data-primary={options.primary || undefined}>
      <span className="tasks-mobile-label" aria-hidden="true">{text}</span>
      {options.bar != null && <span className="tasks-track" aria-hidden="true"><span style={{ width: Math.round(options.bar * 100) + '%' }} /></span>}
      <strong title={options.title}>{value}</strong>
      {note && <small className="tasks-note">{note}</small>}
    </td>;
  /** Second line of the row heading: the dimension the grouping adds to the model. */
  const detail = (group: TaskGroup): string | null => {
    switch (data.group_by) {
      case 'model+tier': return label('Tasks tier') + ' ' + (group.key.tier ?? '—');
      case 'model+effort': return label('Tasks effort') + ' ' + (group.key.effort ?? '—');
      case 'provider+model': return group.key.provider ?? '—';
      case 'harness+model': return group.key.harness ?? '—';
      default: return null;
    }
  };
  const rangeNote = label('Time is the median per task; under the wall time is the P10–P90 range of the central 80 % of tasks.');
  return <>
    <p className="tasks-meta">{label('Tasks period ' + data.window)} · {fill(label('Since {date}'), { date: since })} · {percentileNote(data.percentile_method)}</p>
    {missing.length > 0 && <p className="tasks-notes">{missing.map(label).join(' · ')}</p>}
    <div className="tasks-scroll"><table className="tasks-table" role="table" aria-label={label('Task statistics')}>
      <thead role="rowgroup"><tr role="row">
        <th scope="col" data-column="model" className="tasks-key"
          aria-sort={sort.column === 'model' ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
          <button type="button" onClick={() => setSort(current => toggleTaskSort('model', current))}>{label('Tasks model')}
            {sort.column === 'model' ? (sort.dir === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />) : null}</button>
        </th>
        {head('count', label('Tasks count'))}
        {head('success_rate', label('Success rate'))}
        {head('wall_s', label('Wall time'), rangeNote)}
        {head('model_s', label('Model time'))}
        {head('tool_s', label('Tool time'))}
        {head('output_tokens', label('Output + reasoning tokens'))}
        {hasCost && head('cost_usd', label('Cost per task'))}
        {periods.map(period => head(`quota:${period}`, quotaTitle(period)))}
        {hasOutcome && head('mean_score', label('Tasks outcome'))}
        {head('tool_calls', label('Tool calls'))}
        {head('rereads', label('Rereads'))}
        {head('test_reruns_without_edit', label('Test reruns without edit'))}
        {head('shell_reads', label('Shell reads'))}
      </tr></thead>
      <tbody role="rowgroup">{sortTaskGroups(groups, sort.column, sort.dir).map(group => {
        const wall = group.dist.wall_s;
        const reasoning = group.dist.reasoning_tokens.p50 ?? 0;
        const sub = detail(group);
        const id = JSON.stringify(group.key);
        return <tr key={id} className="tasks-row" role="row">
          <th scope="row" className="tasks-key"><div className="web-info-heading">
            <div><strong>{group.key.model}</strong>{sub !== null && <small>{sub}</small>}</div>
            <InfoDialog title={group.key.model}><InfoSection title="More metrics"><Facts rows={[
              ['Model time', taskDuration(group.dist.model_s.p50, units)],
              ['Tool time', taskDuration(group.dist.tool_s.p50, units)],
              ['Tool calls', shown(group.work.tool_calls.p50, median)],
              ['Rereads', shown(group.work.rereads.p50, median)],
              ['Test reruns without edit', shown(group.work.test_reruns_without_edit.p50, median)],
              ['Shell reads', shown(group.work.shell_reads.p50, median)],
            ]} /></InfoSection>
              <div className="tasks-phone-info"><InfoSection title="Technical evidence"><Facts rows={[
                ...(hasCost ? [['Cost per task', shown(group.dist.cost_usd.p50, money) +
                  (group.priced === undefined || group.priced >= group.count ? '' : ' · ' + fill(label('{priced} of {count} priced'), { priced: n(group.priced), count: n(group.count) }))] as [string, string]] : []),
                ...periods.map((period): [string, string] => {
                  const estimate = group.quota_pct.find(item => item.period === period);
                  return [quotaTitle(period), !estimate || estimate.p50 === null ? '—' : '≈ ' + percent(estimate.p50) + ' · ' +
                    (estimate.median_rel_error == null ? label('Quota error unknown') : fill(label('Quota error ~{error}'), { error: percent(estimate.median_rel_error * 100) })) +
                    (estimate.upper_bound ? ' · ' + label('Quota upper bound') : '')];
                }),
                ...(hasOutcome ? [['Tasks outcome', shown(group.outcome.mean_score, score) + ' · ' + fill(label('{rated} of {units} rated'), { rated: n(group.outcome.rated), units: n(group.outcome.units) })] as [string, string]] : []),
                ...taskOutcomes(group.outcome).filter(part => part.count > 0).map((part): [string, string] => [label('Outcome ' + part.name), n(part.count)]),
              ]} /></InfoSection></div>
            </InfoDialog>
          </div>
          </th>
          <td data-column="count" className="tasks-cell tasks-num" data-primary>
            <span className="tasks-mobile-label" aria-hidden="true">{label('Tasks count')}</span>
            <strong className="tasks-count" title={STATUSES.filter(([name]) => group.status[name] > 0)
              .map(([name]) => label('Task status ' + name) + ' ' + n(group.status[name])).join(' · ')}>{n(group.count)}</strong>
            <span className="tasks-statuses">{STATUSES.map(([name, Icon, tone]) => group.status[name] > 0
              ? <span key={name} className="tasks-status" data-tone={tone} title={label('Task status ' + name) + ' ' + n(group.status[name])}>
                <Icon size={12} aria-hidden="true" />{n(group.status[name])}</span> : null)}</span>
          </td>
          {cell('success_rate', label('Success rate'), group.success_rate === null ? '—' : percent(group.success_rate * 100), undefined,
            { primary: true, bar: group.success_rate })}
          {cell('wall_s', label('Wall time'), taskDuration(wall.p50, units),
            wall.p10 !== null && wall.p90 !== null ? taskDuration(wall.p10, units) + ' – ' + taskDuration(wall.p90, units) : undefined, { primary: true, title: rangeNote })}
          {cell('output_tokens', label('Output + reasoning tokens'), shown(group.dist.output_tokens.p50, compact),
            reasoning > 0 ? label('reasoning') + ' ' + compact.format(reasoning) : undefined, { primary: true })}
          {hasCost && cell('cost_usd', label('Cost per task'), shown(group.dist.cost_usd.p50, money),
            group.priced === undefined || group.priced >= group.count ? undefined : fill(label('{priced} of {count} priced'), { priced: n(group.priced), count: n(group.count) }))}
          {periods.map(period => {
            const estimate = group.quota_pct.find(item => item.period === period);
            if (!estimate || estimate.p50 === null) return cell('quota:' + period, quotaTitle(period), '—');
            return cell('quota:' + period, quotaTitle(period), '≈ ' + percent(estimate.p50), [
              estimate.median_rel_error === undefined || estimate.median_rel_error === null ? label('Quota error unknown')
                : fill(label('Quota error ~{error}'), { error: percent(estimate.median_rel_error * 100) }),
              estimate.upper_bound ? label('Quota upper bound') : null,
            ].filter(Boolean).join(' · '));
          })}
          {hasOutcome && <td data-column="mean_score" className="tasks-cell tasks-num">
            <span className="tasks-mobile-label" aria-hidden="true">{label('Tasks outcome')}</span>
            {group.outcome.mean_score === null ? <strong>—</strong> : <>
              <span className="tasks-track" aria-hidden="true"><span style={{ width: Math.round(group.outcome.mean_score * 100) + '%' }} /></span>
              <strong title={label('Tasks score')}>{score.format(group.outcome.mean_score)}</strong>
            </>}
            <small>{fill(label('{rated} of {units} rated'), { rated: n(group.outcome.rated), units: n(group.outcome.units) })}</small>
            <small className="tasks-outcomes">{taskOutcomes(group.outcome).filter(part => part.count > 0).map(part =>
              <span key={part.name} className="tasks-outcome" data-tone={OUTCOME_TONE[part.name]} title={label('Outcome ' + part.name)}>
                <i aria-hidden="true" />{part.count}</span>)}</small>
          </td>}
        </tr>;
      })}</tbody>
    </table></div>
    <ul className="tasks-legend">
      <li>{label('Time is the median per task; under the wall time is the P10–P90 range of the central 80 % of tasks.')}</li>
      <li>{label('Score is the mean over rated tasks: 1 for a first-pass acceptance, 0.5 after rework, 0 for a rejection, replacement or model failure. Implicit success is a task that finished without rework and has stayed unrated for 72 hours; it does not count as acceptance. Unrated is a task that awaits a rating or gives no quality signal.')}</li>
      <li>{label('≈ Estimate: the share of a quota window per task is derived from calibration rather than measured. The median relative error is shown next to it; "upper bound" means the window spend also includes the owner’s own work.')}</li>
      <li>{label('Work quality is the median per task; Agent Stats keeps it only for records younger than 30 days.')}</li>
    </ul>
  </>;
}

/** Owns the period and grouping filters and reads the task summary while the page is visible. */
export function Tasks() {
  const { label } = useWebText();
  const [window, setWindow] = useState<TaskStats['window']>('7d');
  const [grouping, setGrouping] = useState<TaskStats['group_by']>('model');
  const key = JSON.stringify([window, grouping]);
  const read = useRead(key, signal => client.get('tasks', { query: { window, group_by: grouping }, signal }));
  return <Panel title={label('Task statistics')} className="tasks-panel">
    <div className="web-panel-body">
      <div className="speed-filters">
        <SegmentedFilter label={label('Period filter')} value={window} options={[
          ['7d', label('Tasks period 7d')], ['30d', label('Tasks period 30d')],
        ]} onChange={value => setWindow(value as TaskStats['window'])} />
        <SegmentedFilter label={label('Grouping')} value={grouping} options={[
          ['model', label('Tasks model')], ['model+tier', label('Model + tier')], ['model+effort', label('Model + effort')], ['provider+model', label('Provider + model')],
        ]} onChange={value => setGrouping(value as TaskStats['group_by'])} />
      </div>
      <ReadState read={read} pending={<Loading shape="cards" />}>{({ data, observations }) => data && data.groups.length > 0 && observations[0]?.outcome === 'ok'
        ? <TaskTable key={key} data={data} /> : <TasksNotice observation={observations[0]} />}</ReadState>
    </div>
  </Panel>;
}
