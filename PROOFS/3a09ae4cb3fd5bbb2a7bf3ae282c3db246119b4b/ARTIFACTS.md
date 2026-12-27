# Artifacts

| path | what |
| --- | --- |
| `<row>/proof3a09ae4c/<run>/` | the harness's public files of that run, copied byte for byte |
| `R-CW-5/`, `R-CW-6/` `proof3a09ae4c/<time>-fixture/` | the fixture's public receipts, copied byte for byte. `preflight-gate.json` is not one of them: it is the row's grade, made from them afterwards with the harness's `grade-preflight-gated-row.mjs` |
| `R-CD-RECIPIENT-AUTHORITY/`, `R-CD-RETURN-COVENANT-AUTHORITY/` | the public receipts of both attempts, copied byte for byte. `grade.txt` is the runner's own final grade |
| `<row>/EVIDENCE.md` | the row's result, its runs and what they show |
| `REVIEW.md`, `AUDIT.json` | Cael's review and his per-row checks |
| `R-CD-MODEL-TOOL/ADDENDUM.md` | how that row's trace was found after the harness missed it |
| `SHA256SUMS` | checksums of every file under `*/proof3a09ae4c/` (`sha256sum -c SHA256SUMS` in this directory) |

| full set | files | checksum of its own list |
| --- | --- | --- |
| the 24 rows with one attempt, and the first recipient-authority attempt | 5036 | `440ba3cb3840187503a7dce8602a6b373cd2dd1a446949c470f4dd41223e3a8e` |
| `R-OBS-STATUS` | 26 | `0f5cddc5d002ac75254539c1393ce0e4a1afc5f095cb9ed1f0575cfb4b456a88` |
| the first return-authority attempt | 6753 | `e1ef932f06b681df7d1419994614ee0f529dfee565c0bb016cca442d8cb64bb9` |
| the second attempts of both authority rows | 11669 | `c076fca0e5c2b10bbdb4444c4439ae38209543c5d88f8caf00b5437ffe5d4a8e` |
| the ten checks of an older corpus, not published here | 197 | `cd9d6527ea80a89acafc9561045240269f0f05c739da275076681eda4af8c2af` |

Not copied here: the wrapper logs and session
records around each run, and these files, because they hold local paths:

| file | sha256 |
| --- | --- |
| `R-CW-3/proof3a09ae4c/20261227T192931Z-r-cw-3-31dca37c/r-cw-3-reason-telemetry-review.json` | `544d67d1cccf6828bb8b2a7e98321aac93e6e714f4cb724f12f17317bbe9bcb0` |
| `R-CW-3/proof3a09ae4c/20261227T192931Z-r-cw-3-31dca37c/r-cw-3-review-join.json` | `4b6c34aa55763177672d4292604acef54ac07925e99b7fd26bc8ad8f9a2924ac` |
