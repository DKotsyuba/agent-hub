/** The Docker tab's tables: Compose projects with expandable containers, images with usage filters, and volumes. */
import { Fragment, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Button } from '../components/ui/button';
import { TableCell, TableHead, TableHeader, TableRow, Table, TableBody } from '../components/ui/table';
import { EmptyState } from './empty';
import {
  barShare, containerAccessors, CONTAINER_SORT, filterImages, IMAGE_FILTERS, IMAGE_SORT, imageAccessors, imageFilterSummary, PROJECT_SORT, projectAccessors,
  VOLUME_SORT, volumeAccessors, type DockerContainer, type DockerImage, type DockerProject, type DockerVolume, type ImageFilter,
} from './docker-view';
import { bytes, formatCpu } from './format';
import { sortRows, usePersistedSort } from './sort';
import { CollectorTable, SizeBar, SortHead, type TableColumn } from './tables';
import { useWebText } from './ui';

/** Containers of one project in a nested table that follows the shared container sort. */
function ContainerTable({ containers, sort, onSort }: {
  containers: readonly DockerContainer[]; sort: ReturnType<typeof usePersistedSort<(typeof CONTAINER_SORT.keys)[number]>>[0];
  onSort: (key: (typeof CONTAINER_SORT.keys)[number]) => void;
}) {
  const { label, tag } = useWebText();
  const columns: TableColumn<(typeof CONTAINER_SORT.keys)[number] | 'status' | 'health'>[] = [
    { key: 'name', label: 'Docker container', sortable: true }, { key: 'image', label: 'Docker image', sortable: true },
    { key: 'status', label: 'Docker status' }, { key: 'health', label: 'Docker health' },
    { key: 'cpu', label: 'CPU column', numeric: true, sortable: true }, { key: 'memory', label: 'Docker memory limit', numeric: true, sortable: true },
  ];
  if (containers.length === 0) return <EmptyState title="Docker no containers" />;
  return <Table className="docker-containers" aria-label={label('Docker containers')}>
    <TableHeader><TableRow>{columns.map(column => column.sortable
      ? <SortHead key={column.key} column={column as TableColumn<(typeof CONTAINER_SORT.keys)[number]>} state={sort} onSort={onSort} />
      : <TableHead key={column.key} scope="col">{label(column.label)}</TableHead>)}</TableRow></TableHeader>
    <TableBody>{sortRows(containers, sort, containerAccessors, tag).map(item => <TableRow key={item.name}>
      <TableCell className="docker-mono">{item.name}</TableCell>
      <TableCell className="docker-mono docker-image" title={item.image}><span>{item.image}</span></TableCell>
      <TableCell className="text-muted-foreground">{item.status}</TableCell>
      <TableCell className="text-muted-foreground">{item.health ?? '—'}</TableCell>
      <TableCell className="docker-num">{formatCpu(item.cpu_percent, tag)}</TableCell>
      <TableCell className="docker-num">{bytes(item.memory_bytes, tag)}{item.memory_limit_bytes !== null && <span className="text-muted-foreground"> / {bytes(item.memory_limit_bytes, tag)}</span>}</TableCell>
    </TableRow>)}</TableBody>
  </Table>;
}

/** Compose projects as aligned columns; a row expands into its containers. */
export function ProjectsTable({ projects }: { projects: readonly DockerProject[] }) {
  const { label, tag } = useWebText();
  const [sort, onSort] = usePersistedSort('docker-projects', PROJECT_SORT.fallback, PROJECT_SORT.keys, PROJECT_SORT.first);
  const [containerSort, onContainerSort] = usePersistedSort('docker-containers', CONTAINER_SORT.fallback, CONTAINER_SORT.keys, CONTAINER_SORT.first);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const plural = new Intl.PluralRules(tag);
  if (projects.length === 0) return <EmptyState title="Docker no containers" />;
  const largest = Math.max(0, ...projects.map(project => project.memory_bytes ?? 0));
  const columns: TableColumn<(typeof PROJECT_SORT.keys)[number]>[] = [
    { key: 'name', label: 'Docker project', sortable: true }, { key: 'state', label: 'Docker state', sortable: true },
    { key: 'cpu', label: 'CPU column', numeric: true, sortable: true }, { key: 'memory', label: 'System memory', sortable: true, className: 'docker-memory-head' },
    { key: 'volumes', label: 'Docker volumes', numeric: true, sortable: true },
  ];
  const keyOf = (project: DockerProject) => JSON.stringify([project.compose, project.name]);
  const toggle = (key: string) => setOpen(current => { const next = new Set(current); if (!next.delete(key)) next.add(key); return next; });
  return <div className="collector-table"><Table className="docker-projects" aria-label={label('Docker projects')}>
    <TableHeader><TableRow>
      <TableHead className="docker-chevron-cell"><span className="sr-only">{label('Docker expand')}</span></TableHead>
      {columns.map(column => <SortHead key={column.key} column={column} state={sort} onSort={onSort} />)}
    </TableRow></TableHeader>
    <TableBody>{sortRows(projects, sort, projectAccessors, tag).map(project => {
      const key = keyOf(project), expanded = open.has(key);
      const name = project.name ?? label('Docker no compose');
      return <Fragment key={key}>
        <TableRow className="docker-project-row" data-expanded={expanded || undefined}
          onClick={event => { if (!(event.target as Element).closest('button')) toggle(key); }}>
          <TableCell className="docker-chevron-cell">
            <Button type="button" variant="ghost" size="icon-sm" aria-expanded={expanded} aria-label={label(expanded ? 'Docker collapse' : 'Docker expand') + ' · ' + name}
              onClick={() => toggle(key)}><ChevronRight className="docker-chevron" aria-hidden="true" /></Button>
          </TableCell>
          <TableCell><span className="docker-project-name"><strong>{name}</strong>
            <small>{label('Docker containers count ' + plural.select(project.containers.length)).replace('{count}', String(project.containers.length))}</small></span></TableCell>
          <TableCell><span className="docker-state" data-running={project.state === 'running' || undefined}><i aria-hidden="true" />{label(project.state)}</span></TableCell>
          <TableCell className="docker-num">{formatCpu(project.cpu_percent, tag)}</TableCell>
          <TableCell><span className="docker-memory"><SizeBar share={barShare(project.memory_bytes, largest)} />
            <span className="docker-num">{bytes(project.memory_bytes, tag)}</span></span></TableCell>
          <TableCell className="docker-num text-muted-foreground">{bytes(project.volumes_bytes, tag)}</TableCell>
        </TableRow>
        {expanded && <TableRow className="docker-sub-row"><TableCell colSpan={6} className="docker-sub">
          <ContainerTable containers={project.containers} sort={containerSort} onSort={onContainerSort} />
        </TableCell></TableRow>}
      </Fragment>;
    })}</TableBody>
  </Table></div>;
}

