# Method

1. The product was built from `65efc50fd0218b5b402ce5aa649b986b7f6e1abe` and started as an isolated Gateway with its
   own state and sessions.
2. Each row ran once through the k6 proof harness, one run at a time. The harness wrote the result, the evidence, the
   Gateway journal excerpt and the trace. No row ran twice.
3. A row counts only if its exit code, its recorded verdict and its evidence agree. A summary line alone never counts
   (docs#654).
4. Three rows need no Gateway. `R-OBS-STATUS` reads the product's source. `R-CW-5` and `R-CW-6` run the product's own code
   and tests in a throwaway checkout.
5. Cael checked all 883 source files against their checksums and judged every row from its receipts, without running
   anything.

Harness for every row: docs `a2cdc5a2301ca110c50cb293941fe693b10021f4`, on `main` at the time.

## Checking this directory

`node tools/k6-proofs/scripts/validate-corpus.mjs --sha 65efc50fd0218b5b402ce5aa649b986b7f6e1abe` checks the manifest
and every row's files. `R-CD-2` is signed with the proof Gateway's token, which is not published. Without that token the
validator reports `invalid-integrity` for this row and then a rollup one short: 19 of 21 checks pass. With the token, on
27 December 2026, all 21 passed.
