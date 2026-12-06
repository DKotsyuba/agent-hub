# Hub Docker tab: management actions (0.4.7)

Owner request (Russian, verbatim gist): "carefully add management to the Docker view: stop containers, delete images,
delete volumes — with protection and confirmation; e.g. a volume cannot be deleted while a container uses it. Work out
all this logic; neat action buttons on the right of each row."

Repository: /home/pluto/projects/worktrees/agent-hub/redesign-ui (branch redesign-ui, HEAD 096b021).
Server: Bun/TS `server/src` (`docker.ts`, `http.ts`). Web: React 19 + shadcn (`src/web/DockerTables.tsx`,
`src/web/docker-view.ts`, `src/web/system.tsx`, `src/web/system-data.ts`, text catalog via `useWebText().label`).

## Threat model / principles

- Hub listens on a private tailnet; the existing mutation guard (`mutationBody` in `http.ts`: explicit same Origin,
  `sec-fetch-site` same-origin, a fixed custom header, JSON body, size limit) is the authorization boundary. Reuse it
  with a new header/value pair (e.g. `x-agent-hub-docker: 1`).
- Hub never forces anything: no `force=true` on any Docker call. Docker's own conflict refusals are the last line of
  defence; Hub pre-checks only to explain *why* before the user clicks.
- Every action re-reads live Docker state at execution time and re-checks preconditions (TOCTOU). The client sends the
  identity it saw (`id`) and the server refuses if it no longer matches.
- One action at a time per target (in-process lock keyed by kind+id); a second concurrent request gets `busy`.
- After an action, invalidate the 5 s inventory cache so the next read is fresh.
- Every action is logged to stdout/journal as one structured line: action, target id/name, outcome, Docker status.
  No request bodies or env/secrets.

## Server contract

Snapshot additions (`GET /api/v1/system/docker`):
- container: `id` (full container id), `state` (`running|exited|paused|restarting|created|dead`), keep existing fields.
- image: `id` already present; add `tags: string[]` (all RepoTags of that id) and `in_use_by: string[]`
  (container names, running or stopped, that reference this image id).
- volume: add `in_use_by` semantics: `containers` already lists names; make sure it includes STOPPED containers too
  (Docker refuses to remove a volume referenced by a stopped container).
- new `build_cache: { total_bytes, reclaimable_bytes, entries: [{ id, type, description, size_bytes, in_use, shared,
  last_used_at_ms }] }` from `/system/df` BuildCache (bounded to the 256 largest entries).
- totals: unchanged keys; the web derives filter chips from them (see Web).

`POST /api/v1/system/docker/action`, body `{ "kind": ..., "op": ..., "id": "<full id or volume name>" }`:

| kind | op | Docker call | Precondition (re-checked live) |
| --- | --- | --- | --- |
| container | start | POST /containers/{id}/start | state not running |
| container | stop | POST /containers/{id}/stop?t=10 | state running/restarting/paused |
| container | restart | POST /containers/{id}/restart?t=10 | exists |
| container | remove | DELETE /containers/{id}?v=false&force=false | state not running/restarting/paused |
| project | start/stop/restart | the container op for every container of the Compose project label (id = project name; `""` not allowed) | per container as above; best-effort sequential, report per-container results |
| image | remove | DELETE /images/{id}?force=false&noprune=false | no container (running or stopped) references the id; refuse with `in_use` + names. If the id has more than one tag, refuse with `multiple_tags` unless body has `"tag": "<one of its tags>"`, then DELETE /images/{tag} (untag only) |
| volume | remove | DELETE /volumes/{name}?force=false | no container (running or stopped) mounts it; refuse `in_use` + names |
| build_cache | prune | POST /build/prune (no `all`) — removes only unused, non-shared-with-active cache | none; id must be `"*"` |

Response 200: `{ ok: true, results: [{ target, outcome: "done" }], reclaimed_bytes?: number }`.
Refusal (HTTP 409): `{ ok: false, error: "in_use"|"multiple_tags"|"state_changed"|"not_found"|"busy"|"engine_conflict",
detail: { containers?: string[], tags?: string[] } }`. Docker 404 → `not_found`; Docker 409 → `engine_conflict`
(never retried with force). Validation failures → existing `invalid_request`; guard failures → existing `forbidden`.
Docker request timeout for actions: 60 s (stop can take 10 s+), not the 5 s read timeout. Ids validated with
`^[a-f0-9]{12,64}$` (containers/images as full ids) and volume names `^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$`.

Tests (bun test, existing style, fake socket server): each op happy path; each refusal; guard (missing header/origin)
rejected; no `force=true` ever sent; cache invalidated after an action; concurrent same-target → busy.

## Web

Labels/cards (owner found the numbers unclear):
- "Контейнеры 13 / 0" → value "13 запущено", hint "0 остановлено".
- "Память" → "Оперативная память" (hint: "занято контейнерами").
- Images card hint stays "Можно освободить · X" (Docker's reclaimable).
- Image filter chips: "Все" = totals.images_bytes, "Неиспользуемые" = totals.images_reclaimable_bytes,
  "Используемые" = images_bytes − reclaimable. Add an info tooltip on the chips row: "Общие слои считаются один раз,
  поэтому сумма строк таблицы больше".
- New tab "Кэш сборки · N" next to Тома: table of entries (description, type, size, last used, in use), sortable like
  the others; a "Очистить неиспользуемый" button in the tab header (prune, confirm dialog).

Row actions (right-most column, header without text, sr-only "Действия"):
- Small ghost icon buttons (lucide) with tooltip; hidden-until-hover on desktop is NOT wanted — always visible,
  muted color, full color on hover. Icons: Play (start), Square (stop), RotateCw (restart), Trash2 (remove).
- Project rows: start/stop/restart for the whole project. Container rows: start/stop/restart/remove (remove only when
  not running). Image rows: remove. Volume rows: remove.
- Disabled state with a tooltip explaining why (e.g. "Используется: api, worker" for an in-use image/volume,
  "Сначала остановите контейнер" for remove on a running container).
- Confirmation: shadcn AlertDialog for stop/restart/remove/prune, text says what happens and what is lost.
  Volume removal and project stop require typing the exact name to enable the destructive button (data loss / outage).
  Start needs no confirmation.
- While pending: spinner in the button, row buttons disabled. On success: toast-like inline status + immediate refetch.
  On refusal: show the server's reason in Russian (map error codes), never a raw Docker message.
- Keyboard and screen reader: buttons have aria-labels with the target name.
- Add all new strings to the text catalog (Russian and English, matching existing pattern).
- Respect global rules already in the app: no focus outlines, nowrap labels, dark theme tokens, skeletons unchanged.

Tests: view-model/unit tests for disabled-reason logic and chip totals; component test that remove-volume requires
typed name; fixture (`system-fixture.ts`) extended with ids, states, in_use_by, build cache.
