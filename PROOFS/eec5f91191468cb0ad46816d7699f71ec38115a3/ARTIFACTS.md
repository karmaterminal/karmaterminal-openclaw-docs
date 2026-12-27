# Artifacts

| path | what |
| --- | --- |
| `<row>/proofeec5f911/<run>/` | the harness's public files of that run, copied byte for byte |
| `<row>/EVIDENCE.md` | the row's result, its run and what it shows |
| `REVIEW.md`, `AUDIT.json` | Cael's review and his per-row checks |
| `R-CD-4/REVIEW-note-run.md`, `R-CD-RECIPIENT-AUTHORITY/REVIEW.md` | Cael's reviews of the two later runs, with their checks beside them |
| `SHA256SUMS` | checksums of every file under `*/proofeec5f911/` (`sha256sum -c SHA256SUMS` in this directory) |

The full set has 154 files. The checksum of its own list is
`31e660a1db17fd505b60190a9826d7800f7b98959d97a81dc148f924f4b51b3a`. The wrapper logs and session records around
each run are not copied here.

Kept out, because it holds local paths:

| file | sha256 | what |
| --- | --- | --- |
| `trace-recovered/R-CD-2-tempo-trace-83893a925068.json` | `d989abf442d8c1d569288afc39e7c0332325851598a4d51d1d5b16a466fedccf` | R-CD-2's trace, fetched again from Tempo by its recorded ID. Cael checked it against the receipt |
