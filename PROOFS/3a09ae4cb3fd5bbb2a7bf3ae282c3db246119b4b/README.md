# Continuation proofs at `3a09ae4c`

Product: **`3a09ae4cb3fd5bbb2a7bf3ae282c3db246119b4b`**, the head of
[openclaw/openclaw#129388](https://github.com/openclaw/openclaw/pull/129388) on 27 December 2026. No seat-only change is in it.

**Every row of the 37-row matrix that tests the product has run at this exact commit, and was reviewed:**
**24 pass, 2 are partial by their own rules, and 1 is an honest limit.** 22 of the 27 rows ran live on one Gateway, one attempt for
each. The two authority rows start Gateways of their own and ran twice, whole. Three rows need no Gateway.
**The other 10 rows only check the files of an older corpus**, `1cc8f4e3`. Those checks pass, but they test nothing of this commit, so the
rows count as missing here. This is not a complete corpus, and
`PROOFS/INDEX.json` does not point here.

| | |
| --- | --- |
| Runtime | an isolated Gateway built from this commit. No live seat runs it |
| Models | `github-copilot/claude-sonnet-5`, and `github-copilot/claude-haiku-4.5` where a row needs a second one |
| Harness | docs `f108c54c5e896f8f47f6c6d0c64e0573d139455e`, on `main` when it ran. The two authority rows: docs `96b140ad501ee6b26db143db2e4c24e75a0ceb43` for the attempt that counts |
| Reviewer | Cael, who ran none of the rows: [`REVIEW.md`](REVIEW.md) and [`AUDIT.json`](AUDIT.json) |
| Machine-readable | [`proofs-manifest.json`](proofs-manifest.json) |

## Rows that ran

| row | result |
| --- | --- |
| [`R-CD-1`](R-CD-1/EVIDENCE.md) | pass |
| [`R-CD-2`](R-CD-2/EVIDENCE.md) | pass |
| [`R-CD-3`](R-CD-3/EVIDENCE.md) | pass |
| [`R-CD-4`](R-CD-4/EVIDENCE.md) | pass |
| [`R-CD-CHAINED-DEPTH-2`](R-CD-CHAINED-DEPTH-2/EVIDENCE.md) | pass |
| [`R-CD-MODEL-CHAINED-ALT`](R-CD-MODEL-CHAINED-ALT/EVIDENCE.md) | pass |
| [`R-CD-MODEL-DEFAULT`](R-CD-MODEL-DEFAULT/EVIDENCE.md) | pass |
| [`R-CD-MODEL-TOKEN`](R-CD-MODEL-TOKEN/EVIDENCE.md) | pass |
| [`R-CD-MODEL-TOOL`](R-CD-MODEL-TOOL/EVIDENCE.md) | pass |
| [`R-CD-SILENT`](R-CD-SILENT/EVIDENCE.md) | pass |
| [`R-CD-TOKEN`](R-CD-TOKEN/EVIDENCE.md) | pass |
| [`R-CONFIG-DEFAULTS`](R-CONFIG-DEFAULTS/EVIDENCE.md) | pass |
| [`R-CONFIG-INTERSESSION`](R-CONFIG-INTERSESSION/EVIDENCE.md) | pass |
| [`R-CW-1`](R-CW-1/EVIDENCE.md) | pass |
| [`R-CW-2`](R-CW-2/EVIDENCE.md) | pass |
| [`R-CW-3`](R-CW-3/EVIDENCE.md) | pass |
| [`R-CW-4`](R-CW-4/EVIDENCE.md) | pass |
| [`R-CW-DELEGATE-SELF-CONTINUATION`](R-CW-DELEGATE-SELF-CONTINUATION/EVIDENCE.md) | pass |
| [`R-CW-TOKEN`](R-CW-TOKEN/EVIDENCE.md) | pass |
| [`R-OBS-1`](R-OBS-1/EVIDENCE.md) | pass |
| [`R-RC-1`](R-RC-1/EVIDENCE.md) | pass |
| [`R-RC-2`](R-RC-2/EVIDENCE.md) | honest limit |

- **`R-CD-MODEL-DEFAULT`** asks for two forms: a typed call and a bracket, both without a model. Each has its own run, and
  in both the delegate ran on its parent's model. That model was also the Gateway's default, so these runs can't tell
  inheriting from falling back to the default.
- **`R-RC-2`** shows that compaction is refused below the 70% context threshold. It does not show the compaction
  path; `R-CD-3` does.
- **`R-CW-3`** is recorded as `PARTIAL-candidate` until its telemetry check has been read. Cael read it.

## The two authority rows

| row | result | attempts |
| --- | --- | --- |
| [`R-CD-RECIPIENT-AUTHORITY`](R-CD-RECIPIENT-AUTHORITY/EVIDENCE.md) | pass | 11 of 13 cases, then 13 of 13 |
| [`R-CD-RETURN-COVENANT-AUTHORITY`](R-CD-RETURN-COVENANT-AUTHORITY/EVIDENCE.md) | pass | one of two cases, then both |

- Both first attempts fell short because of the harness, not the product. The harness was corrected and reviewed, and then both rows ran
  again whole. Both attempts are here.
- **`R-CD-RECIPIENT-AUTHORITY`**: in `unauthorized-admission` and `unauthorized-dispatch` the harness makes the call itself, through the
  Gateway's `tools.invoke`. In the first attempt the model had declined to make it. So these two cases do not show a model's own call
  being refused. The other 11 do use a model.
- `unauthorized-dispatch` shows this commit's timer fix on a running Gateway: a delegate that was already waiting is refused
  if targeting another session is turned off before its timer fires.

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

## Rows that only check an older corpus

All ten checks ran offline on 27 December 2026 and ended PASS-candidate. They read `PROOFS/1cc8f4e3d617ef6f173283ef83d7b739a4995734`,
which `PROOFS/INDEX.json` names for them, and nothing of this commit. So their result is no evidence for it.
For `R-CD-COLLECTION-ON-COLLAPSE` the harness also lists two trace receipts as owed.

| row | how it runs |
| --- | --- |
| [`R-CD-COLLECTION-ON-COLLAPSE`](R-CD-COLLECTION-ON-COLLAPSE/EVIDENCE.md) | offline: checks committed corpus files, runs no product |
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

- `REVIEW.md` lists the limits of single rows.
- Related tests, PostgreSQL checks and CI have their own receipts. This page does not mark them green.
- `R-CD-4` ran with a note in the proof workspace that says what the test messages are. Its page gives the terms.
- The results hold for the models and the runtime above, not for every provider or every seat.
- Earlier corpora keep their own commit. Nothing is carried over from them.
