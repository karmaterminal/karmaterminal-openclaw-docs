# R-OBS-STATUS: pass at `c691937e`

Exact-SHA #1172 source contract: active continuation renders a line while a clean all-zero session omits it.

The harness reads the product's own status-line function from its source and runs it on two cases. An active continuation shows
the line, a clean session doesn't. **This is a source check. It doesn't show a running Gateway's status.**

| run | exit | recorded verdict |
| --- | --- | --- |
| `20261230T013104Z-r-obs-status-40109b33` | 0 | PASS-candidate |

- Product: `c691937e2554c8e48e92a583afc7d973eb6b6c77`
- Harness: `a100a79e747a3f22f5d806c7213c70f0addcafc0`
- Receipts: [`proofc691937e/20261230T013104Z-r-obs-status-40109b33/`](proofc691937e/20261230T013104Z-r-obs-status-40109b33/)
- Review: [`REVIEW.md`](../REVIEW.md)
