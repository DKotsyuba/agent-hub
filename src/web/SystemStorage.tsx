/** Disk tree and Docker inventory panels for the System monitor. */
import { Loading } from './loading';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight, File, Folder, HardDrive, Info, LockKeyhole } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/ui/tooltip';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { decodeDiskTree, decodeDocker, decodeScan, systemRequest, type DiskTree } from './system-data';
import { dockerFixture, fixtureDiskTree } from './system-fixture';
import { useRead } from './data';
import { EmptyState } from './empty';
import { useWebText } from './ui';

/** Formats decimal byte counts, keeping an unknown observation distinct from zero. */
function bytes(value: number | null, locale: string, compact = false) {
  if (value === null) return '—';
  return new Intl.NumberFormat(locale, {
    style: 'unit', unit: value >= 1e9 ? 'gigabyte' : value >= 1e6 ? 'megabyte' : value >= 1e3 ? 'kilobyte' : 'byte',
    ...(compact ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: 2 }),
  }).format(value / (value >= 1e9 ? 1e9 : value >= 1e6 ? 1e6 : value >= 1e3 ? 1e3 : 1));
}

/** Matches the source's denied capability without exposing upstream error strings. */
function denied(error: string | null) {
  return error !== null && /denied|forbidden|permission|unauthorized|EACCES|EPERM/i.test(error);
}

/** Scrolls wide inventory tables inside the card on narrow screens. */
function CollectorTable({ columns, children, className }: { columns: string[]; children: ReactNode; className?: string }) {
  const { label } = useWebText();
  return <div className="collector-table"><table className={className}>
    <thead><tr>{columns.map(column => <th key={column} scope="col">{label(column)}</th>)}</tr></thead>
    <tbody>{children}</tbody>
  </table></div>;
}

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

/** Openable folders first, then plain ones; each group by size descending. Equal sizes keep the response order. */
export function orderDiskChildren(children: DiskTree['children']): DiskTree['children'] {
  const rank = (folder: DiskTree['children'][number]) => drillable(folder) ? 0 : 1;
  return [...children].sort((a, b) => rank(a) - rank(b) || b.size_bytes - a.size_bytes);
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
          <CollectorTable className="disk-table" columns={['Disk folder', 'Size', 'Disk share', 'Disk modified', 'Disk files']}>
            {orderDiskChildren(data.children).map(folder => <tr key={folder.path}>
              <td>{drillable(folder)
                ? <button type="button" className="disk-folder web-link" title={folder.name} onClick={() => setPath(folder.path)}>
                  <Folder size={15} aria-hidden="true" /><span className="disk-folder-name">{folder.name}</span>
                  <ChevronRight className="disk-folder-chevron" size={13} aria-hidden="true" />
                </button>
                : <span className="disk-folder" title={folder.name}>
                  <Folder size={15} aria-hidden="true" /><span className="disk-folder-name">{folder.name}</span>
                </span>}</td>
              <td><span className="disk-size">{bytes(folder.size_bytes, tag)}
                {folder.access !== 'ok' && <DiskAccess access={folder.access} />}</span></td>
              <td>{share(folder.size_bytes)}</td>
              <td>{folder.modified_at_ms === null ? '—' : clock(folder.modified_at_ms)}</td>
              <td>{n(folder.files)}</td>
            </tr>)}
            {filesTile && <tr key={FILES_TILE_PATH} data-kind="files">
              <td><span className="disk-folder" title={filesTile.name}>
                <File size={15} aria-hidden="true" /><span className="disk-folder-name">{filesTile.name}</span>
              </span></td>
              <td><span className="disk-size">{bytes(filesTile.size_bytes, tag)}</span></td>
              <td>{share(filesTile.size_bytes)}</td>
              <td>—</td>
              <td>{remainder.files > 0 ? n(remainder.files) : '—'}</td>
            </tr>}
          </CollectorTable>
        </>}
      </>)}
  </div>;
}

