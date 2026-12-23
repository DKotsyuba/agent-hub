# Agent Secrets

The optional Secrets page lets the owner manage vault access, view metadata and audit history, create and rotate secrets, replace UID grants, set the domains a key can be sent to and revoke a secret. Agent Secrets owns the vault, sessions and grants. Hub provides the web interface and forwards a fixed set of operations. The terminal client and observer have no access to this route.

## Deployment and configuration

Hub needs [Agent Secrets](https://github.com/DKotsyuba/agent-secrets) **0.1.4** or later; use 0.2.1, the first public release, for a new installation. The daemon enforces the disabled status of legacy protected records. Allowed domains need 0.2.0 or later, which has the marker proxy. Deploy the Hub release that knows about allowed domains **before** upgrading Agent Secrets to that version: Hub 0.4.57 and earlier reject its metadata and audit replies and show the service as unavailable. After the upgrade, add domains to each key, because a key without domains cannot be used. Retire all older Hub instances before activating the vault. Run both services on one Linux host under separate Unix UIDs. Hub must run as the owner UID configured in Agent Secrets, with permission to connect to its socket. Only the owner peer UID may use the vault and Hub operations.

| Hub environment setting | Required value |
| --- | --- |
| `AGENT_HUB_SECRETS_SOCKET` | Absolute path to the Agent Secrets Unix socket |
| `AGENT_HUB_SECRETS_SERVER_UID` | Numeric Unix UID of the Agent Secrets service |
| `AGENT_HUB_SECRETS_TOKEN_FILE` | Optional absolute canonical path to the Hub owner token file for legacy access and activation. |

Hub checks the socket and its immediate directory against the service UID, then checks the UID of the actual connected peer before sending data. The socket must deny access to other users through its mode bits. Its parent directory must deny writes by group and other users.

## First-time setup and migration

1. For a fresh installation, start the configured Agent Secrets service with a clean state directory and omit `--key-file`. The service starts with the vault uninitialized and locked. An existing legacy installation can use the same pairing flow to migrate its entries and grants.
2. As the configured owner, run `agent-secrets init` in a local interactive terminal. The command displays a one-use pairing code valid for 10 minutes.
3. Open Secrets on the private HTTPS gateway using a consistent hostname. Enter the pairing code, save and re-enter the browser-generated recovery code, then enroll a discoverable PRF-capable passkey to finish setup. The pairing ticket is valid for 15 minutes. If setup is cancelled or expires, run `agent-secrets init` again and use the new code.

Agent Secrets generates the vault keys during setup. The socket and service UID are the only Hub settings required for pairing. The setup code and ticket expire on daemon restart. Save the recovery code somewhere secure outside Hub. Anyone with the recovery code and access to the interface can unlock the vault. Losing all enrolled passkeys and the recovery code can permanently prevent access.

## Vault access

If the vault status request is refused in an installed Hub app, open the same private HTTPS address in a browser tab and select **Check vault status**. If the refusal persists, check that the gateway forwards the browser's `Origin` and uses the configured Host mapping. The status check runs before Hub verifies any owner token, passkey or recovery code.

Agent Secrets atomically creates a fresh vault data key wrapped independently for passkey and recovery access. In this format the service starts locked and ignores any remaining legacy master key. The legacy Hub token stops working immediately. Unlock verifies the submitted key even while the vault is already open.

Vault sessions last at most 12 hours. Signing out revokes the current session. Locking the vault revokes all sessions and stops new agent access. Removing a passkey or replacing the recovery code revokes all other sessions. Keep at least one passkey enrolled. Store a replacement recovery code securely before submitting the change.

The tab can retain the legacy token in legacy mode or the opaque session in passkey mode in the current origin's session storage. Same-origin scripts can read this storage and browsers can copy it to another tab or restore it later. Closing a tab does not revoke a session. Keep pairing codes, setup tickets, PRF output, derived keys and recovery codes out of browser storage. Keep credentials and request bodies out of URLs, logs and diagnostics, including at the HTTPS gateway.

Agent Secrets authorizes local agent access by Unix UID while open. Project names organize entries and confer no access. Agents that share a Unix UID share the same secret grants regardless of project. An empty UID list grants access only to the owner. With the version that has allowed domains, this holds only in legacy mode: in passkey mode the owner UID has no implicit access to keys, so an empty list means no process can use the key. Existing protected entries remain encrypted and disabled. Only the owner can list or revoke these entries. Their names stay reserved until revocation. Hub handles values in submission memory for create and rotate and omits them from responses, logs, URLs and storage.

### How processes use keys

With the Agent Secrets version that has allowed domains, a process never receives a key's value. `agent-secrets run` puts an inert placeholder in the environment variable, and the Agent Secrets proxy inserts the value only into HTTPS and secure WebSocket (`wss`) requests to the domains the owner allowed for that key. A key with no domains cannot be used. By default the proxy inserts values outside request bodies and WebSocket messages; the per-key `body` switch also allows substitution in request bodies and in messages the client sends over WebSocket. Older Agent Secrets versions, including 0.1.4, do not provide this protection.

Hub offers domain editing only after the metadata list shows that the producer supports it. An empty vault reveals nothing, so the create form gains the domain fields once a listed key carries them. A key without the fields means the producer does not support domains; an empty `domains` array means none are set.

A domain is an exact lowercase ASCII host name (punycode for international names) with at least one dot and a final label that starts with a letter: no scheme, port, path, IP address or final dot. With Agent Secrets 0.2.1 or later, `*.example.com` allows every host exactly one label below `example.com`, but not `example.com` itself; version 0.2.0 refuses it. The name after `*.` needs a dot of its own. Each name is at most 253 characters with labels of at most 63, and a key has at most 32 unique names.

### Legacy token access

Existing legacy deployments can continue to use their configured owner token for management and passkey activation. Hub reads the token from a regular file owned by the Hub account, with mode `0600` and one line of 64 random lowercase hex characters. Hub refuses symlinks. This file is separate from the legacy vault master key.

### Passkey derivation v1

Use the browser's default relying party ID (the current host). The credential identifier is the lowercase hexadecimal SHA-256 digest of the credential's `rawId` bytes. It identifies a slot and provides no proof of possession.

1. Supply the UTF-8 bytes of `agent-hub:agent-secrets:vault-prf:v1` as WebAuthn `prf.eval.first`.
2. Require an actual 32-byte `prf.results.first`. A capability flag alone is insufficient.
3. Import those bytes as raw HKDF input key material. Derive 256 bits using SHA-256, the UTF-8 salt `agent-hub:agent-secrets:vault-hkdf-salt:v1` and the UTF-8 info `agent-hub:agent-secrets:vault-unlock-key:v1`.
4. Encode the derived bytes as lowercase hex. Only the derived key or recovery code is needed to unlock. Both travel over private same-origin HTTPS to Hub and the verified local socket to Agent Secrets. Neither service needs a WebAuthn public key or assertion for this protocol.

## HTTP contract

Send a same-origin `POST /api/v1/secrets` with no query, an explicit `Origin` and `Content-Type: application/json`. If present, `Sec-Fetch-Site` must be `same-origin`. These checks apply even without a token. Hub rejects unknown operations and extra fields. Responses have `Cache-Control: no-store`. Successful responses use HTTP 200 and `{ "ok": true, "data": … }`.

Both browser clients use `mode: 'same-origin'`, `redirect: 'error'` and `referrerPolicy: 'strict-origin'` on this route. The referrer policy lets the browser send the required `Origin` while limiting the `Referer` to the origin and suppressing it on downgrade.

The proof column specifies the `X-Secrets-Token` header. Tokens, sessions, setup tickets, identifiers, keys and recovery codes are each exactly 64 lowercase hex characters. Enrollment fields must be nonzero and pairwise distinct. Pairing codes sent over HTTP are exactly 16 lowercase hex characters. The browser removes spaces and hyphens and lowercases the terminal code before sending it.

| Request object | Proof | Success data |
| --- | --- | --- |
| `{"op":"vault_status"}` | None | `{"mode":"uninitialized"\|"legacy"\|"passkey","locked":boolean}` |
| `{"op":"vault_pair","code":string}` | None | `{"ticket":string,"expires_in":900}` |
| `{"op":"vault_setup","id":string,"key":string,"recovery":string}` | Setup ticket | `{"session":string}` |
| `{"op":"vault_unlock","key":string}` | None | `{"session":string}` for a valid derived key or recovery code |
| `{"op":"vault_activate","id":string,"key":string,"recovery":string}` | Legacy token | `{"session":string}` |
| `{"op":"vault_keys"}` | Session | `{"ids":string[]}` with one to eight passkey identifiers |
| `{"op":"vault_add","id":string,"key":string}` | Session | `{"done":true}` |
| `{"op":"vault_remove","id":string}` | Session | `{"done":true}` |
| `{"op":"vault_recovery","recovery":string}` | Session | `{"done":true}` |
| `{"op":"vault_logout"}` | Session | `{"done":true}` |
| `{"op":"vault_lock"}` | Session | `{"done":true}` |

The following operations require the legacy token in legacy mode or a session in passkey mode.

| Request object | Success data |
| --- | --- |
| `{"op":"list"}` | Array of metadata objects |
| `{"op":"audit"}` | Newest-first entries with `at` (Unix seconds), `uid`, `op`, `name` (nullable) and `ok`; use records can add `domain`, `reason` (a refusal code) and `count` (identical records it stands for) |
| `{"op":"put","name":string,"description":string,"project":string\|null,"uids":number[],"expires_at":number\|null,"value":string}` with optional `"mode":"trusted"`, `"domains":string[]` and `"body":boolean` | `{"name":string}` |
| `{"op":"rotate","name":string,"revision":number,"value":string}` | `{"name":string}` |
| `{"op":"grant","name":string,"revision":number,"uids":number[]}` | `{"name":string}` |
| `{"op":"domains","name":string,"revision":number,"domains":string[],"body":boolean}` | `{"name":string}` |
| `{"op":"revoke","name":string,"revision":number}` | `{"name":string}` |

Metadata contains `name`, `description`, `project`, `mode`, `url`, `method`, `uids`, `expires_at` and `revision`, plus `domains` and `body` together when the producer supports allowed domains. Names are unique across projects and match `[A-Z][A-Z0-9_]{0,63}`. `project` is null for a global entry or a 1–64 character ASCII slug using letters, digits, periods, underscores and hyphens. `mode` is `trusted` or `protected` for a disabled legacy entry. Hub returns `url` and `method` as null, including when reading older daemon replies that contain endpoint metadata. `expires_at` is a Unix second or null. Revisions must fit a JavaScript safe integer. Each list of grants contains at most 64 Linux UIDs.

Create accepts only trusted mode. Hub rejects `url` and `method` on create, including explicit nulls. The audit feed retains historical `request` and `env` entries and adds `run`, `use` and `domains`. Hub accepts any well-formed operation code and shows an unknown one as "Other". The producer returns at most 2000 entries. The API scope is vault access, metadata, audit history and owner management.

The UTF-8 limits are 512 bytes for descriptions and 8192 bytes for secret values. Values exclude control characters. Each Unix socket request and reply is one JSON line of at most 1 MiB including the final newline. The HTTP listener caps incoming bodies and may reject oversized traffic before it reaches the route. Hub submits one operation per request. Agent Secrets atomically checks the supplied revision for rotate, grant, domains and revoke. It checks name uniqueness on create. Grant replaces the entire UID list and increments the revision. Domains replaces both the host list and the body switch. Rotate changes only the value. After a lost reply, refresh metadata to determine the outcome before deciding whether to submit another action. Hub does not retry.

Route errors use `{ "ok": false, "error": "<code>" }`. Malformed requests, including malformed setup ticket headers, return 400 `invalid_request`. Wrong HTTP methods return 405 with `Allow: POST`. A missing or malformed session or legacy token header or wrong activation token returns 401 `unauthorized`. An origin refusal, missing setup ticket, invalid or expired pairing proof, wrong unlock key or denied session returns 403 `forbidden`. Producer errors include 404 `not_found`, 409 `conflict` (including duplicates, wrong mode or removing the last passkey), and 410 `expired`. Missing endpoint configuration, an unavailable token file during activation and unavailable or malformed producer replies return 503 `unavailable`.

## Unix transport

Hub sends status, unlock, pairing and activation as the checked HTTP body alone. For setup Hub adds a top-level `ticket` from the header. Agent Secrets validates and consumes the code and ticket. Code issuance is available through the local owner CLI. For session-only vault operations Hub adds a top-level `session` from the header. Among these operations, only legacy activation reads the token file.

For the seven metadata, audit and management operations Hub sends `{"op":"hub","session":string|null,"request":…}` with the checked request. Hub adds explicit `"mode":"trusted"` on create and omits the endpoint fields. Only a verified match against the current private token file becomes `null`. Otherwise the well-formed header is forwarded as a candidate session, even if the file is absent or unreadable. Agent Secrets checks mode and authorization atomically with the operation. It accepts `null` only in legacy mode and a valid session only in passkey mode. Hub validates each operation's exact reply before returning it.
