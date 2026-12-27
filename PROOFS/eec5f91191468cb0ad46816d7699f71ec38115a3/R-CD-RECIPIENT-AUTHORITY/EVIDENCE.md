# R-CD-RECIPIENT-AUTHORITY: fail at `eec5f911`

Live recipient-authority row: a targeted delegate return reaches only an authorized recipient.

Twelve of the 13 cases are supported as pass candidates. `unauthorized-dispatch` failed: cross-session targeting was switched off after a delayed delegate's timer was set, and the delegate still ran, returned to the other session and woke it. A fault of the product, karmaterminal/openclaw#1724.

| case | result |
| --- | --- |
| [`allowed`](proofeec5f911/authority-row-20261227T165810Z/allowed/) | pass candidate |
| [`allowed-across-reset`](proofeec5f911/authority-row-20261227T165810Z/allowed-across-reset/) | pass candidate |
| [`allowed-silent`](proofeec5f911/authority-row-20261227T165810Z/allowed-silent/) | pass candidate |
| [`reassigned`](proofeec5f911/authority-row-20261227T165810Z/reassigned/) | pass candidate |
| [`replay-restart`](proofeec5f911/authority-row-20261227T165810Z/replay-restart/) | pass candidate |
| [`revoked-membership`](proofeec5f911/authority-row-20261227T165810Z/revoked-membership/) | pass candidate |
| [`revoked-owner`](proofeec5f911/authority-row-20261227T165810Z/revoked-owner/) | pass candidate |
| [`revoked-visibility`](proofeec5f911/authority-row-20261227T165810Z/revoked-visibility/) | pass candidate |
| [`unauthorized-admission`](proofeec5f911/authority-row-20261227T165810Z/unauthorized-admission/) | pass candidate |
| [`unauthorized-dispatch`](proofeec5f911/authority-row-20261227T165810Z/unauthorized-dispatch/) | **fail**: `refused-delegate-spawned`, `refused-return-adopted`, `target-woken` |
| [`wake-reassigned`](proofeec5f911/authority-row-20261227T165810Z/wake-reassigned/) | pass candidate |
| [`wake-revoked-visibility`](proofeec5f911/authority-row-20261227T165810Z/wake-revoked-visibility/) | pass candidate |
| [`work-revoked-visibility`](proofeec5f911/authority-row-20261227T165810Z/work-revoked-visibility/) | pass candidate |

Each case receipt was written before its trace was fetched, so ten of them still say `trace-receipt-pending`. [`grade.json`](proofeec5f911/authority-row-20261227T165810Z/grade.json) is the
grade of the whole row with the traces.

**The failed case, UTC:** accepted 17:05:12.456 with a delay of 30 s, timer set 17:05:12.695, setting applied 17:05:12.719, timer fired 17:05:41.722,
delegate started 17:05:41.840, result delivered 17:05:45.417.

- Run `rra-7053b338912b415a`, 16:58:08Z to 17:26:54Z, one attempt, with the disclosed workspace note. Product and runtime: `eec5f91191468cb0ad46816d7699f71ec38115a3`
- Harness: `c465303bce4eda0df63597a4b75a022ea5c403e5`
- Review: [`REVIEW.md`](REVIEW.md), [`AUDIT.json`](AUDIT.json). The reviewer did not recompute the signatures.
- The control's private folder, with raw logs and session keys, is not published.
