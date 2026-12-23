# Agent Hub documentation

| Page | What it covers |
| --- | --- |
| [Architecture](architecture.md) | Components, how data flows from services to the screen, local setup, platform limits |
| [Configuration](configuration.md) | Install and activate a release, the connection file, environment variables, the systemd unit, remote access |
| [HTTP API and terminal client](api.md) | Read routes, examples, live events, guarded actions, command-line options, fixtures |
| [Source read contracts](sources.md) | What Hub reads from Agent Run, Pool, Quota, Memory, Bridge and the host |
| [Docker actions](docker-actions.md) | The container, image, volume and build-cache controls and their refusals |
| [Agent Secrets](secrets.md) | Vault setup and access, grants, allowed domains, the route contract |
| [Verification](verification.md) | Available checks, what they prove, and what remains untested |
| [Dependencies](dependencies.md) | Provenance record of third-party dependencies |
| [Third-party Linux material](third-party-linux.md) | Licenses bundled with the release |
| [SHADCN-LICENSE.md](SHADCN-LICENSE.md) and [shadcn-provenance.json](shadcn-provenance.json) | shadcn/ui license and component hashes |

Outside this directory: [server README](../server/README.md), [terminal README](../terminal/README.md), [client README](../packages/client/README.md), [view-model README](../packages/view-model/README.md), [RELEASING.md](../RELEASING.md), [CHANGELOG.md](../CHANGELOG.md).

## Supported and unsupported

- Supported: Linux x86-64 with glibc 2.39 or newer, release 0.4.60.
- Source-only: building and running the server and terminal client on other platforms is untested.
- Parked: the Tauri desktop prototype in `src-tauri/` and its native check scripts.
- Not read any more: Agent Worktree. A `worktree` section in the connection file is accepted and ignored.
