# Method

1. The product was built from `3a09ae4cb3fd5bbb2a7bf3ae282c3db246119b4b` and started as an isolated Gateway with its
   own state and sessions.
2. 22 rows ran once each through the k6 proof harness, one run at a time. The harness wrote the result, the evidence, the
   Gateway journal excerpt and the trace. The two authority rows have runners of their own, which start and restart their own
   Gateways from the same build. They ran twice, whole, and both attempts are kept.
3. A row counts only if its exit code, its recorded verdict and its evidence agree. A summary line alone never counts
   (docs#654).
4. Three rows need no Gateway. `R-OBS-STATUS` reads the product's source. `R-CW-5` and `R-CW-6` run the product's own code
   and tests in a throwaway checkout.
5. Cael checked the source files against their checksums and judged every row from its receipts, without running
   the product.

Harness: docs `f108c54c5e896f8f47f6c6d0c64e0573d139455e`, on `main` at the time. The attempts of the authority rows that count: docs
`96b140ad501ee6b26db143db2e4c24e75a0ceb43`, also on `main`.

## Checking this directory

`node tools/k6-proofs/scripts/validate-corpus.mjs --sha 3a09ae4cb3fd5bbb2a7bf3ae282c3db246119b4b` checks the manifest
and every row's files. `R-CD-2` is signed with the proof Gateway's token, which is not published. Without that token the
validator reports `invalid-integrity` for this row and then a rollup one short: 19 of 21 checks pass. With the token, on
27 December 2026, all 21 passed.
