# Artifacts

| path | what |
| --- | --- |
| `<row>/proof695f9e87/<run>/` | the harness's public files of that run, copied byte for byte |
| `R-CW-5/`, `R-CW-6/` `proof695f9e87/<time>-fixture/` | the fixture's public receipts, copied byte for byte. `preflight-gate.json` is the row's grade |
| `<row>/EVIDENCE.md` | the row's result, its runs and what they show |
| `REVIEW.md`, `AUDIT.json` | Cael's review and his per-row checks |
| `SHA256SUMS` | checksums of every file under `*/proof695f9e87/` (`sha256sum -c SHA256SUMS` in this directory) |

The full set has 982 files. The checksum of its own list is
`e0a038bf9ef9287ce66edb73afd5ef30ccb48fe5f4e25d884c55a6ebb9a97a5f`. Not copied here: the wrapper logs and session
records around each run, and these two files, because they hold local paths:

| file | sha256 |
| --- | --- |
| `R-CW-3/proof695f9e87/20261226T231840Z-r-cw-3-19e95945/r-cw-3-reason-telemetry-review.json` | `c5b58b41d224ab70371596fa73a3c07b783eef7ca778a41e18a361f97b271893` |
| `R-CW-3/proof695f9e87/20261226T231840Z-r-cw-3-19e95945/r-cw-3-review-join.json` | `ea43737f580f31e3fe97aadfad8e526d5b3a582d6d3670766cee25e9bb731816` |
