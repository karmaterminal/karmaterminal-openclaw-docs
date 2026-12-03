# k6 proof readiness for composite `abd870c50122a64683c2ed2924db77a3bb0bd600`

**Read-only plan, 2026-12-03.** Nothing here was dispatched, deployed or restarted. Lane
`codeagent/k6-readiness-abd870c5` (docs repo), dispatched by 🌿 frond-scribe. The seats were read
over ssh for build artifacts and named config keys only; no config file or credential was printed.

The composite is not deployed. The fleet runs `f9fcd3a5` (cael, elliott), `ab5a30ea` (ronan, rune)
and `41dbb17d` (emeric, silas). The plan below is what fires the moment one seat's
`dist/build-info.json` reads `abd870c5…`.

## 0. Named-ref contract

| category | ref | full SHA | equality |
| --- | --- | --- | --- |
| product / base | `karmaterminal/openclaw` `codeagent/cont-composite` = `ronan/cont-composite-refusal-20261202` (composite, **not deployed**) | `abd870c50122a64683c2ed2924db77a3bb0bd600` | local `source/openclaw` after `git fetch origin` = origin; both branches point at it |
| product: pure continuation head inside the composite | `karmaterminal/openclaw` `codeagent/cont-v9` | `56ecbf6e438b4d537e0bd3e8ce3000b736e0c127` | ancestor of the composite (first-parent) |
| product: last live-fired corpus SHA (F′) | `f15237ec921879d918482cdf372b0718d4c1aab9` | same | ancestor of the composite |
| product: newest corpus SHA (j12′ packet) | `codeagent/j12prime-candidate` | `a22bd9c05c4a7a9c86e72a132cb7939e399104cb` | ancestor of the composite |
| product: fleet runtimes | `f9fcd3a5dd9c1c0eb6ad55c5b8e09fe62b0de306`, `ab5a30ea79b776f149e24b1fccab9e79b0a5d299`, `41dbb17d266d1a393c282d9b580fad378de9579d` | same | all three ancestors of the composite |
| this lane's safe branch | `karmaterminal-openclaw-docs` `codeagent/k6-readiness-abd870c5` | `92ba48fc3192d035ebc189dee231a00720869e55` at publication (= docs `main`) | local = tracking = server, pushed unchanged before any evidence |
| docs / proof ref | `karmaterminal-openclaw-docs` `main` | `92ba48fc3192d035ebc189dee231a00720869e55` | local = `origin/main` = server |
| CI / workflow ref | N/A for this lane (no dispatch). The fire plan names `.github/workflows/project81-k6-proof.yml` at docs `main` `92ba48fc…`, last changed `2109668d` (2026-11-19, `token_budget`) | | |
| presentation ref | N/A (workorder). For the record: the protected ref `codeagent/85651-upstream-1ba243c8-gates` = `a329243bd1aa4e8677517a5eaf4a67aa30ca8647` (2026-11-22) is **not** an ancestor of the composite or of `cont-v9` (merge-base `5a3e6b1cb09b`) | | |

GitNexus: no `karmaterminal/GitNexus` index exists at `abd870c5`. `gnx pick abd870c5… -- src/auto-reply/continuation`
(run in `source/openclaw`) reports every openclaw index STALE; the nearest is `openclaw-absorb51ff-4b9f10dd`
(indexed 2026-11-17, ref+5191 commits, 29 continuation-scope files changed). Per the skill's fallback the
ownership walk below is the byte diff from `git` at the exact SHAs, and that limitation is recorded here.
Building an index at the composite is the first prerequisite of any lane that will *repair* a row.

## 1. Current corpus state

### 1.1 Which corpus is "newest"

