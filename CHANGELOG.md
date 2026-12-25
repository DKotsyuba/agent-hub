# Changelog

All notable changes to Agent Hub are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- Rust 1.101.0 builds and checks the project. Release
  binaries no longer contain build machine paths.

## [0.4.62] - 2026-12-24

### Changed

- The Quota page keeps one line of models per provider. A "Models" button opens a dialog with a switch for each model, which replaces the button and form that every model had in the list.

## [0.4.61] - 2026-12-24

### Added

- Switch single models off on the Quota page, for 24 hours or until you switch them on again. This needs an Agent Quota with model rules; with an older one the switches are hidden.
- Give a subscription your own name. It replaces the built-in title in the web and terminal clients, with the account id kept beside it; the terminal client only shows it. This needs an Agent Quota with account names.

## [0.4.60] - 2026-12-23

### Added

- CI now runs `scripts/check-bridge-only.sh`, which refuses tracked code that
  writes text into an agent session without Agent Bridge.
- Accept wildcard hosts such as `*.example.com` in the allowed domains of an Agent Secrets key. Saving one needs Agent Secrets 0.2.1. Install this Hub release first, because earlier releases reject a list that contains a wildcard.

## [0.4.59] - 2026-12-23

### Added

- Manage the domains each Agent Secrets key can be sent to, and whether request bodies and WebSocket messages are included. The list marks keys that have no domain, and usage history shows the domain, repeat count and reason for a refusal. These need the Agent Secrets version with the marker proxy; with 0.1.4 the page works as before. Install this Hub release before upgrading Agent Secrets, because earlier Hub releases reject the new replies.

### Changed

- Describe the new Agent Secrets model, in which a process receives a placeholder instead of the value.

## [0.4.58] - 2026-12-23

### Changed

- Leave chats that the title index marks as non-interactive out of the Memory transcript session list by default. The list says how many are hidden and can show them; search still lists every match. An index without the mark changes nothing.

## [0.4.57] - 2026-12-17

### Removed

- Remove protected secret creation and endpoint settings. Upgrade to Agent Secrets 0.1.4 first. Owners can see and revoke disabled legacy records, and audit history retains earlier request entries.

### Changed

- Explain that the trusted runner gives the process the actual secret value and exact-value output masking reduces accidental disclosure.

## [0.4.56] - 2026-12-17

### Added

- Set up a fresh Agent Secrets vault or migrate a legacy vault by pairing a local owner CLI code with Hub and enrolling a passkey and recovery code. Pairing requires Agent Secrets 0.1.3.

## [0.4.55] - 2026-12-17

### Fixed

- Preserve the required browser origin on Agent Secrets requests from the installed web app, and show browser recovery steps if the vault status check is refused.

## [0.4.54] - 2026-12-17

### Added

- Activate the Agent Secrets vault with a passkey and recovery code, manage passkeys, sign out of a session or lock the vault for everyone. Upgrade Agent Secrets to 0.1.2 first and retire older Hub instances before activation.

## [0.4.53] - 2026-12-17

### Fixed

- Align the HTTP method control with the HTTPS endpoint field when creating a protected secret.

## [0.4.52] - 2026-12-17

### Changed

- Remember the verified Agent Secrets owner token for the current browser tab. Hub checks it again after navigation or reload and clears it on Lock or an access refusal.

## [0.4.51] - 2026-12-17

### Added

- Optionally manage Agent Secrets from the owner web interface. Unlock with a private token to view metadata and audit history, create and rotate secrets, change UID grants, or revoke a secret. Hub verifies the Unix socket peer and keeps secret values out of responses and logs.

## [0.4.50] - 2026-12-14

### Added

- Optionally route quota reset requests and status checks to a separate service. Hub checks the selected credit there before submitting a reset. Ordinary usage views continue to use the main Quota service.

- Set, change and clear the priority (`p0`–`p3`) of an existing task from the Agent notes page, behind the same guard as the other Agent Memory actions. Hub re-reads the task and sends one `note_update` of the `priority` field only; a stale revision is refused and a lost reply is never resent.

### Changed

- Tasks keep Agent Memory's default priority order across pages; Hub no longer sorts a page by status.

## [0.4.49] - 2026-12-14

### Removed

- Remove the Markdown migration card, its `GET` and `POST /api/v1/memory/migration` routes and the `markdown_migration` call. The primary agent now handles transfers.
- Remove the timed migration quota controls from Memory settings. Hub keeps the ordinary note quota editor and usage view. Use the Memory CLI to suspend and restore note write rate limits.

## [0.4.48] - 2026-12-13

### Changed

- Read notes-only pages, summaries and review digests directly from a compatible Agent Memory resident, including note details in the list response.
- Share settings validation across the browser and server, and share quota plan and priority transport handling.

## [0.4.47] - 2026-12-13

### Fixed

- Distinguish unsent and refused workspace settings changes from changes whose outcome is unknown. Reload the current revision after an uncertain reply without repeating the change.

## [0.4.46] - 2026-12-13

### Fixed

- Identify previous Markdown migration failures caused by an older section limit and show when the scan can be retried.

## [0.4.45] - 2026-12-13

### Added

- Show completed and total Markdown sections and model jobs, with a resident estimate when available. Show proposed writes, duplicates and review counts separately and display exact row ranges in paged evidence. Warn when the plan reaches the ordinary live-note limit.

### Fixed

- Continue refreshing long migrations while the Index is visible.

## [0.4.44] - 2026-12-12

### Added

- Show the client, account, and latest known model on transcript session cards when the native metadata is available.
- Show context usage beside the Run session ID, including sessions without subagents.
- Download the open document or archived revision as its original Markdown.

### Changed

- Move Markdown migration to a compact card on the Memory Index next to note cleanup. Review the migration plan without narrowing the document reader.

