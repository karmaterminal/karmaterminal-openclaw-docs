# Exact-head proof adjudication — 65efc50f

**Accepted: 22 distinct PASS rows, 2 PARTIAL rows, and one allowed HONEST-LIMIT.** The PASS set is 21 live rows plus the offline source-contract row R-OBS-STATUS. DEFAULT's typed and bracket executions jointly cover one row, not two. These receipts do not certify the unexecuted matrix, full CI, upstream merge, or any seat upgrade.

Product/runtime: `65efc50fd0218b5b402ce5aa649b986b7f6e1abe`.
Harness: `a2cdc5a2301ca110c50cb293941fe693b10021f4`.
Corpus: `~/i_have_a_pet_human/scratch/proofs-65efc50f`.
Published all.sha256: `c1266a8263d964d38380795b453a63aef42ba92b19c6aeedc80a3b9c2bb74d98`.

## Custody and scope

- Independently recomputed all 883 listed file digests and the manifest digest; all match. This proves custody against Gloss's published manifest, not independent live acquisition.
- All 24 runner metadata records bind the exact product and harness. There are 23 live executions (DEFAULT has two forms) and one offline OBS-STATUS execution. All effective exits are zero, but verdicts below are based on evidence and contracts, not exits alone.
- The 48 frozen manifest/scenario copies match both their declared digests and immutable harness Git blobs. All 24 harness provenance records and runner-script hashes agree with that Git revision. Live readiness receipts match their declared digests and bind authenticated readiness to this candidate/runtime/harness.
- Nineteen saved trace/correlation pairs have distinct trace IDs. Saved span identities, chains, accepted-entry/fire topology and recorded fingerprints agree. Work/fire spans are siblings under the typed tool span; delegate fires are children of delegate dispatch spans. CD2 uses its row-scoped authoritative lifecycle/topology receipt instead of the generic trace pair. Its digest and identity fields match.
- No supplied script, model, Gateway, fixture or test was executed by Cael. No producer artifact was rewritten, canonical index folded, or deployment authorized. CD2/readiness signatures are preserved producer acquisition attestations; this offline review did not obtain the signing credential or independently recompute HMACs.

## Decisions and limitations

- **CW3: manual acceptance supplied here.** Exact run `20261227T092820Z-r-cw-3-1f4e13e3`, matrix `20261227T092818Z-a2cdc5a2301c-1f4e13e3`, trace `f2689787a3698f04a8e26a0f99d8a516`, chain `7e816d34-e855-42a7-89a4-a93ab2b33b54`. Review-source digests match; distinct work/fire spans are OK, share the recorded continue_work tool parent, and agree on reason.present, length64 and hash `70a22de46835414f`. Public execution evidence/trace/log scans and the saved helper review support redaction acceptance. The nonce is intentionally removed: the rendered-reason fingerprint cannot be independently recomputed offline. This closes this run's manual review debt within that limit. Original PARTIAL files remain untouched.
- **DEFAULT: both forms accepted together.** Typed run `20261227T092544Z-r-cd-model-default-20e54dae` and bracket run `20261227T093911Z-r-cd-model-default-bracket-8f1bbed7` bind to the same product/harness. Omitted override, selected/served Sonnet-5 observations, child receipts and fresh-token return agree. Bracket observations are bound to its own turn, not an earlier sentinel. Equality with the runtime default cannot by itself distinguish inheritance from fallback to that same model.
- **CD3 accepted:** observed context fill77%, accepted compaction, staged lifeboat release, child-minted token and parent return are bound. The empty/null handleSummary snapshot is not substituted for the reconciled VU evidence.
- **CD4 accepted:** primed target receives the minted result; dispatching parent does not. **CD-TOKEN accepted behaviorally:** fresh delegate-minted return reaches its origin; no stronger internal delivery-row-to-run join is asserted.
- **CW-TOKEN accepted behaviorally with a projection limit:** child-only hop2 evidence, absence of typed continue_work substitution, parent reproduction and journal work-wake agree. Saved trace contains the collector-identified tool span and a single work/fire pair with the same chain and parent. The pinned public trace projector intentionally removes `sessions_spawn` from tool attributes; its tool name and search uniqueness remain collector attestations, not independently recoverable attributes in the public trace. Origin/session identity is not encoded in those continuation spans. No stronger identity or provenance claim follows.
- **CW4 accepted:** three scheduled hops and final done, plus saved three-hop tool/work ancestry. **Self-continuation:** child continuation acceptance/hop2 execution and spawned-child parent return are covered; do not claim hop2 output itself was delivered to the parent.
- **OBS1 accepted:** pinned scenario reads the saved session_status result while a delegate is pending, with build/context/continuation/route checks. It does not rely on the model saying it saw a status card. Config rows cover authenticated config.get observations only. Model override rows cover the tested two model choices, not all providers.
- **RC1 accepted for its guard contract. RC2 accepted only as HONEST-LIMIT:** the invocation-bound result measured1% against70% and refused compaction. RC2 proves neither accepted compaction nor a post-compaction path.
- **OBS-STATUS accepted offline:** its source digest independently matches `src/status/status-session-lines.ts` at this exact product Git object. It covers active-line rendering and clean-session omission, not a live Gateway status turn.
- **CW5/CW6 accepted only as PARTIAL.** Both fixture checks passed and candidate package/lockfile digests match exact product Git objects. The pinned manifests impose process-local PARTIAL ceilings. Required exact-head preflight receipts and live boundary trace/correlation receipts are absent; no missing receipt is inferred from fixture success. Host toolchains are not hermetic.

## Cleanup attribution

The saved fixture cleanup receipts report disposable worktrees removed, tracked source clean, and no production config/state mutation. Gloss reports the emeric-nuc proof Gateway stopped at09:52Z with processes gone and port free, old builds/state/receipts retained. Those are producer/host-owner operational reports, not Cael's fresh remote verification. This review changes no cleanup, retry, host-use or seat authority.

`AUDIT.json` retains per-execution identity, exact run IDs, evidence, independent checks, trace IDs and dispositions. Its DEFAULT bracket leg is recorded separately for auditability but coalesced in the distinct-row total above. Raw producer results remain authoritative historical bytes.
