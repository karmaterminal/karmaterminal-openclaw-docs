# R-CW-5: partial at `65efc50f`

Cost-cap exhaustion uses a disposable exact-candidate typed-tool fixture; continue_work is intentionally not externally invocable through the gateway loopback.

The fixture passed everything it checks. Below and at the cost cap the chain goes on. Above it no delegate starts, its record is
marked failed, and `continue_work` leaves no work behind.

**The row stays partial by its own rules:** the fixture runs the product's code in a throwaway checkout, without a Gateway, and
the preflight receipt `R-CW-5A` is missing.

| run | exit | recorded verdict |
| --- | --- | --- |
| `20261227T094124Z-fixture` | 0 | PARTIAL-candidate |

- Product: `65efc50fd0218b5b402ce5aa649b986b7f6e1abe`
- Harness: `a2cdc5a2301ca110c50cb293941fe693b10021f4`
- Receipts: [`proof65efc50f/20261227T094124Z-fixture/`](proof65efc50f/20261227T094124Z-fixture/), its grade in `preflight-gate.json`
- Review: [`REVIEW.md`](../REVIEW.md)
