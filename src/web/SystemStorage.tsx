/** Disk tree and Docker inventory panels for the System monitor. */
import { Loading } from './loading';
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronRight, File, Folder, HardDrive, Info, LockKeyhole } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/ui/tooltip';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { TableCell, TableRow } from '../components/ui/table';
import { decodeDiskTree, decodeDocker, decodeScan, dockerAction, systemRequest, type DiskTree, type DockerActionResult } from './system-data';
import { dockerFixture, fixtureDiskTree } from './system-fixture';
import { useRead } from './data';
import { EmptyState } from './empty';
import { useWebText } from './ui';
import { bytes } from './format';
import { BuildCacheTable, ImagesTable, ProjectsTable, VolumesTable } from './DockerTables';
import { DockerActionsProvider, fill } from './DockerActions';
import type { DockerAction } from './docker-view';
import { sortRows, usePersistedSort, type SortState } from './sort';
import { CollectorTable, type TableColumn } from './tables';

/** Matches the source's denied capability without exposing upstream error strings. */
function denied(error: string | null) {
  return error !== null && /denied|forbidden|permission|unauthorized|EACCES|EPERM/i.test(error);
}

/** Headers of the folder table, all sortable. */
const DISK_COLUMNS: TableColumn<(typeof DISK_SORT.keys)[number]>[] = [
  { key: 'name', label: 'Disk folder', sortable: true }, { key: 'size', label: 'Size', sortable: true }, { key: 'share', label: 'Disk share', sortable: true },
  { key: 'modified', label: 'Disk modified', sortable: true }, { key: 'files', label: 'Disk files', sortable: true },
];

/** Exposes the directory access state beside its measured size. */
function DiskAccess({ access }: { access: 'partial' | 'denied' }) {
  const { label } = useWebText();
  const denied = access === 'denied';
  const text = label(denied ? 'Disk access denied' : 'Disk partial');
  const Icon = denied ? LockKeyhole : Info;
  return <Tooltip><TooltipTrigger asChild>
    <span className="disk-access" data-denied={denied || undefined} tabIndex={0} role="img" aria-label={text}>
      <Icon size={14} aria-hidden="true" />
    </span>
  </TooltipTrigger><TooltipContent>{text}</TooltipContent></Tooltip>;
}

const TILE_WIDTH = 72;
const TILE_GAP = 3;
const TILE_LIMIT = 8;

/** Splits weights at the mockup's threshold, respecting both rows' available columns. */
function diskMapRows(weights: readonly number[], perRow: number) {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let first = 0;
  let split = 0;
  while (split < weights.length && first < total * .58) first += weights[split++];
  split = Math.max(weights.length - perRow, Math.min(split, perRow));
  first = weights.slice(0, split).reduce((sum, weight) => sum + weight, 0);
  return [{ start: 0, end: split, sum: first }, { start: split, end: weights.length, sum: total - first }]
    .filter(row => row.start < row.end);
}

/** One visible allocation represents a directory, the grouped remainder, or uncounted bytes. */
type DiskTile = { folder: DiskTree['children'][number] | null; size: number; omitted: number; weight: number };

/** A child that can be opened: it has entries and its contents were readable. */
export function drillable(folder: DiskTree['children'][number]) {
  return folder.has_children && folder.access !== 'denied';
}

/** Sortable columns of the folder table; the share column orders by size, since the share is the size over the folder total. */
export const DISK_SORT = {
  keys: ['name', 'size', 'share', 'modified', 'files'] as const,
  first: { size: 'desc', share: 'desc', modified: 'desc', files: 'desc' } as const,
  fallback: { key: 'size', dir: 'desc' } as SortState<'name' | 'size' | 'share' | 'modified' | 'files'>,
};
const diskAccessors = {
  name: (folder: DiskTree['children'][number]) => folder.name, size: (folder: DiskTree['children'][number]) => folder.size_bytes,
  share: (folder: DiskTree['children'][number]) => folder.size_bytes, modified: (folder: DiskTree['children'][number]) => folder.modified_at_ms,
  files: (folder: DiskTree['children'][number]) => folder.files,
};

