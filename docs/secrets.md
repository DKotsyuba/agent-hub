# Agent Secrets

The optional Secrets page lets the owner view metadata and audit history, create and rotate secrets, replace UID grants, and revoke a secret. The integration uses a local Agent Secrets v0.1.0 service running under a separate Unix UID. Hub must run as the owner UID configured in Agent Secrets, with permission to connect to the service socket.

| Hub environment setting | Required value |
| --- | --- |
| `AGENT_HUB_SECRETS_SOCKET` | Absolute path to the Agent Secrets Unix socket |
| `AGENT_HUB_SECRETS_SERVER_UID` | Numeric Unix UID of the Agent Secrets service |
| `AGENT_HUB_SECRETS_TOKEN_FILE` | Absolute canonical path to the owner token file |

All three settings are required. Hub checks the socket and its immediate directory against the service UID, then checks the UID of the actual connected peer before sending data. The socket must deny access to other users through its mode bits. Its parent directory must deny writes by group and other users.

The Hub owner creates the token file as a regular file owned by the Hub account, with mode `0600` and one privately generated line of 64 random lowercase hex characters. Hub refuses symlinks. On Dobi the owner retrieves the token with `cat ~/.config/agent-secrets/hub.token`. Use the private HTTPS gateway for access from another machine.

Hub saves only the verified token in the current origin’s tab session storage. When you return to Secrets or reload it, Hub checks the token with a list read before opening the view. **Lock** clears the token and view data. An HTTP 401 or 403 clears them too. A temporary connection failure leaves the token available for the next visit or reload. If browser storage is blocked, manual unlock still works for the current visit.

Same-origin scripts can read session storage. Some browsers copy the storage when duplicating a tab or opening a same-origin tab with an opener, or recover it when restoring a closed tab or browser session. Use **Lock** before leaving a shared browser, and lock any copied tab separately.

Agent Secrets authorizes by Unix UID. Project names organize entries and confer no access. Agents that share a Unix UID share the same secret grants regardless of project. An empty UID list grants access only to the owner. Protected secrets bind to an exact HTTPS URL and method. Trusted secrets are available for the trusted CLI runner. Hub handles values in submission memory for create and rotate and omits them from responses, logs, URLs and storage. The terminal client and observer do not access the Secrets management route.

## HTTP contract

Send a same-origin `POST /api/v1/secrets` with no query, an explicit `Origin`, `Content-Type: application/json` and `X-Secrets-Token`. If present, `Sec-Fetch-Site` must be `same-origin`. Every operation requires proof. Hub responses have `Cache-Control: no-store`. Successful responses use HTTP 200 and `{ "ok": true, "data": … }`.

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

Route errors use `{ "ok": false, "error": "<code>" }`. Malformed requests return 400 `invalid_request`. Wrong HTTP methods return 405 with `Allow: POST`. A missing or incorrect owner proof returns 401 `unauthorized`. An origin or producer refusal returns 403 `forbidden`. Producer errors include 404 `not_found`, 409 `conflict`, 410 `expired` and 502 `upstream`. Missing configuration, an invalid token file, and unavailable or malformed producer replies return 503 `unavailable`. The route allows only the operations in the table.
