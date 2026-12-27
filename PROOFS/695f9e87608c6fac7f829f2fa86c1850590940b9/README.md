# Continuation proofs at `695f9e87`

Product: **`695f9e87608c6fac7f829f2fa86c1850590940b9`**, the pure continuation line for
[openclaw/openclaw#129388](https://github.com/openclaw/openclaw/pull/129388). No seat-only change is in it.

**22 live rows ran at this exact commit and were reviewed: 21 pass, and one is an honest limit.**
**Three more rows ran without a Gateway: one source check passes, and two fixtures are partial by their own rules.**
**The other 12 rows of the 37-row matrix have not run at this commit.** So this is not a complete corpus, and
`PROOFS/INDEX.json` does not point here.

| | |
| --- | --- |
| Runtime | an isolated Gateway built from this commit. No live seat runs it |
| Models | `github-copilot/claude-sonnet-5`, and `github-copilot/claude-haiku-4.5` where a row needs a second one |
| Reviewer | Cael, who ran none of the rows: [`REVIEW.md`](REVIEW.md) and [`AUDIT.json`](AUDIT.json), then for one row [`CORRECTION-MODEL-DEFAULT.md`](CORRECTION-MODEL-DEFAULT.md) with [`AUDIT-CORRECTED.json`](AUDIT-CORRECTED.json), and last [`DEFAULT-BOTH-LEGS-ACCEPTANCE.md`](DEFAULT-BOTH-LEGS-ACCEPTANCE.md) and [`CW56-PARTIAL-ACCEPTANCE.md`](CW56-PARTIAL-ACCEPTANCE.md) |
| Machine-readable | [`proofs-manifest.json`](proofs-manifest.json) |

## Rows that ran

| row | result | runs |
| --- | --- | --- |
| [`R-CD-1`](R-CD-1/EVIDENCE.md) | pass | 1 |
| [`R-CD-2`](R-CD-2/EVIDENCE.md) | pass | 1 |
| [`R-CD-3`](R-CD-3/EVIDENCE.md) | pass | 2, the second accepted |
| [`R-CD-4`](R-CD-4/EVIDENCE.md) | pass | 2, the second accepted |
| [`R-CD-CHAINED-DEPTH-2`](R-CD-CHAINED-DEPTH-2/EVIDENCE.md) | pass | 1 |
| [`R-CD-MODEL-CHAINED-ALT`](R-CD-MODEL-CHAINED-ALT/EVIDENCE.md) | pass | 2, the second accepted |
| [`R-CD-MODEL-DEFAULT`](R-CD-MODEL-DEFAULT/EVIDENCE.md) | pass | 2, one for each form |
| [`R-CD-MODEL-TOKEN`](R-CD-MODEL-TOKEN/EVIDENCE.md) | pass | 1 |
| [`R-CD-MODEL-TOOL`](R-CD-MODEL-TOOL/EVIDENCE.md) | pass | 1 |
| [`R-CD-SILENT`](R-CD-SILENT/EVIDENCE.md) | pass | 1 |
| [`R-CD-TOKEN`](R-CD-TOKEN/EVIDENCE.md) | pass | 2, the second accepted |
| [`R-CONFIG-DEFAULTS`](R-CONFIG-DEFAULTS/EVIDENCE.md) | pass | 1 |
| [`R-CONFIG-INTERSESSION`](R-CONFIG-INTERSESSION/EVIDENCE.md) | pass | 1 |
| [`R-CW-1`](R-CW-1/EVIDENCE.md) | pass | 1 |
| [`R-CW-2`](R-CW-2/EVIDENCE.md) | pass | 1 |
| [`R-CW-3`](R-CW-3/EVIDENCE.md) | pass | 1 |
| [`R-CW-4`](R-CW-4/EVIDENCE.md) | pass | 1 |
| [`R-CW-DELEGATE-SELF-CONTINUATION`](R-CW-DELEGATE-SELF-CONTINUATION/EVIDENCE.md) | pass | 1 |
| [`R-CW-TOKEN`](R-CW-TOKEN/EVIDENCE.md) | pass | 1 |
| [`R-OBS-1`](R-OBS-1/EVIDENCE.md) | pass | 2, the second accepted |
| [`R-RC-1`](R-RC-1/EVIDENCE.md) | pass | 1 |
| [`R-RC-2`](R-RC-2/EVIDENCE.md) | honest limit | 1 |

- **`R-CD-MODEL-DEFAULT`** asks for two forms: a typed call and a bracket, both without a model. Each has its own run, and
  in both the delegate ran on its parent's model. That model was also the Gateway's default, so these runs can't tell
  inheriting from falling back to the default. The row was partial until the bracket form had run.
- **`R-RC-2`** shows that compaction is refused below the 70% context threshold. It does not show the compaction
  path; `R-CD-3` does.
- **`R-CW-3`** is recorded as `PARTIAL-candidate` until a person reads its telemetry. Cael read and accepted it.
- **Five rows needed a second run.** Four first runs failed on the test's side: how it asked, what it counted or a
  leftover file. In the fifth, `R-CD-3`, the model wrote an unusable summary and the product correctly compacted
  nothing. The first runs are kept, and each `EVIDENCE.md` says what happened.

## Rows that ran without a Gateway

| row | result | what ran |
| --- | --- | --- |
| [`R-OBS-STATUS`](R-OBS-STATUS/EVIDENCE.md) | pass | the product's own function for the status line, read from its source |
| [`R-CW-5`](R-CW-5/EVIDENCE.md) | partial | the cost cap, in the product's own code and tests |
| [`R-CW-6`](R-CW-6/EVIDENCE.md) | partial | the chain length limit, in the product's own code and tests |

- **`R-OBS-STATUS`** shows that the line appears for an active continuation and is left out for a clean session. It is
  not a check of a running Gateway.
- **`R-CW-5` and `R-CW-6`** passed everything they check. Their manifests cap them at partial, because no Gateway runs
  and the preflight receipts `R-CW-5A` and `R-CW-6A` are missing.

## Rows that have not run at this commit

| row | how it runs |
| --- | --- |
| [`R-CD-COLLECTION-ON-COLLAPSE`](R-CD-COLLECTION-ON-COLLAPSE/EVIDENCE.md) | offline: checks committed corpus files, runs no product |
| [`R-CD-RECIPIENT-AUTHORITY`](R-CD-RECIPIENT-AUTHORITY/EVIDENCE.md) | live, but needs a runner of its own |
| [`R-CD-RETURN-COVENANT-AUTHORITY`](R-CD-RETURN-COVENANT-AUTHORITY/EVIDENCE.md) | live, but needs a runner of its own |
| [`R-CD-RETURN-OVERLAP`](R-CD-RETURN-OVERLAP/EVIDENCE.md) | offline: checks committed corpus files, runs no product |
| [`R-CW-7`](R-CW-7/EVIDENCE.md) | offline: checks committed corpus files, runs no product |
| [`R-CW-DELEGATE-CHILD-LIVE`](R-CW-DELEGATE-CHILD-LIVE/EVIDENCE.md) | offline: checks committed corpus files, runs no product |
| [`R-CW-DELEGATE-TOKEN`](R-CW-DELEGATE-TOKEN/EVIDENCE.md) | offline: checks committed corpus files, runs no product |
| [`R-CW-MULTI`](R-CW-MULTI/EVIDENCE.md) | offline: checks committed corpus files, runs no product |
| [`R-CW-MULTI-COLLAPSE`](R-CW-MULTI-COLLAPSE/EVIDENCE.md) | offline: checks committed corpus files, runs no product |
| [`R-OBS-2`](R-OBS-2/EVIDENCE.md) | offline: checks committed corpus files, runs no product |
| [`R-REGRESSION-TRAP-TESTS`](R-REGRESSION-TRAP-TESTS/EVIDENCE.md) | offline: checks committed corpus files, runs no product |
| [`R-TRACE-REDACTION-1121`](R-TRACE-REDACTION-1121/EVIDENCE.md) | offline: checks committed corpus files, runs no product |

## What this does not show

- Related tests, PostgreSQL checks and CI have their own receipts. This page does not mark them green.
- The results hold for the models and the runtime above, not for every provider or every seat.
- Earlier corpora keep their own commit. Nothing is carried over from them.
