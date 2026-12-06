/** Tasks tab: task-level model statistics from Agent Stats `task_stats`, sortable cards per grouping. */
import { Loading } from './loading';
import { useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { Observation, TaskGroup, TaskStats } from '@agent-hub/domain';
import { Button } from '../components/ui/button';
import { Choice, Panel } from '../components/hub-primitives';
import {
  sortTaskGroups, taskDuration, taskOutcomes, taskPeriod, taskQuotaPeriods, toggleTaskSort,
  type TaskDirection, type TaskOutcomePart, type TaskSort,
} from '../../packages/view-model/src/index';
import { EmptyState } from './empty';
import { client, useRead } from './data';
import { InfoDialog, InfoSection, Facts, ReadState, SegmentedFilter, useWebText } from './ui';

/** Tone of each outcome segment; the text carries identity and the colour only repeats it. */
const OUTCOME_TONE: Record<TaskOutcomePart['name'], string> = {
  accepted_first_pass: 'good', accepted_after_rework: 'good', reworked: 'warning', rejected: 'error', replaced: 'error', failed: 'error',
  implicit_ok: 'active', unrated: 'neutral',
};
/** Verdict groups of the one-line outcome summary, in reading order: glyph, tone, label key and the outcomes it adds up. */
const OUTCOME_SUMMARY: readonly { glyph: string; tone: string; key: string; names: readonly TaskOutcomePart['name'][] }[] = [
  { glyph: '✓', tone: 'good', key: 'Outcome summary accepted', names: ['accepted_first_pass', 'accepted_after_rework'] },
  { glyph: '↻', tone: 'warning', key: 'Outcome summary reworked', names: ['reworked'] },
  { glyph: '✗', tone: 'error', key: 'Outcome summary rejected', names: ['rejected', 'replaced', 'failed'] },
  { glyph: '·', tone: 'active', key: 'Outcome summary implicit', names: ['implicit_ok'] },
  { glyph: '·', tone: 'neutral', key: 'Outcome summary unrated', names: ['unrated'] },
];
/** Counters under the tasks count, in display order; a zero counter is not shown. */
const STATUSES = ['succeeded', 'failed', 'timed_out', 'cancelled', 'lost'] as const;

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

/** Displays one labelled metric and its optional provenance. */
function TaskMetric({ label, value, note }: { label: string; value: string; note?: ReactNode }) {
  return <div className="task-metric"><span>{label}</span><strong>{value}</strong>{note && <small>{note}</small>}</div>;
}

/** Outcome of one group: a thin stacked bar whose segments carry tooltips, over a one-line verdict summary. */
function TaskOutcome({ parts }: { parts: TaskOutcomePart[] }) {
  const { label, n } = useWebText();
  const total = parts.reduce((sum, part) => sum + part.count, 0);
  const summary = OUTCOME_SUMMARY.map(item => ({ ...item, count: parts.filter(part => item.names.includes(part.name)).reduce((sum, part) => sum + part.count, 0) }))
    .filter(item => item.count > 0);
  const text = (item: (typeof summary)[number]) => fill(label(item.key), { count: n(item.count) });
  return <div className="task-outcome">
    <div className="task-outcome-bar" role="img" aria-label={label('Tasks outcome') + ': ' + summary.map(text).join(', ')}>
      {parts.map(part => <i key={part.name} data-tone={OUTCOME_TONE[part.name]} style={{ flexGrow: part.count, flexBasis: 0 }}
        title={label('Outcome ' + part.name) + ' · ' + n(part.count) + ' / ' + n(total)} />)}
    </div>
    <ul className="task-outcome-legend" aria-hidden="true">
      {summary.map(item => <li key={item.key} data-tone={item.tone}><b>{item.glyph}</b>{text(item)}</li>)}
    </ul>
  </div>;
}

/** Renders task groups as sortable cards while the producing filters stay in the same toolbar. */
export function TaskCards({ data, filters }: { data: TaskStats; filters?: ReactNode }) {
  const { label, n, percent, date, tag } = useWebText();
  const [sort, setSort] = useState<{ column: TaskSort; dir: TaskDirection }>({ column: 'count', dir: 'desc' });
  const groups = data.groups;
  const periods = taskQuotaPeriods(groups);
  const primaryPeriod = periods.find(period => taskPeriod(period, { min: 'min', hour: 'h', day: 'd' }) === '7 d') ?? periods.at(-1);
  const hasCost = groups.some(group => (group.priced ?? 0) > 0);
  const hasOutcome = groups.some(group => group.outcome.rated > 0);
  const units = { s: label('Duration seconds'), min: label('Duration minutes'), h: label('Duration hours') };
  const compact = new Intl.NumberFormat(tag, { notation: 'compact', maximumFractionDigits: 1 });
  const median = new Intl.NumberFormat(tag, { maximumFractionDigits: 1 });
  const score = new Intl.NumberFormat(tag, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const money = new Intl.NumberFormat(tag, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: 2, maximumFractionDigits: 3 });
  const short = { min: label('min short'), hour: label('hour short'), day: label('day short') };
  const quotaTitle = (period: string) => fill(label('Quota per task {window}'), { window: taskPeriod(period, short) });
  /** Formats a nullable observation without claiming a zero for missing data. */
  const shown = (value: number | null, format: Intl.NumberFormat) => value === null ? '—' : format.format(value);
  /** Keeps calibration uncertainty with the estimate when it moves between the card and dialog. */
  function quotaMetric(group: TaskGroup, period: string | undefined) {
    const estimate = group.quota_pct.find(item => item.period === period);
    return {
      label: period ? quotaTitle(period) : label('Quota per task'),
      value: estimate?.p50 == null ? '—' : '≈ ' + percent(estimate.p50),
      note: estimate?.p50 == null ? undefined : [
        estimate.median_rel_error == null ? label('Quota error unknown') : fill(label('Quota error ~{error}'), { error: percent(estimate.median_rel_error * 100) }),
        estimate.upper_bound ? label('Quota upper bound') : null,
      ].filter(Boolean).join(' · '),
    };
  }
  /** Shows only dimensions the selected grouping actually reports. */
  function dimension(group: TaskGroup) {
    switch (data.group_by) {
      case 'model+tier': return label('Tasks tier') + ' ' + (group.key.tier ?? '—');
      case 'model+effort': return group.key.effort ?? '—';
      case 'provider+model': return group.key.provider ?? '—';
      case 'harness+model': return group.key.harness ?? '—';
      default: return null;
    }
  }
  const options: [TaskSort, string][] = [
    ['model', label('Tasks model')], ['count', label('Tasks count')], ['success_rate', label('Success rate')],
    ['wall_s', label('Task duration')], ['model_s', label('Model time')], ['tool_s', label('Tool time')],
    ['output_tokens', label('Output + reasoning tokens')], ['tool_calls', label('Tool calls')],
    ['rereads', label('Rereads')], ['test_reruns_without_edit', label('Test reruns without edit')], ['shell_reads', label('Shell reads')],
  ];
  if (hasCost) options.push(['cost_usd', label('Cost per task')]);
  if (hasOutcome) options.push(['mean_score', label('Tasks score')]);
  for (const period of periods) options.push([`quota:${period}`, quotaTitle(period)]);
  const percentile = data.percentile_method === 'log_buckets_1pct' ? label('Percentiles log_buckets_1pct')
    : data.percentile_method === undefined || data.percentile_method === 'exact' ? label('Percentiles exact') : data.percentile_method;
  const since = data.window_start_unix_ns === undefined ? '—' : date(new Date(Number(BigInt(data.window_start_unix_ns) / 1_000_000n)).toISOString());
  const direction = label(sort.dir === 'asc' ? 'Sort descending' : 'Sort ascending');
  return <>
    <div className="speed-filters">
      {filters}
      <div className="task-sort">
        <Choice label={label('Task sorting')} value={sort.column}
          options={options.map(([column, name]) => [column, label('Sorting by {metric}').replace('{metric}', name)])}
          onChange={value => {
            const option = options.find(([column]) => column === value);
            if (option) setSort(current => toggleTaskSort(option[0], current));
          }} />
        <Button type="button" size="icon-sm" variant="ghost" title={direction} aria-label={direction}
          onClick={() => setSort(current => toggleTaskSort(current.column, current))}>
          {sort.dir === 'asc' ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />}
        </Button>
      </div>
    </div>
    <p className="tasks-meta">{label('Tasks period ' + data.window)} · {fill(label('Since {date}'), { date: since })} · {percentile}</p>
    {(!hasCost || !hasOutcome) && <p className="tasks-notes">{[!hasCost && label('Cost will appear once models have prices'),
      !hasOutcome && label('No ratings yet')].filter(Boolean).join(' · ')}</p>}
    <div className="task-card-grid">{sortTaskGroups(groups, sort.column, sort.dir).map(group => {
      const wall = group.dist.wall_s;
      const reasoning = group.dist.reasoning_tokens.p50 ?? 0;
      const sub = dimension(group);
      const outcomes = taskOutcomes(group.outcome).filter(part => part.count > 0);
      return <article className="task-card" key={JSON.stringify(group.key)}>
        <header className="task-card-header">
          <h3 title={[group.key.model, sub].filter(Boolean).join(' · ')}>{group.key.model}{sub && <small> · {sub}</small>}</h3>
          <span>{n(group.count)} {label('Tasks count').toLocaleLowerCase(tag)}</span>
          <span>{fill(label('{rated} of {units} rated'), { rated: n(group.outcome.rated), units: n(group.outcome.units) })}</span>
          <InfoDialog title={group.key.model}>
            <InfoSection title="More metrics"><Facts rows={[
              ['Model time', taskDuration(group.dist.model_s.p50, units)], ['Tool time', taskDuration(group.dist.tool_s.p50, units)],
              ['Tool calls', shown(group.work.tool_calls.p50, median)], ['Rereads', shown(group.work.rereads.p50, median)],
              ['Test reruns without edit', shown(group.work.test_reruns_without_edit.p50, median)], ['Shell reads', shown(group.work.shell_reads.p50, median)],
            ]} /></InfoSection>
            <InfoSection title="Status"><Facts rows={STATUSES.filter(state => group.status[state] > 0)
              .map(state => ['Task status ' + state, n(group.status[state])])} /></InfoSection>
            {periods.filter(period => period !== primaryPeriod).map(period => {
              const metric = quotaMetric(group, period);
              return <InfoSection key={period} title={metric.label}><p>{metric.value}{metric.note && ' · ' + metric.note}</p></InfoSection>;
            })}
          </InfoDialog>
        </header>
        <div className="task-card-metrics task-card-primary">
          <TaskMetric label={label('Success rate')} value={group.success_rate === null ? '—' : percent(group.success_rate * 100)} />
          <TaskMetric label={label('Tasks score')} value={shown(group.outcome.mean_score, score)} />
          <TaskMetric label={label('Task duration')} value={taskDuration(wall.p50, units)} note={wall.p10 !== null && wall.p90 !== null
            ? <>P10–P90 · <span className="nowrap">{taskDuration(wall.p10, units)}</span> – <span className="nowrap">{taskDuration(wall.p90, units)}</span></> : undefined} />
        </div>
        <div className="task-card-metrics task-card-secondary">
          <TaskMetric label={label('Cost per task')} value={shown(group.dist.cost_usd.p50, money)}
            note={group.priced === undefined || group.priced >= group.count ? undefined : fill(label('{priced} of {count} priced'), { priced: n(group.priced), count: n(group.count) })} />
          <TaskMetric {...quotaMetric(group, primaryPeriod)} />
          <TaskMetric label={label('Output + reasoning tokens')} value={shown(group.dist.output_tokens.p50, compact)}
            note={reasoning > 0 ? label('reasoning') + ' ' + compact.format(reasoning) : undefined} />
        </div>
        {outcomes.length > 0 && <TaskOutcome parts={outcomes} />}
      </article>;
    })}</div>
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
  const filters = <>
        <SegmentedFilter label={label('Period filter')} value={window} options={[
          ['7d', label('Tasks period 7d')], ['30d', label('Tasks period 30d')],
        ]} onChange={value => setWindow(value as TaskStats['window'])} />
        <SegmentedFilter label={label('Grouping')} value={grouping} options={[
          ['model', label('Tasks model')], ['model+tier', label('Model + tier')], ['model+effort', label('Model + effort')], ['provider+model', label('Provider + model')],
        ]} onChange={value => setGrouping(value as TaskStats['group_by'])} />
  </>;
  return <Panel title={label('Task statistics')} className="tasks-panel">
    <div className="web-panel-body">
      <ReadState read={read} pending={<><div className="speed-filters">{filters}</div><Loading shape="cards" /></>}>
        {({ data, observations }) => data && data.groups.length > 0 && observations[0]?.outcome === 'ok'
          ? <TaskCards key={key} data={data} filters={filters} />
          : <><div className="speed-filters">{filters}</div><TasksNotice observation={observations[0]} /></>}
      </ReadState>
    </div>
  </Panel>;
}