| | corpus | docs commit | rollup |
| --- | --- | --- | --- |
| newest on disk | `PROOFS/a22bd9c05c4a7a9c86e72a132cb7939e399104cb/` (j12′ preserved exact-head packet, added 2026-11-05 `03d44d45`, last `8be9f281`) | seed main `7ca06bdb`; RRA row docs `6e1da8eb` (then off main; landed via docs PR #620, merged 2026-11-28) | 37 rows: **0 pass, 1 partial, 0 fail, 36 missing**. `PRESERVED_PACKET_NOT_TERMINAL`; `acceptance_complete:false`; `exact_product_fleet_runtime:false`; `INDEX.json` does not point here |
| last live-fired corpus (F′) | `PROOFS/f15237ec921879d918482cdf372b0718d4c1aab9/` (added 2026-10-29 `215235ed`, corrections through 2026-10-31 `7e544c04`) | `215235ed` | 38 rows: 27 pass, 5 partial, 0 fail, 6 missing. Fired on emeric's isolated gateway `comp-f15237ec` (stage-only deploy run 40984410162); live fleet untouched |
| `PROOFS/INDEX.json` | `current_sha` `e821503d…` (2026-09-21), `corpus_path` `139e3657…`, entrypoints `7cb9d71f…` | | **stale on three counts**; its rollup is `not_fired_at_this_sha: 38`. Repointing it is part of publishing the next corpus, not of this lane |
| unpublished live run | docs run **44245772142** on emeric, 2026-11-18, candidate `ab5a30ea…`, docs `fe8e3c21…` | | never folded into a `PROOFS/<sha>/`; survives as test fixtures (`run-44245772142-trace-debt.json`) and the 11-18 harness fixes (docs #625 #626 #627, #630). 10 PARTIALs were the Tool Search result envelope (H1, fixed #630); 7 trace-debt rows were never Tempo misses |

So the newest corpus has **36 non-PASS rows, all `missing`** (seeded, never fired at `a22bd9c05c`) plus one
`partial` held by ruling. The useful triage baseline is therefore F′, the last corpus with real fire,
read together with the F′ sentinel-echo audit and the 11-18 fixes.

### 1.2 Every non-PASS row of the newest corpus, with its last same-row PASS

History extracted with the skill's `row-history` command over all 68 corpora
(`/tmp/k6-readiness-abd870c5.PWQpWi/hist-<ROW>.tsv`). "Last fresh PASS" means a fire at that SHA; "carried"
means the F′ manifest marks `carried: true` from `1cc8f4e3` (cael-dgx, 2026-07-05). Dates are the docs commit
that added the corpus. The F′ audit column is `audit_status.status` from the F′ manifest
(`tools/k6-proofs/AUDIT-sentinel-echo-20261030.md`).

| row | a22b | F′ state | last fresh same-row PASS | F′ audit | class now |
| --- | --- | --- | --- | --- | --- |
| R-CD-1 | missing | pass | F′ `f15237ec` 2026-10-29, run `20261030T012952Z-r-cd-1-44aa4c89`, docs `215235ed` | unverified-echo-vulnerable | refire |
| R-CD-2 | missing | partial (PASS-candidate, authoritative receipt; held PARTIAL by 🌊 ruling (a): HMAC key is the proof-gateway token) | last *pass* state `6ee7eca2` 2026-07-17, bootstrap run 29573369445, seat cael, docs `246c447a`; F′ `20261030T013026Z-r-cd-2-44aa4c89` is a keyed PASS-candidate | – | refire; stays PARTIAL under ruling (a) until the seat-attestation method (b) |
| R-CD-3 | missing | **missing** (F′ PASS-candidate corrected 2026-10-30: lifeboat never fired, sentinel was in the task text; same false claim at `08c37a15` and `293c977f`) | `3821eaef` 2026-09-20 automated fire (pre-audit; same scenario class, treat as unreliable) | confirmed-echo | refire with the 11-18 fill (docs #627: window-derived budget, 6–20 turns, 1200 s). Product seam openclaw#1497 (release emits no delegate span) still open at F′ |
| R-CD-4 | missing | pass | F′ 2026-10-29 matrix-012943Z | unverified-echo-vulnerable | refire |
| R-CD-CHAINED-DEPTH-2 | missing | pass | F′ 2026-10-29 | unverified-echo-vulnerable | refire |
| R-CD-COLLECTION-ON-COLLAPSE | missing | pass, **carried** (static validator over `1cc8f4e3` evidence) | fresh live capture only at `1cc8f4e3` 2026-07-05 cael-dgx | unverified-loose-check | static re-run (cheap); not exact-SHA live proof |
| R-CD-MODEL-CHAINED-ALT | missing | pass | F′ 2026-10-29 | – | refire (needs `openclaw_alt_model`) |
| R-CD-MODEL-DEFAULT | missing | pass | F′ 2026-10-29 smoke-012755Z | – | refire |
| R-CD-MODEL-TOKEN | missing | pass | F′ 2026-10-29 | unverified-echo-vulnerable | refire (needs `openclaw_alt_model`) |
| R-CD-MODEL-TOOL | missing | pass | F′ 2026-10-29 | – | refire (needs `openclaw_alt_model`) |
| R-CD-RECIPIENT-AUTHORITY | **partial** (PASS-candidate, gate 3, held by 🌊 room msg 1567933730021056636) | not in F′ | **NEVER-PASS** as a folded row. Only receipts: `rra-e0b97a595e89973b` at `a22bd9c05c` on emeric's isolated `comp-a22bd9c0` (docs `6e1da8eb`) | – | new (orchestration-required; control pinned) |
| R-CD-RETURN-COVENANT-AUTHORITY | missing | missing (scaffold, "awaiting a reviewed receipt") | **NEVER-PASS** (9 corpora, none pass) | – | new (orchestration-required, manual control) |
| R-CD-RETURN-OVERLAP | missing | pass | F′ 2026-10-29 | unverified-loose-check | refire |
| R-CD-SILENT | missing | **missing** (F′ PASS corrected 2026-10-31: readback bound to a parent-supplied token) | `08c37a15` 2026-10-29 matrix-213356Z (pre-audit, same readback; unreliable) | confirmed-echo | refire; harness fix on main (`ce022ac6`, `4e319590`) |
| R-CD-TOKEN | missing | partial (PARTIAL-candidate: no product-stamped delivery→run join; product seam openclaw#1504) | `a1778c94` 2026-07-12 (cael+ronan harness, no verdict text) | – | refire; expect PARTIAL until openclaw#1504 lands or 🌊 re-rules |
| R-CONFIG-DEFAULTS | missing | pass | F′ 2026-10-29 | – | refire |
| R-CONFIG-INTERSESSION | missing | pass | F′ 2026-10-29 | – | refire |
| R-CW-1 | missing | pass (authorized refire 021246Z) | F′ 2026-10-30 `20261030T021254Z-r-cw-1-bca3fca7` | unverified-echo-vulnerable | refire |
| R-CW-2 | missing | pass | F′ 2026-10-29 | unverified-echo-vulnerable | refire |
| R-CW-3 | missing | pass (reviewed from PARTIAL-candidate; manifest caps at PARTIAL-candidate, manual reason-telemetry review lifts it) | F′ 2026-10-29 trace `218a5f43…` | unverified-echo-vulnerable | refire + manual `review-r-cw-3-reason-telemetry.mjs` |
| R-CW-4 | missing | pass | F′ 2026-10-29 | unverified-echo-vulnerable | refire |
| R-CW-5 | missing | partial (fixture PASS-candidate real; manifest caps a process-local fixture at PARTIAL) | last *pass* state `8ba08c76` 2026-10-29 fixture (docs `94f63c05`), before the cap correction | – | fixture re-run; **PARTIAL by cap** while the fixture is its only producer |
| R-CW-6 | missing | partial (same cap) | `8ba08c76` 2026-10-29 fixture | – | fixture re-run; PARTIAL by cap |
| R-CW-7 | missing | pass, carried | fresh only at `1cc8f4e3` 2026-07-05 | – | static re-run |
| R-CW-DELEGATE-CHILD-LIVE | missing | pass, carried | `1cc8f4e3` | – | static re-run |
| R-CW-DELEGATE-SELF-CONTINUATION | missing | pass | F′ 2026-10-29 | – | refire |
| R-CW-DELEGATE-TOKEN | missing | pass, carried | `1cc8f4e3` | – | static re-run |
| R-CW-MULTI | missing | pass, carried | `1cc8f4e3` | – | static re-run |
| R-CW-MULTI-COLLAPSE | missing | pass, carried | `1cc8f4e3` | – | static re-run |
| R-CW-TOKEN | missing | **missing** (F′ PASS corrected 2026-10-31: hop-2 sentinel was the work-wake echo) | `08c37a15` 2026-10-29 (pre-audit; unreliable) | confirmed-echo | refire; harness fix on main (`5eba53bf`, `ed3df7ce`, `56363a1f`) |
| R-OBS-1 | missing | pass | F′ 2026-10-29 | – | refire |
| R-OBS-2 | missing | pass | F′ 2026-10-29 | – | refire |
| R-OBS-STATUS | missing | pass | F′ 2026-10-29 | – | refire |
| R-RC-1 | missing | pass | F′ 2026-10-29 | unverified-unmeasured-receipt | refire (needs a primed turn: `dd32c17eba` answers `context_unmeasured` on a fresh session) |
| R-RC-2 | missing | partial (HONEST-LIMIT withdrawn 2026-10-31: child-report half came from the parent-stream echo; measured toolResult half stands) | last *pass* `b27a2624` 2026-08-09; last HONEST-LIMIT `08c37a15` 2026-10-29 (pre-audit) | confirmed-echo-child-half | refire; harness fix on main (`8f051313`); target HONEST-LIMIT-candidate with both halves |
| R-REGRESSION-TRAP-TESTS | missing | pass | F′ 2026-10-29 | – | refire |
| R-TRACE-REDACTION-1121 | missing | pass | F′ 2026-10-29 | – | refire |

Preflight attachments (not rows since F″, docs #616): R-CW-5A / R-CW-6A, `missing` in the a22b packet,
`construct-only` by design; last pass as rows `7cb9d71f` 2026-09-05. They are fired by
`static-corpus-row-validator.js` and graded through `grade-preflight-gated-row.mjs`.

**Shape, not count.** The 36 missing rows are one class (seeded, never fired at a22b) and carry no
diagnosis. The F′ picture underneath is: 23 clean PASS, 8 PASS flagged echo-vulnerable (not corrected),
3 corrected to missing by confirmed echo, 1 HONEST-LIMIT withdrawn, 2 partial by product seam/ruling,
2 partial by fixture cap, 1 scaffold, 6 static carries from July. The harness fixes for every confirmed
echo are on docs `main` (2026-10-30 commits `ce022ac6 ed3df7ce 5eba53bf 8f051313 56363a1f 4e319590`; the
audit branch head `3283454d` itself was not merged, its commits were), so a refire at the composite is
the first run where the echo-vulnerable PASSes can be confirmed or lost.

### 1.3 Never-passed rows and where their `required_rows` membership came from

| row | entered the catalog | made required by | note |
| --- | --- | --- | --- |
| R-CD-RECIPIENT-AUTHORITY | docs `510004a2` 2026-11-03 (WIP case table, manifest, driver); harness at `6e1da8eb`, landed docs PR #620 (2026-11-28) | 🌊's j12′ gate list, gate 3 (room msgs 1567077062139838485, 1567194866507841678); 37-row matrix confirmed 1567933730021056636 | runnable only by `run-recipient-authority-row.mjs`; `live-run-guard.mjs` refuses it from any suite. **Pinned**: `lib/recipient-authority-row.mjs:65` `RRA_J12P = 'a22bd9c05c…'`; a fire at `abd870c5` needs a docs re-pin first (status/README/pipeline asserts and `FORMER_PINS` break on a re-pin). The 13 case receipts are sealed with the run owner's private observer key; without it the grader returns MISSING-candidate |
| R-CD-RETURN-COVENANT-AUTHORITY | docs `45d301cb` 2026-09-19 (#544) | F″ method (docs #616); in `required_rows` since the 7cb9d71f/3821eaef corpora | manual restart control `run-return-covenant-restart-control.mjs` on a stopped `proof-gw` gateway; not SHA-pinned (it checks `identity.json` and `build-info.json` against `--candidate-sha`). Never fired to PASS anywhere |

The four `R-OBS-BACKEND-DISPOSITION / CONT-PROVENANCE / PROOF-MARKER / TERMINAL-OUTCOME` manifests remain
`construct-only` and are **not** in the a22b `required_rows`; they stay supplemental (skill § provenance).

## 2. The diff that matters

Composite `abd870c5` = merge of `1a9f489a` (memory-core embedding-refusal fix) and `752a8213` (its test-line
allocation) on `ronan/cont-composite-refusal-20261202`, whose first-parent line is `cont-v9 56ecbf6e` +
#1001-open (sovereign prompts) + #1594 (ctx-media) + memory-core refusal. `cont-v9` itself is the
continuation line after the 11-29/30 upstream absorb.

### 2.1 Owner-path byte diff (production + tests)

| owner path | last live PASS F′ `f15237ec` → composite | newest fleet `41dbb17d` → composite | fork-authored first-parent commits since `41dbb17d` |
| --- | --- | --- | --- |
| `src/auto-reply/continuation/` (core: config, custody, work-dispatch, operator continuation, scheduling replacement, detached generation, types) | 82 files, +6120/−719 (40 production files) | 28 files, +271/−63 (**7 production files**) | `5777ff38` default `maxDelayMs` 24 h (busy-skip ceiling 300 s); `29722be7` custody boot read is a snapshot; `1acf54e1` admit retained-operator wakes at start; `18533835` dispatch needs turn end + delay (#1590 review); `14e06cfb` truthful `continue_work` election report; `001eae96` name the cap that refused `continue_work` (#1582); `e38507e7` detach heartbeat wake dispatch; `8d8c0ee3` advance recipient authority after the prepared reference read; `ceeb6a57` keep elections across run-entry's result copy (#1591) |
| `src/infra/continuation-tracer.ts` | +69/−22 | **none** | – |
| `src/agents/system-prompt-continuation.ts`, `openclaw-tools.continuation.ts` | changed | `system-prompt-continuation.ts` changed | #1588/#1590 wording (receipt says *elected*) |
| `src/agents/subagents/` (registry, announce, completion, spawn) | 386 files, +25155/−13564 | 354 files, +18342/−13136; new `cancel-descendants.ts`, `dormant-stop.ts`, `subagent-terminal-transition.ts`, `subagent-completion-batch-authority.ts`, announce obligation lifecycle | `dca0575f` result projection keeps the Responses item API; `1acf54e1`; `980197b7`; `6f106214` (absorb re-pins) — the bulk is upstream absorb |
| `src/agents/embedded-agent-runner/` | 572 files | 494 files | absorb |
| `src/auto-reply/reply/` | 550 files | 433 files | absorb |
| `src/gateway/server-methods/` | 899 files | 753 files | absorb + `c6692ff3` (C4 session-maintenance settle before restart close) |
| `extensions/diagnostics-otel/` | 18 files, +461/−464 | 9 files, +119/−342 (`service-traces.ts`, `service-recorders-tools.ts`, `service-recorders-usage.ts`, `service.ts`) | upstream releases 2026.11.4–2026.11.12 and `caa25eab` (continue_delegate receipt says elected; refusal reaches the span) |

Reading: between the newest fleet build and the composite the fork changed **7 production files in the
continuation core** and the composite's own merges changed none of them further (§ 2.3). Everything else
is upstream absorb volume, which still re-links every row's product path. There is no row whose owning
bytes are unchanged from any PASS SHA.

### 2.2 Per-row mark

| mark | rows | why |
| --- | --- | --- |
| **needs a refire** (live) | R-CD-1, R-CD-2, R-CD-3, R-CD-4, R-CD-CHAINED-DEPTH-2, R-CD-MODEL-CHAINED-ALT, R-CD-MODEL-DEFAULT, R-CD-MODEL-TOKEN, R-CD-MODEL-TOOL, R-CD-RETURN-OVERLAP, R-CD-SILENT, R-CD-TOKEN, R-CONFIG-DEFAULTS, R-CONFIG-INTERSESSION, R-CW-1, R-CW-2, R-CW-3, R-CW-4, R-CW-DELEGATE-SELF-CONTINUATION, R-CW-TOKEN, R-OBS-1, R-OBS-2, R-OBS-STATUS, R-RC-1, R-RC-2, R-REGRESSION-TRAP-TESTS, R-TRACE-REDACTION-1121 (27) | owner bytes changed since every PASS SHA (§ 2.1); 8 of their F′ PASSes are echo-vulnerable and 4 were corrected. The `continue_work` rows (R-CW-1/2/4, R-CW-TOKEN, R-CW-DELEGATE-SELF-CONTINUATION, R-OBS-*) sit directly on the 7 changed core files (`work-dispatch.ts`, `work-scheduling-replacement.ts`, `work-operator-continuation.ts`, `config.ts`): the 24 h `maxDelayMs` default and the "turn end + delay" dispatch rule are the first things a refire exercises |
| **needs a re-run, static** | R-CD-COLLECTION-ON-COLLAPSE, R-CW-7, R-CW-DELEGATE-CHILD-LIVE, R-CW-DELEGATE-TOKEN, R-CW-MULTI, R-CW-MULTI-COLLAPSE (6) | `static-corpus-row-validator.js` over pinned `1cc8f4e3` evidence plus this head's Gate 2/2.7 bytes; they run inside `live-suite` and cost nothing, but they are **carried** evidence, never exact-SHA live proof (🌊 ruling A). R-CW-5A/6A likewise |
| **needs a fixture re-run** (orchestration-required, outside `live-suite`) | R-CW-5 (`run-cost-cap-fixture.mjs`), R-CW-6 (`run-max-chain-fixture.mjs`) | exact-candidate process-local fixtures from a clean source worktree at `abd870c5`; capped PARTIAL-candidate by their manifests |
| **new** | R-CD-RECIPIENT-AUTHORITY, R-CD-RETURN-COVENANT-AUTHORITY | never passed; manual controls on an isolated proof gateway (§ 4.4) |
| likely unchanged | **none** | no row's owning bytes are identical to any PASS SHA |

### 2.3 Binding: the composite is not surface-identical to its pure head

The skill's binding check, run at the exact SHAs:

```
git diff --quiet 56ecbf6e abd870c5 -- src/auto-reply/continuation/ src/infra/continuation-tracer.ts \
  src/agents/subagents/ src/agents/openclaw-tools.continuation.ts src/agents/system-prompt-continuation.ts \
  extensions/diagnostics-otel/          # IDENTICAL
git diff --stat 56ecbf6e abd870c5 -- src/auto-reply/continuation/ src/infra/continuation-tracer.ts src/gateway/ src/agents/
#  92 files changed, 8589 insertions(+), 549 deletions(-)   (54 production files, +2758/−177)
```

The 54 production files are `src/agents/sovereign-prompts/*` (new), `system-prompt*.ts`,
`embedded-agent-runner/run/attempt-*` and `compaction-session-*`, `harness/*`, `sessions/agent-session*`,
`cli-runner`, `btw*`, and in the gateway `config-reload-plan.ts`, `server-lifecycle.ts`,
`server-methods/health.ts`, `worker-environments/worker-turn-prompt.ts`. So a live run on the deployed
composite **binds `abd870c5` only**. Transposing its verdicts to `cont-v9` needs a 🌊 materiality ruling
on those files; the skill's "empty diff" rule does not apply. Reported to #sprites as a TROUBLE on
2026-12-03. The protected gates ref `a329243b` is on a separate lineage and is not a transposition target
from here.

**🌊's ruling (2026-12-03 16:01Z, #sprites msg 1578078680725594184):** the diff is material for proof binding, since
prompt/compaction phases and gateway lifecycle can affect continuation even with the core files unchanged.
- Treat any k6 verdict on deployed `abd870c5` as **composite-only**.
- Don't carry it to pure `cont-v9` or the protected `a329243b` by lineage or by assumption.
- Those heads need a **fresh target-bound run**, or a **scoped differential proof** that 🌊 reviews before accepting
  any transfer.

## 3. Seat prerequisites (read-only, 2026-12-03 ~15:30Z)

Checked with `ssh <seat> bash -s <<'EOF'` (the seats run fish); outputs in
`/tmp/k6-readiness-abd870c5.PWQpWi/seat-<seat>.txt`. Config was read as two named keys through python
(`plugins.entries.diagnostics-otel.enabled`, `diagnostics.otel` truthiness, plus
`agents.defaults.subagents.maxSpawnDepth` and `agents.defaults.continuation.enabled`); nothing else was
printed.

| seat | arch | `build-info.commit` | `packages/*/dist` | diagnostics-otel built | plugin enabled / `diagnostics.otel` | `maxSpawnDepth` / continuation | k6 | gateway unit `--port` / state | OTLP `otel.dandelion.cult:4318` (POST `/v1/traces`) | Tempo `tempo.dandelion.cult` (`/ready`, `/api/echo`) | runner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| cael | aarch64 | `f9fcd3a5dd9c…` | 17 | `dist/extensions/diagnostics-otel/index.js` | True / True | 5 / True | v2.0.0 `/home/figs/bin/k6` | 18789 / active | 200 | 200 / `echo` | `~/actions-runner` |
| elliott | x86_64 | `f9fcd3a5dd9c…` | 17 | built | True / True | 5 / True | v2.0.0 `~/.local/bin/k6` (**not** in the policy's `binaryCandidates`; `k6 is required` checks PATH + `~/bin`, so confirm PATH on the runner) | 18789 / active | 200 | 200 / `echo` | `~/actions-runner` |
| emeric | x86_64 | `41dbb17d266d…` | 17 | built | True / True | 5 / True | v2.0.0 `/home/figs/bin/k6` | 18789 / active | 200 | 200 / `echo` | `~/actions-runner`. **Stale proof units still running**: `openclaw-proof-935ba44c` (port 18791, since 10-26), `openclaw-proof-comp-70178322` (18796, since 10-27), `openclaw-proof-rerun-067f1b58` (18797, since 11-23); `openclaw-proof-matrix-j9-293c977f` failed. `~/proof-gw/` holds `comp-08c37a15 … comp-f15237ec comp-a22bd9c0` and failed a22b setups |
| ronan | aarch64 | `ab5a30ea79b7…` | 17 | built | True / True | 5 / True | v2.0.0 `/usr/local/bin/k6` | 18789 / active | 200 | 200 / `echo` | `~/actions-runner`; `~/proof-gw/comp-1ab5a73e` |
| rune | x86_64 | `ab5a30ea79b7…` | 17 | built | True / True | 5 / True | v2.0.0 `/home/figs/bin/k6` | 18789 / active | **000 unreachable** | **000 unreachable** | `~/actions-runner` |
| silas | x86_64 | `41dbb17d266d…` | 17 | built | True / True | 5 / True | v2.0.0 `/home/figs/bin/k6` | 18789 / active | 200 | 200 / `echo` | `~/actions-runner` |

Findings:

- **No seat runs `abd870c5`.** Every dispatch below waits on 🌊's deploy and a fresh `build-info` read.
- **diagnostics-otel is built and enabled on all six seats**, so the trace receipts are obtainable
  (prerequisite 2 of the skill), unlike the 2026-11-17 false ABSENT reading.
- **rune cannot reach the observability plane**: `getent hosts otel.dandelion.cult` and
  `tempo.dandelion.cult` return nothing (systemd-resolved, no answer), and `10.0.0.1:4318` by IP is
  unreachable too. A run on rune would owe every trace receipt (`tempo-trace-unfetchable`) and the gateway
  there is exporting into the void. Not a proof seat until fixed; debt text in § 4.5.
- **emeric** is the seat with the isolated-gateway history and three stale proof gateways still up on
  18791/18796/18797. A fleet-unit run on 18789 is unaffected, but an isolated `comp-abd870c5` setup must
  pick a free port (the RRA/RCC runbooks default to 18796, **in use**).
- `expected_max_spawn_depth` is **5** on every seat (fleet default; `required_max_spawn_depth` 2 is met).
- k6 is the policy's `v2.0.0` everywhere.

## 4. The fire plan

### 4.1 Order

1. **Gate on identity first.** `ssh <seat> 'jq -r .commit /home/figs/flesh_beast_tmp/openclaw/dist/build-info.json'`
   must print `abd870c50122a64683c2ed2924db77a3bb0bd600`, and `ls -d packages/*/dist | wc -l` ≈ 17.
   Verify by receipt, never by the deploy run's exit code.
2. **Smoke the 7 changed core files first** on the deployed seat, as one `rows=` list, before spending
   the 50-minute suite: `PREFLIGHT,R-CW-2,R-CW-1,R-CD-1,R-CD-SILENT,R-CW-TOKEN,R-RC-2`. R-CW-2 (immediate
   wake) and R-CW-1 (scheduled wake) hit `work-dispatch.ts` / `work-scheduling-replacement.ts` and the new
   24 h `maxDelayMs` default; R-CD-1 is the typed delegate baseline; the other three are the rows whose F′
   verdicts were corrected and whose harness fixes have never run against live product. A refusal or a
   `dispatch_refused` here is cheaper to read on 7 rows than on 34.
3. **Then the full `live-suite`** (34 rows, § 4.2) with `token_budget=3200000` (🕯's bound, 🌊's ruling,
   docs README § Token budget). Expect ~50–90 minutes; the docs job ceiling is 90 minutes and a trace-owing
   row can cost ~8.5 minutes on an empty Tempo search, so a second dispatch may be needed for the tail.
4. **Fixture rows** R-CW-5 / R-CW-6 on the same seat from a clean `abd870c5` worktree (§ 4.3).
5. **Manual controls** R-CD-RETURN-COVENANT-AUTHORITY, then R-CD-RECIPIENT-AUTHORITY after its docs re-pin
   (§ 4.4), each on a stopped isolated `proof-gw` gateway staged at `abd870c5`.
6. **Publish** as `PROOFS/abd870c50122a64683c2ed2924db77a3bb0bd600/` with `exact_product_fleet_runtime:true`
   for the fleet-unit rows, the composite recorded as the execution identity, and the § 2.3 finding in
   `RESOLVED-SHA.md`; repoint `INDEX.json` only after the semantic closure check.

### 4.2 Seat and exact dispatch (not run)

**Seat:** the first seat whose `build-info` reads the composite. Preference order **emeric**, then
**ronan**, then cael/silas/elliott. Not rune (§ 3). emeric has run every live corpus since F; its
observability path is proven; its stale proof units do not touch the fleet unit on 18789.

```bash
seat=emeric                                   # replace with the seat 🌊 deploys to
sha=abd870c50122a64683c2ed2924db77a3bb0bd600
alt=PROVIDER_SLASH_MODEL; [[ $alt == */* ]] || exit 1     # a full provider/model the seat can serve; R-CD-MODEL-TOOL/TOKEN/CHAINED-ALT refuse without it
unit=openclaw-gateway
[ "$(ssh "$seat" 'jq -r .commit /home/figs/flesh_beast_tmp/openclaw/dist/build-info.json')" = "$sha" ] || { echo "seat does not run $sha"; exit 1; }
port=$(ssh "$seat" systemctl --user show -p ExecStart --value "$unit.service" | grep -oE 'port [0-9]+' | awk 'NR==1{print $2}')
[ -n "$port" ] || exit 1                      # 18789 on every seat today
depth=$(ssh "$seat" "jq -er '.agents.defaults.subagents.maxSpawnDepth' /home/figs/.openclaw/openclaw.json") || exit 1   # 5 today
docs=$(git -C ~/flesh_beast_best_beast/source/karmaterminal-openclaw-docs rev-parse origin/main)   # dispatch at the reviewed docs ref

# step 2: the smoke list
gh workflow run project81-k6-proof.yml \
  --repo karmaterminal/karmaterminal-openclaw-docs --ref "$docs" \
  -f rows=PREFLIGHT,R-CW-2,R-CW-1,R-CD-1,R-CD-SILENT,R-CW-TOKEN,R-RC-2 -f dry_run=false \
  -f candidate_sha="$sha" -f runtime_sha="$sha" \
  -f runner_labels_json="[\"self-hosted\",\"$seat\"]" \
  -f gateway_ws="ws://127.0.0.1:$port" -f gateway_unit="$unit" \
  -f session_selector=agent:main:proof-disposable -f create_disposable_sessions=true \
  -f seat_name="$seat" -f expected_max_spawn_depth="$depth" \
  -f openclaw_alt_model="$alt" -f token_budget=1000000

# step 3: the suite
gh workflow run project81-k6-proof.yml \
  --repo karmaterminal/karmaterminal-openclaw-docs --ref "$docs" \
  -f rows=live-suite -f dry_run=false \
  -f candidate_sha="$sha" -f runtime_sha="$sha" \
  -f runner_labels_json="[\"self-hosted\",\"$seat\"]" \
  -f gateway_ws="ws://127.0.0.1:$port" -f gateway_unit="$unit" \
  -f session_selector=agent:main:proof-disposable -f create_disposable_sessions=true \
  -f seat_name="$seat" -f expected_max_spawn_depth="$depth" \
  -f openclaw_alt_model="$alt" -f token_budget=3200000
```

Inputs checked against the workflow at docs `92ba48fc` (same shape as the skill's `fc3a138f` plus
`token_budget`). `candidate_sha` = `runtime_sha` = the composite: readiness wants the gateway's build id to
carry its first 12 characters, and the seat runs the composite (§ 2.3). The concurrency group is ref +
`rows` + `dry_run`, so the smoke list and the suite can queue back-to-back; a second `live-suite` dispatch
waits behind the first. Use the docs workflow, not bootstrap's wrapper: the wrapper has no `token_budget`
input and sets none of the unit/depth/runtime variables.

**Expected denominator: `live-suite` = 34** (`PREFLIGHT` + 33 rows; `list-runnable-rows.mjs --live-suite`
at `92ba48fc` prints exactly that list). The five left out by design: R-CW-5, R-CW-6,
R-CD-RETURN-COVENANT-AUTHORITY (orchestration-required) and R-CW-5A, R-CW-6A (static-preflight-only).
`--all` now lists **37** (it adds R-CD-RECIPIENT-AUTHORITY, which `live-run-guard.mjs` refuses to fire from
a suite), so 34/37 or 34/38 is not a shortfall. Of the 34, 20 owe Tempo receipts (`tempo-trace-json` +
correlation; one of them, R-CD-COLLECTION-ON-COLLAPSE, as a static validator over pinned evidence), 5 more
are static validators (R-CW-7, R-CW-DELEGATE-CHILD-LIVE, R-CW-DELEGATE-TOKEN, R-CW-MULTI,
R-CW-MULTI-COLLAPSE), and 9 need neither (PREFLIGHT, R-CD-RETURN-OVERLAP, R-CONFIG-DEFAULTS,
R-CONFIG-INTERSESSION, R-OBS-1, R-OBS-2, R-OBS-STATUS, R-REGRESSION-TRAP-TESTS, R-TRACE-REDACTION-1121).

### 4.3 Fixture rows (same seat, after the suite)

From a clean docs checkout at `$docs` with a clean exact-candidate source worktree
(`git worktree add --detach <W> abd870c50122a64683c2ed2924db77a3bb0bd600` in that seat's `source/openclaw`;
never the live install):

```bash
node tools/k6-proofs/scripts/run-cost-cap-fixture.mjs  --source-dir <W> --candidate-sha "$sha" --artifact-dir "$(mktemp -d ~/proof-runs/rcw5-XXXXXX)" --cap 100 --json
node tools/k6-proofs/scripts/run-max-chain-fixture.mjs --source-dir <W> --candidate-sha "$sha" --artifact-dir "$(mktemp -d ~/proof-runs/rcw6-XXXXXX)" --max-chain-length 3 --json
```

Both stay PARTIAL-candidate by manifest cap (`verdictCap`) while the process-local fixture is the only
producer; their R-CW-5A/6A preflight attachments must pass at the same candidate (necessary, not
sufficient).

### 4.4 Manual controls (isolated proof gateway, stopped)

Stage `abd870c5` once with the launcher (`frond-scribe/scripts/proof-gw/composite-launcher.sh setup $sha $sha`,
`PORT=` **not** 18796 on emeric), then `stop`; the controls start the gateway themselves and refuse a running
unit. Both need a stage-only build whose `dist/build-info.json` commit is `abd870c5` and a 0600 observer key
outside `~/proof-gw`.

- **R-CD-RETURN-COVENANT-AUTHORITY**: `run-return-covenant-restart-control.mjs` cases `positive` and
  `negative-replacement-never-usable`, then `--grade-row` (runbook
  `tools/k6-proofs/docs/R-CD-RETURN-COVENANT-RESTART-CONTROL.md` § Operator steps). Not SHA-pinned; it
  checks `identity.json` and the stage's `build-info` against `--candidate-sha`.
- **R-CD-RECIPIENT-AUTHORITY**: `run-recipient-authority-row.mjs` (runbook
  `tools/k6-proofs/docs/R-CD-RECIPIENT-AUTHORITY.md` steps 3–9). **Blocked until a docs re-pin**:
  `RRA_J12P` is `a22bd9c05c`; the re-pin touches the status/README/pipeline asserts and `FORMER_PINS`. The
  whole 13 must grade in one run; the grader needs the run owner's observer key.

### 4.5 Debt to record when a prerequisite is missing

| if | record in the corpus as |
| --- | --- |
| the seat's `build-info` is not `abd870c5` | do not dispatch; nothing to record. `runtime-sha-not-observed` is the readiness refusal if it is forced |
| the run lands on **rune** (no OTLP/Tempo route) | every trace-owing row `tempo-trace-unfetchable` as **infrastructure-owned**, with this section's `getent`/`curl 000` reading; no product finding; refire on a seat with the route |
| `openclaw_alt_model` unset or a bare alias | R-CD-MODEL-TOOL / -TOKEN / -CHAINED-ALT `dispatch_refused` → `trace-not-dispatched`; harness-owned input error; refire the three |
| Tempo search empty after the 330 s re-poll | `tempo-trace-uncorrelated` only after reading `continuation-trace-collector.error.log`; recover without refire via the skill's § Tempo recovery when the reason hash is unique |
| R-CD-3 stops with no `contextTokens` | PARTIAL, harness/product `request_compaction` unmeasured (`dd32c17eba`); needs a primed turn, not a refire of the same shape |
| R-CD-TOKEN no delivery→run join | PARTIAL, product seam openclaw#1504, as at F and F′ |
| R-CD-2 keyed authority only | PARTIAL under 🌊 ruling (a); PASS needs method (b) |
| RRA fired before the re-pin | refused by the control; no receipt; record "blocked: docs re-pin of RRA_J12P outstanding" |
| the composite's extra 54 files (§ 2.3) | `RESOLVED-SHA.md`: execution identity `abd870c5`, pure head `cont-v9 56ecbf6e`, continuation core byte-identical, `src/agents`/`src/gateway` not; no transposition without a ruling |
| `token_budget` cutoff (exit 79, `BUDGET-ABORT`) | the receipt `token-budget-receipt.json`; rows after the cut are `missing`, not failed; do not retry blind |

## 5. Commands run (for the record)

- Corpus listing: `git log --diff-filter=A` per `PROOFS/*/proofs-manifest.json`; row history via the skill's
  `row-history` loop (saved under `/tmp/k6-readiness-abd870c5.PWQpWi/`).
- Catalog: `node tools/k6-proofs/scripts/list-runnable-rows.mjs --live-suite` and `--all` at `92ba48fc`.
- Product: `git fetch origin` in `source/openclaw`; `git rev-list --parents`, `git merge-base --is-ancestor`,
  `git diff --stat/--name-status/--quiet` at the exact SHAs named above; `gnx pick`/`gnx fresh`.
- Seats: the `ssh <seat> bash -s <<'EOF'` block whose output is saved per seat; nothing was written on any seat.
