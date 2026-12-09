# RESOLVED-SHA — a5866bd24865a556b2e38768fa39826189b1ae87

**Working draft (not published).** This corpus is built on docs branch `scribe/20261209/proofs-a5866bd2`. `PROOFS/INDEX.json` is not
repointed until the reviewed publication commit, per runbook `PROOF-RUNBOOK-a5866bd2.md` (frond-scribe `codeagent/proof-runbook-j14g` @
`418be37aa4febe8ae85427f9d97bba3b1523a626`).

| identity | value |
|---|---|
| pure candidate **P** = executed runtime **C** | `a5866bd24865a556b2e38768fa39826189b1ae87` (`gloss/20261209/j14-upstream-merge`) |
| `exact_product_runtime` | **true** (C == P; the isolated proof gateway runs the staged P build) |
| previous presented SHA (#129388 head) | `c5dd93ddf9735d5017049edad3fb3e2c811b043e`, an ancestor of P (675 commits) |
| upstream base absorbed (j14) | `6c01bd124dbbcd540901255a1d4a3dcd69f8204b` (merge `c70c631922`, "Merge upstream main 6c01bd124d into the #129388 pure head c5dd93ddf9") |
| upstream `main` at this writing (12-09 ~18:20Z) | `c695cb81dc1a4012b0d62b7d864812a7a143e0ae`, **179 commits ahead of P** |
| mergeable against current `upstream/main` | **false**: `merge-tree --write-tree` rc=1, 4 paths, all generated or inventory (listed below) |
| bootstrap B (stage workflow) | `fd26d6610522b7618491e1d83ba8e670435e8c6a` (bootstrap#1932 merge) |

Conflicting paths against `c695cb81` (to be resolved by a later drift cure, not in this corpus):

- `docs/.generated/config-baseline.counts.json`
- `docs/.generated/config-baseline.sha256`
- `docs/reference/database-schemas/worker-access-inventory.md`
- `packages/gateway-protocol/src/compiled/protocol.generated/predicates.js`

## Stage receipt (runtime under proof)

| field | value |
|---|---|
| stage run | [`48371054446`](https://github.com/karmaterminal/openclaw-bootstrap/actions/runs/48371054446), `completed/success` at 18:15:04Z, workflow head B |
| GO | 🌊 msg `1580285888754090045`, `GO_ID=20261209T181145Z`, one dispatch; dispatched by 🌻 as `elliott-dandelion-cult` |
| disposition | `REUSE_RULING=1580269635779956880:reuse`; the hook took the reuse branch (`reusing fresh staged donor artifact`), with no rebuild and no removal |
| staged build | `dist/build-info.json` commit == P; `OpenClaw 2026.12.5 (a5866bd)`; `extensions/diagnostics-otel` present |
| builder / consumer / arch | `elliott-legion` / `elliott-legion` / `x86_64` |
| `dist` hash (hook `hash_dist_dir`) | `09e6cc71eba50350e6ff3dd92aabda95caf6f43975737e9f0a79e9774872f5f6` (equal to failed run `48353288284`'s post-rsync and post-install receipts) |
| stage receipt SHA-256 | `27f9d6ade4909b926d68416f3410c48ed61238f4581ee9b8cc7056caaa3abd0f` (private copy on elliott: `~/.openclaw/evidence/j14-stage-go-1580285888754090045/`) |
| validation | candidate validated against a **private sterile config** (bootstrap#1932); not against the live config |
| `live_config_compat` | `status: incompatible`, `cutover_readiness: false`; keys `agents.defaults.compaction.mode`, `agents.defaults.compaction.recentTurnsPreserve`, `messages.groupChat.ownerQueueProtectionAccounts` (composite-only keys on elliott's live config; **diagnostic, not a stage failure, and not cutover clearance**) |
| live gateway before/after | byte-identical: build `f9fcd3a5`, PID `777423`, active since Dec 6 17:59:15 PST |

### Earlier attempts at this P (spent GOs, no proof value)

| attempt | outcome |
|---|---|
| run `48285627895` (10:51Z GO) | cancelled; partial builder artifact retained, archived by 🌻 (manifest `1ae775a3…`) |
| 16:02Z GO | stopped before dispatch: `~/proof-gw` absent (runbook gained marker prep) |
| run `48353288284` (16:36Z GO) | failed at stage validation: pure P rejected the composite-only keys in the live config (fixed by bootstrap#1932); it completed the builder artifact that the successful run reused |

Proof rows (R-CD-1, then the remaining 33 on 🌊's `REST_GO`) are added to this corpus as they land.
