/** Deterministic System tab data for explicit fixture mode and render tests. */
import type { ApiRequest, Observation, SystemProcess, SystemSnapshot } from '../../domain/src/index.ts';
import type { FixtureScenario } from './catalog.ts';
import { attributeAgents, processName, selectProcesses } from '../../view-model/src/index.ts';

/** The fixture request shape. */
type Query = Extract<NonNullable<ApiRequest>, { route: 'system' }>;

/** The fixture server's own user. */
const OWN_UID = 1000;
const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

/** Raw rows: pid, ppid, uid, user, comm, command, state, threads, MiB, cpu %, cpu seconds, age seconds. */
const RAW: [number, number, number, string, string, string | null, SystemProcess['state'], number, number, number, number, number][] = [
  [1, 0, 0, 'root', 'systemd', '/sbin/init splash', 'sleeping', 1, 14, 0, 812, 864_000],
  [2, 0, 0, 'root', 'kthreadd', null, 'sleeping', 1, 0, 0, 3, 864_000],
  [311, 2, 0, 'root', 'kworker/3:2-events', null, 'idle', 1, 0, 0.4, 41, 864_000],
  [804, 1, 0, 'root', 'sshd', 'sshd: /usr/sbin/sshd -D [listener] 0 of 10-100 startups', 'sleeping', 1, 9, 0, 12, 864_000],
  [1210, 1, 113, 'postgres', 'postgres', '/usr/lib/postgresql/17/bin/postgres -D /var/lib/postgresql/17/main', 'sleeping', 1, 212, 1.2, 3_400, 864_000],
  [2001, 1, OWN_UID, 'pluto', 'bun', '/usr/local/bin/bun run --no-env-file /home/pluto/agent-hub/server/src/main.ts', 'sleeping', 18, 164, 3.8, 1_920, 172_800],
  [2050, 1, OWN_UID, 'pluto', 'agent-run-broke', '/home/pluto/.local/bin/agent-run-broker serve', 'sleeping', 12, 58, 0.9, 640, 172_800],
  [3100, 2050, OWN_UID, 'pluto', 'claude', 'claude --model claude-opus-5-5 --print', 'running', 24, 486, 38.5, 712, 5_400],
  [3150, 3100, OWN_UID, 'pluto', 'cargo', 'cargo test --offline', 'running', 6, 96, 12.1, 44, 70],
  [3151, 3150, OWN_UID, 'pluto', 'rustc', 'rustc --crate-name agent_hub_observer --edition=2024 src/main.rs', 'running', 9, 1_310, 187.4, 51, 22],
  [3300, 2050, OWN_UID, 'pluto', 'codex', 'codex exec --model gpt-6.2-sol', 'sleeping', 14, 233, 6.4, 300, 9_000],
  [3310, 3300, OWN_UID, 'pluto', 'python3.12', 'python3.12 -m pytest -q tests', 'disk', 2, 71, 21.7, 18, 40],
  [4200, 1, 1003, 'agent-mcp', 'node', 'node /opt/agent-mcp/node_modules/.bin/vite --port 4173', 'sleeping', 11, 140, 0.6, 22, 3_600],
  [4999, 4200, 1003, 'agent-mcp', 'sh', null, 'zombie', 1, 0, 0, 0, 3_000],
];

/** Builds the fixture table, attributing two agents and their descendants. */
export function fixtureSystemRows(clockMs: number): SystemProcess[] {
  const rows: SystemProcess[] = RAW.map(([pid, ppid, uid, user, comm, command, state, threads, mib, cpu, seconds, age]) => ({
    pid, ppid, uid, user, comm, command, name: processName(comm, command), state, threads,
    memoryBytes: command === null && state !== 'zombie' ? null : mib * MIB, cpuPercent: cpu, cpuTimeMs: seconds * 1000,
    startedAtMs: clockMs - age * 1000, agent: null,
  }));
  const started = (pid: number) => rows.find(row => row.pid === pid)!.startedAtMs;
  const owners = attributeAgents(rows, [
    { pid: 3100, startedAtMs: started(3100), agent: { id: 'ag-20261203-101500-a1b2c3d4e5', name: 'hub-sysmon', model: 'claude-opus-5-5', runtime: 'claude' } },
    { pid: 3300, startedAtMs: started(3300), agent: { id: 'ag-20261203-094000-0f1e2d3c4b', name: null, model: 'gpt-6.2-sol', runtime: 'codex' } },
  ]);
  for (const row of rows) row.agent = owners.get(row.pid) ?? null;
  return rows;
}

/** Answers the System route with the same selection the server applies. */
export function fixtureSystem(query: Query, scenario: FixtureScenario, clockMs: number): { data: SystemSnapshot | null; observations: Observation[] } {
  const observation = (outcome: Observation['outcome']): Observation[] => [{ source: 'system', resource: 'system.processes', outcome, producerAtMs: outcome === 'ok' ? clockMs : null, observedAtMs: clockMs }];
  if (scenario === 'unavailable') return { data: null, observations: observation('unavailable') };
  if (scenario === 'incompatible') return { data: null, observations: observation('incompatible') };
  const rows = scenario === 'empty' ? [] : fixtureSystemRows(clockMs);
  const { matched, items } = selectProcesses(rows, query, OWN_UID);
  return {
    data: {
      sampledAtMs: clockMs, intervalMs: 1000, cpuCount: 12, ownUid: OWN_UID,
      cpu: { user: 21.4, system: 6.2, idle: 71.9, iowait: 0.5, steal: 0 }, load: [2.31, 1.74, 1.12],
      memory: {
        totalBytes: 64 * 1024 * MIB, usedBytes: 13_800 * MIB, cachedBytes: 17_200 * MIB, freeBytes: 34_500 * MIB,
        availableBytes: 51_700 * MIB, swapTotalBytes: 32 * 1024 * MIB, swapUsedBytes: 4_600 * MIB,
      },
      // Root disk with one data mount, matching the owner's example.
      disk: { mountPoint: '/', totalBytes: 436 * GIB, usedBytes: 226 * GIB, availableBytes: 210 * GIB },
      disks: [{ mountPoint: '/mnt/data', totalBytes: 1_862 * GIB, usedBytes: 931 * GIB, availableBytes: 840 * GIB }],
      processCount: rows.length, threadCount: rows.reduce((sum, row) => sum + row.threads, 0),
      agentProcessCount: rows.filter(row => row.agent).length, complete: true, agents: 'ok', matched, items,
    },
    observations: observation('ok'),
  };
}
