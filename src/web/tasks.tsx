/** Tasks tab: task-level model statistics from Agent Stats `task_stats`, one sortable table per grouping. */
import { useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { Observation, TaskGroup, TaskStats } from '@agent-hub/domain';
import { Choice, Panel } from '../components/hub-primitives';
import {
  defaultTaskDirection, sortTaskGroups, taskDuration, taskOutcomes, taskPeriod, taskQuotaPeriods, toggleTaskSort,
  type TaskDirection, type TaskOutcomePart, type TaskSort,
} from '../../packages/view-model/src/index';
import { client, useRead } from './data';
import { ReadState, useWebText } from './ui';

/** Status-tone dot of each outcome; the text carries identity and the color only repeats it. */
const OUTCOME_TONE: Record<TaskOutcomePart['name'], string> = {
  accepted_first_pass: 'good', accepted_after_rework: 'good', reworked: 'warning', rejected: 'error', replaced: 'error', failed: 'error',
  implicit_ok: 'active', unrated: 'neutral',
};
/** Terminal task statuses listed in the tooltip of the tasks count. */
const STATUSES = ['succeeded', 'failed', 'timed_out', 'cancelled', 'lost'] as const;

/** Replaces the `{name}` placeholders of a sentence with their values. */
function fill(text: string, values: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (placeholder: string, name: string) => name in values ? String(values[name]) : placeholder);
}

/** Neutral notice for a window without statistics; unsupported_method reads as "not served yet", not as a failure. */
export function TasksNotice({ observation }: { observation: Observation | undefined }) {
  const { label } = useWebText();
  const outcome = observation?.outcome;
  const unsupported = outcome === 'unavailable' && observation?.issue?.code === 'unsupported-method';
  const message = unsupported ? 'Agent Stats does not serve task statistics yet'
    : outcome === 'missing' || outcome === 'ok' ? 'Not enough data yet'
    : outcome === 'partial' ? 'Agent Stats query too large'
    : outcome === 'invalid' ? 'Agent Stats invalid'
    : outcome === 'incompatible' ? 'Agent Stats incompatible' : 'Task statistics unavailable';
  return <p className={unsupported || outcome === 'missing' || outcome === 'ok' ? 'web-empty' : 'web-warning'} role="status">{label(message)}</p>;
}

