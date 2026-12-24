# Hub server

The Bun entry point is `server/src/main.ts`. The read-only native observer
and its Cargo lockfile live in `server/observer/`.

The native observer stays read-only. The reset-credit client
(`server/src/redeem.ts`) sends `redeem_reset_credit` and `redeem_status`
on the Quota socket resolved from the same connection
configuration (`AGENT_HUB_CONFIG`, per-user, `/etc/agent-hub/connections.json`,
Linux default `/run/agent-quota/quota.sock`, UID 999). With an opt-in
`quota.redeem` block in the same connection file (another socket path and a
nonzero UID other than 999 and the ordinary one), these two operations go
only to that separate protected socket (`resolveRedeemEndpoint`), never to the
ordinary one. Before each split submission the Hub reads one fresh native
`snapshot` for the account on that socket and sends the redeem only when
`snapshotProvesCredit` accepts the reply (exactly one row for the account,
known credits, positive `available_count`, valid `observed_at`, the requested
credit with `usable_now: true`); otherwise it answers `failed` with
`credit_unavailable`. A missing, untrusted, refused or silent split endpoint
disables or fails the action without fallback or retry. Without the block no
snapshot query is added. Quota reads, priority, plan and account name calls always use the
ordinary socket. See
[Split redeem endpoint](../docs/configuration.md#split-redeem-endpoint).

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
  (`priority_revision`, `writes_enabled`, `can_write`, `providers`, `rules`, and
  from an Agent Quota with model rules `model_rules` and each provider's `models`).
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
  `reset_unavailable` 422, `unknown_model` 404, `storage_error` 503,
  `outcome_unknown` 502.
- Both POST routes accept an optional `model` (a configured model id). A model
  `set` takes only `excluded: true` with expiry `day` or `forever`. Before a
  model write the server reads `priority_list` and answers
  `unsupported_capability` when it has no `model_rules`, so an older Agent Quota
  never receives one.
- Each write logs one `quota_priority` JSON line (action, provider, model,
  request ID, outcome).

Owner account names (`server/src/label.ts`) follow the plan price routes:
`GET /api/v1/quota/labels` and `/audit[?before=ID]`, and `POST
/api/v1/quota/labels/set` with `{account, label, expected_revision}` and
`/clear` with `{account, expected_revision}` under header
`X-Agent-Hub-Action: label`. `label` is trimmed, 1 to 64 UTF-8 bytes, without
control or bidirectional formatting characters. Codes match the plan routes.
Each write logs one `quota_label` JSON line without the name.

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
- The overview also carries the notes cleanup (vacuum) of a workspace as the optional `vacuum` field, read from
  `result.data.vacuum` of the first `status` page only: `{enabled, models, window, nextAtMs, lastRun, lastCompleted}`,
  where a run is `{state, model, startedAtMs, finishedAtMs, actions, maxActions, byAction}` (`byAction` is a list of
  `{action, count}` in the names the resident recorded; counts are operations). Unknown values are `null`; the field
  is absent for a resident that does not publish it. Agent ids, paths, error strings and prompts are never projected.
- `GET /api/v1/memory/notes/digest?workspace=NAME` returns the resident's `review_digest` (unverified count,
  oldest date, latest vacuum batch, the three oldest items with their reasons). It is asked only when the
  unverified queue is not empty, because the resident answers it through its note writer: that call can close
  an expired vacuum batch and would create an empty notes store. `ack` is never sent, so no notice is recorded.
- `GET /api/v1/memory/documents?workspace=NAME` lists documents, with optional `kind`, `status`, `label`,
  `after=oN` and `limit` filters. `GET /api/v1/memory/documents/:id?workspace=NAME` returns the Markdown
  and navigation metadata. Add `/revisions/:revision` to read one archived version.
  The two body reads accept the resident's larger 256 KiB frame. All three routes are read-only.
- `GET /api/v1/memory/duplicates?workspace=NAME[&history=1..100]` returns the resident's cached `duplicate_summary`
  (exact, renamed and near group counts in total, across repositories and per repository, thresholds, freshness) with
  its trend, newest first; `summary` is null before the first computation. `/duplicates/groups?workspace=NAME[&mode=exact|renamed|near][&cross=true][&after=C]`
  pages the groups of one mode (`duplicates`), `/duplicates/candidates?workspace=NAME[&corpus=code|docs][&after=C]` the semantic
  candidate pairs (`duplicate_candidates`, always `limit` 300) and `/duplicates/check?workspace=NAME[&label=L][&after=C]` the latest
  semantic check with its labelled pairs (`duplicate_check`). `after` is the resident's opaque `OFFSET:KEY` continuation, passed
  back from `next`. A resident without these methods answers `support: "unsupported"` like the notes routes.
  `/duplicates/check` also returns `lastCompleted` (the resident's `last_completed`, the latest finished check in the same shape
  as `check`, or null) and `canStart`, true only when the resident's `duplicate_check` data says `can_start: true`. A resident
  that omits `can_start` (older releases) answers `canStart: false`, so its page stays read-only.
  The optional `supportsCombined` flag is available before the first check on a compatible resident. The optional
  `completedByCorpus` object gives the most recent successful check for each of `code` and `docs`, including single-corpus
  jobs, or null for a corpus without a success. Combined jobs use `corpus: "all"` in the aggregate `check` and
  `lastCompleted` views. Labelled pairs from a combined check identify their originating `code` or `docs` corpus.
- `POST /api/v1/memory/duplicates/check/start` with JSON `{"workspace","corpus"}` (`corpus` `code`, `docs` or `all`, no other field,
  no query, at most 1 KiB) starts one semantic check on the user's explicit action and answers 202
  `{workspace, corpus, check}` with the recorded check (usually `starting`); progress is read through `/duplicates/check`.
  The guard is the Docker action's: an `Origin` equal to the configured public or loopback origin whose host is the request
  `Host` or, only for a request accepted by the private Unix listener (provenance set by `listen()`, never by a header),
  exactly the configured public HTTPS origin with the local `Host` that the private gateway rewrites it to; a loopback TCP
  request with that pairing stays 403. Then `Sec-Fetch-Site: same-origin` when sent, `X-Agent-Hub-Duplicates: 1`, `Content-Type: application/json`, and the
  shared mutation admission (429 `saturated`). Hub adds no login of its own; the trust boundary is the private Unix listener
  behind the private Tailnet gateway, as for Docker. Before sending `duplicate_check_start {corpus}` Hub reads
  `duplicate_check` again and sends the start only when it reports `can_start: true`; Agent Memory decides that from the
  workspace opt-in (`[agents.jobs.semantic_check] enabled = true`), its allowed socket UIDs and whether a check is active.
  An `all` start also requires `supports_combined: true` on that fresh read and submits one combined job. A successful
  combined job records an empty corpus as done with zero pairs. The resident refuses a start when both corpora are empty.
  The start is sent at most once and never resent. Refusals use the shared `{error}` shape: guard failures 403 `forbidden`
  or 400 `invalid_request`, no Memory source 422 `unsupported_capability`, a workspace outside `memory.workspaces` 404,
  a resident without `can_start` or a combined start without resident support 422 `unsupported_capability`, `can_start: false` 409 `check_busy` (a check is active)
  or 403 `check_not_startable`, a resident caller refusal 403 `forbidden`, the resident unreachable before sending 503
  `source_unavailable` (nothing was sent), the resident's own refusals 409 `check_busy`, 403 `check_disabled`,
  503 `check_unavailable`, 422 `check_no_candidates`, and a reply lost or unreadable after sending 502 `outcome_unknown`
  (read the check before acting again). Only `source_unavailable` is marked retryable. Each attempt logs one
  `memory_duplicate_check_start` JSON line (workspace, corpus, outcome); no caller identity or resident text is logged.
- Markdown migration has no route. `GET` or `POST /api/v1/memory/migration` gets the generic refusal of any unknown
  API path without reaching a resident, and Hub never sends `markdown_migration`; the primary agent handles transfers.
- A resident older than 0.8.0 still answers `status` but closes the connection on the note methods; the notes
  route then answers `support: "unsupported"` with an `incompatible` observation instead of an error or an
  empty list.
- The observation-backed memory read routes answer 200 with `data: null` and a `memory` observation (`unavailable`, `incompatible`,
  `invalid`) when the resident socket is absent, refuses the caller or speaks another protocol version.
  The server sends only `status`, `search`, `note_list`, `show` of a `note-N` reference, `review_digest`
  without `ack`, the duplicate reads `duplicate_summary`, `duplicates`, `duplicate_candidates` and `duplicate_check`, and
  `duplicate_check_start` from the guarded start POST above. Other capabilities such as `refresh`, `register`, `unregister` and individual note write methods are unavailable here.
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
