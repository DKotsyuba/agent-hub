# Architecture

## Components

```text
Browser, terminal client, HTTP client
  -> hub-server (Bun, private Unix HTTP socket)
       -> agent-hub-observer (Rust, one finite process per read)
            -> Agent Run, Agent Pool, Agent Quota, Bridge observer sockets
            -> local process, disk and Docker collectors
       -> Agent Memory socket (read methods plus the guarded start, settings and task priority calls)
       -> Agent Quota socket (guarded reset-credit, priority, plan and account name calls)
```

| Part | Location | Responsibility |
| --- | --- | --- |
| Server | `server/src/` | HTTP routes, Host and Origin validation, read coalescing and admission, signed pagination cursors, SSE scheduling, static assets. Entry point `main.ts` |
| Observer | `server/observer/` | Allowlisted one-shot reads. The server starts a process per read, sends one `{resource, params}` JSON line and validates one `ReadResponse` line back. `unsafe_code = "forbid"` |
| Domain | `packages/domain/` | The API contract: route table, DTOs, runtime validators, error codes |
| Client | `packages/client/` | Typed GET and SSE transport for browser and Bun, fixture transport |
| View model | `packages/view-model/` | Pure grouping, verification and presentation helpers shared by both clients |
| Web | `src/web/` | React 19, shadcn/ui, Tailwind and Vite; routes `/`, `/sessions`, `/pools`, `/quota`, statistics, `/system`, `/memory` |
| Terminal | `terminal/` | OpenTUI client over the same HTTP API; it never starts an observer |

Hub owns no execution database and no scheduler. Every value carries its source, the producer's time when reported and Hub's observation time. A first page is not a total; coverage is part of the response.

## Evidence rules

- Unknown is not empty, zero or failed. Each source reports its own outcome: empty, partial, stale, incompatible or unavailable.
- Content shown or copied as complete (results, initial tasks, exports, completion records) is paged, assembled and checked against its execution, revision or SHA-256 first. When a check fails, the text is withheld with a reason.
- Legacy Agent Run pools and standalone Agent Pool are separate namespaces and are never merged.
- An older producer keeps working: a read that needs a newer capability is sent only when the capability is advertised.

## Local setup

Prerequisites: Node 26.13 (root manifest requires 24 or newer), Bun 1.4.4, Rust 1.101.0 from `rust-toolchain.toml`, an offline npm and Cargo cache prepared by the repository owner.

```sh
npm ci --ignore-scripts
cargo fetch --locked --manifest-path server/observer/Cargo.toml
npm run observer:build
npm run web:build
bun --no-install server/src/main.ts --dev-loopback 4173
```

`--dev-loopback PORT` binds `127.0.0.1` only and expects a matching `Host` header. `--unix /absolute/socket` is the production mode; the socket's parent directory must be owned by the invoking user and primary group with mode `0750`. From source the server finds the observer in the Cargo debug target (respecting `CARGO_TARGET_DIR`) and serves `dist/`.

Without any agent service, two paths show the interface with synthetic data:

```sh
npm run terminal -- --demo            # terminal client, labelled demonstration data
npm run fixtures -- populated 4180    # loopback fixture API, see api.md
```

Checks are listed in [AGENTS.md](../AGENTS.md) and explained in [verification.md](verification.md).

## Platform support

| Platform | Status |
| --- | --- |
| Linux x86-64, glibc 2.39 or newer | Supported; the only release target |
| Linux on other architectures | Untested |
| macOS | Untested for the server and terminal client. The Tauri desktop prototype was built and exercised locally there in October 2026 and is now parked |
| Windows | Not supported |

The compiled server resolves `libexec/agent-hub-observer` and `share/web` relative to its own release directory, so a deployment needs no Bun, npm or Rust. The terminal executable extracts its OpenTUI library into an owned runtime directory at startup and removes it on exit.
