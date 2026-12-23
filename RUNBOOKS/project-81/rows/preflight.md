# preflight row runbook

## Status

Runnable. Readiness/inventory row. Its only write is one disposable session when `OPENCLAW_CREATE_DISPOSABLE_SESSION(S)=true`.

- Manifest: `tools/k6-proofs/manifests/preflight.example.json`
- Scenario: `tools/k6-proofs/scenarios/preflight.js`
- Workflow choice: `preflight`
- Live safety: `static-preflight-only`

## Purpose

Verify the k6 harness can authenticate to the target gateway and collect basic inventory before live proof rows run.

## Commands

Dry/offline golden path:

```bash
rm -rf /tmp/p81-k6-golden-path
node tools/k6-proofs/scripts/postprocess-k6-summary.mjs \
  --manifest tools/k6-proofs/manifests/preflight.example.json \
  --summary tools/k6-proofs/examples/k6-summary.preflight.example.json \
  --out-root /tmp/p81-k6-golden-path
```

Runner dry path:

```bash
cd tools/k6-proofs
OPENCLAW_GATEWAY_TOKEN=*** \
  ./scripts/run-proofs.sh --dry-run preflight <candidate-sha>
```

Live k6 path when a gateway inventory receipt is desired:

```bash
cd tools/k6-proofs
OPENCLAW_GATEWAY_TOKEN=*** \
OPENCLAW_SESSION_KEY=<target-session-key> \
OPENCLAW_ROW_MANIFEST="$PWD/manifests/preflight.example.json" \
OPENCLAW_CANDIDATE_SHA=<candidate-sha> \
  k6 run scenarios/preflight.js 2>&1 | tee /tmp/preflight-k6.log
```

## k6 covers

- WebSocket connect/auth succeeds.
- `sessions.list` accepted.
- `tools.effective` accepted for the continuation-row session shape: with `OPENCLAW_CREATE_DISPOSABLE_SESSION(S)=true` the scenario first creates a disposable session exactly as the continuation rows do (`sessions.create { key, label: "k6 PREFLIGHT <nonce>" }`) and reads that; otherwise it reads `OPENCLAW_SESSION_KEY`. A key with no session behind it (for example the selector `agent:main:proof-disposable` when nothing created it) is refused by the gateway with `unknown session key`, and the row fails closed naming that.
- Fails closed unless `continue_delegate` and `continue_work` are both in that session's effective tools: listed under `groups[].tools[]`, not `deniedBySession`, and not `excluded`/`unavailable` in `toolAccess.tools[]`. `tool_inventory_count` counts `groups[].tools[]` (the earlier `payload.tools` read counted 0 on every live answer). Evidence: `continuation_tools_ok`, `continuation_tools_present`, `continuation_tools_missing`, `continuation_tools_excluded`, `tool_profile`, `effective_session_key`, `verdict_reason`.
- Redacted inventory evidence is printed as `PREFLIGHT_EVIDENCE`.

## Manual collection still needed

- Save raw k6 stdout (`k6.log` under the runner artifact directory).
- Save generated summary JSON; the runner now moves `*summary.json` into the artifact directory for live runs.
- Save `seat-readiness.json` for live fold candidates.
- If folded into corpus, keep it as candidate evidence; preflight alone is not a product behavior proof.

## Fold guidance

Use as setup/readiness evidence. Failures are usually `HONEST-LIMIT` / environment setup candidates, not product failures.
