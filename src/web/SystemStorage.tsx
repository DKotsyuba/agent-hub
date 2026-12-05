/** Disk tree and Docker inventory panels for the System monitor. */
import { Loading } from './loading';
import { useRef, useState, type ReactNode } from 'react';
import { ChevronRight, Folder, HardDrive, Info, LockKeyhole } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '../components/ui/tooltip';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { decodeDiskTree, decodeDocker, decodeScan, systemRequest, type DiskTree } from './system-data';
import { dockerFixture, fixtureDiskTree } from './system-fixture';
import { useRead } from './data';
import { EmptyState } from './empty';
import { useWebText } from './ui';

/** Formats decimal byte counts, keeping an unknown observation distinct from zero. */
function bytes(value: number | null, locale: string) {
  if (value === null) return '—';
  return new Intl.NumberFormat(locale, {
    style: 'unit', unit: value >= 1e9 ? 'gigabyte' : value >= 1e6 ? 'megabyte' : value >= 1e3 ? 'kilobyte' : 'byte',
    maximumFractionDigits: 2,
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

/** Splits descending directory allocations at the mockup's 58% threshold. */
export function diskMapRows(sizes: readonly number[]) {
  const total = sizes.reduce((sum, size) => sum + size, 0);
  let first = 0;
  let split = 0;
  while (split < sizes.length && first < total * .58) first += sizes[split++];
  return [{ start: 0, end: split, sum: first }, { start: split, end: sizes.length, sum: total - first }]
    .filter(row => row.start < row.end);
}

/** Renders the two proportional strips, including the uncounted allocation as a noninteractive tile. */
function DiskMap({ folders, uncounted, open }: { folders: DiskTree['children']; uncounted: number; open: (path: string) => void }) {
  const { tag, label } = useWebText();
  const directories = [...folders].sort((a, b) => b.size_bytes - a.size_bytes).filter(item => item.size_bytes > 0);
  const tiles = directories.map(folder => ({ folder, size: folder.size_bytes }));
  const items = uncounted > 0 ? [...tiles, { folder: null, size: uncounted }] : tiles;
  const rows = diskMapRows(items.map(item => item.size));
  return rows.length > 0 && <div className="disk-map" style={{ gridTemplateRows: rows.map(row => `minmax(0, ${row.sum}fr)`).join(' ') }}>
    {rows.map(row => {
      const strip = items.slice(row.start, row.end);
      return <div key={row.start} className="disk-map-strip" style={{ gridTemplateColumns: strip.map(item => `minmax(0, ${item.size}fr)`).join(' ') }}>
        {strip.map(({ folder, size }, index) => {
          const mix = Math.max(10, 88 - (row.start + index) * 11);
          const title = folder?.name ?? label('Disk uncounted');
          const amount = bytes(size, tag);
          const style = folder ? {
            background: `color-mix(in oklch, var(--primary) ${mix}%, var(--background))`,
            color: mix > 55 ? 'var(--primary-foreground)' : 'var(--foreground)',
          } : undefined;
          const content = <div className="disk-map-label">{folder
            ? <><strong>{title}</strong><span>{amount}</span></>
            : <span>{title} · {amount}</span>}</div>;
          return folder?.has_children && folder.access !== 'denied'
            ? <button type="button" key={folder.path} style={style} title={title + ' · ' + amount} onClick={() => open(folder.path)}>{content}</button>
            : <div key={folder?.path ?? 'uncounted'} className={folder ? undefined : 'disk-map-uncounted'} style={style}
              title={title + ' · ' + amount}>{content}</div>;
        })}
      </div>;
    })}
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
  const crumbs = path.split('/').filter(Boolean);
  const uncounted = data?.path === data?.mount && data ? Math.max(0, data.used_bytes - data.size_bytes) : 0;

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
        <DiskMap folders={data.children} uncounted={uncounted} open={setPath} />
        {data.children.length === 0 ? <EmptyState title="Disk empty" /> : <>
          <CollectorTable className="disk-table" columns={['Disk folder', 'Size', 'Disk share', 'Disk modified', 'Disk files']}>
            {data.children.map(folder => <tr key={folder.path}>
              <td>{folder.has_children && folder.access !== 'denied'
                ? <button type="button" className="disk-folder web-link" title={folder.name} onClick={() => setPath(folder.path)}>
                  <Folder size={15} aria-hidden="true" /><span className="disk-folder-name">{folder.name}</span>
                </button>
                : <span className="disk-folder-name" title={folder.name}>{folder.name}</span>}</td>
              <td><span className="disk-size">{bytes(folder.size_bytes, tag)}
                {folder.access !== 'ok' && <DiskAccess access={folder.access} />}</span></td>
              <td>{data.size_bytes > 0 ? new Intl.NumberFormat(tag, { style: 'percent', maximumFractionDigits: 1 }).format(folder.size_bytes / data.size_bytes) : '—'}</td>
              <td>{folder.modified_at_ms === null ? '—' : clock(folder.modified_at_ms)}</td>
              <td>{n(folder.files)}</td>
            </tr>)}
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
      {name === 'Docker images' && <span>{label('Docker reclaimable')} · {bytes(totals.images_reclaimable_bytes, tag)}</span>}
    </div>)}</div>
    <Tabs defaultValue="projects" className="docker-tabs">
      <TabsList aria-label="Docker" className="collector-tabs">
        <TabsTrigger value="projects">{label('Docker projects')} · {projects.length}</TabsTrigger>
        <TabsTrigger value="images">{label('Docker images')} · {images.length}</TabsTrigger>
        <TabsTrigger value="volumes">{label('Docker volumes')} · {volumes.length}</TabsTrigger>
      </TabsList>
      <TabsContent value="projects">{projects.length === 0 ? <EmptyState title="Docker no containers" /> : projects.map(project =>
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
      <TabsContent value="images">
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
      <TabsContent value="volumes">{volumes.length === 0 ? <EmptyState title="Docker no volumes" /> :
        <CollectorTable columns={['Docker volume', 'Project', 'Size', 'Docker containers']}>
          {volumes.map(item => <tr key={item.name}><td>{item.name}</td><td>{item.project ?? '—'}</td>
            <td>{bytes(item.size_bytes, tag)}</td><td>{item.containers.join(', ') || '—'}</td></tr>)}
        </CollectorTable>}
      </TabsContent>
    </Tabs>
  </div>;
}
