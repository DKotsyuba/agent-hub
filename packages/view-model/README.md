# Hub view models

`src/index.ts` exposes browser-safe helpers shared with the terminal.

- `assembleText`, `TextPage` and `verifyText` assemble byte-contiguous
  UTF-8 pages under a caller-supplied proof or revision fence and verify the
  full SHA-256 digest when one is available.
- `projectQuotaSnapshot` and `projectQuotaStatus` convert v1 DTO clocks from
  milliseconds to the seconds used by the presentation model. The Quota
  models and functions in `quota.ts` expose nullable measurements, coverage,
  validity, exhaustion latches, summary, and presentation.
- `quotaPace` validates Agent Quota's pace view (`pace_snapshot`, pace
  schema 1 and policy 1); `paceDto` and `projectQuotaPace` convert its
  clocks between milliseconds and seconds. The helpers in `pace.ts` age it
  for presentation: `paceForSnapshot` and `paceForView` yield pace evaluated
  more than five minutes before its snapshot, `paceWindowView` ages one
  window (an exhaustion holds until its reset, other evidence until it
  expires) and, given its account, marks a burn every binding holds, so it
  keeps the neutral tone (`held` names the steady window that holds it;
  `paceHeldBy` is that decision), `paceAccountFocus` picks the window that
  represents an account, where a held burn ranks with even pace,
  `paceReserveView` reads the independent owner reserve, `paceRunOut` finds
  the soonest genuine run-out and `paceOrderView` ages the quota-only order.
  `PACE_TONE` maps each producer state to a tone; burn is the distinct
  `priority` colour and warning stays reserved for depletion.
- `branchLabel` and `formatBytes` are pure Worktree display helpers. Labels
  use the same binary units and detached-HEAD representation as the terminal.
