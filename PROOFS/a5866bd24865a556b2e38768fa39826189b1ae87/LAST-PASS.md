# Last same-row PASS for each live-suite row (classification prep)

This is a working draft for product `a5866bd24865a556b2e38768fa39826189b1ae87`. Nothing here is a verdict.
When each row on this candidate is terminal, I'll classify it against the PASS named here, using the
`run-k6-proofs` triage: product diff and harness diff, judged separately.

- Row list: `tools/k6-proofs/scripts/list-runnable-rows.mjs live-suite` at docs D `2d67f0a5016a3307ded6db2ef8d2867469893574` (37 IDs, PREFLIGHT included).
- Source: every `PROOFS/<sha>/proofs-manifest.json` on docs `main` @ `2d67f0a5016a3307ded6db2ef8d2867469893574`, read from git, not from a checkout.
- "Last" means the most recent corpus by the date its manifest was first added. **fresh** means the row was fired in that corpus.
  Static-validator carries and historical-baseline consumers don't count as fresh.
- `pass-corpora` counts every corpus that lists the row as `pass`, carried ones included.

| row | last PASS corpus | manifest added | first test case | basis |
| --- | --- | --- | --- | --- |
| `PREFLIGHT` | `b27a2624ed33` | 2026-08-09 | `-` | fresh; pass-corpora=1, fresh=1 |
| `R-CD-1` | `f15237ec9218` | 2026-10-29 | `20261030T012952Z-r-cd-1-44aa4c89` | fresh; pass-corpora=59, fresh=7 |
| `R-CD-2` | `6ee7eca2a4ce` | 2026-07-17 | `r-cd-2-silent-wake` | fresh; pass-corpora=39, fresh=1 |
| `R-CD-3` | `3821eaef7267` | 2026-09-20 | `20260920T142055Z-r-cd-3-743bccb7` | fresh; pass-corpora=55, fresh=3 |
| `R-CD-4` | `f15237ec9218` | 2026-10-29 | `20261030T013415Z-r-cd-4-44aa4c89` | fresh; pass-corpora=55, fresh=4 |
| `R-CD-CHAINED-DEPTH-2` | `f15237ec9218` | 2026-10-29 | `20261030T013602Z-r-cd-chained-depth-2-44aa4c89` | fresh; pass-corpora=44, fresh=4 |
| `R-CD-COLLECTION-ON-COLLAPSE` | `3821eaef7267` | 2026-09-20 | `20260920T142540Z-r-cd-collection-on-collapse-743bccb7` | fresh; pass-corpora=51, fresh=2 |
| `R-CD-MODEL-CHAINED-ALT` | `f15237ec9218` | 2026-10-29 | `20261030T013654Z-r-cd-model-chained-alt-44aa4c89` | fresh; pass-corpora=38, fresh=5 |
| `R-CD-MODEL-DEFAULT` | `f15237ec9218` | 2026-10-29 | `20261030T012803Z-r-cd-model-default-9293c0ac` | fresh; pass-corpora=39, fresh=5 |
| `R-CD-MODEL-TOKEN` | `f15237ec9218` | 2026-10-29 | `20261030T013747Z-r-cd-model-token-44aa4c89` | fresh; pass-corpora=38, fresh=5 |
| `R-CD-MODEL-TOOL` | `f15237ec9218` | 2026-10-29 | `20261030T013826Z-r-cd-model-tool-44aa4c89` | fresh; pass-corpora=34, fresh=5 |
| `R-CD-RECIPIENT-AUTHORITY` | none | - | - | **new/unproved**: no PASS in any corpus on docs main |
| `R-CD-RETURN-OVERLAP` | `f15237ec9218` | 2026-10-29 | `20261030T013904Z-r-cd-return-overlap-44aa4c89` | fresh; pass-corpora=43, fresh=5 |
| `R-CD-SILENT` | `08c37a156217` | 2026-10-29 | `20261029T214550Z-r-cd-silent-7ec4c1cf` | fresh; pass-corpora=54, fresh=5 |
| `R-CD-TOKEN` | `4afd560feb51` | 2026-07-12 | `-` | carried-only; pass-corpora=39, fresh=0; carried only: no freshly fired PASS found; find the fired producer by hand |
| `R-CONFIG-DEFAULTS` | `f15237ec9218` | 2026-10-29 | `20261030T014252Z-r-config-defaults-44aa4c89` | fresh; pass-corpora=61, fresh=6 |
| `R-CONFIG-INTERSESSION` | `f15237ec9218` | 2026-10-29 | `20261030T014257Z-r-config-intersession-44aa4c89` | fresh; pass-corpora=61, fresh=6 |
| `R-CW-1` | `f15237ec9218` | 2026-10-29 | `20261030T014303Z-r-cw-1-44aa4c89` | fresh; pass-corpora=57, fresh=6 |
| `R-CW-2` | `f15237ec9218` | 2026-10-29 | `20261030T014440Z-r-cw-2-44aa4c89` | fresh; pass-corpora=53, fresh=6 |
| `R-CW-3` | `f15237ec9218` | 2026-10-29 | `20261030T014534Z-r-cw-3-44aa4c89` | fresh; pass-corpora=54, fresh=4 |
| `R-CW-4` | `f15237ec9218` | 2026-10-29 | `20261030T014605Z-r-cw-4-44aa4c89` | fresh; pass-corpora=43, fresh=6 |
| `R-CW-5A` | `7cb9d71f6222` | 2026-09-05 | `historical-baseline-review` | carried-only; pass-corpora=11, fresh=0; carried only: no freshly fired PASS found; find the fired producer by hand |
| `R-CW-6A` | `7cb9d71f6222` | 2026-09-05 | `historical-baseline-review` | carried-only; pass-corpora=11, fresh=0; carried only: no freshly fired PASS found; find the fired producer by hand |
| `R-CW-7` | `3821eaef7267` | 2026-09-20 | `20260920T143718Z-r-cw-7-743bccb7` | fresh; pass-corpora=51, fresh=3 |
| `R-CW-DELEGATE-CHILD-LIVE` | `3821eaef7267` | 2026-09-20 | `20260920T143726Z-r-cw-delegate-child-live-743bccb7` | fresh; pass-corpora=56, fresh=3 |
| `R-CW-DELEGATE-SELF-CONTINUATION` | `f15237ec9218` | 2026-10-29 | `20261030T014645Z-r-cw-delegate-self-continuation-44aa4c89` | fresh; pass-corpora=58, fresh=5 |
| `R-CW-DELEGATE-TOKEN` | `3821eaef7267` | 2026-09-20 | `20260920T143941Z-r-cw-delegate-token-743bccb7` | fresh; pass-corpora=58, fresh=3 |
| `R-CW-MULTI-COLLAPSE` | `3821eaef7267` | 2026-09-20 | `20260920T143949Z-r-cw-multi-collapse-743bccb7` | fresh; pass-corpora=55, fresh=3 |
| `R-CW-MULTI` | `3821eaef7267` | 2026-09-20 | `20260920T143956Z-r-cw-multi-743bccb7` | fresh; pass-corpora=56, fresh=3 |
| `R-CW-TOKEN` | `08c37a156217` | 2026-10-29 | `20261029T215228Z-r-cw-token-7ec4c1cf` | fresh; pass-corpora=57, fresh=4 |
| `R-OBS-1` | `f15237ec9218` | 2026-10-29 | `20261030T014754Z-r-obs-1-44aa4c89` | fresh; pass-corpora=62, fresh=6 |
| `R-OBS-2` | `f15237ec9218` | 2026-10-29 | `20261030T014808Z-r-obs-2-44aa4c89` | fresh; pass-corpora=59, fresh=5 |
| `R-OBS-STATUS` | `f15237ec9218` | 2026-10-29 | `20261030T014813Z-r-obs-status-44aa4c89` | fresh; pass-corpora=36, fresh=6 |
| `R-RC-1` | `f15237ec9218` | 2026-10-29 | `20261030T014819Z-r-rc-1-44aa4c89` | fresh; pass-corpora=59, fresh=5 |
| `R-RC-2` | `b27a2624ed33` | 2026-08-09 | `-` | fresh; pass-corpora=5, fresh=1 |
| `R-REGRESSION-TRAP-TESTS` | `f15237ec9218` | 2026-10-29 | `20261030T014934Z-r-regression-trap-tests-44aa4c89` | fresh; pass-corpora=60, fresh=5 |
| `R-TRACE-REDACTION-1121` | `f15237ec9218` | 2026-10-29 | `20261030T014939Z-r-trace-redaction-1121-44aa4c89` | fresh; pass-corpora=48, fresh=5 |

## Rows that need a hand look before classification

- **`R-CD-RECIPIENT-AUTHORITY`** has no PASS anywhere. Its manifest was added at docs `510004a2` (2026-11-03,
  "WIP … case table, verdict rules, manifest and case driver"). It is a new contract, so a non-PASS here is
  **new/unproved, not a regression**. Before it can block presentation, its place in `required_rows` needs a
  recorded provenance (who required it, and for which part of #129388).
- **`R-CD-TOKEN`** shows only carried PASSes by this heuristic. Its targeted-return contract was restated on
  2026-10-29 (docs `08cab254`, `6868ad6f`, `b73e2fb5`: "targeted return is PARTIAL; I1 join map and seam spec").
  An older PASS may predate that contract, so it doesn't prove the current one.
- **`R-CW-5A` / `R-CW-6A`** are consumers of reviewed R-CW-5 / R-CW-6 producers (`historical-baseline-review`).
  Classify them against their producer rows, not against a fired run of their own.
- **`R-RC-2`**: the only ordinary non-PASS closure is `HONEST-LIMIT-candidate`, with the nonce-bound structured
  threshold-rejection receipt.

🌿 frond-scribe
