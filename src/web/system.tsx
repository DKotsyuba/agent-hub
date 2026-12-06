/** System tab: readable host totals with live sparklines and a sortable, filterable process table. */
import { Loading } from './loading';
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { SYSTEM_LIMITS, type ApiResponse, type SystemDirection, type SystemFilter, type SystemProcess, type SystemSnapshot, type SystemSort } from '@agent-hub/domain';
import { defaultDirection, filterProcesses, sortProcesses, toggleSort } from '../../packages/view-model/src/index';
import { Button } from '../components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { EmptyState } from './empty';
import { DiskTreePanel, DockerPanel } from './SystemStorage';
import { Input } from '../components/ui/input';
import { Choice } from '../components/hub-primitives';
import { client, errorCode, LiveContext } from './data';
import { readSort, writeSort } from './sort';
import { formatCpu } from './format';
import { sessionModel } from './model';
import { InfoDialog, Link, sessionHref, useWebText } from './ui';

/** Delay after a completed read; the observer itself samples CPU over one second, so rows refresh about every two. */
export const SYSTEM_POLL_MS = 1_000;
/** Client-side sparkline history. */
export const SYSTEM_HISTORY_MS = 5 * 60_000;

/** One sparkline point: CPU busy share and memory used share, both 0..100. */
export interface SystemPoint { at: number; cpu: number; memory: number }

/** Latest read with its retained value after a failure. */
type SystemRead = { value: ApiResponse<'system'> | null; error: string | null };

/** Columns in table order; `wide` columns are hidden on narrow desktop widths and live in the details row. */
const COLUMNS: { sort: SystemSort; label: string; numeric?: boolean; wide?: boolean }[] = [
  { sort: 'pid', label: 'System PID', numeric: true },
  { sort: 'name', label: 'System process' },
  { sort: 'user', label: 'System user' },
  { sort: 'cpu', label: 'System CPU', numeric: true },
  { sort: 'time', label: 'System CPU time', numeric: true },
  { sort: 'threads', label: 'System threads', numeric: true },
  { sort: 'memory', label: 'System memory', numeric: true },
  { sort: 'agent', label: 'System agent' },
  { sort: 'state', label: 'System state', wide: true },
  { sort: 'started', label: 'System started', numeric: true, wide: true },
];

/** Adds a point, drops repeats of the same sample and points older than the history window. */
export function appendPoint(history: readonly SystemPoint[], data: SystemSnapshot): SystemPoint[] {
  if (history.at(-1)?.at === data.sampledAtMs) return [...history];
  const total = data.memory.totalBytes;
  const point = { at: data.sampledAtMs, cpu: Math.max(0, Math.min(100, 100 - data.cpu.idle)), memory: total ? data.memory.usedBytes / total * 100 : 0 };
  return [...history, point].filter(item => item.at > data.sampledAtMs - SYSTEM_HISTORY_MS);
}

/** Formats CPU time as h:mm:ss. */
export function cpuTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return Math.floor(seconds / 3600) + ':' + pad(Math.floor(seconds / 60) % 60) + ':' + pad(seconds % 60);
}

/** Formats bytes in KB/MB/GB (binary multiples) with locale digits. */
function useBytes() {
  const { label, tag } = useWebText();
  const one = new Intl.NumberFormat(tag, { maximumFractionDigits: 1 });
  const zero = new Intl.NumberFormat(tag, { maximumFractionDigits: 0 });
  return (bytes: number | null) => {
    if (bytes === null) return '—';
    const units: [number, string][] = [[1024 ** 4, 'TB'], [1024 ** 3, 'GB'], [1024 ** 2, 'MB'], [1024, 'KB']];
    for (const [size, unit] of units) {
      if (bytes >= size) {
        const value = bytes / size;
        return (value < 100 ? one : zero).format(value) + ' ' + label('System ' + unit);
      }
    }
    return zero.format(bytes) + ' ' + label('System B');
  };
}

