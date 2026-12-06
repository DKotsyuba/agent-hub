/** Pure view logic of the Docker tab: image filters with their totals and the sortable columns of every Docker table. */
import type { DockerActionRequest, DockerSnapshot } from './system-data';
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

/** One build cache entry. */
export type DockerBuildEntry = Inventory['build_cache']['entries'][number];
/** The inventory's byte totals. */
export type DockerTotals = Inventory['totals'];
/** The build cache section. */
export type DockerBuildCache = Inventory['build_cache'];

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

/** Row counts per chip, with the byte sizes Docker itself reports: all, reclaimable (unused) and the difference (used). */
export function imageChips(images: readonly Pick<DockerImage, 'id' | 'size_bytes' | 'containers'>[], totals: Pick<DockerTotals, 'images_bytes' | 'images_reclaimable_bytes'>): Record<ImageFilter, { count: number; bytes: number }> {
  const rows = imageFilterSummary(images);
  return {
    all: { count: rows.all.count, bytes: totals.images_bytes },
    unused: { count: rows.unused.count, bytes: totals.images_reclaimable_bytes },
    used: { count: rows.used.count, bytes: Math.max(0, totals.images_bytes - totals.images_reclaimable_bytes) },
  };
}

/** Sortable columns and their first direction: names read ascending, measurements start with the largest. */
export const PROJECT_SORT = { keys: ['name', 'state', 'cpu', 'memory', 'volumes'], first: { cpu: 'desc', memory: 'desc', volumes: 'desc' }, fallback: { key: 'memory', dir: 'desc' } } as const;
export const CONTAINER_SORT = { keys: ['name', 'image', 'cpu', 'memory'], first: { cpu: 'desc', memory: 'desc' }, fallback: { key: 'memory', dir: 'desc' } } as const;
export const IMAGE_SORT = { keys: ['reference', 'size', 'created', 'containers'], first: { size: 'desc', created: 'desc', containers: 'desc' }, fallback: { key: 'size', dir: 'desc' } } as const;
export const BUILD_SORT = { keys: ['description', 'type', 'size', 'last_used', 'in_use'], first: { size: 'desc', last_used: 'desc', in_use: 'desc' }, fallback: { key: 'size', dir: 'desc' } } as const;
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
export const buildAccessors: Record<(typeof BUILD_SORT.keys)[number], (row: DockerBuildEntry) => SortValue> = {
  description: row => row.description, type: row => row.type, size: row => row.size_bytes, last_used: row => row.last_used_at_ms, in_use: row => Number(row.in_use),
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

/** Container states in which the engine treats the container as live: it must be stopped before removal. */
export function isLive(state: string) {
  return state === 'running' || state === 'restarting' || state === 'paused';
}

/** One action a row offers: what to send, the name shown to the user, and the text template keys derive from kind and op. */
export type DockerAction = DockerActionRequest & { name: string };

/** Catalog key of the reason a button is disabled; `names` fill the `{names}` placeholder. */
export type DisabledReason = 'Docker reason live' | 'Docker reason in use' | 'Docker reason running' | 'Docker reason stopped' | 'Docker reason all running'
  | 'Docker reason none running' | 'Docker reason no compose' | 'Docker reason no containers' | 'Docker reason nothing to prune';
/** A button is either usable or disabled with an explanation shown in its tooltip. */
export type Availability = { enabled: true } | { enabled: false; reason: DisabledReason; names: readonly string[] };

const ok: Availability = { enabled: true };
const no = (reason: DisabledReason, names: readonly string[] = []): Availability => ({ enabled: false, reason, names });

/** Start needs a container that is not live, stop needs a live one, remove needs a container that is not live. */
export function containerAvailability(container: Pick<DockerContainer, 'state'>, op: 'start' | 'stop' | 'restart' | 'remove'): Availability {
  const live = isLive(container.state);
  if (op === 'start') return live ? no('Docker reason running') : ok;
  if (op === 'stop') return live ? ok : no('Docker reason stopped');
  if (op === 'remove') return live ? no('Docker reason live') : ok;
  return ok;
}

/** A project acts on every container of its Compose label; the group without Compose has no label to act on. */
export function projectAvailability(project: Pick<DockerProject, 'name' | 'compose' | 'containers'>, op: 'start' | 'stop' | 'restart'): Availability {
  if (!project.compose || !project.name) return no('Docker reason no compose');
  if (project.containers.length === 0) return no('Docker reason no containers');
  if (op === 'start') return project.containers.every(container => isLive(container.state)) ? no('Docker reason all running') : ok;
  if (op === 'stop') return project.containers.some(container => isLive(container.state)) ? ok : no('Docker reason none running');
  return ok;
}

/** An image any container (running or stopped) references cannot be removed. */
export function imageAvailability(image: Pick<DockerImage, 'containers' | 'in_use_by'>): Availability {
  return image.in_use_by.length > 0 || image.containers > 0 ? no('Docker reason in use', image.in_use_by) : ok;
}

/** A volume any container (running or stopped) mounts cannot be removed. */
export function volumeAvailability(volume: Pick<DockerVolume, 'containers'>): Availability {
  return volume.containers.length > 0 ? no('Docker reason in use', volume.containers) : ok;
}

/** Pruning needs something Docker would reclaim. */
export function buildCacheAvailability(cache: Pick<DockerBuildCache, 'reclaimable_bytes'>): Availability {
  return cache.reclaimable_bytes > 0 ? ok : no('Docker reason nothing to prune');
}

/** The action a container button sends. */
export function containerAction(container: Pick<DockerContainer, 'id' | 'name'>, op: 'start' | 'stop' | 'restart' | 'remove'): DockerAction {
  return { kind: 'container', op, id: container.id, name: container.name };
}

/** The action a project button sends: the Compose project label stands for all its containers. */
export function projectAction(project: Pick<DockerProject, 'name'>, op: 'start' | 'stop' | 'restart'): DockerAction {
  return { kind: 'project', op, id: project.name ?? '', name: project.name ?? '' };
}

/**
 * The action an image row sends. An id with several tags loses only the tag of this row (the server untags it);
 * an image with one tag, or none, is removed by id.
 */
export function imageAction(image: Pick<DockerImage, 'id' | 'reference' | 'tags'>): DockerAction {
  const action: DockerAction = { kind: 'image', op: 'remove', id: image.id, name: image.reference };
  return image.tags.length > 1 && image.tags.includes(image.reference) ? { ...action, tag: image.reference } : action;
}

/** The action a volume row sends. */
export function volumeAction(volume: Pick<DockerVolume, 'name'>): DockerAction {
  return { kind: 'volume', op: 'remove', id: volume.name, name: volume.name };
}

/** Pruning the cache always uses the wildcard id. */
export function buildCachePrune(): DockerAction {
  return { kind: 'build_cache', op: 'prune', id: '*', name: '' };
}

/** Starting is harmless and runs at once; everything else asks first. */
export function needsConfirmation(action: Pick<DockerAction, 'op'>) {
  return action.op !== 'start';
}

/** Data loss (volume) and outage (project stop) ask for the exact name; every other confirmation is a plain click. */
export function typedNameRequired(action: Pick<DockerAction, 'kind' | 'op' | 'name'>): string | null {
  return (action.kind === 'volume' && action.op === 'remove') || (action.kind === 'project' && action.op === 'stop') ? action.name : null;
}

/** The destructive button is enabled only by the exact name: no trimming, no case folding. */
export function typedNameMatches(typed: string, required: string | null) {
  return required === null || (required !== '' && typed === required);
}

/** Identity of the target for pending state: one action at a time per kind and id. */
export function actionKey(action: Pick<DockerAction, 'kind' | 'id'>) {
  return action.kind + ':' + action.id;
}

/** Catalog key that explains a refusal; unknown codes fall back to a generic text. */
export function refusalKey(error: string): string {
  return ['in_use', 'multiple_tags', 'state_changed', 'not_found', 'busy', 'engine_conflict', 'invalid_request', 'forbidden', 'source_unavailable', 'unavailable']
    .includes(error) ? 'Docker refusal ' + error : 'Docker refusal unknown';
}

/** Per-container outcome of a project action: members that finished, and the ones that did not with their reason. */
export function projectOutcome(results: readonly { target: string; outcome: string }[], nameOf: (target: string) => string) {
  const failed = results.filter(result => result.outcome !== 'done').map(result => ({ name: nameOf(result.target), outcome: result.outcome }));
  return { total: results.length, done: results.length - failed.length, failed };
}
