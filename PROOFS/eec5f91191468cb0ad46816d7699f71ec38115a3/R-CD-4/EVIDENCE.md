# R-CD-4: partial at `eec5f911`

continue_delegate with targetSessionKey: a primed target session consumes the prompt-only delegate return and emits a nonce-bound acknowledgement; the dispatching session does not.

The child finished and the Gateway logged a targeted delivery, but the target session never gave the required acknowledgment. The row could not show the return being used, and it does not show a routing fault.

| run | exit | recorded verdict |
| --- | --- | --- |
| `20261227T160234Z-r-cd-4-89894258` | 99 | PARTIAL-candidate |

- Product and runtime: `eec5f91191468cb0ad46816d7699f71ec38115a3`
- Harness: `a2cdc5a2301ca110c50cb293941fe693b10021f4`
- Receipts: [`proofeec5f911/20261227T160234Z-r-cd-4-89894258/`](proofeec5f911/20261227T160234Z-r-cd-4-89894258/)
- Review: [`REVIEW.md`](../REVIEW.md)