/** Displays Docker summaries, project containers and storage inventory from the collector. */
export function DockerPanel({ fixture }: { fixture: boolean }) {
  const { label, tag, clock } = useWebText();
  const [retry, setRetry] = useState(0);
  const [unused, setUnused] = useState(false);
  const read = useRead('docker:' + retry + ':' + fixture, signal => fixture
    ? Promise.resolve(decodeDocker(dockerFixture)) : systemRequest('docker', decodeDocker, signal));
  const data = read.value;
  if (!data && !read.error) return <div className="web-panel-body"><Loading shape="tiles" /><Loading /></div>;
  if (!data?.available) return <EmptyState title={denied(data?.error ?? read.error) ? 'System access denied' : 'Docker unavailable'}
    description={data?.error === 'socket_missing' ? 'Docker socket missing' : data?.error === 'timeout' ? 'Docker timeout' : 'Docker unavailable description'} action={<Button variant="outline" onClick={() => setRetry(value => value + 1)}>{label('Retry')}</Button>} />;
  const { totals, projects, images, volumes } = data;
  const shownImages = unused ? images.filter(image => image.containers === 0) : images;
  const tiles = [
    ['Docker containers', totals.containers_running + ' / ' + totals.containers_stopped],
    ['System memory', bytes(totals.memory_bytes, tag)], ['Docker images', bytes(totals.images_bytes, tag)],
    ['Docker volumes', bytes(totals.volumes_bytes, tag)], ['Docker build cache', bytes(totals.build_cache_bytes, tag)],
  ];
  return <div className="system-collector">
    {read.error && <p className="web-warning" role="status">{label(read.error)}</p>}
    <div className="web-metrics">{tiles.map(([name, value]) => <div className="web-metric" key={name}>
      <span>{label(name)}</span><strong>{value}</strong>
      {name === 'Docker images' && <span>{label('Docker reclaimable')} · <span className="nowrap">{bytes(totals.images_reclaimable_bytes, tag)}</span></span>}
    </div>)}</div>
    <Tabs defaultValue="projects" className="docker-tabs">
      <TabsList aria-label="Docker" className="collector-tabs">
        <TabsTrigger value="projects">{label('Docker projects')} · {projects.length}</TabsTrigger>
        <TabsTrigger value="images">{label('Docker images')} · {images.length}</TabsTrigger>
        <TabsTrigger value="volumes">{label('Docker volumes')} · {volumes.length}</TabsTrigger>
      </TabsList>
      <TabsContent tabIndex={undefined} value="projects">{projects.length === 0 ? <EmptyState title="Docker no containers" /> : projects.map(project =>
        <details key={JSON.stringify([project.compose, project.name])} className="docker-project">
          <summary><strong>{project.name ?? label('Docker no compose')}</strong>
            <span data-running={project.state === 'running'}>{label(project.state)}</span>
            <span>CPU {project.cpu_percent === null ? '—' : project.cpu_percent + '%'}</span>
            <span>RAM {bytes(project.memory_bytes, tag)}</span><span>{label('Docker volumes')} {bytes(project.volumes_bytes, tag)}</span>
          </summary>
          {project.containers.length === 0 ? <EmptyState title="Docker no containers" /> :
            <CollectorTable columns={['Docker container', 'Docker image', 'Status', 'CPU', 'System memory']}>
              {project.containers.map(item => <tr key={item.name}><td>{item.name}</td><td>{item.image}</td>
                <td>{item.status}{item.health && ' · ' + item.health}</td><td>{item.cpu_percent === null ? '—' : item.cpu_percent + '%'}</td>
                <td>{bytes(item.memory_bytes, tag)}{item.memory_limit_bytes !== null && ' / ' + bytes(item.memory_limit_bytes, tag)}</td></tr>)}
            </CollectorTable>}
        </details>)}</TabsContent>
      <TabsContent tabIndex={undefined} value="images">
        <Button type="button" size="sm" variant={unused ? 'default' : 'outline'} aria-pressed={unused} onClick={() => setUnused(value => !value)}>{label('Docker unused only')}</Button>
        {shownImages.length === 0 ? <EmptyState title="Docker no images" action={unused &&
          <Button variant="outline" onClick={() => setUnused(false)}>{label('Reset filters')}</Button>} /> :
          <CollectorTable columns={['Docker image', 'Size', 'Docker created', 'Docker containers']}>
            {shownImages.map(item => <tr key={item.id + ':' + item.reference} data-unused={item.containers === 0}>
              <td>{item.reference}</td><td>{bytes(item.size_bytes, tag)}</td>
              <td>{item.created_at_ms === null ? '—' : clock(item.created_at_ms)}</td><td>{item.containers || label('Docker unused')}</td>
            </tr>)}
          </CollectorTable>}
      </TabsContent>
      <TabsContent tabIndex={undefined} value="volumes">{volumes.length === 0 ? <EmptyState title="Docker no volumes" /> :
        <CollectorTable columns={['Docker volume', 'Project', 'Size', 'Docker containers']}>
          {volumes.map(item => <tr key={item.name}><td>{item.name}</td><td>{item.project ?? '—'}</td>
            <td>{bytes(item.size_bytes, tag)}</td><td>{item.containers.join(', ') || '—'}</td></tr>)}
        </CollectorTable>}
      </TabsContent>
    </Tabs>
  </div>;
}
