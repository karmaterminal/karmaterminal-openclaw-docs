# R-CW-IDLE-WAKE — typed `continue_work` idle wake after the electing request is gone

## Purpose

Prove that a `continue_work` wake fires and completes in its own run when the
turn and the request that elected it are already gone. This is the regression
row for the C″ idle-wake abort (karmaterminal-openclaw-docs#638,
openclaw-bootstrap#1974): at `8e3278a0` the wake inherited the electing
request's async scope, so once that scope ended the wake attempt aborted
("Embedded agent failed before reply: This operation was aborted").

R-CW-1 cannot catch that. It binds the wake by transcript order, keeps its
electing socket open through the fire, uses a 5 s delay and never reads the
journal, so a fold or an aborted wake grades PARTIAL there, never FAIL.
R-CW-1 stays as its own row (see its repairs in `R-CW-1.md`).

## Runnable scenario

- Manifest: `tools/k6-proofs/manifests/r-cw-idle-wake.json`
- Scenario: `tools/k6-proofs/scenarios/r-cw-idle-wake.js` (k6/websockets: two sockets at once)
- Predicates: `tools/k6-proofs/lib/idle-wake-journal.mjs`
- Journal join: `tools/k6-proofs/scripts/grade-idle-wake.mjs`, called by `scripts/run-proofs.sh`

Run it only through `run-proofs.sh` (the `project81-k6-proof.yml` row list), on
an **isolated proof gateway**: `composite-launcher.sh` with its own unit,
token and port, and a self-hosted runner on the same host as the unit's user,
because the journal is read with `journalctl --user`. Never against a live
unit: the journal window is graded whole, so another session's fold or abort
fails the row. `evidence-writer.mjs` refuses this row, and it is not a
`k6-proof.yml` scenario choice, because neither path can join the journal.

Flow:

1. An **observer** socket connects, creates a disposable session and
   subscribes to it. It never sends a turn.
2. An **elector** socket connects and sends one `sessions.send` asking for
   `continue_work` with `delaySeconds=60` (the row refuses less than 45),
   then `CW-IDLE-SCHEDULED <nonce>`, and `CW-IDLE-WOKE <nonce>` on the wake.
3. When the observer sees the electing run's lifecycle `end`, the elector
   closes. It is closed at dueAt minus the margin whatever happens.
4. The observer waits for a lifecycle `start` of a different run in the
   session, that run's `end`, then reads `chat.history` (read-only).
5. `run-proofs.sh` captures the journal for the window and joins it.

## PASS predicates

PASS-candidate needs every one of these. Anything else is **FAIL-candidate**,
never PARTIAL. The only PARTIAL is telemetry debt (the Tempo trace receipt
missing while every behavioural predicate holds).

| Receipt | Predicate |
|---|---|
| `tool-invoke-accepted` | `sessions.send` returned the electing run id |
| `continue-work-tool-result-scheduled` | the nonce-bound call's own toolResult says `scheduled`, `CW-IDLE-SCHEDULED` follows in that turn |
| `electing-run-ended` | lifecycle `end` for the electing run id, not aborted and without error (a yielded end is allowed), before the earliest dueAt minus 5 s |
| `electing-request-drained` | the request answered and the elector socket that carried it closed after that end and before dueAt minus 5 s, with no frame sent after |
| `idle-retry-fired` | journal, for the session and in order: `work-parked-on-turn-end`, `work-idle-retry-fired trigger=reply-run-ended`, `work-hedge-fired`, `work-wake` |
| `wake-run-distinct` | lifecycle `start` of a run id other than the electing one, in the session, at or after the earliest dueAt and after the elector closed |
| `wake-run-succeeded` | that run's `end` with `aborted:false`, no error, no yield, no failure status |
| `wake-nonce-reply` | `CW-IDLE-WOKE <nonce>` in assistant text after the nonce-bound `[continuation:wake]` row, in a row whose `__openclaw.runId` is the wake run |
| `no-fold` | no `work-folded-active` anywhere in the window; no `work-superseded` or `work-fold-note-undelivered` for the session; no `[system:continuation-note]` carrying the nonce |
| `no-abort` | no `Embedded agent failed before reply` and no `work-reply-run-failed` anywhere in the window; no drive-skip, cancel or error line for the session; neither run ended aborted |
| `idle-wake-grade` | `idle-wake-grade.json`, the joined, public-safe grade |
| `trace-id`, `tempo-trace-json`, `continuation-trace-correlation` | the continuation trace receipts every `continue_work` row owes (#600) |

The earliest dueAt is the time the elector sent `sessions.send` plus the
delay; the tool call comes later, so the real dueAt is never earlier.

## Controls

- RED at `8e3278a05e3a300465d20a361029c2610a308fd3`: expected FAIL-candidate
  (aborted wake).
- GREEN at `e8a8cb113fb4c9a8356e981899858aa12c4e9ac6` (openclaw#1618 head).
- GREEN at the #129388 candidate once the idle-wake commit is on it.
- Bisect point at `f15237ec921879d918482cdf372b0718d4c1aab9` (🌿, openclaw#1617
  comment 7970188856): every piece of the abort path is already there,
  unchanged. That includes `work-dispatch.ts` calling
  `runWithGatewayIndependentRootWorkAdmission`, and the four RPCs this row
  uses. RED there means the bug is latent, and the 10-30 PASS was timing.
  GREEN there means a runtime-only change in `f15237ec..8e3278a0`, and this
  row bisects that range. Fire it with the same drain-bound shape as the
  `8e3278a0` RED. Reading rule (🌿, review 6469688095): it counts as
  **latent** only if both drain receipts hold and the case fails on the abort
  line itself. A fold, a missing drain receipt or any other failure is
  **unproven**: fire it again.

Publish under `PROOFS/<sha>/` with both SHAs, then baseline in #587. Nothing
fires before the isolated host's owner says yes (plan on docs#638).

## Limits

- `electing-request-drained` is a harness-side witness. The product emits no
  request-drain event, and whether the inherited scope is the WS connection
  or the `sessions.send` request is unverified, so the row ends both.
- The journal grade scopes session lines by the key `sessions.create`
  returned. If the product logs a different form of the key, the idle path
  is not found and the row FAILs closed.
- The abort negative in the tests is synthetic: emeric's aborted journal
  lines are not in this repository. The grader matches "Embedded agent
  failed before reply" anywhere on a line for that reason.
- The token form (`CONTINUE_WORK:N`) of the idle wake is not covered here. It
  is owed as its own row, or named as an honest limit at fold.
