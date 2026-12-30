# R-CW-5: partial at `c691937e`

Cost-cap exhaustion uses a disposable exact-candidate typed-tool fixture; continue_work is intentionally not externally invocable through the gateway loopback.

The fixture passed everything it checks. Below and at the cost cap the chain goes on. Above it no delegate starts, its record is
marked failed, and `continue_work` leaves no work behind.

**The row stays partial by its own rules:** the fixture runs the product's code in a throwaway checkout, without a Gateway, and
the preflight receipt `R-CW-5A` is missing.

| run | exit | recorded verdict |
| --- | --- | --- |
| `20261230T015248Z-fixture` | 0 | PARTIAL-candidate |

- Product: `c691937e2554c8e48e92a583afc7d973eb6b6c77`
- Harness: `a100a79e747a3f22f5d806c7213c70f0addcafc0`
- Receipts: [`proofc691937e/20261230T015248Z-fixture/`](proofc691937e/20261230T015248Z-fixture/), its grade in `preflight-gate.json`
- Review: [`REVIEW.md`](../REVIEW.md)
