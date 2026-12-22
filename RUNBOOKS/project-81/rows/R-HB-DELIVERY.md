# R-HB-DELIVERY — scheduled delivery survives the route recheck

**Issue:** karmaterminal-openclaw-docs#638 (plan item B); review context on
openclaw-bootstrap#1974 (🌻's finding 3).
**Manifest:** `tools/k6-proofs/manifests/r-hb-delivery.json`
**Scenario:** `tools/k6-proofs/scenarios/r-hb-delivery.js`
**Guard and grade:** `tools/k6-proofs/lib/hb-delivery.mjs`
**Tests:** `tools/k6-proofs/tests/hb-delivery.test.mjs`

> **Not fireable today.** No scratch Discord sender account, scratch channel or
> reader bot exists for this row, and the isolated proof gateway carries no
> channels. The scenario refuses before it opens any socket or makes any HTTP
> request until an owner provisions them and gives the go. The manifest is
> `orchestration-required`, so `run-proof.sh`, `run-proofs.sh` and
> `live-run-guard.mjs` refuse it too.

## Claim

A cron or heartbeat job's delivery route is checked twice: once when the run
is queued and again just before delivery (`beforeDeliver`,
`src/cron/session-run.ts:180-203` at openclaw `e8a8cb11`). The second check
compares channel, recipient, `(accountId ?? DEFAULT_ACCOUNT_ID)` and thread.
Before the fix at `:194-195` it compared `accountId` raw, so a job queued with
no account and resolved at run time to `"default"` was refused with
`Automation delivery policy or route changed while queued; inspect the run and
retry with the current destination`, although it was going to the same place.

The row proves both sides. Delivery to an unchanged route, including omitted ↔
default, reaches the destination. A real change of account, recipient, channel
or thread is still refused.

## Cases

| Case | Kind | Job route at `cron.add` | Change while queued |
|---|---|---|---|
| `unchanged-named-account` | positive | named scratch sender | none |
| `omitted-to-default` (RED) | positive | no `accountId` | resolves to `default` |
| `default-to-omitted` | positive | `accountId: "default"` | resolves to none |
| `changed-named-account` | refusal | named | another account |
| `changed-recipient` | refusal | named | another `to` |
| `changed-channel` | refusal | named | another channel |
| `changed-thread` | refusal | named | another thread |

RED is `8e3278a0` (refuses `omitted-to-default`), GREEN is `e8a8cb11`.

## Grading (`gradeHbDelivery`)

- **Positive → pass** only when `cron.runs` reports the run finished `ok` and
  the reader bot finds `HB-DELIVERY <case nonce>` in the destination channel or
  thread, after the anchor taken before scheduling, authored by the scratch
  sender. A `deliveryStatus` of `delivered` is not delivery. If a complete
  read-back finds nothing, the case fails.
- **Refusal → pass** only when the run error carries the guard text, the
  `deliveryStatus` is not `delivered`, and a complete bounded read-back of the
  original destination (the whole window, no failed page) finds no nonce. If
  the guard text is there but the read-back is incomplete, the case is
  unproven. A nonce at the destination or a `delivered` status fails it.
- **Positive with a mutation** (`omitted-to-default`, `default-to-omitted`)
  is **capped**: unproved, never pass (🩸's P1 on docs#639, and his
  re-review at `0bd5026e`). The guard compares two resolved targets inside one
  run, the run-start resolution and the `beforeDeliver` recheck
  (`src/cron/session-run.ts:181-203`). Nothing outside the product observes
  either one. The run log's delivery trace carries a single `resolved` target
  and the receipts. The scenario does read the job back with `cron.get`
  before `cron.run` and after the mutation, and it records the order
  `runAtMs` < mutation sent < read-back < delivered message. Both are
  necessary but not sufficient. A stored route can change while the resolved
  route stays the same, and a mutation can land after the recheck and still
  precede the message. So this evidence rules out only two things. A mutation
  acknowledged with the stored route unchanged **fails** (the no-op
  negative), and a visibly misordered case stays unproven. A refusal on
  these cases (the RED at `8e3278a0`) shows the guard fired in that run. On
  its own it does not attribute that refusal, or the original heartbeat
  failure, to the omitted-vs-`"default"` account mismatch (🩸's verification
  at `46f92463`). That attribution and the live RED/GREEN stay open. With the
  cases as they stand, the row is
  `HONEST-LIMIT-candidate` at best until the product emits same-run
  resolution evidence.
