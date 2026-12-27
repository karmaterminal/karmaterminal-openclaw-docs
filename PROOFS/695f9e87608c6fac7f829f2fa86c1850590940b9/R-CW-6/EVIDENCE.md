# R-CW-6: partial at `695f9e87`

The max-chain boundary uses a disposable exact-candidate runtime fixture; continue_work is intentionally not externally invocable through the gateway loopback.

The fixture passed everything it checks. At a limit of 3, hops 2 and 3 are allowed and hop 4 is refused. The count is still 3 after a reload, and no delegate
starts beyond the limit.

**The row stays partial by its own rules:** the fixture runs the product's code in a throwaway checkout, without a
Gateway, and the preflight receipt `R-CW-6A` is missing.

| run | exit | recorded verdict | |
| --- | --- | --- | --- |
| `20261227T013145Z-fixture` | 1 | FAIL-fixture | no test ran, kept |
| `20261227T014249Z-fixture` | 0 | PARTIAL-candidate | **accepted** as partial |

Why there are two runs: the product no longer commits its generated Gateway validators, and the harness didn't generate
them. It does now (docs#659).

- Product: `695f9e87608c6fac7f829f2fa86c1850590940b9`
- Harness: `d0f178ed47643a4418cc91943c478ea4be8d8c59` for the accepted run, `21e71b12adda9d626cf8370178327bb37e94b742` for the first
- Receipts: [`proof695f9e87/20261227T014249Z-fixture/`](proof695f9e87/20261227T014249Z-fixture/), its grade in `preflight-gate.json`
- Review: [`CW56-PARTIAL-ACCEPTANCE.md`](../CW56-PARTIAL-ACCEPTANCE.md)
