# Continuation proofs at `c691937e`

Product: **`c691937e2554c8e48e92a583afc7d973eb6b6c77`**, the commit for
[openclaw/openclaw#129388](https://github.com/openclaw/openclaw/pull/129388) of 30 December 2026. No seat-only change is in it.

**Every row of the 37-row matrix that tests the product ran at this exact commit, once, and was reviewed:**
**24 pass and 3 are partial.** `R-RC-2` is partial because the model asked too early, `R-CW-5` and `R-CW-6` by their own rules. 22 of the 27
rows ran live on one Gateway. The two authority rows start Gateways of their own. Three rows need no Gateway.
**The other 10 rows only check the files of an older corpus**, `1cc8f4e3`, and nothing of this commit. They were not run for it, and count as
missing here. This is not a complete corpus, and
`PROOFS/INDEX.json` does not point here.

| | |
| --- | --- |
| Runtime | an isolated Gateway built from this commit. No live seat runs it |
| Models | `github-copilot/claude-sonnet-5`, and `github-copilot/claude-haiku-4.5` where a row needs a second one |
| Harness | docs `a100a79e747a3f22f5d806c7213c70f0addcafc0`, reviewed before the run; it is karmaterminal/karmaterminal-openclaw-docs#674 |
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
| [`R-RC-2`](R-RC-2/EVIDENCE.md) | partial |

- **`R-CD-MODEL-DEFAULT`** asks for two forms: a typed call and a bracket, both without a model. Each has its own run, and
  in both the delegate ran on its parent's model. That model was also the Gateway's default, so these runs can't tell
  inheriting from falling back to the default.
- **`R-RC-2`** is partial. The child has to ask for compaction after its own wake. This time the model asked once before it, and was
  refused because its context had not been measured yet. After the wake it asked again and was refused at 1% against the 70% threshold.
  The harness judges the first request. `R-CD-3` shows an accepted compaction.
- **`R-CW-3`** is recorded as `PARTIAL-candidate` until its telemetry check has been read. Cael read it.

## The two authority rows

| row | result | what ran |
| --- | --- | --- |
| [`R-CD-RECIPIENT-AUTHORITY`](R-CD-RECIPIENT-AUTHORITY/EVIDENCE.md) | pass | 13 of 13 cases, in one run |
| [`R-CD-RETURN-COVENANT-AUTHORITY`](R-CD-RETURN-COVENANT-AUTHORITY/EVIDENCE.md) | pass | both cases, in one run |

- **`R-CD-RECIPIENT-AUTHORITY`**: in `unauthorized-admission` and `unauthorized-dispatch` the harness makes the call itself, through the
  Gateway's `tools.invoke`. So these two cases do not show a model's own call being refused. The other 11 do use a model.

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

These ten read `PROOFS/1cc8f4e3d617ef6f173283ef83d7b739a4995734`, which `PROOFS/INDEX.json` names for them, and nothing of this commit.
They were not run again for it.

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
- **One test fails now and then at this commit,** outside this matrix: `server.continuation-stopped-command.product.test.ts` passed 45 of 48 times,
  eight at once. In the other three the parent was not called again within 90 seconds after a stopped command. It matches the symptom of a
  known fault; the cause of these three is not confirmed.
- **The V8 option `--no-opt`,** which this host needs for its processor, is not shown for every process of the proof Gateway. Its own command has it, and every process
  that was seen running a script of the product. Short `node --version` checks run without it, and three processes could not be identified.
- The results hold for the models and the runtime above, not for every provider or every seat.
- Earlier corpora keep their own commit. Nothing is carried over from them.
