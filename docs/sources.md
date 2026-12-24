# Source read contracts

Hub reads each service only through allowlisted read methods and trusts a value only as far as the producer's own evidence goes. This page records what is read; the older desktop shell kept the same allowlist in `src-tauri/`.

| Source | Transport | Reads |
| --- | --- | --- |
| Agent Run | Unix JSON-RPC socket | Identity and capabilities, agent inventory, status, transcript and subagents, initial task, result and answer chunks, models, limits, legacy pools, run processes |
| Agent Pool | Read-only group observer socket, or the owner observer program | Identity, list, get with sections, run proof, inventory snapshot, completion record |
| Agent Quota | Unix socket | `status`, `snapshot`, the pace view, reset-credit, priority (provider and model rules), plan and account name calls |
| Agent Memory | Unix socket | `status`, `search`, `note_list`, `show`, `review_digest` (never `ack`), the duplicate reads, documents, workspace settings and `note_update` of a task's `priority` only |
| Agent Bridge | Diagnostics observer | Overview, delivery and incident pages |
| Host | Local collectors | Process list, disk tree, Docker inventory |

Hub never reads a service database and never uses participant or owner credentials in place of an observer grant.

## Capability gates

A read that needs a newer producer is sent only when that producer advertises the capability; otherwise the view keeps its older form or says the source is older.

| Capability or method | Used for | Without it |
| --- | --- | --- |
| `model_rules` in `priority_list` | Model switches on the Quota page; checked again before each model write | No switches; model writes are refused |
| `label_list` and the account `label` | Custom subscription names | Built-in titles, no rename button |
| `initial_task` | Exact initial task, in `strict` or `current` mode, shown only when every page matches one store, execution, length and SHA-256 | `Initial task unverified`; the first retained user message is never shown as the task |
| `transcript_exact` | Copy of one historical execution under a store fence and active history pin | No exact copy |
| `subagents` | Subagent tree | Shown as an older Run, never as an empty tree |
| `inventory_snapshot_v1` | Exact source-wide retained and closed pool totals | Loaded counts only |
| `inventory_completion_v1` | Open and Completed totals | Both unavailable; never derived from closure |
| `completion_record_v1` | Digest-verified completion record | No record |
| `history_window_v1` | Pool discussion from the latest event, older pages, snapshot copy | Forward-only paging |
| `content_pages_v1` | Full pool purpose and proposal snapshot | Previews only |
| `run_proof_v1` | Member-to-Run evidence | Links remain unverified |
| Quota `pace_snapshot` | Producer-decided pace: burn first, even pace, conserve, exhausted, unknown | Balance forecast with a note that no pace view was provided |
| Memory note methods | Notes, review digest | Notice instead of an empty list |
| Memory `can_start` | Duplicate-check start | Page stays read-only |

## Rules shared by all sources

- Every view shows source, observation time and coverage. Receipt time never replaces a producer time; a missing time stays unknown.
- Pool and Run observation times stay separate. A seat or binding that names a Run agent does not prove which execution ran; transcript and answer attribution through such a link remain unverified.
- A chat pool's agreement record carries no content digest and is labelled as recorded by Pool. A managed pool's completion record is digest-verified.
- Closed is not completed. An accepted delivery is not proof of execution.
- Quota: a missing value is unknown, never zero. An unsupported snapshot schema or unknown state rejects the whole snapshot. An exhaustion holds until its reset.
- Memory: the resident alone decides whether a workspace may start a semantic check (job opt-in, allowed socket UIDs, no active check). Migration exposes only `status`, `scan` and `apply`; it never deletes files.
- Bridge: delivery metadata excludes message content. Historical timestamps are not supplied by Pool v1.
- Legacy Run pools and standalone Pool are separate namespaces.

Several reads were written against producer documentation and synthetic fixtures and have not been exercised against a running producer; [verification.md](verification.md) lists them.
