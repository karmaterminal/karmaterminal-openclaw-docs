# Lane report: k6-readiness-abd870c5

Lane `codeagent/k6-readiness-abd870c5` (docs repo). Read-only workorder: plan the k6 proofs for composite
`abd870c50122a64683c2ed2924db77a3bb0bd600` so they can fire the moment 🌊 deploys it. Nothing was
dispatched, deployed, restarted or written on a seat. (Written here rather than `output.md`, which is a
tracked file at the docs root.)

## What changed

- `RUNBOOKS/project-81/readiness/abd870c5/READINESS.md` (new): named-ref contract, corpus state with every
  non-PASS row's last same-row PASS, the owner-path byte diff from the last PASS SHA and the newest fleet
  SHA to the composite with a per-row mark, the six-seat prerequisite table, and the fire plan with the
  exact (unrun) dispatch commands and the debt table.
- This report.

Branch base: docs `main` `92ba48fc3192d035ebc189dee231a00720869e55`. Lane commits: `d885581a0f8efc2cfbe762153ca1fda00f869c0d` (plan), plus this report's commit.

## Headline verdicts

- **Newest corpus** `PROOFS/a22bd9c05c…/` (j12′ preserved packet, 2026-11-05): 37 rows, 0 pass, 1 partial
  (R-CD-RECIPIENT-AUTHORITY, PASS-candidate held by ruling), 36 missing (seeded, never fired). The last
  corpus with live fire is F′ `f15237ec` (27/5/0/6 of 38) on emeric's isolated gateway. `PROOFS/INDEX.json`
  still points at `e821503d` (2026-09-21). The 2026-11-18 live run 44245772142 (`ab5a30ea`, emeric) was never
  folded into a corpus.
- **Non-PASS classes at the composite**: 27 live refires, 6 static re-runs (carried `1cc8f4e3` evidence), 2
  fixture re-runs (R-CW-5/6, PARTIAL by manifest cap), 2 new manual-control rows
  (R-CD-RECIPIENT-AUTHORITY, pinned to `a22bd9c05c` and needing a docs re-pin;
  R-CD-RETURN-COVENANT-AUTHORITY, never passed), **0 likely unchanged**: the fork changed 7 production files
  in `src/auto-reply/continuation/` between the newest fleet build `41dbb17d` and the composite, and the
  upstream absorb re-linked every other owner path.
- **Binding**: the composite is **not** surface-identical to its pure head `cont-v9 56ecbf6e`. The
  continuation core, tracer, subagents, tool defs and diagnostics-otel are byte-identical, but 54 production
  files in `src/agents/` (sovereign prompts, system prompt assembly, embedded-agent-runner compaction/prompt
  phases) and `src/gateway/` (config-reload-plan, server-lifecycle, health, worker-turn-prompt) differ. A live
  run binds `abd870c5` only; transposition to `cont-v9` needs a 🌊 materiality ruling. Posted as a TROUBLE.
  The protected gates ref `a329243b` is on a separate lineage.
- **Seats** (read-only, 2026-12-03): none runs `abd870c5`. cael/elliott `f9fcd3a5`, ronan/rune `ab5a30ea`,
  emeric/silas `41dbb17d`. diagnostics-otel built (`dist/extensions/diagnostics-otel/index.js`) and enabled,
  k6 v2.0.0, `maxSpawnDepth` 5, continuation enabled, gateway unit on 18789, on all six. OTLP 4318 and Tempo
  reachable from five seats; **rune resolves neither `otel.dandelion.cult` nor `tempo.dandelion.cult`** and
  cannot reach `10.0.0.1:4318` by IP. emeric has three stale proof gateways still running (18791/18796/18797).
- **Denominator**: `rows=live-suite` = 34 at docs `92ba48fc` (`--all` now lists 37 because
  R-CD-RECIPIENT-AUTHORITY is catalogued; the guard refuses it from a suite).
- **GitNexus**: no fork index at `abd870c5` (`gnx pick` → every openclaw index STALE; nearest `4b9f10dd`,
  ref+5191). Byte diffs from `git` at exact SHAs are the ownership authority in the plan; limitation recorded.

## Validation

- Focused proof: `git diff --cached --check` clean on the added file. No repository validator or test
  enumerates `RUNBOOKS/project-81/`; the catalog claims in the plan were checked by running
  `node tools/k6-proofs/scripts/list-runnable-rows.mjs --live-suite` / `--all` at `92ba48fc` and by reading
  every `tools/k6-proofs/manifests/*.json` (`liveRunSafety.classification`, `requiredReceipts`).
- ci: **focused-only**. No Mode-B, no Gate 3g, no proof workflow dispatch (the workorder forbids it, and the
  lane changes only markdown).
- Ref equality: lane branch local = tracking = server at each push; docs `main` local = origin; product
  `source/openclaw` fetched from origin before every SHA read.

## Uncertainties

- The F′ echo-audit flags (8 PASS rows `unverified-echo-vulnerable`) are carried as recorded; the composite
  refire is the first run where the fixed harness meets live product, so those rows may move either way.
- Whether 🌊 deploys the composite to emeric first is assumed from history, not ruled; the dispatch block is
  parametrised on the seat and gates on the seat's own `build-info` read.
- The `dd32c17eba` request_compaction unmeasured-first-turn behaviour and the RRA re-pin blast radius come
  from earlier lane memory, not re-verified at the composite in this lane.
- `/tmp/k6-readiness-abd870c5.PWQpWi/` holds the row histories, manifest-class table and per-seat outputs;
  left in place as the workorder asks.

## Exact commands (abridged; full list in READINESS.md § 5)

```
node tools/k6-proofs/scripts/list-runnable-rows.mjs --live-suite        # 34 rows
git -C source/openclaw diff --quiet 56ecbf6e abd870c5 -- src/auto-reply/continuation/ src/infra/continuation-tracer.ts src/agents/subagents/ extensions/diagnostics-otel/   # identical
git -C source/openclaw diff --stat  56ecbf6e abd870c5 -- src/auto-reply/continuation/ src/infra/continuation-tracer.ts src/gateway/ src/agents/   # 92 files
ssh <seat> bash -s <<'EOF' … EOF   # build-info, dist count, otel built/enabled, depth, k6, unit port, OTLP/Tempo probes
gnx pick abd870c50122a64683c2ed2924db77a3bb0bd600 -- src/auto-reply/continuation   # all STALE
```
