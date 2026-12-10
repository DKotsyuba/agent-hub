# Hub server

The Bun entry point is `server/src/main.ts`. The read-only native observer
and its Cargo lockfile live in `server/observer/`.

The native observer stays read-only. The reset-credit client
(`server/src/redeem.ts`) sends `redeem_reset_credit` and `redeem_status`
on the Quota socket resolved from the same connection
configuration (`AGENT_HUB_CONFIG`, per-user, `/etc/agent-hub/connections.json`,
Linux default `/run/agent-quota/quota.sock`, UID 999).

- `POST /api/v1/quota/redeem` with JSON `{"account","credit_id"}` returns the
  Quota record `{request_id, account, credit_id, state, reason, created_at,
  updated_at}`. The server generates the UUID v4 `request_id`. Requirements:
  an `Origin` equal to the configured public or loopback origin, the header
  `X-Agent-Hub-Action: redeem`, `Content-Type: application/json`, no query,
  at most 1 KiB, exactly the two fields. Refusals return 403 `forbidden`
  (missing Origin or action header, cross-site `Sec-Fetch-Site`, Quota
  permission error) or 400 `invalid_request`.
- `GET /api/v1/quota/redeem/:request_id` returns the same record.
- A second submission for the same account and credit while an attempt is
  pending, unknown or redeemed returns that attempt instead of creating one.
  Transport errors after a request may have been sent yield `state: "unknown"`
  and are never resent under a new ID; a connection failure before sending
  yields `state: "failed"`, `reason: "quota_unavailable"`.
- Each attempt logs one `quota_redeem` JSON line (account, credit ID, request
  ID, outcome).

The owner priority controls (`server/src/priority.ts`, Agent Quota 0.4.6+) use
the same endpoint discovery, socket checks and POST requirements, with the
header `X-Agent-Hub-Action: priority`. Agent Quota decides who may write
(`[priority] writer_uids`); the server never widens that.

- `GET /api/v1/quota/priority` returns `priority_list` unchanged
  (`priority_revision`, `writes_enabled`, `can_write`, `providers`, `rules`).
- `GET /api/v1/quota/priority/audit[?before=ID]` returns one `priority_audit`
  page of 20 entries.
- `POST /api/v1/quota/priority/set` with `{provider, multiplier | excluded:
  true, expiry, reason?, expected_revision}` (factor 0.5, 0.75, 1.5, 2 or 3;
  expiry `until_reset`, `day` or `forever`) and `POST
  /api/v1/quota/priority/clear` with `{provider, expected_revision}` return
  the applied result. The server generates the UUID v4 `request_id` per
  action and resends a lost reply once with the same ID. A stale
  `expected_revision` answers 409 with Quota's conflict result (current
  `priority_revision` and rule). Quota refusals keep their codes:
  `priority_writes_disabled`/`unauthorized` 403, `unknown_provider` 404,
  `reset_unavailable` 422, `storage_error` 503, `outcome_unknown` 502.
- Each write logs one `quota_priority` JSON line (action, provider, request
  ID, outcome).

### Agent Memory

- `GET /api/v1/memory` returns the status of every workspace named in the `memory.workspaces`
  connection setting (or of the single workspace a one-project resident serves) as `{configured, workspaces:
  [{name, code, workspace}]}`. `workspace` is the projected status page (state, progress, last build, members
  with fetch outcome, warnings, Pool health, embeddings); `code` is the resident's safe error code when that
  workspace could not be read.
- `GET /api/v1/memory/search?workspace=NAME&q=TEXT[&k=1..20]` runs one non-expanded `search` and returns ranked
  hits with their pinned reference and first evidence lines.
- `GET /api/v1/memory/notes?workspace=NAME[&category=][&state=active|unverified|stale|superseded][&label=][&status=][&assignee=][&after=oN][&limit=1..20]`
  returns one page of agent notes (`note_list`) as `{workspace, support, state, category, total, items, next}`.
  Each item carries the list fields (id, category, state, title, updated date, author display, labels, status,
  stale reason) plus a `detail` read with `show note-N` (authorship, dates, priority and assignee of a task,
  category fields, body, anchors with their live status, revisions, supersede links); a failed `show` leaves
  `detail` null. `after` is the resident's `oN` continuation, passed back from `next`; it is not the Hub
  signed `cursor`. The workspace counters (live, unverified, oldest unverified, stale, open tasks, per category)
  come from the resident's `Notes:` status line and ride on the `notes` field of the overview.
- `GET /api/v1/memory/notes/digest?workspace=NAME` returns the resident's `review_digest` (unverified count,
  oldest date, latest vacuum batch, the three oldest items with their reasons). It is asked only when the
  unverified queue is not empty, because the resident answers it through its note writer: that call can close
  an expired vacuum batch and would create an empty notes store. `ack` is never sent, so no notice is recorded.
- A resident older than 0.8.0 still answers `status` but closes the connection on the note methods; the notes
  route then answers `support: "unsupported"` with an `incompatible` observation instead of an error or an
  empty list.
- All memory routes answer 200 with `data: null` and a `memory` observation (`unavailable`, `incompatible`,
  `invalid`) when the resident socket is absent, refuses the caller or speaks another protocol version.
  The server sends only `status`, `search`, `note_list`, `show` of a `note-N` reference and `review_digest`
  without `ack`; `refresh`, `register`, `unregister` and every note write (add, update, supersede, forget,
  merge, triage, review, undo, vacuum) are not reachable.
