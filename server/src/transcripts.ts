/** Read-only access to explicitly provisioned owner conversation grants. */
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { HubError } from './errors.ts';

/**
 * Validate filters before sending a fixed read operation to the local archive client.
 * A continuation event ID requires descending order and excludes an explicit offset.
 * Semantic matching requires a nonblank text query and descending order.
 */
export function readTranscripts(params: URLSearchParams): Promise<unknown> {
  const workspace = params.get('workspace');
  if (!workspace || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}$/.test(workspace)) throw new HubError('invalid_request');
  const args: Record<string, string | number> = {};
  for (const [key, value] of params) {
    if (params.getAll(key).length !== 1) throw new HubError('invalid_request');
    if (key === 'workspace') continue;
    if (key === 'query' || key === 'session') args[key] = value;
    else if ((key === 'offset' || key === 'limit') && /^\d{1,9}$/.test(value)) args[key] = Number(value);
    else if (key === 'order' && value === 'desc') args.order = value;
    else if (key === 'mode' && value === 'semantic') args.mode = value;
    else if (key === 'before' && /\P{White_Space}/u.test(value)
      && !/\p{Cc}/u.test(value) && Buffer.byteLength(value, 'utf8') <= 512) args.before = value;
    else throw new HubError('invalid_request');
  }
  if (args.before !== undefined && (args.order !== 'desc' || args.offset !== undefined)) {
    throw new HubError('invalid_request');
  }
  if (args.mode === 'semantic' && (args.order !== 'desc'
    || typeof args.query !== 'string' || !/\P{White_Space}/u.test(args.query))) {
    throw new HubError('invalid_request');
  }
  return new Promise((resolve, reject) => {
    const child = execFile('/usr/local/bin/agent-memory',
      ['conversations', 'request', '--config', '/etc/agent-memory/hub/' + workspace + '.toml'],
      { timeout: 12000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (error, stdout) => {
        if (error) return reject(new HubError('source_unavailable'));
        try { resolve(withTitles(workspace, JSON.parse(stdout))); } catch { reject(new HubError('invalid_projection')); }
      });
    child.stdin?.on('error', () => reject(new HubError('source_unavailable')));
    child.stdin?.end(JSON.stringify({ op: 'browse', workspace, args }));
  });
}

/** Only decorate sessions already authorized by the archive, never enumerate the title index. */
async function withTitles(workspace: string, page: { sessions: { id: string; origin: string; title?: string }[] }) {
  try {
    const titles = JSON.parse(await readFile('/etc/agent-memory/hub/' + workspace + '.titles.json', 'utf8'));
    for (const session of page.sessions) {
      const entry = titles[session.id];
      if (entry?.origin === session.origin && typeof entry.title === 'string') {
        session.title = entry.title.trim().slice(0, 160);
      }
    }
  } catch { /* Missing native metadata must not prevent archive browsing. */ }
  return page;
}