/**
 * Openable folders first, then plain ones; the chosen sort (size, largest first, by default) orders each group.
 * The grouping holds for every column. Equal values keep the response order.
 */
export function orderDiskChildren(children: DiskTree['children'], sort: SortState<(typeof DISK_SORT.keys)[number]> = DISK_SORT.fallback, tag = 'en'): DiskTree['children'] {
  return [children.filter(drillable), children.filter(folder => !drillable(folder))].flatMap(group => sortRows(group, sort, diskAccessors, tag));
}

/**
 * Bytes and files stored directly in the current folder: its total minus every child directory.
 * Only known when no child is filtered out, so it is empty while hidden entries are excluded; it is never negative.
 */
export function diskRemainder(node: Pick<DiskTree, 'size_bytes' | 'files' | 'children'>, hiddenShown: boolean) {
  if (!hiddenShown) return { bytes: 0, files: 0 };
  const bytes = node.size_bytes - node.children.reduce((sum, child) => sum + child.size_bytes, 0);
  const files = node.files - node.children.reduce((sum, child) => sum + child.files, 0);
  return { bytes: Math.max(0, bytes), files: Math.max(0, files) };
}

/** Identity of the pseudo folder that stands for the files directly in the current folder. */
export const FILES_TILE_PATH = '\0files';

/** Compresses allocation weights and groups tail folders that would not fit at readable sizes. */
function planFolders(folders: DiskTree['children'], uncounted: number, width: number) {
  const perRow = Math.floor((width + TILE_GAP) / (TILE_WIDTH + TILE_GAP));
  if (perRow < 1) return [];
  const sorted = [...folders].sort((a, b) => b.size_bytes - a.size_bytes);
  const reserved = Number(uncounted > 0);
  const capacity = Math.min(TILE_LIMIT, perRow * 2) - reserved;
  let count = Math.min(sorted.length, capacity);
  if (sorted.length > count) count = capacity - 1;
  count = Math.min(count, sorted.filter(folder => folder.size_bytes > 0).length);
  for (;;) {
    const make = (size: number, folder: DiskTile['folder'], omitted = 0): DiskTile =>
      ({ folder, size, omitted, weight: Math.max(1, Math.sqrt(size)) });
    const rest = sorted.slice(count);
    const tiles = sorted.slice(0, count).map(folder => make(folder.size_bytes, folder));
    if (rest.length) tiles.push(make(rest.reduce((sum, folder) => sum + folder.size_bytes, 0), null, rest.length));
    if (uncounted > 0) tiles.push(make(uncounted, null));
    const rows = diskMapRows(tiles.map(tile => tile.weight), perRow)
      .map(row => ({ sum: row.sum, tiles: tiles.slice(row.start, row.end) }));
    if (count === 0 || rows.every(row => row.tiles.every(tile => !tile.folder ||
      (width - (row.tiles.length - 1) * TILE_GAP) * tile.weight / row.sum >= TILE_WIDTH))) return rows;
    count--;
  }
}

/**
 * Plans the treemap rows. `files` (the files directly in the folder, as a pseudo folder with path `FILES_TILE_PATH`) gets its
 * own tile only when it is large enough to be one; otherwise it stays table-only and never feeds the grouped «ещё…» tile.
 */
export function planDiskMap(folders: DiskTree['children'], uncounted: number, width: number, files?: DiskTree['children'][number]) {
  if (files && files.size_bytes > 0) {
    const rows = planFolders([...folders, files], uncounted, width);
    if (rows.some(row => row.tiles.some(tile => tile.folder?.path === FILES_TILE_PATH))) return rows;
  }
  return planFolders(folders, uncounted, width);
}