### Fixed

- Keep the session ID and context usage readable on narrow screens and clear old context when switching sessions.
- Keep transcript tools available while omitting empty assistant cards and empty tool argument previews.

## [0.4.43] - 2026-12-12

### Fixed

- Show safe failure details, file and section counts and quota warnings for Markdown migration.

## [0.4.42] - 2026-12-12

### Changed

- Show Start migration directly in Memory Documents and read the shared CLI plan on entry. Only explicit actions can start analysis or import.

## [0.4.41] - 2026-12-12

### Added

- Preview Markdown migration in Memory Documents and confirm the exact eligible note batch without deleting source files.

## [0.4.40] - 2026-12-12

### Changed

- Start a combined semantic duplicate scan from one control and show independent code and document statistics.
- Keep the session list width stable while switching between transcripts with and without subagents.


## [0.4.39] - 2026-12-12

### Added

- Show research dependency warnings and experiment notes in Memory.

## [0.4.38] - 2026-12-12

### Added

- Move root context usage to a compact expandable header on all session tabs.

## [0.4.37] - 2026-12-12

### Added

- Show reported context usage, remaining tokens and compaction history for sessions and subagents.

## [0.4.36] - 2026-12-12

### Changed

- Show the standard empty state for unconfigured and empty transcript archives while preserving retryable errors.

## [0.4.35] - 2026-12-12

### Changed

- Separate primary chats and verified native subagents, Run workers and Pool chats. Reclaim the conversation width for chats without children.

## [0.4.34] - 2026-12-12

### Added

- Offer the full reader only for overflowing messages. Add explicit local semantic search for conversations.

## [0.4.33] - 2026-12-12

### Added

- Open a complete transcript message in a full-screen reader. Refresh updated bodies for previously cached message IDs.

## [0.4.32] - 2026-12-12

### Added

- Edit workspace note limits, inspect usage and enable timed migration windows in Memory settings.

## [0.4.31] - 2026-12-12

### Fixed

- Keep all native observer routes available when Memory workspace discovery is enabled.
- Scroll the transcript session list and message feed independently to the bottom of the available pane.

## [0.4.30] - 2026-12-12

### Added

- Discover newly registered Memory projects when workspace discovery is enabled.
- Refresh the visible conversation feed on focus, every 20 seconds and on demand.

## [0.4.29] - 2026-12-12

### Changed

- Read transcripts newest first, automatically load older messages on scroll and search across archived chats.

## [0.4.28] - 2026-12-11

### Changed

- Show workspace-scoped native chat titles and render transcript messages with the Documents Markdown renderer.

## [0.4.27] - 2026-12-11

### Added

- Browse authorized agent transcripts from the Memory workspace.

## [0.4.26] - 2026-12-11

### Fixed

- Show a running duplicate check when its active state prevents a second start.

## [0.4.25] - 2026-12-11

### Fixed

- Accept the configured browser origin for manual duplicate checks through the local Unix gateway.

## [0.4.24] - 2026-12-11

### Changed

- Condense cleanup history and make Memory groups, semantic details and the review queue collapsible.
- Show running jobs and allow an authorized manual duplicate check.

## [0.4.23] - 2026-12-11

### Added

- Show note cleanup models, recent runs and recorded operations on the Memory Index view.

## [0.4.22] - 2026-12-11

### Changed

- Show a full-screen recovery view when Hub is unreachable and restore the current deep link after reconnecting.

## [0.4.21] - 2026-12-11

### Fixed

- Keep document outline rows compact and render GitHub Flavored Markdown tables and footnotes.

## [0.4.20] - 2026-12-11

### Added

- Session Subagents view for the tracked tree, per-agent usage and transcript.
- Memory Duplicates view for summaries, matching groups and semantic check results.

## [0.4.19] - 2026-12-11

### Changed

- Use segmented document filters and immediate label filtering. Add a left outline and active-section tracking to the reader.
- Keep document records out of Notes listings and counters.

### Fixed

- Suppress tooltips during programmatic navigation and dialog focus restoration.

## [0.4.18] - 2026-12-11

### Changed

- Present Memory documents as a compact list and reader with the shared empty-state cards.
- Remove redundant focus highlights on selected tab and agent rows while retaining visible keyboard focus.

## [0.4.17] - 2026-12-11

### Fixed

- Restore the shared selected underline on Memory workspace tabs while keeping focus backgrounds transparent.

## [0.4.16] - 2026-12-11

### Fixed

- Memory workspace tabs keep a transparent background when focused and show keyboard focus with a dotted underline.

## [0.4.15] - 2026-12-11

### Added

- Memory Documents view with filters, Markdown reading, linked sections, backlinks and revision history.

## [0.4.14] - 2026-12-10

### Added

- «Заметки»/"Notes": task status `backlog` (Agent Memory 0.8.7+) in the status filter, badge and board order (after open, before done), and a «В бэклоге»/"Backlog" counter next to open tasks, read from the `N backlog tasks` part of the resident status line (Agent Memory 0.8.8+; older residents show 0).

## [0.4.13] - 2026-12-10

### Added

