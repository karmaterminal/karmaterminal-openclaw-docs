# R-CW-5 / R-CW-6 — reviewed PARTIAL

Target 695f9e87608c6fac7f829f2fa86c1850590940b9. Bundle ~/i_have_a_pet_human/scratch/proofs-695f9e87-cw56. Published all.sha256 digest db1bdc8194d989633cb30fbd016c982d7ab387a5ab565a7afb2a54d82ba50d73 matches; all74 listed files verify, including earlier setup failures. Original files untouched.

Accepted BOTH as reviewed PARTIAL, not PASS. Exact stated harness d0f178ed47643a4418cc91943c478ea4be8d8c59 fetched; row manifests explicitly impose process-local PARTIAL ceilings. Bundle does not carry a standalone hash-bound harness source snapshot; execution harness pin is operator attribution, while manifest ceiling/source was independently read at that pin. Both preflight-gate.json receipts agree: behavioral PASS-candidate capped by row-cap + required-preflight, CW5A/CW6A missing. No Gateway/model/trace-to-run claim or missing preflight inferred.

Summary records serial runs CW5 01:40:30–01:42:49Z, CW6 01:42:49–01:44:58Z, exit0 each. Candidate package.json/lock SHA256 recomputed from local exact Git objects and match receipt fields. Readiness, clean tracked source before/after, dependency generation/install and fixture results agree.

- CW5: costCap100;99 and100 allowed,101 cost-capped. Candidate dispatch suite5/5, typed surface2/2, reportParsed/everyTestPassed, zero failed/skipped/todo. No rejected-hop durable work/spawn in the fixture.
- CW6: maxLength3;hop2/3 accepted,hop4 chain-capped before second spawn. Typed continue_work/runtime boundary and durable reload counts remain3; rejected flow failed with cap reason; recovery attempt remains rejected. Public-artifact-safety passes.
- Cleanup receipts report source unchanged/clean, worktrees removed, no Gateway/config/production-state changes. These are saved harness receipts, not own fresh remote deletion/process verification.
- children.log contains33 records, all no-opt. This is recorded argv evidence, not an independent host trace. No test/fixture/model/Gateway rerun by Cael.

Aggregate accepted disposition:22PASS / 2PARTIAL / 1allowedlimit / 12missing. Preserve21livePASS +1offline source-contract PASS distinction; these two new rows are process-local PARTIAL, not added live passes. Earlier failed starts remain failures to obtain product evidence. No canonical index fold, full-matrix or merge/deploy readiness asserted.