/** Measures the available columns and retains exact bytes and shares in labels and tooltips. */
function DiskMap({ folders, total, uncounted, files, open }: {
  folders: DiskTree['children']; total: number; uncounted: number; files?: DiskTree['children'][number]; open: (path: string) => void;
}) {
  const { tag, label, n } = useWebText();
  const map = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = map.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);
  const rows = planDiskMap(folders, uncounted, width, files);
  const percent = new Intl.NumberFormat(tag, { style: 'percent', maximumFractionDigits: 2 });
  const plural = new Intl.PluralRules(tag);
  let rank = 0;
  return <div ref={map} className="disk-map" hidden={folders.length === 0 && uncounted === 0}
    style={{ gridTemplateRows: rows.map(row => `minmax(56px, ${row.sum}fr)`).join(' ') }}>
    {rows.map((row, rowIndex) => <div key={rowIndex} className="disk-map-strip"
      style={{ gridTemplateColumns: row.tiles.map(tile => `minmax(72px, ${tile.weight}fr)`).join(' ') }}>
      {row.tiles.map(({ folder, size, omitted }) => {
        const mix = Math.max(10, 88 - rank++ * 11);
        const title = folder?.path === FILES_TILE_PATH ? label('Disk files here') : folder?.name ?? (omitted ? label('Disk more ' + plural.select(omitted)).replace('{count}', n(omitted)) : label('Disk uncounted'));
        const share = total > 0 && (folder || omitted) ? percent.format(size / total) : '';
        const amount = bytes(size, tag) + (share && ' · ' + share);
        const style = folder || omitted ? {
          background: `color-mix(in oklch, var(--primary) ${mix}%, var(--background))`,
          color: mix > 55 ? 'var(--primary-foreground)' : 'var(--foreground)',
        } : undefined;
        const content = <div className="disk-map-label"><strong>{title}</strong><span><b>{bytes(size, tag, true)}</b>{share && <b>{share}</b>}</span></div>;
        return folder && drillable(folder)
          ? <button type="button" key={folder.path} data-light={mix > 55 || undefined} style={style} title={title + ' · ' + amount} onClick={() => open(folder.path)}>{content}</button>
          : <div key={folder?.path ?? title} className={!folder && !omitted ? 'disk-map-uncounted' : undefined} style={style}
            title={title + ' · ' + amount}>{content}</div>;
      })}
    </div>)}
  </div>;
}

