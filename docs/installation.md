# Installation

Agent Hub provides two installation paths for Linux x86-64 (glibc 2.39 or newer):

- **Standalone terminal client (user-local):** installs only `~/.local/bin/agent-hub` with no `sudo`, no running services, and no changes to shell profiles or system configuration. Use this to try `--demo` or connect to a remote or already-installed Hub server.
- **Full release and system service (host administrator):** installs `hub-server`, `agent-hub-observer`, `agent-hub`, the web interface, connection template and systemd unit under `/opt/agent-hub`. Keep using [Install and activate](configuration.md#install-and-activate) for that deployment.

## User-local terminal install

Run the installer directly:

```sh
curl -fsSL https://raw.githubusercontent.com/DKotsyuba/agent-hub/main/install.sh | bash
```

Or download and inspect the script first:

```sh
curl -fsSLO https://raw.githubusercontent.com/DKotsyuba/agent-hub/main/install.sh
less install.sh
bash install.sh
```

`install.sh` is pinned to the official `DKotsyuba/agent-hub` release:

- Release: `v0.4.62`
- Asset: `agent-hub-0.4.62-linux-x86_64.tar.gz`
- SHA-256: `a44b794ad3ab2e736f73102b507f8a784fdc5115c0ae2e948b687153059fb63a`
- Extracted member: `agent-hub-0.4.62-linux-x86_64/bin/agent-hub`
- Destination: `~/.local/bin/agent-hub`

### Safety guarantees

- Checks that the host is Linux x86-64, `HOME` is an existing absolute directory, and `~/.local`, `~/.local/bin` and `~/.local/bin/agent-hub` are not symlinks or incompatible file types.
- Uses one private (`0700`) staging directory created under `~/.local/bin` (same filesystem as the target) and deletes it on exit or signal.
- Downloads with `curl --disable -fsSL --proto '=https' --tlsv1.2`, ignoring `~/.curlrc` and disallowing non-HTTPS protocols.
- Verifies the pinned SHA-256 checksum before extracting only `agent-hub-0.4.62-linux-x86_64/bin/agent-hub` via `tar -xOzf` and setting mode `0755`.
- Publishes with `ln -T` so existing files and symlinks are never overwritten. Re-running `install.sh` when `~/.local/bin/agent-hub` already contains the identical executable binary succeeds; a symlink, non-regular file, non-executable file or different binary is refused without modifying it.
- Never uses `sudo` and never writes to running services, credentials, configuration files or shell profiles (`~/.bashrc`, `~/.profile`, `~/.zshrc`).

## Verify and try `--demo` separately

Check the installed binary first:

```sh
~/.local/bin/agent-hub --version
```

Expected output: `agent-hub 0.4.62`.

Then launch demonstration mode separately in an interactive terminal:

```sh
~/.local/bin/agent-hub --demo
```

`--demo` requires an interactive TTY (it is not launched by `install.sh`), displays clearly labelled synthetic data, and contacts no services (`q` quits, `?` lists keys).

**Runtime directory:** the standalone `agent-hub` executable extracts its embedded OpenTUI shared library into a private owned directory under `TMPDIR`, `TMP`, `TEMP`, `XDG_RUNTIME_DIR` or `HOME` outside `/tmp` and `/var/tmp` (with group and other write disabled) and removes it on exit. If none of those directories is usable in your environment, set `TMPDIR` to a private owned executable directory outside `/tmp`.

**PATH:** `install.sh` never edits shell startup files. If `~/.local/bin` is not in your `PATH`, either run `~/.local/bin/agent-hub` directly or add `export PATH="$HOME/.local/bin:$PATH"` to your shell profile manually.

## Manual archive install

If you prefer not to run `install.sh`, verify and extract the terminal client directly in a new directory:

```sh
url=https://github.com/DKotsyuba/agent-hub/releases/download/v0.4.62
curl -fsSLO "$url/SHA256SUMS"
curl -fsSLO "$url/agent-hub-0.4.62-linux-x86_64.tar.gz"
sha256sum --check SHA256SUMS
tar -xzf agent-hub-0.4.62-linux-x86_64.tar.gz \
  agent-hub-0.4.62-linux-x86_64/bin/agent-hub
./agent-hub-0.4.62-linux-x86_64/bin/agent-hub --version
./agent-hub-0.4.62-linux-x86_64/bin/agent-hub --demo
```

To install it to `~/.local/bin/agent-hub` without overwriting an existing file, copy it after confirming the path is free:

```sh
mkdir -p ~/.local/bin
cp -n ./agent-hub-0.4.62-linux-x86_64/bin/agent-hub ~/.local/bin/agent-hub
chmod 0755 ~/.local/bin/agent-hub
```

With GitHub CLI installed, you can also verify build provenance before extracting:

```sh
gh attestation verify agent-hub-0.4.62-linux-x86_64.tar.gz --repo DKotsyuba/agent-hub
```

## Full release and system service

`install.sh` installs only the standalone terminal client. It does not install `hub-server`, `agent-hub-observer`, the web interface, `/etc/agent-hub/connections.json` or `agent-hub.service`.

- To connect the user-local terminal client to an existing remote Hub gateway, run `agent-hub --server https://hub.<tailnet>.ts.net` (see [HTTP API and terminal client](api.md#terminal-client)).
- To install the full release and run `hub-server` as a systemd service for live local data, follow [Install and activate](configuration.md#install-and-activate).

## Retry, upgrade and remove

- **Identical retry:** re-running `install.sh` when `~/.local/bin/agent-hub` is already the identical executable `v0.4.62` binary succeeds without overwriting it.
- **Upgrade or replace:** because `install.sh` refuses to overwrite a different existing binary, remove `~/.local/bin/agent-hub` before installing another release.
- **Remove:** delete `~/.local/bin/agent-hub`. No service units, credentials or shell profile entries are created by `install.sh`.