- Memory: a read-only page for Agent Memory in the sidebar and phone bar. One tab per workspace shows its state (ready, building with percent, phase and counters, failed with the reason while the previous index serves, or not built), last build time and age, chunks, files, commits and index size, embedding model with approximate cost, member repositories with base refs, snapshot revisions and last fetch, Pool source health and build warnings, plus a search box with compact results (rank, role, reference and first lines).
- The Hub server reads the Agent Memory resident socket (`/run/agent-memory/memory.sock`) with read methods only (`status` and `search`; the notes section adds `note_list`, `show` and `review_digest`). Optional `memory` block in `connections.json`: `socket`, `server_uid` and `workspaces` (needed when the resident serves several projects).
- API: `GET /api/v1/memory` and `GET /api/v1/memory/search?workspace=&q=&k=` with the `memory` observation source.
- Memory notes: a «Заметки» section per workspace (`/memory?workspace=NAME&view=notes`) shows the agent notes of Agent Memory 0.8 or newer, read-only. It has counters (live, unverified, stale, open tasks) and per-category chips; a prominent «Непроверенное» queue with its count, the reason each note waits, stale flags and the oldest items from the resident's review digest; and a list filtered by category, state (active, unverified, stale, superseded), label and, for tasks, status and assignee. Rows show state, stale reason, author and model, update date, labels and anchors with their fresh, moved, stale or gone status; opened rows show the text, category fields, every anchor with its excerpt, revisions and supersede links. Tasks show status, priority, assignee and parent. There are no confirm, fix, delete or undo actions. A resident without note methods shows a notice, never an empty list.
- API: `GET /api/v1/memory/notes?workspace=&category=&state=&label=&status=&assignee=&after=&limit=` and `GET /api/v1/memory/notes/digest?workspace=`. The server sends `note_list`, `show` of `note-N` and `review_digest` (without `ack`, and only when the unverified queue is not empty) in addition to `status` and `search`; no note write is reachable. The workspace status carries the counters of the resident's `Notes:` status line.
- Quota: an account whose credential probe fails (Agent Quota 0.5.2 `probe_failures`) shows a prominent badge on its card — «Разлогинен с HH:MM — нужен вход» with the owner's login hint when the provider ended the login, «Ошибка сбора данных: <причина>» with the start time for any other code — and its stale numbers are dimmed instead of reading «Устарело».
- Overview and the terminal UI: one attention row lists the accounts with a failing probe; the terminal Quota page shows `[LOGGED OUT]` / `[FAILING]` and the failure line on the account card. A Quota without the field renders as before.

### Changed

- The `0` to `6` keyboard shortcuts include the Memory page.

### Fixed

- Memory: a status page whose build report is followed by another line (the `Notes:` line of Agent Memory 0.8) no longer reads as «Не собрано»; the report ends at its closing brace.

## [0.4.12] - 2026-12-06

### Fixed

- Quota: pace basis and recent-rate notes use %/мин like the burn line, instead of %/ч.

## [0.4.11] - 2026-12-06

### Added

- Quota: orange «Быстрый темп» window status when the pace projects run-out before reset while usage is still within the even-spend marker; red «Не хватит до сброса» only after the marker is crossed.

## [0.4.10] - 2026-12-06

### Changed

- Quota: window rows name the pace basis and its span (cycle-to-date, with the last 24 h when it differs) instead of «при текущем темпе», and say when evidence is still thin. Uses Agent Quota 0.5.1 rate evidence; older payloads render as before.

## [0.4.9] - 2026-12-06

### Fixed

- Phone layout across all screens: no empty strip above the first card, sparklines scaled to their data, tab rows and tables scroll inside their containers, compact cards and lists, six-column bottom bar, no clipped labels.

## [0.4.8] - 2026-12-06

### Added

- Quota: each account card shows the owner title and the subscription e-mail, organization and plan published by Agent Quota 0.5.1.

## [0.4.7] - 2026-12-06

### Added

- Docker management: start, stop, restart and remove containers; start, stop and restart Compose projects; remove unused images and volumes; prune unused build cache. Nothing is forced; preconditions are re-checked against live state, destructive actions ask for confirmation (typed name for volume removal and project stop).
- Docker build cache tab.

### Changed

- Docker totals: running and stopped containers, RAM wording, image filter sizes match Docker's own totals.
- History skeleton is top-aligned and replaced in place by the first rows.

## [0.4.6] - 2026-12-06

### Changed

- Docker: compose projects and containers as tables; image filters all/used/unused. Sortable columns on every size/date/numeric table; CPU with one decimal.
- History loads with one stable skeleton; empty assistant turns are hidden; quota pace rates keep two significant digits and name the forecast basis.

## [0.4.5] - 2026-12-06

### Changed

- Disk tree: folders with subfolders first, then leaf folders (all with folder icons), and a «Файлы в этой папке» row for files directly in the folder.

## [0.4.4] - 2026-12-06

### Changed

- No focus outlines; short labels never wrap; task statistics as cards with a sort select; balanced disk treemap; one colour per quota pace status; System card always expanded.

## [0.4.3] - 2026-12-06

### Changed

- Secondary details open from an info button in each card header instead of inline disclosures; per-model quota rows removed.
- Loading shows content-shaped skeletons; the disk treemap follows the mockup; the footer is replaced by the version and a connection dot on the sidebar brand.

## [0.4.2] - 2026-12-06

### Changed

- Redesign: dark-only shadcn/ui v4 look with Neutral, Zinc and Stone palettes and Geist fonts; collapsible sidebar; restyled Overview, Sessions, Pools (all nine tabs visible), Quota (inline priority and plan editors), Statistics and System; shadcn empty states everywhere; dependencies updated to latest.

### Added

- System: disk tree with drill-down, hidden-folder switch and rescan; Docker tab with compose projects, images and volumes.
- Hub System API endpoints for the cached root filesystem tree, on-demand disk scans, and read-only Docker inventory and usage.

## [0.3.50] - 2026-12-04

### Removed

- The Worktrees view (web and terminal). Agent Worktree is archived: Hub no longer reads it, its routes, resources and observer dispatch are gone, and old `/worktrees…` URLs fall back to Overview. An archived `worktree` section in `connections.json` is accepted but ignored.

## [0.3.49] - 2026-12-03

### Fixed

- Plan price reads accept Agent Quota responses without `evaluated_at`.

## [0.3.48] - 2026-12-03

### Added

