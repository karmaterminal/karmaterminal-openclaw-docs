# Continuation proofs at `eec5f911`

Product: **`eec5f91191468cb0ad46816d7699f71ec38115a3`**, the head of
[openclaw/openclaw#129388](https://github.com/openclaw/openclaw/pull/129388) on 27 December 2026. No seat-only change is in it.

**4 live rows ran at this exact commit, one attempt for each, and were reviewed: 3 pass, 1 partial.**
**The other 33 rows of the 37-row matrix have not run at this commit.** So this is not a complete corpus, and
`PROOFS/INDEX.json` does not point here.

The commit merges upstream into the one before it. These four rows were chosen for that step. The last commit with a larger set is [`65efc50f`](../65efc50fd0218b5b402ce5aa649b986b7f6e1abe/README.md):
22 pass, 2 partial, 1 honest limit and 12 missing. Those results belong to that commit. None is carried here.

| | |
| --- | --- |
| Runtime | an isolated Gateway built from this commit. No live seat runs it |
| Model | `github-copilot/claude-sonnet-5` |
| Harness | docs `a2cdc5a2301ca110c50cb293941fe693b10021f4`, on `main` when it ran |
| Reviewer | Cael, who ran none of the rows: [`REVIEW.md`](REVIEW.md) and [`AUDIT.json`](AUDIT.json) |
| Machine-readable | [`proofs-manifest.json`](proofs-manifest.json) |

## Rows that ran

| row | result | what it shows |
| --- | --- | --- |
| [`R-CD-1`](R-CD-1/EVIDENCE.md) | pass | The delegate was scheduled, its child ran, and its answer came back to the session that asked. |
| [`R-CD-2`](R-CD-2/EVIDENCE.md) | pass | A silent delegate finished and woke its session, and nothing was posted to a channel. The harness did not keep this row's trace; it was fetched again afterwards and matches the receipt's fingerprints. |
| [`R-CD-4`](R-CD-4/EVIDENCE.md) | partial | The child finished and the Gateway logged a targeted delivery, but the target session never gave the required acknowledgment. The row could not show the return being used, and it does not show a routing fault. |
| [`R-CW-1`](R-CW-1/EVIDENCE.md) | pass | A session scheduled its own later turn with `continue_work`, and that turn came. |

## What this does not show

- The 33 missing rows: [`R-CD-3`](R-CD-3/EVIDENCE.md), [`R-CD-CHAINED-DEPTH-2`](R-CD-CHAINED-DEPTH-2/EVIDENCE.md), [`R-CD-COLLECTION-ON-COLLAPSE`](R-CD-COLLECTION-ON-COLLAPSE/EVIDENCE.md), [`R-CD-MODEL-CHAINED-ALT`](R-CD-MODEL-CHAINED-ALT/EVIDENCE.md), [`R-CD-MODEL-DEFAULT`](R-CD-MODEL-DEFAULT/EVIDENCE.md), [`R-CD-MODEL-TOKEN`](R-CD-MODEL-TOKEN/EVIDENCE.md), [`R-CD-MODEL-TOOL`](R-CD-MODEL-TOOL/EVIDENCE.md), [`R-CD-RECIPIENT-AUTHORITY`](R-CD-RECIPIENT-AUTHORITY/EVIDENCE.md), [`R-CD-RETURN-COVENANT-AUTHORITY`](R-CD-RETURN-COVENANT-AUTHORITY/EVIDENCE.md), [`R-CD-RETURN-OVERLAP`](R-CD-RETURN-OVERLAP/EVIDENCE.md), [`R-CD-SILENT`](R-CD-SILENT/EVIDENCE.md), [`R-CD-TOKEN`](R-CD-TOKEN/EVIDENCE.md), [`R-CONFIG-DEFAULTS`](R-CONFIG-DEFAULTS/EVIDENCE.md), [`R-CONFIG-INTERSESSION`](R-CONFIG-INTERSESSION/EVIDENCE.md), [`R-CW-2`](R-CW-2/EVIDENCE.md), [`R-CW-3`](R-CW-3/EVIDENCE.md), [`R-CW-4`](R-CW-4/EVIDENCE.md), [`R-CW-5`](R-CW-5/EVIDENCE.md), [`R-CW-6`](R-CW-6/EVIDENCE.md), [`R-CW-7`](R-CW-7/EVIDENCE.md), [`R-CW-DELEGATE-CHILD-LIVE`](R-CW-DELEGATE-CHILD-LIVE/EVIDENCE.md), [`R-CW-DELEGATE-SELF-CONTINUATION`](R-CW-DELEGATE-SELF-CONTINUATION/EVIDENCE.md), [`R-CW-DELEGATE-TOKEN`](R-CW-DELEGATE-TOKEN/EVIDENCE.md), [`R-CW-MULTI`](R-CW-MULTI/EVIDENCE.md), [`R-CW-MULTI-COLLAPSE`](R-CW-MULTI-COLLAPSE/EVIDENCE.md), [`R-CW-TOKEN`](R-CW-TOKEN/EVIDENCE.md), [`R-OBS-1`](R-OBS-1/EVIDENCE.md), [`R-OBS-2`](R-OBS-2/EVIDENCE.md), [`R-OBS-STATUS`](R-OBS-STATUS/EVIDENCE.md), [`R-RC-1`](R-RC-1/EVIDENCE.md), [`R-RC-2`](R-RC-2/EVIDENCE.md), [`R-REGRESSION-TRAP-TESTS`](R-REGRESSION-TRAP-TESTS/EVIDENCE.md), [`R-TRACE-REDACTION-1121`](R-TRACE-REDACTION-1121/EVIDENCE.md).
- `REVIEW.md` lists the limits of single rows. The harness's signatures were not recomputed by the reviewer.
- Tests, PostgreSQL checks and CI have their own receipts. This page does not mark them green.
- The results hold for the model and the runtime above, not for every provider or every seat.
