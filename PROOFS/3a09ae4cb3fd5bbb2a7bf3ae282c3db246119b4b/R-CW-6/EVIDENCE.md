# R-CW-6: partial at `3a09ae4c`

The max-chain boundary uses a disposable exact-candidate runtime fixture; continue_work is intentionally not externally invocable through the gateway loopback.

The fixture passed everything it checks. At a limit of 3, hops 2 and 3 are allowed and hop 4 is refused. The count is still 3
after a reload, and no delegate starts beyond the limit.

**The row stays partial by its own rules:** the fixture runs the product's code in a throwaway checkout, without a Gateway, and
the preflight receipt `R-CW-6A` is missing.

| run | exit | recorded verdict |
| --- | --- | --- |
| `20261227T195121Z-fixture` | 0 | PARTIAL-candidate |

- Product: `3a09ae4cb3fd5bbb2a7bf3ae282c3db246119b4b`
- Harness: `f108c54c5e896f8f47f6c6d0c64e0573d139455e`
- Receipts: [`proof3a09ae4c/20261227T195121Z-fixture/`](proof3a09ae4c/20261227T195121Z-fixture/), its grade in `preflight-gate.json`
- Review: [`REVIEW.md`](../REVIEW.md)
