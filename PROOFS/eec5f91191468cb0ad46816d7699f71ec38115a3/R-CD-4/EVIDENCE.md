# R-CD-4: pass at `eec5f911`, on the second attempt

continue_delegate with targetSessionKey: a primed target session consumes the prompt-only delegate return and emits a nonce-bound acknowledgement; the dispatching session does not.

On its second attempt the primed target session used the return and gave the required acknowledgment; the dispatching session gave none. The disclosed test note was in the workspace. The first attempt, without the note, stays partial: its return was delivered, but the model never acknowledged it.

| run | exit | recorded verdict | harness | workspace note |
| --- | --- | --- | --- | --- |
| `20261227T160234Z-r-cd-4-89894258` | 99 | PARTIAL-candidate | `a2cdc5a2301ca110c50cb293941fe693b10021f4` | no |
| `20261227T165626Z-r-cd-4-5158969a` | 0 | PASS-candidate | `c465303bce4eda0df63597a4b75a022ea5c403e5` | yes |

- Product and runtime: `eec5f91191468cb0ad46816d7699f71ec38115a3`
- The note says that the workspace is a test copy and what the harness's messages are. It gives no permission. Its text and what the
  model was seen to get are in [`workspace-note.json`](proofeec5f911/20261227T165626Z-r-cd-4-5158969a/workspace-note.json): four captured turns, all with the whole file.
  That speaks for the captured turns, by length and flags, not by the prompt's text.
- **The pass doesn't show that the note caused it,** and it says nothing about a model that wasn't told about the test.
- Reviews: [`REVIEW-note-run.md`](REVIEW-note-run.md) for the second attempt, [`REVIEW.md`](../REVIEW.md) for the first.
