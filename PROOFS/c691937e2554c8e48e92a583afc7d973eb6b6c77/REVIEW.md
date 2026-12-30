# Exact-head proof adjudication — c691937e

## Custody and scope
Product `c691937e2554c8e48e92a583afc7d973eb6b6c77`; harness `a100a79e747a3f22f5d806c7213c70f0addcafc0`; kit `942fd84bbd535728f6b9e52bdcb5adc40fef5012`. Verified the 5,054-file full packet, 7,539-file covenant packet, and 25-file offline status packet against their checksum lists. Verified the saved candidate/runtime and harness bindings for live row receipts. Originals remain unchanged.

## Verdicts
- **28 reviewed execution records:** 25 PASS and 3 PARTIAL. Typed and bracket MODEL-DEFAULT share one matrix row, so **27 reviewed matrix rows: 24 PASS and 3 PARTIAL**. This is not an all-matrix claim.
- **Main live run:** 20 accepted behavioral PASS candidates, including R-CD-3 (staged delegation, accepted compaction, bound child report and return). R-CD-4 separately passed. R-CW-3 is a manual PASS after the recovered trace and redaction review bound to this exact run (16/16 predicates); preserve the producer's PARTIAL. R-RC-2 stays PARTIAL because the first request came before the wake. The later 1% against 70% refusal is retained separately, not a successful compaction.
- **Recipient authority:** 13/13 accepted, ten same-case trace joins and three direct passes. Each used Gateway generation has positive flag readback and 16/16 boundary checks.
- **Return covenant:** row PASS. Positive restart returned service after an observed 9.011 seconds at 500 ms sampling and kept authority. Both serving generations have 16/16 boundary checks. The negative replacement exited before readiness: its expected FAIL retained the old authority and failure body, with no usable replacement or fallback (`holds: true`). The old serving process has 16/16 checks; no boundary witness is claimed for the replacement that never served. All four Gateway starts have positive flag readback. This is evidence for the supervised restart branch only.
- **R-CW-5 / R-CW-6:** PARTIAL. Fixtures passed but are capped, and exact-head R-CW-5A / R-CW-6A receipts are missing. The two grader JSON files preserve both reasons.
- **R-OBS-STATUS:** accepted for the exact-source offline formatter contract; not live status evidence.

## Coverage and cleanup
The two unread setup children and the R-CD-1 sighting remain unverified. Eight confirmed unflagged Gateway children were version probes, not product workers; the unflagged harness preflight is separate. No blanket flag-coverage claim. The covenant reader was interrupted around 02:36Z and resumed; all four Gateway identities were observed, not all processes during the gap.

The full run settled at 02:28:28Z, exit 0. Step `nogw` returned 5 on its final 40 GB disk check, after both fixture exits were already 0. The covenant run settled at 02:36:51Z, exit 0. Saved readbacks report no remaining owned unit/process and a free port. No new host probes or live reruns were made.

Static checks, the stopped-command stress-test failures, upstream CI, PostgreSQL, the seat composite, and deployment approval are outside this audit. This review does not change the source receipts or authorize a push or deploy.
