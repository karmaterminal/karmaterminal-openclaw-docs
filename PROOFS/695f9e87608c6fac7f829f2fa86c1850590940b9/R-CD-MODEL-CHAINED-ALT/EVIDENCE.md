# R-CD-MODEL-CHAINED-ALT: pass at `695f9e87`

Depth-1 delegate schedules a depth-2 continue_delegate with explicit alternate model; depth-2 reports observed model/provider.

Accepted on its own receipts at the exact product SHA.

| run | exit | recorded verdict | |
| --- | --- | --- | --- |
| `20261226T232430Z-r-cd-model-chained-alt-d19a16e8` | 99 | PARTIAL-candidate | first attempt, kept |
| `20261227T001012Z-r-cd-model-chained-alt-70177df0` | 0 | PASS-candidate | **accepted** |

Why there are two runs: The scenario counted a missing word in the model's reply as a failure. The second run reads the recorded model.

- Product and runtime: `695f9e87608c6fac7f829f2fa86c1850590940b9`
- Harness of the accepted run: `349ba0bd3984cf0153ff2246e93ef4bdfc6d5a3c`
- Receipts: [`proof695f9e87/20261227T001012Z-r-cd-model-chained-alt-70177df0/`](proof695f9e87/20261227T001012Z-r-cd-model-chained-alt-70177df0/)
- Review: [`REVIEW.md`](../REVIEW.md)