/** One sortable table per grouping; phones keep the key numbers as cards and drop the other columns. */
export function TaskTable({ data }: { data: TaskStats }) {
  const { label, n, percent, date, tag } = useWebText();
  const [sort, setSort] = useState<{ column: TaskSort; dir: TaskDirection }>({ column: 'count', dir: defaultTaskDirection('count') });
  const periods = taskQuotaPeriods(data.groups);
  const units = { s: label('Duration seconds'), min: label('Duration minutes'), h: label('Duration hours') };
  const whole = new Intl.NumberFormat(tag, { maximumFractionDigits: 0 });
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
  /** Sort button of one column; `aria-sort` names the active column and its direction. */
  const head = (column: TaskSort, text: string) => {
    const active = sort.column === column;
    return <th key={column} scope="col" data-column={column} aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      <button type="button" onClick={() => setSort(current => toggleTaskSort(column, current))}>
        {text}{active ? sort.dir === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} /> : null}
      </button>
    </th>;
  };
  /** Value cell; the column caption is repeated inside for phone cards, where the header is hidden. */
  const cell = (column: string, text: string, value: string, note?: string, title?: string, keyNumber = false) =>
    <td key={column} data-column={column} className={keyNumber ? 'tasks-cell tasks-key-number' : 'tasks-cell'}>
      <span className="tasks-mobile-label" aria-hidden="true">{text}</span>
      <strong title={title}>{value}</strong>
      {note && <small>{note}</small>}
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
  return <>
    <p className="tasks-meta">{label('Tasks period ' + data.window)} · {fill(label('Since {date}'), { date: since })} · {percentileNote(data.percentile_method)}</p>
    <div className="tasks-scroll"><table className="tasks-table">
      <thead><tr>
        {head('model', label('Tasks model'))}
        {head('count', label('Tasks count'))}
        {head('success_rate', label('Success rate'))}
        {head('wall_s', label('Wall time'))}
        {head('model_s', label('Model time'))}
        {head('tool_s', label('Tool time'))}
        {head('output_tokens', label('Output + reasoning tokens'))}
        {head('cost_usd', label('Cost per task'))}
        {periods.map(period => head(`quota:${period}`, quotaTitle(period)))}
        {head('mean_score', label('Tasks outcome'))}
        {head('tool_calls', label('Tool calls'))}
        {head('rereads', label('Rereads'))}
        {head('test_reruns_without_edit', label('Test reruns without edit'))}
        {head('shell_reads', label('Shell reads'))}
      </tr></thead>
      <tbody>{sortTaskGroups(data.groups, sort.column, sort.dir).map(group => {
        const wall = group.dist.wall_s;
        const reasoning = group.dist.reasoning_tokens.p50;
        const sub = detail(group);
        return <tr key={JSON.stringify(group.key)} className="tasks-row">
          <th scope="row" className="tasks-key"><strong>{group.key.model}</strong>{sub !== null && <small>{sub}</small>}</th>
          {cell('count', label('Tasks count'), n(group.count),
            STATUSES.map(name => label('Task status ' + name) + ' ' + n(group.status[name])).join(' · '), undefined, true)}
          {cell('success_rate', label('Success rate'), group.success_rate === null ? '—' : percent(group.success_rate * 100), undefined, undefined, true)}
          {cell('wall_s', label('Wall time'), taskDuration(wall.p50, units),
            wall.p10 !== null && wall.p90 !== null ? 'P10–P90 · ' + taskDuration(wall.p10, units) + ' – ' + taskDuration(wall.p90, units) : undefined, undefined, true)}
          {cell('model_s', label('Model time'), taskDuration(group.dist.model_s.p50, units))}
          {cell('tool_s', label('Tool time'), taskDuration(group.dist.tool_s.p50, units))}
          {cell('output_tokens', label('Output + reasoning tokens'), shown(group.dist.output_tokens.p50, whole),
            reasoning === null ? undefined : fill(label('including reasoning {tokens}'), { tokens: whole.format(reasoning) }))}
          {cell('cost_usd', label('Cost per task'), shown(group.dist.cost_usd.p50, money),
            group.priced === undefined ? undefined : fill(label('{priced} of {count} priced'), { priced: n(group.priced), count: n(group.count) }), undefined, true)}
          {periods.map(period => {
            const estimate = group.quota_pct.find(item => item.period === period);
            if (!estimate || estimate.p50 === null) return cell('quota:' + period, quotaTitle(period), '—');
            return cell('quota:' + period, quotaTitle(period), '≈ ' + percent(estimate.p50), [
              label('Quota estimate'),
              estimate.median_rel_error === undefined || estimate.median_rel_error === null ? label('Quota error unknown')
                : fill(label('Quota error ~{error}'), { error: percent(estimate.median_rel_error * 100) }),
              estimate.upper_bound ? label('Quota upper bound') : null,
            ].filter(Boolean).join(' · '));
          })}
          <td data-column="mean_score" className="tasks-cell tasks-key-number">
            <span className="tasks-mobile-label" aria-hidden="true">{label('Tasks outcome')}</span>
            {group.outcome.mean_score === null ? <strong>—</strong> : <>
              <span className="tasks-track" aria-hidden="true"><span style={{ width: Math.round(group.outcome.mean_score * 100) + '%' }} /></span>
              <strong>{label('Tasks score')} {score.format(group.outcome.mean_score)}</strong>
            </>}
            <small>{fill(label('{rated} of {units} rated'), { rated: n(group.outcome.rated), units: n(group.outcome.units) })}</small>
            <small className="tasks-outcomes">{taskOutcomes(group.outcome).filter(part => part.count > 0).map(part =>
              <span key={part.name} className="tasks-outcome" data-tone={OUTCOME_TONE[part.name]}><i aria-hidden="true" />{label('Outcome ' + part.name)} {part.count}</span>)}</small>
          </td>
          {cell('tool_calls', label('Tool calls'), shown(group.work.tool_calls.p50, median))}
          {cell('rereads', label('Rereads'), shown(group.work.rereads.p50, median))}
          {cell('test_reruns_without_edit', label('Test reruns without edit'), shown(group.work.test_reruns_without_edit.p50, median))}
          {cell('shell_reads', label('Shell reads'), shown(group.work.shell_reads.p50, median))}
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
        <div className="speed-filter"><span>{label('Period filter')}</span><Choice label={label('Period filter')} value={window} options={[
          ['7d', label('Tasks period 7d')], ['30d', label('Tasks period 30d')],
        ]} onChange={value => setWindow(value as TaskStats['window'])} /></div>
        <div className="speed-filter"><span>{label('Grouping')}</span><Choice label={label('Grouping')} value={grouping} options={[
          ['model', label('Tasks model')], ['model+tier', label('Model + tier')], ['model+effort', label('Model + effort')], ['provider+model', label('Provider + model')],
        ]} onChange={value => setGrouping(value as TaskStats['group_by'])} /></div>
      </div>
      <ReadState read={read}>{({ data, observations }) => data && observations[0]?.outcome === 'ok'
        ? <TaskTable key={key} data={data} /> : <TasksNotice observation={observations[0]} />}</ReadState>
    </div>
  </Panel>;
}
