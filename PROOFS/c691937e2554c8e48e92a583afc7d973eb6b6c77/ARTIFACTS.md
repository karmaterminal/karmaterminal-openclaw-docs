# Artifacts

| path | what |
| --- | --- |
| `<row>/proofc691937e/<run>/` | the harness's public files of that run, copied byte for byte |
| `R-CW-5/`, `R-CW-6/` `proofc691937e/<time>-fixture/` | the fixture's public receipts, copied byte for byte. `preflight-gate.json` is not one of them: it is the row's grade, made from them afterwards with the harness's `grade-preflight-gated-row.mjs` |
| `R-CD-RECIPIENT-AUTHORITY/`, `R-CD-RETURN-COVENANT-AUTHORITY/` | their public receipts, copied byte for byte. `grade.txt` is the runner's own final grade |
| `<row>/EVIDENCE.md` | the row's result, its runs and what they show |
| `REVIEW.md`, `AUDIT.json` | Cael's review and his per-row checks |
| `SHA256SUMS` | checksums of every file under `*/proofc691937e/` (`sha256sum -c SHA256SUMS` in this directory) |

| full set | files | checksum of its own list |
| --- | --- | --- |
| the live rows, the two fixtures and the recipient-authority row | 5054 | `d0f1bba563f11969a3a0b12e38e7c552e215ee3ef7b002cf3abef5bac78ee843` |
| `R-OBS-STATUS` | 25 | `fb5483bce6ee57659542e7ffcc869b461a93db9df3e3569e542151846544b4e0` |
| the return-authority row | 7539 | `bcdb1543511742dba4e89b808e8a236d322783aeb201e94e0395b381e6b5f344` |

Not copied here: the wrapper logs and session
records around each run, and these files, because they hold local paths:

| file | sha256 |
| --- | --- |
| `R-CW-3/proofc691937e/20261230T014020Z-r-cw-3-4006d464/r-cw-3-reason-telemetry-review.json` | `ef4c672323c68d006984511386087b6e5210ab49f503c6605ed164bc96895182` |
| `R-CW-3/proofc691937e/20261230T014020Z-r-cw-3-4006d464/r-cw-3-review-join.json` | `ef591519be11bfb5782adf91757e20cf17f2a780b2ccf319cdc79ed01b7c4b2e` |