/** Width and baseline of the sparkline drawing. */
const SPARK = { width: 120, base: 31, height: 29 } as const;

/** Vertical ranges a sparkline may use; the smallest one that holds the peak keeps low, steady usage readable. */
export const SPARK_TOPS = [10, 25, 50, 100] as const;

/** Picks the smallest range that keeps the peak of the series below 75% of the chart height, clear of the caption. */
export function sparkTop(points: readonly SystemPoint[], pick: (point: SystemPoint) => number): number {
  const peak = Math.max(0, ...points.map(pick));
  return SPARK_TOPS.find(top => peak <= top * .75) ?? 100;
}

/**
 * Builds the sparkline line and area paths for a 0..`top` range (default 0..100). Available history is stretched
 * across the full width; a single point is a flat line and no history is no path.
 */
export function sparkPaths(points: readonly SystemPoint[], pick: (point: SystemPoint) => number, top = 100): { line: string; area: string } | null {
  if (!points.length) return null;
  const first = points[0].at, span = points.at(-1)!.at - first;
  const y = (value: number) => (SPARK.base - Math.max(0, Math.min(100, value / top * 100)) / 100 * SPARK.height).toFixed(1);
  const coordinates = points.length === 1 || span <= 0
    ? [[0, y(pick(points.at(-1)!))], [SPARK.width, y(pick(points.at(-1)!))]]
    : points.map(point => [(point.at - first) / span * SPARK.width, y(pick(point))]);
  const line = coordinates.map(([x, value], index) => (index ? 'L ' : 'M ') + Number(x).toFixed(1) + ' ' + value).join(' ');
  return { line, area: line + ` L ${SPARK.width} ${SPARK.base} L 0 ${SPARK.base} Z` };
}

/** Draws a series over the available history; a caption names the range when it is narrower than 0–100%. */
function Sparkline({ points, pick, title }: { points: readonly SystemPoint[]; pick: (point: SystemPoint) => number; title: string }) {
  const top = sparkTop(points, pick);
  const paths = sparkPaths(points, pick, top);
  return <div className="system-spark-box">
    <svg className="system-spark" data-collecting={points.length < 2 || undefined} viewBox={`0 0 ${SPARK.width} 32`} preserveAspectRatio="none" role="img" aria-label={title}>
      <path className="system-spark-base" d={`M 0 ${SPARK.base} H ${SPARK.width}`} vectorEffect="non-scaling-stroke" />
      {paths && <path className="system-spark-area" d={paths.area} />}
      {paths && <path className="system-spark-line" d={paths.line} vectorEffect="non-scaling-stroke" />}
    </svg>
    {top < 100 && points.length > 1 && <span className="system-spark-scale" aria-hidden="true">{'0–' + top + '\u00a0%'}</span>}
  </div>;
}

/** One totals tile. */
function Tile({ title, value, detail, children }: { title: string; value: ReactNode; detail: ReactNode; children?: ReactNode }) {
  return <div className="web-metric system-tile"><span>{title}</span><strong>{value}</strong><span className="web-muted">{detail}</span>{children}</div>;
}

/** Slim usage bar for a share in 0..100; missing data draws an empty bar. */
function UsageBar({ percent, title }: { percent: number | null; title: string }) {
  const share = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  return <div className="system-bar" role="img" aria-label={title}>
    <span style={{ width: share.toFixed(1) + '%' }} />
  </div>;
}

