# HTTP API and terminal client

All paths are relative to `/api/v1`. The route table and the response validators are the source of truth: `API_ROUTES` and `API_RESPONSES` in [`packages/domain/src/routes.ts`](../packages/domain/src/routes.ts). The examples below are derived from those definitions and the server sources; they are not transcripts of a live session.

## Conventions

- An observation success is `{ data, observations, capabilities? }`, plus `page` on paginated routes. Each observation names its source, outcome, the producer time when reported and Hub's observation time.
- HTTP 200 can carry partial data or an independently unavailable source. An empty healthy collection differs from an unavailable one.
- Observation errors are `{ error: { code, message, retryable, requestId } }`: 400 invalid input, 403 refused by the guard, 404 missing resource, 405 wrong method, 409 expired revision or execution fence, 422 unsupported producer capability, 429 saturated, 502 invalid or unknown producer outcome, 503 temporarily unavailable source. A 409 tells the client to reload that boundary.
- Pagination returns `page: { next, previous, resume }` with opaque cursors bound to the route and its filters. Page size defaults to 50 and is capped at 200. Treat cursors, `execution` selectors and boundaries as opaque.
- Long text arrives in pages with `offsetBytes` and `totalBytes`; display or copy it only after the assembled bytes pass their digest or revision check.

## Read routes

| Route | Query parameters |
| --- | --- |
| `GET /health` | Process readiness, API version, release, mode (`live` or `fixture`) |
| `GET /overview` | `from`, `to` (epoch milliseconds) |
| `GET /sessions` | `status` (`active`, `finished`, `all` or a Run status), `project`, `q`, `from`, `to`, `limit`, `cursor` |
| `GET /sessions/:id` | `execution`; `view=processes`, `view=process_output` or `view=subagents` with `sequence` |
| `GET /sessions/:id/history` | `execution`, `subagent`, `edge` (`start`, `tail`), `direction`, `limit`, `cursor` |
| `GET /sessions/:id/initial-task`, `/result`, `/export` | `execution`, `cursor`; export also `mode` (`retained`, default, or `exact`) |
| `GET /pools` | `state` (`live`, `finished`, `open`, `closed`, `all`), `q`, `limit`, `cursor` |
| `GET /pools/:id` | Metadata, kind and capabilities |
| `GET /pools/:id/sections/:section` | `members`, `proposals`, `decisions`, `criteria`, `votes`, `deliveries`; optional `proposal`, `limit`, `cursor` |
| `GET /pools/:id/history` | `edge`, `direction`, `limit`, `cursor` |
| `GET /pools/:id/content/:field`, `/records/:record` | `purpose` or `snapshot` text; completion or agreement record; `cursor` |
| `GET /quota` | Status, snapshot and pace |
| `GET /model-speed`, `/model-speed/series`, `/tasks` | `window`, `group_by`; the series also needs `model` and takes `bucket` |
| `GET /system` | Process list: `sort`, `dir`, `filter`, `q`, `limit` |
| `GET /system/disk-tree`, `/system/docker` | Disk tree: `path`, `hidden`. Docker inventory: none |
| `GET /memory`, `/memory/search` | Search: `workspace`, `q`, `k` (1 to 20) |
| `GET /memory/notes`, `/memory/notes/digest` | `workspace`, optional `category`, `state`, `label`, `status`, `assignee`, `after`, `limit` |
| `GET /memory/documents`, `/memory/documents/:id`, `…/revisions/:revision` | `workspace`; list filters `kind`, `status`, `label`, `after`, `limit` |
| `GET /memory/duplicates`, `…/groups`, `…/candidates`, `…/check` | `workspace`; groups `mode`, `cross`, `after`; candidates `corpus`, `after`; check `label`, `after` |
| `GET /bridge/incidents`, `/bridge/held` | Incidents: `from`, `to`, `includeClosed`, `limit`, `cursor` |
| `GET /events` | Server-sent events: repeated `topic` (1 to 16), `interval` (1, 3, 5 or 10 seconds) |

Undeclared or repeated query parameters are rejected. Per-route field details are in [`server/README.md`](../server/README.md).

## Examples

Through the local socket:

```sh
curl --unix-socket /run/agent-hub-http/http.sock http://localhost/api/v1/health
curl --unix-socket /run/agent-hub-http/http.sock 'http://localhost/api/v1/sessions?status=active&limit=10'
curl --unix-socket /run/agent-hub-http/http.sock 'http://localhost/api/v1/pools?state=open'
curl --unix-socket /run/agent-hub-http/http.sock 'http://localhost/api/v1/memory/search?workspace=project-a&q=retry'
curl -N --unix-socket /run/agent-hub-http/http.sock 'http://localhost/api/v1/events?topic=sessions&topic=pools'
```

The event stream sends `ready`, `changed` and `source-state` frames and a heartbeat comment every 15 seconds. Subscribe before the first page read, revalidate on `ready`, and catch up from the last applied cursor. Opening a stream never starts a historical scan.

## Actions

The producer decides who may act. Guarded JSON writes require a matching `Origin`, `Content-Type: application/json` and the action header specified below, where applicable. The ordinary JSON body limit is 1 KiB. Agent Secrets uses its own proof rules and frame limit. Hub records structured action outcomes and never retries a write after a lost reply.

