# Method

1. The product was built from `eec5f91191468cb0ad46816d7699f71ec38115a3` and started as an isolated Gateway with its
   own state and sessions.
2. Each row ran once through the k6 proof harness, one run at a time. The harness wrote the result, the evidence, the
   Gateway journal excerpt and the trace. No row ran twice.
   The one exception is `R-CD-2`'s trace: the harness did not keep it. It was fetched again from
   Tempo afterwards by its recorded ID, and Cael checked it against the receipt. It holds local paths, so it is not
   published; `ARTIFACTS.md` gives its checksum.
3. A row counts only if its exit code, its recorded verdict and its evidence agree. A summary line alone never counts
   (docs#654).
4. Cael checked all 154 source files against their checksums and judged every row from its receipts, without
   running anything.

Harness for every row: docs `a2cdc5a2301ca110c50cb293941fe693b10021f4`, on `main` at the time.

## Checking this directory

`node tools/k6-proofs/scripts/validate-corpus.mjs --sha eec5f91191468cb0ad46816d7699f71ec38115a3` checks the manifest
and every row's files. `R-CD-2` is signed with the proof Gateway's token, which is not published. Without that token the
validator reports `invalid-integrity` for this row and then a rollup one short: 19 of 21 checks pass. With the token, on
27 December 2026, all 21 passed.
