# R-CD-4: pass at `695f9e87`

continue_delegate with targetSessionKey: a primed target session consumes the prompt-only delegate return and emits a nonce-bound acknowledgement; the dispatching session does not.

Accepted on its own receipts at the exact product SHA.

| run | exit | recorded verdict | |
| --- | --- | --- | --- |
| `20261226T234010Z-r-cd-4-df11e8da` | 1 | PASS-candidate | first attempt, kept |
| `20261227T001226Z-r-cd-4-487adfe5` | 0 | PASS-candidate | **accepted** |

Why there are two runs: The test workspace still held the first-meeting file `BOOTSTRAP.md`. The run ended with exit 1 while its summary says PASS-candidate (docs#654); the exit counts.

- Product and runtime: `695f9e87608c6fac7f829f2fa86c1850590940b9`
- Harness of the accepted run: `349ba0bd3984cf0153ff2246e93ef4bdfc6d5a3c`
- Receipts: [`proof695f9e87/20261227T001226Z-r-cd-4-487adfe5/`](proof695f9e87/20261227T001226Z-r-cd-4-487adfe5/)
- Review: [`REVIEW.md`](../REVIEW.md)
