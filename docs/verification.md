# Verification

Tests and screenshots are evidence about the code under test. They are never live-service qualification, and a passing check never implies publication, installation or service activation.

## Kinds of evidence

| Kind | What it proves | What it does not prove |
| --- | --- | --- |
| Contract tests (`npm run test:contract`) | Route validation, DTO decoders, client and view-model behaviour on fixtures | That a live producer answers the same way |
| Server tests (`npm test --workspace agent-hub-server`) | Routes, guards, cursors, SSE, projections against fake sockets | Real socket permissions or producer versions |
| Observer tests (Cargo) | Allowlisted reads, framing, cancellation | Live services |
| Terminal suites (`npm test`, `npm run test:node`) | Views, keys, history, exports on fixtures | Terminal or clipboard behaviour on a real console |
| Release archive smoke (`scripts/smoke-release.py`) | A built archive starts, serves API, SSE, a deep link and the terminal in a PTY with a synthetic producer | An installed systemd deployment |
| Browser checks (`scripts/smoke-browser.mjs`) | The built web interface loads in Chrome | Content of every screen |
| Live qualification | The services on the target machine, their grants and sockets | Anything about other installations |

## What is tested

- The Linux CI gate (`.github/workflows/ci.yml`) runs type checks, contract, server, terminal and observer tests, the release build and the archive smoke on x86-64. It also runs `scripts/check-bridge-only.sh`, which refuses tracked code that writes text into an agent session without Agent Bridge.
- Unit and contract suites cover the quota snapshot and pace views, pool inventory, chat and completion records, session history, initial task and exports, memory notes, documents, duplicates, settings and the absence of the retired migration route, statistics, processes, disk tree, Docker inventory and actions, and every action guard.
- Docker actions are checked for never sending a forced call.

## What is untested or unverified

- Producer reads written against documentation and synthetic fixtures only: `initial_task`, `transcript_exact`, `run_proof_v1`, `inventory_snapshot_v1` and Pool chat v1 have not been exercised against a running producer in the recorded evidence.
- A screen-reader session and OS pasteboard access were never verified.
- Server and terminal client on macOS, on other Linux architectures, and on glibc older than 2.39.
- The Tauri desktop prototype in `src-tauri/` was built and exercised locally on macOS in October 2026; it is parked and its check scripts (`scripts/native-ipc-check.mjs`, `scripts/native-ui-check.mjs`) are not part of the release gate.
- `scripts/browser-check.mjs` targets the earlier hash-routed prototype screens and needs a prepared Chrome and ChromeDriver under the task temporary directory; it is not part of CI.

## Reproducing local checks

Set `TMPDIR`, `TMP`, `TEMP` and `npm_config_cache` to the task temporary directory first. The commands are listed in [AGENTS.md](../AGENTS.md#checks). The release procedure, including `node scripts/release.mjs check` and the extracted-archive smoke, is in [RELEASING.md](../RELEASING.md).
