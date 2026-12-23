# Idle-wake journal fixtures

Journal lines for `tests/idle-wake-journal.test.mjs`, in the shape
`journalctl --user -u <unit> --output=short-iso-precise` writes for an OpenClaw
gateway.

- `f15237ec-idle-wake-pass.public.log` is lines 1-13 of the public, already
  redacted journal of the 10-30 R-CW-1 refire at product `f15237ec`
  (`PROOFS/f15237ec921879d918482cdf372b0718d4c1aab9/R-CW-1/emeric-isolated-composite/20261030T021254Z-r-cw-1-bca3fca7/gateway-journal.log`),
  with only the host name replaced by `proof-host`. The session key there is
  already the redactor's `<redacted-session-key>` placeholder. It is the live
  idle path that worked: parked, idle retry fired on reply-run end, hedge
  fired, wake.
- `synthetic-*.log` are built from the product's own format strings at
  openclaw `e8a8cb11` (`src/auto-reply/continuation/work-dispatch.ts:178,182,373,397,729`,
  `work-dispatch-execution.ts:355,530,570,588`,
  `src/auto-reply/reply/agent-runner-error-handler.ts:444,452`). The session key
  is a fixture key; there are no host paths, IPs, ids or account names.
  emeric's aborted lines from the 12-22 C″ validation are not in this repo, so
  the abort case is synthetic: the `Embedded agent failed before reply` message
  text ("This operation was aborted") is the one survey §4 records, but the
  journal prefix in front of it is assumed, and the grader matches the text
  anywhere on the line for that reason.
