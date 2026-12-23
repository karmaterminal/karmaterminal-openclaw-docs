# Reusable launch against an already authenticated gateway

The launcher owns readiness and launch, not provider login or gateway provisioning.
Reuse the target gateway's configured provider authentication. A gateway RPC token
does **not** authenticate to a model provider. If that provider access is absent or
expired, stop and repair the specific access problem; do not renew OAuth for every
row by default. Identity/renewal scenarios still need their own fixtures.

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
no provider credentials and does not inspect the live config or auth database.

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
