# R-CD-3: pass at `695f9e87`

Stage continue_delegate(mode=post-compaction), then call request_compaction.

Accepted on its own receipts at the exact product SHA.

| run | exit | recorded verdict | |
| --- | --- | --- | --- |
| `20261226T234252Z-r-cd-3-6aca4b41` | 99 | PARTIAL-candidate | first attempt, kept |
| `20261227T001424Z-r-cd-3-54a735b6` | 0 | PASS-candidate | **accepted** |

Why there are two runs: The model's summary lacked a required heading twice, so nothing was compacted and the delegate stayed staged.

- Product and runtime: `695f9e87608c6fac7f829f2fa86c1850590940b9`
- Harness of the accepted run: `349ba0bd3984cf0153ff2246e93ef4bdfc6d5a3c`
- Receipts: [`proof695f9e87/20261227T001424Z-r-cd-3-54a735b6/`](proof695f9e87/20261227T001424Z-r-cd-3-54a735b6/)
- Review: [`REVIEW.md`](../REVIEW.md)
