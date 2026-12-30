# Method

1. The product was built from `c691937e2554c8e48e92a583afc7d973eb6b6c77` and started as an isolated Gateway with its
   own state and sessions.
2. 22 rows ran once each through the k6 proof harness, one run at a time. The harness wrote the result, the evidence, the
   Gateway journal excerpt and the trace. The two authority rows have runners of their own, which start and restart their own
   Gateways from the same build. They ran once each.
3. A row counts only if its exit code, its recorded verdict and its evidence agree. A summary line alone never counts
   (docs#654).
4. Three rows need no Gateway. `R-OBS-STATUS` reads the product's source. `R-CW-5` and `R-CW-6` run the product's own code
   and tests in a throwaway checkout.
5. Cael checked the source files against their checksums and judged every row from its receipts, without running
   the product.

Harness for every row: docs `a100a79e747a3f22f5d806c7213c70f0addcafc0`, reviewed before the run (karmaterminal/karmaterminal-openclaw-docs#674).

## Checking this directory

`node tools/k6-proofs/scripts/validate-corpus.mjs --sha c691937e2554c8e48e92a583afc7d973eb6b6c77` checks the manifest
and every row's files. `R-CD-2` is signed with the proof Gateway's token, which is not published. Without that token the
validator reports `invalid-integrity` for this row and then a rollup one short: 19 of 21 checks pass. With the
token it was not run for this folder.
