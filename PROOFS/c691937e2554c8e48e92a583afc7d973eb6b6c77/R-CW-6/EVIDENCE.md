# R-CW-6: partial at `c691937e`

The max-chain boundary uses a disposable exact-candidate runtime fixture; continue_work is intentionally not externally invocable through the gateway loopback.

The fixture passed everything it checks. At a limit of 3, hops 2 and 3 are allowed and hop 4 is refused. The count is still 3
after a reload, and no delegate starts beyond the limit.

**The row stays partial by its own rules:** the fixture runs the product's code in a throwaway checkout, without a Gateway, and
the preflight receipt `R-CW-6A` is missing.

| run | exit | recorded verdict |
| --- | --- | --- |
| `20261230T015524Z-fixture` | 0 | PARTIAL-candidate |

- Product: `c691937e2554c8e48e92a583afc7d973eb6b6c77`
- Harness: `a100a79e747a3f22f5d806c7213c70f0addcafc0`
- Receipts: [`proofc691937e/20261230T015524Z-fixture/`](proofc691937e/20261230T015524Z-fixture/), its grade in `preflight-gate.json`
- Review: [`REVIEW.md`](../REVIEW.md)