- Configuration: the optional `memory` block of the connection file (`socket`, `server_uid`, `workspaces`).
  The default socket is `/run/agent-memory/memory.sock`; the socket and its directory must not be writable by
  others, and the socket owner must own its directory.

### System collectors

- `GET /api/v1/system/disk-tree?path=/&hidden=1` returns the last disk snapshot
  for the selected directory. Before the first completed scan, the root returns
  a null `scanned_at_ms` and an empty child list. Use `hidden=0` to omit
  dot-directory rows while retaining full totals. A client can sum hidden rows
  from the unfiltered response when it needs a hidden remainder. Unknown or
  unretained paths return 404. Malformed or noncanonical paths return 400.
- `POST /api/v1/system/disk-tree/scan` accepts an empty request and returns 202
  with `scan_started_at_ms`. Concurrent requests reuse the active scan's
  timestamp. On Linux, startup refreshes a missing snapshot or one at least six
  hours old. A fresh snapshot waits until it reaches six hours, and automatic
  scans then run every six hours through the same worker as manual requests.
  The cached snapshot remains readable during scans and after a scan failure. The Linux observer worker walks the root mount using directory
  descriptors and `openat2`. It skips mounted subtrees, never follows symlinks,
  counts allocated 512-byte blocks, and counts hard-linked inodes once.
  A denied directory contributes only known inode bytes and appears as
  `access: "denied"`. Ancestors with unreadable descendants are marked partial.
- The worker yields for 5 ms every 256 entries and has a 120-second process
  deadline, a 128-level traversal limit, a one-million hard-link identity
  budget, and a 16 MiB snapshot limit. It retains up to 8,000 directory nodes
  through depth 8, with a maximum of 256 children per directory. File and
  omitted directory usage remains in the ancestor totals. If
  systemd's `STATE_DIRECTORY` names an existing writable directory, Hub restores
  the last successful snapshot from it and saves subsequent results by atomic
  rename with mode `0600`. Outside systemd, `AGENT_HUB_STATE_DIR` can name that
  directory. Without either directory, scans still run and results stay in memory.
- `GET /api/v1/system/docker` reads only `/var/run/docker.sock`. The service
  account needs permission to connect. Hub issues GETs for the container, image
  and volume lists, disk usage, and container inspect and finite stats. Recent
  results are shared for five seconds. Each response has a 4 MiB limit, each
  request has a five-second deadline, and the refresh has a 20-second deadline.
  Details cover up to 64 containers, running first, with at most four requests
  in flight. Missing samples have null container metrics and do not contribute
  to aggregates. Missing per-volume allocation contributes zero bytes.
  Unavailable inventory replies include `socket_missing`,
  `permission_denied`, `timeout` or `engine_error`.
- `POST /api/v1/system/docker/action` accepts `{kind, op, id, tag?}` under the
  same-origin mutation guard with `X-Agent-Hub-Docker: 1`. Image action IDs
  use the bare hexadecimal part of the inventory ID. Hub verifies live state
  before it sends an allowlisted action. Compose project actions attempt each
  current member in sequence and return a result for each container ID.
  The action deadline is 60 seconds per Docker mutation. A completed attempt
  invalidates the inventory cache and writes one `docker_action` journal line.

Compile the server for a release with Bun 1.4.4.

```sh
bun build --compile --outfile <release>/bin/hub-server server/src/main.ts
```

The compiled server resolves the observer at `libexec/agent-hub-observer`
and the Vite build at `share/web`, relative to its release directory.
`server/systemd/agent-hub.service` configures the service account, temporary
directory, persistent state, source settings and Unix socket. The system unit
creates `/var/lib/agent-hub` with mode `0700` and passes it as
`STATE_DIRECTORY`. See [release activation](../RELEASING.md#publish-and-activate)
for updating an installed unit. Set `AGENT_HUB_PUBLIC_ORIGIN`
to the public HTTPS origin before connecting an HTTPS gateway. Local Unix
HTTP clients send `Host: localhost`.

Run from source with `bun --no-install server/src/main.ts --unix /absolute/socket`.
The socket parent must be owned by the invoking user and primary group with
mode `0750`. The source entry resolves the observer from the Cargo debug
target (respecting `CARGO_TARGET_DIR`) and serves the root `dist/` build.
For isolated development, `--dev-loopback PORT` binds `127.0.0.1`
and expects a matching Host header. Synthetic API scenarios are available
through the separate fixture service in `packages/client/fixtures/`.

Set `TMPDIR`, `TMP`, `TEMP` and `npm_config_cache` to the designated task
scratch paths for verification. Use the prepared npm dependencies and offline
Cargo cache.

```sh
npm run typecheck
bun test --no-install server/test
npm run test:contract
cargo fmt --manifest-path server/observer/Cargo.toml --check
cargo clippy --manifest-path server/observer/Cargo.toml --offline --locked --all-targets -- -D warnings
cargo nextest run --manifest-path server/observer/Cargo.toml -p agent-hub-observer --offline --locked
```

API cursor signing keys are process-local. After a restart, old continuations
return `stale_boundary` and the client can reload the relevant edge. SSE sends
invalidations and source state, while HTTP GET responses carry the history
positions clients use to catch up.

A failed native read emits one `source_failure` line per underlying operation.
The line uses the route and request ID of the HTTP request or SSE poll that
started the operation. Requests sharing that read do not emit additional lines.
If a projector rejects a usable envelope, its first rejection emits the line
for that read. Admission limits and subscriber cancellations do not count as
native read failures. Logs carry a classified error, never producer diagnostics
or payloads.