| Route | Header | Body | Result |
| --- | --- | --- | --- |
| `POST /quota/redeem` | `X-Agent-Hub-Action: redeem` | `{account, credit_id}` | Reset-credit attempt record; `GET /quota/redeem/:request_id` reads it |
| `POST /quota/priority/set`, `/clear` | `X-Agent-Hub-Action: priority` | `{provider, model?, multiplier or excluded, expiry, reason?, expected_revision}` or `{provider, model?, expected_revision}`; with `model` only `excluded: true` for `day` or `forever` | Applied rule; 409 on a stale revision; 404 `unknown_model` |
| `GET /quota/priority`, `/quota/priority/audit`, `/quota/plans` | none | none | Priority state, 20-entry audit pages, quota plans (`server/src/plan.ts`) |
| `POST /quota/plans/set`, `/clear` | same guard | See `server/src/plan.ts` and `packages/domain/src/plan.ts` | Applied plan |
| `GET /quota/labels`, `/quota/labels/audit` | none | none | Custom account names and 20-entry audit pages |
| `POST /quota/labels/set`, `/clear` | `X-Agent-Hub-Action: label` | `{account, label, expected_revision}` or `{account, expected_revision}` | Applied name; 409 on a stale revision |
| `POST /memory/duplicates/check/start` | `X-Agent-Hub-Duplicates: 1` | `{workspace, corpus}` (`code`, `docs`, `all`) | 202 with the recorded check; progress through `GET /memory/duplicates/check` |
| `POST /api/memory/settings` | `X-Agent-Hub-Settings: 1` | `{workspace, action: save, revision, limits}` or `{workspace, action: reset, revision}` | Settings snapshot; conflicts are kept for review (`packages/domain/src/memory-settings.ts`) |
| `POST /api/memory/notes/priority` | `X-Agent-Hub-Note-Priority: 1` | `{workspace, id: note-N, expect_revision, priority: p0..p3 or null}` | `{workspace, id, priority}`; the only note write (`packages/domain/src/memory-note-priority.ts`) |
| `POST /system/disk-tree/scan` | same guard | empty | 202 `scan_started_at_ms` |
| `POST /system/docker/action` | `X-Agent-Hub-Docker: 1` | `{kind, op, id, tag?}` | Per-target results; see [docker-actions.md](docker-actions.md) |
| `POST /secrets` | `X-Secrets-Token` with a setup ticket, legacy token or vault session as required by the operation | Vault pairing, setup, access, passkeys, recovery, metadata, audit and secret management, including allowed domains | Agent Secrets envelope; see [Agent Secrets](secrets.md) |

Hub enforces the explicit Origin guard on every Agent Secrets operation. Redeem a local CLI code with `vault_pair` and pass the resulting setup ticket in the header for `vault_setup`. Legacy activation still requires a verified legacy token. Once activated, only a daemon-issued session can authorize management. See the [HTTP contract](secrets.md#http-contract) for exact operations, envelope, frame limit and errors.

The settings snapshot can include `migration_mode: true`. While it is set,
Memory suspends the three note write rates and reports their effective values
as zero. Storage limits and saved quotas still apply to their usual scopes.
The CLI controls this mode. A zero value alone never indicates suspension.

The task priority route changes only the `priority` field of an existing task,
and only in a workspace that is configured or that opt-in discovery lists now,
like the settings route. Hub has no route that creates a note or edits any other
field. Before the write, Hub reads `show note-N` in that workspace again and
sends one `note_update` only when the note is still a task at `expect_revision`.
A stale revision is `priority_conflict` (409) and nothing is sent; a note of
another category is `invalid_request`. The resident's own refusals keep their
meaning: `note_conflict` is `priority_conflict` (409), `note_forbidden` is
`forbidden` (403) and `note_quota` is `priority_quota` (429); any other note
refusal is `priority_refused` (503). Agent Memory alone
decides whether the caller may write, and Hub shows only that the change was not
allowed. A reply is applied only when it is a complete success about this task
(`action` `updated` or `unchanged`, the note's number, category `task`, an
integer revision); a lost, unreadable or mismatched reply is `outcome_unknown`
(502). Nothing is ever resent; the page then reloads the list. Tasks are listed
in Agent Memory's default priority order, which holds across pages; Hub sends no
sort argument and does not reorder a page.

Field-level requirements and every refusal code are in [`server/README.md`](../server/README.md). No route launches agents, cancels sessions or changes pools.

## Terminal client

```text
agent-hub [--live | --demo] [--server URL] [--pool ID] [PROJECT]
```

- Live mode is the default and connects to `/run/agent-hub-http/http.sock`; `--server https://…` selects a remote gateway, `http://127.0.0.1:PORT` the fixture service.
- `--demo` shows synthetic data. A live failure never switches to it.
- `PROJECT` scopes the start to one source-reported project ID or path; `--pool ID` opens one pool directly.
- Keys: `?` help, `Ctrl+P` command palette, `,` appearance, `q` quit, `Esc` Back, `r` refresh, `u` polling cadence, `n` next page, `o` show finished or closed records, `x` clear filters, `p`/`t` filters. In a session: `a` result, `d` details, `c` copy result, `y` copy history, `g` older, `G` latest, `f` follow. In a pool: `l` completion record, `e` purpose, and `m`, `d`, `c`, `v`, `b` for members, decisions, criteria, votes and deliveries.
- The former `--home`, `--socket` and `--broker-uid` options moved to the server connection file.

Memory, the host monitor and statistics have no terminal view.

## Fixture service

```sh
npm run fixtures -- populated 4180
curl 'http://127.0.0.1:4180/api/v1/pools/pool-chat-1/history?edge=tail&limit=2'
```

The service binds loopback only and replays a fixed snapshot with no producer. Scenarios: `populated`, `empty`, `partial-stale`, `incompatible`, `unavailable`. Fixtures establish the contract shape; they do not qualify any live producer.
