# R-CW-6: partial at `65efc50f`

The max-chain boundary uses a disposable exact-candidate runtime fixture; continue_work is intentionally not externally invocable through the gateway loopback.

The fixture passed everything it checks. At a limit of 3, hops 2 and 3 are allowed and hop 4 is refused. The count is still 3
after a reload, and no delegate starts beyond the limit.

**The row stays partial by its own rules:** the fixture runs the product's code in a throwaway checkout, without a Gateway, and
the preflight receipt `R-CW-6A` is missing.

| run | exit | recorded verdict |
| --- | --- | --- |
| `20261227T094344Z-fixture` | 0 | PARTIAL-candidate |

- Product: `65efc50fd0218b5b402ce5aa649b986b7f6e1abe`
- Harness: `a2cdc5a2301ca110c50cb293941fe693b10021f4`
- Receipts: [`proof65efc50f/20261227T094344Z-fixture/`](proof65efc50f/20261227T094344Z-fixture/), its grade in `preflight-gate.json`
- Review: [`REVIEW.md`](../REVIEW.md)
