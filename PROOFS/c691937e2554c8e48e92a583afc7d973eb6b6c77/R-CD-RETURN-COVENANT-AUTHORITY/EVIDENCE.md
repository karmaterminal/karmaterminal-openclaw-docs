# R-CD-RETURN-COVENANT-AUTHORITY: pass at `c691937e`

Return-covenant lifecycle authority matrix.

A session keeps the right to receive a return across a real Gateway restart: 9.0 s without a usable Gateway, then the replacement is
ready with the same authority. No return was sent in this test, so it does not show a delivery. In the negative control the
replacement never comes up. That case is recorded as FAIL-candidate on purpose: nothing else took over, the authority was kept, and
the grader reports `holds: true`.

| run | harness | recorded verdict | what happened |
| --- | --- | --- | --- |
| `20261230T023322Z-covenant` | `a100a79e` | PASS-candidate | both cases as they should be |

- Product and runtime: `c691937e2554c8e48e92a583afc7d973eb6b6c77`
- Harness of the last run: `a100a79e747a3f22f5d806c7213c70f0addcafc0`
- Review: [`REVIEW.md`](../REVIEW.md)
