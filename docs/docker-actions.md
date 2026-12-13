# Docker actions

The web System monitor's Docker tab can start, stop, restart and remove containers, remove images and volumes, and prune unused build cache. Implementation: `server/src/docker.ts`, `src/web/DockerTables.tsx`, `src/web/docker-view.ts`.

## Principles

- Hub never forces anything: no `force=true` on any Docker call. Docker's own conflict refusals are the last line of defence.
- Every action re-reads live Docker state and re-checks its preconditions before it is sent; a target that no longer matches is refused.
- One action at a time per target; a concurrent request for the same target is refused as busy.
- A completed attempt invalidates the inventory cache and writes one structured `docker_action` log line. Request bodies and secrets are never logged.
- The request guard is the authorization boundary: matching `Origin` and `Host`, `Sec-Fetch-Site: same-origin` when sent, `X-Agent-Hub-Docker: 1`, JSON body. Hub adds no login; see [configuration.md](configuration.md#remote-access).

## Request

`POST /api/v1/system/docker/action` with `{ "kind": "container", "op": "stop", "id": "<full container id>" }`.

| Kind | Operation | Docker call | Precondition, re-checked live |
| --- | --- | --- | --- |
| `container` | `start` | start | not running |
| `container` | `stop` | stop with a 10 s timeout | running, restarting or paused |
| `container` | `restart` | restart with a 10 s timeout | exists |
| `container` | `remove` | remove without force or volumes | not running, restarting or paused |
| `project` | `start`, `stop`, `restart` | the container operation for each container with that Compose project label | per container; sequential, one result per container |
| `image` | `remove` | remove without force | no container references the image; with several tags, `tag` must name one and only that tag is removed |
| `volume` | `remove` | remove without force | no container, running or stopped, mounts it |
| `build_cache` | `prune` | build-prune of unused, non-shared cache | `id` must be `*` |

The action deadline is 60 s per mutation; stop and restart give a container 10 s to exit.

## Response

Success is 200 with `ok: true`, one result per target and, for prune, `reclaimed_bytes`. A refusal is 409 with `ok: false` and an error:

| Code | Meaning |
| --- | --- |
| `in_use` | Containers reference the target; their names are returned |
| `multiple_tags` | The image has several tags; pick one |
| `state_changed` | The target no longer matches what was displayed |
| `not_found` | The target does not exist |
| `busy` | An action for the same target is already running |
| `engine_conflict` | Docker refused the operation |

Validation failures return `invalid_request`; guard failures return `forbidden`. A raw Docker message is never shown to the user.

## Interface

- Row buttons are always visible on the right: start, stop, restart, remove. Image and volume rows offer remove only.
- A disabled button explains why, for example which containers use the image or volume.
- Stop, restart, remove and prune open a confirmation. Removing a volume and stopping a project require typing the exact name.
- While an action is pending the row's buttons are disabled; the list refreshes when it completes, and a refusal is shown as a Russian reason.

Tests (`server/test/docker-actions.test.ts`, `src/web/test/docker-actions.test.tsx`) run against a fake socket server and cover each operation, each refusal, the guard, that no forced call is ever sent, cache invalidation and the busy case.
