# Agent Hub

Agent Hub is a dashboard for the coding agents working on your machine: it shows what they are doing, how much model quota is left, and what they learned and stored along the way. It watches the services that already run your agents and changes nothing on its own. Every number is labelled with where it came from, so an unreachable or outdated source is never mistaken for an empty or healthy one.

## What you can do

- **Follow agent sessions.** See live and finished runs with their history, tool calls, results, subagents and child processes, in a browser or in the terminal.
- **Keep an eye on quota.** Check each account's remaining windows, reset times and burn pace before you start more work, and set your own provider priority when a limit would otherwise expire unused.
- **Review agent pools.** Open a pool's members, discussion, proposals, votes and deliveries, and read its completion record.
- **Look inside agent memory.** Search what your agents remembered, triage unverified notes, read their documents, and find duplicate notes and code.
- **Watch the host.** Browse running processes, the disk tree and Docker containers, and see model speed and task statistics.

The web interface and the terminal client show the same data from the same server. The few actions Hub offers, such as starting a duplicate check, importing notes into documents or stopping a container, run only after you choose them and only if the owning service allows it.

## Quick start

You need Linux on x86-64 with glibc 2.39 or newer. Seeing the interface needs no agent service and no root: use a new directory and run the following commands

```sh
url=https://github.com/DKotsyuba/agent-hub/releases/download/v0.4.48
curl -fsSLO "$url/SHA256SUMS"
curl -fsSLO "$url/agent-hub-0.4.48-linux-x86_64.tar.gz"
sha256sum --check SHA256SUMS
tar -xzf agent-hub-0.4.48-linux-x86_64.tar.gz
./agent-hub-0.4.48-linux-x86_64/bin/agent-hub --version
./agent-hub-0.4.48-linux-x86_64/bin/agent-hub --demo
```

Expected first result: `agent-hub 0.4.48`, then the terminal Overview filled with clearly labelled demonstration data (`q` quits, `?` lists keys).

For live data, install the same archive as a service on a machine that runs at least one of Agent Run, Agent Pool, Agent Quota, Agent Memory or Agent Bridge: set the service account and the sockets in the shipped unit and connection template, then enable the unit. The service answers as ready and `bin/agent-hub` opens the Overview with your sessions. Every step is in [Install and activate](docs/configuration.md#install-and-activate).

## How it fits

You delegate a refactor to three agents and leave for an hour. Back at the Overview you see two runs finished and one still working, a pool whose vote is still open, and one account now marked "conserve". You read the finished results, check that the remaining run can complete before the reset, and only then queue the next task. Nothing had to be launched, polled or pieced together by hand.

Hub sits beside services that keep running without it:

- **Sources it reads:** Agent Run (sessions), Agent Pool (pools), Agent Quota (limits and pace), Agent Memory (index, notes, documents, duplicates) and Agent Bridge (deliveries and incidents). Each is optional and can be older or absent; its card then says so.
- **Ways in:** the web interface, the `agent-hub` terminal client, and the versioned HTTP API with a live event stream ([API](docs/api.md)).
- **Remote access:** an optional private HTTPS gateway in front of Hub's local socket. Hub has no login of its own, so access is granted by your network ([configuration](docs/configuration.md)).

## Limits

Releases are built for Linux x86-64 only. Memory, the host monitor and statistics are available in the web interface only. The earlier desktop prototype is not part of the release. See [verification](docs/verification.md) for what is tested and what is not, and [architecture](docs/architecture.md) to build from source.

## Documentation

- [Documentation map](docs/index.md)
- [Architecture](docs/architecture.md): components, data flow, local setup, platform limits
- [Configuration](docs/configuration.md): install and activate, connections, service unit, gateway, environment
- [HTTP API and terminal client](docs/api.md): routes, examples, actions, command-line options
- [Source read contracts](docs/sources.md): what Hub reads from each service
- [Docker actions](docs/docker-actions.md): the guarded container, image and volume controls
- [Verification](docs/verification.md): checks, evidence and untested areas
- [Server details](server/README.md) and [terminal client details](terminal/README.md)
- [Releasing](RELEASING.md) and [changelog](CHANGELOG.md)
- [License](LICENSE), [third-party notices](THIRD_PARTY_NOTICES.md), [Linux third-party material](docs/third-party-linux.md), [shadcn license](docs/SHADCN-LICENSE.md)
