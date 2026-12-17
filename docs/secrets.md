# Agent Secrets

The optional Secrets page lets the owner manage vault access, view metadata and audit history, create and rotate secrets, replace UID grants and revoke a secret. Agent Secrets owns the vault, sessions and grants. Hub provides the web interface and forwards a fixed set of operations. The terminal client and observer have no access to this route.

## Deployment and configuration

Upgrade Agent Secrets to **0.1.2 first**, then deploy **Hub 0.4.54**. Retire all older Hub instances before activating the vault. New Hub requires daemon support for session checks even in legacy mode and never falls back to unwrapped management calls. Run both services on one Linux host under separate Unix UIDs. Hub must run as the owner UID configured in Agent Secrets, with permission to connect to its socket. Only the owner peer UID may use the vault and Hub operations.

| Hub environment setting | Required value |
| --- | --- |
| `AGENT_HUB_SECRETS_SOCKET` | Absolute path to the Agent Secrets Unix socket |
| `AGENT_HUB_SECRETS_SERVER_UID` | Numeric Unix UID of the Agent Secrets service |
| `AGENT_HUB_SECRETS_TOKEN_FILE` | Absolute canonical path to the Hub owner token file for legacy access and activation. Optional in passkey mode. |

Hub checks the socket and its immediate directory against the service UID, then checks the UID of the actual connected peer before sending data. The socket must deny access to other users through its mode bits. Its parent directory must deny writes by group and other users.

For legacy access the Hub owner creates a regular token file owned by the Hub account, with mode `0600` and one privately generated line of 64 random lowercase hex characters. Hub refuses symlinks. This file is separate from the legacy vault master key.

## Activation and access

Use the private HTTPS gateway on a consistent hostname. Before activation, save the browser-generated random 32-byte recovery code somewhere secure outside Hub. Anyone with the code and access to the interface can unlock the vault. Losing all enrolled passkeys and the recovery code can permanently prevent access.

If the vault status request is refused in an installed Hub app, open the same private HTTPS address in a browser tab and select **Check vault status**. If the refusal persists, check that the gateway forwards the browser's `Origin` and uses the configured Host mapping. The status check runs before Hub verifies any owner token, passkey or recovery code.

Activation requires the legacy owner token, a discoverable PRF-capable passkey and the recovery code. Agent Secrets atomically replaces the legacy key arrangement with a fresh vault data key wrapped independently for passkey and recovery access. In this format the service starts locked and ignores any remaining legacy master key. The legacy Hub token stops working immediately. Unlock verifies the submitted key even while the vault is already open.

Vault sessions last at most 12 hours. Signing out revokes the current session. Locking the vault revokes all sessions and stops new agent access. Removing a passkey or replacing the recovery code revokes all other sessions. Keep at least one passkey enrolled. Store a replacement recovery code securely before submitting the change.

The tab can retain the legacy token in legacy mode or the opaque session in passkey mode in the current origin's session storage. Same-origin scripts can read this storage and browsers can copy it to another tab or restore it later. Closing a tab does not revoke a session. Never persist PRF output, derived keys or recovery codes in browser storage. Keep credentials and request bodies out of URLs, logs and diagnostics, including at the HTTPS gateway.

Agent Secrets authorizes local agent access by Unix UID while open. Project names organize entries and confer no access. Agents that share a Unix UID share the same secret grants regardless of project. An empty UID list grants access only to the owner. Protected secrets bind to an exact HTTPS URL and method. Trusted secrets are available for the trusted CLI runner. Hub handles values in submission memory for create and rotate and omits them from responses, logs, URLs and storage.

### Passkey derivation v1

Use the browser's default relying party ID (the current host). The credential identifier is the lowercase hexadecimal SHA-256 digest of the credential's `rawId` bytes. It identifies a slot and provides no proof of possession.

1. Supply the UTF-8 bytes of `agent-hub:agent-secrets:vault-prf:v1` as WebAuthn `prf.eval.first`.
2. Require an actual 32-byte `prf.results.first`. A capability flag alone is insufficient.
3. Import those bytes as raw HKDF input key material. Derive 256 bits using SHA-256, the UTF-8 salt `agent-hub:agent-secrets:vault-hkdf-salt:v1` and the UTF-8 info `agent-hub:agent-secrets:vault-unlock-key:v1`.
4. Encode the derived bytes as lowercase hex. Only the derived key or recovery code is needed to unlock. Both travel over private same-origin HTTPS to Hub and the verified local socket to Agent Secrets. Neither service needs a WebAuthn public key or assertion for this protocol.

