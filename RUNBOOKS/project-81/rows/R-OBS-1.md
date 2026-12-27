# R-OBS-1 row runbook

Status-card observability row. It creates a disposable session by default, has the agent elect one silent `continue_delegate` that does no work, then call `session_status` in the same turn. The harness reads the saved card itself and checks four lines: the candidate's commit, context usage, the continuation chain, and the active route.

The delegate comes first because the card shows a `🔄 Continuation:` line only while something is pending or has run. Until 26 December 2026 the row used an idle session and asked the model whether the chain was visible. The card never had the line, and the model answered yes on two builds and no on a third. Those earlier passes say nothing about the chain line.

## Safety

- `mutates: false`
- one silent delegate in the disposable session, 30 seconds later, that does no work
- no config mutation
- no gateway restart
- no compaction request
- same-session safe when using disposable sessions

## Dry run

```bash
cd tools/k6-proofs
./scripts/run-proofs.sh --dry-run R-OBS-1 <candidate-sha>
```

## Live candidate run

```bash
cd tools/k6-proofs
OPENCLAW_CREATE_DISPOSABLE_SESSION=true \
OPENCLAW_GATEWAY_TOKEN=*** \
  ./scripts/run-proofs.sh --live R-OBS-1 <candidate-sha>
```

The scenario writes candidate artifacts under the configured proof output root. Candidate artifacts are not canonical proof verdicts until reviewed/folded.

## Required receipts

- `seat-readiness.json`
- `row-manifest.json`
- `k6.log`
- `evidence.jsonl`
- `run-result.json`
- `r-obs-1-summary.json`

PASS-candidate requires, in the first `session_status` result after the scheduled delegate in the same run:

```text
🦞 OpenClaw <version> (<candidate commit>)
📚 Context: <used>/<limit>
🔄 Continuation: chain <n>/<max> | <1 or more> delegates pending
Route context: an active channel
```

The `OBS1-STATUS <nonce> DONE` reply only tells the harness that the turn is over. What the agent says about the card is not read.

## Review notes

The historical manual row also attached Tempo JSON for `session_status`. The k6 candidate row records trace id when the gateway exposes one, but a null trace id is review debt only if the manifest requires trace JSON; do not synthesize trace debt when no trace id was emitted.