- A rejected route mutation means the case never ran against a changed route.
  It is unproven, never pass or fail.
- **Cleanup is part of the verdict** (🩸's P2). Every scheduled job is removed
  with `cron.remove`. The removal must answer ok, must not say
  `removed: false`, and a `cron.get` read-back must answer "not found".
  Anything else fails the case, whatever its other outcome.
- **Not built:** a case whose route change has no configured, verified
  mechanism.
- **Row:** any fail → `FAIL-candidate`; else any unproven →
  `PARTIAL-candidate`; else any not built or capped →
  `HONEST-LIMIT-candidate`; else `PASS-candidate`.

`evidence-writer.mjs` refuses this row. The verdict is the scenario's own
grade.

## The scratch config (never committed)

`OPENCLAW_HB_SCRATCH_CONFIG` names a JSON file outside the repository:

```json
{
  "schema": "openclaw.k6.hb-scratch-delivery.v1",
  "scratchOnly": true,
  "ownerGo": "<where the owner's go is recorded>",
  "channel": "discord",
  "to": "channel:<scratch channel id>",
  "threadId": "<optional scratch thread id>",
  "senderAccountId": "<scratch sender account id on the proof gateway>",
  "deliverySessionKey": "<disposable session key>",
  "gatewayScopes": ["operator.read", "operator.write"],
  "reader": {
    "tokenEnv": "<env var holding the reader bot token>",
    "expectedAuthorId": "<scratch sender's Discord user id>"
  },
  "runWaitSeconds": 180,
  "readbackSeconds": 60,
  "mutations": {
    "omittedToDefault": { "method": "<gateway RPC>", "params": { "id": "{{jobId}}" }, "verified": true }
  }
}
```

`OPENCLAW_HB_SCRATCH_FIRE_ACK` must be exactly
`scratch-channel-only-owner-go-recorded`. The reader is a second bot that can
read the scratch channel, not the sender. Its token is read from the env var
the config names. The scenario never prints it.

`mutations` keys are `omittedToDefault`, `defaultToOmitted`, `changedAccount`,
`changedRecipient`, `changedChannel` and `changedThread`. Each one is a gateway
RPC sent right after `cron.run`, while the run is queued. `{{jobId}}`,
`{{caseNonce}}` and `{{deliverySessionKey}}` are substituted. Only an entry
with `verified: true` builds its case.

## Open (UNVERIFIED)

- **Route-change mechanism.** The survey found no verified way to change a
  queued run's resolved route: the session's `lastAccountId` changing while the
  job is queued, or `cron.update` re-resolving. Until one is verified at the
  candidate, the RED and the refusal controls stay not built and the row
  cannot exceed `HONEST-LIMIT-candidate`.
- **Timing.** Whether a mutation sent right after `cron.run` lands before
  `beforeDeliver` depends on the agent turn's length. A refusal control that
  delivers anyway is a FAIL by this grade, so an owner must check that the
  mutation landed in time before reading such a FAIL as a product fault.
  The positive ordering compares the gateway's `runAtMs`, k6's clock and
  Discord's message timestamp. They are three clocks, so run k6 on the proof
  gateway's host, with NTP synced. Each case records both gaps
  (`ordering_ms`) so a reviewer can see the margin.
- **Read view.** That `cron.get` returns the job's raw `delivery.accountId`
  (omitted stays omitted) is unverified at the candidate. If the view
  normalizes it, the positives grade as the no-op FAIL, which is visible and
  never a false PASS.
- **Scopes.** Which operator scopes `cron.add`, `cron.run` and `cron.remove`
  need is unverified. The scenario requests `operator.read` and
  `operator.write` unless the config's `gatewayScopes` says otherwise.
- **`cron.runs` shape.** The scenario reads `entries`, `runs` or `items`, and
  matches the `runId` returned by `cron.run` when both carry one.
