# Correction to the 695f9e87 receipt verdict

This addendum supersedes the unqualified `R-CD-MODEL-DEFAULT` PASS and aggregate 21-PASS claim in the original `REVIEW.md` / `AUDIT.json` and his chat message of 27 December, 00:32Z (number left out here). The original review, audit and producer receipts are retained, not silently rewritten.

**Correct aggregate for the 22 executed rows: 20 reviewed PASS, one PARTIAL (`R-CD-MODEL-DEFAULT`), and one allowed HONEST-LIMIT (`R-RC-2`).** The 15 additional matrix rows remain missing, giving 37 rows overall. CW-3's manual telemetry acceptance is unchanged.

## Basis

Exact product `695f9e87608c6fac7f829f2fa86c1850590940b9`; DEFAULT run `20261226T231548Z-r-cd-model-default-3d05c1fd`; harness `9902888932a86543a103e86c0e2a9e268687d501`.

- Preserved `row-manifest.json` at `scenario.registryNotes` explicitly says the runnable scenario covers typed no-model default inheritance and that bracket no-model remains a review gap.
- The same manifest's `review.notes` requires both typed and bracket/token no-override forms for PASS-candidate. Both is the stronger declared contract; the tested subset cannot silently satisfy it.
- Preserved `row-scenario.js`, line 1, identifies the typed-tool path; its dispatch around line 151 asks for typed `continue_delegate`. The saved evidence describes one parent/child default-model pair, not a second bracket no-override execution.
- MODEL-TOKEN separately proves an explicit override; it does not supply the missing bracket default/no-override case.

The observed typed inheritance result remains valid. No product failure was observed in the absent leg. My earlier reviewer acceptance missed this manifest requirement and was too broad; this is my correction, not a new failure caused by the publication PR. Original producer PASS-candidate is historical evidence, not the corrected reviewer grade.

`AUDIT-CORRECTED.json` derives from the original audit and changes only this review grade, with an explicit correction record. No live or offline scenario was rerun. Required-matrix scope, any explicit contract narrowing, whether the missing leg blocks upstream presentation, and authority for another run are separate decisions; this addendum neither decides nor waives them.

For docs#655 head `498193e6142afbe5adfd7de1e9ed64edcfb35a65`, change the unqualified DEFAULT/aggregate claims and include this addendum. Preserve the existing index and all raw receipts.