/** Image rows behind filter chips that show how many images and how many bytes each filter holds. */
export function ImagesTable({ images }: { images: readonly DockerImage[] }) {
  const { label, tag, clock } = useWebText();
  const [filter, setFilter] = useState<ImageFilter>('all');
  const [sort, onSort] = usePersistedSort('docker-images', IMAGE_SORT.fallback, IMAGE_SORT.keys, IMAGE_SORT.first);
  const summary = imageFilterSummary(images);
  const rows = sortRows(filterImages(images, filter), sort, imageAccessors, tag);
  const columns: TableColumn<(typeof IMAGE_SORT.keys)[number]>[] = [
    { key: 'reference', label: 'Docker image', sortable: true }, { key: 'size', label: 'Size', numeric: true, sortable: true },
    { key: 'created', label: 'Docker created', sortable: true }, { key: 'containers', label: 'Docker containers', sortable: true },
  ];
  return <>
    <div className="docker-filters" role="group" aria-label={label('Docker image filter')}>
      {IMAGE_FILTERS.map(value => <Button key={value} type="button" size="sm" variant={filter === value ? 'default' : 'outline'} aria-pressed={filter === value}
        onClick={() => setFilter(value)}>{label('Docker filter ' + value)}
        <span className="docker-filter-count">{summary[value].count} · {bytes(summary[value].bytes, tag)}</span></Button>)}
    </div>
    {rows.length === 0 ? <EmptyState title="Docker no images" action={filter !== 'all' && <Button variant="outline" onClick={() => setFilter('all')}>{label('Reset filters')}</Button>} />
      : <CollectorTable columns={columns} sort={sort} onSort={onSort}>
        {rows.map(item => <TableRow key={item.id + ':' + item.reference} data-unused={item.containers === 0}>
          <TableCell className="docker-mono">{item.reference}</TableCell>
          <TableCell className="docker-num">{bytes(item.size_bytes, tag)}</TableCell>
          <TableCell className="text-muted-foreground">{item.created_at_ms === null ? '—' : clock(item.created_at_ms)}</TableCell>
          <TableCell className={item.containers === 0 ? 'text-muted-foreground' : undefined}>{item.containers || label('Docker unused')}</TableCell>
        </TableRow>)}
      </CollectorTable>}
  </>;
}

/** Volumes with a thin bar relative to the largest one. */
export function VolumesTable({ volumes }: { volumes: readonly DockerVolume[] }) {
  const { label, tag } = useWebText();
  const [sort, onSort] = usePersistedSort('docker-volumes', VOLUME_SORT.fallback, VOLUME_SORT.keys, VOLUME_SORT.first);
  if (volumes.length === 0) return <EmptyState title="Docker no volumes" />;
  const largest = Math.max(0, ...volumes.map(volume => volume.size_bytes ?? 0));
  const columns: TableColumn<(typeof VOLUME_SORT.keys)[number] | 'containers'>[] = [
    { key: 'name', label: 'Docker volume', sortable: true }, { key: 'project', label: 'Project', sortable: true },
    { key: 'size', label: 'Size', sortable: true, className: 'docker-memory-head' }, { key: 'containers', label: 'Docker containers' },
  ];
  return <CollectorTable columns={columns} sort={sort} onSort={onSort}>
    {sortRows(volumes, sort, volumeAccessors, tag).map(item => <TableRow key={item.name}>
      <TableCell className="docker-mono">{item.name}</TableCell>
      <TableCell className="text-muted-foreground">{item.project ?? '—'}</TableCell>
      <TableCell><span className="docker-memory"><SizeBar share={barShare(item.size_bytes, largest)} /><span className="docker-num">{bytes(item.size_bytes, tag)}</span></span></TableCell>
      <TableCell className="text-muted-foreground">{item.containers.join(', ') || '—'}</TableCell>
    </TableRow>)}
  </CollectorTable>;
}
