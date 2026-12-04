/** Source inventories shared by the existing shell and its visible content area. */
import { useEffect, useState } from 'react';
import { connections } from './native';
import { useInventory } from './hooks';
import { object, repositoryLabels, runPage } from './protocol';
import type { Inventory } from './hooks';
import type { RunAgent } from './protocol';

/** One configured repository path; Agent Worktree is archived, so no working-copy identity is confirmed. */
export interface LiveRepository {
  /** The configured absolute path, used as the stable scope and detail key. */
  id: string;
  /** Known working directory passed to Agent Tasks and Agent IDE reads. */
  path: string;
  /** Display label derived from the path. */
  label: string;
}

/** The shell consumes real identities/counts without importing fixture view models. */
export interface LiveIndex {
  /** Explicitly loaded Run inventory coverage. */
  run: Inventory<RunAgent>;
  /** Credential-safe native configuration diagnostics, or null while unavailable/loading. */
  connections: Record<string, unknown> | null;
  /** Repository paths configured in Hub; paths are not verified repository identities. */
  repositories: LiveRepository[];
}

/** Joins a working directory to the deepest configured repository at a path boundary; null when none contains it. */
export function repositoryOf(workdir: string | null | undefined, repositories: readonly LiveRepository[]): LiveRepository | null {
  if (!workdir) return null;
  return repositories
    .filter(repository => workdir === repository.path || workdir.startsWith(repository.path.replace(/\/+$/, '') + '/'))
    .sort((a, b) => b.path.length - a.path.length)[0] ?? null;
}

/** Subscribes only to inventories needed by the visible section; hidden documents close native watches. */
export function useLiveIndex(section: string, refresh: number, enabled: boolean, selected: { kind: string } | null = null, tab = ''): LiveIndex {
  const run = useInventory({ resource: 'run.agents', params: { limit: 200, offset: 0 } }, runPage, offset => ({ offset }), agent => 'run:' + agent.id, refresh, enabled && (section === 'overview' || section === 'agents' || (section === 'projects' && selected !== null) || (section === 'pools' && selected !== null && (tab === 'members' || tab === ''))));
  const [diagnostics, setDiagnostics] = useState<Record<string, unknown> | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    void connections().then(value => { if (!current) return; try { const row = object(value); if (row.schema_version !== 1 || !['configured', 'invalid'].includes(String(row.state))) throw new Error('connections_schema'); setDiagnostics(row); } catch { setDiagnostics({ schema_version: 1, state: 'invalid', error: { code: 'connections_schema' } }); } });
    return () => { current = false; };
  }, [enabled, refresh]);
  const configured = Array.isArray(diagnostics?.repositories) ? diagnostics.repositories.filter((value): value is string => typeof value === 'string' && value.startsWith('/')) : [];
  const labels = repositoryLabels(configured);
  const repositories = configured.map(path => ({ id: path, path, label: labels.get(path) ?? path }));
  return { run, connections: diagnostics, repositories };
}