- Quota: the owner can store the monthly subscription price of an account (Agent Quota 0.5.0). Each account card shows «Подписка: $200/мес» or a muted «цена подписки не указана» ("Subscription: $200/mo", "subscription price not set") above its windows, observe-only accounts included. When this Hub is an Agent Quota writer, a small button opens an inline editor with the price in USD per month, an optional note and Save / Clear / Cancel; a concurrent change answers 409, reloads the prices and lets the owner save again. Hub API: `GET /api/v1/quota/plans`, `GET /api/v1/quota/plans/audit`, `POST /api/v1/quota/plans/set`, `POST /api/v1/quota/plans/clear`, with the same origin, header and request-ID checks as the priority routes. An older Agent Quota without the methods leaves the line read-only.

## [0.3.47] - 2026-12-03

### Added

- System tab and Overview system widget: a "Disk" totals card with used space of the total, free space, the used share and other real mounts.

## [0.3.46] - 2026-12-03

### Fixed

- Quota cards with long text no longer widen their column past the page edge.

## [0.3.45] - 2026-12-03

### Fixed

- Quota cards use two explicit columns (works without CSS multi-column support) and keep account order on phones.

## [0.3.44] - 2026-12-03

### Changed

- Quota account cards flow into two columns without row gaps.

## [0.3.43] - 2026-12-03

### Added

- Quota: an account the Agent Quota service marks `observe_only` (0.4.9), the owner's personal Claude subscription, is shown on the Quota page as «Подписка Claude (личная)» with a neutral badge «только наблюдение» ("Claude subscription (personal)", "observe only"; another such provider keeps its provider title and gets the same badge). Its windows, bars and pace text stay on the card, but it is never listed in «Порядок по квоте», gets no pace priority badge there, has no priority editor and is omitted from the Overview quota ranking, counts and run-out forecast. An older service without the field is read as before.

## [0.3.42] - 2026-12-03

### Changed

- «Statistics» (`/stats`) replaces the separate «Model speed» and «Tasks» items in the sidebar and the phone tab bar. A compact tab bar at the top switches between «Model speed» and «Tasks»; the tab lives in the address (`/stats/speed`, `/stats/tasks`, bare `/stats` resolves to speed) and the former `/model-speed` and `/tasks` addresses move to their tab.
- The Tasks table names each column once: numbers are right-aligned in tabular figures with one primary value and a short muted note per cell, the tasks count carries a single line of status counters, tokens read compactly («8,6 тыс.»), columns without a sample (cost, ratings) fold into one note above the table, the model column stays unbroken and pinned while the table scrolls. On a phone the card keeps the count, success, wall time and tokens and opens the other metrics on request.

### Fixed

- Tasks: the per-cell phone captions no longer appear on desktop, the Period and Grouping triggers keep their text on one line, and the outcome counters keep a space between the name and the figure.

## [0.3.41] - 2026-12-03

### Fixed

- The Tasks table lays its metrics out in their own columns on desktop, and durations carry units (s / min / h) instead of an ambiguous "m:ss".

## [0.3.40] - 2026-12-03

### Added

- «Tasks» tab (`/tasks`) with task-level model statistics from the Agent Stats `task_stats` operation: tasks count, success rate, wall, model and tool time percentiles, output and reasoning tokens, cost per task, quota estimates per reset window, outcome breakdown and work-quality medians over 7 or 30 days, grouped by model, model + tier, model + effort or provider + model. The tab reports «not served yet» while Agent Stats answers `unsupported_method`.

## [0.3.39] - 2026-12-03

### Fixed

- A held burn names the shared window that holds it, not a model-scoped one.

## [0.3.38] - 2026-12-03

### Fixed

- Quota cards and the Overview no longer present a burn window that Agent Quota holds as a spending priority. When every longer governing window is on pace (Agent Quota 0.4.7 reports it as `suppressed_burn_window`), the window keeps its balance, reset clock and burn rate, reads «Сдержано» ("Held") in the neutral tone with the line «запас есть, но окно 7 дн. идёт ровно — дожигать не нужно» instead of «Дожечь» and the purple priority line, and ranks with even pace in the Overview. The terminal shows it as `[HELD]`. An older Agent Quota publishes no held window, and nothing changes for it.

## [0.3.37] - 2026-12-03

### Added

- The Overview shows the System totals (CPU, memory, load, processes) with live sparklines and a link to the System tab.

## [0.3.36] - 2026-12-03

### Changed

- The System process table starts with the PID column, followed by the process name.

## [0.3.35] - 2026-12-03

### Fixed

- System tab: process names use the whole "Process" column and truncate only at its edge with a single ellipsis (fixed table layout); on phones the name takes its own full-width line above the numbers, and the sort picker label stays on one line.
- System totals sit in one compact row of four cards on wide screens (2×2 on tablets, one column on phones). The CPU and memory sparklines stretch the available history across the full card width, and a single sample draws a flat line.
- The State column is narrow and muted with short labels: Работает (R), Спит (S/I), Диск (D), Зомби (Z), Остановлен (T). The age column is now "Время работы".

## [0.3.34] - 2026-12-03

### Added

- System tab ("Система"): a readable monitor of the Hub server host. Totals show CPU usage (user/system/idle), load average, memory used/cached/swap and process/thread counts with five-minute CPU and memory sparklines. The process table lists a readable name (a truncated or interpreter `comm` gets its executable or script, e.g. `node · agent-hub server`; the full command line is in the tooltip and details), PID, parent PID, user, %CPU per core over a one-second sample, CPU time, threads, memory, state, age and the owning Agent Run agent with a link to its session. Sort by any column, search by name/user/PID/agent, filter All/Mine/Agents, 200 rows at a time with "show more"; it refreshes about every two seconds while visible and collapses to cards on phones.
- The observer reads the new `system.processes` resource from Linux `/proc` (two samples a second apart, no `ps`/`top`); other platforms answer incompatible and the tab says the monitor is unavailable. Agent attribution comes from Agent Run's agent process view, matched by PID and start time, and extends to descendants through the process tree.