/** Shows the selected directory, with collector-owned scan state and explicit fixture behavior. */
export function DiskTreePanel({ fixture }: { fixture: boolean }) {
  const { label, tag, clock, n } = useWebText();
  const [path, setPath] = useState('/');
  const [hidden, setHidden] = useState(true);
  const [generation, setGeneration] = useState(0);
  const [pending, setPending] = useState(false);
  const scanInFlight = useRef(false);
  const [scanError, setScanError] = useState(false);
  const [sort, onSort] = usePersistedSort('disk-tree', DISK_SORT.fallback, DISK_SORT.keys, DISK_SORT.first);
  const [fixtureScan, setFixtureScan] = useState<number | null>(null);
  const query = new URLSearchParams({ path, hidden: hidden ? '1' : '0' });
  const read = useRead(query.toString() + ':' + generation + ':' + fixture, signal => {
    if (!fixture) return systemRequest('disk-tree?' + query, decodeDiskTree, signal);
    return Promise.resolve(decodeDiskTree(fixtureDiskTree(path, hidden, fixtureScan)));
  }, undefined, fixture ? undefined : 5_000);
  const data = read.value;
  const scanClock = new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const fileForm = new Intl.PluralRules(tag);
  const scanning = pending || data?.scanning === true;
  const sharePercent = new Intl.NumberFormat(tag, { style: 'percent', maximumFractionDigits: 1 });
  const share = (size: number) => data && data.size_bytes > 0 ? sharePercent.format(size / data.size_bytes) : '—';
  const crumbs = path.split('/').filter(Boolean);
  const uncounted = data?.path === data?.mount && data ? Math.max(0, data.used_bytes - data.size_bytes) : 0;
  const remainder = data ? diskRemainder(data, hidden) : { bytes: 0, files: 0 };
  const filesTile = remainder.bytes > 0 && data ? {
    name: label('Disk files here'), path: FILES_TILE_PATH, size_bytes: remainder.bytes, files: remainder.files, modified_at_ms: null,
    hidden: false, has_children: false, access: 'ok' as const,
  } : undefined;

  /** Submits the explicit scan and refreshes the projection once it is accepted. */
  async function scan() {
    if (scanInFlight.current) return;
    scanInFlight.current = true;
    setPending(true);
    setScanError(false);
    try {
      if (fixture) setFixtureScan(Date.now());
      else await systemRequest('disk-tree/scan', decodeScan, undefined, true);
      setGeneration(value => value + 1);
    } catch { setScanError(true); }
    finally { scanInFlight.current = false; setPending(false); }
  }

  const scanButton = <Button type="button" size="sm" variant="outline" onClick={() => void scan()} disabled={scanning}>
    <HardDrive size={14} aria-hidden="true" />{label(scanning ? 'Disk scanning' : 'Disk scan')}
  </Button>;
  return <div className="system-collector">
    <div className="collector-controls">
      <nav aria-label={label('Disk path')}>
        <button type="button" onClick={() => setPath('/')} aria-current={!crumbs.length ? 'location' : undefined}>/</button>
        {crumbs.map((crumb, index) => <button key={index} type="button" onClick={() => setPath('/' + crumbs.slice(0, index + 1).join('/'))}
          aria-current={index === crumbs.length - 1 ? 'location' : undefined}><ChevronRight size={12} aria-hidden="true" />{crumb}</button>)}
      </nav>
      <div className="disk-toolbar-actions">
        <button type="button" className="disk-hidden" role="switch" aria-checked={hidden} onClick={() => setHidden(value => !value)}>
          <span aria-hidden="true" />{label('Disk hidden')}
        </button>
        {scanButton}
      </div>
    </div>
    {scanError && <p className="web-warning" role="status">{label('Disk scan failed')}</p>}
    {read.error && <EmptyState title={denied(read.error) ? 'System access denied' : 'System source unavailable'} description="Disk unavailable description" />}
    {!data && !read.error && <Loading shape="disk" />}
    {data && (data.access === 'denied' ? <EmptyState title="System access denied" description="Disk unavailable description" />
      : data.scanned_at_ms === null ? <EmptyState title="Disk no scan" description="Disk no scan description" />
      : <>
        <p className="collector-meta">{bytes(data.size_bytes, tag)} · {n(data.files)} {label('Disk files ' + fileForm.select(data.files))}
          {' · '}{label('Disk scanned')} {scanClock.format(data.scanned_at_ms)}
          {(data.unreadable_bytes > 0 || data.access === 'partial') && <> · {label('Disk partial')} · {bytes(data.unreadable_bytes, tag)}</>}
        </p>
        <DiskMap folders={data.children} total={data.size_bytes} uncounted={uncounted} files={filesTile} open={setPath} />
        {data.children.length === 0 && !filesTile ? <EmptyState title="Disk empty" /> : <>
          <CollectorTable className="disk-table" columns={DISK_COLUMNS} sort={sort} onSort={onSort}>
            {orderDiskChildren(data.children, sort, tag).map(folder => <TableRow key={folder.path}>
              <TableCell>{drillable(folder)
                ? <button type="button" className="disk-folder web-link" title={folder.name} onClick={() => setPath(folder.path)}>
                  <Folder size={15} aria-hidden="true" /><span className="disk-folder-name">{folder.name}</span>
                  <ChevronRight className="disk-folder-chevron" size={13} aria-hidden="true" />
                </button>
                : <span className="disk-folder" title={folder.name}>
                  <Folder size={15} aria-hidden="true" /><span className="disk-folder-name">{folder.name}</span>
                </span>}</TableCell>
              <TableCell><span className="disk-size">{bytes(folder.size_bytes, tag)}
                {folder.access !== 'ok' && <DiskAccess access={folder.access} />}</span></TableCell>
              <TableCell>{share(folder.size_bytes)}</TableCell>
              <TableCell>{folder.modified_at_ms === null ? '—' : clock(folder.modified_at_ms)}</TableCell>
              <TableCell>{n(folder.files)}</TableCell>
            </TableRow>)}
            {filesTile && <TableRow key={FILES_TILE_PATH} data-kind="files">
              <TableCell><span className="disk-folder" title={filesTile.name}>
                <File size={15} aria-hidden="true" /><span className="disk-folder-name">{filesTile.name}</span>
              </span></TableCell>
              <TableCell><span className="disk-size">{bytes(filesTile.size_bytes, tag)}</span></TableCell>
              <TableCell>{share(filesTile.size_bytes)}</TableCell>
              <TableCell>—</TableCell>
              <TableCell>{remainder.files > 0 ? n(remainder.files) : '—'}</TableCell>
            </TableRow>}
          </CollectorTable>
        </>}
      </>)}
  </div>;
}

