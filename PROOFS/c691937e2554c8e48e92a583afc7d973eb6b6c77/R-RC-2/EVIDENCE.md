# R-RC-2: partial at `c691937e`

Parent fires continue_delegate to a child that calls request_compaction.

See REVIEW.md.

The child scheduled its wake with `continue_work`. It then called `sessions_yield` instead of ending its turn, was told that nothing was
pending, and asked for compaction in that same turn. The product refused: the context had not been measured yet. The wake came as scheduled.
The child asked again and was refused at 1% against the 70% threshold. The harness judges the first request, so the row stays partial, and the
later refusal is kept as separate evidence.

No change in the product was found that explains it, which does not rule one out.

| run | exit | recorded verdict |
| --- | --- | --- |
| `20261230T014349Z-r-rc-2-6f078164` | 0 | PARTIAL-candidate |

- Product and runtime: `c691937e2554c8e48e92a583afc7d973eb6b6c77`
- Harness: `a100a79e747a3f22f5d806c7213c70f0addcafc0`
- Receipts: [`proofc691937e/20261230T014349Z-r-rc-2-6f078164/`](proofc691937e/20261230T014349Z-r-rc-2-6f078164/)
- Review: [`REVIEW.md`](../REVIEW.md)
