/** Read-only access to explicitly provisioned owner conversation grants. */
import { lstat, readFile } from 'node:fs/promises';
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
  const config = '/etc/agent-memory/hub/' + workspace + '.toml';
  // A workspace can exist before its archive client is enrolled. Only a
  // missing configuration is expected. Denied access and client errors stay visible.
  return lstat(config).then(() => new Promise((resolve, reject) => {
    const child = execFile('/usr/local/bin/agent-memory',
      ['conversations', 'request', '--config', config],
      { timeout: 12000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (error, stdout) => {
        if (error) return reject(new HubError('source_unavailable'));
        try { resolve(withTitles(workspace, JSON.parse(stdout))); } catch { reject(new HubError('invalid_projection')); }
      });
    child.stdin?.on('error', () => reject(new HubError('source_unavailable')));
    child.stdin?.end(JSON.stringify({ op: 'browse', workspace, args }));
  }), (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return { sessions: [], rows: [], next: null, configured: false };
    throw new HubError('source_unavailable');
  });
}

/** Only the scoped title index supplies identity and the non-interactive mark for authorized sessions. */
async function withTitles(workspace: string, page: {
  sessions: {
    id: string; origin: string; title?: string; parent_session?: string;
    identity?: { client: 'codex' | 'claude'; account?: string; model?: string };
    interactive?: boolean;
  }[];
}) {
  try {
    for (const session of page.sessions) {
      delete session.identity;
      delete session.interactive;
    }
    const titles = JSON.parse(await readFile('/etc/agent-memory/hub/' + workspace + '.titles.json', 'utf8'));
    const visible = new Set(page.sessions.map(session => session.id));
    for (const session of page.sessions) {
      if (!Object.hasOwn(titles, session.id)) continue;
      const entry = titles[session.id];
      if (entry?.origin !== session.origin) continue;
      if ((session.origin === 'run' || session.origin === 'native_child' || session.origin === 'pool')
        && typeof entry.parent_session === 'string' && entry.parent_session !== session.id
        && visible.has(entry.parent_session)) session.parent_session = entry.parent_session;
      if (typeof entry.title === 'string') {
        session.title = entry.title.trim().slice(0, 160);
      }
      if (session.origin === 'primary') {
        // Only an explicit false marks a run no person drove; anything else stays an ordinary chat.
        if (entry.interactive === false) session.interactive = false;
        const card = entry.identity;
        if (card?.client !== 'codex' && card?.client !== 'claude') continue;
        session.identity = { client: card.client };
        if (typeof card.account === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(card.account)) {
          session.identity.account = card.account;
        }
        if (typeof card.model === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(card.model)) {
          session.identity.model = card.model;
        }
      }
    }
  } catch { /* Missing native metadata must not prevent archive browsing. */ }
  return page;
}
