# Agent Hub server and web UI

## Architecture

One Bun/TypeScript Hub server exposes a read-only observation API to two
clients: the React/shadcn/ui/Tailwind/Vite web app at the repository root and
the OpenTUI terminal client in `terminal/`. The server reads Agent Run, Agent
Pool, Agent Quota, Agent Memory and Bridge diagnostics through bounded,
allowlisted reads, retains producer capability gates and partial-coverage
labels, and never launches agents or manages pools. The only write routes are
the explicit, separately guarded actions listed under
[Action routes](#action-routes). Fixture mode requires an explicit test or dev
selection in either client; release builds always use the live HTTP API.

## Processes and permissions

```text
Browser or remote TUI
  -> optional HTTPS gateway (for example a tailnet or reverse proxy)
  -> private Unix HTTP socket
  -> hub-server (Bun) <- same Unix HTTP socket <- local TUI
       -> finite Rust observer -> Run, Pool and Quota Unix sockets
                              -> Memory resident socket
                              -> configured Bridge observer over stdio
```

Run the server as the owner account with the supplementary group that grants
the configured producer sockets. Source sockets, trusted peer UIDs and
programs are declared in the connection file (see the README and
`packaging/etc/agent-hub/connections.json`); check the effective groups, the
producer allowlists, peer UIDs and socket permissions during activation. The
Pool group socket deliberately omits private bindings and Run proofs. Carry
capability and availability through to both clients and retain the existing
authority checks before every source read.

Use a system service enabled at boot without an interactive login; the release
archive ships `share/systemd/agent-hub.service`. The server uses
`Bun.serve({ unix })` with a filesystem socket owned by the service user, mode
`0660`, inside a mode-`0750` runtime directory that survives service restarts so
a gateway's directory mount sees the new socket inode. It has no TCP listener;
an explicit `127.0.0.1` bind is for isolated development only. At startup a stale
socket is replaced only inside that owned directory, and unexpected file types
are refused. Stop or drain the gateway before removing the backend.

The server's process adapter ([`terminal/src/client.ts`](../../terminal/src/client.ts) lineage)
drives the one-shot [observer](../../server/observer/src/main.rs) protocol. Each
child receives one newline-terminated `{resource, params}` JSON frame. Keep
stdin open until the result arrives. EOF cancels the read. Expect one
newline-terminated `ReadResponse` with the matching resource and validate
its payload before caching. Retain the native frame and deadline limits,
minimal child environment, and cooperative cancellation followed by a five
second kill deadline. Wait for children on shutdown, then let systemd reap
stuck descendants through the service cgroup. Source daemons have independent
lifecycles. Add coalescing for identical in-flight reads, bounded admission
per source and per-client stream limits. Cancel an in-flight read when its
last consumer leaves. Keep expensive reads out of the live poll. Source outages leave the server running and surface independently.

## Workspace layout

| Path | Ownership |
| --- | --- |
| `packages/domain/` | Shared API DTOs, runtime validators, IDs, cursor and error types, and the route map (`src/routes.ts`). Producer wire versions stay separate from the HTTP version. |
| `packages/view-model/` | Pure, renderer-independent logic: session identity, transcript grouping/verification, Pool inventory/seat/journal/completion, Quota windows, filters, clocks, status tones and coverage math. Locale, time zone and current time are passed explicitly. |
| `packages/client/` | Shared typed HTTP client, validation, abort/latest-request handling, pagination and fetch-based SSE reader. The fetch transport is injected so browser and Bun share it. Deterministic fixtures live at this seam. |
| `server/` | Bun HTTP routes, observation projection, coalescing, SSE scheduling and static assets, plus the native observer in `server/observer/`. |
| `terminal/` | OpenTUI drawing, key/mouse handling, focus and scroll anchors, CLI and clipboard adapters, and the file-backed theme. |
| Root `src/` | Vite web app, `components.json`, unmodified shadcn components, CSS tokens and EN/RU catalogs. |

The repository is one npm workspace (`server`, `terminal`, `packages/*`) with a
single root `package-lock.json`; install with `npm ci --ignore-scripts`. Bun runs
workspace scripts and compiles the server and TUI.

`agent-hub --live` is the default TUI mode. It uses `/run/agent-hub-http/http.sock`
by default, or an explicit `--server https://hub.example` endpoint, through
Bun fetch's `unix` option. The TUI never reads producers directly: Hub
disconnection is reported and the Hub endpoint is retried. Source selection
(`--home`, `--socket`, `--broker-uid`, `AGENT_RUN_HOME`) is administrator
configuration of the server.

## HTTP API

The wire contract is `packages/domain/src/routes.ts` (`API_ROUTES`,
`API_RESPONSES`, `parseApiRequest`); see the [v1 contract](hub-v1-contract.md).
All read routes are GET under `/api/v1`. Incompatible changes get a new API
major, and additive optional fields are accepted within v1. A data response is
`{ data, page?, observations, capabilities? }`. Each observation reports its
source, outcome, producer timestamp when available and Hub observation time,
with optional coverage and a safe issue. Use 200 for useful data with partial or
independently unavailable sources. An empty healthy collection differs from an
unavailable source. Clients may retain the last good response for the same query
and mark it stale with its original timestamp.

| Path | Parameters and response |
| --- | --- |
| `/health` | Process/API readiness, release version and live/fixture mode. Source outages appear on their resource endpoints. |
| `/overview` | `from`, `to` epoch milliseconds in the client's time zone. Run and Bridge period metrics, current Run work and Quota highlights, each with its own coverage. |
| `/sessions` | `status`, `project`, `q`, `from`, `to`, `limit`, `cursor`. Active and retained execution inventory. |
| `/sessions/:id` | Execution details and producer capabilities; optional `execution` selector. `view=processes` and `view=process_output` select the bounded process views. |
| `/sessions/:id/history` | `execution`, `edge=start\|tail`, `direction=older\|newer`, `cursor`, `limit`. Grouped transcript and tool pairs with retained/verified coverage. |
| `/sessions/:id/initial-task`, `/sessions/:id/result` | Execution-bound verified reads in bounded pages. Initial task preserves strict/current/unverified provenance; a result stays unavailable if execution or digest checks fail. |
| `/sessions/:id/export` | `execution`, `mode=retained\|exact`, `cursor`. Copy/export through a fixed source boundary; retained reads report incomplete coverage. |
| `/pools` | `state=live\|finished\|open\|closed\|all`, `q`, `limit`, `cursor`. Inventory, kind and source totals. |
| `/pools/:id` | Metadata, kind, capabilities and the completion/agreement record reference. |
| `/pools/:id/sections/:section` | Closed set `members`, `proposals`, `decisions`, `criteria`, `votes`, `deliveries`; `cursor`, `limit`, optional `proposal`. |
| `/pools/:id/history` | `edge`, `direction`, `cursor`, `limit`. Discussion window with export upper bound and completeness. |
| `/pools/:id/content/:field` | `field=purpose\|snapshot`, optional `proposal`, `cursor`. Revision-fenced text pages. |
| `/pools/:id/records/:record` | `cursor`. Frozen completion or chat agreement record; digest-verified completion stays distinct from Pool-recorded agreement. |
| `/model-speed`, `/model-speed/series`, `/tasks` | `window`, `group_by`. Statistics views. |
| `/quota` | Source status and schema-validated account/window snapshot, reset, evidence, pace advice and details. Unknown numbers remain unknown. |
| `/memory`, `/memory/search`, `/memory/notes`, `/memory/notes/digest` | Read-only Agent Memory status, search and notes; see the [server README](../../server/README.md). |
| `/system` | Sampled host process table and totals with `filter`, `sort`, `direction` and `limit`. Disk-tree and Docker inventory have their own routes under `/system/`, described in the [server README](../../server/README.md#system-collectors). |
| `/bridge/incidents`, `/bridge/held` | Overview drill-down with independent diagnostics availability. |
| `/events` | One SSE connection per foreground client; repeated `topic` selects scoped updates. |

List and history pagination returns `page: { next, previous, resume }` with
nullable opaque strings. Bind each cursor to resource, normalized filter/order,
direction and any producer revision, execution, digest or watermark needed
by that read. Validate the decoded cursor against the route and bounded
field schema before any observer call. Start with a default page size of 50
and a max of 200, clamped to stricter source limits. Bound aggregates and scans, and
report incomplete coverage if a producer or Hub budget stops the scan. Keep an
offset-backed source's limitations visible. Pin its revision when available
and deduplicate by stable ID, without claiming snapshot consistency where the
producer cannot supply it. Stable ordering uses the producer position or a
deterministic sort key with ID as a tie breaker. History cursors preserve
older-page anchors separately from the newer/live resume position. Verify
chunked content against its execution/digest, record digest, or revision before
showing or copying it. Enforce an assembly byte budget and fail explicitly when
a proof or the budget is exhausted.

Errors use `{ error: { code, message, retryable, requestId } }`. Use 400 for
invalid filters, IDs or cursors, 404 for a missing supported resource, 405 for
methods outside the read API, 409 for expired/stale revision or execution
fences, 422 for an unsupported producer capability, 429 for saturation, 502
for an invalid producer projection, and 503 for a temporarily unavailable
source. A 409 instructs the client to reload the relevant boundary. Use safe
machine codes, localize client messages, and keep source stderr, connection
settings, local path inputs and secrets off the API. Only explicit routes can
reach the native allowlist. Serve same-origin with no cross-origin API access,
validate Host against the configured public hostname or the local Unix
transport's `localhost`, and accept a browser Origin only when it matches
the public origin. Use
`Cache-Control: no-store` for observations. Render source text as text and
keep source-supplied links out of executable URL schemes.

**Live channel.** SSE carries `ready`, `changed` and `source-state` events,
plus a 15-second heartbeat comment. For example, subscribe to
`/api/v1/events?topic=pools&topic=pool:pool-123:history`. The closed root topic
set is `overview`, `sessions`, `pools`, `quota` and `incidents`, and a stream
may add one selected detail scope. Use a shared 3-second default
poll on subscribed topics, with a validated `interval=1|3|5|10` seconds query
parameter. Coalesce at the fastest requested cadence per topic and back off
during producer failure. Send small invalidations with topic and the latest
source boundary when known. Clients coalesce refreshes and pull changed
pages over GET. Bound stream queues
and close slow consumers for reconnect. Treat SSE as a wake-up signal.
Subscribe before the initial page read, revalidate on `ready` and reconnect
with bounded backoff. After a gap, continue GETs from the last *applied*
producer cursor until caught up. An invalid or retained-away cursor reloads
the current edge and marks any missing coverage. This recovers across process
restarts without a durable event log or reliance on SSE event IDs. Opening a
stream alone must never launch an unbounded historical scan.

### Action routes

Hub is an observer. The only POST routes are narrow, same-origin, CSRF-guarded
actions with their own required header: Agent Quota reset-credit redemption,
quota priority and plan controls (Agent Quota decides who may write), disk-tree
rescan and Docker container, image, volume and build-cache actions. They are
documented in the [server README](../../server/README.md); every action
re-checks its preconditions against live state, never forces an operation and
logs one structured line without request bodies or secrets. The terminal client
and observer stay read-only.

## Web screens and interaction

The web app has Overview (with Bridge incidents), Sessions, Pools, Quota,
Statistics, System and Memory screens. Selection and tab state live in the URL
hash.

Use the same URL for a selected record at any width. At `1024px` and wider,
use a split list/detail layout for Sessions and Pools. Below that,
open the full-screen detail and use a visible Back link; restore the originating
list filters, scroll and focused item. A standalone deep link returns to the
parent list. Keep selected tab and shareable filters in the URL, preserve
focus on background refresh, and move it to the detail heading on mobile
navigation. Overview and Quota reflow from columns to one column. Use existing
shadcn Tabs, Table, Badge, Progress, Input, Select, Button and Separator with
native links for navigation. Use Dialog for auxiliary shortcuts/help. Keep
the neutral CSS tokens; appearance and language are browser-local preferences. Use the EN/RU catalogs for chrome and statuses,
preserving producer messages in their original language.

History initially opens at the retained start for Sessions and the tail for
capable Pool discussions. While following, append and scroll only if the
viewport is at the tail. Browsing older content preserves the visible anchor
and shows an unread count with a Jump to latest control. On mobile background
or page hide, close SSE and abort obsolete reads. On return, reconnect,
revalidate and catch up from the saved position without moving a paused
viewport. The same behavior covers browser suspension and tailnet roaming.
