# R-OBS-1: pass at `695f9e87`

Session-status-card observability via the session_status tool.

Accepted on its own receipts at the exact product SHA.

| run | exit | recorded verdict | |
| --- | --- | --- | --- |
| `20261226T232119Z-r-obs-1-e5a25f02` | 99 | FAIL-candidate | first attempt, kept |
| `20261227T000951Z-r-obs-1-3af3a431` | 0 | PASS-candidate | **accepted** |

Why there are two runs: The scenario trusted what the model said about the status card. It now reads the saved tool result.

- Product and runtime: `695f9e87608c6fac7f829f2fa86c1850590940b9`
- Harness of the accepted run: `349ba0bd3984cf0153ff2246e93ef4bdfc6d5a3c`
- Receipts: [`proof695f9e87/20261227T000951Z-r-obs-1-3af3a431/`](proof695f9e87/20261227T000951Z-r-obs-1-3af3a431/)
- Review: [`REVIEW.md`](../REVIEW.md)