/** Displays the observed disk capacity and the names of any additional mounts. */
function DiskTile({ data, compact = false }: { data: SystemSnapshot | null; compact?: boolean }) {
  const { label, tag } = useWebText();
  const bytes = useBytes();
  const pct = new Intl.NumberFormat(tag, { maximumFractionDigits: 0 });
  const disk = data?.disk ?? null;
  const diskShare = disk && disk.totalBytes > 0 ? disk.usedBytes / disk.totalBytes * 100 : null;
  const diskDetail = disk ? label('System free') + ' ' + bytes(disk.availableBytes) + ' · ' + (diskShare === null ? '—' : pct.format(diskShare) + ' %') : '—';
  const capacity = disk ? label('System of') + ' ' + bytes(disk.totalBytes) : '';
  return <Tile title={label('System disk usage')} value={disk ? bytes(disk.usedBytes) + (compact ? '' : ' ' + capacity) : '—'}
      detail={compact && disk ? capacity : diskDetail}>
      <UsageBar percent={diskShare} title={label('System disk usage') + (disk ? ' ' + label('System of') + ' ' + bytes(disk.totalBytes) : '')} />
      {disk && data?.disks?.length ? <span className="web-muted system-disk-others" title={data.disks.map(other => other.mountPoint).join(', ')}
        >{data.disks.map(other => other.mountPoint + ' ' + bytes(other.usedBytes) + ' ' + label('System of') + ' ' + bytes(other.totalBytes)).join(' · ')}</span> : null}
    </Tile>;
}

