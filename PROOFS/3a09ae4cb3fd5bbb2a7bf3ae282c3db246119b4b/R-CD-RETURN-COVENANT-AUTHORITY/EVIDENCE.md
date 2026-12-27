# R-CD-RETURN-COVENANT-AUTHORITY: pass at `3a09ae4c`

Return-covenant lifecycle authority matrix.

A real Gateway restart keeps the right to receive a return: 8.5 s without a Gateway, then the replacement delivers under the same
authority. In the negative control the replacement never comes up. That case is recorded as FAIL-candidate on purpose: nothing else
took over, the authority was kept, and the grader reports `holds: true`.

| run | harness | recorded verdict | what happened |
| --- | --- | --- | --- |
| `20261227T202821Z-covenant` | `4f8ea762` | PARTIAL-candidate | the positive case passed. The negative one stopped on the harness's own fault, a session label used twice |
| `20261227T210040Z-covenant` | `96b140ad` | PASS-candidate | both cases as they should be |

- Product and runtime: `3a09ae4cb3fd5bbb2a7bf3ae282c3db246119b4b`
- Harness of the last run: `96b140ad501ee6b26db143db2e4c24e75a0ceb43`
- Review: [`REVIEW.md`](../REVIEW.md)