## [0.3.33] - 2026-12-03

### Fixed

- Priority editor options no longer wrap mid-label, and the quota order keeps its badge column visible on phones.
- The binding-window label under a pace badge has no leading separator.

## [0.3.32] - 2026-12-03

### Added

- Quota order: owner priority controls (Agent Quota 0.4.6). Each provider row shows its active rule as a chip
  (`×2 · до 04:59`, «не использовать · навсегда») and an inline editor sets a factor ×0.5–×3, "do not use" or a reset,
  until the provider's reset, for a day or forever, with an optional reason. A stale revision is reported and refreshed;
  the order refreshes after each change. A collapsible change history lists the last 20 audit entries.
- Server: `GET /api/v1/quota/priority`, `GET /api/v1/quota/priority/audit` and `POST /api/v1/quota/priority/{set,clear}`
  proxy Agent Quota's priority methods under the redeem write checks; a stale revision answers 409.

### Changed

- An owner exclusion (`owner_excluded`) reads «исключено владельцем» / "excluded by owner" in the web and the terminal.
- Without write permission in Agent Quota the rules stay visible read-only with a one-line hint.

## [0.3.31] - 2026-12-03

### Fixed

- Quota pace accepts policy 2 from Agent Quota 0.4.4 (optional effective-balance window fields).

## [0.3.30] - 2026-12-03

### Fixed

- Quota order badges identify the binding window of the first eligible model.
- Quota burn rates below 0.01% per minute display the localized threshold.

## [0.3.29] - 2026-12-03

### Changed

- Quota burn is shown in % per minute, and distances from even pace in % instead of percentage points.

## [0.3.28] - 2026-12-03

### Fixed

- The quota order list uses a flex layout: no empty gaps on desktop and model lines wrap on phones.
- Each provider row in the quota order shows one pace badge in a fixed right-hand column; model lines carry no duplicate badges.

## [0.3.27] - 2026-12-03

### Added

- Quotas and Overview render Agent Quota's pace view (`pace_snapshot`, pace schema 1 and policy 1) beside the balance snapshot, in the web UI and the terminal. Each window carries its producer state as a badge with text, so the colour is never the only signal: `Burn first` («Дожечь», spending priority), `Even pace` («Ровно»), `Conserve` («Беречь»), `Exhausted` («Исчерпано») and `No data` («Нет данных»). The line under the bar says why: the percentage points above or below an even burn, what expires unused at the reset («сгорит при сбросе: ~N %»), a run-out before the reset, or the age of unknown evidence with its reset countdown. The independent owner reserve is stated per account («Запас владельца …»: the headroom held today, or the shortfall that blocks new starts), and the quota-only order (usable models first, every exclusion named) leads the Quotas section. Technical details keep the scores and validity. An older Agent Quota without the pace view keeps today's balance forecast; the terminal then notes that the pace view was not provided.

### Changed

- A limit that would expire unused at its reset is a spending priority in a distinct priority colour (`--priority`), with the percent, reset countdown, pace marker and forecast. Amber and red stay reserved for a genuine run-out, exhaustion and a blocked or unverified owner reserve; unknown and expired evidence stays neutral with its age, and never shows as a fault. A badge of the quota-only order holds only while the validity published for it lies ahead.

### Fixed

- With the pace view, the Claude weekly limit at 13% with about nine hours to its reset no longer shows the amber "Medium risk" badge («Средний») and "8 % in reserve": it is a `Burn first` priority with what expires at the reset.

## [0.3.26] - 2026-12-03

### Added

- The agent detail view shows observed background processes and bounded plain-text output tails. Web process reads use the existing session route and the same access checks as transcripts and answers.

## [0.3.25] - 2026-11-30

### Changed

- The undelivered-messages banner is compact: smaller text and icons, tighter padding and a softer background.

## [0.3.24] - 2026-11-29

### Fixed

- Session cards and the session detail header show the reasoning effort next to the model; 0.3.23 changed only the legacy live view.

## [0.3.23] - 2026-11-29

### Changed

- Session rows, the working-now panel and the session header show the launch reasoning effort next to the model (for example `gpt-6.2-sol · medium`).

## [0.3.22] - 2026-11-27

### Changed

- Model speed shows the median with the p10–p90 range; min–max moves to a tooltip because single samples dominate it. Estimated (Codex) speeds are marked with ≈.

### Fixed

- Release builds use this checkout's own workspace packages, so the held-message badge decodes Pool seat fields.

## [0.3.21] - 2026-11-27

### Added

- Waiting sessions and Pool members show a warning badge with the number and oldest timestamp of messages still held by Bridge when Agent Pool reports seat custody.

## [0.3.20] - 2026-11-27

### Fixed

- The phone tab bar labels the worktrees tab "Worktree" instead of an untranslated key.

## [0.3.19] - 2026-11-27

### Fixed

- The iOS Home Screen app uses an opaque status bar, because iOS 26 leaves a translucent-bar web view one status-bar height short of the screen bottom; the phone tab bar keeps its home-indicator padding and uses short labels.

## [0.3.18] - 2026-11-27

### Changed

- On phones, the web app moves section navigation to a bottom tab bar and shows version, connection, refresh, and settings in a compact header.

## [0.3.17] - 2026-11-27

### Fixed

- In the iOS Home Screen app the page now reaches the bottom screen edge instead of stopping one status-bar height short, so the footer sits at the bottom, and the header keeps a small gap below the status bar.

## [0.3.16] - 2026-11-26

### Added

