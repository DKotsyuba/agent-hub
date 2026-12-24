# Configuration

## Connection file

The server looks for its source configuration in this order and uses the first one it finds:

1. `AGENT_HUB_CONFIG`, which must be an absolute path; there is no fallback when it is set.
2. `~/.config/dev.agent-mcp.hub/connections.json`
3. `/etc/agent-hub/connections.json`

With no file, or a file without a `run` section, Run defaults to the shared broker socket `/run/agent-mcp/api.sock` trusted as the socket owner's configured UID, and the server must hold the group that may connect. The template `packaging/etc/agent-hub/connections.json` holds one example host's values: replace every path and UID with those of your installation.

```json
{
  "schema_version": 1,
  "run":    { "socket": "/absolute/path/api.sock", "broker_uid": 1000 },
  "quota":  { "socket": "/absolute/path/quota.sock", "server_uid": 1001 },
  "pool":   { "socket": "/absolute/path/observer.sock", "server_uid": 1000 },
  "memory": { "socket": "/absolute/path/memory.sock", "workspaces": ["project-a", "project-b"] },
  "bridge": { "config": "/absolute/path/interfaces.toml" }
}
```

| Section | Meaning |
| --- | --- |
| `run.socket`, `run.broker_uid` | Agent Run broker socket and the Unix UID that must own it and appear as the connected peer. Without `broker_uid` the same-user private socket policy applies |
| `quota.socket`, `quota.server_uid` | Agent Quota socket and service UID; both are given together. Linux default `/run/agent-quota/quota.sock` |
| `quota.redeem.socket`, `quota.redeem.server_uid` | Optional split for the reset-credit action: `redeem_reset_credit` and `redeem_status` go only to this second Quota socket, owned by the given UID. See [Split redeem endpoint](#split-redeem-endpoint) |
| `pool.socket`, `pool.server_uid` | Agent Pool read-only group observer socket, or `pool.program` and `pool.config` for the owner observer program. Linux default `/run/agent-pool/observer.sock` |
| `memory.socket`, `memory.server_uid`, `memory.workspaces` | Agent Memory resident. The resident lists no workspaces of its own, so a resident that serves several projects needs their names in `workspaces` |
| `bridge.config` | Agent Bridge interfaces configuration; its `[observer]` entry needs a diagnostics-only grant in the running Bridge service |
| `worktree` | Accepted and ignored |

Before using a Unix socket the server checks that the configured UID owns the socket and its directory, that no directory above it is writable by group or others, that the socket is not accessible to others, and that the connected peer has that UID. Socket paths must be absolute. A Run card shows its error code, and a socket or group failure adds a hint.

## Split redeem endpoint

Quota reads (snapshots, reset-credit balances, priority, plan and account names) always use `quota.socket`. When Agent Quota
runs as separate read and write services, add a `redeem` block so that the Hub's only Quota write, redeeming one
banked reset credit, and its status read reach the write service alone:

```json
"quota": {
  "socket": "/run/agent-quota/quota.sock", "server_uid": 1001,
  "redeem": { "socket": "/run/agent-quota-redeem/quota.sock", "server_uid": 1002 }
}
```

- Without `quota.redeem` nothing changes: the action uses `quota.socket` as before and sends no extra query.
- The redeem UID must be nonzero, not the shared service UID 999 and not the ordinary `quota.server_uid`,
  and the redeem socket must be a different path (compared normalized) than `quota.socket`. Both fields are
  required together. A `null`, missing, malformed or non-split block disables the action (`state: "failed"`,
  `reason: "quota_unavailable"`) rather than sending it to `quota.socket`.
- The split socket passes the same checks as the ordinary one: the redeem UID owns the socket and its directory,
  the socket is not accessible to others, and its directory is not writable by group or others.
- Before every split submission the Hub asks that same protected socket for one fresh native snapshot,
  `{version:1, method:"snapshot", accounts:[account]}`, and sends the redeem only when the reply is
  `{version:1, result:{schema_version:2, ...}}` with exactly one row for that account whose `reset_credits`
  are `known`, with a positive `available_count`, a valid `observed_at` and exactly one credit with the
  requested `id`, `usable_now: true` and resets left. Otherwise nothing is sent and the attempt answers
  `state: "failed"`, `reason: "credit_unavailable"` (403 `forbidden` when the protected service refuses the
  Hub, `quota_unavailable` when it cannot be read). The web view of the ordinary snapshot is advisory only.
- The Hub never retries a redeem and never falls back to the ordinary socket when the split endpoint is missing,
  untrusted, refused or silent. The ordinary Quota service therefore needs no write access for this action.
- Other fields in the `quota` section are ignored by the Hub and do not change the ordinary endpoint.

## Environment

| Variable | Use |
| --- | --- |
| `AGENT_HUB_CONFIG` | Explicit connection file path |
| `AGENT_HUB_PUBLIC_ORIGIN` | Public HTTPS origin, required before connecting an HTTPS gateway; also the origin accepted for guarded actions |
| `AGENT_HUB_STATE_DIR` | Directory for the saved disk-tree snapshot outside systemd |
| `TMPDIR`, `TMP`, `TEMP` | Scratch directories for the server and its observer children |
| `STATE_DIRECTORY` | Set by systemd from `StateDirectory=`; preferred over `AGENT_HUB_STATE_DIR` |

API cursor signing keys are process-local: after a restart, older continuations return `stale_boundary` and the client reloads that edge.

Agent Secrets management uses three optional environment settings and a private owner token. See [Agent Secrets](secrets.md).

## Service unit

`server/systemd/agent-hub.service` is the reference unit and ships in the release as `share/systemd/agent-hub.service`. Edit `User`, `Group` and `SupplementaryGroups` for the account that may read your service sockets; the account needs the groups that grant socket access and, for Docker, permission to connect to `/var/run/docker.sock`.

The unit names one example account in `User`, `Group` and `SupplementaryGroups`: set yours before installing it. The account needs the groups that grant socket access and, for Docker, permission to connect to `/var/run/docker.sock`.

The unit creates `/var/lib/agent-hub` (mode `0700`) for persistent disk-scan state, keeps the HTTP socket directory `/run/agent-hub-http` (mode `0750`, owned by the service account) across restarts, and runs `hub-server --unix /run/agent-hub-http/http.sock`. Only the service account and its group can reach that directory.

## Install and activate

These administrator steps are derived from the release layout in `scripts/release.mjs`, the shipped unit and [RELEASING.md](../RELEASING.md#publish-and-activate). They need root, Linux x86-64 with glibc 2.39 or newer, and systemd.

The archive unpacks into `agent-hub-0.4.60-linux-x86_64/` with fixed contents and modes: `bin/agent-hub` and `bin/hub-server` (0755), `libexec/agent-hub-observer` (0755), `share/web/`, `share/systemd/agent-hub.service`, `etc/agent-hub/connections.json`, `LICENSE` and `THIRD_PARTY_NOTICES.md` (0644).

```sh
sha256sum --check SHA256SUMS
sudo mkdir -p /opt/agent-hub
sudo tar -xzf agent-hub-0.4.60-linux-x86_64.tar.gz -C /opt/agent-hub
sudo mv /opt/agent-hub/agent-hub-0.4.60-linux-x86_64 /opt/agent-hub/0.4.60
sudo ln -sfn /opt/agent-hub/0.4.60 /opt/agent-hub/current
sudo install -m 0644 /opt/agent-hub/current/share/systemd/agent-hub.service /etc/systemd/system/agent-hub.service
sudo install -d -m 0755 /etc/agent-hub
sudo install -m 0644 /opt/agent-hub/current/etc/agent-hub/connections.json /etc/agent-hub/connections.json
```

1. Edit `/etc/systemd/system/agent-hub.service`: `User`, `Group`, `SupplementaryGroups`, and a drop-in with `AGENT_HUB_PUBLIC_ORIGIN` if a gateway will be used.
2. Edit `/etc/agent-hub/connections.json` for your sockets and service UIDs (see above). Keep it outside `/opt/agent-hub` so upgrades do not overwrite it.
3. Start the service and check it, as a member of the service group for the second command:

```sh
sudo systemctl daemon-reload && sudo systemctl enable --now agent-hub
curl --unix-socket /run/agent-hub-http/http.sock http://localhost/api/v1/health
/opt/agent-hub/current/bin/agent-hub
```

A ready health answer and the terminal Overview complete the activation. Confirm the source cards show live data rather than an error code.

**Upgrade or roll back:** unpack the other release beside the current one, repoint `current`, install that release's unit again when it differs, then `systemctl daemon-reload && systemctl restart agent-hub`. Repointing `current` alone does not update an installed unit. Keep `/var/lib/agent-hub`.

**Remove:** `systemctl disable --now agent-hub`, delete `/etc/systemd/system/agent-hub.service`, `/opt/agent-hub`, `/etc/agent-hub` and, when the disk-scan history is no longer wanted, `/var/lib/agent-hub`.

Local clients reach the server through the socket and send `Host: localhost`:

```sh
curl --unix-socket /run/agent-hub-http/http.sock http://localhost/api/v1/health
```

## Remote access

The server has no TCP listener in production and no login of its own. To reach the web interface from another device, put a private HTTPS gateway (a tailnet proxy or a reverse proxy) in front of the Unix socket and set `AGENT_HUB_PUBLIC_ORIGIN` to the origin it serves. Access is then decided by that network: grant it only to the identities that should see your agent data, do not expose the gateway to the public Internet, and confirm the socket is unreachable for unrelated local accounts. Guarded actions additionally require the request `Origin` and `Host` to match the configured origins.
