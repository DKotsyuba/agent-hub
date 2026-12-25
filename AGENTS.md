# Agent Hub

Agent Hub is an observation server with a web interface and a terminal client. Its only writes are the explicitly authorized, guarded actions listed below. Repository prose and code comments are English; product strings are localized English and Russian. Start with [docs/index.md](docs/index.md); the [architecture](docs/architecture.md) page names every package below.

## Constraints to preserve

- Default scope is observation; do not describe Hub as read-only without naming the actions. The application must not launch agents or models, mutate pools, change service configuration or add placeholder management buttons. No agent launches, task generation, runtime control or worktree mutations.
- Authorized actions are the only writes, each behind the same-origin mutation guard in `server/src/http.ts`: the web Quota reset-credit redemption (`server/src/redeem.ts`), owner quota priority (provider rules and model switches), plan and account name controls (`server/src/priority.ts`, `server/src/plan.ts`, `server/src/label.ts`), Docker actions (`server/src/docker.ts`), the Agent Memory duplicate-check start, workspace settings (`server/src/settings.ts`), task priority (`server/src/note-priority.ts`, the only note write: `note_update` of a task's `priority` field), and optional token-gated Agent Secrets create, rotate, grant, allowed-domains change and revoke (`server/src/secrets.ts`). Markdown migration has no Hub route or screen; the project CLI alone owns it, and timed note write rate limits are switched only by that CLI, never from Hub. Each is sent only on an explicit user action, at most once, and the producer alone decides whether it is allowed. Never trigger one automatically, retry it, or send it from a test against a real resident.
- The observer (`server/observer/`) and the terminal client are read-only; every action starts from the web interface.
- A failed live source never becomes demonstration data. Demo and fixture modes require an explicit selection.
- Preserve the split list/detail layout at widths of 1024 px and above, full-screen details with Back below that, and browser Back/Forward behaviour. Read the document-code skill and the relevant frontend skills. Document first-party named declarations.
- Root owns `package.json`, the lockfile, Vite and TypeScript configuration, test automation and dependency provenance. Do not install, fetch or upgrade packages or browsers, alter manifests, start a dev server, or edit the generated `src/components/ui` shadcn sources. Use the prepared `node_modules` and the offline Cargo cache.
- Temporary files, caches, browser profiles, logs and screenshots belong under the designated task temporary directory. Set `TMPDIR`, `TMP`, `TEMP` and `npm_config_cache` to it; never use `/tmp`. The terminal client needs an owned executable temporary directory outside `/tmp`.
- No push, merge, application installation, service restart or live configuration change is implicit. Root coordinates source checkpoints and reviewed activation. Preserve other contributors' changes.

## Layout

| Path | Role |
| --- | --- |
| `server/src/main.ts` | Bun entry point: `hub-server --unix /absolute/socket` or `--dev-loopback PORT` |
| `server/src/http.ts` | HTTP routing, Host/Origin validation, mutation guard, static assets |
| `server/src/reads.ts`, `projection.ts`, `observations.ts`, `events.ts`, `cursor.ts` | Observer reads, coalescing, API projection, SSE, signed cursors |
| `server/src/run.ts`, `pool.ts`, `tasks.ts`, `quota-control.ts`, `plan.ts`, `priority.ts`, `label.ts`, `redeem.ts` | Run sessions, pools, statistics, Quota reads and guarded writes |
| `server/src/memory*.ts`, `transcripts.ts` | Agent Memory reads, duplicate check start, settings, transcripts |
| `server/src/secrets.ts` | Owner token verification and narrow Agent Secrets Unix socket exchange for web metadata, audit and management |
| `server/src/system.ts`, `disk-tree.ts`, `docker.ts` | Processes, disk tree, Docker inventory and actions |
| `server/observer/` | Rust crate `agent-hub-observer`: finite one-shot reads over the Run, Pool, Quota and Bridge sockets and local collectors (`unsafe_code = "forbid"`) |
| `server/systemd/agent-hub.service` | Reference unit shipped in the release |
| `packages/domain/` | `@agent-hub/domain`: API routes, DTOs, runtime validators, cursors, error codes. The wire contract is `src/routes.ts` |
| `packages/client/` | `@agent-hub/client`: typed HTTP and SSE client, Unix socket transport, fixture fetch; `fixtures/serve.mjs` is the fixture service |
| `packages/view-model/` | `@agent-hub/view-model`: pure presentation logic shared by web and terminal |
| `terminal/` | `agent-hub-terminal`: OpenTUI client (`src/hub.ts` draws; `src/main.ts` parses arguments) |
| `src/web/` | React web interface; `src/App.tsx` holds navigation |
| `src/live/protocol.ts` | Producer payload validators shared by the server |
| `src/components/ui`, `src/pwa/` | Unmodified shadcn/ui registry sources; service worker build |
| `src-tauri/` | Parked desktop prototype; not part of the release |
| `packaging/etc/agent-hub/connections.json` | Connection template shipped in the release |
| `scripts/` | Release build, notices, release smoke, browser and native checks |
| `.github/workflows/` | `ci.yml` (Linux x86_64 gate), `release.yml` |

## Checks

With Node 26.13, Bun 1.4.4 and Rust 1.101.0 pinned (`rust-toolchain.toml`), after `npm ci --ignore-scripts` and `cargo fetch --locked --manifest-path server/observer/Cargo.toml`:

```sh
sh scripts/check-bridge-only.sh
npm run typecheck && npm run typecheck --workspace agent-hub-terminal
npm run test:contract
npm test --workspace agent-hub-server
npm run observer:build
npm test --workspace agent-hub-terminal && npm run test:node --workspace agent-hub-terminal
npm run build:release -- "$TMPDIR/payload"
```

`sh scripts/check-bridge-only.sh` refuses tracked code that writes text into an agent session without Agent Bridge; reviewed exceptions live in `bridge-only.allow`.

Observer lint and tests, matching CI:

```sh
cargo fmt --manifest-path server/observer/Cargo.toml --check
cargo clippy --manifest-path server/observer/Cargo.toml --offline --locked --all-targets -- -D warnings
cargo nextest run --manifest-path server/observer/Cargo.toml -p agent-hub-observer --offline --locked
```

Run the narrowest relevant filter while iterating and the full set once at the end. Tests use isolated fixtures, never a live service. Prototype UI checks are `npm run build`, `npm run preview` and `npm run test:browser` with a prepared Chrome and ChromeDriver (`scripts/browser-support.mjs`); screenshots and test results are evidence, never live-service qualification. See [docs/verification.md](docs/verification.md).

## Runbooks

- Build, verify, publish and activate a release: [RELEASING.md](RELEASING.md).
- Install, activate, upgrade or remove a release: [docs/configuration.md](docs/configuration.md#install-and-activate).
- Add or change an API route: update `API_ROUTES` and `API_RESPONSES` in `packages/domain/src/routes.ts`, the server handler, a fixture scenario, and [docs/api.md](docs/api.md).
- Add a guarded action: reuse the mutation guard in `server/src/http.ts`, re-read live state before sending, log one structured line, and document it in [docs/api.md](docs/api.md).
- Read a new producer capability: gate the read on the advertised capability, keep the older path working, and record the contract in [docs/sources.md](docs/sources.md).
