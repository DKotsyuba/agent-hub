/** Pure view logic of the Docker tab: image filters with their totals and the sortable columns of every Docker table. */
import type { DockerSnapshot } from './system-data';
import type { SortState, SortValue } from './sort';

type Inventory = Extract<DockerSnapshot, { available: true }>;
/** One Compose project (or the group of containers without one). */
export type DockerProject = Inventory['projects'][number];
/** One container of a project. */
export type DockerContainer = DockerProject['containers'][number];
/** One image reference. */
export type DockerImage = Inventory['images'][number];
/** One named volume. */
export type DockerVolume = Inventory['volumes'][number];

/** Image filters in chip order. */
export const IMAGE_FILTERS = ['all', 'used', 'unused'] as const;
export type ImageFilter = (typeof IMAGE_FILTERS)[number];

/** The images a filter keeps; "used" means at least one container runs from the image. */
export function filterImages<T extends { containers: number }>(images: readonly T[], filter: ImageFilter): T[] {
  return images.filter(image => filter === 'all' || (filter === 'used') === (image.containers > 0));
}

/** Rows and disk size behind each filter chip. Tags of one image id share its bytes, so each id counts once. */
export function imageFilterSummary(images: readonly Pick<DockerImage, 'id' | 'size_bytes' | 'containers'>[]): Record<ImageFilter, { count: number; bytes: number }> {
  const summary = {} as Record<ImageFilter, { count: number; bytes: number }>;
  for (const filter of IMAGE_FILTERS) {
    const kept = filterImages(images, filter);
    const sizes = new Map(kept.map(image => [image.id, image.size_bytes]));
    summary[filter] = { count: kept.length, bytes: [...sizes.values()].reduce((sum, size) => sum + size, 0) };
  }
  return summary;
}

/** Sortable columns and their first direction: names read ascending, measurements start with the largest. */
export const PROJECT_SORT = { keys: ['name', 'state', 'cpu', 'memory', 'volumes'], first: { cpu: 'desc', memory: 'desc', volumes: 'desc' }, fallback: { key: 'memory', dir: 'desc' } } as const;
export const CONTAINER_SORT = { keys: ['name', 'image', 'cpu', 'memory'], first: { cpu: 'desc', memory: 'desc' }, fallback: { key: 'memory', dir: 'desc' } } as const;
export const IMAGE_SORT = { keys: ['reference', 'size', 'created', 'containers'], first: { size: 'desc', created: 'desc', containers: 'desc' }, fallback: { key: 'size', dir: 'desc' } } as const;
export const VOLUME_SORT = { keys: ['name', 'project', 'size'], first: { size: 'desc' }, fallback: { key: 'size', dir: 'desc' } } as const;

/** Value of each project column; a project without Compose has no name to sort by. */
export const projectAccessors: Record<(typeof PROJECT_SORT.keys)[number], (row: DockerProject) => SortValue> = {
  name: row => row.name, state: row => row.state, cpu: row => row.cpu_percent, memory: row => row.memory_bytes, volumes: row => row.volumes_bytes,
};
export const containerAccessors: Record<(typeof CONTAINER_SORT.keys)[number], (row: DockerContainer) => SortValue> = {
  name: row => row.name, image: row => row.image, cpu: row => row.cpu_percent, memory: row => row.memory_bytes,
};
export const imageAccessors: Record<(typeof IMAGE_SORT.keys)[number], (row: DockerImage) => SortValue> = {
  reference: row => row.reference, size: row => row.size_bytes, created: row => row.created_at_ms, containers: row => row.containers,
};
export const volumeAccessors: Record<(typeof VOLUME_SORT.keys)[number], (row: DockerVolume) => SortValue> = {
  name: row => row.name, project: row => row.project, size: row => row.size_bytes,
};

/** Share of the largest value, for the thin bars; unknown or empty is no bar. */
export function barShare(value: number | null, largest: number): number {
  return value === null || largest <= 0 ? 0 : Math.max(0, Math.min(1, value / largest));
}

/** Sort state typing helper shared by the tables. */
export type TableSort<T extends { keys: readonly string[] }> = SortState<T['keys'][number]>;
