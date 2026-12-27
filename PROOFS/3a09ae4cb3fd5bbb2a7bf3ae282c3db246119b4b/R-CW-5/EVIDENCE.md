# R-CW-5: partial at `3a09ae4c`

Cost-cap exhaustion uses a disposable exact-candidate typed-tool fixture; continue_work is intentionally not externally invocable through the gateway loopback.

The fixture passed everything it checks. Below and at the cost cap the chain goes on. Above it no delegate starts, its record is
marked failed, and `continue_work` leaves no work behind.

**The row stays partial by its own rules:** the fixture runs the product's code in a throwaway checkout, without a Gateway, and
the preflight receipt `R-CW-5A` is missing.

| run | exit | recorded verdict |
| --- | --- | --- |
| `20261227T194901Z-fixture` | 0 | PARTIAL-candidate |

- Product: `3a09ae4cb3fd5bbb2a7bf3ae282c3db246119b4b`
- Harness: `f108c54c5e896f8f47f6c6d0c64e0573d139455e`
- Receipts: [`proof3a09ae4c/20261227T194901Z-fixture/`](proof3a09ae4c/20261227T194901Z-fixture/), its grade in `preflight-gate.json`
- Review: [`REVIEW.md`](../REVIEW.md)
