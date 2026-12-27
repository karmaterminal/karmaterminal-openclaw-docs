# 695f9e87 proof receipt review

**Accepted for the exact-head proof gate: 21 reviewed PASS rows and one allowed HONEST-LIMIT (`R-RC-2`).** This accepts the 20 supplied PASS-candidates plus the separate manual reason-telemetry review for `R-CW-3`. It is not 22 successful compactions, a canonical corpus fold, a CI result, an upstream publication, or a seat-upgrade GO.

Product/runtime: `695f9e87608c6fac7f829f2fa86c1850590940b9`. Harness: `9902888932a86543a103e86c0e2a9e268687d501` for first attempts; `349ba0bd3984cf0153ff2246e93ef4bdfc6d5a3c` for the five selected second attempts. Runtime is the isolated proof Gateway, not the live fleet seats.

## Verified custody and identity

- Published manifest `run/head-695f9e87/all.sha256`: SHA256 `e0a038bf9ef9287ce66edb73afd5ef30ccb48fe5f4e25d884c55a6ebb9a97a5f`; all 982 listed files independently match.
- All 22 selected row metadata and provenance records bind the same full candidate/runtime SHA. The 44 selected manifest/scenario copies independently match both their frozen hashes and Git blobs at the stated harness revisions.
- Row exits, effective results, evidence, correlation receipts and saved trace JSON were reconciled; PASS was not inferred from wrapper exit or summary text alone. `AUDIT.json` records the selected row/run/batch and independent byte/trace checks.
- Continuation trace receipts are unique and agree with saved trace IDs. CW-TOKEN and RC-1 use the separate `tool-trace-correlation.v1` contract (`uniqueTrace: true`), not the continuation result-class field. CD-2 uses its row-scoped authoritative lifecycle/topology join instead.
- Read-only inspection only: no supplied harness/script was executed; no row was rerun, model called, live host changed, or original receipt rewritten.

## Row-specific decisions

- **CW-3 accepted:** the review join is bound to this row/run, product, harness, chain and trace; all source digests checked. Independently inspected work/fire spans are distinct, share the recorded tool parent and chain, report OK, and agree on `reason.present`, length 64 and hash `a82ffdd98b459469`. An independent scan of eight public evidence/log/trace files found neither raw reason prefix nor raw sentinel prefix. The helper's outgoing-redaction count is zero. Original PARTIAL remains untouched; this document supplies the missing manual acceptance.
- **CW-3 limits retained:** public evidence intentionally removes the nonce, so this offline review cannot independently recompute the rendered reason fingerprint. It checks exact contract bytes, matching recorded fingerprints, topology and absence of the raw reason; no new live acquisition or wider telemetry claim is made. Frozen source expectations exist for manifest/scenario; other helper digests are custody records, now additionally covered by the published bundle manifest.
- **RC-2 accepted only as the allowed honest limit:** the invocation-bound tool result measured below the 70% threshold and refused compaction. It does not establish the post-compaction path.
- **OBS-1 second attempt accepted:** source-bound repaired scenario reads the saved status-card result while one delegate is pending, including build, context, continuation and structural route checks. The earlier model-asserted observation is not reused.
- **MODEL-CHAINED-ALT second attempt accepted:** observed depth-two child selection/runtime metadata and return agree; the repaired harness no longer treats omission of the word MODEL as a product failure.
- **TOKEN second attempt accepted:** authoritative row receipt binds one raw-final-text origin and one delegate, complete task pagination, parser detection, delegate ownership/completion, and the delegate-minted token's return to the origin. It is not a prompt-known echo or typed-tool substitute.
- **CD-4 second attempt accepted:** target was primed, the child completed, the return reached the target and not the dispatching parent. The original first-meeting/bootstrap failure remains exit 1 despite its erroneous PASS summary.
- **CD-3 second attempt accepted:** measured usage reached 77%, the accepted compaction request released the staged child, its minted token and requester return are bound, and saved trace/correlation is present. The VU-emitted PASS owns live evidence; handleSummary's separate PARTIAL/null snapshot is preserved. First attempt's missing-Next summary failure remains PARTIAL and does not count as a product compaction failure.
- **Self-continuation scope retained:** child hop two executing and the spawned child's parent return are covered; no claim is made that hop-two output was itself delivered to the parent.

The five first attempts remain exactly as recorded. Later reruns are separately selected, not replacements in the original files. Model-specific receipts establish the tested choices on this runtime, not all providers or all seats. Remaining related tests and CI are separate gates owned by their existing runners; this review does not restart that mountain.
