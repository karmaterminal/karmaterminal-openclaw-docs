# Method

1. The product was built from `695f9e87608c6fac7f829f2fa86c1850590940b9` and started as an isolated Gateway with its
   own state and sessions.
2. Each row ran through the k6 proof harness, one run at a time. The harness wrote the result, the evidence, the
   Gateway journal excerpt and the trace.
3. A row counts only if its exit code, its recorded verdict and its evidence agree. A summary line alone never counts
   (docs#654).
4. A failed row ran again only after its cause was known and the harness or the test workspace was fixed. Both runs
   are kept.
5. Cael checked all 982 source files against their checksums and judged every row from its receipts, without running
   anything. He first accepted `R-CD-MODEL-DEFAULT` as a pass and then corrected it to partial, because its manifest
   also requires the bracket form. That form ran on 27 December, and with both receipts he accepted the row. His first
   review and the correction are kept unchanged.

Harness commits: `9902888932a86543a103e86c0e2a9e268687d501` for the first runs (docs#651) and
`349ba0bd3984cf0153ff2246e93ef4bdfc6d5a3c` for the second runs (docs#653), and
`291a385521e4c00316029d4289d7c97943dad306` for the bracket form (docs#657). None was on docs `main` at the time.

The three rows without a Gateway ran later on 27 December, with harness commits from docs `main`: `35decc5deab8dd306c1ad836ee5a42e3ba850ee5` for
`R-OBS-STATUS` and `d0f178ed47643a4418cc91943c478ea4be8d8c59` for `R-CW-5` and `R-CW-6`. Both fixtures had failed
once before a single test ran, because the harness didn't generate files the product no longer commits (docs#659).
Those receipts are kept.

## Checking this directory

`node tools/k6-proofs/scripts/validate-corpus.mjs --sha 695f9e87608c6fac7f829f2fa86c1850590940b9` checks the manifest
and every row's files. `R-CD-2` is signed with the proof Gateway's token. Without that token the validator reports
`invalid-integrity` for this row and then a rollup one short: 19 of 21 checks pass. With the token, on 27 December
2026, all 21 passed. The token is not published.
