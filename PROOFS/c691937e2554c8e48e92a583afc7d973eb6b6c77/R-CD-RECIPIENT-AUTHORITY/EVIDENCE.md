# R-CD-RECIPIENT-AUTHORITY: pass at `c691937e`

Live recipient-authority row: a targeted delegate return reaches only an authorized recipient.

All 13 cases pass in one run, the first at this commit. In 11 of them a model makes the call. In `unauthorized-admission` and
`unauthorized-dispatch` the harness makes it itself, through the Gateway's `tools.invoke`, so these two do not show a model's own call
being refused.

In `unauthorized-dispatch` a delegate was already waiting on its timer when targeting another session was turned off and read back as off.
The refusal came 23.5 s after that readback, after the timer had fired. No child started, and nothing reached the target. The gate is read
when the timer fires, so a change after that moment is not covered.

Ten `case-receipt.json` files say PARTIAL-candidate, because they are written before their trace is joined. `grade.txt` is the
final grade of all 13.

| run | harness | recorded verdict | what happened |
| --- | --- | --- | --- |
| `20261230T015945Z-authority` | `a100a79e` | PASS-candidate | 13 of 13 |

- Product and runtime: `c691937e2554c8e48e92a583afc7d973eb6b6c77`
- Harness of the last run: `a100a79e747a3f22f5d806c7213c70f0addcafc0`
- Review: [`REVIEW.md`](../REVIEW.md)
