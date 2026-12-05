# Hub redesign, December 2026

Owner-approved mockup. Each `*.dc.html` file is one screen or shared component; open it in a
browser to read the markup, styles and sample data (the `<script type="text/x-dc">` block holds
the sample data and interactions). `canvas.json` lists every screen with its title.

The mockup is the **visual target**, not code to paste: rebuild it with the Hub's React +
shadcn/ui components (`src/components/ui`, add shadcn components when useful: code blocks,
collapsible, toggle-group, switch, sheet, etc.). Keep every existing Hub function; where the
mockup and the current Hub disagree on behaviour, the current Hub behaviour wins unless this
README says otherwise. Sample data in the mockup is illustrative.

## Decisions (owner)

- Dark theme only. Remove the light theme and the "system" appearance option.
- Palette choice in Settings: Neutral (default), Zinc, Stone — shadcn/ui v4 tokens (oklch),
  exactly as in `Themes.dc.html` / `Main.dc.html` (`tokens()`). Colour only for status
  (ok/warn/error) and the quota "burn" amber.
- Fonts: Geist and Geist Mono (self-host the woff2 files; no runtime Google Fonts request).
- One collapsible sidebar on every screen (`Sidebar.dc.html`): icons only when collapsed, the
  preference persists (the Hub already persists the sidebar state).
- Model labels always include the reasoning effort ("gpt-6.2-sol · xhigh").
- Pools: all nine detail tabs visible at once (wrapping row), no "More" menu.
- Quota: priority chip opens an inline editor under the row (factor, expiry, reason,
  Cancel / Reset / Save); plan price "изменить" opens an inline editor in the card. No black
  backing behind inline editors.
- System: one card with tabs «Дерево диска» / «Процессы» / «Docker» and a collapse chevron.
  Disk tree: treemap + table, drill-down by click, breadcrumbs, switch «Скрытые папки»
  (dot-folders, on by default), «Сканировать» button. Docker: summary tiles, sub-tabs
  compose projects (expandable to containers) / images (unused highlighted) / volumes.

## Screen map

| Screen | Files |
| --- | --- |
| Overview | Main.dc.html |
| System | System.dc.html, SystemProcesses.dc.html, SystemDocker.dc.html |
| Quota | Quota.dc.html |
| Statistics | StatsSpeed.dc.html, StatsTasks.dc.html |
| Session detail | SessionHistory/Result/Details/Processes.dc.html + SessionList, SessionHead |
| Pool detail | PoolDiscussion/Members/Details/Proposals/Decisions/Criteria/Votes/Deliveries/Record.dc.html + PoolList, PoolHead |
| Theme tokens | Themes.dc.html |

## New data contracts (server → web)

Both endpoints are read-only and same-origin, like the existing `/api/v1/system`.

### `GET /api/v1/system/disk-tree?path=<abs path>&hidden=1|0`

```json
{
  "schema_version": 1,
  "mount": "/", "total_bytes": 468000000000, "used_bytes": 218000000000,
  "scanned_at_ms": 1796500000000, "scanning": false, "scan_started_at_ms": null,
  "path": "/home/pluto/projects", "size_bytes": 100300000000, "files": 1900000,
  "children": [
    { "name": "tmp", "path": "/home/pluto/projects/tmp", "size_bytes": 27000000000,
      "files": 612000, "modified_at_ms": 1796499000000, "hidden": false,
      "has_children": true, "access": "ok" }
  ],
  "unreadable_bytes": 0
}
```

`access` is `ok` | `denied` | `partial`; a denied directory reports what is known (0 or its
`st_blocks` only) and the UI labels it «нет доступа». `hidden=0` drops dot-entries and adds
their size to an «скрытые» remainder row only when the UI asks for it; default `hidden=1`.

### `POST /api/v1/system/disk-tree/scan` → `202 {"scan_started_at_ms": …}` (idempotent while a scan runs)

### `GET /api/v1/system/docker`

```json
{
  "schema_version": 1, "observed_at_ms": 1796500000000, "available": true, "error": null,
  "totals": { "containers_running": 13, "containers_stopped": 0, "memory_bytes": 3100000000,
              "images_bytes": 9570000000, "images_reclaimable_bytes": 5545000000,
              "volumes_bytes": 5923000000, "build_cache_bytes": 4666000000 },
  "projects": [
    { "name": "traidl-clickhouse", "compose": true, "state": "running",
      "cpu_percent": 3.9, "memory_bytes": 1150000000, "volumes_bytes": 4361000000,
      "containers": [ { "name": "traidl-clickhouse-clickhouse-1",
        "image": "clickhouse/clickhouse-server:25.8.12.129", "state": "running",
        "status": "Up 8 days", "health": null, "started_at_ms": 1795800000000,
        "cpu_percent": 3.9, "memory_bytes": 1150000000, "memory_limit_bytes": null } ] }
  ],
  "images": [ { "reference": "node:24-slim", "id": "sha256:…", "size_bytes": 333000000,
                "created_at_ms": 1794000000000, "containers": 0 } ],
  "volumes": [ { "name": "traidl-qdrant_data", "project": "traidl-qdrant",
                 "size_bytes": 1563000000, "containers": ["traidl-qdrant-qdrant-1"] } ]
}
```

Containers without a compose label are grouped under one project `{ "name": null, "compose": false }`
(UI label «без compose»). `available:false` with `error` when the Docker socket is missing or denied.

## Empty states (owner, added later)

Every place that can be empty gets a proper empty state built on the shadcn/ui `empty`
component (Empty / EmptyHeader / EmptyMedia icon / EmptyTitle / EmptyDescription / optional
EmptyContent action): no active sessions, no active pools, filters with no matches, a pool tab
with no proposals/decisions/votes/deliveries/record, no background processes, Docker
unavailable or permission denied, no containers/images/volumes, disk scan not run yet or a
denied folder, statistics with not enough data, quota source unavailable. Short Russian title +
one-line explanation + an action where one exists (reset filters, scan now, retry).
