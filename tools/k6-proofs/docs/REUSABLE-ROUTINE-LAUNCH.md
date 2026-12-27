# Reusable launch against an already authenticated gateway

The launcher owns readiness and launch, not provider login or gateway provisioning.
Reuse the target gateway's configured provider authentication. A gateway RPC token
does **not** authenticate to a model provider. If that provider access is absent or
expired, stop and repair the specific access problem; do not renew OAuth for every
row by default. Identity/renewal scenarios still need their own fixtures.

Only catalog-declared runnable, `k6-runnable` **WebSocket** rows that explicitly
require the existing target token are supported.
The launcher rejects unknown, offline, static, construct-only and dedicated
orchestration routes before checking for a token or starting readiness, even
in readiness-only mode. Use those rows' own orchestration instead. This local
catalog routing check is not attestation of approved source bytes.
Rows resolve by the manifest's declared `rowId`, not its filename. Unreadable or
malformed declarations and duplicate IDs (including case aliases) anywhere in
the local catalog refuse before readiness; no declaration wins by file order.

Create one public, secret-free JSON binding for the exact authorized run:

```json
{
  "candidateSha": "<40-lowercase-hex>",
  "runtimeSha": "<40-lowercase-hex>",
  "docsSha": "<40-lowercase-hex>",
  "gatewayWs": "ws://127.0.0.1:18899",
  "unit": "isolated-proof.service",
  "seat": "cael",
  "session": "agent:main:proof-disposable-selected-run",
  "rows": ["R-CD-1"],
  "requiredDepth": 2,
  "expectedDepth": 5
}
```

Candidate and runtime SHAs must be identical. The disposable session must already exist. Use an isolated target where required
by the row; this wrapper neither creates a gateway/session nor makes a live room
safe. Supply `OPENCLAW_GATEWAY_TOKEN` through the existing protected environment.
Never put it in the JSON, arguments, logs or shell history. The launcher forwards
no provider credentials and does not read runner-local config/auth stores.
Readiness does query the target gateway's config projection. Ambient
`HARNESS_CLIENT_ID`/`HARNESS_CLIENT_MODE`, including empty values, are refused.

For `R-CD-MODEL-TOOL`, `R-CD-MODEL-TOKEN`, or `R-CD-MODEL-CHAINED-ALT`, add
`defaultModel` and `alternateModel` to the binding. Both are exact, nonempty
`provider/model` IDs (not aliases, padded strings or IDs with trailing `.`, `,`,
`;` or `:` that downstream normalization would strip), and must differ beyond case. For example:

```json
{
  "defaultModel": "github-copilot/claude-sonnet-5",
  "alternateModel": "github-copilot/claude-haiku-4.5"
}
```

These fields are public model identifiers, not credentials. Missing or malformed
fields, or an alternate equal to the declared default, refuse before readiness
in both modes, including mixed row selections. Base rows need neither field.
An explicit alternate on any selection requires the default too. Ambient
`OPENCLAW_ALT_MODEL` and `OPENCLAW_EXPECTED_MODEL` are refused, even when empty;
put the intent in the binding rather than relying on inherited settings.
The launcher forwards `alternateModel` as `OPENCLAW_ALT_MODEL` and `defaultModel`
as `OPENCLAW_EXPECTED_MODEL` to readiness and the canonical runner. It does not
configure the target's default or prove model availability. The default-model row
uses the expected-model pin; other rows retain their own served-model checks.
The IDs must be accessible and their actual served identities verified on the
admitted target; fallback or a missing receipt is not a PASS. These fields are
not additional fields in the signed readiness contract and do not attest serving.

## Credential/source trust boundary

Before calling this launcher, trust the **local launcher and its imports,
readiness implementation, manifest files, PATH/K6_BIN and toolchain** with the
gateway credential. They execute before the canonical runner's approved-ref
snapshot gate. Readiness-only mode never reaches that gate. A signed readiness
receipt with a caller-supplied `docsSha` does **not** attest those local bytes,
and readiness can succeed with a stale or dirty checkout or a different claimed
docs SHA. It reports target readiness, not source approval.

On `--execute`, the subsequent canonical runner enforces the approved docs ref,
working-tree identity and snapshot before dispatching rows; a readiness-only
success does not bypass that check. Do not use this wrapper to inspect untrusted
source with a real credential. No pre-snapshot sandbox or credential isolation
is claimed here.

Readiness only (default):

```sh
node tools/k6-proofs/scripts/run-routine-proof.mjs \
  --binding /private/run-binding.json --out-dir /private/new-readiness-receipt
```

After scenario/window admission, use a **different empty** private output root:

```sh
node tools/k6-proofs/scripts/run-routine-proof.mjs \
  --binding /private/run-binding.json --out-dir /private/new-proof-run --execute
```

To budget execution, add `--token-budget 10000` or set
`OPENCLAW_PROOFS_TOKEN_BUDGET=10000` in the protected invocation environment.
The launcher validates a positive decimal integer of at most 15 digits and
preserves it into the canonical runner. If both forms are supplied they must
agree. Empty, malformed, conflicting or unsupported budget tuning settings
refuse before readiness; they are never silently interpreted as unbudgeted.
Other `OPENCLAW_PROOFS_TOKEN_BUDGET*` settings are unsupported by this wrapper;
use the canonical runner directly if those controls are needed.

The canonical runner must arm its usage meter before any row starts, otherwise
it refuses with `BUDGET-UNENFORCEABLE` (exit 80). Its cutoff is **not a hard token
ceiling**: in-flight work and drain can overshoot. Readiness-only mode dispatches
no rows and does not establish that budget enforcement will be available.

The wrapper verifies the existing signed readiness receipt with the complete run
binding before invoking the canonical `run-proofs.sh`. The canonical runner still
checks harness bytes, exact revisions, row preconditions, traces and terminal
receipts. There is no automatic retry, login, publication or corpus certification.
A successful preflight says nothing about model availability or row behavior.
An exit of zero from the runner is not a reviewed/certified corpus PASS.

This launcher does not yet provision isolated provider access or replace
row-specific optional settings. Use the canonical runner directly for those
cases; do not weaken a row to make this wrapper accept it. Runtime, harness and
scenario qualification are still required before adopting it as the ordinary path.
