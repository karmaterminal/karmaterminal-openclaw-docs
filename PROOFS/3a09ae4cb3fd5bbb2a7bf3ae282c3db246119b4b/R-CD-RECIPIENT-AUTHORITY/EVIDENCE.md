# R-CD-RECIPIENT-AUTHORITY: pass at `3a09ae4c`

Live recipient-authority row: a targeted delegate return reaches only an authorized recipient.

All 13 cases pass in one run. In 11 of them a model makes the call. In `unauthorized-admission` and `unauthorized-dispatch` the
harness makes it itself, through the Gateway's `tools.invoke`, so these two do not show a model's own call being refused.

`unauthorized-dispatch` is the live proof of the timer fix in this commit. One timer was armed. The policy was turned off and read
back as off. The timer fired 23.5 s later, and the product refused the delegate 37 ms after that. No child started, and nothing
reached the target. The gate is read when the timer fires, so a change after that moment is not covered.

Ten `case-receipt.json` files say PARTIAL-candidate, because they are written before their trace is joined. `grade.txt` is the
final grade of all 13.

| run | harness | recorded verdict | what happened |
| --- | --- | --- | --- |
| `20261227T195545Z-authority` | `f108c54c` | MISSING-candidate | 11 of 13. In the two `unauthorized-` cases the model declined to make the call, so nothing was refused |
| `20261227T210409Z-authority` | `96b140ad` | PASS-candidate | 13 of 13 |

- Product and runtime: `3a09ae4cb3fd5bbb2a7bf3ae282c3db246119b4b`
- Harness of the last run: `96b140ad501ee6b26db143db2e4c24e75a0ceb43`
- Review: [`REVIEW.md`](../REVIEW.md)