/** Displays Docker summaries, project containers and storage inventory from the collector. */
export function DockerPanel({ fixture }: { fixture: boolean }) {
  const { label, tag } = useWebText();
  const [retry, setRetry] = useState(0);
  const read = useRead('docker:' + retry + ':' + fixture, signal => fixture
    ? Promise.resolve(decodeDocker(dockerFixture)) : systemRequest('docker', decodeDocker, signal));
  const data = read.value;
  const names = useMemo(() => new Map(data?.available ? data.projects.flatMap(project => project.containers.map(container => [container.id, container.name] as const)) : []), [data]);
  const memberName = useCallback((id: string) => names.get(id) ?? id.slice(0, 12), [names]);
  const run = useCallback((action: DockerAction): Promise<DockerActionResult> => fixture
    ? new Promise(resolve => window.setTimeout(() => resolve({ ok: true, results: [{ target: action.id, outcome: 'done' }], reclaimed_bytes: null }), 400))
    : dockerAction(action), [fixture]);
  if (!data && !read.error) return <div className="web-panel-body"><Loading shape="tiles" /><Loading /></div>;
  if (!data?.available) return <EmptyState title={denied(data?.error ?? read.error) ? 'System access denied' : 'Docker unavailable'}
    description={data?.error === 'socket_missing' ? 'Docker socket missing' : data?.error === 'timeout' ? 'Docker timeout' : 'Docker unavailable description'} action={<Button variant="outline" onClick={() => setRetry(value => value + 1)}>{label('Retry')}</Button>} />;
  const { totals, projects, images, volumes, build_cache: cache } = data;
  const tiles = [
    { name: 'Docker containers', value: fill(label('Docker containers running'), { count: totals.containers_running }),
      hint: fill(label('Docker containers stopped'), { count: totals.containers_stopped }) },
    { name: 'Docker ram', value: bytes(totals.memory_bytes, tag), hint: label('Docker ram hint') },
    { name: 'Docker images', value: bytes(totals.images_bytes, tag), hint: label('Docker reclaimable') + ' · ' + bytes(totals.images_reclaimable_bytes, tag) },
    { name: 'Docker volumes', value: bytes(totals.volumes_bytes, tag), hint: null },
    { name: 'Docker build cache', value: bytes(totals.build_cache_bytes, tag), hint: null },
  ];
  return <div className="system-collector">
    {read.error && <p className="web-warning" role="status">{label(read.error)}</p>}
    <div className="web-metrics">{tiles.map(tile => <div className="web-metric" key={tile.name}>
      <span title={label(tile.name)}>{label(tile.name)}</span><strong title={tile.value}>{tile.value}</strong>
      {tile.hint && <span className="nowrap" title={tile.hint}>{tile.hint}</span>}
    </div>)}</div>
    <DockerActionsProvider run={run} memberName={memberName}>
      <Tabs defaultValue="projects" className="docker-tabs">
        <TabsList aria-label="Docker" className="collector-tabs">
          <TabsTrigger value="projects">{label('Docker projects')} · {projects.length}</TabsTrigger>
          <TabsTrigger value="images">{label('Docker images')} · {images.length}</TabsTrigger>
          <TabsTrigger value="volumes">{label('Docker volumes')} · {volumes.length}</TabsTrigger>
          <TabsTrigger value="cache">{label('Docker build cache')} · {cache.entries.length}</TabsTrigger>
        </TabsList>
        <TabsContent tabIndex={undefined} value="projects"><ProjectsTable projects={projects} /></TabsContent>
        <TabsContent tabIndex={undefined} value="images"><ImagesTable images={images} totals={totals} /></TabsContent>
        <TabsContent tabIndex={undefined} value="volumes"><VolumesTable volumes={volumes} /></TabsContent>
        <TabsContent tabIndex={undefined} value="cache"><BuildCacheTable cache={cache} /></TabsContent>
      </Tabs>
    </DockerActionsProvider>
  </div>;
}