- The web Model speed page reads generation speed and time to first token from Agent Stats, with rolling windows, grouped summaries, and model trends.

## [0.3.15] - 2026-11-26

### Changed

- The Codex credit balance is rounded to two decimals with digit grouping.

## [0.3.14] - 2026-11-26

### Fixed

- The Hub API now carries Agent Quota `credit_balance` through the server projection, so the Codex credit balance actually reaches the Quota card.

## [0.3.13] - 2026-11-26

### Added

- Quota cards show the Codex paid credit balance («Кредиты: 42.50», «без ограничений») from Agent Quota `credit_balance`; absent metadata stays hidden.

## [0.3.12] - 2026-11-26

### Fixed

- Quota cards no longer list spent reset credits (no resets left); the producer still reports them for history.

## [0.3.11] - 2026-11-26

### Changed

- Pool «Участники» renders each member with a readable Run agent exactly like its Sessions row (same component: status, title, model and folder, launch footer, link to the transcript); the separate «Подробнее» blocks are gone. Chat-pool seats now read their Run row too (they name the agent directly, without an owner binding).

## [0.3.10] - 2026-11-26

### Fixed

- The fallback Run read for pool members is projected to the member display shape, so the response no longer drops it.

## [0.3.9] - 2026-11-26

### Fixed

- Pool members read their Run status from the active Run inventory (the same source as Sessions), so live chat-pool members show «Выполняется»/«Ожидает», the model and the run footer; the per-agent read is only a fallback. An unknown runtime is no longer printed.

## [0.3.8] - 2026-11-26

### Added

- Pool «Участники» rows now read like Sessions rows: the linked Run agent's live status leads each member («Выполняется» with a spinner or «Ожидает · 12 мин (с 14:05)»), followed by the role label with the seat profile, the model and runtime, the task, and a launch/finish footer with the run time. Clicking a member opens its session transcript (history tab); seat, admission, join state, Run ID and execution lineage are collapsed under «Подробнее». Members without a linked or readable Run keep a neutral state badge and stay unlinked.
- Pool members carry the linked Run's display row (`status`, `phase`, `phase_started_at`, `idle_seconds`, model and clocks) from the verified Run proof view or a bounded Run read; the field is optional, so older payloads still decode and unlinked members report it as null.

## [0.3.7] - 2026-11-26

### Fixed