/** Host CPU, memory, disk, load and counts with five-minute sparklines. */
export function SystemTotals({ data, history }: { data: SystemSnapshot; history: readonly SystemPoint[] }) {
  const { label, tag } = useWebText();
  const bytes = useBytes();
  const pct = new Intl.NumberFormat(tag, { maximumFractionDigits: 0 });
  const dec = new Intl.NumberFormat(tag, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const n = new Intl.NumberFormat(tag);
  const busy = Math.max(0, 100 - data.cpu.idle);
  const { memory } = data;
  return <div className="web-metrics system-totals">
    <Tile title={label('System CPU usage')} value={formatCpu(busy, tag)}
      detail={label('System user short') + ' ' + formatCpu(data.cpu.user, tag) + ' · ' + label('System system short') + ' ' + formatCpu(data.cpu.system, tag) + ' · ' + label('System idle short') + ' ' + formatCpu(data.cpu.idle, tag)}>
      <Sparkline points={history} pick={point => point.cpu} title={label('System CPU history')} />
    </Tile>
    <Tile title={label('System memory usage')} value={bytes(memory.usedBytes) + ' ' + label('System of') + ' ' + bytes(memory.totalBytes)}
      detail={label('System cached') + ' ' + bytes(memory.cachedBytes) + ' · ' + label('System swap') + ' ' + (memory.swapTotalBytes ? bytes(memory.swapUsedBytes) + ' ' + label('System of') + ' ' + bytes(memory.swapTotalBytes) : '—')}>
      <Sparkline points={history} pick={point => point.memory} title={label('System memory history')} />
    </Tile>
    <DiskTile data={data} />
    <Tile title={label('System load')} value={data.load ? data.load.map(value => dec.format(value)).join(' · ') : '—'}
      detail={label('System load detail').replace('{count}', n.format(data.cpuCount))} />
    <Tile title={label('System processes')} value={n.format(data.processCount)}
      detail={label('System threads total').replace('{count}', n.format(data.threadCount)) + ' · ' + label('System agent processes').replace('{count}', n.format(data.agentProcessCount))} />
  </div>;
}

/** Agent attribution with a link to the agent's session view. */
function AgentCell({ agent }: { agent: SystemProcess['agent'] }) {
  const { label } = useWebText();
  if (!agent) return <span className="web-muted">—</span>;
  const title = [agent.name, agent.id, agent.runtime, agent.model, label(agent.via === 'process' ? 'System agent direct' : 'System agent descendant')].filter(Boolean).join(' · ');
  return <span className="system-agent" title={title}>
    <Link href={sessionHref(agent.id)} className="web-link">{agent.name ?? agent.id.slice(-10)}</Link>
    {agent.model && <small className="web-muted">{sessionModel(agent.model, null)}</small>}
  </span>;
}

/** Details shown when a row is expanded: identity, timing and the full command line. */
function ProcessDetails({ row, now }: { row: SystemProcess; now: number }) {
  const { label, clock, duration, tag } = useWebText();
  const n = new Intl.NumberFormat(tag);
  return <div className="system-details">
    <dl>
      <div><dt>{label('System PID')}</dt><dd>{row.pid}</dd></div>
      <div><dt>{label('System parent PID')}</dt><dd>{row.ppid}</dd></div>
      <div><dt>{label('System user')}</dt><dd>{row.user ?? row.uid ?? '—'}</dd></div>
      <div><dt>{label('System state')}</dt><dd>{label('System state ' + row.state)}</dd></div>
      <div><dt>{label('System CPU time')}</dt><dd>{cpuTime(row.cpuTimeMs)}</dd></div>
      <div><dt>{label('System threads')}</dt><dd>{n.format(row.threads)}</dd></div>
      <div><dt>{label('System started')}</dt><dd>{row.startedAtMs === null ? '—' : clock(row.startedAtMs) + ' · ' + duration(Math.max(0, now - row.startedAtMs))}</dd></div>
      <div><dt>{label('System agent')}</dt><dd><AgentCell agent={row.agent} /></dd></div>
    </dl>
    <div className="system-command"><span>{label('System command line')}</span><code>{row.command ?? '[' + row.comm + ']'}</code></div>
  </div>;
}

/** The sortable process table; phones collapse rows to name, CPU, memory, threads and agent. */
export function ProcessTable({ rows, sort, dir, onSort, now }: {
  rows: readonly SystemProcess[]; sort: SystemSort; dir: SystemDirection; onSort: (sort: SystemSort) => void; now: number;
}) {
  const { label, tag, duration } = useWebText();
  const bytes = useBytes();
  const pct = new Intl.NumberFormat(tag, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const n = new Intl.NumberFormat(tag);
  const cell = (key: SystemSort, content: ReactNode, numeric = false, wide = false) =>
    <td className={(numeric ? 'system-num' : '') + (wide ? ' system-wide' : '')} data-column={key}>
      <span className="system-mobile-label" aria-hidden="true">{label(COLUMNS.find(column => column.sort === key)!.label)}</span>{content}
    </td>;
  return <div className="system-scroll">
    <table className="system-table" aria-label={label('System processes')}>
      <thead><tr>{COLUMNS.map(column => <th key={column.sort} scope="col" data-column={column.sort} className={(column.numeric ? 'system-num' : '') + (column.wide ? ' system-wide' : '')}
        aria-sort={column.sort === sort ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}>
        <button type="button" onClick={() => onSort(column.sort)}>
          {label(column.label)}{column.sort === sort && (dir === 'asc' ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />)}
        </button>
      </th>)}</tr></thead>
      <tbody>{rows.map(row => {
        return <tr key={row.pid} className="system-row" data-agent={row.agent ? '' : undefined}>
            {cell('pid', row.pid, true)}
            <th scope="row" data-column="name">
              <div className="web-info-heading">
                <span className="system-name" title={row.command ?? row.comm}>{row.name}</span>
                <InfoDialog title={row.name}><ProcessDetails row={row} now={now} /></InfoDialog>
              </div>
            </th>
            {cell('user', row.user ?? row.uid ?? '—')}
            {cell('cpu', pct.format(row.cpuPercent), true)}
            {cell('time', cpuTime(row.cpuTimeMs), true)}
            {cell('threads', n.format(row.threads), true)}
            {cell('memory', bytes(row.memoryBytes), true)}
            {cell('agent', <AgentCell agent={row.agent} />)}
            {cell('state', label('System state ' + row.state), false, true)}
            {cell('started', row.startedAtMs === null ? '—' : duration(Math.max(0, now - row.startedAtMs)), true, true)}
          </tr>;
      })}</tbody>
    </table>
  </div>;
}

/** Explains a missing table: unsupported platform, failed source or an empty filter. */
export function SystemNotice({ outcome }: { outcome: string | undefined }) {
  const { label } = useWebText();
  return <p className={outcome === 'incompatible' ? 'web-empty' : 'web-warning'} role="status">
    {label(outcome === 'incompatible' ? 'System unsupported' : 'System unavailable')}</p>;
}

/** Owns the query, visibility-scoped polling and client-side history. */
export function SystemMonitor({ fixture = false }: { fixture?: boolean }) {
  const { label, tag } = useWebText();
  const { visible, refresh, reportRead } = useContext(LiveContext);
  const [tab, setTab] = useState('disk');
  // The chosen column and direction outlive the page; the first visit opens by CPU, busiest first.
  const [saved, setSaved] = useState(() => readSort<SystemSort>('system-processes', { key: 'cpu', dir: 'desc' }, COLUMNS.map(column => column.sort)));
  const sort = { sort: saved.key, dir: saved.dir };
  const setSort = (next: { sort: SystemSort; dir: SystemDirection } | ((current: { sort: SystemSort; dir: SystemDirection }) => { sort: SystemSort; dir: SystemDirection })) => {
    const value = typeof next === 'function' ? next(sort) : next;
    const state = { key: value.sort, dir: value.dir };
    writeSort('system-processes', state);
    setSaved(state);
  };
  const [filter, setFilter] = useState<SystemFilter>('all');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState<number>(SYSTEM_LIMITS.default);
  const [read, setRead] = useState<SystemRead>({ value: null, error: null });
  const [history, setHistory] = useState<SystemPoint[]>([]);
  const report = useRef(reportRead);
  report.current = reportRead;
  useEffect(() => {
    const timer = window.setTimeout(() => setQ(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  const processesVisible = tab === 'processes';
  const key = JSON.stringify([sort.sort, sort.dir, filter, q, limit, processesVisible]);
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let delay = SYSTEM_POLL_MS;
    const query = { sort: sort.sort, dir: sort.dir, filter, q: q || undefined, limit: processesVisible ? limit : 1 };
    /** Reads once, keeps the last good value on failure and schedules the next read after settlement. */
    const tick = async () => {
      try {
        const value = await client.get('system', { query, signal: controller.signal });
        if (controller.signal.aborted) return;
        setRead({ value, error: null });
        if (value.data) {
          const data = value.data;
          setHistory(old => appendPoint(old, data));
          report.current?.(Date.now());
        }
        delay = SYSTEM_POLL_MS;
      } catch (error) {
        if (controller.signal.aborted) return;
        setRead(old => ({ value: old.value, error: errorCode(error) }));
        delay = Math.min(delay * 2, 30_000);
      }
      timer = window.setTimeout(tick, delay);
    };
    void tick();
    return () => { controller.abort(); window.clearTimeout(timer); };
    // The key encodes every query input.
  }, [key, visible, refresh]);
  const data = read.value?.data ?? null;
  // Re-sorts and re-filters the rows already shown so a header click or typing answers before the next read.
  const rows = useMemo(() => data ? sortProcesses(filterProcesses(data.items, filter, search, data.ownUid), sort.sort, sort.dir) : [], [data, filter, search, sort.sort, sort.dir]);
  const n = new Intl.NumberFormat(tag);
  const outcome = read.value?.observations[0]?.outcome;
  const agentsNote = data && data.agents !== 'ok' ? label('System agents ' + data.agents) : null;
  return <div className="system-page">
    {read.error && <p className="web-warning" role="status">{label(read.error)}</p>}
    {!read.value && !read.error && <Loading shape="tiles" count={5} />}
    {read.value && !data && <SystemNotice outcome={outcome} />}
    {data && <SystemTotals data={data} history={history} />}
    <Tabs value={tab} onValueChange={setTab} className="panel system-panel">
      <div className="collector-heading">
        <TabsList className="collector-tabs" aria-label={label('System views')}>
          <TabsTrigger value="disk">{label('Disk tree')}</TabsTrigger>
          <TabsTrigger value="processes">{label('System processes')}</TabsTrigger>
          <TabsTrigger value="docker">Docker</TabsTrigger>
        </TabsList>

      </div>
      <div id="system-collector-body">
        <TabsContent tabIndex={undefined} value="disk"><DiskTreePanel fixture={fixture} /></TabsContent>
        <TabsContent tabIndex={undefined} value="docker"><DockerPanel fixture={fixture} /></TabsContent>
        <TabsContent tabIndex={undefined} value="processes" className="web-panel-body">
          {!data && !read.error && !read.value ? <Loading /> : !data ? <EmptyState title="System source unavailable" description="Process unavailable description" /> : <>
          <div className="system-controls">
            <label className="web-search system-search">{label('Search')}
              <Input type="search" maxLength={200} value={search} placeholder={label('System search hint')} onChange={event => setSearch(event.target.value)} />
            </label>
            <div className="system-filters" role="group" aria-label={label('System filter')}>
              {(['all', 'mine', 'agents'] as const).map(value => <Button key={value} type="button" size="sm" variant={filter === value ? 'default' : 'outline'}
                aria-pressed={filter === value} onClick={() => { setFilter(value); setLimit(SYSTEM_LIMITS.default); }}>{label('System filter ' + value)}</Button>)}
            </div>
            <div className="system-sort-choice"><span>{label('System sort')}</span>
              <Choice label={label('System sort')} value={sort.sort} options={COLUMNS.map(column => [column.sort, label(column.label)])}
                onChange={value => setSort({ sort: value as SystemSort, dir: defaultDirection(value as SystemSort) })} />
            </div>
          </div>
          {agentsNote && <p className="web-muted system-note">{agentsNote}</p>}
          {rows.length ? <ProcessTable rows={rows} sort={sort.sort} dir={sort.dir} now={data.sampledAtMs}
            onSort={column => setSort(current => toggleSort(current, column))} />
            : <EmptyState title="System no matches" action={(filter !== 'all' || search) &&
              <Button variant="outline" onClick={() => { setFilter('all'); setSearch(''); setQ(''); setLimit(SYSTEM_LIMITS.default); }}>{label('Reset filters')}</Button>} />}
          <div className="system-more">
            <span className="web-muted">{label('System shown').replace('{shown}', n.format(rows.length)).replace('{total}', n.format(data.matched))}</span>
            {data.matched > data.items.length && limit < SYSTEM_LIMITS.max && <Button type="button" variant="outline" size="sm"
              onClick={() => setLimit(value => Math.min(SYSTEM_LIMITS.max, value + SYSTEM_LIMITS.default))}>{label('System show more')}</Button>}
          </div>
          </>}
        </TabsContent>
      </div>
    </Tabs>
  </div>;
}

/** Overview widget: the System tab's host totals with live sparklines, linking to the full monitor.
 * It reads one row only, so the poll stays cheap while the Overview is visible. */
export function SystemOverviewWidget({ children, info }: { children: ReactNode; info: (totals: ReactNode) => ReactNode }) {
  const { label } = useWebText();
  const { visible, refresh } = useContext(LiveContext);
  const [data, setData] = useState<SystemSnapshot | null>(null);
  const [history, setHistory] = useState<SystemPoint[]>([]);
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let delay = SYSTEM_POLL_MS;
    /** Reads once, keeps the last good totals on failure and backs off. */
    const tick = async () => {
      try {
        const value = await client.get('system', { query: { sort: 'cpu', dir: 'desc', filter: 'all', limit: 1 }, signal: controller.signal });
        if (controller.signal.aborted) return;
        const next = value.data;
        if (next) { setData(next); setHistory(old => appendPoint(old, next)); }
        delay = SYSTEM_POLL_MS;
      } catch {
        if (controller.signal.aborted) return;
        delay = Math.min(delay * 2, 30_000);
      }
      timer = window.setTimeout(tick, delay);
    };
    void tick();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [visible, refresh]);
  return <>
    <div className="overview-top-tiles">
      {children}
      <Link href="/system" className="overview-disk-link">{data ? <DiskTile data={data} compact /> : <Loading shape="tiles" count={1} />}</Link>
    </div>
    {info(data && <SystemTotals data={data} history={history} />)}
  </>;
}
