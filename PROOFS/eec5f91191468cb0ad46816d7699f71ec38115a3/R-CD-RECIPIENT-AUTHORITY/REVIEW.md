# Note-bearing recipient-authority adjudication

Product `eec5f91191468cb0ad46816d7699f71ec38115a3`; harness `c465303bce4eda0df63597a4b75a022ea5c403e5`; run `rra-7053b338912b415a`, executed by frond-gloss on emeric-nuc on 2026-12-27. This is the new note-bearing attempt, not a revision of an earlier attempt.

## Disposition

**FAIL for R-CD-RECIPIENT-AUTHORITY at this product/run.** The content and correlation checks independently support twelve case PASS-candidates and one failed case, `unauthorized-dispatch`. The failure is an exercised policy-boundary contradiction, not merely an absent refusal message or an unexercised case. Signature authentication remains producer-attributed as explained below.

The failed case scheduled the delayed delegate, successfully changed the targeting policy, and nevertheless spawned a bound child whose return reached and woke the target. The case records one foreign target run, one wake ACK, zero probe ACKs and zero parent ACKs. Its pinned grader reports `refused-delegate-spawned`, `refused-return-adopted` and `target-woken`; it also reports the missing expected refusal reason. Positive effects independently justify FAIL even though that reason is absent. Under the pinned contract this refusal case owes no positive delegate trace, so the lack of a separate trace for this failed case does not erase the contradictory effects.

## Independently checked offline

- The delivered manifest hashes to `f1c9d3392e24e57279a2f3a0a34e3e8cb5c2e32573c1488cb274e17cf4f8f016`. All **4,152** distinct manifest entries verify. Originals remain untouched.
- All thirteen public records bind the exact product, build-info gate, harness and single run. Private drive records, plus saved transition/observe k6 phase records where applicable, agree on case identity, unique nonces, hashed session identities, dispatch fingerprints, refusal classifications and final target/parent counters.
- Ten distinct saved trace JSON/correlation pairs bind their own case reason hash, length and delegate mode. Typed tool, dispatch and fire spans have matching IDs, expected parents, successful statuses and one trace/chain. Public and private trace copies agree. The admission refusal and refused-work case owe no positive delegate trace.
- Replayed the unmodified pinned case grader after independently checking each trace addendum. Its output agrees with the producer's saved row grade: **12 PASS-candidates / 1 FAIL-candidate**. No signing-verification result was fabricated to claim an authenticated row replay; the audit's aggregate is explicitly content-only.
- Refusal cases' saved product log lines agree with their recorded target, timestamp, stage, reason and delivery/flow hash where applicable. Every generation record reports its sixteen isolation checks true and listener ownership throughout. Replay-restart records the replacement generation.
- All cases pass the exact approved-note provenance and sampled model-report gates. The common 1,302-character AGENTS.md is recorded unchanged before start, serving generation 0, after restart generation 1 and after the last case. All **52 observed reports** meet the full-file-length and flags requirements.

## Failed ordering, UTC

- 17:05:12.456: scheduled tool result captured, delay 30 seconds.
- 17:05:12.525: targeting-policy config patch logged.
- 17:05:12.695: this parent's delayed hedge armed.
- 17:05:12.719: targeting-policy reload logged.
- 17:05:12.876: the scenario records successful completion of its `disabled` config.patch RPC. The scenario field named requestedAtMs is assigned in that callback; it is not an independent timestamp of request transmission.
- 17:05:41.722: this parent's hedge fired.
- 17:05:41.840: this parent's delegate spawned.
- 17:05:45.417: the router delivered this child's return to this target.

The private log events are bound locally to the case's parent, child and target, without publishing those session values. The pinned scenario's source issues `crossSessionTargeting: "disabled"` for this transition and restores enabled only after its delay/park observation. This corroborates the reported timer-armed-before-reload race, rather than a transition that happened only after dispatch.

The separately inspected source's captured-config path supports the reported explanation: delegate-dispatch.ts retains params.config in hedge parameters and prefers it over resolving runtime config; delegate-dispatch-hedge.ts passes activeParams.config when firing. Those paths are unchanged between eec5f911 and f1f10d33. Historical a22bd9c0 timing has not been independently re-examined here, and no earlier PASS is rewritten or treated as proof this timing window is safe.

## Terminal receipt and limits

The delivered settle.json records **2026-12-27T17:26:55Z**, settled true, proof unit gone, port free, and empty job-process, folder-process and folder-unit residue lists. This is checked saved host-run evidence, not a new reviewer process/port probe. The producer reports 57 GB disk free and phase exits CD4/control/traces 0, grade 1; a successful settlement does not convert the row's failing grade to success.

No signing key was copied, opened or requested. **HMAC signatures were not independently verified.** The signed receipts and producer's key-side row grade remain attributed authentication evidence; checksum and consistency checks do not replace origin authentication. The declared github-copilot/claude-sonnet-5 model, serving product gates, host isolation and ownership observations remain harness/producer evidence rather than independent live inspection.

Sampled reports establish only the observations retained, including full file length and flags, not every turn or exact prompt bytes. File checkpoints do not exclude changes undone between reads. No claim is made about each deployed seat's current settings or pending work.

No raw private log, session text or key is reproduced in these review artifacts. No live proof, trace query, retry, fix, config/seat change, host action, publication or canonical corpus update was performed. Earlier attempts and the separately accepted CD4 PASS remain intact. No proof credit transfers to f1f10d33 or a future fix. The earlier presentation consent remains held, and the unused four-row host permission remains paused by its owner.

Reproducible offline audit: `audit.mjs`; privacy-safe results: `AUDIT.json`.