- The waiting time starts when the agent actually went idle (observation time minus Run's reported idle time), not at the last idle health check, so «Ожидает · 26 мин (с 18:48)» is consistent.

### Changed

- Working agents show how long the current step has been running and since when: «Выполняется · 12 мин (с 18:30)».
- The row footer shows the launch time and total run time («Запущен 18:30 · работает 44 мин»), or the finish time and duration for finished sessions.

## [0.3.6] - 2026-11-26

### Added

- Session rows now show what each agent is doing before its name: «Выполняется» with a spinning loader while its step runs, «Ожидает · 12 мин (с 14:05)» with the reported wait and start clock when an explicit-finish agent waits to be woken, and the lifecycle badge for finished or failed runs. The same status leads the session detail header, and agents are labelled `name (profile)` with the Run ID kept in the tooltip and details. Run `phase`, `phase_started_at` and `idle_seconds` (plus `profile`) are carried through the server into session lists, Overview «Текущие сессии» and session details; unrecognized phases keep their own neutral label. The web fixture scenario gains a waiting agent.

## [0.3.5] - 2026-11-26

### Changed

- Session transcripts and pool discussions are one continuous, virtualized message feed: newest at the bottom, older history loads on scrolling up without jumping, live messages append with a "New messages ↓" button when reading above. The pager and history window dialog are removed; export moved to Details.
## [0.3.4] - 2026-11-26

### Added

- Held-message alarm can be hidden with a close button. The dismissal is remembered in the browser for one hour and ends early when more messages are held than when it was given.

## [0.3.3] - 2026-11-26

### Fixed

- Held-message alarm: the count now comes from the Bridge observer overview `counts` (unhanded, reserved, invoking, held, review), so a new hold is never missed after a long history, and the per-message list is read newest-first. The list says when it is partial. Messages undelivered for more than 7 days no longer keep the banner red; they appear as a muted «stale» line linking to incidents.

## [0.3.2] - 2026-11-25

### Fixed

- iPhone standalone app: the bottom padding no longer adds the home-indicator inset a second time when iOS already stops the web view above that strip. The inset is measured at runtime (`--web-safe-bottom`), and Settings shows the measured screen, window, insets and gap for diagnosis.

## [0.3.1] - 2026-11-24

### Added

- Held-message alarm: a red banner on every web page (and a red line in the terminal header) when a message accepted by Bridge has waited more than 10 minutes without delivery, with the count, the oldest wait, the harness and attempts per message, and a link to Bridge incidents. The Overview Bridge card shows «Ожидает» in red with the held count. Data comes from Bridge delivery rows (custody `pending`, delivery `unhanded`/`reserved`/`invoking`/`held`/`review`) via `GET /api/v1/bridge/held`; the scan is bounded and says so when history was not fully read.

## [0.3.0] - 2026-11-24

### Added

- Quota: a "Сбросить" / "Reset" button on each group of usable banked resets (web only). It opens a confirmation naming the account, reset, what it refills and its expiry, warns that the action is irreversible, then redeems one credit through Agent Quota and follows the attempt for up to a minute. This is the Hub's first mutating action: `POST /api/v1/quota/redeem` and `GET /api/v1/quota/redeem/:request_id`, same-origin only, guarded by the `X-Agent-Hub-Action: redeem` header, JSON content type, strict validation and a double-submit guard. The native observer and the terminal client stay read-only.

## [0.2.10] - 2026-11-24

### Changed

- Quota reset credits: identical resets are grouped ("3 × Reset"), each group shows its name on one line and scope · expiry on the next, generic provider names are localized, the Overview badge uses a vector icon, and the row is hidden when Quota cannot read the inventory.

## [0.2.9] - 2026-11-24

### Added

- Quota: banked limit resets reported by Agent Quota 0.2.3 — each account card lists usable resets with what they refill and when they expire, the Overview quota rows show a ↺ count badge, and the terminal account rows show the count and soonest expiry. Unknown inventories are shown apart from a known zero.

## [0.2.8] - 2026-11-23

### Changed

- Overview: short blocks first in a compact grid (source health, Sessions counters, Bridge, Quota), the long current-sessions list last; the Quota card shows one slim pace bar per account for its most constraining window (exhausted, soonest forecast exhaustion, lowest remaining, then stale), tapping opens that account on the Quota tab.

## [0.2.7] - 2026-11-23

### Changed

- Quota forecasts show durations of a day or more as days and hours ("2 д 10 ч" instead of "58 ч"); burn rate reads "%/ч" (percentage points of the window per hour).

## [0.2.6] - 2026-11-23

### Fixed

- Installed PWA: the home-indicator inset is applied inside the rail and panes instead of the whole shell, so backgrounds reach the bottom of the area iPadOS gives the web app (the remaining strip below it is system-owned). Overview current sessions show readable titles.

## [0.2.5] - 2026-11-23

### Changed

- Native-feeling PWA on iOS/iPadOS: the installed app reserves exactly the system status-bar inset (plus side and home-indicator insets), the shell is fixed full-screen with no page-level scrolling, bounce or pull-to-refresh (only inner panes scroll, with contained overscroll), no pinch or double-tap zoom, ≥16 px inputs, no tap highlight or callouts on chrome while message text stays selectable.

## [0.2.4] - 2026-11-23

### Fixed

- Pools completed by agreement but not yet closed no longer count as Live. The API adds `state=live|finished` (applied before pagination, `open|closed` kept); web and TUI show them under Finished as «Завершён», separate from «Закрыт», and Live counts agree.

## [0.2.3] - 2026-11-23

### Changed

- iPad-first layout: collapsible sidebar (icon rail on tablets, remembered per device), compact one-line detail header with readable titles and copyable IDs, collapsible session/pool list, and the session history and pool chat as one full-height scroll surface with compact inline tool-call rows, condensed paging and a floating new-messages control.

## [0.2.2] - 2026-11-23

### Added

- Web Quota windows show the TUI's depletion pace: an even-burn marker on the bar, green/amber/red tone, reserve or deficit with exhaustion forecast, burn rate and risk badge; unknown or stale forecasts say so without a marker. Overview shows the earliest window projected to run out before its reset. The pace calculation is shared with the TUI.

## [0.2.1] - 2026-11-23

### Changed

- Web UI redesign after the owner's phone review: page and card padding with safe-area insets, compact top navigation, one source-health strip on Overview (no duplicates), running sessions first, readable account and model names, one compact card per Quota account (window bars, relative resets, models and diagnostics collapsed, Russian labels), cleaner Sessions, Pools, Pool chat and Worktree layouts.

### Added

- Installable PWA: manifests for light and dark, icons incl. maskable and apple-touch-icon, a build-fingerprinted service worker (`/sw.js`) that precaches the app shell and assets, keeps API and SSE network-only, and shows a clear offline state.
- Muted footer with web and server versions, connection state and refresh age; a header "Обновить" indicator when a new service worker is waiting or the server release differs, which activates the update and reloads.

## [0.2.0] - 2026-11-22

### Added

- A read-only Hub server serves the v1 HTTP API, live invalidations and the localized web UI.
- The Linux release archive includes the server, TUI, native observer, web assets, a systemd unit and a connection template.

### Changed

- **Breaking:** The TUI now requires a running compatible `hub-server` for live data. It connects over HTTP using a local Unix socket by default.
- The browser and terminal share the v1 client and presentation helpers. Chat seats can link to a Run session with its reported verification status.

## [0.1.3] - 2026-11-22

### Changed

- Pools tab now matches Sessions: a list on the left with a "Live" section for active pools (running spinner, seat count, latest event, warnings when a member finished or a notice was undeliverable) and a collapsed "Finished" section (`o`) for completed and closed pools; the right pane shows the selected pool's header and its chat history (authors, kinds, multipart messages merged, long bodies expandable, live follow). Private direct-message delivery rows stay hidden from group observers. Sessions rows of chat pool members show their pool name.
- Quota tab shows readable account titles (Claude subscription, Codex (ChatGPT), Z.AI GLM, OpenCode Go, …) with the account ID as a muted subtitle; collector source names moved out of the card header.

## [0.1.2] - 2026-11-19

### Added

- Pools tab: Pool chat v1. Rows and details that report `kind` show `chat pool` or `managed pool (legacy)` and, when `completion_id` is reported, `completed`. A chat pool lists its seats with profile, admission (`pending`/`admitted`/`refused`/`unknown`), join state and Run agent ID; Enter or a click opens that agent in Sessions when it is in the loaded Run inventory. `l` opens the chat agreement (`completion_get` header: result, proposal, roster key, per-seat ballots with Run agent links) or, for managed pools, the existing frozen completion record. A reported `completion_id` is used directly and an explicit `null` reads nothing; without it the ID still comes from the `pool_completed` journal event, which now also recognises the agreement wording. Observers without the new fields keep the previous display. Written against the Pool owner's stated observer fields (`kind`, `completion_id`, and `seat_id`, `run_agent_id`, `profile`, `admission`, `joined` per seat); not yet exercised against a running Pool.

## [0.1.1] - 2026-11-18

### Added

- Release workflow (`.github/workflows/release.yml`): source gate, independent build with `--remap-path-prefix`, `SHA256SUMS`, artifact attestation and draft-verified publication on `vX.Y.Z` tags; `scripts/release.mjs` (prepare, check, notes, package, verify), `scripts/generate-notices.mjs` (reproducible `THIRD_PARTY_NOTICES.md`) and `RELEASING.md`.

### Changed

- Pools tab: closed pools are collapsed by default behind a `Closed · N loaded` header (count stays visible); `o` or a click shows or hides them.

## [0.1.0] - 2026-11-15

First public release: the terminal Hub for Linux x86-64 (standalone executable). The desktop (Tauri) application is retained in the repository but is parked and not released.

### Added

- Terminal interface (OpenTUI on Bun) with read-only views: Run and Bridge overview, Sessions (history, tool calls, exact initial task, export), Agent Pool (members, journal, proposals, votes, deliveries, completion records), Quota and Worktree.
- Quota tab and Overview card: one block per account with progress bars, even-burn marker, reserve/deficit and projected run-out; reads the Agent Quota service directly.
- Worktree tab: project cards with on-disk size, uncommitted changes, merge state and linked Run sessions, backed by `agent-worktree mcp` read calls only.
- Pool group observer socket and frozen completion records.
- Linux defaults: shared Run broker `/run/agent-mcp/api.sock`, host-wide configuration `/etc/agent-hub/connections.json` (Dobi reference-host template in `packaging/etc/agent-hub/`).
- Standalone executable build (`bun scripts/build-binary.mjs` in `terminal/`) embedding Bun 1.4.4, OpenTUI 0.8.2 and the Rust observer.
- `THIRD_PARTY_NOTICES.md` with the license texts of the bundled components.
- Linux CI for the terminal: typecheck, Rust format/clippy/tests, standalone build, Bun and Node suites.

### Changed

- Dependencies updated; `rmcp` 3.9.0 and `tokio` 1.54.1 fix RUSTSEC-2026-0457, -0461, -0462 and -0384 in the observer.

### Removed

- Archived Tasks and IDE sources are denied by the observer; the terminal has no Tasks, IDE or Run info tabs.

[0.4.14]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.14
[0.4.13]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.13
[0.4.12]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.12
[0.4.11]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.11
[0.4.10]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.10
[0.4.9]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.9
[0.4.8]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.8
[0.4.7]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.7
[0.4.6]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.6
[0.4.5]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.5
[0.4.4]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.4
[0.4.3]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.3
[0.4.2]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.2
[0.3.50]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.50
[0.3.49]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.49
[0.3.48]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.48
[0.3.47]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.47
[0.3.46]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.46
[0.3.45]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.45
[0.3.44]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.44
[0.3.43]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.43
[0.3.42]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.42
[0.3.41]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.41
[0.3.40]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.40
[0.3.39]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.39
[0.3.38]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.38
[0.3.37]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.37
[0.3.36]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.36
[0.3.35]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.35
[0.3.34]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.34
[0.3.33]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.33
[0.3.32]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.32
[0.3.31]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.31
[0.3.30]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.30
[0.3.29]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.29
[0.3.28]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.28
[0.3.27]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.27
[0.3.26]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.26
[0.3.25]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.25
[0.3.24]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.24
[0.3.23]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.23
[0.3.22]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.22
[0.3.21]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.21
[0.3.20]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.20
[0.3.19]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.19
[0.3.18]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.18
[0.3.17]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.17
[0.3.16]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.16
[0.3.15]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.15
[0.3.14]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.14
[0.3.13]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.13
[0.3.12]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.12
[0.3.11]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.11
[0.3.10]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.10
[0.3.9]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.9
[0.3.8]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.8
[0.3.7]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.7
[0.3.6]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.6
[0.3.5]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.5
[0.3.4]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.4
[0.3.3]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.3
[0.3.2]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.2
[0.3.1]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.1
[0.3.0]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.3.0
[0.2.10]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.2.10
[0.2.9]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.2.9
[0.2.8]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.2.8
[0.2.7]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.2.7
[0.2.6]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.2.6
[0.2.5]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.2.5
[0.2.4]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.2.4
[0.2.3]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.2.3
[0.2.2]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.2.2
[0.2.1]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.2.1
[0.2.0]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.2.0
[0.1.3]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.1.3
[0.1.2]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.1.2
[0.1.1]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.1.1
[0.1.0]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.1.0

[0.4.15]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.15

[0.4.16]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.16

[0.4.17]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.17

[0.4.18]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.18

[0.4.19]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.19

[0.4.20]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.20

[0.4.21]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.21

[0.4.22]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.22

[0.4.23]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.23

[0.4.24]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.24

[0.4.25]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.25

[0.4.62]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.62
[0.4.61]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.61
[0.4.60]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.60
[0.4.59]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.59
[0.4.58]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.58
[0.4.57]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.57
[0.4.56]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.56
[0.4.55]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.55
[0.4.54]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.54
[0.4.53]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.53
[0.4.52]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.52
[0.4.51]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.51
[0.4.50]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.50
[0.4.49]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.49
[0.4.48]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.48
[0.4.47]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.47
[0.4.46]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.46
[0.4.45]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.45
[0.4.44]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.44
[0.4.43]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.43
[0.4.42]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.42
[0.4.41]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.41
[0.4.40]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.40
[0.4.39]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.39
[0.4.38]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.38
[0.4.37]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.37
[0.4.36]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.36
[0.4.35]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.35
[0.4.34]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.34
[0.4.33]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.33
[0.4.32]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.32
[0.4.31]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.31
[0.4.30]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.30
[0.4.29]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.29
[0.4.28]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.28
[0.4.27]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.27
[0.4.26]: https://github.com/DKotsyuba/agent-hub/releases/tag/v0.4.26
