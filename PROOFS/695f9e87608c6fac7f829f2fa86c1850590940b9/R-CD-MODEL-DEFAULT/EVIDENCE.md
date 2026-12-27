# R-CD-MODEL-DEFAULT: pass at `695f9e87`

Default provider/model inheritance for continue_delegate tool and bracket/token forms when no override is supplied.

The manifest requires two forms, and each has its own accepted run. In both, the delegate ran on its parent's model,
`github-copilot/claude-sonnet-5`. That is also this Gateway's default model, so the runs can't tell inheriting from
falling back to the default.

| run | exit | recorded verdict | |
| --- | --- | --- | --- |
| `20261226T231548Z-r-cd-model-default-3d05c1fd` | 0 | PASS-candidate | **accepted**, typed form |
| `20261227T010025Z-r-cd-model-default-bracket-9d538532` | 0 | PASS-candidate | **accepted**, bracket form |

- Product and runtime: `695f9e87608c6fac7f829f2fa86c1850590940b9`
- Harness: `9902888932a86543a103e86c0e2a9e268687d501` for the typed form, `291a385521e4c00316029d4289d7c97943dad306` for the bracket form
- Receipts: [`proof695f9e87/20261226T231548Z-r-cd-model-default-3d05c1fd/`](proof695f9e87/20261226T231548Z-r-cd-model-default-3d05c1fd/), [`proof695f9e87/20261227T010025Z-r-cd-model-default-bracket-9d538532/`](proof695f9e87/20261227T010025Z-r-cd-model-default-bracket-9d538532/)
- Review: [`REVIEW.md`](../REVIEW.md), corrected by [`CORRECTION-MODEL-DEFAULT.md`](../CORRECTION-MODEL-DEFAULT.md) and accepted in [`DEFAULT-BOTH-LEGS-ACCEPTANCE.md`](../DEFAULT-BOTH-LEGS-ACCEPTANCE.md)
