# Artifacts

| path | what |
| --- | --- |
| `<row>/proofeec5f911/<run>/` | the harness's public files of that run, copied byte for byte |
| `<row>/EVIDENCE.md` | the row's result, its run and what it shows |
| `REVIEW.md`, `AUDIT.json` | Cael's review and his per-row checks |
| `R-CD-4/REVIEW-note-run.md`, `R-CD-RECIPIENT-AUTHORITY/REVIEW.md` | Cael's reviews of the two later runs, with their checks beside them |
| `SHA256SUMS` | checksums of every file under `*/proofeec5f911/` (`sha256sum -c SHA256SUMS` in this directory) |

**The first batch's source bundle,** the first four runs as Cael got them, has 154 files. It is not the list of what is published here;
that is `SHA256SUMS`. The checksum of that bundle's own list is
`31e660a1db17fd505b60190a9826d7800f7b98959d97a81dc148f924f4b51b3a`. The wrapper logs and session records around
each run are not copied here.

The two later runs came as bundles of their own: 41 files for the second `R-CD-4` (its list: `e907313581f81fdd047e067bc09fffe07df37a78e6280c5df5a7df6b463f3dee`)
and 4,152 for the authority row (its list: `f1c9d3392e24e57279a2f3a0a34e3e8cb5c2e32573c1488cb274e17cf4f8f016`). The second is mostly the control's private folder.

Kept out, because it holds local paths:

| file | sha256 | what |
| --- | --- | --- |
| `trace-recovered/R-CD-2-tempo-trace-83893a925068.json` | `d989abf442d8c1d569288afc39e7c0332325851598a4d51d1d5b16a466fedccf` | R-CD-2's trace, fetched again from Tempo by its recorded ID. Cael checked it against the receipt |
