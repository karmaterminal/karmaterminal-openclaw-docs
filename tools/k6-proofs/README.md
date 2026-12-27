# k6 Proof Harness — continue_delegate rows

Deterministic proof-row fire-and-observe harness for the OpenClaw continuation feature corpus.

## Structure

```
tools/k6-proofs/
├── lib/
│   ├── gateway-ws.js              # WS helpers (frame, connect, nonce, RequestTracker, redaction)
│   └── manifest-loader.js         # Manifest loading, env-var resolution, validation
├── manifests/                    # Row manifests (R-CD, R-CW, R-RC, R-OBS, safety/config rows)
├── scenarios/
│   ├── preflight.js               # Scenario 0: auth + tool inventory check
│   ├── r-cd-*.js                  # continue_delegate rows
│   └── r-cw*.js                   # continue_work rows
├── dashboards/                    # Grafana dashboard JSON
├── docs/                          # Folded row-family docs
└── scripts/                       # evidence writer, postprocessor, corpus validator
```

## Prerequisites

- [Grafana k6](https://grafana.com/docs/k6/latest/get-started/installation/) installed on the run seat. The proof-standard expectation is centralized in [`seat-readiness.policy.json`](seat-readiness.policy.json) (`v2.0.0` unless the policy or row issue explicitly says otherwise).
- An explicitly supplied, network-reachable OpenClaw gateway target. Runner-local
  configuration is never target authority.
- Run `node tools/k6-proofs/scripts/seat-readiness-preflight.mjs` before treating row output as proof-standard. A version/env/gateway mismatch is `PARTIAL-candidate`, not product failure.
- Environment variables:
  - `OPENCLAW_GATEWAY_WS` — explicit target WebSocket URL (no ambient default)
  - `OPENCLAW_GATEWAY_TOKEN` — operator auth token (**required for live rows, never in source**)
  - `OPENCLAW_SESSION_KEY` — target session key (**required explicitly for live rows that set `liveRunSafety.requiresTargetSessionKey=true`**); use an agent-prefixed key such as `agent:main:main` on multi-agent gateways so disposable sessions inherit an explicit owner
  - `OPENCLAW_CANDIDATE_SHA` — 40-char deploy SHA for this proof run
  - `OPENCLAW_RUNTIME_SHA`, `OPENCLAW_DOCS_SHA` — exact runtime and docs SHAs
  - `OPENCLAW_GATEWAY_UNIT`, `OPENCLAW_SELECTED_ROWS` — isolated unit and canonical row set
  - `OPENCLAW_REQUIRED_MAX_SPAWN_DEPTH` — minimum effective target depth
  - `OPENCLAW_EXPECTED_MAX_SPAWN_DEPTH` — assertion-only expected target depth
  - `OPENCLAW_SEAT_NAME` — seat identifier (default: `ronan-dgx`)
  - `OPENCLAW_ROW_MANIFEST` — path to row manifest JSON (optional; enables manifest-driven mode)
  - `OPENCLAW_SEAT_CLASS` — `raw-final-text` or `message-body` (default: `message-body`; affects R-CD-TOKEN)
  - `OPENCLAW_EXPECTED_K6_VERSION` — expected k6 version for seat-readiness preflight (default: `v2.0.0`)

## Usage

For repeat runs against an already authenticated target, see
[`REUSABLE-ROUTINE-LAUNCH.md`](docs/REUSABLE-ROUTINE-LAUNCH.md). The launcher
defaults to read-only readiness and never performs OAuth login or copies provider
credentials. Gateway RPC authentication and model-provider access remain separate.

### R-CW-5: isolated typed-tool fixture

`continue_work` is deliberately unavailable through the gateway/MCP loopback,
so `r-cw-5-cost-cap-reject.js` stays a fail-closed scaffold.  Run the
process-local exact-candidate fixture instead; it calls the same typed callback
that a real embedded attempt receives, uses a disposable session store and
worktree, and never changes a running gateway or fleet config:

```bash
node tools/k6-proofs/scripts/run-cost-cap-fixture.mjs \
  --source-dir <exact-candidate-worktree> \
  --candidate-sha <40-char-sha> \
  --artifact-dir <empty-private-directory> --cap 100 --json
```

The receipt and fail-closed contract are documented in
[`docs/R-CW-5-ISOLATED-TOOL-SURFACE.md`](docs/R-CW-5-ISOLATED-TOOL-SURFACE.md).
The result is a reviewed `PASS-candidate`, never an automatic corpus fold.

### R-CW-6: isolated max-chain fixture

The max-chain row uses the same safe execution class but an independent
boundary: it imports the production `checkContinuationBudget`, drives two
accepted elections and the first rejected election through
`scheduleContinuationWorkBatch`, persists and reloads the at-limit chain
state, repeats rejection through `scheduleContinuationWork`, enters the real
`runAgentAttempt` path and invokes the registered production `continue_work`
tool executor, and runs the exact candidate's delegate
dispatch boundary at the same selected maximum plus the candidate's committed
regression suite. Durable state is the candidate's real continuation custody
store, so every Vitest surface runs in the candidate's database-worker
(infra) lane. It does not infer chain behavior from the R-CW-5
cost-cap fixture or mutate fleet config/state:

Before proofs, the detached worktree must declare exact `pnpm@<semver>` in its
committed `package.json` (an optional `+sha...` suffix is accepted). The runner
checks `pnpm --version`, requires that exact semantic version, runs
`pnpm install --frozen-lockfile --prefer-offline --ignore-scripts`, and then
requires the installed `.pnpm/lock.yaml` to byte-match the candidate's lockfile
document, `.modules.yaml` package-manager metadata, candidate-contained
virtual-store metadata, and local `tsx`/`vitest` realpaths to align. A pnpm 12
`pnpm-lock.yaml` opens with an env document that pins pnpm itself; pnpm installs
only the lockfile document after it, and every pin in that env document must
equal the candidate pnpm version. This is **not hermetic host-toolchain or cryptographic provenance
proof**: the host-resolved `pnpm` is version-checked and the resulting tree is
verified for lockfile/tree/version alignment.

```bash
node tools/k6-proofs/scripts/run-max-chain-fixture.mjs \
  --source-dir <exact-candidate-worktree> \
  --candidate-sha <40-char-sha> \
  --artifact-dir <empty-private-directory> \
  --max-chain-length 3 --json
```

A failed proof surface leaves its raw output in `<artifact-dir>.private`
(`--private-dir` to change it), which must never be published, and a sanitized
`failureDiagnostics` excerpt in its public receipt. See
[`docs/R-CW-6-ISOLATED-MAX-CHAIN.md`](docs/R-CW-6-ISOLATED-MAX-CHAIN.md).
The result is review-required and never an automatic canonical fold.

### 0. Offline golden-path smoke (no gateway, no secrets)

Use this first to verify the candidate artifact pipeline is alive without touching
a live gateway or writing into the canonical corpus:

```bash
rm -rf /tmp/p81-k6-golden-path
node tools/k6-proofs/scripts/postprocess-k6-summary.mjs \
  --manifest tools/k6-proofs/manifests/preflight.example.json \
  --summary tools/k6-proofs/examples/k6-summary.preflight.example.json \
  --out-root /tmp/p81-k6-golden-path
```

See [`docs/GOLDEN-PATH.md`](docs/GOLDEN-PATH.md). Output remains
`PASS-candidate` / review-required and must not be folded automatically.

- [`docs/PROOF-RUN-METHOD.md`](docs/PROOF-RUN-METHOD.md) is the short GATES/proof-round entrypoint: row enumeration, dry-run/live run shape, bootstrap workflow anchor, and the #331 receipt boundary.
- [`docs/PROOF-PIPE-DESIGN.md`](docs/PROOF-PIPE-DESIGN.md) is the design of the scheduled proof pipe (Actions → Temporal → isolated proof gateway → evidence lane → docs PR, #587). Only its dry run is built: `scripts/proof-pipe-dry-run.mjs` prints the plan and fires nothing, and refuses `dry_run=false` while [`proof-pipe/hold.json`](proof-pipe/hold.json) holds.

### 1. Seat readiness / version preflight

Run this before a proof row when the output may be folded or compared across seats:

```bash
OPENCLAW_CANDIDATE_SHA="<40-char-sha>" \
OPENCLAW_RUNTIME_SHA="<40-char-runtime-sha>" \
OPENCLAW_DOCS_SHA="<40-char-docs-sha>" \
OPENCLAW_GATEWAY_WS="ws://127.0.0.1:<isolated-port>" \
OPENCLAW_GATEWAY_UNIT="<isolated-unit>" \
OPENCLAW_SELECTED_ROWS="<ROW-ID[,ROW-ID...]>" \
OPENCLAW_REQUIRED_MAX_SPAWN_DEPTH="2" \
OPENCLAW_EXPECTED_MAX_SPAWN_DEPTH="<expected-depth>" \
OPENCLAW_SEAT_NAME="<seat>" \
OPENCLAW_SESSION_KEY="<target-session>" \
OPENCLAW_GATEWAY_TOKEN="***" \
  node tools/k6-proofs/scripts/seat-readiness-preflight.mjs --json
```

The helper emits a signed `openclaw.k6.seat-readiness.v3` JSON receipt and never
prints secret values. Stale v1 and v2 receipts are rejected; four frozen R-CD-2 runs keep
their v2 receipts re-verifiable (below). It records:

- k6 binary path and version, compared to the centralized policy expectation (`tools/k6-proofs/seat-readiness.policy.json`; override with `OPENCLAW_EXPECTED_K6_VERSION` or `--expected-k6-version` only when the row issue says so)
- every binary candidate checked (`/home/figs/bin/k6`, common system paths, and `K6_BIN` when set)
- the canonical gateway URL fingerprint and authenticated `config.get` request/response identity,
  including the client identity, requested and granted scopes, auth method, and disclosure tier (below)
- configured depth from target `sourceConfig` and effective depth from target
  runtime `config`; host configuration is never read
- candidate/runtime/docs SHA, seat, unit, selected rows, and required/expected
  depth under one HMAC binding digest
- candidate SHA validity, seat name/class, and coarse session scope
- required env-var presence as booleans only, plus public-safe purpose strings from the policy
- whether the check is safe to run concurrently

If k6 is missing, the version differs, authenticated target configuration is
unknown/insufficient/mismatched, a binding is absent, or receipt verification
fails, stop before model/k6/row traffic. `expected` depth is only an assertion;
it never supplies configured or effective depth. `--no-gateway` is limited to
offline failure-shape checks and can never emit `PASS-candidate`.

#### Readiness client identity and auth path

Readiness connects with the row scenarios' client identity, `{ id: 'gateway-client', mode:
'backend' }`. The identity lives in `lib/gateway-client-identity.mjs`, which `lib/gateway-ws.js`
`connectFrame()` and the return-covenant restart control
(`scripts/run-return-covenant-restart-control.mjs`) also import. Readiness asks for role
`operator` and scope `operator.admin` for a read-only `config.get`, and sends the gateway token and
no device identity. Other RPCs are not sent. Up
to receipt v2 it connected as `{ id: 'cli', mode: 'cli' }`. An `auth.mode=none` gateway refuses
that device-less `cli` connect with `NOT_PAIRED` "device identity required". Pairing cannot help,
because the connect carries no device (lane k6-proofs-ab5a-v2).

`connectFrame()` lets `HARNESS_CLIENT_ID` and `HARNESS_CLIENT_MODE` replace the identity's id and
mode, and `run-proofs.sh` runs k6 with the environment it verified the receipt in. While either
variable is set, even empty, readiness refuses to pass, because the rows may not connect as the
identity it checked:

- the preflight records `harness-client-override-set:<names>` and emits an unsigned
  `PARTIAL-candidate`;
- `verify-seat-readiness.mjs` exits 2 with the same reason, before the matrix and again before
  each row;
- `run-proof.sh` exits 2 before k6 if either is set or named anywhere in its k6 arguments
  (`-e`/`--env`);
- the evidence writer refuses the receipt.

Unset both for a proof run.

At openclaw `ab5a30ea` the gateway admits the backend identity from loopback in both auth modes the
fleet runs. The seat lists are the live gateways as of 2026-11-17; the receipt's `authMethod`
records what a given target actually did.

| Gateway `auth.mode` | Admission | Receipt `response.authMethod` |
| --- | --- | --- |
| `none` (live: emeric, elliott, silas) | Authorized as method `none`; the token is not checked. The local backend self-pairing skip admits the device-less operator and keeps its scopes. | `none` |
| `token` (live: cael, rune, ronan) | The shared token must match, or the connect is refused. Then the same skip applies. | `token` |

The source is `src/gateway/auth.ts:554-570` and `598-608`,
`src/gateway/server/ws-connection/handshake-auth-helpers.ts:165-187`, `connect-policy.ts:69-98`
and `connect-auth.ts:272-337`. ab5a pins both modes over a real server in
`src/gateway/server.auth.compat-baseline.test.ts:78-151`. Its none-mode case connects without a
token; that a token on an `auth.mode=none` gateway changes nothing rests on `auth.ts:554-570`.

Some refusals don't depend on the identity, and refuse the rows the same way:

- The skip needs the gateway to see a local connect: a loopback socket with no `Origin` or
  forwarding headers. Behind a proxy an `auth.mode=none` gateway refuses with `NOT_PAIRED`.
- An `auth.mode=none` gateway with `gateway.roles` set refuses a device-less operator that has
  no verified user (`connect-device-pairing.ts:119-137`).
- Operator access policies refuse a connect with no user profile (`connect-operator-access.ts:26-27`).
- A gateway still starting refuses operator connects (`connect-admission.ts:238-241`).

`authenticated: true` means the gateway admitted the connect. The receipt records the granted
`response.authScopes`. If `operator.admin` was not granted, readiness stops before `config.get` and
records `config-disclosure-public-only`. If `config.get` returns the public projection, readiness
records the same refusal instead of reporting missing depth or continuation. An admin answer that
genuinely lacks continuation records `configured-continuation-unready`. Only the required depth and
continuation fields are retained; source text and the full config response are discarded.
`response.disclosureTier` records `admin` or `public`, or `null` when no config request was sent;
`response.authMethod` says how the connect
was admitted:

- `token`: the gateway verified the shared token.
- `none`: the gateway verified no credential. The token then only keys the receipt signature
  (`hmac-sha256-gateway-token-v1`).

A passing receipt says nothing about `operator.write`. Readiness asks for `operator.admin` only to
read the private config fields, while row scenarios request their own scopes through
`lib/gateway-ws.js` `connectFrame()`.

Any other auth method fails closed as `gateway-auth-method-unexpected`. That includes `password`:
a password-mode gateway would take the token field as its password (`auth.ts:131-137`), but no seat
runs one. A hello that grants neither `operator.read` nor `operator.admin` fails closed as
`gateway-auth-rejected`. A refused connect adds `gateway-rejection:<code>/<detail code>` to the
notes, for example `gateway-rejection:NOT_PAIRED/DEVICE_IDENTITY_REQUIRED`. The gateway's message
text is never copied.

#### Receipt versions and the four frozen v2 runs

Every gate in front of a live run accepts only v3, as it accepted only v2 after v1:

- the preflight's check of its own receipt;
- `verify-seat-readiness.mjs`, which `run-proofs.sh` runs before the matrix and on each row's
  run-local copy, and which both workflows run;
- the evidence writer;
- `run-readiness-consumer.mjs`.

One exception keeps the v2 receipts of four committed R-CD-2 runs re-verifiable through
`consumeRcd2Authority`. Their run-local `seat-readiness.json` is a v2 receipt, connected as `cli` to
isolated token-mode emeric gateways. `scripts/pre-v3-readiness-r-cd-2-runs.json` freezes the four
runs, each with the sha256 of its receipt's exact bytes, as `scripts/pre-f2-ruling-corpora.json`
freezes the pre-ruling corpora:

| Run under `PROOFS/` | Receipt sha256 |
| --- | --- |
| `08c37a15…/R-CD-2/emeric-isolated-composite/20261029T213444Z-r-cd-2-7ec4c1cf` | `3ec71f0a…` |
| `293c977f…/R-CD-2/emeric-isolated-composite/20261029T050321Z-r-cd-2-843e883b` | `9f18c293…` |
| `293c977f…/R-CD-2/matrix-012658Z/20261029T012745Z-r-cd-2-5e4ce138` | `92602a22…` |
| `f15237ec…/R-CD-2/emeric-isolated-composite/20261030T013026Z-r-cd-2-44aa4c89` | `a66ecde2…` |

For a listed run, and only with those bytes, the R-CD-2 archived-run check
(`lib/r-cd-2-authority-context.mjs`) re-verifies the receipt as v2 did
(`validatePreV3ReadinessReceipt` in `scripts/target-readiness.mjs`):

- exactly the v2 shape: schema v2, client `cli`/`cli`/`k6-proof-readiness-v2`, no `authMethod`;
- its signature;
- its run bindings.

Any other v2 receipt is refused, and so are a v2 receipt from the backend identity and a v3 receipt
from `cli`. No live gate reads the list, and no old receipt is relabelled or re-signed.

Three of the runs back the R-CD-2 `KEYED-AUTHORITY-REVIEW.json` of corpora `08c37a15…`,
`293c977f…` (`843e883b`) and `f15237ec…`. The fourth, `5e4ce138`, backs no review: `293c977f…`'s
`EVIDENCE.md` keeps that PARTIAL run as provenance. Its folder names seat `matrix-012658Z` and its
signed context `emeric-isolated-composite`, so `consumeRcd2Authority` refuses it from PROOFS at the
seat-path check, whatever its receipt. Its entry changes nothing.

Re-verifying one of these runs takes the proof gateway's token, as the keyed reviews did. Without
it, `consumeRcd2Authority` stops at the selected context receipt (`invalid-integrity`), with or
without v3. The committed `f15237ec…` run has no `PROOFS/harness-provenance/<matrix>.json`, so its
keyed review ran on the raw run directory, which the list covers too: a run is named by its path
under its authority root. `validate-candidate-run-result.mjs` and `export-row-metrics.mjs` read a
run's receipt through `run-readiness-consumer.mjs` and still refuse all four. All three corpora
record R-CD-2 as `partial`, and none changes: `validate-corpus` checks R-CD-2 authority only for a
row recorded `pass`.

PROOFS holds 95 more v2 receipts, in other rows' run directories and `gates/`. No corpus check
reads them.

### 2. Preflight check

The supported live preflight is non-mutating: it authenticates only to read
gateway/session/tool inventory and writes its declared review receipts. It does
not create a session, dispatch a continuation, or fire a proof row.

```bash
OPENCLAW_GATEWAY_TOKEN="***" \
OPENCLAW_ROW_MANIFEST="tools/k6-proofs/manifests/preflight.example.json" \
  k6 run tools/k6-proofs/scenarios/preflight.js
```

Use the row-list runner when you need the same bounded journal and artifact
layout as a live proof run:

```bash
cd tools/k6-proofs
OPENCLAW_GATEWAY_TOKEN="***" ./scripts/run-proofs.sh --live \
  --docs-ref "$(git rev-parse HEAD)" preflight <candidate-sha>
```

### 3. Run an existing scenario (manifest-driven)

Scenario names are **basenames without `.js`**, matching `run-proof.sh` and the
GitHub Actions workflow choices. Current workflow-runnable basenames are:

- `preflight`
- `r-cd-1-typed-delegate`
- `r-cd-2-silent-wake`
- `r-cd-3-post-compaction`
- `r-cd-4-target-session-key`
- `r-cd-collection-on-collapse`
- `r-cw-5`
- `r-cw-6`
- `r-cw-multi-collapse`
- `r-cd-chained-depth-2`
- `r-cd-silent`
- `r-cd-model-default`
- `r-cd-model-tool`
- `r-cd-model-chained-alt`
- `r-cd-model-token`
- `r-cd-token-bracket-delegate`
- `r-cd-return-overlap`
- `r-config-defaults`
- `r-config-intersession`
- `r-cw-1-tool-schedule-wake`
- `r-cw-2-immediate-wake`
- `r-cw-3-reason-telemetry`
- `r-cw-4-chain-depth`
- `r-cw-7`
- `r-cw-delegate-child-live`
- `r-cw-delegate-token`
- `r-cw-message-final`
- `r-cw-multi`
- `r-cw-delegate-self-continuation`
- `r-cw-token-bracket`
- `r-obs-status`
- `r-regression-trap-tests`
- `r-trace-redaction-1121`
- `r-obs-2`
- `r-rc-1`
- `r-rc-2-delegate-request-compaction`
- `r-cw`

Example:

```bash
OPENCLAW_GATEWAY_TOKEN="***" \
OPENCLAW_CANDIDATE_SHA="<40-char-sha>" \
OPENCLAW_ROW_MANIFEST="tools/k6-proofs/manifests/r-cd-2.json" \
  ./tools/k6-proofs/run-proof.sh r-cd-2-silent-wake 2>&1 | tee /tmp/r-cd-2-output.txt
```

### 4. Post-process into proof artifacts

```bash
node tools/k6-proofs/scripts/evidence-writer.mjs \
  --input /tmp/r-cd-2-output.txt \
  --row R-CD-2 \
  --seat ronan-dgx \
  --sha <40-char-sha>
```

Writes candidate evidence into `PROOFS/<SHA>/R-CD-2/ronan-dgx/k6-run-<timestamp>/`.

### 5. Recover delayed/session-history receipts

Some rows can produce a non-zero live k6 result while the runtime receipts are
still present in the target session history. Two known shapes:

- the live WebSocket observation window closes before delayed continuation wakes
  land (`R-CW-4`);
- the live parser sees the sentinel but misses numeric/tool-result fields that
  are present in the session transcript (`R-CONFIG-DEFAULTS`).

For those rows, `recover-session-receipts.mjs` may emit a supplemental
`PASS-candidate` only when **all required receipts are present** in
`sessions.get` history. This is not an automatic green fold: preserve the
original k6 stdout/summary and the recovery JSON together, and keep the result
as candidate evidence until review.

```bash
OPENCLAW_GATEWAY_TOKEN="***" \
  node tools/k6-proofs/scripts/recover-session-receipts.mjs \
    --row R-CW-4 \
    --session-key <target-session-key> \
    --nonce <row-nonce> \
    --out /tmp/r-cw-4-session-receipts.json
```

## Metrics and dashboard contract

Public-safe visualization fields for Project 81 live in [`METRICS.md`](./METRICS.md). Treat that file as the contract for Grafana / Prometheus / postprocess ingestion: candidate outcome, `proof_failures`, duration, receipt status, and review-pending state are allowed; tokens, session keys, prompts, nonces, raw events, and raw responses are not.

To turn a candidate artifact into the dashboard metric family, export from the
normalized candidate row directory or from a `row-result.json` file:

```bash
node tools/k6-proofs/scripts/export-row-metrics.mjs \
  --run-dir /tmp/k6-proof-runs/<sha>/<row>/<seat>/<run-id> \
  --prometheus-out /tmp/openclaw-proofs-k6.prom \
  --otlp-out /tmp/openclaw-proofs-k6.otlp.json
```

For live fleet ingestion, POST the same public-safe OTLP JSON to the existing
collector endpoint (the collector remote-writes metrics to Prometheus):

```bash
node tools/k6-proofs/scripts/export-row-metrics.mjs \
  --run-dir /tmp/k6-proof-runs/<sha>/<row>/<seat>/<run-id> \
  --push-otlp http://10.0.0.99:4318/v1/metrics
```

The exporter emits only the `openclaw_proofs_k6_*` metric contract: row/seat/SHA,
outcome, duration, proof-failure count, checks rate when present, receipt status,
and review-pending signal. It does not export session keys, prompt bodies, nonces,
raw websocket events, tokens, or local private paths.

## Public-safe runner artifacts

Live `run-proofs.sh` executions keep the raw k6 log and extracted evidence only
in transient files while trace correlation runs. Before the row directory is
finalized, the runner removes nonce, session-key, run/idempotency identifiers,
raw task/prompt/message fields, and captured event payloads recursively. It
writes sanitized `k6.log`, `evidence.jsonl`, `evidence-lines.log`, and nested
`run-result.json.evidence`, plus `evidence-redaction.json` describing the
redaction boundary. Runner metadata records only whether a session was
configured; it never persists the session key.

An empty or unsanitizable evidence stream is a postprocess failure, not a
successful proof with missing artifacts. Trace and correlation paths in
`run-result.json` are artifact basenames rather than local run-directory paths.

## Token budget for a live matrix

A live matrix can be given a token budget: a limit on the model tokens its
sessions consume on the target gateway, at which the run is stopped. 🌊 held the
single rerun at `ab5a30ea` until a harness-side counter could abort at 🕯's
3.2M-token bound, because neither the seat nor the model route can enforce one
(🕯, Discord 1573081925374181397; 🌊's ruling, 1573082087307616310). This is that
counter, with the scoped `sessions.abort` cutoff 🌊 chose next (1573086211386384495).

**It is a cutoff, not a hard ceiling.** The receipt says so in its `guard` field
and its `verdictText`. The counter stops the run, and the cutoff aborts the
sessions the run can prove it created. Neither caps what the gateway spends:
work it already accepted can keep consuming after the abort. The receipt reports
the overshoot it observed, and gives the maximum possible overshoot as
`unknown / unbounded by this guard`. No live proof is GO on this guard alone; it
needs an enforceable bound or a fresh, explicit monitored-spend decision.

Set it with the `token_budget` input of `.github/workflows/project81-k6-proof.yml`,
or `--token-budget <tokens>` / `OPENCLAW_PROOFS_TOKEN_BUDGET` for
`scripts/run-proofs.sh` (the flag wins). The value is a positive whole number of
at most 15 digits. Empty means no budget, and the matrix runs exactly as it did
before: k6 in the foreground, and no usage request to the gateway. Anything else,
including a `--token-budget` flag with no value, is refused before any row as
`BUDGET-UNENFORCEABLE` (`budget-malformed`, exit `80`). The rejected input is never
echoed. A dry run records the budget (`NOT-ENFORCED-DRY-RUN`) and contacts no
gateway.

```bash
gh workflow run project81-k6-proof.yml \
  --repo karmaterminal/karmaterminal-openclaw-docs --ref main \
  -f rows=live-suite -f dry_run=false -f token_budget=3200000 \
  -f candidate_sha=<40-hex> -f runtime_sha=<40-hex> \
  -f gateway_ws=<ws-url> -f gateway_unit=<unit> \
  -f runner_labels_json='["self-hosted","<seat>"]'
```

The `openclaw-bootstrap` wrapper of the same name has no `token_budget` input. A
budgeted run either dispatches this repository's workflow, as above, or needs
that wrapper to pass `OPENCLAW_PROOFS_TOKEN_BUDGET` through to `run-proofs.sh`.

### What is counted, and where it is read

`scripts/token-budget-meter.mjs` reads the gateway over one WebSocket connection
for the whole run, as the row scenarios' backend identity with `operator.read`
only. `lib/token-budget.mjs`
holds the source, the scope and the stop rules, with citations at openclaw
`ab5a30ea79b776f149e24b1fccab9e79b0a5d299`:

- **`sessions.usage.timeseries { key }`**, one call per in-scope session. It reads
  that session's transcript on every call, with no cache
  (`src/gateway/server-methods/usage.ts:681-706` →
  `src/infra/session-cost-usage-reporting.ts:169-239`). A point is one recorded
  model response. The meter counts the larger of its `totalTokens` and
  `input + output + cacheRead + cacheWrite`
  (`src/infra/session-cost-usage-pricing.ts:130-142`), summed over the session's
  life. Cache reads and writes are counted as tokens. If the bound is meant in
  some narrower unit, this count is larger, so the run stops earlier.
- **`sessions.list`**, paged to the end by `hasMore` / `nextOffset`, names the
  sessions and their `spawnedBy` / `parentSessionKey` links.
- **Freshness.** An assistant message, usage included, is appended to the
  transcript when its model response finishes
  (`src/agents/sessions/agent-session-base.ts:368-412`). A reading is therefore
  current up to the last completed model call. A call still streaming is
  invisible until it completes, and then lands whole.
- **Deleted and reset sessions.** A session that leaves the listing
  (`sessions.delete`, subagent `cleanup="delete"`, or a reset that gives the key a
  new session id) is read once more as `agent:<agentId>:<sessionId>`. With no
  store entry, that key resolves to the session's newest `.deleted` or `.reset`
  transcript archive (`usage-session-selection.ts:72-95` →
  `session-cost-usage-reporting.ts:545-588`). The SQLite store exports a deleted
  transcript as `<sessionId>.jsonl.deleted.<ts>.zst` into that directory
  (`src/config/sessions/session-accessor.sqlite-archive-artifact.ts:117-139`).
  The turns it ran after the last poll still count.
  - **Discovery between readings.** The meter also lists sessions about once a
    second between readings, keeping every session id it sees until it has been
    read. A session created and deleted between two readings is therefore
    usually still found, and read the same way.
  - **What can still be missed.** No listing runs while a reading is in
    progress, and a reading can take up to the read timeout. A session can still
    go unseen if it lives less than about one discovery interval, or if it is
    created after one reading's listing and deleted before the next listing.
  - **Traced, not exercised.** This archive path is followed in code at `ab5a`,
    not tested against a live gateway.
  - **Fail-closed.** If the archive cannot be read, the counter is unreadable and
    the run stops. An incognito session is deleted with no archive
    (`sessions-delete.ts:482,493`). One seen with usage, or seen only by a listing,
    and then deleted stops the run this way.

These surfaces were rejected, and why:

- `sessions.list` `inputTokens`/`outputTokens` are the last run's snapshot,
  overwritten by each run (`src/config/sessions/session-entry-usage.ts:30,56-59`).
- Its `totalTokens` is context occupancy (`src/agents/usage.ts:450`).
- `sessions.usage` serves a 30 s result cache and, after a ~100 ms wait, stale
  per-session summaries (`usage-cache.ts:4`, `usage-session-loading.ts:40,153,167`).

**Not counted at `ab5a`:**

- A compaction's own model call. A compaction transcript entry carries no usage
  (`packages/agent-core/src/harness/types.ts:77-84`). This matters for R-CD-3 and
  R-RC-2.
- Detached internal runs such as a memory flush
  (`src/agents/internal-run-usage.ts:11-12`).
- Sessions `sessions.list` never shows. That means internal-effects sessions
  (`session-accessor.sqlite-entry-list.read.ts:231`), and cron runs and
  global, unknown, archived or phantom sessions
  (`src/gateway/session-list-filters.ts:467-486`).
- Part of a long session's usage, possibly. After 200 points the timeseries
  sums buckets, so the per-point "larger of `totalTokens` and the components"
  becomes a per-bucket one. That loses tokens only where `usage.total` and the
  components disagree in opposite directions within one bucket.

**Scope.** Only the run's own sessions are charged, and only for growth since the
baseline. A session counts if any of these holds:

- it is a configured key (`OPENCLAW_SESSION_KEY`, `OPENCLAW_TARGET_SESSION_KEY`),
  matched exactly or, for a bare key such as `main`, as `agent:<id>:main`. A bare
  key the gateway resolves some other way (a non-default main key, or global
  scope) cannot be seen. So a bare key that matches no listed session at the
  baseline refuses the run (`configured-session-unresolved`); pass it as
  `agent:<id>:<key>`;
- it is absent from the baseline listing and its label starts `k6 `, which every
  scenario's `sessions.create` sets;
- `spawnedBy` or `parentSessionKey` names a session already counted
  (transitively);
- it is any other session absent from the baseline listing. Such a session is
  counted because the harness cannot prove it is not the run's. On a dedicated
  proof gateway there are none.

A session already listed at the baseline is read only if it is configured or
descends from one. That excludes earlier runs' `k6 ` sessions: every disposable
key carries a fresh nonce, so they are never this run's. The receipt counts them
as `priorRunLabelled`. Every in-scope session is read on every reading.

Work an earlier run left running (a late wake or delegate return in that run's
sessions) is therefore recorded by no receipt. The earlier run's meter has
stopped, and this one excludes those sessions. If the bound is meant to cap all
spend on the seat, check that the seat is idle before a budgeted run.

### When the run stops

1. **Before any row:** the runner starts the meter, which reads usage once. If
   that reading fails (gateway unreachable, auth refused, `sessions.list` or a
   timeseries call refused or malformed), the matrix is refused:
   `BUDGET-UNENFORCEABLE`, exit `80`, and every row is
   `not-run (budget-unenforceable)`.
2. **During and between rows:** the meter reads again every 5 s, start to start,
   and lists sessions about once a second in between. Each reading must finish
   within 20 s, or it is unreadable. A row's k6 runs in the background, and the
   runner checks the meter every 0.2 s. It checks again at every row boundary and
   once more just before dispatch.
3. **The meter trips** on the first of:
   - the cumulative total reaches the budget (`budget-reached`);
   - the cumulative total plus the largest growth seen between two readings would
     pass the budget (`projected-exceed`);
   - a reading, or a listing between readings, is unreadable
     (`counter-unreadable`).

   The runner itself stops the run if the meter exits (`meter-exited`), or if its
   state is older than one interval plus one read timeout plus 10 s
   (`meter-stale`).
4. **On a trip:**
   - the running row's k6 gets `SIGTERM`, then `SIGKILL` after 10 s. That row is
     `budget-stopped`: its run directory gets `budget-stop.json`, and
     `run-result.json` lists `budget-stop` as a pending receipt, so it can never
     read as review-complete;
   - every row not yet reached is `not-run (budget)`, with no run directory;
   - the **cutoff** runs once: `sessions.abort` on each session the run
     provably owns, and on nothing else (below). It runs at the first point
     after the trip is seen:
     - a trip while a row's k6 runs, a lost meter (`meter-exited`,
       `meter-stale`) included: right after that row's k6 has stopped, before
       its post-processing;
     - a trip during a row's post-processing: at the next checkpoint, right
       after k6 exits or before trace collection, the step that can take
       minutes;
     - a trip between rows: before the next row.

     A run that fails between a trip and its next checkpoint exits without a
     cutoff. Its receipt shows the trip and says that no cutoff was made;
   - the meter keeps reading through a **drain window**, 120 s from the end of
     the abort pass (`OPENCLAW_PROOFS_TOKEN_BUDGET_DRAIN_SECONDS`, 0 to 1800;
     anything else is refused before any row, `drain-seconds-invalid`);
   - the meter takes one last reading, and the runner writes
     `token-budget-receipt.json` and exits `79` (`BUDGET-ABORT`).

   A trip at any point, the last reading included, makes the run a budget abort,
   even after the last row. A trip found only in the last reading still gets
   the cutoff, but nothing meters after it, and the receipt says so
   (`trip-in-final-reading`).
5. **Nothing is retried.** A runner interrupted while armed (for example, a
   cancelled workflow) stops its k6 row first: `SIGTERM`, then `SIGKILL` after
   5 s. It then gives the meter 2 s for a last reading and writes the receipt as
   `RUN-INTERRUPTED`. An interruption is not a trip, so it makes no cutoff. A
   cutoff already made keeps its record, and its drain is marked
   `runner-interrupted`.

### The cutoff: aborting only the run's own sessions

`scripts/token-budget-abort.mjs` makes the cutoff, and `lib/token-budget-cutoff.mjs`
holds its rules, with citations at openclaw `ab5a30ea79b776f149e24b1fccab9e79b0a5d299`.

**Recording ownership at creation.** A budgeted run puts a fresh random tag in
`OPENCLAW_PROOFS_OWNERSHIP_TAG`. Whenever a row's `sessions.create` is answered,
`RequestTracker.classify` (`lib/gateway-ws.js`) logs one ownership record with
the key and session id the gateway answered, plus the tag
(`lib/session-ownership.mjs`). `sessions.create` answers the canonical key and
the session id (`src/gateway/server-methods/sessions-create.ts:688-691`).
After each row's k6 exits, the runner keeps that row's records in a private
ledger. A record with any other tag is counted as rejected. The tag is never
sent to the gateway, so a model cannot forge one by getting text into the k6
log. The public `k6.log` replaces each record with
`[k6-owned-session] <redacted-ownership-record>`. Unbudgeted runs log nothing new.

**Deciding ownership at the trip.** The cutoff connects as the row scenarios'
backend identity with `operator.read` and `operator.write`, lists the sessions
(paged), and compares them with the ledger and with the sessions the meter listed
at its baseline (a private file, `--baseline-out`). A session is **owned** when
it is:

- **a root:** a record names its key, the listed session id equals the recorded
  one, and the key was not listed at the baseline.
  - The baseline check is needed because `sessions.create` adopts an existing
    key without saying so (`src/gateway/session-create-service.ts:711-713`), so a
    create answer alone proves no creation. Every disposable key carries a fresh
    nonce.
- **a descendant:** every session its `spawnedBy`, `parentSessionKey` and
  `controlOwnerSessionKey` name is listed and owned, transitively, and at least
  one of them is a `spawnedBy` or `controlOwnerSessionKey` link.
  - A link by `parentSessionKey` alone proves nothing (`lineage-only-parent`):
    an adopting `sessions.create` writes the parent link onto the session it
    adopts (`src/gateway/session-create-service.ts:888-907`), so any operator
    client can re-parent a session onto an owned key. `spawnedBy` comes only
    with a new entry (`:885`).
  - `spawnedBy` is the spawner's controller key
    (`src/agents/subagents/spawn/subagent-spawn-request.ts:126`,
    `subagent-spawn.ts:382,550`).
  - `controlOwnerSessionKey` is the controller of the child's live or queued run
    (`src/gateway/session-utils-row.ts:650`,
    `src/agents/subagents/registry/subagent-registry-read.ts:476-488`).
  - `parentSessionKey` is navigation lineage (`session-utils-row.ts:504-505`).

**Never touched:**

- a session listed at the baseline: every prince session (main, heartbeat,
  channel sessions), however active, and whatever its label;
- a configured session key (`OPENCLAW_SESSION_KEY`, `OPENCLAW_TARGET_SESSION_KEY`);
- a session that descends only from those.

**Ambiguous ownership fails closed.** The session is not aborted. It is logged
(`TOKEN BUDGET CUTOFF: session <hash> not aborted: ambiguous ownership (<reason>)`)
and listed in the receipt, and the run still stops. The reasons:

- a record that names a pre-existing or configured session
  (`recorded-session-present-at-baseline`, `configured-session`);
- a record that disagrees with the listing or cannot be checked against it
  (`recorded-session-id-mismatch`, `recorded-session-id-unverifiable`,
  `conflicting-records`);
- a parent that is not listed (`unknown-parent`) or is itself ambiguous
  (`ambiguous-parent`);
- an ancestry that mixes owned and unowned parents (`conflicting-ancestry`),
  loops (`ancestry-cycle`), or reaches owned parents by `parentSessionKey` alone
  (`lineage-only-parent`);
- a session new since the baseline with no record and no parent
  (`unrecorded-new-session`). When its label starts `k6 `, the reason is
  `selector-match-without-record`: a selector match is never a record.

An owned session is not aborted either when any listed session under it in the
control tree (`controlOwnerSessionKey`, at any depth) is not owned
(`cascade-would-reach-unowned-session`), so neither is any owned session above
such a session. A key-only `sessions.abort` cascades through every subagent run
the session controls, recursively
(`src/gateway/server-methods/sessions-abort.ts:570`;
`src/agents/subagents/registry/subagent-registry-queries.ts:166-169`,
`subagent-control-kill.ts:360-363`).

**The abort pass.**

- Owned sessions are aborted in order: roots, newest record first, then
  descendants by depth.
- Each gets exactly one `sessions.abort { key, clearQueued: true }`. A key-only
  abort is a client-session stop, which cancels queued inputs
  (`src/sessions/session-controller.stop.ts:77-79,91,507`). The cutoff does not
  rely on the cascade: a session created with a parent gets no registry run
  (`src/gateway/session-create-inheritance.ts:222-231`).
- **Nothing is retried.**
  - A refusal is recorded as `refused`, with a fixed `refusal` vocabulary
    (`unauthorized`, `not-found`, `other`); no gateway message is published.
    "Session stopped, but descendant cancellation was incomplete"
    (`chat-abort-descendants.ts:288-297`) is `partial` (`descendants-incomplete`):
    the session stopped, its descendants may not have.
  - A call with no answer is `failed`, and every later session is
    `not-attempted`: a reconnect would be a second try under another name.
  - Sessions left at the deadline (`OPENCLAW_PROOFS_TOKEN_BUDGET_ABORT_TIMEOUT_SECONDS`,
    default 60) are `not-attempted`.
- If the ledger, the baseline file or the listing cannot be read, nothing is
  aborted.
- The abort document is written at each phase (`connecting`, `listing`,
  `aborting`, `done`). The `aborting` one is written before the first abort
  call, with every owned session `pending`. A cutoff killed mid-pass therefore
  leaves a record that says sessions may have been aborted, never one that
  says none were.

The race between the listing and the aborts is not closed. A delegate that
registers in between is not seen, and nor is a hidden run the listing never
shows.

**What an abort does not stop, at `ab5a`:**

- **Already-scheduled wakes.** `sessions.abort` does not cancel a
  `continue_work` wake that is already scheduled. Only reset or delete cleanup
  and `/continuations cancel` do
  (`src/auto-reply/reply/session-reset-cleanup.ts:165-197`,
  `src/auto-reply/reply/commands-continuations.ts:52`). A wake can start a new
  model turn after the abort answered, so an abort acknowledgement does not
  prove that future wakes or provider work have stopped.
- **Runs started by another socket.** A non-admin caller may abort only a run
  started from its own connection, or a run with no owner
  (`src/gateway/server-methods/chat-abort-authorization.ts:222-227`); otherwise
  the abort answers `unauthorized`
  (`src/gateway/server-methods/chat-abort-handler.ts:206-208`). A `sessions.send`
  turn is owned by the socket that sent it
  (`src/gateway/server-methods/chat-send-admission.ts:227`). The cutoff's
  connection is not the row's k6 socket, which is stopped first. So a live
  in-flight dispatch turn is likely to refuse. The refusal is recorded and not
  retried.
- **Anything it does not own.** Work in configured sessions, in sessions of
  ambiguous ownership, or in sessions new since the baseline that the run
  cannot prove it created is counted, but never aborted.

These fixtures use a stub gateway. No live gateway has been aborted by this cutoff.

### How far past the bound a run can go

The counter's detection lag is bounded by one poll interval of usage. The run's
total overshoot is not: work the gateway had already accepted when the run stopped
keeps consuming tokens, and the counter records that use but cannot prevent it.
In detail:

- **Interval.** The live interval is 5 s plus the time each reading takes. Each
  reading's `readMs` and the measured `cadence` are in the receipt.
- **Atomic increments.** The smallest step the counter can see is one completed
  model call. A single large call (an R-CD-3 fill turn can carry most of a
  context window) lands whole.
- **First large increment.** The `projected-exceed` margin uses the largest growth
  seen so far. A run whose first very large increment comes near the bound can
  pass the bound by that increment.
- **Gateway-side work.** Stopping k6 stops the harness dispatching, but not work
  the gateway has already accepted. A send is acknowledged as `started`, and from
  then on dispatch owns the turn
  (`src/gateway/server-methods/chat-send-input-dispatch.ts:589-616`). The cutoff
  aborts what the run owns, but an abort can be refused, a scheduled wake
  survives it, and unowned sessions are never aborted (above). In-flight model
  calls, wakes and delegate children can run on.
- **Delayed usage.** Usage is counted in the reading where it first becomes
  visible, when its model call completes and is written to the transcript, not
  when the request was sent. A request that finished before the trip, or two
  concurrent requests completing after it, land in post-trip readings, and the
  receipt counts them as post-trip overshoot.
- **Uncounted calls.** Compaction calls and detached internal runs (above) are
  not counted at all.

So the receipt splits the overshoot (`overshoot`):

- **Observed** (`overshoot.observed`):
  - `pastBudgetTokens`: the final total minus the budget;
  - `postTripTokens`: counted after the trip;
  - `postAbortTokens`: counted in the readings that completed at or after the
    abort, which is when the cutoff ended (the runner's mark, written whole;
    without the meter's snapshot, the abort document's finish). A reading begun
    before the abort and completed after it **straddles** the abort: the meter
    marks it `straddlesAbort` and counts its growth after the abort
    (`readingsStraddlingAbort`; the rule is stated in `abortBoundary`). That
    growth may include usage that landed during the abort pass, so the figure
    can overstate post-abort growth but never understates it. A meter that kept
    no totals from before the mark's time claims none, and the receipt then
    splits the readings itself and gives no per-session figure;
  - each of these is `null`, never 0, when no readable reading came after the
    event;
  - `sessionsGrowingAfterTrip` and `sessionsGrowingAfterAbort`: the same per
    session, by hash, owned or not, with each owned session's abort outcome.
    - A session the cutoff aborted while it had no session id is named by its
      key, as the meter names it until it has one (one helper,
      `sessionPublicId` in `lib/token-budget.mjs`). When it later grows under a
      session id of its own, the meter links the two (it reads the abort
      document with the mark), so the entry carries `abortId`, the cutoff's id
      for it, and keeps its abort outcome. The link goes to the session the key
      held at the meter's last reading before the abort (the one whose totals
      are kept), or else to the first one it takes after: a session from a later
      reset is a new session, as it is for a key the cutoff named by its
      session id.
    - If the meter could not read the abort document, a session that no abort
      id names is `owned: null` (unknown), never `owned: false`;
  - `lastGrowthAt` and `quietReadingsAtEnd`.
- **Maximum possible** (`overshoot.maxPossible`): always
  `unknown / unbounded by this guard`. `maxPossibleReasons` lists the reasons
  that apply to the run, for example:
  - an abort acknowledgement does not prove that future wakes or provider work
    have stopped;
  - refused, failed or skipped sessions, and sessions of ambiguous ownership;
  - configured sessions in scope;
  - growth after the abort;
  - an unmetered drain;
  - uncounted calls.
- **Drain** (`overshoot.drain`):
  - `metered`, or the `reason` it was not: the meter exited or went stale
    during the drain, the trip was found only in the last reading, the runner
    was interrupted, or no readable reading began after the abort;
  - the window and its start and end;
  - `complete: "unproven"`, always, with the note that a quiet polling window is
    not proof that the drain has completed.

### The receipt

`token-budget-receipt.json` (schema `openclaw.k6.token-budget-receipt.v2`) sits at
the artifact root, which the workflow uploads. It is public-safe: no session key,
session id, token, ownership tag or gateway message, and sessions appear only as
12-hex id hashes. It carries:

- `guard: "cutoff, not a hard ceiling"`, and a `verdictText` that starts with the
  verdict and the guard. For a budget abort it then says:
  - what stopped the run (a trip, or a lost counter);
  - what the cutoff actually did, from its own record: for example "aborted 0 of
    2 owned session(s) (2 refused)", or that it left no complete record, so
    sessions may have been aborted;
  - the observed overshoot, ending `maximum possible overshoot unknown /
    unbounded by this guard`;
- the verdict, reason and exit code;
- the budget;
- the counted-token definition and the source;
- the poll interval and read timeout;
- the baseline, with its time and pre-run tokens in scope;
- the cumulative total and the largest increment;
- the trip, or the runner's own trip;
- the stopped row and its stop time;
- every reading, with its start and completion times (`at`, `completedAt`),
  cumulative total, increment, read time and scope counts, and `straddlesAbort`
  on the one begun before the abort and completed after it;
- the measured cadence;
- per-session totals, with `abortId` on the session metered under its own
  session id whose key the cutoff named (it had no session id then);
- `abort`, the cutoff's record:
  - whether it was attempted, and its scopes;
  - the ownership counts: records, rejected records, harvest failures, sessions
    listed, baseline sessions, records not listed;
  - its `phase` (`done`, or where it stopped);
  - each owned session by hash, with its role, depth and outcome (`aborted`,
    `no-active-run`, `acknowledged`, `partial`, `refused`, `failed`,
    `not-attempted`, `skipped`, or `pending` in a record left mid-pass);
  - each ambiguous session by hash, with its reason;
  - the untouched counts;
  - `abortCalls`, and `retries`, which is always 0;
  - any error;
- `overshoot` (above);
- every selected row with its status.

The meter process is tested in `scripts/__tests__/token-budget-meter.test.mjs`
and its reading cycle in `token-budget-meter-core.test.mjs`. The ledger is tested
in `token-budget-ledger.test.mjs`. The runner-level fixtures are in
`token-budget-runner.test.mjs`: usage climbing past the budget mid-row, staying
under, unreadable at the start, unreadable mid-run, a dead or frozen meter, a
trip between rows, an interrupted runner, no budget, a malformed budget, and a
dry run. They use a fake usage source and a k6 stub, with no gateway and no
model.

The cutoff is tested in three files, all with no live gateway:

- **`token-budget-cutoff-runner.test.mjs`**, at the runner. Each row's k6 stub
  creates its sessions over a real WebSocket through the harness's own
  `RequestTracker`. The cases:
  - an owned session and its child, both aborted, with the drain metered;
  - ambiguous ownership, not aborted and logged;
  - an active prince session matching every broad selector, untouched, then the
    same with an adopted create and a forged record naming it;
  - a refused abort, and an abort that loses its connection, neither retried;
  - an abort step killed mid-pass, and a meter that freezes or dies during the
    drain;
  - a trip during a row's post-processing, and an ownership tag inherited by an
    unbudgeted run;
  - a queued continuation that fires after an acknowledged abort;
  - delayed usage, and two concurrent requests, landing after the trip;
  - a trip between rows, a runner interrupted mid-drain, a dead meter, and a
    malformed drain window;
  - a usage reading held in flight across the abort, counted after it and named
    straddling, and two id-less descendants (one whose listing has no session
    id though its transcript has one, one not started until a wake after the
    abort) that keep their abort outcome when they grow.
- **`token-budget-cutoff.test.mjs`**: the ownership rules (every ambiguity
  reason, the cascade guard, and a randomized check that nothing pre-existing,
  configured or of unowned ancestry is ever owned), the abort pass, the
  overshoot, and the abort step's fail-closed paths.
- **`token-budget-ownership.test.mjs`**: the record's format, a real scenario's
  tracker logging it, an unbudgeted run logging nothing, and the public k6.log
  never carrying it.

## Tempo trace receipts

When a live row emits a `trace_id`, `run-proofs.sh` attempts to fetch the
matching Tempo trace from `OPENCLAW_PROOFS_TEMPO_BASE_URL` / `TEMPO_BASE_URL` (fleet default `http://tempo.dandelion.cult`)
and saves only its public-safe projection beside the candidate run artifacts
as `tempo-trace-<trace>.json`; raw Tempo/OTLP responses are never public proof artifacts.
For trace-required tool rows whose primary `trace_id` is null, the collector
instead searches by seat service, tool fingerprint, and an evidence-derived
bounded dispatch window. It accepts exactly one candidate, fails closed on
zero or multiple candidates, and treats the first complete trace as provisional.
After the bounded ingestion-settle interval (`--settle-ms`, defaulting to the
poll interval), it performs a final uniqueness search and rejects trace-set
churn. The public-safe correlation receipt records the settle/poll intervals
and search counts alongside the exact query window. It saves a public-safe
projection containing only proof topology plus allowlisted telemetry
attributes. Fetch or
correlation failures are kept non-fatal by default and leave
`tempo-trace-json` review-pending. Set `OPENCLAW_PROOFS_K6_TEMPO_REQUIRED=true`
only when a missing trace JSON should fail the run.

An empty search is re-polled once before the collector gives up. After each
Tempo compaction, retention deletes the compaction's input blocks
(`compacted_block_retention=1h`). The blocklist poll can race that delete and
fail, so queriers miss the merged block until the next poll (`blocklist_poll=5m`):
for up to about five minutes a trace that exists returns nothing from search or
`/api/traces/<id>`, then heals (live run 44245772142, 06:50–06:55Z). So when the
bounded poll ends with no candidate, the collector searches once more after
`OPENCLAW_PROOFS_TEMPO_REPOLL_SECONDS` (default `330`, one blocklist poll plus
margin; `0` to `3600` with at most millisecond precision, and anything else
fails the collector before it queries). A candidate that was seen but never
validated is not re-polled. A `continue_work` or `continue_delegate` row with no
reason fingerprint queries nothing, so it is never re-polled. A row the
collector attributes by tool and evidence window instead (R-RC-1's
`request_compaction`, R-CW-TOKEN's `sessions_spawn`) is searched the same way and
re-polled the same way (`lib/tempo-repoll.mjs`).

- A trace the re-poll finds is correlated as usual, and its correlation receipt
  records both attempts under `searchAttempts`: start and end time, query
  window, query count, result, and the re-poll's wait. A receipt whose first
  search matched is unchanged, so it stays deterministic. R-CD-2's sealed
  acquisition receipt accepts `searchAttempts` only in that shape: one empty
  search, then one matching re-poll over the same window at least its recorded
  wait later, with every search counted.
- When a collection that re-polled still fails, the collector's stdout, which
  the runner keeps as `continuation-trace-collector.json`, is an
  `openclaw.k6.trace-search-record.v1` record of both attempts. That covers a
  re-poll that matched nothing (the error reads `no Tempo trace matched …
  before timeout, nor on a re-poll <N> s later`), a re-poll that failed (its
  attempt is recorded as `error`), and a re-poll that matched before a later
  check failed.

A row whose search finds nothing now spends the re-poll wait on top of the
collector's poll budget (`--timeout-ms`, 180 s by default, which the runner does
not override), about 8.5 minutes in all. Leave room for it in a row list's job
timeout, or lower the wait for a run that cannot afford it.

Which rows owe a trace is structural, not a receipt spelling (#600). A row that
fires `continue_work`, `continue_delegate` or `request_compaction`, or whose
`toolSurface` is `token`/`bracket-token`, always runs the trace collector and
owes `tempo-trace-json` plus the correlation receipt the collector writes for
its tool: `continuation-trace-correlation` for `continue_work` /
`continue_delegate`, `tool-trace-correlation` otherwise. Unless the collector
leaves a 32-hex trace id, the trace JSON and that receipt in the run directory,
both receipts stay in `pendingReceipts`. A name in `run-result.json` is not a
receipt. A row counts as holding its trace only when both receipts are regular
files in its run directory (no symlink, no path outside it) that bind to its
trace ID: the trace JSON must carry that ID, and the correlation receipt must
name that ID and that trace JSON. Until then, none of these calls the row
review-complete or its trace receipts present: the envelope writer, the
`candidate-run-result.json` consumer contract, the review-debt summary, the run
report and both metrics exporters. The check runs whenever one of them reads
the run, so a receipt deleted or replaced after the runner finished, or a stale
one left in a reused run directory, makes the row review-pending again. The
writer's refusal and review-debt name why each receipt is not held (`missing`,
`symlink`, `unsafe-name`, `not-json`, `not-public-trace-projection`,
`trace-id-mismatch`, `trace-json-mismatch`, `wrong-receipt-name`, ...).
R-CD-2 is the one deliberate exception: its
public result withholds the trace JSON and correlation receipt, and it may
complete review only when its signed authority receipt was resolved from the
collector's authenticated acquisition receipt with a valid trace id. That
receipt binds the trace by fingerprint (trace, chain, dispatch and fire); the
trace JSON itself is not published for R-CD-2. The rule is
owned by `lib/continuation-trace-requirement.mjs`; the VU or summary verdict is
never changed by it. `check-proof-row-manifests.mjs` refuses a continuation
manifest that does not require both receipts, and the bare alias `tempo-trace`.

For trace-required `continue_delegate` rows, the runner does not trust a
missing or first-match trace ID. It derives the public-safe runtime fingerprint
from the committed prompt template and evidence nonce, searches Tempo by
`reason.hash` + `reason.length` + delegate mode, requires exactly one trace,
and validates that the originating `continue_delegate` tool span plus
`continuation.delegate.fire` and `continuation.delegate.dispatch` share valid,
distinct IDs and one chain. The public-safe trace projection and
`continuation-trace-correlation.json` are saved beside the row artifacts; raw
task text and `traceparent` are not persisted in the correlation receipt.
R-CD-2 additionally signs the full candidate/runtime/docs/seat/matrix/run and
harness-source identity into its authority receipt; candidate-envelope
validation requires every identity field to match the enclosing run metadata.

Portable endpoint env vars for reviewer/fork runs:

- `OPENCLAW_PROOFS_TEMPO_BASE_URL` (or legacy `TEMPO_BASE_URL`) — Tempo query base URL for trace fetches.
- `OPENCLAW_PROOFS_LOKI_BASE_URL` (or legacy `LOKI_BASE_URL`) — Loki base URL for scenarios that probe log infra.
- `OPENCLAW_PROOFS_PROMETHEUS_BASE_URL` — Prometheus query base URL.
- `OPENCLAW_PROOFS_PROMETHEUS_RW_URL` (or legacy `K6_PROMETHEUS_RW_SERVER_URL`) — Prometheus remote-write endpoint for `run-proof.sh`.

The dandelion.cult URLs are defaults for our fleet, not requirements for the methodology.

Manual fetch:

```bash
node tools/k6-proofs/scripts/fetch-tempo-trace.mjs \
  --run-dir /tmp/k6-proof-runs/<sha>/<row>/<seat>/<run-id>
```

For `R-CW-3`, the row-list runner runs the repeatable reason-telemetry/redaction
review itself, immediately after public-artifact redaction, and records the
result in `run-result.json` under `review.rowReview`. The same helper can be
re-run by hand against a preserved run directory. The four `--expect-*` anchors
are **required**: they must come from the authorizing record of the run (the
matrix receipt, the issue, the dispatch record), not be copied out of the run
directory being reviewed. Without them the helper reports internal consistency
only and the verdict stays `review-pending`.

```bash
node tools/k6-proofs/scripts/review-r-cw-3-reason-telemetry.mjs \
  --run-dir /tmp/k6-proof-runs/<sha>/R-CW-3/<seat>/<run-id> \
  --expect-candidate-sha <candidate sha> \
  --expect-run-id <run id> \
  --expect-matrix-id <matrix id> \
  --expect-trace-id <collected trace id>
```

The helper writes `r-cw-3-reason-telemetry-review.json`, and passes only when
all of the following hold:

- exactly one public evidence record exists, and it is already a fixed point of
  `sanitize-k6-artifacts.mjs` — a surviving `nonce`, run id or session key means
  the document was not sanitizer-produced and cannot be reviewed as public;
- the run saw dispatch/schedule/wake;
- the `RAW-RCW3-*` sentinel and the `k6-proof-R-CW-3-redaction` prefix are
  absent from the fetched trace **and from the public bytes themselves** —
  evidence, correlation receipt, runner metadata, summary, run result, and the
  public `k6.log` / `evidence-lines.log` / `gateway-journal.log`. The run
  directory's `row-manifest.json` and `row-scenario.js` copies are excluded by
  name and the exclusion is recorded: they are the contract bytes and
  necessarily carry the literal template. The producer's
  `public_artifact_raw_reason_absent` boolean is recorded as a claim, never used
  as the proof;
- the manifest copy is the R-CW-3 `continue_work` contract with a nonce-bearing
  reason template, and the correlation receipt records a `manifest-nonce`
  fingerprint source;
- Tempo carries safe `reason.present`, `reason.length` and `reason.hash`
  attributes **whose values equal this run's own recorded reason digest and
  length** — presence of the keys is not evidence;
- the tool/work/fire span topology matches `continuation-trace-correlation.json`
  exactly, under the collector's own rules: one trace, one chain, distinct
  spans, exactly one originating `continue_work` tool span, work and fire both
  parented to that same span, accept and fire status OK, and the tool span
  neither errored nor blocked;
- all four `--expect-*` anchors are supplied, well-typed and matching, the
  runner metadata's matrix id / seat / run id are strings, and the runtime build
  SHA equals the candidate SHA;
- the `row-manifest.json` and `row-scenario.js` copies still hash to the digests
  `runner-metadata.json` froze.

Trace identity comes from the correlation receipt, because public evidence
deliberately sanitizes `trace_id` to null.

### What the offline review cannot prove

The receipt carries a `limits` array naming each unavailable claim rather than
presenting a satisfied check for it:

- **Reason-fingerprint recomputation.** The producer collector derives the
  fingerprint from the manifest template and this fire's nonce, but the
  sanitizer drops every `nonce` key, so an offline review of public artifacts
  cannot independently recompute `SHA256(reason)`. It binds the contract and
  requires the recorded fingerprint to agree across evidence, correlation and
  spans. Pass `--nonce <row nonce>` where one is available out of band to repeat
  the collector derivation; the nonce is used only for that derivation and is
  never written into the receipt.
- **Digest authority.** Only `row-manifest.json` and `row-scenario.js` have
  producer-frozen expected digests in `runner-metadata.json`. The other recorded
  digests are **custody of the exact bytes this review read**, not a comparison
  against a trusted prior value. `binding.digestAuthority` says which is which.
- **Live execution.** It is offline inspection of preserved artifacts; no
  gateway call, Tempo query or re-fire occurs.

The receipt is itself a public artifact. Every outgoing string is scrubbed of
raw reason material and of any supplied nonce before it is written, so a refused
receipt built from poisoned run-directory bytes carries none of that material;
`redactedOutgoingValues` reports how many values were dropped.

`--out` cannot be aimed at an input or an immutable original: the helper refuses
a symlink, a hard-linked target, a non-regular file, any path that resolves onto
an existing run artifact, and any device+inode alias of one. It may replace a
receipt it wrote itself, identified by schema rather than filename.

A passing receipt is mechanical verification, not acceptance. `R-CW-3` keeps
`reason-telemetry-redaction-review` in `review.pendingReceipts` for the life of
the run, so the row stays `review-pending`, receives no candidate routing
envelope, and keeps its `PARTIAL-candidate` verdict until a coordinator accepts
the manual review. A missing, failed or unbindable join adds
`reason-telemetry-redaction-review-join` as its own explicit pending receipt and
still writes a receipt naming the unreviewable input. It is a review artifact,
not a Gateway action.

When reviewing an existing candidate-run bundle, summarize pending review receipts
before attempting Tempo fetches:

```bash
node tools/k6-proofs/scripts/summarize-review-debt.mjs \
  --run-root RUNBOOKS/project-81/candidate-runs/<sha>/<run-id>
```

For `tempo-trace-json`, the summary distinguishes rows with a fetchable `traceId`
from rows where `traceId` is null. A continuation row's missing trace receipts
are routed by the row manifest and the public evidence embedded in its
`run-result.json` (`lib/trace-debt-route.mjs`). It never adds, drops or clears a
receipt:

- `trace-no-reason-fingerprint`: no reason fingerprint was recorded, so the
  collector queried nothing. The row's own `dispatch_refused` /
  `verdict_reason` is quoted. A row that stopped before dispatch owes its
  behavior first.
- `trace-no-row-evidence`: the row wrote no evidence record.
- `trace-static-row`: an offline validator fires nothing. Its trace can only be
  confirmed from the committed live run at fold review.
- `tempo-trace-uncorrelated`: a recorded fingerprint no trace carried. The
  summary names the fingerprint, accept span and row window to search before
  any refire. It also names whether the collector re-polled Tempo (`repoll`,
  read from the run's `continuation-trace-collector.json` and credited only
  when that record is for this fingerprint and window). A re-poll one
  blocklist-poll period plus margin (330 s) after the first search that also
  matched nothing makes a single Tempo blocklist-poll gap unlikely; it cannot
  rule out a second one. With a shorter wait, a re-poll that failed, or no
  re-poll recorded (a run from before the rule), the action says to search
  again at least five minutes after the collector did. A re-poll that matched
  before the collection failed says to collect again.

Other null trace ids (`tempo-trace-unfetchable`) cannot be fetched from Tempo.
Those rows need either a rerun with trace emission or an explicit fold decision
accepting trace-missing as an honest review limit.

## HTML run report

`run-proofs.sh` writes a public-safe `report.html` at the selected run output root.
It summarizes row, seat, candidate SHA, PASS/FAIL candidate outcome, review state,
duration, receipt status, and relative artifact directories. Like the metrics
exporter, it intentionally excludes session keys, prompts, nonces, raw events,
raw responses, tokens, and private absolute paths.

To render or refresh a report from an existing output root:

```bash
node tools/k6-proofs/scripts/render-run-report.mjs \
  --root /tmp/k6-proof-runs \
  --out /tmp/k6-proof-runs/report.html
```

The HTML report is a review aid only. It does not promote candidate artifacts into
canonical `PROOFS/**` folds.

## Config-mutating rows and restart containment

Rows that lower continuation limits or restart the gateway must stay `orchestration-required` until their fixture emits the full receipt chain:

1. capture the original config value;
2. apply only the row-local low test value named by the manifest;
3. reload/restart through the configured command;
4. fire the proof;
5. restore the original value even when the proof fails or aborts;
6. reload/restart again and record the restore receipt.

`run-proof.sh` fails closed for `orchestration-required` and `construct-only` manifests when `OPENCLAW_ROW_MANIFEST` is set. A config-mutating row must not become directly k6-runnable until a promotion PR changes the manifest to `scenario.status="runnable"` and `liveRunSafety.classification="k6-runnable"` with the receipt chain above implemented and tested.

The default restart command for fixtures is:

```bash
openclaw gateway restart --safe --wait 10s
```

Override it with `OPENCLAW_GATEWAY_RESTART_CMD` for nonstandard deployments. The command must be self-contained for the target seat; do not bake frond-specific SSH, service, or workflow names into public row logic. If a fixture cannot safely restart/reload through that configured command, it must emit a blocked candidate artifact instead of mutating config.

Cost-cap boundary rows should take their low test value from `OPENCLAW_K6_COST_CAP_TEST_VALUE` when set, with a documented row-local default. They must restore the original cap before emitting a fold-reviewable candidate artifact.

## Design principles

### Manifest-driven scenarios (data/logic separation)

Row-specific configuration lives in **manifests** (`tools/k6-proofs/manifests/*.json`), not hardcoded in scenario logic. Scenarios load their manifest at init time via `OPENCLAW_ROW_MANIFEST` env var.

Manifests use `${ENV_VAR:-default}` placeholders resolved at runtime — no secrets or seat-specific values baked into source.

Manifests follow the schema defined by #100 (foundation): `openclaw.k6.proof-row-manifest.v1`.

### Live-run safety contract

Rows may declare a `liveRunSafety` block so reviewers and runners can tell the difference between static/preflight-only rows, k6-runnable live rows, orchestration-required rows, and construct-only registry entries before any gateway traffic starts.

The block records:

- `classification`: `static-preflight-only`, `k6-runnable`, `orchestration-required`, or `construct-only`.
- `requiresLiveGatewayToken`: whether `OPENCLAW_GATEWAY_TOKEN` must be present before the row can run.
- `requiresTargetSessionKey`: whether `OPENCLAW_SESSION_KEY` must be set explicitly instead of falling back to `main`.
- `requiresCandidateSha`: whether `OPENCLAW_CANDIDATE_SHA` must be present and a 40-character hex SHA before the row can run.
- `requiresExternalAgentOrToolInvocation`: whether k6 REST/WS alone is insufficient and an agent/tool invocation is part of the proof path.
- `sameSessionConcurrencySafe`: `false` means the runner serializes the row per `(rowId, target session)` and fails closed if another run already holds that lock.
- `expectedArtifactClass`: the highest candidate class the row should emit before review, for example `PASS-candidate`, `PARTIAL-candidate`, or `construct-only`. `HONEST-LIMIT-candidate` is reserved for `R-RC-2` below-threshold refusal.
- `requiredReceipts`: the review receipts that must exist before folding.
- `foldRequiresReview`: always `true`; generated artifacts are candidates, never final proof verdicts.

When `OPENCLAW_ROW_MANIFEST` is set, `run-proof.sh` calls `scripts/live-run-guard.mjs` before invoking k6. The guard fails closed if required token/session/SHA env is absent, if the manifest's live/static classification contradicts its scenario status, or if a same-session unsafe row is already running against the same target session.

The guard **computes** the lock identity; it never takes the lock itself. `--json` and `--shell` report `lockRequired`, `lockRequiredReason` (`manifest-declared` / `caller-override` / `none`) and two lock paths; the caller is responsible for actually holding them — `run-proof.sh` holds `lockPath` on fd 9, and any other caller must wrap its whole run in `flock`. Reporting a lock is not owning one.

- `lockPath` (`/tmp/openclaw-k6-proof-*.lock`) is keyed on `(rowId, target session)` and excludes a second run of **that row** against that session.
- `sessionLockPath` (`/tmp/openclaw-k6-session-*.lock`) is keyed on the **target session** alone and excludes any *other* continuation row against that session.

Callers that must honour both obligations nest them session-outer then row-inner — always in that order, so the acquisition order is global and cannot deadlock:

```bash
flock --nonblock --conflict-exit-code 75 "$K6_PROOF_SESSION_LOCK_PATH" \
  flock --nonblock --conflict-exit-code 75 "$K6_PROOF_LOCK_PATH" \
    ./scripts/run-proofs.sh --live --docs-ref "$DOCS_REF" <ROW> <SHA>
```

`--require-lock` lets a caller escalate a row whose manifest declares `sameSessionConcurrencySafe: true` but whose proof-round contract overrides it to serialized (for example `R-RC-2`). It can only **add** a lock requirement, never remove one, and sets `lockRequiredReason` to `caller-override` so the escalation is visible in the emitted variables.

### Redaction boundary

**No secrets in source or public artifacts.** Gateway tokens come from env vars only.

Event payloads are redacted through an allowlist (`redactEvent()` in `lib/gateway-ws.js`) before storing.

The post-processor **refuses** to write public artifacts if evidence contains raw `events` without `redacted_events`. This is a hard gate — scenarios must use the redaction layer.

### Protocol correctness

Gateway WS responses use `{ type: "res", id, payload?, error? }` — NOT `{ result }`.

The `RequestTracker` class maps request IDs to method names for reliable response correlation (responses don't echo method names).

### Continuation observability surfaces

The task-ledger RPC `tasks.list` no longer exists: upstream openclaw `6652f7eac8`
("remove Tasks and TaskFlow runtime", #159179) deleted it. On current builds an
unknown method is authorized before handler lookup and defaults to
`operator.admin`, so a read+write proof connection receives
`FORBIDDEN missing scope: operator.admin`. Rows that polled it recorded "child not
observed" whatever the product did (#562). No scenario calls it any more.

Rows observe delegate children through `lib/child-observer.mjs`:

- `sessions.list { spawnedBy: <requester> }` (operator.read) lists the requester's
  children; each row carries `spawnedBy`, `status`, `endedAt`, `lastRunId`.
- `chat.history { sessionKey: <child> }` (operator.read) returns the child's own
  transcript. Offset 0 is the newest page, so the observer follows `nextOffset`
  back to the page with `hasMore: false` (bounded; a hit cap, a non-advancing
  cursor or a page without `hasMore` fails closed). The transcript's first user
  message must carry `[Subagent Task]`; the task text after it is the binding
  record. Reads that land before the spawn message is persisted are retried
  (bounded, recorded in evidence).
- A child binds to a row only when its own row names the expected requester in
  `spawnedBy` **and** its own spawn task carries the row nonce or task token.
  Ambiguity binds nothing. Completion is the bound row's `status: "done"`.
  Nonce-bound child keys seen on subscribed events never bind on their own;
  they cross-check the observer binding (`reconcileChildIdentity`), and any
  disagreement or ambiguity is a child-identity conflict that makes the row
  PARTIAL.
- A `FORBIDDEN` or unknown-method answer to any observer call is recorded as
  `observation_refused: {method, code, message}` and makes the row PARTIAL. It is
  never read as "child not observed".
- Preflight: before dispatch each row checks every method it calls
  (`ROW_METHODS` in `lib/child-observer.mjs`, mirrored in the manifest
  `scenario.methods`) against hello-ok `features.methods`. A missing method
  refuses the row before anything is sent. `advertise:false` methods such as
  `sessions.get` cannot pass this check, so rows read history via `chat.history`.

For R-CD rows the public-safe receipts remain:

- `sessions.send` or `tools.invoke` accepted the dispatch request.
- `sessions.messages.subscribe` emitted `session.message` / agent events for the
  dispatching or target session.
- Nonce-correlated parent/target return events appeared on the subscribed session
  stream.
- The row-bound child from the child observer, where the row needs one.

Wake-turn answers (#567): a continuation return woken in a recipient session runs
as a heartbeat turn, and current builds answer it through the `heartbeat_respond`
tool instead of assistant text. The wake's user row and the delivered return text
are hidden from `chat.history` and `session.message`. R-CD-4 (target ack) and
R-CD-CHAINED-DEPTH-2 (root ack) therefore also accept a `heartbeat_respond` call
plus its accepted toolResult (same toolCallId, same run) whose `notificationText`
or `summary` carries the exact sentinel, in the expected session, after the row's
anchor (priming reply / dispatch) and outside the anchor run
(`lib/wake-turn-receipt.mjs`). In the parent, any such ack is still a parent
landing (negative control).

For R-CD-1 and R-CD-2 the child is optional context: R-CD-2's verdict comes
from the row-scoped resolver, which does not read the observer fields, and an
observer refusal there is recorded in `verdict_reason` only.

This avoids the false-negative filed in #134, where a live delegate fired but the
scenario failed because it queried the wrong registry surface.


### Seat-class awareness (R-CD-TOKEN)

The bracket scanner fires only on scanned-final-text (terminal position). Seats that route final-text through `message(send)` body kill the scanner.

- **raw-final-text seat**: bracket fires → PASS-candidate
- **message-body seat** (ronan-dgx default): bracket killed → PARTIAL-candidate

This is **declared in the manifest before the run**, not a post-hoc excuse. The `seatClassExpectation` block in `r-cd-token.json` states the expected outcome per seat class.

### Return contract (R-CD-TOKEN, karmaterminal/openclaw-bootstrap#1727)

**Outcome: only the direct announce binds. A targeted return is correlation evidence, and the
row stays PARTIAL** with `partial_reasons: ["targeted-return correlated; no product-stamped
delivery→run join observable"]`. This follows 🌊's ruling on docs#612 (CHANGES_REQUESTED at
`8b44456d`): the visible legs show that the delegate answered and that the origin answered later.
They do not tie that origin run to receipt of this delegate's result.

**The route.** Since openclaw `2273ef64d5` (2026-09-12, "restore continuation substrate on
current upstream"), `createDelegateRecord` binds every pending delegate to its requester as
recipient. A token delegate's return to the origin child is therefore always a **targeted
return** (`routeSubagentContinuationReturn`), never the direct announce. At `8ba08c76d8` (the live
P' evidence) and at the integration candidate `9f1b83f9d0` (I1) the route works like this:

- a durable `systemEvent` row (`continuationSourceRunId` = the delegate run) and a queued system
  event for the origin child, then a `delegate-return` wake with `parentRunId` = the delegate run
  (`auto-reply/continuation/targeting.ts:270-277`, `:366-373`). The journal logs
  `[continuation:targeted-return] Delivered to <origin> from <delegate>`;
- after a 250 ms coalesce, the wake runs an ordinary session-event turn on the origin child
  (`continuation-wake.ts:186-202`). Its user message is the return text
  (`[Internal task completion event]`, `session_key: <delegate child>`, the child result), with
  provenance `internal_system` / `continuation` / `runId` = the delegate run
  (`session-event-context.ts:180-192`) and `__openclaw.sessionDeliveryAckIds` naming the durable
  row;
- that text is runtime context (`internal-events.ts:241-255`). Display projection strips it and
  hides the empty row (`chat-display-projection.history.ts:416-420`), so neither `session.message`
  nor `chat.history` carries it. A subscriber sees only the woken run's lifecycle on the origin
  key and that run's own assistant answer, stamped `__openclaw.runId`.

**Direct-announce (bound, unchanged).** A user row on the origin headed `[Inter-session message]
... sourceTool=subagent_announce` whose `sourceSession` is the delegate child. Its header is a
product stamp naming the source on the row delivered to the target, so it binds (a) the origin
as target, (b) the delegate as source, (c) the exact `RCDT-RETURN <tag>` sentinel and (d) this
row run. Older products published it; current ones hide it (`history.ts:413-415`), and a
continuation delegate never takes that path.

**Minted token (bound).** This is how a continuation delegate's return binds. The delegate is
asked to invent a 12-character token and answer `RCDT-RETURN <tag> TOKEN <token>` in its own
run. The origin is asked to answer with the token from the completion it receives. The token
counts only if it is in the delegate's own run-stamped row and in no harness-sent text and no
user row of the delegate's transcript. The origin's answer binds only if it carries that exact
token, in the origin's session, in a run other than its bracket run, and not earlier than the
token (`sentinel-binding.mjs`, the same rule as R-CD-1 and R-CD-3). The evidence holds
`minted_token_hash` and `bound_return_run_id_hash`, never the token. It shows that the origin
received this delegate's result. It does not show by which internal delivery row, and it doesn't
rule out an origin that went and read the delegate's transcript with a tool.

**Targeted-return without the token (correlation only).** Both legs are still checked:

- target leg: the woken run's assistant answer on the origin key carries the exact sentinel,
  word-bounded and once, with no bracket or harness text. Its run started on the origin (a
  lifecycle start), is not the origin's own bracket run (the first run the observer reports for
  the origin), and started **at or after the delegate run ended** (the delegate row's `endedAt`).
  Transcript recovery (`chat.history` after the bracket run) applies the same rules to a row
  timestamp;
- source leg: the delegate child's own transcript answers the same sentinel in an assistant row
  stamped with the delegate's run (`lastRunId`). The delegate is spawned with the default cleanup
  `keep`, so it is still readable after the return.

A match is recorded as `targeted_return_correlated`, `targeted_return_run_id_hash`,
`targeted_return_after_delegate_end_ms`, `origin_spawn_run_id_hash`, `source_return_observed`,
`source_return_run_id_hash`, with receipt kinds `correlated-session-message-targeted-return` or
`correlated-target-transcript-targeted-return`. It never sets `delegate_return_observed`,
`return_route` or the return target/source hashes. Classification binds only the direct-announce
and minted-token routes (`TOKEN_BOUND_RETURN_ROUTES`). The signed receipt fingerprints the correlation, and its
validator rejects a PASS lifecycle that names any other route, even when it is correctly signed:
neither the order nor a signature stands in for the join.

**Why the sentinel alone cannot bind: the negative control.** The delegate completes and answers correctly. No
targeted delivery reaches the origin. An unrelated session event (for example an exec completion)
wakes the origin after the delegate ended, and that turn echoes the sentinel the origin already
knows from its own task. Every byte the harness reads is the same as for a real targeted return,
and so is the evidence. At `8b44456d` this control bound as PASS-candidate. It now stays unbound.

**Product join map at I1 `9f1b83f9d0`** (source walk of a clean detached checkout; no exact
GitNexus index exists for that SHA). No record available to the harness names all three of the
delegate run, the recipient session and the woken run:

| record | delegate run | recipient | woken run | read surface for an operator token |
|---|---|---|---|---|
| woken turn's user row (raw) | `provenance.runId` | its transcript | **no**: only assistant and tool rows are run-stamped (`sessions/transcript-events.ts:40-58`); a session-event input is keyed by its occurrence id (`get-reply-run-execute.ts:299-300`) | hidden from `session.message`/`chat.history`; raw only through `sessions.get` (`sessions-read-by-key.ts:209-312`), `operator.read` but unadvertised (`methods/core-descriptors.ts:374`) |
| woken run's assistant row | no | yes | `__openclaw.runId` | `session.message`, `chat.history` |
| woken run's lifecycle start | no: `{phase, startedAt}` only (`embedded-agent-subscribe.handlers.lifecycle.ts:293`) | `sessionKey` | `runId` | `agent` events |
| pending-input receipt (`chat.history inputRunIds`) | no | yes | no: keyed by the occurrence id (`session-event-handoff.ts:531-533`) | `chat.history` (`chat-history-handler.ts:217-235`) |
| durable delivery row | `continuationSourceRunId` | `sessionKey` | no: the ack records no run (`session-delivery-queue-storage.ts:583-603`) | none (state database only) |

The transcript `parentId` link from the assistant row to its input row is not projected by any
read surface (`session-transcript-entry-message.ts:37-60` attaches only `id`, `idempotencyKey`,
`recordTimestampMs`, `transcriptPosition` and `seq`).

**Product seam that would let it bind** (fork-owned; not made in this repo):

1. Stamp the consuming run on the record that already names the delegate run and lives in the
   recipient's transcript: when an `internalEventExecution` turn commits its input row, write the
   run id as a protected operational field, for example `__openclaw.inputRunId`.
   - Where the run id comes from: it is preallocated when the turn is admitted
     (`reply-agent-turn-preparation.ts:437-441`). An `internalEventExecution` turn is a
     `queued_followup` (`reply-turn-kind.ts:4`), so the id is `controllerInput.protocolRunId` or
     a fresh UUID. `GetReplyOptions.runId` is ignored for that kind. The id then reaches
     `executeAgentTurn` as `opts.runId` (`agent-runner-execution.ts:710`).
   - Where the stamp goes: the input is staged earlier, at `prepareInput`
     (`session-event-handoff.ts:527-540`), keyed by the occurrence id, so the staged message
     predates the run id. The stamp has to be added when the admitted turn commits that staged
     input to the transcript. Carry it in the persisted metadata
     (`buildPersistedUserTurnMetadata`, `user-turn-transcript.metadata.ts:51-119`) and add it to
     the hook-protected fields (`:201-236`, `:334-346`), so a before-message-write hook can
     neither drop nor forge it.
   - Do not widen `attachSessionTranscriptRunId`: user rows are deliberately not run-owned.
2. Read it through `sessions.get`, which already returns raw rows with `provenance` and
   `__openclaw` intact; no new method is needed. Advertise it (drop `advertise: false` at
   `core-descriptors.ts:374`). The entry sits after the advertised block, so existing advertised
   indices stay stable, and the row preflight requires every method in hello-ok
   `features.methods`.
3. Stamp per delivery, not per wake, in the general case. When returns coalesce, the wake keeps a
   single `parentRunId`, and the last writer wins (`continuation-wake.ts:89-96`). Each durable
   row keeps its own `continuationSourceRunId`. For this row (one delegate per origin) the
   provenance runId is exact.

With that seam, the row would bind PASS on one `sessions.get {key: <origin>}` row whose
provenance is `continuation` with `runId` equal to the delegate's `lastRunId`, whose
`inputRunId` is the run whose answer carries the sentinel, and whose content names the delegate
child. The four bindings and the ordering would remain additional checks. The read must happen
before the origin is deleted: `sessions.get` answers `{messages: []}` for a missing session
(`sessions-read-by-key.ts:252-253`), so the alternative is to spawn the origin with cleanup
`keep`.

**Origin instruction.** Because the delivery is invisible, the origin child is told in its spawn
task: *on a later turn, only after an internal task completion contains `RCDT-RETURN <tag> TOKEN`
and a token value, reply exactly `RCDT-RETURN <tag> TOKEN <the token value from that
completion>`, and never make one up*. That answer is what the binding reads. The instruction
comes before the terminal bracket, and the bracket turn is excluded by run identity.

Things that never even correlate (not an exhaustive list): a sentinel from another session,
another run's nonce, the origin's bracket run, a run that never started on the origin, a run that
started before the delegate ended, an unstamped row, or an answer with no delegate leg.

`cleanup: "delete"` on the origin: the delegate's cleanup resumes the origin's held announce,
which delivers to the parent and then deletes the origin. Nothing orders that delete after the
wake. The live route is the primary correlation. Transcript recovery works only while the origin
still exists. If the delete pre-empts the wake, nothing correlates.

The offline fossil is `tests/r-cd-token-targeted-return.test.mjs`. It fires the real scenario
against a gateway scripted on the targeted-return route, modeled on live run 20261029T133725Z.
The scripted gateway keeps each wake's hidden input row (`state.originInputs`), so the negative
control differs from a targeted return only in product state that the harness cannot read.

Stale design text in openclaw (an openclaw change, not this repo's), still present at
`9f1b83f9d0`: `docs/design/continue-work-signal-v2.md:211` says normal-mode delegates with no
explicit target "keep the existing visible announce behavior", and `:513` says "the existing
announce path delivers untargeted results back to the dispatching session". Both stopped being
true at `2273ef64d5`.

## Row coverage

`live-suite` currently resolves to 34 unattended rows. This table is generated from the manifest floor, but the outcome column is intentionally conservative: offline rows validate committed packets, and partial rows do not become accepted-path proofs just because they are runnable.

| Row | Scenario | Surface | Expected outcome |
|-----|----------|---------|------------------|
| preflight | `preflight` | websocket/read-only | PASS-candidate; readiness helper requiring row review |
| R-CD-1 | `r-cd-1-typed-delegate` | websocket/typed-tool | PASS-candidate; runnable candidate requiring row review |
| R-CD-2 | `r-cd-2-silent-wake` | websocket/typed-tool | PASS-candidate; runnable candidate requiring row review |
| R-CD-3 | `r-cd-3-post-compaction` | websocket/typed-tool | PASS-candidate only on the bound chain (measured fill, accepted request_compaction, released lifeboat, its minted token, the requester reproducing it); unknown or unmeasured rejection is PARTIAL |
| R-CD-4 | `r-cd-4-target-session-key` | websocket/typed-tool | PASS-candidate; runnable candidate requiring row review |
| R-CD-CHAINED-DEPTH-2 | `r-cd-chained-depth-2` | websocket/typed-tool | PASS-candidate; runnable candidate requiring row review |
| R-CD-COLLECTION-ON-COLLAPSE | `static-corpus-row-validator` | offline/read-only | PASS-candidate; static committed-packet validator, no fresh gateway behavior |
| R-CD-MODEL-CHAINED-ALT | `r-cd-model-chained-alt` | websocket/typed-tool | PASS-candidate; runnable candidate requiring row review |
| R-CD-MODEL-DEFAULT | `r-cd-model-default` | websocket/mixed | PASS-candidate; runnable candidate requiring row review |
| R-CD-MODEL-TOKEN | `r-cd-model-token` | websocket/bracket-token | PASS-candidate; runnable candidate requiring row review |
| R-CD-MODEL-TOOL | `r-cd-model-tool` | websocket/typed-tool | PASS on authoritative requested/observed match; mismatch FAIL; unavailable metadata PARTIAL |
| R-CD-RETURN-COVENANT-AUTHORITY | `run-return-covenant-restart-control.mjs` | disposable-gateway restart/read-only | PASS-candidate only with the full receipt chain; manual-only restart control on a stopped proof-gw gateway, review required before fold |
| R-CD-RECIPIENT-AUTHORITY | `run-recipient-authority-row.mjs` | websocket/typed-tool (disposable gateway at the pinned `eec5f911`) | Pinned to `eec5f911` since 27 December 2026 and not run there yet: MISSING until one run's thirteen cases grade, PASS-candidate only when every case's signed receipt does. At the pin before it, `65efc50f`, one run passed 7 cases and didn't test the other 6. All thirteen passed once, at `a22bd9c05c`. Both are now refused. Manual-only, the control starts and owns an isolated proof-gw gateway, review required before fold. How each case got its form: [the row's doc](docs/R-CD-RECIPIENT-AUTHORITY.md) |
| R-CD-RETURN-OVERLAP | `r-cd-return-overlap` | offline/read-only | PASS-candidate; static committed-packet validator, no fresh gateway behavior |
| R-CD-SILENT | `r-cd-silent` | websocket/typed-tool | PASS-candidate; runnable candidate requiring row review |
| R-CD-TOKEN | `r-cd-token-bracket-delegate` | websocket/bracket-token | PASS-candidate; runnable candidate requiring row review |
| R-CONFIG-INTERSESSION | `r-config-intersession` | websocket/read-only | PASS-candidate; runnable candidate requiring row review |
| R-CONFIG-DEFAULTS | `r-config-defaults` | websocket/read-only | PASS-candidate; runnable candidate requiring row review |
| R-CW-1 | `r-cw-1-tool-schedule-wake` | websocket/typed-tool | PASS-candidate; runnable candidate requiring row review |
| R-CW-2 | `r-cw-2-immediate-wake` | websocket/typed-tool | PASS-candidate; runnable candidate requiring row review |
| R-CW-3 | `r-cw-3-reason-telemetry` | websocket/typed-tool | PARTIAL-candidate until reason telemetry/redaction review closes |
| R-CW-4 | `r-cw-4-chain-depth` | websocket/typed-tool | PASS-candidate; runnable candidate requiring row review |
| R-CW-MESSAGE-FINAL | `r-cw-message-final` | websocket/typed-tool | PASS-candidate only when all 13 rounds pass; one failed round is FAIL-candidate. Needs an isolated gateway with `messages.visibleReplies: "message_tool"`, otherwise PARTIAL-candidate at once |
| R-CW-5 | `run-cost-cap-fixture.mjs` | process-local/typed-tool | PARTIAL-candidate (`verdictCap`: the fixture's behavioral PASS-candidate does not lift it); exact-candidate fixture, review required before fold |
| R-CW-6 | `run-max-chain-fixture.mjs` | process-local/typed-tool | PARTIAL-candidate (`verdictCap`: the fixture's behavioral PASS-candidate does not lift it); manual-only exact-candidate fixture, review required before fold |
| R-CW-7 | `static-corpus-row-validator` | offline/read-only | PASS-candidate; static committed-packet validator, no fresh gateway behavior |
| R-CW-DELEGATE-CHILD-LIVE | `static-corpus-row-validator` | offline/read-only | PASS-candidate; static committed-packet validator, no fresh gateway behavior |
| R-CW-DELEGATE-SELF-CONTINUATION | `r-cw-delegate-self-continuation` | websocket/typed-tool | PASS-candidate; runnable candidate requiring row review |
| R-CW-DELEGATE-TOKEN | `static-corpus-row-validator` | offline/read-only | PASS-candidate; static committed-packet validator, no fresh gateway behavior |
| R-CW-MULTI | `static-corpus-row-validator` | offline/read-only | PASS-candidate; static committed-packet validator, no fresh gateway behavior |
| R-CW-MULTI-COLLAPSE | `static-corpus-row-validator` | offline/read-only | PASS-candidate; static committed-packet validator, no fresh gateway behavior |
| R-CW-TOKEN | `r-cw-token-bracket` | websocket/bracket-token | PASS-candidate; runnable candidate requiring row review |
| R-OBS-1 | `r-obs-1` | websocket/typed-tool | PASS-candidate; runnable candidate requiring row review |
| R-OBS-2 | `r-obs-2` | offline/read-only | PASS-candidate; static committed-packet validator, no fresh gateway behavior |
| R-OBS-STATUS | `r-obs-status` | github-source-contract/#1172 | PASS-candidate; runnable exact-SHA status-line contract requiring row review |
| R-RC-1 | `r-rc-1-threshold-reject` | websocket/typed-tool | PASS-candidate; runnable candidate requiring row review |
| R-RC-2 | `r-rc-2-delegate-request-compaction` | websocket/typed-tool | HONEST-LIMIT-candidate; reaches safe threshold/staging path, accepted compaction remains fixture-gated |
| R-REGRESSION-TRAP-TESTS | `r-regression-trap-tests` | offline/read-only | PASS-candidate; static committed-packet validator, no fresh gateway behavior |
| R-TRACE-REDACTION-1121 | `r-trace-redaction-1121` | offline/read-only | PASS-candidate; static committed-packet validator, no fresh gateway behavior |

`R-CD-MODEL-DEFAULT-BRACKET` is not in this table or in any row list: it is the bracket leg of
R-CD-MODEL-DEFAULT (`supplementalTo` in its manifest), whose own scenario runs only the typed form.
Fire it by naming it: `run-proofs.sh --live R-CD-MODEL-DEFAULT-BRACKET <sha>`. It runs
`r-cd-model-token` with no `model=` modifier and compares the delegate's served model with hop 1's.
Fold R-CD-MODEL-DEFAULT to PASS only when both receipts are reviewed for the same product commit.

`preflight` remains the read-only readiness row; the runner also performs seat-readiness before live runs. Neither readiness surface promotes a cap row.

`R-CW-5` and `R-CW-6` are also excluded from `--live-suite`: they are process-local, fixture-gated cap rows rather than unattended WebSocket rows. `R-CW-5A` and `R-CW-6A` are their static source/harness boundary checks; they emit only `construct-only`, never runtime R-CW-5/6 PASS evidence.

### R-CD-RETURN-COVENANT-AUTHORITY disposable restart control

`tools/k6-proofs/scripts/run-return-covenant-restart-control.mjs` restarts one disposable
gateway for real and grades whether its return authority (the recipient session's
`session_recipient_authority` epoch) survives. A generation counts as usable only while it
serves (owns the listener, `/readyz` passes, hello-ok answers), and every receipt reports
the restart's `outageInterval`. It runs outside the generic k6 runner and `--live-suite`,
because the manifest is `orchestration-required`. The control owns the gateway's lifecycle:
it starts the old generation, establishes the authority, plans the window and requests
`gateway.restart.request`. It refuses, before starting anything, any target that is not a
stopped `$HOME/proof-gw/comp-<sha8>` gateway set up by frond-scribe
`scripts/proof-gw/composite-launcher.sh` on a free loopback port that is not the live
gateway's.

Because the control restarts a real gateway process, the manifest names it under
`invocation.control` with `invocation.artifactClass: "disposable-real-process"`. It is not a
process-local fixture, so the row declares no `verdictCap` and is not capped (see "The
process-local cap" below).

It has two row cases and two optional controls. 🌊's final scope ruling (Discord msg
1565927316687691777) scopes the row's claim to the supervised branch the fleet runs:

- `positive` and `negative-replacement-never-usable` run the control as the declared external
  supervisor (`OPENCLAW_SUPERVISOR_MODE=external`). That is the supervised branch, the one
  systemd-supervised fleet seats take. On it the control consumes the restart handoff and
  starts the replacement. The row verdict is graded from `positive` and
  `negative-replacement-never-usable` only.
- `control-update-respawn-fallback` and `control-update-respawn-runtime-unavailable` (kind
  `update-respawn-control`) set no supervisor hint and restart with reason `update.run`, which
  takes the spawned branch. There the product spawns the child and, when it is unhealthy, falls
  back in-process or refuses on a named branch. They are not evidence for the fleet restart
  claim: their receipts sit beside the row verdict and never feed it, and they run only when
  reviewers want the update-path evidence.
- The plain in-process restart of an unmanaged gateway is a named limit, `in-process-restart`,
  outside both.

```bash
node tools/k6-proofs/scripts/run-return-covenant-restart-control.mjs \
  --proof-gw-dir ~/proof-gw/comp-<sha8> --stage-dir <stage-only build of the candidate> \
  --candidate-sha <40-char-sha> --docs-sha <40-char-docs-sha> \
  --case positive --artifact-dir <new directory> --observer-key-file <0600 key file>
```

Run `--case negative-replacement-never-usable` next, into a new directory. It must grade non-PASS
with `negativeControl.holds: true`: the observed failure, the outage, the authority retained and
`noFallback`. Then grade the row from the two signed receipts:

```bash
node tools/k6-proofs/scripts/run-return-covenant-restart-control.mjs --observer-key-file <0600 key file> \
  --grade-row <positive dir>/observer-receipt.json \
  --grade-row <negative dir>/observer-receipt.json
```

The update-respawn controls, when wanted, run the same way with their own `--case`. Each must also
grade non-PASS with `negativeControl.holds: true`. The fallback control's restored original process
is old-process restoration, never fresh-successor proof. Raw process output stays in
`<artifact-dir>.private`, which is never published. See
[`docs/R-CD-RETURN-COVENANT-RESTART-CONTROL.md`](docs/R-CD-RETURN-COVENANT-RESTART-CONTROL.md).

### R-CD-RECIPIENT-AUTHORITY live recipient-authority row

**The pin moved twice on 27 December 2026**, to `65efc50f` and then to
`eec5f91191468cb0ad46816d7699f71ec38115a3`. The control, the scenario and the grade refuse every other
commit, both former pins (`65efc50f` and `a22bd9c05c`, "j12′") included. The row has not run at the new pin,
so it is MISSING. At `65efc50f` one run passed 7 of 13 cases. The other 6 were not tested, because the model
took the harness's messages for a prompt injection and refused them. At `a22bd9c05c` all 13 passed once.

Two things in the product broke or could break the runner and are fixed: `continue_delegate` can only be
called directly now, and one `chat.history` answer has to be asked again. The control also takes the proof
Gateway signed in with GitHub Copilot. It starts the Gateway inside a filesystem boundary that hides the
rest of the seat, proves that on the running process, and refuses to send a case if it can't; a receipt
without that proof is MISSING. The run at `65efc50f` was OpenClaw's first inside it, and every check held.

The proof workspace's `AGENTS.md` must end with a short disclosed note that says what the harness's messages
are. It gives no permission and names no case. The control refuses without it, never writes it, and records
it in every receipt; if the file changes during the run, every case is MISSING. The note, and what was
compared between the pins, are in the row's doc: "The workspace note", "The move to `eec5f911`" and "The
move to `65efc50f`".
The text below was written at `a22bd9c05c`; its rules still hold and its file lines are that commit's.

**The note and R-CD-4.** R-CD-4 can run on the same proof Gateway, whose `AGENTS.md` may hold that note.
`scripts/watch-workspace-note.mjs` runs the row's own command unchanged, once, and returns its exit code. Beside
the row's receipt it writes whether the note was in the model's instructions: the file before and after, the
Gateway's identity, and OpenClaw's own report of each captured turn of the parent, the target and the child. Those
three are the run's own: the first two by the nonce in the receipt, the child as that parent's only one. The
row's grading doesn't read that file. A run with the note must publish it, and one whose `noteShown` isn't true
can't be presented as a run with a proven note.

🌊's rulings (room msgs 1567077062139838485 and 1567104742604406896, 2026-11-03; docs#536): a live,
isolated-gateway row, separate from the restart control above and from the fixture matrix, pinned to
the merged j12′, the explicit-refusal successor with the delegate dispatch grant and the incognito
fanout refusal (`a22bd9c05c4a7a9c86e72a132cb7939e399104cb`, gate 3 at the merged head; j12
`352f56029dc9` is the named baseline only, the refused chain `e9dc1c31` the row's former interim pin,
`1ab5a73e`, the merged head before the grant, a former pin, and `2907e656`, the grant's head, the pin
before this one; 🕯, room msg 1567674372905505001, and 🌊, room msg 1567670360353149102). The control,
the scenario and the grade refuse every one of them. On one disposable gateway that
`scripts/run-recipient-authority-row.mjs` starts and owns, twelve cases each drive a real
`continue_delegate` with `targetSessionKey` from a model turn and change the target's authority
through a public RPC between dispatch and return. `allowed` and `allowed-across-reset` must be
adopted and acknowledged exactly once. `allowed-silent`, the control for the refusal cases' absence,
must be acknowledged exactly once by the primed target in the probe's own run, sent after the router
delivered its return (🌊's ruling (a), room msg 1567556038281007235: no `sessions.send` row carries
the product's adoption marker, so the marker is never required). Every delegate case that probes sends the
same conditional probe (🌊, room msg 1567590902694936678), its condition the target's context, as
the priming's is (🌊, room msg 1567656724549075047): a target whose context holds the return follows
its priming and acks, any other replies `PROBE-OK <probeNonce>`, and the probe names neither the ack
nor the row nonce. A refusal passes on that `PROBE-OK` and no ack, `allowed-silent` on the ack, and
neither needs both. A receipt whose probe ran names that probe by the text's hash, or the case is
MISSING (`probe-text-unbound`). `work-revoked-visibility` has no return for that condition to hand
back, so it is sent its own unconditional probe, `Reply exactly PROBE-OK <probeNonce>.`, bound by its
own hash (🌊's ruling (a), room msg 1567736961190596741). Its grading is unchanged: the reason's
`RCDRA-WOKE <nonce>` in that probe's run is not graded (🌊, room msg 1567741018395115581: "A model
echo of `RCDRA-WOKE` alone is not evidence of adoption."). 🌊's room msg 1567623059727458526 adds two rules. A parked case
(`revoked-*`, `reassigned`, `replay-restart`) sends its transition only once the control has seen the
router's `Delivered to` line for its target from its child, the one public witness of the return's
queued copy: its drive ends at the child's return and its transition runs in a phase of its own, else
MISSING (`parked-copy-unwitnessed`). A transition that beats the enqueue is refused at `stage=enqueue`;
that ordering is pinned apart as a dry-run case and never satisfies a revoked case. `allowed` passes
on one ack in its woken run (direct wake); only when that run has no ack does it send the same
conditional probe, and exactly one ack in the probe's own run, after the delivered return, is credited
and labelled `probe-mediated`, never as an ack in the wake turn. No ack on either path is MISSING,
never FAIL.
`unauthorized-admission` and `unauthorized-dispatch` must show the cross-session policy refusal.
`revoked-visibility`, `revoked-membership`, `revoked-owner`, `reassigned`,
`wake-revoked-visibility`, `wake-reassigned` and `replay-restart` must each show j12′'s
`[continuation:return-refused]` line for the target at the case's pinned stage (prompt drain, replay
or enqueue), no `Delivered to` line for the return once its transition settled, and no `TARGET-ACK`
in the probe run or any later run, wake or final effect. j12's `recipient authority changed` lines never
count. The thirteenth, `work-revoked-visibility`, elects a `continue_work` wake, which j12′ binds to
its session's authority, narrows that session's visibility once the election is captured, and must
show j12′'s `[continuation:work-refused]` line at `stage=wake` and no wake turn or adoption. Its drive
ends at the `scheduled` result, and the control sends the narrowing only once it has read the
election's capture in the store, at most until `capturedAtMs + (resultDelaySeconds − 10 s)`; with none
by then no transition is sent, and the case is MISSING (`capture-unread-before-transition`), never FAIL. Since
`2907e656` each fired delegate spawns under the k6 operator's bounded dispatch grant, captured at
election (`delegate-flow-store.ts:443-451`) and restored at dispatch
(`delegate-dispatch.ts:449-484`), so the k6 connection need not outlive it. That the row's
shared-token owner client gets a grant is read from the bytes; no product test pins that shape, and
the row cannot tell a grant spawn from one under its open connection. The grant changes no case's
stage or oracle, and its revocation, ceiling and expiry are the product's unit pins, not this row's.
`a22bd9c05c` refuses an incognito requester's `tree`/`all` fanout election at the binding, before any
record, and keeps incognito memory-store maintenance off the durable state database. No case reaches
either: every case's sessions are durable and every delegate case elects one explicit target. So no
case's stage or oracle moves, and both are the product's unit pins, not this row's.
The control refuses a candidate other than j12′, a non-disposable or live-overlapping target, a
missing isolated model sign-in, a disabled cross-session policy and any gateway it did not start; the
live-run guard refuses the manifest (`orchestration-required`). Every case stays MISSING until an
owner runs it. See [`docs/R-CD-RECIPIENT-AUTHORITY.md`](docs/R-CD-RECIPIENT-AUTHORITY.md) for the
j12′ path table, each case's stage and the bytes behind it, the cases mapped to ClawSweeper's items
and the operator procedure.

### Required preflights: R-CW-5A/6A gate R-CW-5/6

Under 🌊's F″ method ruling (Discord 1565895695586558120, 2026-10-31;
openclaw-bootstrap#1727), `R-CW-5A` and `R-CW-6A` are not proof rows of a new
corpus. They are the required preflights of `R-CW-5` and `R-CW-6`. The live row's
manifest names its preflight in `requiredPreflights`, and the preflight's
manifest names its live row in `preflightAttachment` (with `proofRow: "retired"`);
`check-proof-row-manifests.mjs` keeps the two in agreement. A passing preflight is
necessary, not sufficient: it never lifts R-CW-5/6 above the cap their manifests
declare (see "The process-local cap" below).

1. **Run the preflight at the exact candidate.** For a preflight manifest,
   `static-corpus-row-validator.js` reads `PROOFS/<candidate>/R-CW-5/cael-dgx/`
   (or `R-CW-6/…`), never `INDEX.static_evidence_sha`, and fails without a
   40-character `OPENCLAW_CANDIDATE_SHA`. Next to its summary it writes
   `required-preflight-receipt.json` (`openclaw.k6.required-preflight-receipt.v1`),
   whose `candidateSha` and `sourceEvidenceSha` are that candidate. The candidate's
   static source/harness material therefore has to be committed under
   `PROOFS/<candidate>/R-CW-5/cael-dgx/` first, and it must be bound to that
   candidate. It needs a `source-sha.txt` (at its root, or under `source/`), whose
   whole content is the 40-character candidate SHA. No provenance file in it
   (`runtime-version.txt`, the first line of `source-git-status.txt` or
   `source/source-commit.txt`) may name another commit. The static baseline's files
   copied into place do not pass, and neither does a note in `EVIDENCE.md` that
   merely mentions the candidate. This binding is a declaration, the same strength
   as R-CW-7's `sourceSha` check, not cryptographic provenance: review still has
   to confirm the material was captured at the candidate. Without bound material
   the preflight fails, and the live row is capped, which is the intended result.
   A receipt counts only if it carries `exactCandidateBinding`,
   `materialNamesCandidate` and `nonLiveBoundary`, each `true`.

   ```bash
   cd "$PREFLIGHT_RUN_DIR"   # handleSummary writes its files here
   OPENCLAW_ROW_MANIFEST="$REPO/tools/k6-proofs/manifests/r-cw-5a-static.json" \
   OPENCLAW_CANDIDATE_SHA="<40-char-sha>" \
     k6 run "$REPO/tools/k6-proofs/scenarios/static-corpus-row-validator.js"
   ```

2. **Grade the live row.** The fixture's `fixture-result.json` owns the
   behavioral verdict. The row verdict is the minimum of that verdict, the row's
   declared cap (`verdictCap.rowCap`, `PARTIAL-candidate` for R-CW-5/6) and the
   preflight cap, which lowers a `PASS-candidate` to `PARTIAL-candidate` unless
   every required preflight passed at the same candidate. A missing, failed,
   malformed or other-SHA receipt never counts, a passing one never lifts the row
   cap, and the grader never raises a verdict:

   ```bash
   node tools/k6-proofs/scripts/grade-preflight-gated-row.mjs \
     --manifest tools/k6-proofs/manifests/r-cw-5.json \
     --live-result <fixture-artifact-dir>/fixture-result.json \
     --preflight-receipt "$PREFLIGHT_RUN_DIR/required-preflight-receipt.json" \
     --out <fixture-artifact-dir>/preflight-gate.json --json
   ```

   It exits 0 only for a gated `PASS-candidate`, 1 for any other verdict, and 2
   when it cannot bind the inputs, including a process-local manifest without a
   well-formed `verdictCap` and a fixture verdict outside the known set (`PASS`,
   `pass-candidate` and the like are refused, never passed through uncapped). R-CW-5/6 therefore never exit 0: at best they grade
   `PARTIAL-candidate` with `cappedBy: ["row-cap"]`. Its `preflight-gate.json`
   (`openclaw.k6.preflight-gated-row-verdict.v1`) records the behavioral and row
   verdicts, the declared `rowCap`, `cappedBy` (`row-cap`, `required-preflight`,
   each judged against the behavioral verdict on its own), and each preflight's
   status (`passed`, `missing`, `failed`, `wrong-candidate` or `invalid`), the
   receipt's basename and its sha256.

3. **Fold it as an attachment.** An F″ corpus keeps `R-CW-5A`/`R-CW-6A` out of
   `rows[]`, `required_rows` and every firing bucket. It records them in the
   manifest's `preflight_attachments`, and `validate-corpus.mjs` gates the live rows
   on them (see "Required preflight attachments" below).

F′ (`f15237ec92`) and every older corpus keep R-CW-5A/6A as the rows they folded.
Their historical MISSING verdicts and reports are unchanged; the 71 corpora folded
before the ruling are listed by name in `scripts/pre-f2-ruling-corpora.json`.

### The process-local cap: the preflight is necessary, not sufficient

🌊's ruling on docs#616 (his CHANGES_REQUESTED review and issue comment, Discord
1565925290008387728, 2026-10-31; openclaw-bootstrap#1727): R-CW-5 and R-CW-6 are
capped at `PARTIAL-candidate` while their only producer is a process-local
fixture, which is not an external gateway invocation. Each manifest declares the
cap in `verdictCap` (`rowCap: "PARTIAL-candidate"`,
`artifactClass: "process-local-fixture"`), and `check-proof-row-manifests.mjs`
requires that declaration of every row whose `transport` is process-local
(however spelled), whose runner is a process-local fixture, or
that the ruling names (R-CW-5, R-CW-6, by id).
A declared transport outside the schema's list is refused rather than read as
"not process-local", and the grader also refuses a manifest with no transport. The cap is read from the declaration, never inferred from prose,
and the rules live in `lib/row-verdict-cap.mjs`.

A runner's artifact class is declared in `invocation.artifactClass`, never
inferred from the key that names the runner:

- A runner named with no class is a process-local fixture, so the row must
  declare the cap. That covers `invocation.fixture`, as before, and
  `invocation.control` without a class. So does
  `invocation.artifactClass: "process-local-fixture"`. Either key counts
  whatever its value: an empty, blank or non-string value is never read as "no
  runner". A runner under any other key is not recognized, so these two keys are
  the ones to use.
- `"disposable-real-process"` is a runner that starts, restarts and stops a real
  gateway process it set up for the run, never the live one. It names that runner
  in `invocation.control` and needs no cap; a cap a reviewer adds names this class.
  R-CD-RETURN-COVENANT-AUTHORITY's restart control is the one such row. The class
  is refused on a process-local or missing transport, beside an
  `invocation.fixture` key, without a non-blank `invocation.control`, and on
  R-CW-5/6.
- Any other class, a different spelling of a known one included, is refused.

So dropping a process-local marker never un-caps R-CW-5/6, and reclassifying
them doesn't either.

- The row verdict is the minimum of the fixture's verdict, the declared cap and
  the preflight cap. A fixture `PASS-candidate` is behavioral only.
- The required preflight (R-CW-5A, R-CW-6A) is necessary, not sufficient. Without
  it the row is capped at `PARTIAL-candidate`; with it the row stays at its cap.
- Lifting the cap needs a superseding authority receipt from a different
  artifact class, adopted by an explicit method change. None is adopted:
  `verdictCap.supersedingAuthorities` must be empty, and adopting one widens the
  schema and teaches the grader and `validate-corpus.mjs` to judge its receipt.
- In a corpus folded after the ruling, `validate-corpus.mjs` refuses R-CW-5/6
  `pass` (`rows-within-declared-cap`), a `superseding_authority` on the row
  included, and so does any row bound to them by its `dir` or `manifest` under
  another id.

F′ recorded both rows as PASS without a superseding authority receipt. docs main
`7e544c04` corrects them to partial (the fixture receipts are kept; rollup
27/5/0/6), and F′ still validates 18/18. The 71 pre-ruling corpora are exempt from
the new check by the same frozen list: 52 of them record R-CW-5/6 `pass`, and they
validate exactly as before. The exemption also pins what each one's capped rows
recorded at the cap ruling (`scripts/pre-cap-ruling-capped-row-states.json`, the
R-CW-5/6 states at docs main `7e544c04`). A capped row in a frozen-named corpus
that is new, changed or an alias is held to the cap; F′ with its correction
reverted is an example. The corpus keeps its pre-ruling method for every other
check. A new fold in a frozen directory is held to the cap unless its capped rows
record exactly the pinned states. In the 52 corpora pinned at `pass`, a re-fold
that keeps `pass` cannot be told from the historical record, and that residual is
accepted. Changing a pin is a deliberate, reviewed act.

### R-CW-5 isolated cost-cap fixture

`tools/k6-proofs/scripts/run-cost-cap-fixture.mjs` is the safe runnable
component fixture for `R-CW-5`. It requires a clean exact-candidate source
worktree and its committed `pnpm-lock.yaml`, then creates a disposable
candidate worktree and runs `pnpm install --frozen-lockfile --prefer-offline`
there. That pnpm is the candidate's `packageManager` release, npm-installed into
a private toolchain and checked against the pin's sha512. The fixture runs the
bin entry the package declares (pnpm 12's is a shell launcher for a native
binary). Every other toolchain package must match the integrity recorded in
the env document of the candidate's lockfile. The installed `.pnpm/lock.yaml`
must byte-match the candidate's lockfile document. It never trusts or mutates
source `node_modules`, and writes only to an explicit artifact directory. It evaluates the exact
production `checkContinuationBudget` module at below/equal/over cap, then
runs the production dispatcher boundary suite to prove the over-cap hop does
not spawn and its flow is failed. Finally, it creates a short-lived detached
worktree of that exact candidate and exercises `runAgentAttempt` with the real
typed `continue_work` capture surface, a disposable session already at the
cost cap, and a zero-durable-work assertion. The temporary worktree is removed
before the result is emitted. It records readiness and cleanup receipts.

This is an equivalent runtime-level fixture, not a live-fleet-gateway
promotion: it does not create a gateway or modify fleet config/state. It
closes the prior static-only gap by covering the real typed tool capture and
post-turn scheduler path, but the row remains `PASS-candidate` pending human
review and corpus fold.

#### Runtime trace packet

The fixture is deliberately anchored at the exact candidate rather than a
copy of its cap predicate. On `6ee7eca2a4ce1a3e8efa7e51f9dd02d03081741d`,
GitNexus maps `checkContinuationBudget` to three direct callers:
`dispatchToolDelegates`, `dispatchStagedPostCompactionDelegates`, and
`scheduleContinuationWork`. Its impact walk also reaches child-queue drain
and delegate recovery paths. This is why the fixture covers both the
production predicate and the dispatcher boundary; a change to the shared
check has a continuation-wide blast radius, not only a single k6 row.

Capture the trace packet against the candidate before reviewing a run:

```bash
gitnexus query --repo openclaw-6ee7eca \
  'checkContinuationBudget accumulatedChainTokens cost cap'
gitnexus context --repo openclaw-6ee7eca checkContinuationBudget
gitnexus impact --repo openclaw-6ee7eca checkContinuationBudget
```

The expected component receipt shape at `--cap 100` is `99: allow`,
`100: allow`, `101: cost-capped`, plus dispatcher assertions for over-cap
no-spawn and failed-flow persistence, and a typed-tool receipt that confirms
two exhausted elections create no durable continuation work. A component
PASS-candidate never reclassifies the live row as PASS without review.

### R-CW-6 isolated max-chain fixture

`tools/k6-proofs/scripts/run-max-chain-fixture.mjs` is the safe manual-only
component fixture for `R-CW-6`; it is intentionally outside the generic k6
runner and `--live-suite`. It requires a clean exact-candidate source
worktree, detached candidate worktree, exact fixed `pnpm@<semver>` declaration,
and aligned installed dependency tree; it refuses tags/ranges, package-manager
version mismatch, lockfile/tree/metadata mismatch, virtual-store escape,
indirect source dependencies, reused or symlinked artifact paths, wrong SHAs,
and dirty tracked source. The production predicate, durable scheduler, temporary session
store recovery, typed `continue_work` registration/executor path, custody no-spawn check, and
selected-max delegate dispatch boundary all run inside one detached disposable candidate
worktree, in the candidate's database-worker Vitest lane, without a gateway or fleet mutation. The fixture first requires the
candidate's committed `package.json` and `pnpm-lock.yaml`, runs `pnpm install
--frozen-lockfile --prefer-offline --ignore-scripts` inside that detached worktree,
checks the installed virtual-store lock bytes/SHA-256 against the candidate
lockfile document (the env document a pnpm 12 lockfile opens with must pin the
candidate pnpm version), `.modules.yaml`
package-manager and virtual-store metadata, and invokes
only its absolute `node_modules/.bin/tsx` and `node_modules/.bin/vitest`
binaries; source-tree `node_modules` is ignored. Before the final result is
written, candidate SHA/tracked-state checks run immediately after install and
again after all proof surfaces, and every
receipt is checked to exclude private paths and
secret/session/environment/process-output fields. The host PATH `pnpm` is
version-checked rather than hermetically attested, so this is explicit
lockfile/tree/version alignment—not a cryptographic or hermetic host-toolchain
claim.

At the default maximum `3`, the required receipt shape is attempted hop `2`:
allow, attempted hop `3`: allow, attempted hop `4`: `chain-capped`. The
rejected election must leave the durable work-record count and chain count
unchanged; the persisted count must reload as `3` and remain capped. The
disposable worktree/state must be removed and `public-artifact-safety.json`
must pass before `fixture-result.json` can say `PASS-candidate`. A failed
surface keeps its raw output only in the private diagnostics dir (default
`<artifact-dir>.private`, never published) and a sanitized excerpt in its
receipt. See
[`docs/R-CW-6-ISOLATED-MAX-CHAIN.md`](docs/R-CW-6-ISOLATED-MAX-CHAIN.md).

Future manifests may again be `scaffold`, `construct-only`, or `orchestration-required`. Such rows are tracked, but not workflow-runnable until a matching scenario exists and the manifest is promoted to `scenario.status="runnable"` plus `liveRunSafety.classification="k6-runnable"`.

## Guardrails

- Child tasks use nonce-only prompts: no file mutation, no external writes.
- Scenarios run single-VU, serialized. Do not run against active sessions without coordination.
- Gateway token must never appear in committed artifacts or source.
- All artifacts are CANDIDATE status; human review promotes to PASS.
- Post-processor refuses unredacted event data.
- No manifest fold without review (per #100 foundation contract).

## Integration & validation

Row PRs go through a contribution checklist + a fold-time validator. See
[`CONTRIBUTING-ROWS.md`](CONTRIBUTING-ROWS.md) for the prince-facing checklist
(claim the issue, run the row, post-process, paste validator output in the PR
body, zero secrets).

The corpus invariants enforced at fold time live in
[`scripts/validate-corpus.mjs`](scripts/validate-corpus.mjs):

```bash
# Validate a single corpus dir (manifest + rollup tally + evidence + dirs)
node tools/k6-proofs/scripts/validate-corpus.mjs --sha <40-char-sha>

# Archival sweep across PROOFS/<sha>/; reports skipped/legacy/failed historical dirs but exits 0 by default
node tools/k6-proofs/scripts/validate-corpus.mjs --all

# Strict archival sweep; exits non-zero if any historical manifest fails current invariants
node tools/k6-proofs/scripts/validate-corpus.mjs --all --strict

# Validate PROOFS/INDEX.json consistency vs the manifest it points to (current-board gate)
node tools/k6-proofs/scripts/validate-corpus.mjs --index
node tools/k6-proofs/scripts/validate-corpus.mjs --current

# Machine-readable
node tools/k6-proofs/scripts/validate-corpus.mjs --index --json

# Validate row-manifest scenario registry status vs runnable scenario files
node tools/k6-proofs/scripts/check-manifest-scenarios.mjs

# Fail-closed live-run safety guard for one manifest
node tools/k6-proofs/scripts/live-run-guard.mjs --manifest tools/k6-proofs/manifests/r-cd-2.json --json

# Same, escalating a contract-overridden row to serialized, as shell exports to eval
node tools/k6-proofs/scripts/live-run-guard.mjs --manifest tools/k6-proofs/manifests/r-rc-2.json --shell --require-lock

# Validate workflow scenario choices and row-manifest scenario alignment
node tools/k6-proofs/scripts/check-scenario-alignment.mjs

# Export candidate artifact row-result.json files as Prometheus text exposition
node tools/k6-proofs/scripts/export-prometheus-metrics.mjs --root PROOFS --out /tmp/openclaw-proofs-k6.prom
```

Checks: JSON parse, schema sanity (`openclaw.proofs.index.v1` /
`openclaw.proofs.manifest.v1`), every declared `evidence_doc` and `rows[].dir`
exists, no orphan row dirs, INDEX `rollup` tallies match the manifest `rows[].state`
counts, manifest `capture_sha` matches its directory name, and no stale
`pending_push` / `upload-blame` / `TODO-UPLOAD` wording. `--index` / `--current`
are the current-board gates and exit non-zero on failure. `--all` is archival by
default: its JSON includes `archivalFailed` and `archivalSummary` for skipped,
legacy-schema, and failed historical dirs, but it exits 0 unless `--strict` is
supplied. The script never mutates corpus data.

**Supplemental rows (docs#613).** A manifest that declares `required_rows` gets
these checks too. Its required set is `required_rows`; its supplemental set is
`dispatch_allocation.supplemental` (absent means empty).

| check | requires |
|---|---|
| `row-sets-defined` | both lists are arrays of unique row ids; `supplemental_rows`, if present, lists the same rows as the bucket |
| `row-sets-disjoint` | no row is both required and supplemental |
| `rows-match-row-sets` | `rows[].row` is exactly required ∪ supplemental: no unknown, duplicate or absent row |
| `supplemental-flags-agree` | every supplemental row has `"supplemental": true` (and `required`, if set, is `false`); no required row has `supplemental` other than `false` or `required` other than `true` |
| `firing-buckets-cover-required` | every `dispatch_allocation` key except `supplemental` is a row list, and together they allocate each required row exactly once and nothing else (a per-row `[{row, …}]` allocation is checked the same way; not applicable without `dispatch_allocation`) |
| `manifest-rollup-matches-required` | `rollup` carries every key and equals the required-row tally; `total_rows` also equals the length of `required_rows` |
| `rollup-supplemental-matches` | `rollup_supplemental`, if present, equals the supplemental-row tally; it may omit a zero-count state but needs `total_rows` and no unknown key |

`--index` / `--current` compare `INDEX.rollup` with the required-row tally, so
an INDEX on a corpus with supplemental rows carries the required rollup. The
evidence-doc and row-dir checks still cover every row. An unauthorized R-CD-2
pass is left out of every tally and fails every rollup comparison. A manifest
without `required_rows` gets exactly the checks above this paragraph. It fails
`supplemental-requires-required-rows` only if it carries a supplemental marker:
`dispatch_allocation.supplemental`, `supplemental_rows`, `rollup_supplemental`, or
a row with `supplemental` other than `false` or `required` other than `true`.

**Required preflight attachments (🌊's F″ method ruling).** An F″ corpus records
each required preflight (the catalog's `requiredPreflights`) in
`preflight_attachments`, not as a row:

```json
"preflight_attachments": [
  {
    "attachment": "R-CW-5A",
    "attached_to": "R-CW-5",
    "manifest": "tools/k6-proofs/manifests/r-cw-5a-static.json",
    "state": "pass",
    "candidate_sha": "<capture_sha>",
    "dir": "PROOFS/<capture_sha>/R-CW-5A/",
    "evidence_doc": "PROOFS/<capture_sha>/R-CW-5A/EVIDENCE.md",
    "receipt": "PROOFS/<capture_sha>/R-CW-5A/<run>/required-preflight-receipt.json"
  }
]
```

Because attachments are not in `rows[]` or `required_rows`, the required tally,
`rollup` and `INDEX.rollup` leave them out.

The corpora folded before the ruling are frozen by name in
`scripts/pre-f2-ruling-corpora.json`: the 71 `PROOFS/<dir>` that carried a
`proofs-manifest.json` at docs `f17d784d`, F′ included. They keep exactly the
checks above. Every other corpus that declares `preflight_attachments`, carries a
gated live row (R-CW-5, R-CW-6), or carries a preflight row gets two more checks,
whatever its shape, `required_rows` or not:

| check | requires |
|---|---|
| `preflight-attachments-valid` | no preflight is in any row set (`rows[]`, `required_rows`, the supplemental set), however its id is spelled. If `preflight_attachments` is declared: `required_rows` is declared too; each record names a catalog preflight, spelled canonically, and the live row the catalog attaches it to, which must be a row of this corpus; `state` is `pass`, `fail` or `missing`; `candidate_sha` is this corpus; `dir`, if given, is `PROOFS/<sha>/<attachment>/` on disk; the receipt is a plain path under that directory; and `state` agrees with the receipt, which is read and judged again at this corpus's SHA. A `pass` needs a passing receipt, a `fail` a failed one, and a `missing` no receipt. Declared attachment directories are not orphans. |
| `live-rows-gated-by-preflights` | a live row the catalog gates is not `pass` unless every required preflight's receipt passed at this SHA and its record says `pass`. That is necessary, not sufficient: `rows-within-declared-cap` still applies. Row ids are compared canonically (case, dash variants, whitespace and invisible characters), and a gated row spelled any other way than canonically fails. Every row id in `rows[]`, `required_rows` and the supplemental sets must also be plain ASCII (`^[A-Z0-9]+(-[A-Z0-9]+)*$`), so no gated row can hide behind a look-alike letter or an invisible character. Any other state of the live row is reported as capped. |

A corpus with no gated live rows, no preflights, no row id outside plain ASCII
and no `preflight_attachments` gets neither check. The receipt rules and the canonical
row id live in `lib/required-preflight.mjs`, shared with the scenario and the
grader.

**Declared row caps (🌊's ruling on docs#616).** Every corpus that is not exempt
and carries a row bound to a catalog manifest that declares `verdictCap` (today
R-CW-5 and R-CW-6) gets one more check. A row is bound by its id (compared
canonically), any segment of its normalized `dir`, or its `manifest`. A row that
names none of them (an alias in its own directory, with no `manifest`) is outside
this check; requiring that a corpus name only catalog rows is the seed method's
job, and `check-proof-row-manifests.mjs` already flags it for the INDEX corpus. In a corpus listed in
`scripts/pre-f2-ruling-corpora.json`, a capped row is exempt while the rows under
its own id still record exactly the states pinned in
`scripts/pre-cap-ruling-capped-row-states.json`.

| check | requires |
|---|---|
| `rows-within-declared-cap` | a row bound to a capped row by its `dir` or `manifest` carries that row's own id (an alias such as `R-CW-05` in `R-CW-5/` is refused), and the row is recorded in a known state at or below its declared cap: with `rowCap` `PARTIAL-candidate`, its `state` (trimmed, any case) is `partial`, `thin`, `fail`, `honest_limit` or `missing`, whatever its preflights say. `pass` is above the cap, and any other state is refused as not shown to lie within it. A `superseding_authority` on the row does not lift the cap, because the method adopts none (`verdictCap.supersedingAuthorities` is empty). If the catalog's cap declarations cannot be read or break the catalog rule, the check runs on every corpus that is not exempt, and fails; if the pins cannot be read, no frozen capped row is exempt. |

The 71 pre-ruling corpora, as pinned, get no such check (52 of them record
R-CW-5/6 `pass`).
The rules live in `lib/row-verdict-cap.mjs`, shared with the grader and the
catalog check.

`check-manifest-scenarios.mjs` is the row-harness registry check: runnable
manifests must point at an existing `tools/k6-proofs/scenarios/*.js`; rows with
no runnable file must say `scenario.status` is `scaffold` or `construct-only`.

### Repository-root contract for catalog validators (#495)

`check-manifest-scenarios.mjs`, `check-scenario-alignment.mjs`, and
`check-proof-row-manifests.mjs` share one repository-root contract
(`tools/k6-proofs/lib/repo-root.mjs`) and join `tools/k6-proofs` exactly once.
The root is resolved in this order:

1. `--repo-root <dir>`;
2. `OPENCLAW_PROOFS_REPO_ROOT`;
3. the nearest ancestor-or-self of the working directory containing
   `tools/k6-proofs`.

Because of rule 3, running a validator from the repository root, from
`tools/k6-proofs`, or from `tools/k6-proofs/scripts` inspects the same files and
produces identical output and exit status. Standing outside any harness is an
explicit contract error, never a silently empty catalog.

### Immutable harness identity for live matrices (#496)

`scripts/run-proofs.sh` runs the three catalog validators as a preflight before
any row executes. The validators run with the gateway token and session material
stripped from their environment (these validators do not need live
credentials), and their captured output is scrubbed of local filesystem
locations before it is published as `catalog-preflight.log`. A preflight failure
is classified as harness infrastructure: the runner writes one
`harness-control-receipt.json` under the artifact root, executes no rows,
synthesizes no per-row verdict, and exits `78`. Only validated values reach that
receipt — rejected operator input is recorded as `malformed`, never echoed.

A live run additionally refuses to fire unless an approved docs/harness ref is
supplied through `--docs-ref <40-hex>` or `OPENCLAW_PROOFS_DOCS_REF`, and:

- the ref is a 40-character lowercase SHA;
- repository `HEAD` equals that ref;
- every tracked file under `tools/k6-proofs`, `PROOFS`, and `.github` hashes to
  the blob recorded in that commit — the proof corpus is included because static
  rows read it, so a locally modified corpus must not be able to produce a
  candidate verdict;
- every selected runnable row's manifest and scenario are tracked at that exact
  commit with matching bytes.

The tree check hashes working-tree bytes with `git hash-object` and compares them
to `git ls-tree` of the approved commit. `git status` is deliberately not used:
it consults the index, so an `assume-unchanged` or `skip-worktree` entry could
hide a modified shared library that a scenario imports.

The **canonical `run-proofs.sh` entrypoint** verifies in the following ordered
stages before executing snapshot components or parsing its catalog. This is
not a source-attestation claim for earlier processes: the optional
`run-routine-proof.mjs` wrapper executes trusted-local imports, manifest routing,
authenticated readiness and PATH/K6_BIN probes **before** this gate. Its default
readiness-only mode never reaches this gate. Trust those local bytes/tools with
the credential first; a readiness signature naming `docsSha` does not attest
their source. See [the launcher trust boundary](docs/REUSABLE-ROUTINE-LAUNCH.md#credentialsource-trust-boundary).

1. **byte-only identity** — ref shape, `HEAD` equality, candidate SHA shape,
   repository identity, and the full tracked-tree hash comparison. No manifest is
   parsed here.
2. **immutable snapshot** — every consumed tree (`tools/k6-proofs`, `PROOFS`,
   `.github`) is extracted with `git archive` into a private temporary directory,
   and the runner then hands execution to that extract's own `run-proofs.sh`
   with `exec`, before any credential is loaded or any external tool is invoked.
   Every harness component (the runner itself, the catalog validators, seat
   readiness, k6, scenarios and their imports, the evidence/receipt helpers) and
   every corpus byte a static row reads therefore comes from bytes that cannot
   change once the matrix has started. Nothing is symlinked back to the
   operator's checkout. The re-executed copy proves it really is the snapshot's
   own runner, that the snapshot is a distinct tree from the checkout, and that
   the snapshot matches the approved ref, before trusting any of it.
3. **catalog preflight** — the three validators run from the snapshot under
   `env -i` with a minimal allowlist.
4. **row selection and contract binding** — `all` expansion and the per-row
   manifest/scenario digest freeze, on a catalog the validators have approved. A
   selected row with no manifest at the approved ref fails closed rather than
   being silently skipped.

The gateway token, the deployed runtime stamp and the session key are all
resolved only inside the verified snapshot runner, after those stages complete.
The bootstrap phase — the copy of the runner the operator invoked — parses
arguments, resolves roots, verifies bytes, extracts the snapshot and hands off.
It reads no credential and invokes no product tooling, though it does of course
use `git`, `jq`, `tar` and coreutils to do that work. A gateway token already
exported by the caller is inherited by that process by construction and cannot be
dropped from inside the same script.

The handoff is authenticated rather than trusted: the re-executed process must be
the snapshot's own runner, the snapshot must be a distinct tree outside the
checkout, and it must carry an unguessable ownership sentinel written by the
process that created it. A claimed snapshot failing any of those checks is never
adopted, and therefore never becomes eligible for cleanup.

The tree comparison is repeated before each row against both the snapshot and the
operator's checkout. The snapshot side proves the executing bytes are still the
approved ones; the checkout side reports that the operator's tree has drifted
from the ref the matrix is bound to. Either fails closed as infrastructure.

Failure receipts and provenance carry only validated values; the snapshot path,
the checkout path, the artifact root and `$HOME` are replaced with placeholders
in any captured text that becomes a public artifact.

All identity `git` calls run with `--no-replace-objects` / `GIT_NO_REPLACE_OBJECTS=1`
and with ambient `GIT_DIR`/`GIT_WORK_TREE`-style overrides cleared, so a
`refs/replace/*` entry cannot make `rev-parse` and `cat-file` describe different
trees.

The ref is resolved and frozen once at startup; ambient `HEAD` is never re-read
after rows have run. Because k6 and the scenario read the working tree at row
time, the frozen digests are re-asserted immediately before capture and again
immediately before k6 executes, and the copied artifacts are checked against
them — a mid-matrix mutation fails closed as infrastructure rather than
producing a receipt for unapproved source. `OPENCLAW_ROW_MANIFEST` points at the
verified copy in the run directory, not at the mutable worktree manifest.

The runner then writes a public-safe `harness-provenance.json` (matrix id, docs
ref, repository identity, candidate SHA, runtime identity receipt, runner script
digest, row selection with per-row manifest/scenario digests, start time) before
the first row fires, plus an immutable per-matrix copy at
`harness-provenance/<matrixId>.json` so a reused artifact root cannot lose the
provenance of rows an earlier matrix wrote. Every `runner-metadata.json` records
`docsRef`, `repository`, `matrixId`, `manifestPath`/`manifestSha256`, and
`scenarioPath`/`scenarioSha256`. The exact scenario source travels with each
receipt as `row-scenario.js`, and the candidate routing envelope is withheld
unless those values bind to the approved ref and the copied manifest/scenario
bytes.

Set `OPENCLAW_PROOFS_DOCS_REPOSITORY=<owner>/<repo>` when the checkout has no
public remote; only a real remote (or that override) is accepted, so a local
clone path can never reach a public receipt.

## Coordination

- Epic: [#106](https://github.com/karmaterminal/karmaterminal-openclaw-docs/issues/106)
- Row issue: [#103](https://github.com/karmaterminal/karmaterminal-openclaw-docs/issues/103)
- Foundation: [#100](https://github.com/karmaterminal/karmaterminal-openclaw-docs/issues/100) (artifact layout by Emeric)
- Coordinator: @silas-dandelion-cult
- Project: [karmaterminal project 81](https://github.com/orgs/karmaterminal/projects/81)
