# Artifacts

| path | what |
| --- | --- |
| `<row>/proof65efc50f/<run>/` | the harness's public files of that run, copied byte for byte |
| `R-CW-5/`, `R-CW-6/` `proof65efc50f/<time>-fixture/` | the fixture's public receipts, copied byte for byte. `preflight-gate.json` is the row's grade |
| `<row>/EVIDENCE.md` | the row's result, its runs and what they show |
| `REVIEW.md`, `AUDIT.json`, `GRADES-ADDENDUM.md` | Cael's review, his per-row checks, and his check of the two fixture grades |
| `SHA256SUMS` | checksums of every file under `*/proof65efc50f/` (`sha256sum -c SHA256SUMS` in this directory) |

The full set has 883 files. The checksum of its own list is
`c1266a8263d964d38380795b453a63aef42ba92b19c6aeedc80a3b9c2bb74d98`. Not copied here: the wrapper logs and session
records around each run, and these files, because they hold local paths:

| file | sha256 |
| --- | --- |
| `R-CW-3/proof65efc50f/20261227T092820Z-r-cw-3-1f4e13e3/r-cw-3-reason-telemetry-review.json` | `82f8b9f8776cae46b79db330d91e8f29eb0971277ab76815fb255efc8a6e92a0` |
| `R-CW-3/proof65efc50f/20261227T092820Z-r-cw-3-1f4e13e3/r-cw-3-review-join.json` | `9e0fa440b06a5e0527b870f7f51c6214e66c393b9e0960543d72676fddb67e4f` |