## HTTP contract

Send a same-origin `POST /api/v1/secrets` with no query, an explicit `Origin` and `Content-Type: application/json`. If present, `Sec-Fetch-Site` must be `same-origin`. These checks apply even without a token. Hub rejects unknown operations and extra fields. Responses have `Cache-Control: no-store`. Successful responses use HTTP 200 and `{ "ok": true, "data": … }`.

Both browser clients use `mode: 'same-origin'`, `redirect: 'error'` and `referrerPolicy: 'strict-origin'` on this route. The referrer policy lets the browser send the required `Origin` while limiting the `Referer` to the origin and suppressing it on downgrade.

The proof column specifies the `X-Secrets-Token` header. Tokens, sessions, identifiers, keys and recovery codes are each exactly 64 lowercase hex characters. Enrollment fields must be nonzero and pairwise distinct.

| Request object | Proof | Success data |
| --- | --- | --- |
| `{"op":"vault_status"}` | None | `{"mode":"legacy"\|"passkey","locked":boolean}` |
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
| `{"op":"audit"}` | Newest-first entries with `at` (Unix seconds), `uid`, `op`, `name` (nullable) and `ok` |
| `{"op":"put", …metadata without revision, "value":string}` | `{"name":string}` |
| `{"op":"rotate","name":string,"revision":number,"value":string}` | `{"name":string}` |
| `{"op":"grant","name":string,"revision":number,"uids":number[]}` | `{"name":string}` |
| `{"op":"revoke","name":string,"revision":number}` | `{"name":string}` |

Metadata contains exactly `name`, `description`, `project`, `mode`, `url`, `method`, `uids`, `expires_at` and `revision`. Names are unique across projects and match `[A-Z][A-Z0-9_]{0,63}`. `project` is null for a global entry or a 1–64 character ASCII slug using letters, digits, periods, underscores and hyphens. `mode` is `protected` for an exact HTTPS URL and `GET` or `POST`, or `trusted` with null URL and method. `expires_at` is a Unix second or null. Revisions must fit a JavaScript safe integer. Each list of grants contains at most 64 Linux UIDs.

The UTF-8 limits are 512 bytes for descriptions, 2048 bytes for URLs, and 8192 bytes for secret values. Values exclude control characters. Each Unix socket request and reply is one JSON line of at most 1 MiB including the final newline. The HTTP listener caps incoming bodies and may reject oversized traffic before it reaches the route. Hub submits one operation per request. Agent Secrets atomically checks the supplied revision for rotate, grant and revoke. It checks name uniqueness on create. Grant replaces the entire UID list and increments the revision. Rotate changes only the value. After a lost reply, refresh metadata to determine the outcome before deciding whether to submit another action. Hub does not retry.

Route errors use `{ "ok": false, "error": "<code>" }`. Malformed requests return 400 `invalid_request`. Wrong HTTP methods return 405 with `Allow: POST`. A missing or malformed required header or wrong activation token returns 401 `unauthorized`. An origin refusal, wrong unlock key or denied session returns 403 `forbidden`. Producer errors include 404 `not_found`, 409 `conflict` (including duplicates, wrong mode or removing the last passkey), 410 `expired` and 502 `upstream`. Missing endpoint configuration, an unavailable token file during activation and unavailable or malformed producer replies return 503 `unavailable`.

## Unix transport

Hub sends status, unlock and activation as the checked HTTP body alone. It verifies the legacy token locally before forwarding activation. For session-only vault operations Hub adds a top-level `session` from the header. These paths never read the token file except during activation.

For the six metadata, audit and management operations Hub sends `{"op":"hub","session":string|null,"request":…}` with the original checked request. Only a verified match against the current private token file becomes `null`. Otherwise the well-formed header is forwarded as a candidate session, even if the file is absent or unreadable. Agent Secrets checks mode and authorization atomically with the operation. It accepts `null` only in legacy mode and a valid session only in passkey mode. Hub validates each operation's exact reply before returning it.
