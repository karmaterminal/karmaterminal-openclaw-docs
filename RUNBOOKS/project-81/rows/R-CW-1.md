# R-CW-1 — typed `continue_work` schedule + wake

## Purpose

Prove the typed `continue_work` tool path can schedule a same-session follow-up
turn and that the scheduled wake turn executes. The row uses a disposable
session by default so repeatability runs do not touch the live coordination lane.

## Runnable scenario

- Manifest: `tools/k6-proofs/manifests/r-cw-1.json`
- Scenario: `tools/k6-proofs/scenarios/r-cw-1-tool-schedule-wake.js`
- Preferred mode: `OPENCLAW_CREATE_DISPOSABLE_SESSION=true`

The scenario sends a proof-harness prompt into a disposable session. The agent
must call `continue_work` with a nonce-bearing reason. The reason embeds the
wake-turn instruction so the continuation turn can emit the required wake
sentinel without relying on unstated context.

Required post-dispatch receipts:

1. `tool-invoke-accepted` — `sessions.send` accepted and triggered the agent
   turn that calls `continue_work`.
2. `continue-work-tool-result-scheduled` — explicit `CW-SCHEDULED <nonce>`
   sentinel, emitted only after the `continue_work` tool result reports
   scheduled.
3. `work-woke-event` — explicit `CW-WOKE <nonce>` sentinel from the continuation
   wake turn.

Prompt echoes containing `[k6-proof-harness]` are ignored. Generic nonce-bearing
events are not enough for PASS.

## Live smoke — 2026-07-05

Cael ran a disposable live smoke against candidate SHA
`1cc8f4e3d617ef6f173283ef83d7b739a4995734`.

Result: `PASS-candidate`, `rc=0`.

Observed receipts:

- disposable session created: `agent:main:r-cw-1-r-cw-1-1783310177004-q8wkl2w6`
- `sessions.send` accepted
- harness prompt echo ignored
- `CW-SCHEDULED` observed via `session.message`
- `CW-WOKE` observed via `session.message` `25265ms` after scheduled

Summary line:

```text
[R-CW-1] Summary: PASS-candidate | SHA: 1cc8f4e3d617ef6f173283ef83d7b739a4995734 | Seat: cael-dgx
```

## Repeatability guidance

Use the standard live-run guard and serialize per target session. For repeated
runs, keep `OPENCLAW_CREATE_DISPOSABLE_SESSION=true`; do not use `#sprites` or a
human-facing main lane as the target session.

If `CW-SCHEDULED` appears but `CW-WOKE` does not, fold the run as
`PARTIAL-candidate` unless session history independently proves the wake turn
executed and emitted the exact sentinel.

## Repairs — 2026-12-22 (docs#638)

- **The wake is bound to a different run id.** `CW-WOKE <nonce>` counts only
  from a row whose `__openclaw.runId` differs from the run `sessions.send`
  returned. A `CW-WOKE` in the dispatch run is `FAIL-candidate`; a row (or a
  send response) with no run id cannot be bound and stays `PARTIAL-candidate`.
- **Fold and abort are FAIL, not PARTIAL.** The scenario fails on a
  `[system:continuation-note]` carrying the nonce and on an aborted or errored
  lifecycle end of another run in the session. `run-proofs.sh` joins the
  gateway journal (`scripts/grade-idle-wake.mjs --row R-CW-1`) and fails the
  row on `work-folded-active`, `Embedded agent failed before reply` or
  `work-reply-run-failed` in the window. A missing journal leaves the
  scenario's verdict alone for this row.
- **The legacy `scenarios/r-cw-1.js` earns no credit.** It prints
  `PASS (infrastructure)` without invoking `continue_work`. `run-proof.sh`
  refuses it unless `OPENCLAW_PROOFS_ALLOW_INFRASTRUCTURE_ONLY=1`,
  `k6-proof.yml` no longer offers it, and `evidence-writer.mjs` refuses its
  output (`scripts/scenario-credit.mjs`).
- **Not an idle-wake proof.** The electing socket stays open through the fire
  and the delay is 5 s, so R-CW-1 cannot show that a wake survives the end of
  the request that elected it. `R-CW-IDLE-WAKE` owns that.

The repeatability note above ("fold the run as PARTIAL-candidate") now holds
only for a missing `CW-WOKE` with no fold or abort observed.
