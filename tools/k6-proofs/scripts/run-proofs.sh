#!/usr/bin/env bash
#
# Seat-aware row-list runner for Project 81 / k6-proofs
# References: #178 / #106 / #119 / #179 / #403 / #495 / #496
#
# Usage:
#   cd tools/k6-proofs
#   ./scripts/run-proofs.sh [--dry-run] [--out-dir /tmp/k6-proof-runs] \
#     [--docs-ref <40-hex>] [--token-budget <tokens>] [R-CD-2,R-CD-4] [candidate_sha]
# --offline-only executes an explicit offline/source-contract selection without
# Gateway readiness, deployed runtime, session, journal or Tempo claims. It
# rejects live controls and credentials; source contracts still fetch exact SHA.
#
# A live run binds itself to one immutable docs/harness commit before any row
# fires. --docs-ref (or OPENCLAW_PROOFS_DOCS_REF) is resolved and frozen once at
# startup; ambient HEAD is never re-read after rows have run.
#
# --token-budget (or OPENCLAW_PROOFS_TOKEN_BUDGET) sets a token budget for the
# model tokens this run's sessions consume on the target gateway. Empty means no
# budget. With one, a live run reads usage before any row and refuses to start
# if it cannot (BUDGET-UNENFORCEABLE, exit 80), then scripts/token-budget-meter.mjs
# polls at a fixed interval during and between rows; at the budget the running k6 row is
# stopped, the remaining rows are not run, and token-budget-receipt.json records
# every reading (BUDGET-ABORT, exit 79). No retry is ever made.
# At the trip, scripts/token-budget-abort.mjs calls sessions.abort once on each
# session this run provably created (each budgeted row's k6 logs an ownership
# record when its sessions.create is answered) and on their descendants, never
# on any other session, then the meter keeps reading through a drain window.
# It is a cutoff, not a hard ceiling: the receipt reports the observed
# overshoot, and the maximum possible overshoot as unknown / unbounded.

set -euo pipefail

ORIGINAL_ARGS=("$@")

RUNNER_SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RUNNER_SCRIPT_PATH="$RUNNER_SCRIPT_DIR/$(basename "${BASH_SOURCE[0]}")"
# The operator's checkout. Identity is always verified against this tree, even
# when this process is the re-executed snapshot copy of the runner.
if [[ -n "${OPENCLAW_PROOFS_ORIGIN_ROOT:-}" ]]; then
  REPO_ROOT="$OPENCLAW_PROOFS_ORIGIN_ROOT"
else
  REPO_ROOT="$(cd "$RUNNER_SCRIPT_DIR/../../.." && pwd)"
fi
PROOFS_TOOL_RELPATH="tools/k6-proofs"
# Every tree whose bytes a row can consume: the harness itself, the proof corpus
# that static rows read, and the workflow the catalog validators parse.
HARNESS_VERIFIED_PATHS=("tools/k6-proofs" "PROOFS" ".github")
# The tree harness components are executed from. For a live run this is replaced
# by an immutable snapshot of the approved docs ref (see bind_execution_roots).
EXEC_ROOT="$REPO_ROOT"
SCRIPT_DIR="$RUNNER_SCRIPT_DIR"
PROOFS_DIR="$(cd "$RUNNER_SCRIPT_DIR/.." && pwd)"
# Only ever set for a snapshot THIS process created, or one whose handoff has
# been fully authenticated. The EXIT trap removes it recursively, so an
# unauthenticated claimed path must never reach this variable.
HARNESS_SNAPSHOT_ROOT=""
HARNESS_SNAPSHOT_SENTINEL=".openclaw-harness-snapshot"
# Infrastructure exit code (EX_CONFIG). It is deliberately distinct from a row's
# effective exit code so a harness setup failure can never be read as a product
# verdict.
HARNESS_INFRA_EXIT=78
# Token-budget outcomes, distinct from the infrastructure exit and from any row's
# effective exit code: the counter stopped the run, or could not be read at all.
BUDGET_ABORT_EXIT=79
BUDGET_UNENFORCEABLE_EXIT=80
CATALOG_CHECKS=(check-manifest-scenarios.mjs check-scenario-alignment.mjs check-proof-row-manifests.mjs check-telemetry-contracts.mjs)

# Point every executed harness component at the current execution root.
bind_execution_roots() {
  PROOFS_DIR="$EXEC_ROOT/$PROOFS_TOOL_RELPATH"
  SCRIPT_DIR="$PROOFS_DIR/scripts"
  EVIDENCE_EXTRACTOR="$SCRIPT_DIR/extract-k6-evidence.mjs"
  CONTINUATION_TRACE_COLLECTOR="$SCRIPT_DIR/collect-continuation-trace.mjs"
  TRACE_REQUIREMENT_CLI="$SCRIPT_DIR/continuation-trace-requirement.mjs"
  R_CD_2_RECEIPT_RESOLVER="$SCRIPT_DIR/resolve-r-cd-2-authoritative-receipt.mjs"
  ARTIFACT_SANITIZER="$SCRIPT_DIR/sanitize-k6-artifacts.mjs"
  CANDIDATE_RESULT_VALIDATOR="$SCRIPT_DIR/validate-candidate-run-result.mjs"
  INTERRUPTED_RESULT_WRITER="$SCRIPT_DIR/write-interrupted-run-result.mjs"
  R_CD_TOKEN_RECEIPT_RESOLVER="$SCRIPT_DIR/resolve-r-cd-token-authoritative-receipt.mjs"
  R_CW_3_REVIEW_HELPER="$SCRIPT_DIR/review-r-cw-3-reason-telemetry.mjs"
}
bind_execution_roots
PRIVATE_K6_LOG=""
PRIVATE_EVIDENCE_FILE=""
PRIVATE_GATEWAY_LOG=""
PRIVATE_SEAT_READINESS=""
SOURCE_CONTRACT_FILE=""
ACTIVE_TOKEN_RUN_DIR=""
ACTIVE_TOKEN_PHASE=""
ACTIVE_TOKEN_ATTEMPT_HASH=""
ACTIVE_TOKEN_NONCE_HASH=""
ACTIVE_TOKEN_CAUSE="runner-exit-before-terminal-result"

cleanup_private_artifacts() {
  rm -f \
    "${PRIVATE_K6_LOG:-}" \
    "${PRIVATE_EVIDENCE_FILE:-}" \
    "${PRIVATE_GATEWAY_LOG:-}" \
    "${PRIVATE_SEAT_READINESS:-}" \
    "${CATALOG_PREFLIGHT_RAW_FILE:-}" \
    "${SOURCE_CONTRACT_FILE:-}"
  if [[ -n "${HARNESS_SNAPSHOT_ROOT:-}" ]]; then rm -rf "$HARNESS_SNAPSHOT_ROOT"; fi
  if [[ -n "${BUDGET_DIR:-}" ]]; then rm -rf "$BUDGET_DIR"; fi
}

finalize_interrupted_token_run() {
  local exit_code=$?
  # A cancelled workflow sends SIGTERM seconds after SIGINT; a second signal
  # must not cut this exit path short before its receipts are written.
  trap '' INT TERM
  # A row's k6 runs in the background while a budget is armed, so an exit from
  # anywhere stops it first, before any receipt describes the run.
  if [[ -n "${K6_PID:-}" ]]; then stop_k6_row 25 || true; fi
  # ACTIVE_TOKEN_RUN_DIR is cleared only after the row's entire terminal packet
  # is complete.  If it is still set, even an already-created run-result may be
  # truncated or pre-terminal and must be superseded fail-closed.
  if [[ -n "${ACTIVE_TOKEN_RUN_DIR:-}" ]]; then
    if ! node "$INTERRUPTED_RESULT_WRITER" \
      --run-dir "$ACTIVE_TOKEN_RUN_DIR" \
      --row R-CD-TOKEN \
      --candidate-sha "$OPENCLAW_CANDIDATE_SHA" \
      --runtime-sha "$OPENCLAW_RUNTIME_BUILD_SHA" \
      --attempt-hash "$ACTIVE_TOKEN_ATTEMPT_HASH" \
      --nonce-hash "$ACTIVE_TOKEN_NONCE_HASH" \
      --phase "${ACTIVE_TOKEN_PHASE:-unknown}" \
      --cause "${ACTIVE_TOKEN_CAUSE:-runner-exit-before-terminal-result}"; then
      echo "[R-CD-TOKEN] ERROR: failed to persist interruption receipt at $ACTIVE_TOKEN_RUN_DIR" >&2
    fi
  fi
  # An interrupted run (a cancelled workflow gets seconds, not minutes) gives
  # the meter only a short wait for its last reading before the receipt.
  if [[ "${TOKEN_BUDGET_ARMED:-false}" == "true" && "${BUDGET_RECEIPT_WRITTEN:-false}" != "true" ]]; then
    BUDGET_STOP_WAIT_SECONDS=2
    stop_token_budget_meter || true
    # A cutoff already made keeps its record; its drain window was cut short.
    if [[ "${BUDGET_CUTOFF_DONE:-false}" == "true" && ! -s "${BUDGET_DRAIN_DOC:-}" ]]; then
      BUDGET_DRAIN_METERED=false
      BUDGET_DRAIN_REASON="runner-interrupted"
      write_token_budget_drain || true
    fi
    write_token_budget_receipt "RUN-INTERRUPTED" "$exit_code" "runner-exited-before-the-matrix-finished" || true
  fi
  if [[ -n "${METER_PID:-}" ]]; then kill -KILL "$METER_PID" 2>/dev/null || true; fi
  cleanup_private_artifacts
  return "$exit_code"
}
trap finalize_interrupted_token_run EXIT
trap 'ACTIVE_TOKEN_CAUSE=signal-int; exit 130' INT
trap 'ACTIVE_TOKEN_CAUSE=signal-term; exit 143' TERM

DRY_RUN=true
OFFLINE_ONLY=false
EXPLICIT_OTHER_MODE=false
SESSION_FLAG=false
ROWS=""
CANDIDATE_SHA=""
DOCS_REF_INPUT="${OPENCLAW_PROOFS_DOCS_REF:-}"
DOCS_REF=""
DOCS_REF_SOURCE="none"
DOCS_REPOSITORY=""
HARNESS_IDENTITY_VERIFIED=false
ROW_SELECTION_JSON='[]'
PROVISIONAL_RUN_DIR=""
ROWS_DISPATCHED=0
ROWS_TERMINAL_PRE_DISPATCH=0
MATRIX_EXIT_CODE=0
declare -a MATRIX_ROW_FAILURES=()
MATRIX_NONCE=""
declare -A ROW_MANIFEST_RELPATH=()
declare -A ROW_MANIFEST_SHA256=()
declare -A ROW_SCENARIO_RELPATH=()
declare -A ROW_SCENARIO_SHA256=()
SESSION_SELECTOR="discord-channel:1466192485440164011"
OUT_ROOT="${K6_PROOF_OUT_DIR:-/tmp/k6-proof-runs}"
# Token budget (see the usage header). The flag wins over the environment; a
# flag given with no value is malformed, never "no budget".
TOKEN_BUDGET_INPUT="${OPENCLAW_PROOFS_TOKEN_BUDGET:-}"
TOKEN_BUDGET_FLAG_SEEN=false
TOKEN_BUDGET=""
TOKEN_BUDGET_ENABLED=false
TOKEN_BUDGET_ARMED=false
BUDGET_DIR=""
BUDGET_STATE=""
BUDGET_TRIP_FLAG=""
BUDGET_RECEIPT_WRITTEN=false
BUDGET_RUNNER_TRIP=""
BUDGET_RUNNER_TRIP_AT=""
BUDGET_STOPPED_ROW=""
BUDGET_STOPPED_AT=""
BUDGET_VERDICT=""
BUDGET_STALE_SECONDS=35
BUDGET_STOP_WAIT_SECONDS=45
BUDGET_LAST_STALE_CHECK=0
# The cutoff at the trip (scripts/token-budget-abort.mjs) and the drain after it.
BUDGET_LEDGER=""
BUDGET_BASELINE_SESSIONS=""
BUDGET_ABORT_DOC=""
BUDGET_DRAIN_DOC=""
BUDGET_ABORT_MARK=""
BUDGET_CUTOFF_DONE=false
BUDGET_CUTOFF_ENDED_AT=""
BUDGET_CUTOFF_ENDED_MS=0
BUDGET_DRAIN_SECONDS="${OPENCLAW_PROOFS_TOKEN_BUDGET_DRAIN_SECONDS:-120}"
TOKEN_BUDGET_GUARD="cutoff, not a hard ceiling"
BUDGET_DRAIN_METERED=false
BUDGET_DRAIN_REASON=""
# Only a budgeted run issues an ownership tag (arm_token_budget); one inherited
# from the caller would make an unbudgeted run's k6 log ownership records.
unset OPENCLAW_PROOFS_OWNERSHIP_TAG
METER_PID=""
K6_PID=""
declare -A BUDGET_ROW_STATUS=()

while [[ "$#" -gt 0 ]]; do
  case $1 in
    --offline-only) OFFLINE_ONLY=true; DRY_RUN=false; shift ;;
    --dry-run) EXPLICIT_OTHER_MODE=true; DRY_RUN=true; shift ;;
    --live) EXPLICIT_OTHER_MODE=true; DRY_RUN=false; shift ;;
    --session) SESSION_FLAG=true; SESSION_SELECTOR="$2"; shift 2 ;;
    --out-dir) OUT_ROOT="$2"; shift 2 ;;
    --docs-ref) DOCS_REF_INPUT="$2"; shift 2 ;;
    --token-budget)
      TOKEN_BUDGET_FLAG_SEEN=true
      if [[ "$#" -lt 2 ]]; then TOKEN_BUDGET_INPUT=""; shift; else TOKEN_BUDGET_INPUT="$2"; shift 2; fi
      ;;
    *)
      if [[ -z "$ROWS" ]]; then
        ROWS="$1"
      elif [[ -z "$CANDIDATE_SHA" ]]; then
        CANDIDATE_SHA="$1"
      else
        echo "Unknown argument: $1"
        exit 1
      fi
      shift
      ;;
  esac
done

if [[ -z "$ROWS" ]]; then
  echo "Error: must specify comma-separated list of rows (e.g. R-CD-2,R-CD-4) or 'all'."
  exit 1
fi

RUN_MODE="live"
if [[ "$DRY_RUN" == "true" ]]; then RUN_MODE="dry-run"; fi
if [[ "$OFFLINE_ONLY" == "true" ]]; then RUN_MODE="offline-only"; DRY_RUN=false; fi
ROW_SELECTION_JSON="$(printf '%s' "$ROWS" | jq -R 'split(",") | map(ascii_upcase)')"

mkdir -p "$OUT_ROOT"
OUT_ROOT="$(cd "$OUT_ROOT" && pwd)"
# A reused artifact root must not carry an earlier run's budget verdict.
rm -f "$OUT_ROOT/token-budget-receipt.json"
# The runner owns its own harness root. Row/scenario/manifest lookups are always
# relative to tools/k6-proofs, never to an ambient caller working directory.
cd "$PROOFS_DIR"

# Identity git calls must describe the real object store. refs/replace/* is
# honoured by default, so an ambient replacement object could let `rev-parse
# HEAD` report the approved SHA while `show`/`cat-file` served different bytes.
# Ambient GIT_DIR/GIT_WORK_TREE style overrides are cleared for the same reason.
harness_git() {
  env \
    -u GIT_DIR \
    -u GIT_WORK_TREE \
    -u GIT_INDEX_FILE \
    -u GIT_OBJECT_DIRECTORY \
    -u GIT_ALTERNATE_OBJECT_DIRECTORIES \
    -u GIT_COMMON_DIR \
    -u GIT_CEILING_DIRECTORIES \
    GIT_NO_REPLACE_OBJECTS=1 \
    git --no-replace-objects -C "$REPO_ROOT" "$@"
}

# Catalog code is executed by this runner, so it is run with an explicit minimal
# environment rather than an inherited one: no credential of any kind (gateway,
# provider, cloud, registry) can reach it, whatever it does. For a live run the
# harness identity gate has already proven these validators are the approved
# committed bytes.
run_with_minimal_env() {
  env -i \
    PATH="$PATH" \
    LANG="${LANG:-C}" \
    LC_ALL="${LC_ALL:-C}" \
    TMPDIR="${TMPDIR:-/tmp}" \
    "$@"
}

fetch_source_contract() {
  if [[ "$OFFLINE_ONLY" == "true" ]]; then
    # No curl config, ambient credentials, proxies or protocol-changing redirects.
    run_with_minimal_env curl -q --proto '=https' --proto-redir '=https' --fail --silent --show-error --location --max-time 20 "$1"
  else
    curl --fail --silent --show-error --location --max-time 20 "$1"
  fi
}

# Replace local filesystem locations with stable placeholders before any
# captured text becomes a public artifact.
scrub_public_text() {
  node -e '
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { data += chunk; });
    process.stdin.on("end", () => {
      const replacements = [
        [process.argv[4], "<harness>"],
        [process.argv[1], "<repo-root>"],
        [process.argv[2], "<out-root>"],
        [process.argv[3], "<home>"],
      ];
      let out = data;
      for (const [value, placeholder] of replacements) {
        if (value && value.length > 4) out = out.split(value).join(placeholder);
      }
      process.stdout.write(out);
    });
  ' "$REPO_ROOT" "$OUT_ROOT" "${HOME:-}" "${EXEC_ROOT:-}"
}

# One harness infrastructure receipt, written instead of any per-row product
# verdict. A catalog/identity failure is a setup fault: no row may execute, and
# nothing here may be read as candidate behavior. Only validated values reach
# this receipt: rejected operator input is recorded as "malformed", never echoed.
write_harness_control_receipt() {
  local stage="$1"
  local reason="$2"
  local detail_json="${3:-null}"
  local recorded_at
  recorded_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  mkdir -p "$OUT_ROOT"
  jq -n \
    --arg stage "$stage" \
    --arg reason "$reason" \
    --arg mode "$RUN_MODE" \
    --arg docsRef "$DOCS_REF" \
    --arg docsRefInput "$(safe_sha_or_marker "$DOCS_REF_INPUT")" \
    --arg candidate "$(safe_sha_or_marker "${OPENCLAW_CANDIDATE_SHA:-}")" \
    --arg repository "$(safe_repository_or_marker "$DOCS_REPOSITORY")" \
    --arg recordedAt "$recorded_at" \
    --argjson exitCode "$HARNESS_INFRA_EXIT" \
    --argjson rowsExecuted "${ROWS_DISPATCHED:-0}" \
    --argjson rowsTerminatedPreDispatch "${ROWS_TERMINAL_PRE_DISPATCH:-0}" \
    --argjson rowSelection "$(safe_row_selection_json)" \
    --argjson detail "$detail_json" \
    '{
      schema: "openclaw.k6.harness-control-receipt.v1",
      classification: "harness-infrastructure",
      ok: false,
      stage: $stage,
      reason: $reason,
      mode: $mode,
      docsRef: (if $docsRef == "" then null else $docsRef end),
      docsRefRequested: (if $docsRefInput == "" then null else $docsRefInput end),
      candidateSha: (if $candidate == "" then null else $candidate end),
      repository: (if $repository == "" then null else $repository end),
      rowSelection: $rowSelection,
      rowsExecuted: $rowsExecuted,
      rowsTerminatedPreDispatch: $rowsTerminatedPreDispatch,
      rowVerdictsSynthesized: false,
      productVerdict: null,
      exitCode: $exitCode,
      detail: $detail,
      recordedAt: $recordedAt
    }' > "$OUT_ROOT/harness-control-receipt.json"
  echo "HARNESS INFRASTRUCTURE FAILURE [$stage]: $reason" >&2
  echo "CONTROL RECEIPT: $OUT_ROOT/harness-control-receipt.json" >&2
  echo "k6 dispatches before this failure: ${ROWS_DISPATCHED:-0}; pre-dispatch terminal results: ${ROWS_TERMINAL_PRE_DISPATCH:-0}. No per-row candidate verdict was synthesized." >&2
}

safe_sha_or_marker() {
  if [[ "$1" =~ ^[0-9a-f]{40}$ ]]; then printf '%s' "$1"
  elif [[ -n "$1" ]]; then printf 'malformed'
  fi
}

safe_repository_or_marker() {
  if [[ "$1" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then printf '%s' "$1"
  elif [[ -n "$1" ]]; then printf 'malformed'
  fi
}

safe_row_id_or_marker() {
  local row_pattern='^[A-Z0-9][A-Z0-9._-]*$'
  if [[ "$1" =~ $row_pattern ]]; then printf '%s' "$1"
  elif [[ -n "$1" ]]; then printf 'malformed'
  fi
}

safe_row_selection_json() {
  jq -c 'map(if test("^[A-Z0-9][A-Z0-9._-]*$") then . else "malformed" end)' <<< "$ROW_SELECTION_JSON"
}

# Product version stamps are public, but they come from external process output.
# Anything that is not an exact SHA or a conservative version string is withheld.
safe_runtime_stamp() {
  local sha_pattern='^[0-9a-f]{40}$'
  local version_pattern='^[A-Za-z0-9][A-Za-z0-9 ()._-]*$'
  if [[ "$1" =~ $sha_pattern || "$1" =~ $version_pattern ]]; then printf '%s' "$1"
  elif [[ -n "$1" ]]; then printf 'unverified'
  fi
}

fail_harness() {
  # A pre-execution infrastructure failure can happen after a run directory was
  # created but before the row dispatched. That directory holds no candidate
  # evidence, so it is removed and the interruption writer is disarmed: the
  # control receipt's rowsExecuted:0 must stay literally true.
  if [[ -n "${PROVISIONAL_RUN_DIR:-}" ]]; then
    rm -rf "$PROVISIONAL_RUN_DIR"
    PROVISIONAL_RUN_DIR=""
  fi
  ACTIVE_TOKEN_RUN_DIR=""
  write_harness_control_receipt "$1" "$2" "${3:-null}"
  exit "$HARNESS_INFRA_EXIT"
}

# ---------------------------------------------------------------------------
# Token budget (🌊's ruling, Discord 1573082087307616310)
# ---------------------------------------------------------------------------
# scripts/token-budget-meter.mjs reads usage and keeps the ledger
# (lib/token-budget.mjs has the source, scope and stop rules). This runner owns
# the matrix side: it refuses to start without a readable baseline, checks the
# meter's trip flag and liveness while a row's k6 runs and before each row,
# stops the running k6 row at a trip, and writes the one public receipt.

# Every selected row with the status this runner gave it, in selection order.
# A row never reached gets the verdict's default status.
token_budget_rows_json() {
  local default_status="$1" statuses='{}' row
  for row in "${!BUDGET_ROW_STATUS[@]}"; do
    statuses="$(jq -cn --argjson acc "$statuses" --arg row "$row" --arg status "${BUDGET_ROW_STATUS[$row]}" '$acc + {($row): $status}')"
  done
  jq -c --argjson statuses "$statuses" --arg fallback "$default_status" \
    'map({row: ., status: ($statuses[.] // $fallback)})' <<< "$(safe_row_selection_json)"
}

# token-budget-receipt.json: the meter's public state (every reading with its
# time, the baseline, the trip, the measured cadence), the cutoff's abort
# document, the overshoot (observed, and the maximum possible, which this guard
# never bounds), plus this runner's facts.
write_token_budget_receipt() {
  local verdict="$1" exit_code="$2" reason="${3:-}" default_status runner_trip='null' receipt="$OUT_ROOT/token-budget-receipt.json"
  # The meter state holds every reading, far past one 128 KiB argument on a
  # long run, so jq reads it from its file.
  local state_doc=(--argjson stateDoc '[]')
  local abort_doc=(--argjson abortDoc '[]')
  local overshoot_doc=(--argjson overshootDoc '[]')
  case "$verdict" in
    BUDGET-ABORT) default_status="not-run (budget)" ;;
    BUDGET-UNENFORCEABLE) default_status="not-run (budget-unenforceable)" ;;
    NOT-ENFORCED-DRY-RUN) default_status="dry-run" ;;
    RUN-INTERRUPTED) default_status="not-run (runner-exited)" ;;
    *) default_status="not-run" ;;
  esac
  if [[ -n "$BUDGET_STATE" && -s "$BUDGET_STATE" ]] && jq -e 'type == "object"' "$BUDGET_STATE" >/dev/null 2>&1; then
    state_doc=(--slurpfile stateDoc "$BUDGET_STATE")
    local overshoot_args=(overshoot --state "$BUDGET_STATE" --cutoff-started "$BUDGET_CUTOFF_DONE")
    if [[ -s "$BUDGET_ABORT_DOC" ]]; then overshoot_args+=(--abort "$BUDGET_ABORT_DOC"); fi
    if [[ -s "$BUDGET_DRAIN_DOC" ]]; then overshoot_args+=(--drain "$BUDGET_DRAIN_DOC"); fi
    if node "$SCRIPT_DIR/token-budget-abort.mjs" "${overshoot_args[@]}" > "$BUDGET_DIR/overshoot.json" 2>/dev/null \
      && jq -e 'type == "object"' "$BUDGET_DIR/overshoot.json" >/dev/null 2>&1; then
      overshoot_doc=(--slurpfile overshootDoc "$BUDGET_DIR/overshoot.json")
    fi
  fi
  if [[ -n "$BUDGET_ABORT_DOC" && -s "$BUDGET_ABORT_DOC" ]] && jq -e 'type == "object"' "$BUDGET_ABORT_DOC" >/dev/null 2>&1; then
    abort_doc=(--slurpfile abortDoc "$BUDGET_ABORT_DOC")
  fi
  if [[ -n "$BUDGET_RUNNER_TRIP" ]]; then
    runner_trip="$(jq -cn --arg reason "$BUDGET_RUNNER_TRIP" --arg at "$BUDGET_RUNNER_TRIP_AT" '{reason:$reason, at:$at}')"
  fi
  mkdir -p "$OUT_ROOT"
  if ! jq -n \
    --arg verdict "$verdict" \
    --arg reason "$reason" \
    --argjson exitCode "$exit_code" \
    --arg budget "$TOKEN_BUDGET" \
    --arg budgetInput "$(if [[ -n "$TOKEN_BUDGET_INPUT" || "$TOKEN_BUDGET_FLAG_SEEN" == true ]] && [[ -z "$TOKEN_BUDGET" ]]; then printf 'malformed'; fi)" \
    --arg mode "$RUN_MODE" \
    --arg matrixId "${MATRIX_ID:-}" \
    --arg docsRef "$DOCS_REF" \
    --arg candidate "$(safe_sha_or_marker "${OPENCLAW_CANDIDATE_SHA:-}")" \
    --arg stoppedRow "$BUDGET_STOPPED_ROW" \
    --arg stoppedAt "$BUDGET_STOPPED_AT" \
    --arg recordedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --arg guard "$TOKEN_BUDGET_GUARD" \
    --arg cutoffDone "$BUDGET_CUTOFF_DONE" \
    "${state_doc[@]}" \
    "${abort_doc[@]}" \
    "${overshoot_doc[@]}" \
    --argjson runnerTrip "$runner_trip" \
    --argjson rows "$(token_budget_rows_json "$default_status")" \
    '($stateDoc[0] // null) as $state | ($abortDoc[0] // null) as $abort | ($overshootDoc[0] // null) as $overshoot |
    # What the cutoff did, from its own record; never what it set out to do.
    def cutoff_text($subject):
      if $abort == null then
        (if $cutoffDone == "true" then "\($subject) left no record, so sessions may have been aborted" else "no cutoff was made" end)
      elif ($abort.phase // "done") == "aborting" then
        "\($subject) left no complete record (it stopped while aborting \($abort.sessions | length) owned session(s)), so sessions may have been aborted"
      elif ($abort.phase // "done") != "done" then "\($subject) stopped while \($abort.phase), before any abort call"
      elif $abort.attempted != true then "no abort was attempted (\($abort.reason))"
      elif ($abort.ownership // {}) | has("rowsListed") and .rowsListed == null then
        "\($subject) could not decide ownership (\($abort.error // "unknown")), so no session was aborted"
      else
        "\($subject) aborted \($abort.counts.aborted) of \($abort.counts.owned) owned session(s)" +
        ([ (if $abort.counts.noActiveRun > 0 then "\($abort.counts.noActiveRun) no-active-run" else empty end),
           (if $abort.counts.acknowledged > 0 then "\($abort.counts.acknowledged) acknowledged" else empty end),
           (if ($abort.counts.partial // 0) > 0 then "\($abort.counts.partial) partial" else empty end),
           (if $abort.counts.refused > 0 then "\($abort.counts.refused) refused" else empty end),
           (if $abort.counts.failed > 0 then "\($abort.counts.failed) failed" else empty end),
           (if $abort.counts.notAttempted > 0 then "\($abort.counts.notAttempted) not attempted" else empty end),
           (if $abort.counts.skipped > 0 then "\($abort.counts.skipped) skipped" else empty end) ]
          | if length > 0 then " (" + join(", ") + ")" else "" end) +
        (if $abort.counts.ambiguous > 0 then " and left \($abort.counts.ambiguous) session(s) of ambiguous ownership alone" else "" end) +
        (if $abort.error then "; \($subject) stopped early: \($abort.error)" else "" end)
      end;
    {
      schema: "openclaw.k6.token-budget-receipt.v2",
      classification: "token-budget",
      guard: $guard,
      verdict: $verdict,
      verdictText: ($verdict + " (" + $guard + "): " + (
        if $verdict == "BUDGET-ABORT" then
          (if $runnerTrip != null then "the run was stopped when its token counter was lost (\($runnerTrip.reason))"
           else "the run was stopped after its token budget tripped (\($state.trip.reason // "unknown"))" end) +
          "; " + cutoff_text("the cutoff") +
          "; observed overshoot " + (($overshoot.observed.pastBudgetTokens // "unknown") | tostring) + " token(s) past the budget, " +
          (($overshoot.observed.postTripTokens // "unknown") | tostring) + " after the trip; maximum possible overshoot " +
          ($overshoot.maxPossible // "unknown / unbounded by this guard")
        elif $verdict == "WITHIN-BUDGET" then
          "the run finished below its token budget as metered; this guard stops a run at a trip, it never caps one"
        elif $verdict == "BUDGET-UNENFORCEABLE" then "the budget could not be enforced, so no row ran"
        elif $verdict == "NOT-ENFORCED-DRY-RUN" then "a dry run fires no row and is not metered"
        elif $verdict == "RUN-INTERRUPTED" then
          "the runner exited before the matrix finished" +
          (if $abort == null and $cutoffDone != "true" then "; no cutoff was made"
           else "; a cutoff was made at the trip before the interruption: " + cutoff_text("it") end)
        else "" end)),
      reason: (if $reason == "" then null else $reason end),
      exitCode: $exitCode,
      budget: (if $budget == "" then null else ($budget | tonumber) end),
      budgetInput: (if $budgetInput == "" then null else $budgetInput end),
      mode: $mode,
      matrixId: (if $matrixId == "" then null else $matrixId end),
      docsRef: (if $docsRef == "" then null else $docsRef end),
      candidateSha: (if $candidate == "" then null else $candidate end),
      countedTokens: ($state.countedTokens // null),
      source: ($state.source // null),
      pollIntervalMs: ($state.pollIntervalMs // null),
      readTimeoutMs: ($state.readTimeoutMs // null),
      meterPhase: ($state.phase // null),
      baseline: ($state.baseline // null),
      cumulative: ($state.cumulative // null),
      maxIncrement: ($state.maxIncrement // null),
      trip: ($state.trip // null),
      runnerTrip: $runnerTrip,
      stoppedRow: (if $stoppedRow == "" then null else {row: $stoppedRow, stoppedAt: $stoppedAt} end),
      cadence: ($state.cadence // null),
      readings: ($state.readings // []),
      sessions: ($state.sessions // []),
      abort: $abort,
      overshoot: $overshoot,
      rows: $rows,
      candidateOnly: true,
      recordedAt: $recordedAt
    }' > "$receipt.tmp"; then
    rm -f "$receipt.tmp"
    echo "TOKEN BUDGET: ERROR: the $verdict receipt could not be written" >&2
    return 1
  fi
  mv "$receipt.tmp" "$receipt"
  BUDGET_RECEIPT_WRITTEN=true
  echo "TOKEN BUDGET RECEIPT: $receipt ($verdict)"
}

refuse_token_budget() {
  local reason="$1"
  stop_token_budget_meter || true
  echo "TOKEN BUDGET: BUDGET-UNENFORCEABLE: $reason; no row was dispatched." >&2
  write_token_budget_receipt "BUDGET-UNENFORCEABLE" "$BUDGET_UNENFORCEABLE_EXIT" "$reason"
  exit "$BUDGET_UNENFORCEABLE_EXIT"
}

# Stop the meter: SIGTERM makes it take one last reading and exit.
stop_token_budget_meter() {
  [[ -n "${METER_PID:-}" ]] || return 0
  local waited=0
  if kill -0 "$METER_PID" 2>/dev/null; then
    kill -TERM "$METER_PID" 2>/dev/null || true
    while kill -0 "$METER_PID" 2>/dev/null && (( waited < BUDGET_STOP_WAIT_SECONDS * 10 )); do
      sleep 0.1
      waited=$((waited + 1))
    done
    kill -KILL "$METER_PID" 2>/dev/null || true
  fi
  wait "$METER_PID" 2>/dev/null || true
  METER_PID=""
}

# Start the meter and wait for its baseline. Anything but an armed meter is a
# refusal: no row may run against an unreadable counter.
arm_token_budget() {
  BUDGET_DIR="$(mktemp -d "${TMPDIR:-/tmp}/openclaw-k6-budget.XXXXXX")"
  chmod 700 "$BUDGET_DIR"
  BUDGET_STATE="$BUDGET_DIR/state.json"
  BUDGET_TRIP_FLAG="$BUDGET_DIR/tripped"
  # Private, like the whole directory: the ownership ledger the rows' k6 runs
  # feed, and the sessions that existed before the run, which the cutoff never
  # aborts.
  BUDGET_LEDGER="$BUDGET_DIR/owned-sessions.jsonl"
  BUDGET_BASELINE_SESSIONS="$BUDGET_DIR/baseline-sessions.json"
  BUDGET_ABORT_DOC="$BUDGET_DIR/abort.json"
  BUDGET_DRAIN_DOC="$BUDGET_DIR/drain.json"
  BUDGET_ABORT_MARK="$BUDGET_DIR/abort-mark"
  : > "$BUDGET_LEDGER"
  node "$SCRIPT_DIR/token-budget-meter.mjs" watch \
    --budget "$TOKEN_BUDGET" \
    --state "$BUDGET_STATE" \
    --trip-flag "$BUDGET_TRIP_FLAG" \
    --baseline-out "$BUDGET_BASELINE_SESSIONS" \
    --abort-mark "$BUDGET_ABORT_MARK" \
    --abort-doc "$BUDGET_ABORT_DOC" \
    --parent-pid "$$" \
    > "$BUDGET_DIR/meter.log" 2>&1 &
  METER_PID=$!
  local phase="" reason="" deadline=$((SECONDS + 150))
  while :; do
    if [[ -s "$BUDGET_STATE" ]]; then phase="$(jq -r '.phase // empty' "$BUDGET_STATE" 2>/dev/null || true)"; fi
    if [[ -n "$phase" && "$phase" != "baseline" ]]; then break; fi
    if ! kill -0 "$METER_PID" 2>/dev/null; then break; fi
    if (( SECONDS >= deadline )); then break; fi
    sleep 0.1
  done
  # "tripped" is armed too: the baseline was read and the first reading already tripped.
  if [[ "$phase" != "armed" && "$phase" != "tripped" ]]; then
    if [[ -s "$BUDGET_STATE" ]]; then reason="$(jq -r '.error // empty' "$BUDGET_STATE" 2>/dev/null || true)"; fi
    refuse_token_budget "${reason:-meter-did-not-arm}"
  fi
  # The cutoff cannot tell the run's sessions from a prince's without the
  # baseline listing, so a meter that armed without writing it is refused.
  if ! jq -e '.sessions | type == "array"' "$BUDGET_BASELINE_SESSIONS" >/dev/null 2>&1; then
    refuse_token_budget "baseline-sessions-unwritten"
  fi
  TOKEN_BUDGET_ARMED=true
  # Every budgeted row's k6 logs an ownership record, carrying this tag, for
  # each session its sessions.create was answered with (lib/session-ownership.mjs).
  # The tag never leaves this runner and its children, so no model can forge one.
  OPENCLAW_PROOFS_OWNERSHIP_TAG="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
  export OPENCLAW_PROOFS_OWNERSHIP_TAG
  local poll_ms timeout_ms
  poll_ms="$(jq -r '.pollIntervalMs' "$BUDGET_STATE")"
  timeout_ms="$(jq -r '.readTimeoutMs' "$BUDGET_STATE")"
  # A healthy meter rewrites its state after every reading: at worst one poll
  # interval plus one read timeout apart. Older than that plus a margin, it is lost.
  BUDGET_STALE_SECONDS=$(( (poll_ms + timeout_ms) / 1000 + 10 ))
  BUDGET_STOP_WAIT_SECONDS=$(( 2 * timeout_ms / 1000 + 5 ))
  echo "TOKEN BUDGET: armed at $TOKEN_BUDGET tokens; baseline read, polling every ${poll_ms} ms."
}

# True once the run must stop: the meter tripped, exited, or stopped writing.
token_budget_tripped() {
  [[ "$TOKEN_BUDGET_ARMED" == "true" ]] || return 1
  if [[ -n "$BUDGET_RUNNER_TRIP" || -e "$BUDGET_TRIP_FLAG" ]]; then return 0; fi
  # stop_token_budget_meter clears the pid: a meter the runner stopped itself
  # is not a lost one.
  [[ -n "${METER_PID:-}" ]] || return 1
  if ! kill -0 "$METER_PID" 2>/dev/null; then
    BUDGET_RUNNER_TRIP="meter-exited"
    BUDGET_RUNNER_TRIP_AT="$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)"
    return 0
  fi
  if (( EPOCHSECONDS - BUDGET_LAST_STALE_CHECK >= 1 )); then
    BUDGET_LAST_STALE_CHECK="$EPOCHSECONDS"
    local written
    written="$(stat -c %Y "$BUDGET_STATE" 2>/dev/null || echo 0)"
    if (( EPOCHSECONDS - written > BUDGET_STALE_SECONDS )); then
      BUDGET_RUNNER_TRIP="meter-stale"
      BUDGET_RUNNER_TRIP_AT="$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)"
      return 0
    fi
  fi
  return 1
}

# SIGTERM to the running row's k6 (it aborts the test and exits), then SIGKILL
# after a grace of $1 0.2 s steps (default 50: 10 s).
stop_k6_row() {
  local waited=0 steps="${1:-50}"
  kill -TERM "$K6_PID" 2>/dev/null || true
  while kill -0 "$K6_PID" 2>/dev/null && (( waited < steps )); do
    sleep 0.2
    waited=$((waited + 1))
  done
  kill -KILL "$K6_PID" 2>/dev/null || true
}

# Record a row's status for the receipt. An empty row id (an empty entry in the
# row list) is skipped as it always was, and must not abort the run here.
set_budget_row_status() {
  [[ -n "$1" ]] || return 0
  BUDGET_ROW_STATUS["$1"]="$2"
}

# After a budgeted row's k6 exits: keep the ownership records its k6 logged.
# A failed harvest only loses records, so the cutoff can abort less, never more.
harvest_token_budget_ownership() {
  [[ "$TOKEN_BUDGET_ARMED" == "true" && -n "$1" ]] || return 0
  if ! node "$SCRIPT_DIR/token-budget-abort.mjs" harvest \
    --log "$PRIVATE_K6_LOG" --row "$1" --ledger "$BUDGET_LEDGER" > /dev/null 2>> "$BUDGET_DIR/abort.log"; then
    echo "[$1] TOKEN BUDGET: WARNING: this row's ownership records could not be kept; the cutoff will not abort its sessions." >&2
  fi
}

# A trip found between a row's steps cuts off at once, not after the row's
# remaining post-processing (trace collection can take minutes).
token_budget_checkpoint() {
  if token_budget_tripped; then token_budget_cutoff; fi
}

# The cutoff, once, at the first trip (🌊's ruling, Discord 1573086211386384495):
# sessions.abort on each session the run provably owns, never on another, with
# no retry. Ambiguous ownership is logged and left alone. The run stops either way.
token_budget_cutoff() {
  [[ "$TOKEN_BUDGET_ARMED" == "true" && "$BUDGET_CUTOFF_DONE" != "true" ]] || return 0
  BUDGET_CUTOFF_DONE=true
  echo "TOKEN BUDGET CUTOFF ($TOKEN_BUDGET_GUARD): aborting only the sessions this run provably owns." >&2
  # --foreground: a signal to the runner's process group reaches the abort step
  # too, so a cancelled job is not held up by it; its phased record says how
  # far it got.
  if ! timeout --foreground 660 node "$SCRIPT_DIR/token-budget-abort.mjs" abort \
    --ledger "$BUDGET_LEDGER" \
    --baseline "$BUDGET_BASELINE_SESSIONS" \
    --out "$BUDGET_ABORT_DOC" > /dev/null 2>> "$BUDGET_DIR/abort.log"; then
    echo "TOKEN BUDGET CUTOFF: WARNING: the abort step did not finish cleanly." >&2
  fi
  BUDGET_CUTOFF_ENDED_MS="$(date +%s%3N)"
  BUDGET_CUTOFF_ENDED_AT="$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)"
  # The meter keeps the per-session totals as they stood before the first
  # reading that completed after this time (one begun before it straddles the
  # abort and counts after it), so the receipt can tell what grew after the
  # abort from what grew before it. It reads the abort document with the mark.
  # Written whole, then renamed, so the meter never reads it without its time.
  printf '%s\n' "$BUDGET_CUTOFF_ENDED_AT" > "$BUDGET_ABORT_MARK.tmp"
  mv -f "$BUDGET_ABORT_MARK.tmp" "$BUDGET_ABORT_MARK"
  if ! jq -e 'type == "object"' "$BUDGET_ABORT_DOC" >/dev/null 2>&1; then
    rm -f "$BUDGET_ABORT_DOC"
    echo "TOKEN BUDGET CUTOFF: no abort document was written; no session is known to have been aborted." >&2
    return 0
  fi
  jq -r '
    (if .attempted then empty else "TOKEN BUDGET CUTOFF: no abort attempted: \(.reason)" end),
    (if .error then "TOKEN BUDGET CUTOFF: \(.error)" else empty end),
    (if .phase == "aborting" then "TOKEN BUDGET CUTOFF: the abort step stopped while aborting; its record is incomplete, so sessions may have been aborted."
     elif .phase != "done" then "TOKEN BUDGET CUTOFF: the abort step stopped while \(.phase), before any abort call."
     else empty end),
    (if .phase == "done" and .attempted then "TOKEN BUDGET CUTOFF: \(.counts.owned) owned session(s): \(.counts.aborted) aborted, \(.counts.noActiveRun) no-active-run, \(.counts.partial) partial, \(.counts.refused) refused, \(.counts.failed) failed, \(.counts.notAttempted) not attempted, \(.counts.skipped) skipped; \(.abortCalls) abort call(s), no retry." else empty end),
    (.sessions[] | select(.outcome == "partial" or .outcome == "refused" or .outcome == "failed" or .outcome == "not-attempted" or .outcome == "skipped" or .outcome == "pending")
      | "TOKEN BUDGET CUTOFF: session \(.id) (\(.role)) \(.outcome)\(if .refusal then " (\(.refusal))" elif .error then " (\(.error))" elif .reason then " (\(.reason))" else "" end); not retried."),
    (.ambiguous[] | "TOKEN BUDGET CUTOFF: session \(.id) not aborted: ambiguous ownership (\(.reason))."),
    "TOKEN BUDGET CUTOFF: \(.note)."
  ' "$BUDGET_ABORT_DOC" >&2 || true
}

# Keep metering after the cutoff: the meter runs on until the drain window
# has passed since the abort finished, then takes its final reading. The
# receipt never calls a quiet window a finished drain.
token_budget_drain() {
  [[ "$BUDGET_CUTOFF_DONE" == "true" && "$BUDGET_CUTOFF_ENDED_MS" -gt 0 ]] || return 0
  local window_ms end_ms
  window_ms="$(awk -v s="$BUDGET_DRAIN_SECONDS" 'BEGIN { printf "%d", s * 1000 }')"
  end_ms=$((BUDGET_CUTOFF_ENDED_MS + window_ms))
  BUDGET_DRAIN_METERED=true
  BUDGET_DRAIN_REASON=""
  if [[ -n "$BUDGET_RUNNER_TRIP" ]]; then
    BUDGET_DRAIN_METERED=false
    BUDGET_DRAIN_REASON="$BUDGET_RUNNER_TRIP"
  elif [[ -z "${METER_PID:-}" ]] || ! kill -0 "$METER_PID" 2>/dev/null; then
    BUDGET_DRAIN_METERED=false
    BUDGET_DRAIN_REASON="meter-not-running"
  else
    local written
    while (( $(date +%s%3N) < end_ms )); do
      if ! kill -0 "$METER_PID" 2>/dev/null; then
        BUDGET_DRAIN_METERED=false
        BUDGET_DRAIN_REASON="meter-exited-during-drain"
        break
      fi
      # Alive is not metering: a meter that stops writing stops the drain too.
      written="$(stat -c %Y "$BUDGET_STATE" 2>/dev/null || echo 0)"
      if (( EPOCHSECONDS - written > BUDGET_STALE_SECONDS )); then
        BUDGET_DRAIN_METERED=false
        BUDGET_DRAIN_REASON="meter-stale-during-drain"
        break
      fi
      sleep 0.2
    done
  fi
}

# The drain's record, written once the meter has taken its final reading.
write_token_budget_drain() {
  [[ "$BUDGET_CUTOFF_DONE" == "true" ]] || return 0
  jq -n \
    --argjson metered "${BUDGET_DRAIN_METERED:-false}" \
    --arg reason "${BUDGET_DRAIN_REASON:-}" \
    --arg startedAt "$BUDGET_CUTOFF_ENDED_AT" \
    --arg endedAt "$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)" \
    --arg windowSeconds "$BUDGET_DRAIN_SECONDS" \
    '{metered: $metered, reason: (if $reason == "" then null else $reason end), startedAt: $startedAt, endedAt: $endedAt, windowSeconds: ($windowSeconds | tonumber)}' \
    > "$BUDGET_DRAIN_DOC" || true
}

# The trip that stopped the run, as JSON: the meter's own, or the runner's.
token_budget_trip_json() {
  if [[ -s "$BUDGET_TRIP_FLAG" ]] && jq -e 'type == "object"' "$BUDGET_TRIP_FLAG" >/dev/null 2>&1; then
    jq -c . "$BUDGET_TRIP_FLAG"
  elif [[ -n "$BUDGET_RUNNER_TRIP" ]]; then
    jq -cn --arg reason "$BUDGET_RUNNER_TRIP" --arg at "$BUDGET_RUNNER_TRIP_AT" '{reason:$reason, at:$at, source:"runner"}'
  else
    printf 'null'
  fi
}

# The budget's shape is checked here, before anything else runs: bash only, no
# node, because this may still be the unverified checkout's copy of the runner.
# A malformed budget is refused outright; it is never read as no budget.
if [[ "$OFFLINE_ONLY" == "true" && ( -n "$TOKEN_BUDGET_INPUT" || "$TOKEN_BUDGET_FLAG_SEEN" == "true" ) ]]; then
  fail_harness "offline-admission" "offline-only refuses token budgets" '{"check":"offline-inputs"}'
fi
if [[ -n "$TOKEN_BUDGET_INPUT" || "$TOKEN_BUDGET_FLAG_SEEN" == "true" ]]; then
  if [[ "$TOKEN_BUDGET_INPUT" =~ ^[1-9][0-9]{0,14}$ ]]; then
    TOKEN_BUDGET="$TOKEN_BUDGET_INPUT"
    TOKEN_BUDGET_ENABLED=true
  else
    refuse_token_budget "budget-malformed"
  fi
  # The drain window after a cutoff: seconds, 0 to 1800, at most millisecond precision.
  if ! [[ "$BUDGET_DRAIN_SECONDS" =~ ^[0-9]{1,4}(\.[0-9]{1,3})?$ ]] \
    || ! awk -v s="$BUDGET_DRAIN_SECONDS" 'BEGIN { exit !(s <= 1800) }'; then
    refuse_token_budget "drain-seconds-invalid"
  fi
fi

if [[ "$OFFLINE_ONLY" == "true" ]]; then
  if [[ -e "$OUT_ROOT/seat-readiness.json" ]]; then
    fail_harness "offline-admission" "offline artifact root contains live readiness" '{"check":"offline-artifact-root"}'
  fi
  OFFLINE_ENV_INVALID=false
  # Shell builtins only before the immutable harness gate. Do not execute an
  # unverified helper from the operator checkout to inspect admission inputs.
  while IFS= read -r OFFLINE_ENV_NAME; do
    [[ -n "${!OFFLINE_ENV_NAME:-}" ]] || continue
    case "$OFFLINE_ENV_NAME" in
      OPENCLAW_PROOFS_DOCS_REF|OPENCLAW_CANDIDATE_SHA|OPENCLAW_SEAT_NAME|OPENCLAW_PROOFS_ORIGIN_ROOT|OPENCLAW_PROOFS_HARNESS_SNAPSHOT|OPENCLAW_PROOFS_HARNESS_SNAPSHOT_TOKEN) continue ;;
    esac
    if [[ "${OFFLINE_ENV_NAME^^}" =~ ^OPENCLAW_|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|AUTH|PROXY|TEMPO|LOKI|PROMETHEUS ]]; then
      OFFLINE_ENV_INVALID=true
    fi
  done < <(compgen -e)
  if [[ "$EXPLICIT_OTHER_MODE" == "true" || "$SESSION_FLAG" == "true" || "$OFFLINE_ENV_INVALID" == "true" ]]; then
    fail_harness "offline-admission" "offline-only refuses mixed modes, credentials, targets and live controls" '{"check":"offline-inputs"}'
  fi
  if ! [[ "$ROWS" =~ ^[A-Za-z0-9-]+(,[A-Za-z0-9-]+)*$ ]] ||
     ! jq -e 'length == (unique | length)' <<<"$ROW_SELECTION_JSON" >/dev/null; then
    fail_harness "offline-admission" "offline-only requires an explicit nonempty unique row list" '{"check":"offline-selection"}'
  fi
fi

if [[ -z "$CANDIDATE_SHA" && -z "${OPENCLAW_CANDIDATE_SHA:-}" ]]; then
  CANDIDATE_SHA="$(harness_git rev-parse HEAD 2>/dev/null || echo 'unknown')"
fi

if [[ -n "$CANDIDATE_SHA" ]]; then export OPENCLAW_CANDIDATE_SHA="${CANDIDATE_SHA}"; fi
export OPENCLAW_SEAT_NAME="${OPENCLAW_SEAT_NAME:-$(hostname)}"

# Portable observability endpoints. Defaults preserve the dandelion fleet, but
# reviewers can override without editing scripts or docs-local config.
if [[ "$OFFLINE_ONLY" != "true" ]]; then
export OPENCLAW_PROOFS_TEMPO_BASE_URL="${OPENCLAW_PROOFS_TEMPO_BASE_URL:-${TEMPO_BASE_URL:-http://tempo.dandelion.cult}}"
export OPENCLAW_PROOFS_LOKI_BASE_URL="${OPENCLAW_PROOFS_LOKI_BASE_URL:-${LOKI_BASE_URL:-http://loki.dandelion.cult}}"
export OPENCLAW_PROOFS_PROMETHEUS_BASE_URL="${OPENCLAW_PROOFS_PROMETHEUS_BASE_URL:-${PROMETHEUS_BASE_URL:-http://prometheus.dandelion.cult}}"

fi

echo "=========================================================="
echo "Project 81: Seat-Aware k6 Proof Runner"
echo "Seat: $OPENCLAW_SEAT_NAME"
echo "Target Candidate SHA: $OPENCLAW_CANDIDATE_SHA"
echo "Artifact root: $OUT_ROOT"


echo "Row selection: $ROWS"
echo "Dry Run: $DRY_RUN"
echo "Token budget: ${TOKEN_BUDGET:-none}"
echo "=========================================================="

# ---------------------------------------------------------------------------
# Immutable harness identity (#496)
# ---------------------------------------------------------------------------
# Locate the manifest for a row id, echoing its tools/k6-proofs-relative path.
find_manifest_relpath() {
  local row="$1" candidate
  for candidate in manifests/*.json; do
    if jq -e --arg row "$row" '(.rowId | ascii_upcase) == $row' "$candidate" >/dev/null; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  return 1
}

# Public-safe repository identity. Only a real remote (scheme or scp form) is
# accepted so a local clone path can never leak into a public receipt.
resolve_docs_repository() {
  local override url
  override="${OPENCLAW_PROOFS_DOCS_REPOSITORY:-}"
  if [[ -n "$override" ]]; then
    printf '%s' "$override"
    return 0
  fi
  url="$(harness_git config --get remote.origin.url 2>/dev/null || true)"
  case "$url" in
    *://*|*@*:*) ;;
    *) return 0 ;;
  esac
  url="${url%.git}"
  url="${url%/}"
  local slug
  slug="$(printf '%s' "$url" | sed -nE 's#^.*[:/]([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)$#\1/\2#p')"
  printf '%s' "$slug"
}

# sha256 of the bytes tracked at the frozen docs ref, or failure when the path is
# untracked at that commit.
tracked_blob_sha256() {
  local relpath="$1"
  harness_git cat-file -e "$DOCS_REF:$relpath" 2>/dev/null || return 1
  harness_git show "$DOCS_REF:$relpath" 2>/dev/null | sha256sum | cut -d' ' -f1
}

# Byte-integrity verification of every tracked file under tools/k6-proofs.
#
# `git status` is deliberately NOT used: it consults the index, so
# assume-unchanged / skip-worktree entries or preserved stat metadata can hide a
# modified file. Hashing the working-tree bytes with `git hash-object` and
# comparing against the blob names recorded in the approved commit cannot be
# suppressed that way. `--stdin-paths` keeps this to one process for the whole
# tree, so it is cheap enough to re-assert before every row.
harness_tree_listing() {
  harness_git ls-tree -r "$DOCS_REF" -- "${HARNESS_VERIFIED_PATHS[@]}" 2>/dev/null || true
}

assert_harness_tree_matches_docs_ref() {
  local check="$1"
  local phase="$2"
  local row="$3"
  local root="${4:-$REPO_ROOT}"
  local listing expected_objects paths actual_objects
  listing="$(harness_tree_listing)"
  if [[ -z "$listing" ]]; then
    fail_harness \
      "harness-identity" \
      "the approved docs ref records no ${HARNESS_VERIFIED_PATHS[*]} trees; refusing to fire an unrecorded harness" \
      "$(jq -n --arg check "$check" --arg phase "$phase" --arg row "$row" \
        '{check:$check, phase:$phase, row:(if $row == "" then null else $row end), reason:"empty-tree-listing"}')"
  fi
  expected_objects="$(printf '%s\n' "$listing" | cut -f1 | awk '{print $3}')"
  paths="$(printf '%s\n' "$listing" | cut -f2- | awk -v root="$root" '{print root "/" $0}')"
  # --no-filters: a configured clean filter would otherwise be able to transform
  # dirty bytes into the approved blob hash, and would itself execute here.
  actual_objects="$(printf '%s\n' "$paths" | harness_git hash-object --no-filters --stdin-paths 2>/dev/null || true)"
  if [[ "$expected_objects" != "$actual_objects" ]]; then
    local expected_count actual_count
    expected_count="$(printf '%s\n' "$expected_objects" | grep -c . || true)"
    actual_count="$(printf '%s\n' "$actual_objects" | grep -c . || true)"
    fail_harness \
      "harness-identity" \
      "bytes under ${HARNESS_VERIFIED_PATHS[*]} do not match the approved docs ref; refusing to fire a mutated or mixed harness" \
      "$(jq -n \
        --arg check "$check" \
        --arg phase "$phase" \
        --arg row "$row" \
        --arg expectedFiles "$expected_count" \
        --arg hashedFiles "$actual_count" \
        '{check:$check, phase:$phase, row:(if $row == "" then null else $row end),
          trackedFiles:($expectedFiles|tonumber), hashedFiles:($hashedFiles|tonumber)}')"
  fi
}

# Hash the bytes that will actually execute (the snapshot for a live run).
exec_sha256() {
  sha256sum "$EXEC_ROOT/$1" 2>/dev/null | cut -d' ' -f1
}

# The digests are frozen once at startup, but k6 and the scenario read the
# working tree at row time, and a scenario also imports tools/k6-proofs/lib/*.
# Re-assert both the row's own bytes and the cleanliness of every tracked byte
# under tools/k6-proofs at each step that can still change what executes, so a
# mid-matrix mutation fails closed as infrastructure instead of producing a
# receipt for unapproved source.
assert_row_bytes_frozen() {
  local row="$1"
  local phase="$2"
  local manifest_rel="${ROW_MANIFEST_RELPATH[$row]:-}"
  local scenario_rel="${ROW_SCENARIO_RELPATH[$row]:-}"
  local expected_manifest="${ROW_MANIFEST_SHA256[$row]:-}"
  local expected_scenario="${ROW_SCENARIO_SHA256[$row]:-}"
  if [[ -z "$manifest_rel" || -z "$scenario_rel" || -z "$expected_manifest" || -z "$expected_scenario" ]]; then
    fail_harness \
      "harness-identity" \
      "row $row has no frozen manifest/scenario digest bound to the approved docs ref" \
      "$(jq -n --arg row "$row" --arg phase "$phase" '{check:"row-bound-to-docs-ref", row:$row, phase:$phase}')"
  fi
  local actual_manifest actual_scenario
  actual_manifest="$(exec_sha256 "$manifest_rel" || true)"
  actual_scenario="$(exec_sha256 "$scenario_rel" || true)"
  if [[ -z "$actual_manifest" || -z "$actual_scenario" ||
        "$actual_manifest" != "$expected_manifest" || "$actual_scenario" != "$expected_scenario" ]]; then
    fail_harness \
      "harness-identity" \
      "row $row harness bytes changed after the approved docs ref was frozen; refusing to execute unapproved source" \
      "$(jq -n \
        --arg row "$row" \
        --arg phase "$phase" \
        --argjson manifestChanged "$(if [[ "$actual_manifest" != "$expected_manifest" ]]; then printf 'true'; else printf 'false'; fi)" \
        --argjson scenarioChanged "$(if [[ "$actual_scenario" != "$expected_scenario" ]]; then printf 'true'; else printf 'false'; fi)" \
        '{check:"frozen-bytes-still-current", row:$row, phase:$phase, manifestChanged:$manifestChanged, scenarioChanged:$scenarioChanged}')"
  fi
  # The executed bytes live in an immutable snapshot, so this re-verification of
  # the operator's checkout exists for a different reason: bash reads this very
  # script incrementally, so run-proofs.sh itself must still match the approved
  # ref while it is running.
  assert_harness_tree_matches_docs_ref "harness-tree-still-current" "$phase" "$row" "$REPO_ROOT"
  if [[ "$EXEC_ROOT" != "$REPO_ROOT" ]]; then
    assert_harness_tree_matches_docs_ref "harness-snapshot-still-current" "$phase" "$row" "$EXEC_ROOT"
  fi
}

assert_copied_artifact_frozen() {
  local row="$1"
  local artifact="$2"
  local expected="$3"
  local actual
  actual="$(sha256sum "$artifact" 2>/dev/null | cut -d' ' -f1 || true)"
  if [[ -z "$actual" || "$actual" != "$expected" ]]; then
    fail_harness \
      "harness-identity" \
      "row $row captured artifact $(basename "$artifact") does not match its frozen digest" \
      "$(jq -n --arg row "$row" --arg artifact "$(basename "$artifact")" '{check:"captured-artifact-matches-frozen-digest", row:$row, artifact:$artifact}')"
  fi
}

DOCS_REPOSITORY="$(resolve_docs_repository)"

if [[ "$DRY_RUN" == "false" ]]; then
  if [[ ! "$DOCS_REF_INPUT" =~ ^[0-9a-f]{40}$ ]]; then
    fail_harness \
      "harness-identity" \
      "a live matrix requires an approved docs/harness ref: pass --docs-ref <40-char-lowercase-sha> or set OPENCLAW_PROOFS_DOCS_REF" \
      "$(jq -n --arg provided "$DOCS_REF_INPUT" '{check:"docs-ref-shape", provided:(if $provided == "" then null else "malformed" end)}')"
  fi  # Frozen for the whole run. Ambient HEAD is never consulted again.
  DOCS_REF="$DOCS_REF_INPUT"
  DOCS_REF_SOURCE="approved-input"
  readonly DOCS_REF

  HEAD_SHA="$(harness_git rev-parse HEAD 2>/dev/null || true)"
  if [[ "$HEAD_SHA" != "$DOCS_REF" ]]; then
    fail_harness \
      "harness-identity" \
      "harness checkout does not match the approved docs ref; refusing to fire a stale or mixed harness" \
      "$(jq -n --arg head "$HEAD_SHA" --arg approved "$DOCS_REF" '{check:"head-equals-docs-ref", head:(if $head == "" then null else $head end), approved:$approved}')"
  fi

  assert_harness_tree_matches_docs_ref "harness-tree-clean" "startup" "" "$REPO_ROOT"

  if [[ ! "${OPENCLAW_CANDIDATE_SHA:-}" =~ ^[0-9a-f]{40}$ ]]; then
    fail_harness \
      "harness-identity" \
      "a live matrix requires an exact 40-character lowercase candidate SHA; unvalidated input must not reach artifact paths or metadata" \
      "$(jq -n '{check:"candidate-sha-shape"}')"
  fi

  if [[ ! "$DOCS_REPOSITORY" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
    fail_harness \
      "harness-identity" \
      "no public-safe repository identity for the harness; set OPENCLAW_PROOFS_DOCS_REPOSITORY=<owner>/<repo>" \
      "$(jq -n '{check:"repository-identity"}')"
  fi

  # Everything executed from here on comes out of an immutable extract of the
  # approved commit, not the operator's mutable working tree. This closes the
  # check-then-use window for the catalog validators, seat readiness, k6, and
  # every scenario import: those bytes cannot change while the matrix runs.
  #
  # That includes this script. Bash reads its source incrementally, so the only
  # way the remaining commands are guaranteed to be approved bytes is to hand
  # execution to the snapshot's own copy before any credential is loaded.
  if [[ -z "${OPENCLAW_PROOFS_HARNESS_SNAPSHOT:-}" ]]; then
    # Created here, so this process owns its cleanup from the moment it exists.
    HARNESS_SNAPSHOT_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/openclaw-k6-harness.XXXXXX")"
    chmod 700 "$HARNESS_SNAPSHOT_ROOT"
    # Every consumed tree is materialized, not referenced: static rows read the
    # proof corpus during k6 execution, so a symlink back to the operator's
    # checkout would leave exactly the check-then-use hole the snapshot exists
    # to close. The full corpus extracts in about a second.
    if ! harness_git archive "$DOCS_REF" -- "${HARNESS_VERIFIED_PATHS[@]}" | tar -x -C "$HARNESS_SNAPSHOT_ROOT"; then
      fail_harness \
        "harness-identity" \
        "the approved ${HARNESS_VERIFIED_PATHS[*]} trees could not be extracted for immutable execution" \
        "$(jq -n '{check:"harness-snapshot-extractable"}')"
    fi
    # An unguessable ownership sentinel. Only a process that was handed this
    # value may adopt (and therefore later delete) the snapshot.
    HARNESS_SNAPSHOT_TOKEN="$(tr -d '-' < /proc/sys/kernel/random/uuid 2>/dev/null || printf '%04x%04x%04x%04x' "$RANDOM" "$RANDOM" "$RANDOM" "$RANDOM")"
    (umask 077; printf '%s' "$HARNESS_SNAPSHOT_TOKEN" > "$HARNESS_SNAPSHOT_ROOT/$HARNESS_SNAPSHOT_SENTINEL")
    export OPENCLAW_PROOFS_HARNESS_SNAPSHOT="$HARNESS_SNAPSHOT_ROOT"
    export OPENCLAW_PROOFS_HARNESS_SNAPSHOT_TOKEN="$HARNESS_SNAPSHOT_TOKEN"
    export OPENCLAW_PROOFS_ORIGIN_ROOT="$REPO_ROOT"
    echo "Harness execution: handing off to the approved runner in an immutable snapshot."
    # `exec` replaces this process, so no EXIT trap fires here and the snapshot
    # survives into the approved runner, which owns its cleanup.
    exec bash "$HARNESS_SNAPSHOT_ROOT/$PROOFS_TOOL_RELPATH/scripts/run-proofs.sh" \
      "${ORIGINAL_ARGS[@]}" --out-dir "$OUT_ROOT"
  fi

  # Re-executed copy. The handoff variables are ambient input, so before any of
  # it is trusted this process must prove that it really is the snapshot's own
  # runner and that the snapshot is a distinct tree from the checkout. Otherwise
  # a modified external copy could set both variables, point them at clean
  # trees, skip the exec, and keep running.
  # The claimed path stays untrusted — and therefore NOT cleanup-owned — until
  # every check below passes. Assigning it to HARNESS_SNAPSHOT_ROOT early would
  # let a rejected handoff hand an arbitrary directory to the EXIT trap's rm -rf.
  CLAIMED_SNAPSHOT_ROOT="$OPENCLAW_PROOFS_HARNESS_SNAPSHOT"
  CLAIMED_SNAPSHOT_TOKEN="${OPENCLAW_PROOFS_HARNESS_SNAPSHOT_TOKEN:-}"
  SNAPSHOT_RUNNER="$(readlink -f "$CLAIMED_SNAPSHOT_ROOT/$PROOFS_TOOL_RELPATH/scripts/run-proofs.sh" 2>/dev/null || true)"
  EXECUTING_RUNNER="$(readlink -f "$RUNNER_SCRIPT_PATH" 2>/dev/null || true)"
  CANONICAL_SNAPSHOT="$(readlink -f "$CLAIMED_SNAPSHOT_ROOT" 2>/dev/null || true)"
  CANONICAL_ORIGIN="$(readlink -f "$REPO_ROOT" 2>/dev/null || true)"
  SENTINEL_VALUE="$(cat "$CLAIMED_SNAPSHOT_ROOT/$HARNESS_SNAPSHOT_SENTINEL" 2>/dev/null || true)"
  if [[ -z "$SNAPSHOT_RUNNER" || -z "$EXECUTING_RUNNER" || "$EXECUTING_RUNNER" != "$SNAPSHOT_RUNNER" ||
        -z "$CANONICAL_SNAPSHOT" || -z "$CANONICAL_ORIGIN" ||
        "$CANONICAL_SNAPSHOT" == "$CANONICAL_ORIGIN" || "$CANONICAL_SNAPSHOT" == "$CANONICAL_ORIGIN"/* ||
        -z "$CLAIMED_SNAPSHOT_TOKEN" || "$SENTINEL_VALUE" != "$CLAIMED_SNAPSHOT_TOKEN" ]]; then
    fail_harness \
      "harness-identity" \
      "the executing runner is not the approved snapshot's own runner; refusing a spoofed or aliased handoff" \
      "$(jq -n '{check:"snapshot-handoff-authentic"}')"
  fi
  EXEC_ROOT="$CLAIMED_SNAPSHOT_ROOT"
  bind_execution_roots
  cd "$PROOFS_DIR"
  assert_harness_tree_matches_docs_ref "harness-snapshot-matches-docs-ref" "startup" "" "$EXEC_ROOT"
  # Authenticated and verified: this process may now own its removal.
  HARNESS_SNAPSHOT_ROOT="$CLAIMED_SNAPSHOT_ROOT"

  HARNESS_IDENTITY_VERIFIED=true
  echo "Approved docs ref: $DOCS_REF ($DOCS_REPOSITORY)"
  echo "Harness identity: every tracked byte under $PROOFS_TOOL_RELPATH matches the approved docs ref."
  echo "Harness execution: immutable snapshot of the approved tree (runner included)."
elif [[ "$DOCS_REF_INPUT" =~ ^[0-9a-f]{40}$ ]]; then
  DOCS_REF="$DOCS_REF_INPUT"
  DOCS_REF_SOURCE="approved-input"
  echo "Docs ref (recorded, unenforced in dry run): $DOCS_REF"
fi

# Catalog preflight (#495). The validators receive one explicit repository root,
# so they inspect the same files whatever directory the caller started in. A
# failure here stops the matrix before any row executes.
CATALOG_PREFLIGHT_LOG="$OUT_ROOT/catalog-preflight.log"
CATALOG_PREFLIGHT_RAW="$(mktemp "${TMPDIR:-/tmp}/openclaw-k6-catalog.XXXXXX")"
CATALOG_PREFLIGHT_RAW_FILE="$CATALOG_PREFLIGHT_RAW"
: > "$CATALOG_PREFLIGHT_RAW"
echo "Running catalog preflight (repository root: $PROOFS_TOOL_RELPATH resolved once)..."
publish_catalog_preflight_log() {
  scrub_public_text < "$CATALOG_PREFLIGHT_RAW" > "$CATALOG_PREFLIGHT_LOG"
}
for CATALOG_CHECK in "${CATALOG_CHECKS[@]}"; do
  printf '### %s\n' "$CATALOG_CHECK" >> "$CATALOG_PREFLIGHT_RAW"
  if ! run_with_minimal_env node "$SCRIPT_DIR/$CATALOG_CHECK" --repo-root "$EXEC_ROOT" >> "$CATALOG_PREFLIGHT_RAW" 2>&1; then
    publish_catalog_preflight_log
    fail_harness \
      "catalog-preflight" \
      "catalog validator '$CATALOG_CHECK' failed; the row catalog could not be resolved" \
      "$(jq -n --arg check "$CATALOG_CHECK" '{failedCheck:$check, log:"catalog-preflight.log"}')"
  fi
done
publish_catalog_preflight_log
rm -f "$CATALOG_PREFLIGHT_RAW"
CATALOG_PREFLIGHT_RAW_FILE=""
echo "CATALOG PREFLIGHT: $CATALOG_PREFLIGHT_LOG"

# ---------------------------------------------------------------------------
# Row selection and per-row contract binding
# ---------------------------------------------------------------------------
# Everything below parses the manifest catalog, so it runs only after the
# validators have approved that catalog and after the harness bytes have been
# proven to match the approved docs ref. Every catalog read is classified as
# infrastructure rather than allowed to abort the shell.
if [[ "$ROWS" == "all" ]]; then
  ROWS=""
  for f in manifests/*.json; do
    ROW_FROM_MANIFEST=""
    if ! ROW_FROM_MANIFEST="$(jq -r 'select(.scenario.status == "runnable") | .rowId' "$f" 2>/dev/null)"; then
      fail_harness \
        "catalog-preflight" \
        "manifest '$f' could not be read to resolve the 'all' row selection" \
        "$(jq -n --arg manifest "$f" '{check:"row-selection-resolvable", manifest:$manifest}')"
    fi
    [[ -n "$ROW_FROM_MANIFEST" ]] || continue
    ROWS="${ROWS:+$ROWS,}$ROW_FROM_MANIFEST"
  done
fi

if [[ -z "$ROWS" ]]; then
  echo "No runnable rows found."
  exit 1
fi

ROW_SELECTION_JSON="$(printf '%s' "$ROWS" | jq -R 'split(",") | map(ascii_upcase)')"
IFS=',' read -ra ROW_ARRAY <<< "$ROWS"
echo "Rows: $ROWS"

if [[ "$DRY_RUN" == "false" ]]; then
  for BIND_ROW in "${ROW_ARRAY[@]}"; do
    BIND_ROW="$(printf '%s' "$BIND_ROW" | tr '[:lower:]' '[:upper:]')"
    BIND_MANIFEST=""
    BIND_MANIFEST="$(find_manifest_relpath "$BIND_ROW" || true)"
    # The approved harness defines every row it can prove. A selected row with no
    # manifest at the approved ref must fail once as infrastructure rather than
    # be silently skipped, which is exactly how a matrix acquires a phantom
    # denominator.
    if [[ -z "$BIND_MANIFEST" ]]; then
      fail_harness \
        "harness-identity" \
        "row $BIND_ROW has no manifest at the approved docs ref; unrecorded rows cannot be fired or counted" \
        "$(jq -n --arg row "$BIND_ROW" --arg approved "$DOCS_REF" '{check:"row-recorded-at-docs-ref", row:$row, approved:$approved}')"
    fi
    BIND_STATUS=""
    if ! BIND_STATUS="$(jq -r '.scenario.status // empty' "$BIND_MANIFEST" 2>/dev/null)"; then
      fail_harness \
        "catalog-preflight" \
        "manifest '$BIND_MANIFEST' could not be read while binding row $BIND_ROW" \
        "$(jq -n --arg row "$BIND_ROW" --arg manifest "$BIND_MANIFEST" '{check:"manifest-readable", row:$row, manifest:$manifest}')"
    fi
    [[ "$BIND_STATUS" == "runnable" ]] || continue
    BIND_SCENARIO=""
    if ! BIND_SCENARIO="$(jq -r '.scenario.file // .scenario.name // empty' "$BIND_MANIFEST" 2>/dev/null)"; then
      fail_harness \
        "catalog-preflight" \
        "manifest '$BIND_MANIFEST' could not be read while binding row $BIND_ROW" \
        "$(jq -n --arg row "$BIND_ROW" --arg manifest "$BIND_MANIFEST" '{check:"manifest-readable", row:$row, manifest:$manifest}')"
    fi
    if [[ -z "$BIND_SCENARIO" || ! -f "scenarios/$BIND_SCENARIO" ]]; then
      fail_harness \
        "harness-identity" \
        "row $BIND_ROW is runnable but its scenario file is missing from the harness tree" \
        "$(jq -n --arg row "$BIND_ROW" --arg scenario "$BIND_SCENARIO" '{check:"scenario-present", row:$row, scenario:(if $scenario == "" then null else $scenario end)}')"
    fi
    BIND_MANIFEST_REL="$PROOFS_TOOL_RELPATH/$BIND_MANIFEST"
    BIND_SCENARIO_REL="$PROOFS_TOOL_RELPATH/scenarios/$BIND_SCENARIO"
    for BIND_PATH in "$BIND_MANIFEST_REL" "$BIND_SCENARIO_REL"; do
      BIND_TRACKED=""
      BIND_TRACKED="$(tracked_blob_sha256 "$BIND_PATH" || true)"
      if [[ -z "$BIND_TRACKED" ]]; then
        fail_harness \
          "harness-identity" \
          "$BIND_PATH is not tracked at the approved docs ref; unrecorded harness bytes cannot produce a receipt" \
          "$(jq -n --arg row "$BIND_ROW" --arg path "$BIND_PATH" --arg approved "$DOCS_REF" '{check:"tracked-at-docs-ref", row:$row, path:$path, approved:$approved}')"
      fi
      BIND_EXEC="$(exec_sha256 "$BIND_PATH")"
      if [[ -z "$BIND_EXEC" || "$BIND_TRACKED" != "$BIND_EXEC" ]]; then
        fail_harness \
          "harness-identity" \
          "$BIND_PATH differs from the approved docs ref; refusing to fire mutated harness bytes" \
          "$(jq -n --arg row "$BIND_ROW" --arg path "$BIND_PATH" '{check:"bytes-match-docs-ref", row:$row, path:$path}')"
      fi
      if [[ "$BIND_PATH" == "$BIND_MANIFEST_REL" ]]; then
        ROW_MANIFEST_RELPATH["$BIND_ROW"]="$BIND_MANIFEST_REL"
        ROW_MANIFEST_SHA256["$BIND_ROW"]="$BIND_EXEC"
      else
        ROW_SCENARIO_RELPATH["$BIND_ROW"]="$BIND_SCENARIO_REL"
        ROW_SCENARIO_SHA256["$BIND_ROW"]="$BIND_EXEC"
      fi
    done
  done
  echo "Harness contract binding: frozen manifest/scenario digests for every selected runnable row."
fi

if [[ "$OFFLINE_ONLY" == "true" ]]; then
  for BIND_ROW in "${ROW_ARRAY[@]}"; do
    BIND_MANIFEST="$(find_manifest_relpath "${BIND_ROW^^}")"
    if ! node "$SCRIPT_DIR/offline-contract.mjs" "$BIND_MANIFEST"; then
      fail_harness "offline-admission" "selected row is not explicitly offline-safe" '{"check":"offline-declaration"}'
    fi
  done
fi

# Runtime and session resolution run only in the verified snapshot runner: the
# bootstrap must not invoke external tooling or resolve session state while it is
# still executing unproven bytes.
# The deployed runtime identity is explicit input. Never infer target identity
# from the runner's installed binary or home directory.
DEPLOYED_BUILD_STAMP="${OPENCLAW_RUNTIME_BUILD_SHA:-unknown}"
export OPENCLAW_RUNTIME_BUILD_SHA="$DEPLOYED_BUILD_STAMP"

if [[ "$OFFLINE_ONLY" != "true" ]]; then
# Resolve Session Key
if [[ -z "${OPENCLAW_SESSION_KEY:-}" ]]; then
  echo "Resolving session key for selector: $SESSION_SELECTOR"
  case "$SESSION_SELECTOR" in
    main|agent:*)
      export OPENCLAW_SESSION_KEY="$SESSION_SELECTOR"
      ;;
    *)
      export OPENCLAW_SESSION_KEY="main" # Fallback/stub. In a full implementation this shells out to `openclaw sessions --json`
      ;;
  esac
fi

echo "Deployed Runtime SHA: $OPENCLAW_RUNTIME_BUILD_SHA"
echo "Session configured: true"

# Check for Live Bridge alignment (candidate vs deployed runtime)
if [[ "$DRY_RUN" == "false" && "$OPENCLAW_CANDIDATE_SHA" != "$OPENCLAW_RUNTIME_BUILD_SHA" && "$OPENCLAW_RUNTIME_BUILD_SHA" != *"(${OPENCLAW_CANDIDATE_SHA:0:7})"* ]]; then
  echo "WARNING: Candidate SHA ($OPENCLAW_CANDIDATE_SHA) does not match Deployed Runtime SHA ($OPENCLAW_RUNTIME_BUILD_SHA)."
  echo "Unless this is a known stale-stamp or you have proven a rebuild bridge, live proofs will be marked PARTIAL."
fi

if [[ -z "${OPENCLAW_GATEWAY_TOKEN:-}" ]]; then
  if [[ "$DRY_RUN" == "false" ]]; then
    fail_harness "seat-readiness" "OPENCLAW_GATEWAY_TOKEN must be supplied explicitly" \
      '{"check":"explicit-gateway-token"}'
  fi
fi

fi

SEAT_READINESS_JSON="$OUT_ROOT/seat-readiness.json"
SEAT_READINESS_SHA256=""
SIGNED_GATEWAY_FINGERPRINT=""
SIGNED_GATEWAY_UNIT=""
SIGNED_REQUIRED_DEPTH=null
SIGNED_EXPECTED_DEPTH=null
if [[ "$DRY_RUN" == "false" && "$OFFLINE_ONLY" != "true" ]]; then
  for READINESS_VAR in OPENCLAW_GATEWAY_WS OPENCLAW_GATEWAY_UNIT OPENCLAW_REQUIRED_MAX_SPAWN_DEPTH OPENCLAW_EXPECTED_MAX_SPAWN_DEPTH; do
    if [[ -z "${!READINESS_VAR:-}" ]]; then
      fail_harness "seat-readiness" "$READINESS_VAR must be supplied explicitly" \
        "$(jq -n --arg variable "$READINESS_VAR" '{check:"explicit-target-binding",variable:$variable}')"
    fi
  done
  export OPENCLAW_RUNTIME_SHA="$OPENCLAW_RUNTIME_BUILD_SHA"
  export OPENCLAW_DOCS_SHA="$DOCS_REF"
  export OPENCLAW_SELECTED_ROWS="$ROW_SELECTION_JSON"
  echo "Running seat-readiness preflight (k6/tooling/gateway/continuation config)..."
  if ! node scripts/seat-readiness-preflight.mjs --json > "$SEAT_READINESS_JSON"; then
    echo "SEAT READINESS FAILED: $SEAT_READINESS_JSON" >&2
    fail_harness "seat-readiness" "authenticated supplied-target readiness failed" \
      "$(jq -c '{check:"authenticated-target-readiness",outcome,notes}' "$SEAT_READINESS_JSON")"
  fi
  PRIVATE_SEAT_READINESS="$(mktemp "${TMPDIR:-/tmp}/openclaw-seat-readiness.XXXXXX")"
  cp "$SEAT_READINESS_JSON" "$PRIVATE_SEAT_READINESS"
  if ! node scripts/verify-seat-readiness.mjs "$PRIVATE_SEAT_READINESS"; then
    fail_harness "seat-readiness" "signed target readiness receipt failed verification" \
      '{"check":"signed-readiness-receipt"}'
  fi
  SEAT_READINESS_JSON="$PRIVATE_SEAT_READINESS"
  SEAT_READINESS_SHA256="$(sha256sum "$SEAT_READINESS_JSON" | cut -d' ' -f1)"
  SIGNED_GATEWAY_UNIT="$(jq -er '.bindings.unit' "$SEAT_READINESS_JSON")"
  SIGNED_GATEWAY_FINGERPRINT="$(jq -er '.bindings.gatewayUrlFingerprint' "$SEAT_READINESS_JSON")"
  SIGNED_REQUIRED_DEPTH="$(jq -er '.bindings.requiredMaxSpawnDepth' "$SEAT_READINESS_JSON")"
  SIGNED_EXPECTED_DEPTH="$(jq -er '.bindings.expectedMaxSpawnDepth' "$SEAT_READINESS_JSON")"
  if [[ -n "${OPENCLAW_PROOFS_GATEWAY_UNIT:-}" &&
        "$OPENCLAW_PROOFS_GATEWAY_UNIT" != "$SIGNED_GATEWAY_UNIT" ]]; then
    fail_harness "seat-readiness" "journal unit differs from the signed target unit" \
      '{"check":"signed-gateway-unit"}'
  fi
  echo "SEAT READINESS: $SEAT_READINESS_JSON"
fi

# Public-safe top-level provenance receipt. It is written before the first row
# fires so the bundle always states which harness bytes and which product
# candidate produced everything beneath it.
HARNESS_PROVENANCE_JSON="$OUT_ROOT/harness-provenance.json"
RUNNER_SCRIPT_SHA256="$(sha256sum "$RUNNER_SCRIPT_PATH" | cut -d' ' -f1)"
RUN_MATRIX_STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
# A reused artifact root must not let a later matrix overwrite the provenance of
# rows an earlier one already wrote, so each matrix also keeps an immutable copy
# and stamps its id into every row's runner-metadata.json.
# Two matrices for the same docs ref can start within the same second, so every
# matrix carries a random nonce that also makes its run directories exclusive.
MATRIX_NONCE="$(tr -d '-' < /proc/sys/kernel/random/uuid 2>/dev/null | cut -c1-8)"
if [[ -z "$MATRIX_NONCE" ]]; then MATRIX_NONCE="$(printf '%04x%04x' "$RANDOM" "$RANDOM")"; fi
MATRIX_ID="$(date -u +%Y%m%dT%H%M%SZ)-${DOCS_REF:0:12}"
if [[ -z "$DOCS_REF" ]]; then MATRIX_ID="${MATRIX_ID}unbound"; fi
MATRIX_ID="${MATRIX_ID}-${MATRIX_NONCE}"
HARNESS_PROVENANCE_ARCHIVE="$OUT_ROOT/harness-provenance/$MATRIX_ID.json"
mkdir -p "$OUT_ROOT/harness-provenance"
PROVENANCE_ROWS_JSON='[]'
for PROV_ROW in "${ROW_ARRAY[@]}"; do
  PROV_ROW="$(printf '%s' "$PROV_ROW" | tr '[:lower:]' '[:upper:]')"
  PROVENANCE_ROWS_JSON="$(
    jq -cn \
      --argjson rows "$PROVENANCE_ROWS_JSON" \
      --arg row "$(safe_row_id_or_marker "$PROV_ROW")" \
      --arg manifest "${ROW_MANIFEST_RELPATH[$PROV_ROW]:-}" \
      --arg manifestSha256 "${ROW_MANIFEST_SHA256[$PROV_ROW]:-}" \
      --arg scenario "${ROW_SCENARIO_RELPATH[$PROV_ROW]:-}" \
      --arg scenarioSha256 "${ROW_SCENARIO_SHA256[$PROV_ROW]:-}" \
      '$rows + [{
        rowId: $row,
        manifestPath: (if $manifest == "" then null else $manifest end),
        manifestSha256: (if $manifestSha256 == "" then null else $manifestSha256 end),
        scenarioPath: (if $scenario == "" then null else $scenario end),
        scenarioSha256: (if $scenarioSha256 == "" then null else $scenarioSha256 end)
      }]'
  )"
done
jq -n \
  --arg docsRef "$DOCS_REF" \
  --arg docsRefSource "$DOCS_REF_SOURCE" \
  --arg repository "$(safe_repository_or_marker "$DOCS_REPOSITORY")" \
  --arg candidate "$(safe_sha_or_marker "$OPENCLAW_CANDIDATE_SHA")" \
  --arg runtimeBuildSha "$(safe_runtime_stamp "$OPENCLAW_RUNTIME_BUILD_SHA")" \
  --arg seat "$OPENCLAW_SEAT_NAME" \
  --arg seatReadinessSha256 "$SEAT_READINESS_SHA256" \
  --arg runnerScript "$PROOFS_TOOL_RELPATH/scripts/run-proofs.sh" \
  --arg runnerScriptSha256 "$RUNNER_SCRIPT_SHA256" \
  --arg mode "$RUN_MODE" \
  --arg matrixId "$MATRIX_ID" \
  --argjson corpusIdentity "$(jq '{currentProofSha:.current_sha,sourceEvidenceSha:(.static_evidence_sha // .current_sha)}' "$EXEC_ROOT/PROOFS/INDEX.json")" \
  --arg startedAt "$RUN_MATRIX_STARTED_AT" \
  --argjson identityVerified "$HARNESS_IDENTITY_VERIFIED" \
  --argjson rowSelection "$(safe_row_selection_json)" \
  --argjson rows "$PROVENANCE_ROWS_JSON" \
  '{
    schema: "openclaw.k6.harness-provenance.v1",
    classification: "harness-provenance",
    matrixId: $matrixId,
    mode: $mode,
    corpusIdentity: $corpusIdentity,
    docsRef: (if $docsRef == "" then null else $docsRef end),
    docsRefSource: $docsRefSource,
    repository: (if $repository == "" then null else $repository end),
    harnessIdentityVerified: $identityVerified,
    candidateSha: (if $candidate == "" then null else $candidate end),
    runtimeIdentity: {
      seat: $seat,
      runtimeBuildSha: (if $runtimeBuildSha == "" or $runtimeBuildSha == "unknown" then null else $runtimeBuildSha end),
      candidateMatchesRuntime: ($candidate != "" and $candidate == $runtimeBuildSha),
      seatReadinessReceipt: (if $seatReadinessSha256 == "" then null else "seat-readiness.json" end),
      seatReadinessSha256: (if $seatReadinessSha256 == "" then null else $seatReadinessSha256 end)
    },
    runnerScript: $runnerScript,
    runnerScriptSha256: $runnerScriptSha256,
    rowSelection: $rowSelection,
    rows: $rows,
    candidateOnly: true,
    foldRequiresReview: true,
    startedAt: $startedAt
  }' > "$HARNESS_PROVENANCE_JSON"
cp "$HARNESS_PROVENANCE_JSON" "$HARNESS_PROVENANCE_ARCHIVE"
echo "HARNESS PROVENANCE: $HARNESS_PROVENANCE_JSON"
echo "HARNESS PROVENANCE (matrix $MATRIX_ID): $HARNESS_PROVENANCE_ARCHIVE"
rm -f "$OUT_ROOT/harness-control-receipt.json"

# The budget is read once before any row fires. A dry run fires nothing and
# never contacts the gateway, so its budget is recorded, not enforced.
if [[ "$TOKEN_BUDGET_ENABLED" == "true" ]]; then
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "TOKEN BUDGET: $TOKEN_BUDGET tokens recorded; a dry run fires no row and does not contact the gateway."
    write_token_budget_receipt "NOT-ENFORCED-DRY-RUN" 0 "dry-run"
  else
    arm_token_budget
  fi
fi

for ROW_ID in "${ROW_ARRAY[@]}"; do
  # Normalize row ID
  ROW_ID="$(echo "$ROW_ID" | tr '[:lower:]' '[:upper:]')"

  # Between rows: once the budget has tripped, this row and every later one is
  # not run.
  if token_budget_tripped; then break; fi

  # Find manifest (case-insensitive so lowercase preflight still works)
  MANIFEST_FILE=""
  for f in manifests/*.json; do
    if jq -e --arg row "$ROW_ID" '(.rowId | ascii_upcase) == $row' "$f" >/dev/null; then
      MANIFEST_FILE="$(pwd)/$f" # Absolute path
      break
    fi
  done

  if [[ -z "$MANIFEST_FILE" ]]; then
    echo "[$ROW_ID] SKIPPED: Manifest not found."
    set_budget_row_status "$ROW_ID" "skipped"
    continue
  fi

  SCENARIO_FILE=$(jq -r '.scenario.file // .scenario.name // empty' "$MANIFEST_FILE")
  SCENARIO_STATUS=$(jq -r '.scenario.status' "$MANIFEST_FILE")
  LIVE_SAFETY=$(jq -r '.liveRunSafety.classification // "unknown"' "$MANIFEST_FILE")

  echo ""
  echo "----------------------------------------"
  echo "Row: $ROW_ID"
  echo "Manifest: $MANIFEST_FILE"
  echo "Scenario: ${SCENARIO_FILE:+scenarios/$SCENARIO_FILE}"
  echo "Status: $SCENARIO_STATUS"
  echo "Live Safety: $LIVE_SAFETY"

  if [[ "$SCENARIO_STATUS" != "runnable" ]]; then
    echo "[$ROW_ID] SKIPPED: Scenario status is $SCENARIO_STATUS (not runnable)."
    set_budget_row_status "$ROW_ID" "skipped"
    continue
  fi

  if [[ -z "$SCENARIO_FILE" || ! -f "scenarios/$SCENARIO_FILE" ]]; then
    echo "[$ROW_ID] SKIPPED: runnable scenario file missing: scenarios/$SCENARIO_FILE"
    set_budget_row_status "$ROW_ID" "skipped"
    continue
  fi

  if [[ "$DRY_RUN" == "false" && "$LIVE_SAFETY" != "k6-runnable" ]]; then
    echo "[$ROW_ID] SKIPPED: liveRunSafety classification ($LIVE_SAFETY) rejects unattended live fire."
    set_budget_row_status "$ROW_ID" "skipped"
    continue
  fi

  if [[ "$DRY_RUN" == "true" ]]; then
    echo "[$ROW_ID] DRY RUN: Would execute k6 run scenarios/$SCENARIO_FILE"
    set_budget_row_status "$ROW_ID" "dry-run"
  else
    ROW_MANIFEST_REL="${ROW_MANIFEST_RELPATH[$ROW_ID]:-}"
    ROW_MANIFEST_DIGEST="${ROW_MANIFEST_SHA256[$ROW_ID]:-}"
    ROW_SCENARIO_REL="${ROW_SCENARIO_RELPATH[$ROW_ID]:-}"
    ROW_SCENARIO_DIGEST="${ROW_SCENARIO_SHA256[$ROW_ID]:-}"
    assert_row_bytes_frozen "$ROW_ID" "pre-capture"

    echo "[$ROW_ID] RUNNING..."

    # The suffix makes the directory unique to this invocation: a pre-execution
    # purge must never be able to delete evidence written by a concurrent or
    # earlier run for the same candidate/row/seat within the same second.
    RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-$(printf '%s' "$ROW_ID" | tr '[:upper:]' '[:lower:]' | tr -cs 'a-z0-9' '-')-${MATRIX_NONCE}"
    RUN_DIR="$OUT_ROOT/$OPENCLAW_CANDIDATE_SHA/$ROW_ID/$OPENCLAW_SEAT_NAME/$RUN_ID"
    # Atomic: the leaf mkdir fails if anything already owns this path, so this
    # process can only ever purge a directory it created itself.
    mkdir -p "$(dirname "$RUN_DIR")"
    if ! mkdir "$RUN_DIR" 2>/dev/null; then
      fail_harness \
        "harness-identity" \
        "row $ROW_ID run directory already exists; refusing to write into another invocation's artifacts" \
        "$(jq -n --arg row "$ROW_ID" '{check:"run-directory-exclusive", row:$row}')"
    fi
    PROVISIONAL_RUN_DIR="$RUN_DIR"
    touch "$RUN_DIR/.started"
    cp "$MANIFEST_FILE" "$RUN_DIR/row-manifest.json"
    # The exact scenario source travels with the receipt so a reviewer can prove
    # which contract bytes produced it without trusting the run directory name.
    cp "scenarios/$SCENARIO_FILE" "$RUN_DIR/row-scenario.js"
    if [[ "$OFFLINE_ONLY" != "true" ]]; then
    cp "$SEAT_READINESS_JSON" "$RUN_DIR/seat-readiness.json"
    if ! node scripts/verify-seat-readiness.mjs "$RUN_DIR/seat-readiness.json"; then
      fail_harness "seat-readiness" "run-local signed target readiness receipt failed verification" \
        "$(jq -n --arg row "$ROW_ID" '{check:"run-local-signed-readiness-receipt",row:$row}')"
    fi
    fi
    assert_copied_artifact_frozen "$ROW_ID" "$RUN_DIR/row-manifest.json" "$ROW_MANIFEST_DIGEST"
    assert_copied_artifact_frozen "$ROW_ID" "$RUN_DIR/row-scenario.js" "$ROW_SCENARIO_DIGEST"
    # Everything downstream reads the verified copy, never the mutable worktree
    # manifest, so the contract the scenario loads is the contract that was
    # digest-bound to the approved docs ref.
    MANIFEST_FILE="$RUN_DIR/row-manifest.json"
    export OPENCLAW_ROW_MANIFEST="$MANIFEST_FILE"
    # Whether this row owes a Tempo trace is structural (#600): a continuation
    # tool or token surface, never a receipt spelling. Read it from the shared
    # predicate before dispatch, so an unreadable requirement stops the row
    # before it can fire instead of being guessed afterwards.
    if ! TRACE_REQUIREMENT_JSON="$(node "$TRACE_REQUIREMENT_CLI" --manifest "$MANIFEST_FILE")"; then
      fail_harness "harness-identity" "row $ROW_ID trace requirement could not be evaluated; refusing dispatch" \
        "$(jq -n --arg row "$ROW_ID" '{check:"continuation-trace-requirement",row:$row}')"
    fi
    TRACE_REQUIRED="$(jq -r '.required' <<<"$TRACE_REQUIREMENT_JSON")"
    TRACE_CONTINUATION="$(jq -r '.continuation' <<<"$TRACE_REQUIREMENT_JSON")"
    TRACE_CORRELATION_RECEIPT="$(jq -r '.correlationReceipt // empty' <<<"$TRACE_REQUIREMENT_JSON")"
    TRACE_PENDING_RECEIPTS="$(jq -c '.receipts' <<<"$TRACE_REQUIREMENT_JSON")"
    RUN_STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    jq -n \
      --arg row "$ROW_ID" \
      --arg scenario "$SCENARIO_FILE" \
      --arg candidate "$OPENCLAW_CANDIDATE_SHA" \
      --arg runtime "$(safe_runtime_stamp "$OPENCLAW_RUNTIME_BUILD_SHA")" \
      --arg seat "$OPENCLAW_SEAT_NAME" \
      --arg started "$RUN_STARTED_AT" \
      --arg docsRef "$DOCS_REF" \
      --arg repository "$DOCS_REPOSITORY" \
      --arg matrixId "$MATRIX_ID" \
      --arg runId "$RUN_ID" \
      --arg manifestPath "$ROW_MANIFEST_REL" \
      --arg manifestSha256 "$ROW_MANIFEST_DIGEST" \
      --arg scenarioPath "$ROW_SCENARIO_REL" \
      --arg scenarioSha256 "$ROW_SCENARIO_DIGEST" \
      --arg mode "$RUN_MODE" \
      --arg readinessSha256 "$SEAT_READINESS_SHA256" \
      --arg gatewayUrlFingerprint "$SIGNED_GATEWAY_FINGERPRINT" \
      --arg gatewayUnit "$SIGNED_GATEWAY_UNIT" \
      --argjson selectedRows "$ROW_SELECTION_JSON" \
      --argjson requiredMaxSpawnDepth "$SIGNED_REQUIRED_DEPTH" \
      --argjson expectedMaxSpawnDepth "$SIGNED_EXPECTED_DEPTH" \
      '{row:$row, scenario:$scenario, candidateSha:$candidate, runtimeBuildSha:$runtime, seat:$seat, sessionConfigured:true, startedAt:$started, docsRef:$docsRef, repository:$repository, matrixId:$matrixId, runId:$runId, manifestPath:$manifestPath, manifestSha256:$manifestSha256, scenarioPath:$scenarioPath, scenarioSha256:$scenarioSha256,readiness:{receipt:"seat-readiness.json",sha256:$readinessSha256,gatewayUrlFingerprint:$gatewayUrlFingerprint,unit:$gatewayUnit,selectedRows:$selectedRows,requiredMaxSpawnDepth:$requiredMaxSpawnDepth,expectedMaxSpawnDepth:$expectedMaxSpawnDepth}} | .executionMode=$mode | if $mode == "offline-only" then .runtimeBuildSha=null | .sessionConfigured=false | .readiness=null else . end' \
      > "$RUN_DIR/runner-metadata.json"
    if [[ "$ROW_ID" == "R-CD-2" ]]; then
      if ! node "$R_CD_2_RECEIPT_RESOLVER" \
        --run-dir "$RUN_DIR" \
        --candidate-sha "$OPENCLAW_CANDIDATE_SHA" \
        --runtime-sha "$OPENCLAW_RUNTIME_BUILD_SHA" \
        --docs-ref "$DOCS_REF" \
        --repository "$DOCS_REPOSITORY" \
        --seat "$OPENCLAW_SEAT_NAME" \
        --matrix-id "$MATRIX_ID" \
        --run-id "$RUN_ID" \
        --row "$ROW_ID" \
        --manifest-path "$ROW_MANIFEST_REL" \
        --manifest-sha256 "$ROW_MANIFEST_DIGEST" \
        --scenario "$SCENARIO_FILE" \
        --scenario-path "$ROW_SCENARIO_REL" \
        --scenario-sha256 "$ROW_SCENARIO_DIGEST" \
        --context-only true \
        > "$RUN_DIR/r-cd-2-authority-context.json"; then
        fail_harness \
          "harness-identity" \
          "R-CD-2 selected execution context is invalid; refusing acquisition" \
          "$(jq -n --arg row "$ROW_ID" --arg matrixId "$MATRIX_ID" \
            '{check:"r-cd-2-authority-context",row:$row,matrixId:$matrixId}')"
      fi
    fi
    if [[ "$ROW_ID" == "R-CD-TOKEN" ]]; then
      if [[ ! "$OPENCLAW_CANDIDATE_SHA" =~ ^[0-9a-f]{40}$ ||
            ! "$OPENCLAW_RUNTIME_BUILD_SHA" =~ ^[0-9a-f]{40}$ ||
            "$OPENCLAW_CANDIDATE_SHA" != "$OPENCLAW_RUNTIME_BUILD_SHA" ]]; then
        RUN_ENDED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
        jq -n \
          --arg candidateSha "$(safe_sha_or_marker "$OPENCLAW_CANDIDATE_SHA")" \
          --arg runtimeBuildSha "$(safe_sha_or_marker "$OPENCLAW_RUNTIME_BUILD_SHA")" \
          --arg endedAt "$RUN_ENDED_AT" \
          '{schema:"openclaw.k6.r-cd-token.build-identity-gate.v1",row:"R-CD-TOKEN",candidateSha:$candidateSha,runtimeBuildSha:$runtimeBuildSha,equalExactSha:false,dispatched:false,verdict:"PARTIAL-candidate",endedAt:$endedAt}' \
          > "$RUN_DIR/build-identity-gate.json"
        jq -n \
          --arg endedAt "$RUN_ENDED_AT" \
          '{k6ExitCode:0,postprocessExitCode:0,effectiveExitCode:0,endedAt:$endedAt,verdict:"PARTIAL-candidate",verdictSource:"pre-dispatch-build-identity-gate",summaryFileVerdict:null,vuLogVerdict:null,summaryFiles:[],evidence:{row:"R-CD-TOKEN",dispatched:false},candidateOnly:true,foldRequiresReview:true,terminal:true,observability:{traceStatus:"not-applicable",traceId:null,tempoTraceJson:null,correlationReceipt:null,serviceLogStatus:"not-started",serviceLog:null,serviceLogCapture:null,serviceLogRedaction:null},review:{status:"review-pending",pendingReceipts:["exact-candidate-runtime-identity","attempt-state","raw-final-text-origin","parser-detected","queue-identity","child-spawned","child-completed","parent-return-event","tempo-trace-json","continuation-trace-correlation"]}}' \
          > "$RUN_DIR/run-result.json"
        rm -f "$RUN_DIR/.started"
        PROVISIONAL_RUN_DIR=""
        ROWS_TERMINAL_PRE_DISPATCH=$((ROWS_TERMINAL_PRE_DISPATCH + 1))
        set_budget_row_status "$ROW_ID" "pre-dispatch-terminal"
        echo "[$ROW_ID] PARTIAL-candidate: exact equal candidate/runtime SHAs are required; no dispatch occurred."
        continue
      fi
      ATTEMPT_UUID="$(cat /proc/sys/kernel/random/uuid)"
      export OPENCLAW_PROOF_ATTEMPT_ID="${RUN_ID}-${ATTEMPT_UUID}"
      export OPENCLAW_ROW_NONCE="R-CD-TOKEN-${ATTEMPT_UUID}"
      ACTIVE_TOKEN_RUN_DIR="$RUN_DIR"
      ACTIVE_TOKEN_PHASE="prepared"
      ACTIVE_TOKEN_ATTEMPT_HASH="$(printf '%s' "$OPENCLAW_PROOF_ATTEMPT_ID" | sha256sum | cut -c1-16)"
      ACTIVE_TOKEN_NONCE_HASH="$(printf '%s' "$OPENCLAW_ROW_NONCE" | sha256sum | cut -c1-16)"
      jq -n \
        --arg attemptIdHash "$ACTIVE_TOKEN_ATTEMPT_HASH" \
        --arg rowNonceHash "$ACTIVE_TOKEN_NONCE_HASH" \
        --arg candidateSha "$OPENCLAW_CANDIDATE_SHA" \
        --arg runtimeBuildSha "$OPENCLAW_RUNTIME_BUILD_SHA" \
        --arg startedAt "$RUN_STARTED_AT" \
        '{schema:"openclaw.k6.r-cd-token.attempt-state.v1",row:"R-CD-TOKEN",attemptIdHash:$attemptIdHash,rowNonceHash:$rowNonceHash,candidateSha:$candidateSha,runtimeBuildSha:$runtimeBuildSha,startedAt:$startedAt,phase:"prepared",proofTerminal:false,consumptionState:"not-yet-dispatched",automaticRetryAllowed:false}' \
        > "$RUN_DIR/attempt-state.json"
    fi
    if [[ "$ROW_ID" == "R-CD-TOKEN" ]]; then
      export OPENCLAW_SEAT_CLASS="$(jq -r '.seat.class // "unknown"' "$RUN_DIR/seat-readiness.json" 2>/dev/null || echo unknown)"
      if [[ "$OPENCLAW_SEAT_CLASS" != "raw-final-text" ]]; then
        RUN_ENDED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
        jq \
          --arg endedAt "$RUN_ENDED_AT" \
          --arg surfaceClass "$OPENCLAW_SEAT_CLASS" \
          '. + {endedAt:$endedAt,phase:"pre-dispatch-surface-gate",proofTerminal:true,consumptionState:"not-dispatched",automaticRetryAllowed:false,verdict:"PARTIAL-candidate",surfaceClass:$surfaceClass,effectiveExitCode:0}' \
          "$RUN_DIR/attempt-state.json" > "$RUN_DIR/attempt-state.json.tmp"
        mv "$RUN_DIR/attempt-state.json.tmp" "$RUN_DIR/attempt-state.json"
        jq -n \
          --arg endedAt "$RUN_ENDED_AT" \
          --arg surfaceClass "$OPENCLAW_SEAT_CLASS" \
          '{k6ExitCode:0,postprocessExitCode:0,effectiveExitCode:0,endedAt:$endedAt,verdict:"PARTIAL-candidate",verdictSource:"pre-dispatch-surface-gate",summaryFileVerdict:null,vuLogVerdict:null,summaryFiles:[],evidence:{row:"R-CD-TOKEN",surface_class:$surfaceClass,dispatched:false},candidateOnly:true,foldRequiresReview:true,terminal:true,observability:{traceStatus:"not-applicable",traceId:null,tempoTraceJson:null,correlationReceipt:null,serviceLogStatus:"not-started",serviceLog:null,serviceLogCapture:null,serviceLogRedaction:null},review:{status:"review-pending",pendingReceipts:["raw-final-text-origin","parser-detected","queue-identity","child-spawned","child-completed","parent-return-event","tempo-trace-json","continuation-trace-correlation"]}}' \
          > "$RUN_DIR/run-result.json"
        rm -f "$RUN_DIR/.started"
        ACTIVE_TOKEN_PHASE="pre-dispatch-surface-gate"
        ACTIVE_TOKEN_RUN_DIR=""
        PROVISIONAL_RUN_DIR=""
        ROWS_TERMINAL_PRE_DISPATCH=$((ROWS_TERMINAL_PRE_DISPATCH + 1))
        set_budget_row_status "$ROW_ID" "pre-dispatch-terminal"
        echo "[$ROW_ID] PARTIAL-candidate: seat readiness class '$OPENCLAW_SEAT_CLASS' is not scanner-supported raw-final-text; no dispatch occurred."
        continue
      fi
      # R-CD-TOKEN is never allowed to fall back to the configured/live
      # session. The scenario independently checks creation success and key
      # distinctness before it can send the proof prompt.
      export OPENCLAW_CREATE_DISPOSABLE_SESSION=true
    fi
    PRIVATE_K6_LOG="$(mktemp "${TMPDIR:-/tmp}/openclaw-k6-log.XXXXXX")"
    PRIVATE_EVIDENCE_FILE="$(mktemp "${TMPDIR:-/tmp}/openclaw-k6-evidence.XXXXXX")"
    PRIVATE_GATEWAY_LOG="$(mktemp "${TMPDIR:-/tmp}/openclaw-gateway-journal.XXXXXX")"
    GATEWAY_UNIT=""
    if [[ "$OFFLINE_ONLY" != "true" ]]; then GATEWAY_UNIT="$(jq -er '.bindings.unit' "$RUN_DIR/seat-readiness.json")"; fi
    GATEWAY_JOURNAL_CURSOR=""
    GATEWAY_JOURNAL_METHOD="unavailable"
    GATEWAY_JOURNAL_RC=1
    if [[ "$OFFLINE_ONLY" != "true" ]] && command -v journalctl >/dev/null 2>&1; then
      GATEWAY_JOURNAL_CURSOR="$(
        journalctl --user -u "$GATEWAY_UNIT" --show-cursor -n 0 --no-pager 2>/dev/null \
          | sed -n 's/^-- cursor: //p' \
          | tail -n 1
      )"
    fi
    SOURCE_CONTRACT_FILE=""
    SOURCE_CONTRACT_TRANSPORT="$(jq -r '.transport // empty' "$MANIFEST_FILE")"
    if [[ "$SOURCE_CONTRACT_TRANSPORT" == "github-source-contract" ]]; then
      SOURCE_CONTRACT_REPOSITORY="$(jq -r '.sourceContract.repository // empty' "$MANIFEST_FILE")"
      SOURCE_CONTRACT_PATH="$(jq -r '.sourceContract.path // empty' "$MANIFEST_FILE")"
      SOURCE_CONTRACT_LEGACY_PATH="$(jq -r 'if .rowId == "R-OBS-STATUS" then .sourceContract.legacyPath // empty else empty end' "$MANIFEST_FILE")"
      if [[ ! "$SOURCE_CONTRACT_REPOSITORY" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ||
            ! "$SOURCE_CONTRACT_PATH" =~ ^[A-Za-z0-9_./-]+$ ||
            "$SOURCE_CONTRACT_PATH" == *".."* ||
            ( -n "$SOURCE_CONTRACT_LEGACY_PATH" &&
              ( ! "$SOURCE_CONTRACT_LEGACY_PATH" =~ ^[A-Za-z0-9_./-]+$ ||
                "$SOURCE_CONTRACT_LEGACY_PATH" == *".."* ) ) ]]; then
        echo "[$ROW_ID] SOURCE CONTRACT CONFIG INVALID; running k6 as BAD_PROOF." >&2
        SOURCE_CONTRACT_FILE="$(mktemp "${TMPDIR:-/tmp}/openclaw-k6-source.XXXXXX")"
        : > "$SOURCE_CONTRACT_FILE"
      else
        SOURCE_CONTRACT_FILE="$(mktemp "${TMPDIR:-/tmp}/openclaw-k6-source.XXXXXX")"
        SOURCE_CONTRACT_URL="https://raw.githubusercontent.com/${SOURCE_CONTRACT_REPOSITORY}/${OPENCLAW_CANDIDATE_SHA}/${SOURCE_CONTRACT_PATH}"
        if ! fetch_source_contract "$SOURCE_CONTRACT_URL" > "$SOURCE_CONTRACT_FILE"; then
          if [[ -n "$SOURCE_CONTRACT_LEGACY_PATH" ]]; then
            SOURCE_CONTRACT_URL="https://raw.githubusercontent.com/${SOURCE_CONTRACT_REPOSITORY}/${OPENCLAW_CANDIDATE_SHA}/${SOURCE_CONTRACT_LEGACY_PATH}"
            if fetch_source_contract "$SOURCE_CONTRACT_URL" > "$SOURCE_CONTRACT_FILE"; then
              SOURCE_CONTRACT_PATH="$SOURCE_CONTRACT_LEGACY_PATH"
            else
              echo "[$ROW_ID] EXACT CANDIDATE SOURCE PREFETCH FAILED; running k6 as BAD_PROOF." >&2
              : > "$SOURCE_CONTRACT_FILE"
            fi
          else
            echo "[$ROW_ID] EXACT CANDIDATE SOURCE PREFETCH FAILED; running k6 as BAD_PROOF." >&2
            : > "$SOURCE_CONTRACT_FILE"
          fi
        fi
      fi
      export OPENCLAW_STATUS_SOURCE_PATH="$SOURCE_CONTRACT_FILE"
      export OPENCLAW_STATUS_SOURCE_RELATIVE_PATH="$SOURCE_CONTRACT_PATH"
    else
      unset OPENCLAW_STATUS_SOURCE_PATH
      unset OPENCLAW_STATUS_SOURCE_RELATIVE_PATH
    fi
    POSTPROCESS_RC=0
    # Last budget check before dispatch. The run directory holds no evidence
    # yet, so it is removed exactly as an infrastructure stop removes it, and
    # the row is not run.
    if token_budget_tripped; then
      rm -rf "$RUN_DIR"
      PROVISIONAL_RUN_DIR=""
      ACTIVE_TOKEN_RUN_DIR=""
      break
    fi
    if [[ "$ROW_ID" == "R-CD-TOKEN" ]]; then ACTIVE_TOKEN_PHASE="k6-running"; fi
    # Last assertion before unapproved bytes could be executed.
    assert_row_bytes_frozen "$ROW_ID" "pre-k6-execution"
    # From here the directory holds real candidate evidence and must survive.
    PROVISIONAL_RUN_DIR=""
    ROWS_DISPATCHED=$((ROWS_DISPATCHED + 1))
    set_budget_row_status "$ROW_ID" "dispatched"
    set +e
    if [[ "$TOKEN_BUDGET_ARMED" == "true" ]]; then
      # Budgeted: k6 runs in the background so a trip can stop it mid-row.
      k6 run "scenarios/$SCENARIO_FILE" > "$PRIVATE_K6_LOG" 2>&1 &
      K6_PID=$!
      while kill -0 "$K6_PID" 2>/dev/null; do
        if token_budget_tripped; then
          BUDGET_STOPPED_ROW="$ROW_ID"
          BUDGET_STOPPED_AT="$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)"
          echo "[$ROW_ID] TOKEN BUDGET TRIPPED: stopping the running k6 row." >&2
          stop_k6_row
          break
        fi
        sleep 0.2
      done
      wait "$K6_PID"
      k6_rc=$?
      K6_PID=""
      # k6 has exited, so its log holds every session it created.
      harvest_token_budget_ownership "$ROW_ID"
      # A trip mid-row, or one that landed as k6 exited, cuts the run's
      # sessions off now, before this row's post-processing.
      token_budget_checkpoint
    else
      if [[ "$OFFLINE_ONLY" == "true" ]]; then
        run_with_minimal_env env OPENCLAW_CANDIDATE_SHA="$OPENCLAW_CANDIDATE_SHA" OPENCLAW_SEAT_NAME="$OPENCLAW_SEAT_NAME" OPENCLAW_ROW_MANIFEST="$MANIFEST_FILE" OPENCLAW_STATUS_SOURCE_PATH="${OPENCLAW_STATUS_SOURCE_PATH:-}" OPENCLAW_STATUS_SOURCE_RELATIVE_PATH="${OPENCLAW_STATUS_SOURCE_RELATIVE_PATH:-}" k6 run "scenarios/$SCENARIO_FILE" > "$PRIVATE_K6_LOG" 2>&1
      else
        k6 run "scenarios/$SCENARIO_FILE" > "$PRIVATE_K6_LOG" 2>&1
      fi
      k6_rc=$?
    fi
    set -e
    if [[ "$BUDGET_STOPPED_ROW" == "$ROW_ID" ]]; then
      jq -n \
        --arg row "$ROW_ID" \
        --arg stoppedAt "$BUDGET_STOPPED_AT" \
        --argjson k6ExitCode "$k6_rc" \
        --argjson trip "$(token_budget_trip_json)" \
        '{schema:"openclaw.k6.token-budget-row-stop.v1", row:$row, stoppedAt:$stoppedAt, k6ExitCode:$k6ExitCode, trip:$trip, matrixReceipt:"token-budget-receipt.json", note:"the token budget stopped this row mid-run; its evidence is incomplete and it is not a candidate verdict"}' \
        > "$RUN_DIR/budget-stop.json"
    fi
    if [[ "$ROW_ID" == "R-CD-TOKEN" ]]; then ACTIVE_TOKEN_PHASE="postprocess"; fi
    RUN_ENDED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

    set +e
    if [[ -n "$GATEWAY_JOURNAL_CURSOR" ]]; then
      journalctl \
        --user \
        -u "$GATEWAY_UNIT" \
        --after-cursor="$GATEWAY_JOURNAL_CURSOR" \
        --output=short-iso-precise \
        --no-pager \
        > "$PRIVATE_GATEWAY_LOG" 2>&1
      GATEWAY_JOURNAL_RC="$?"
      GATEWAY_JOURNAL_METHOD="cursor"
    fi
    if [[ "$OFFLINE_ONLY" != "true" && "$GATEWAY_JOURNAL_RC" -ne 0 ]] && command -v journalctl >/dev/null 2>&1; then
      journalctl \
        --user \
        -u "$GATEWAY_UNIT" \
        --since "$RUN_STARTED_AT" \
        --until "$RUN_ENDED_AT" \
        --output=short-iso-precise \
        --no-pager \
        > "$PRIVATE_GATEWAY_LOG" 2>&1
      GATEWAY_JOURNAL_RC="$?"
      GATEWAY_JOURNAL_METHOD="utc-window-fallback"
    fi
    set -e
    GATEWAY_JOURNAL_STATUS="captured"
    if [[ "$GATEWAY_JOURNAL_RC" -ne 0 ]]; then
      GATEWAY_JOURNAL_STATUS="unavailable"
    fi
    if [[ "$OFFLINE_ONLY" == "true" ]]; then GATEWAY_JOURNAL_STATUS="not-applicable"; GATEWAY_JOURNAL_METHOD="not-applicable"; fi
    jq -n \
      --arg unit "$GATEWAY_UNIT" \
      --arg method "$GATEWAY_JOURNAL_METHOD" \
      --arg status "$GATEWAY_JOURNAL_STATUS" \
      --arg startedAt "$RUN_STARTED_AT" \
      --arg endedAt "$RUN_ENDED_AT" \
      --argjson exitCode "$GATEWAY_JOURNAL_RC" \
      --argjson rawLines "$(wc -l < "$PRIVATE_GATEWAY_LOG")" \
      '{
        schema: "openclaw.k6.gateway-journal-capture.v1",
        unit: $unit,
        method: $method,
        status: $status,
        startedAt: $startedAt,
        endedAt: $endedAt,
        exitCode: $exitCode,
        rawLines: $rawLines
      }' > "$RUN_DIR/gateway-journal-capture.json"

    find . -maxdepth 1 -type f -name '*summary.json' -newer "$RUN_DIR/.started" -print -exec mv {} "$RUN_DIR" \;
    if ! node "$EVIDENCE_EXTRACTOR" \
      --input "$PRIVATE_K6_LOG" \
      --out "$PRIVATE_EVIDENCE_FILE" \
      > "$RUN_DIR/evidence-extraction.json" 2> "$RUN_DIR/evidence-extraction.error.log"; then
      echo "[$ROW_ID] EVIDENCE EXTRACTION FAILED; see $RUN_DIR/evidence-extraction.error.log" >&2
      : > "$PRIVATE_EVIDENCE_FILE"
      POSTPROCESS_RC=1
    else
      rm -f "$RUN_DIR/evidence-extraction.error.log"
    fi
    SUMMARY_VERDICT="unknown"
    SUMMARY_VERDICT_SOURCE="none"
    SUMMARY_FILE_VERDICT="unknown"
    VU_LOG_VERDICT="$(
      grep -oE 'VERDICT: (PASS|PARTIAL|HONEST-LIMIT|FAIL)-candidate' "$PRIVATE_K6_LOG" \
        | tail -n 1 \
        | sed 's/^VERDICT: //' \
        || true
    )"
    SUMMARY_FILES_JSON="[]"
    if find "$RUN_DIR" -maxdepth 1 -type f -name '*summary.json' | grep -q .; then
      SUMMARY_FILES_JSON="$(find "$RUN_DIR" -maxdepth 1 -type f -name '*summary.json' -print0 | xargs -0 -r -n1 basename | jq -R . | jq -s .)"
      SUMMARY_FILE_VERDICT="$(find "$RUN_DIR" -maxdepth 1 -type f -name '*summary.json' -print0 | xargs -0 -r jq -r 'select(.verdict != null) | .verdict' | head -n 1)"
      if [[ -z "$SUMMARY_FILE_VERDICT" ]]; then SUMMARY_FILE_VERDICT="unknown"; fi
    fi
    if [[ -n "$VU_LOG_VERDICT" ]]; then
      SUMMARY_VERDICT="$VU_LOG_VERDICT"
      SUMMARY_VERDICT_SOURCE="vu-log"
    elif [[ "$SUMMARY_FILE_VERDICT" != "unknown" ]]; then
      SUMMARY_VERDICT="$SUMMARY_FILE_VERDICT"
      SUMMARY_VERDICT_SOURCE="summary-file"
    fi
    ORIGINAL_SUMMARY_VERDICT="$SUMMARY_VERDICT"
    VERDICT_POLICY_APPLIED="false"
    VERDICT_POLICY_REASON=""
    if [[ "$SUMMARY_VERDICT" == "HONEST-LIMIT-candidate" ]]; then
      if [[ "$ROW_ID" != "R-RC-2" ]]; then
        VERDICT_POLICY_REASON="only R-RC-2 may use HONEST-LIMIT-candidate; this row is preserved as PARTIAL-candidate"
      elif ! jq -e '
        select(
          .row == "R-RC-2" and
          .parent_dispatch_accepted == true and
          .delegate_requested == true and
          .child_session_observed == true and
          .delegate_child_report_observed == true and
          .child_reported_context_threshold == true and
          .request_compaction_tool_result_observed == true and
          .request_compaction_receipt_role == "toolResult" and
          .request_compaction_receipt_tool_name == "request_compaction" and
          .request_compaction_receipt_status == "rejected" and
          .request_compaction_invocation_bound == true and
          .request_compaction_rejected_context_threshold == true and
          .request_compaction_context_measured == true and
          .child_yield_bound == true and
          .child_wake_turn_bound == true and
          .guard == "context_threshold"
        )
      ' "$PRIVATE_EVIDENCE_FILE" >/dev/null 2>&1; then
        VERDICT_POLICY_REASON="R-RC-2 HONEST-LIMIT-candidate requires a nonce-bound, measured (contextUsage present) request_compaction toolResult rejected by context_threshold after the nonce-bound continue_work yield; incomplete evidence is preserved as PARTIAL-candidate"
      fi
      if [[ -n "$VERDICT_POLICY_REASON" ]]; then
        SUMMARY_VERDICT="PARTIAL-candidate"
        SUMMARY_VERDICT_SOURCE="${SUMMARY_VERDICT_SOURCE}+honest-limit-policy"
        VERDICT_POLICY_APPLIED="true"
      fi
    elif [[ "$SUMMARY_VERDICT" == "PASS-candidate" && "$ROW_ID" == "R-RC-2" ]]; then
      if ! jq -e '
        select(
          .row == "R-RC-2" and
          .parent_dispatch_accepted == true and
          .delegate_requested == true and
          .child_session_observed == true and
          .delegate_child_report_observed == true and
          .post_compaction_path_observed == true and
          .request_compaction_tool_result_observed == true and
          .request_compaction_receipt_role == "toolResult" and
          .request_compaction_receipt_tool_name == "request_compaction" and
          .request_compaction_receipt_status == "compaction_requested" and
          .request_compaction_invocation_bound == true and
          .child_yield_bound == true and
          .child_wake_turn_bound == true and
          .request_compaction_accepted == true
        )
      ' "$PRIVATE_EVIDENCE_FILE" >/dev/null 2>&1; then
        VERDICT_POLICY_REASON="R-RC-2 PASS-candidate requires a nonce-bound accepted request_compaction toolResult plus the post-compaction child return; incomplete evidence is preserved as PARTIAL-candidate"
        SUMMARY_VERDICT="PARTIAL-candidate"
        SUMMARY_VERDICT_SOURCE="${SUMMARY_VERDICT_SOURCE}+r-rc-2-pass-policy"
        VERDICT_POLICY_APPLIED="true"
      fi
    fi
    if [[ "$VERDICT_POLICY_APPLIED" == "true" ||
          ( -n "$VU_LOG_VERDICT" &&
          "$SUMMARY_FILE_VERDICT" != "unknown" &&
          "$VU_LOG_VERDICT" != "$SUMMARY_FILE_VERDICT" ) ]]; then
      jq -n \
        --arg schema "openclaw.k6.verdict-reconciliation.v1" \
        --arg selected "$SUMMARY_VERDICT" \
        --arg selectedSource "$SUMMARY_VERDICT_SOURCE" \
        --arg vuLog "$VU_LOG_VERDICT" \
        --arg summaryFile "$SUMMARY_FILE_VERDICT" \
        --arg original "$ORIGINAL_SUMMARY_VERDICT" \
        --arg policyApplied "$VERDICT_POLICY_APPLIED" \
        --arg policyReason "$VERDICT_POLICY_REASON" \
        '{
          schema: $schema,
          selectedVerdict: $selected,
          selectedSource: $selectedSource,
          vuLogVerdict: $vuLog,
          summaryFileVerdict: $summaryFile,
          verdictPolicyApplied: ($policyApplied == "true"),
          honestLimitPolicyApplied: (($policyApplied == "true") and ($original == "HONEST-LIMIT-candidate")),
          reason: (if $policyApplied == "true"
            then $policyReason
            else "k6 handleSummary executes outside VU state; the VU-emitted verdict owns live evidence classification"
            end)
        }' > "$RUN_DIR/verdict-reconciliation.json"
    fi
    TRACE_STATUS="unknown"
    TRACE_ID=""
    TEMPO_TRACE_PATH=""
    TEMPO_TRACE_JSON=""
    CORRELATION_RECEIPT_PATH=""
    CORRELATION_RECEIPT=""
    REVIEW_PENDING_RECEIPTS='[]'
    if [[ "$OFFLINE_ONLY" != "true" && "$GATEWAY_JOURNAL_STATUS" != "captured" ]]; then
      REVIEW_PENDING_RECEIPTS='["gateway-journal"]'
    fi
    # A row the budget stopped mid-run can never read as review-complete.
    if [[ "$BUDGET_STOPPED_ROW" == "$ROW_ID" ]]; then
      REVIEW_PENDING_RECEIPTS="$(jq -cn --argjson current "$REVIEW_PENDING_RECEIPTS" '$current + ["budget-stop"] | unique')"
    fi
    # R-CW-3 owns a manual reason-telemetry/redaction review receipt (#1727).
    # The generic pending list only ever tracked acquisition debt, so a
    # successful trace fetch used to leave this row with an empty list and a
    # "ready-for-human-review" status that nobody had reviewed.  Seed the
    # manifest-declared manual receipt here; nothing below removes it.
    R_CW_3_REVIEW_REQUIRED=false
    if [[ "$ROW_ID" == "R-CW-3" ]] &&
       [[ "$(jq -r '((.liveRunSafety.requiredReceipts // []) | any(. == "reason-telemetry-redaction-review"))' "$MANIFEST_FILE")" == "true" ]]; then
      R_CW_3_REVIEW_REQUIRED=true
      REVIEW_PENDING_RECEIPTS="$(
        jq -cn --argjson current "$REVIEW_PENDING_RECEIPTS" \
          '$current + ["reason-telemetry-redaction-review"] | unique'
      )"
    fi
    if [[ -s "$PRIVATE_EVIDENCE_FILE" ]]; then
      if jq -e 'select(has("trace_id"))' "$PRIVATE_EVIDENCE_FILE" >/dev/null; then
        TRACE_ID="$(jq -r 'select((.trace_id // "") != "") | .trace_id' "$PRIVATE_EVIDENCE_FILE" | head -n 1)"
      fi
    fi
    # A continuation row always goes through the collector, and only a trace
    # plus the correlation receipt the collector names for this tool counts as
    # captured. Anything less leaves both receipts pending (#600), so the
    # envelope writer cannot call the review complete.
    token_budget_checkpoint
    if [[ "$OFFLINE_ONLY" == "true" ]]; then
      TRACE_STATUS="not-applicable"
      if [[ -n "$TRACE_ID" ]]; then POSTPROCESS_RC=1; fi
      TRACE_ID=""
      if [[ "$TRACE_REQUIRED" == "true" ]]; then
        REVIEW_PENDING_RECEIPTS="$(jq -cn --argjson current "$REVIEW_PENDING_RECEIPTS" --argjson trace "$TRACE_PENDING_RECEIPTS" '$current + $trace | unique')"
      fi
    elif [[ "$TRACE_CONTINUATION" == "true" ]]; then
      COLLECTOR_RESULT="$RUN_DIR/continuation-trace-collector.json"
      COLLECTOR_ERROR="$RUN_DIR/continuation-trace-collector.error.log"
      TRACE_COLLECTED=false
      if node "$CONTINUATION_TRACE_COLLECTOR" \
        --run-dir "$RUN_DIR" \
        --root "$OUT_ROOT" \
        --matrix-id "$MATRIX_ID" \
        --manifest "$MANIFEST_FILE" \
        --seat "$OPENCLAW_SEAT_NAME" \
        --evidence "$PRIVATE_EVIDENCE_FILE" \
        --tempo-url "$OPENCLAW_PROOFS_TEMPO_BASE_URL" \
        > "$COLLECTOR_RESULT" 2> "$COLLECTOR_ERROR"; then
        # Unparseable collector output is a missing trace for this row, not a
        # reason to abort the matrix under set -e.
        TRACE_ID="$(jq -r '.traceId // empty' "$COLLECTOR_RESULT" 2>/dev/null || true)"
        TEMPO_TRACE_JSON="$(jq -r '.traceFile // empty' "$COLLECTOR_RESULT" 2>/dev/null || true)"
        CORRELATION_RECEIPT="$(jq -r '.receiptFile // empty' "$COLLECTOR_RESULT" 2>/dev/null || true)"
        if [[ "$TRACE_ID" =~ ^[0-9a-f]{32}$ &&
              "$TEMPO_TRACE_JSON" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ && -s "$RUN_DIR/$TEMPO_TRACE_JSON" &&
              "$CORRELATION_RECEIPT" == "$TRACE_CORRELATION_RECEIPT.json" && -s "$RUN_DIR/$CORRELATION_RECEIPT" ]]; then
          TRACE_COLLECTED=true
        else
          echo "collector exited 0 without a trace id, trace JSON and $TRACE_CORRELATION_RECEIPT.json receipt" >> "$COLLECTOR_ERROR"
        fi
      fi
      if [[ "$TRACE_COLLECTED" == "true" ]]; then
        TEMPO_TRACE_PATH="$RUN_DIR/$TEMPO_TRACE_JSON"
        CORRELATION_RECEIPT_PATH="$RUN_DIR/$CORRELATION_RECEIPT"
        TRACE_STATUS="present"
        rm -f "$COLLECTOR_ERROR"
        echo "[$ROW_ID] CONTINUATION TRACE: $TEMPO_TRACE_PATH"
        echo "[$ROW_ID] CORRELATION RECEIPT: $CORRELATION_RECEIPT_PATH"
      else
        TRACE_STATUS="missing"
        TRACE_ID=""
        TEMPO_TRACE_JSON=""
        CORRELATION_RECEIPT=""
        REVIEW_PENDING_RECEIPTS="$(
          jq -cn \
            --argjson current "$REVIEW_PENDING_RECEIPTS" \
            --argjson trace "$TRACE_PENDING_RECEIPTS" \
            '$current + $trace | unique'
        )"
        echo "[$ROW_ID] TRACE CORRELATION FAILED; see $COLLECTOR_ERROR" >&2
        if [[ "${OPENCLAW_PROOFS_K6_TEMPO_REQUIRED:-false}" == "true" ]]; then
          POSTPROCESS_RC=1
        fi
      fi
    elif [[ -n "$TRACE_ID" ]]; then
      TEMPO_TRACE_JSON="tempo-trace-${TRACE_ID:0:12}.json"
      TEMPO_TRACE_PATH="$RUN_DIR/$TEMPO_TRACE_JSON"
      if node scripts/fetch-tempo-trace.mjs --trace-id "$TRACE_ID" --tempo-url "$OPENCLAW_PROOFS_TEMPO_BASE_URL" --out "$TEMPO_TRACE_PATH" > "$RUN_DIR/tempo-trace-receipt.json" 2> "$RUN_DIR/tempo-trace-error.log"; then
        TRACE_STATUS="present"
        echo "[$ROW_ID] TEMPO TRACE: $TEMPO_TRACE_PATH"
      else
        TRACE_STATUS="missing"
        if [[ "$TRACE_REQUIRED" == "true" ]]; then
          REVIEW_PENDING_RECEIPTS="$(
            jq -cn --argjson current "$REVIEW_PENDING_RECEIPTS" --argjson trace "$TRACE_PENDING_RECEIPTS" \
              '$current + $trace | unique'
          )"
        fi
        echo "[$ROW_ID] TEMPO TRACE FETCH FAILED; see $RUN_DIR/tempo-trace-error.log" >&2
        if [[ "${OPENCLAW_PROOFS_K6_TEMPO_REQUIRED:-false}" == "true" ]]; then
          POSTPROCESS_RC=1
        fi
      fi
    elif [[ "$TRACE_REQUIRED" == "true" ]]; then
      TRACE_STATUS="missing"
      REVIEW_PENDING_RECEIPTS="$(
        jq -cn --argjson current "$REVIEW_PENDING_RECEIPTS" --argjson trace "$TRACE_PENDING_RECEIPTS" \
          '$current + $trace | unique'
      )"
    fi

    # R-CD-2 owns one candidate verdict surface.  Its scenario deliberately
    # emits PARTIAL; only this resolver may join its private accepted-run
    # lifecycle with the matching continuation trace/chain receipt.
    R_CD_2_RECEIPT=""
    R_CD_2_RECEIPT_SHA256=""
    if [[ "$ROW_ID" == "R-CD-2" ]]; then
      R_CD_2_RECEIPT="r-cd-2-authoritative-receipt.json"
      RESOLVER_ARGS=(
        --run-dir "$RUN_DIR"
        --root "$OUT_ROOT"
        --matrix-id "$MATRIX_ID"
        --evidence "$PRIVATE_EVIDENCE_FILE"
      )
      if [[ -n "$CORRELATION_RECEIPT_PATH" && -f "$CORRELATION_RECEIPT_PATH" ]]; then
        RESOLVER_ARGS+=(--correlation "$CORRELATION_RECEIPT_PATH")
      fi
      if node "$R_CD_2_RECEIPT_RESOLVER" "${RESOLVER_ARGS[@]}" > "$RUN_DIR/r-cd-2-authoritative-resolution.json" &&
         jq -e --arg matrixId "$MATRIX_ID" \
           '.authorityValidated == true and .matrixId == $matrixId' \
           "$RUN_DIR/r-cd-2-authoritative-resolution.json" >/dev/null; then
        # The row-list runner itself—not only the writer/postprocessor path—must
        # carry the signed receipt declaration into run-result.json.  Candidate
        # routing verifies this digest before it can publish an R-CD-2 envelope.
        R_CD_2_RECEIPT_SHA256="$(node --input-type=module -e 'import { createHash } from "node:crypto"; import { readFileSync } from "node:fs"; process.stdout.write(createHash("sha256").update(readFileSync(process.argv[1])).digest("hex"));' "$RUN_DIR/$R_CD_2_RECEIPT")"
        SUMMARY_VERDICT="$(jq -r '.verdict // "PARTIAL-candidate"' "$RUN_DIR/$R_CD_2_RECEIPT")"
        SUMMARY_VERDICT_SOURCE="r-cd-2-authoritative-receipt"
        SUMMARY_FILE_VERDICT="$SUMMARY_VERDICT"
        VU_LOG_VERDICT=""
      else
        SUMMARY_VERDICT="PARTIAL-candidate"
        SUMMARY_VERDICT_SOURCE="r-cd-2-authoritative-receipt-missing"
        POSTPROCESS_RC=1
      fi
    fi

    R_CD_TOKEN_RECEIPT=""
    R_CD_TOKEN_RECEIPT_SHA256=""
    if [[ "$ROW_ID" == "R-CD-TOKEN" ]]; then
      R_CD_TOKEN_RECEIPT="r-cd-token-authoritative-receipt.json"
      TOKEN_RESOLVER_ARGS=(--run-dir "$RUN_DIR" --evidence "$PRIVATE_EVIDENCE_FILE")
      if [[ -n "$CORRELATION_RECEIPT_PATH" && -f "$CORRELATION_RECEIPT_PATH" ]]; then
        TOKEN_RESOLVER_ARGS+=(--correlation "$CORRELATION_RECEIPT_PATH")
      fi
      if node "$R_CD_TOKEN_RECEIPT_RESOLVER" "${TOKEN_RESOLVER_ARGS[@]}" > "$RUN_DIR/r-cd-token-authoritative-resolution.json"; then
        SUMMARY_VERDICT="$(jq -r '.verdict // "PARTIAL-candidate"' "$RUN_DIR/$R_CD_TOKEN_RECEIPT")"
        SUMMARY_VERDICT_SOURCE="r-cd-token-authoritative-receipt"
        SUMMARY_FILE_VERDICT="$SUMMARY_VERDICT"
        VU_LOG_VERDICT=""
        R_CD_TOKEN_RECEIPT_SHA256="$(sha256sum "$RUN_DIR/$R_CD_TOKEN_RECEIPT" | cut -d' ' -f1)"
      else
        SUMMARY_VERDICT="PARTIAL-candidate"
        SUMMARY_VERDICT_SOURCE="r-cd-token-authoritative-receipt-missing"
        POSTPROCESS_RC=1
      fi
    fi

    if ! node "$ARTIFACT_SANITIZER" \
      --input "$PRIVATE_EVIDENCE_FILE" \
      --out "$RUN_DIR/evidence.jsonl" \
      --lines-out "$RUN_DIR/evidence-lines.log" \
      --receipt-out "$RUN_DIR/evidence-redaction.json" \
      --log-input "$PRIVATE_K6_LOG" \
      --log-out "$RUN_DIR/k6.log" \
      --service-log-input "$PRIVATE_GATEWAY_LOG" \
      --service-log-out "$RUN_DIR/gateway-journal.log" \
      --service-log-receipt-out "$RUN_DIR/gateway-journal-redaction.json" \
      > "$RUN_DIR/evidence-redaction.stdout.json" 2> "$RUN_DIR/evidence-redaction.error.log"; then
      echo "[$ROW_ID] PUBLIC ARTIFACT REDACTION FAILED; see $RUN_DIR/evidence-redaction.error.log" >&2
      REVIEW_PENDING_RECEIPTS="$(jq -cn --argjson current "$REVIEW_PENDING_RECEIPTS" '$current + ["public-safe-evidence"] | unique')"
      POSTPROCESS_RC=1
      if [[ ! -f "$RUN_DIR/k6.log" ]]; then
        printf '%s\n' 'Public k6 log unavailable: redaction failed; private log withheld.' > "$RUN_DIR/k6.log"
      fi
      if [[ ! -f "$RUN_DIR/gateway-journal.log" ]]; then
        printf '%s\n' 'Public gateway journal unavailable: redaction failed; private log withheld.' > "$RUN_DIR/gateway-journal.log"
      fi
      [[ -f "$RUN_DIR/evidence.jsonl" ]] || : > "$RUN_DIR/evidence.jsonl"
      [[ -f "$RUN_DIR/evidence-lines.log" ]] || : > "$RUN_DIR/evidence-lines.log"
    else
      rm -f "$RUN_DIR/evidence-redaction.error.log"
    fi
    # R-CW-3 row-scoped review join (#1727).  The helper reviews the public
    # artifacts this run actually produced and binds its receipt to the exact
    # candidate, matrix, run and collected trace; the correlation receipt
    # supplies trace identity because public evidence leaves trace_id null.
    # It runs after redaction so it reads the same public bytes a reviewer
    # will.  Helper success records a bound receipt — it never discharges the
    # manual review debt, never rewrites the VU verdict, and never implies
    # coordinator acceptance.  A missing, failed or unbindable review stays
    # explicit as its own pending receipt.
    R_CW_3_REVIEW_RECEIPT=""
    R_CW_3_REVIEW_SHA256=""
    R_CW_3_REVIEW_VERDICT=""
    R_CW_3_REVIEW_STATUS="not-applicable"
    if [[ "$R_CW_3_REVIEW_REQUIRED" == "true" ]]; then
      R_CW_3_REVIEW_RECEIPT="r-cw-3-reason-telemetry-review.json"
      R_CW_3_REVIEW_STATUS="review-join-invalid"
      R_CW_3_REVIEW_ARGS=(
        --run-dir "$RUN_DIR"
        --out "$RUN_DIR/$R_CW_3_REVIEW_RECEIPT"
        --metadata "$RUN_DIR/runner-metadata.json"
        --expect-candidate-sha "$OPENCLAW_CANDIDATE_SHA"
        --expect-run-id "$RUN_ID"
        --expect-matrix-id "$MATRIX_ID"
      )
      if [[ -n "$TEMPO_TRACE_PATH" && -f "$TEMPO_TRACE_PATH" ]]; then
        R_CW_3_REVIEW_ARGS+=(--tempo-trace "$TEMPO_TRACE_PATH")
      fi
      if [[ -n "$TRACE_ID" ]]; then
        R_CW_3_REVIEW_ARGS+=(--expect-trace-id "$TRACE_ID")
      fi
      if [[ -n "$CORRELATION_RECEIPT_PATH" && -f "$CORRELATION_RECEIPT_PATH" ]]; then
        R_CW_3_REVIEW_ARGS+=(--correlation "$CORRELATION_RECEIPT_PATH")
      fi
      if node "$R_CW_3_REVIEW_HELPER" "${R_CW_3_REVIEW_ARGS[@]}" \
        > "$RUN_DIR/r-cw-3-review-join.json" 2> "$RUN_DIR/r-cw-3-review-join.error.log"; then
        R_CW_3_REVIEW_STATUS="review-join-passed"
        rm -f "$RUN_DIR/r-cw-3-review-join.error.log"
        echo "[$ROW_ID] REASON TELEMETRY REVIEW JOIN: $RUN_DIR/$R_CW_3_REVIEW_RECEIPT"
      else
        echo "[$ROW_ID] REASON TELEMETRY REVIEW JOIN FAILED; see $RUN_DIR/r-cw-3-review-join.error.log" >&2
        REVIEW_PENDING_RECEIPTS="$(
          jq -cn --argjson current "$REVIEW_PENDING_RECEIPTS" \
            '$current + ["reason-telemetry-redaction-review-join"] | unique'
        )"
      fi
      if [[ -f "$RUN_DIR/$R_CW_3_REVIEW_RECEIPT" ]]; then
        R_CW_3_REVIEW_SHA256="$(sha256sum "$RUN_DIR/$R_CW_3_REVIEW_RECEIPT" | cut -d' ' -f1)"
        R_CW_3_REVIEW_VERDICT="$(jq -r '.verdict // ""' "$RUN_DIR/$R_CW_3_REVIEW_RECEIPT")"
      else
        R_CW_3_REVIEW_RECEIPT=""
        R_CW_3_REVIEW_STATUS="review-join-missing"
      fi
      echo "[$ROW_ID] REASON TELEMETRY REVIEW: $R_CW_3_REVIEW_STATUS; manual reason-telemetry-redaction-review debt retained."
    fi
    if [[ "$ROW_ID" == "R-CD-2" && -f "$RUN_DIR/$R_CD_2_RECEIPT" ]]; then
      # Provider/RPC/journal capture remains private for this row.  The signed,
      # allowlisted receipt is the sole public candidate evidence and the sole
      # verdict authority; raw trace and correlation inputs are not exported.
      jq -cn --arg verdict "$SUMMARY_VERDICT" --arg receipt "$R_CD_2_RECEIPT" \
        '{row:"R-CD-2", verdict:$verdict, authoritativeReceipt:$receipt}' > "$RUN_DIR/evidence.jsonl"
      printf '%s\n' 'R-CD-2 private acquisition withheld; inspect the authoritative receipt.' > "$RUN_DIR/evidence-lines.log"
      printf '%s\n' 'R-CD-2 private k6 acquisition withheld; inspect the authoritative receipt.' > "$RUN_DIR/k6.log"
      printf '%s\n' 'R-CD-2 private gateway acquisition withheld; inspect the authoritative receipt.' > "$RUN_DIR/gateway-journal.log"
      rm -f "$TEMPO_TRACE_PATH" "$CORRELATION_RECEIPT_PATH"
      TRACE_ID=""
      TEMPO_TRACE_JSON=""
      CORRELATION_RECEIPT=""
      CORRELATION_RECEIPT_PATH=""
      TRACE_STATUS="r-cd-2-authoritative-receipt"
    fi
    cat "$RUN_DIR/k6.log"
    rm -f "$PRIVATE_K6_LOG" "$PRIVATE_EVIDENCE_FILE" "$PRIVATE_GATEWAY_LOG"
    PRIVATE_K6_LOG=""
    PRIVATE_EVIDENCE_FILE=""
    PRIVATE_GATEWAY_LOG=""

    if [[ "$OFFLINE_ONLY" != "true" && "$GATEWAY_JOURNAL_RC" -ne 0 && "${OPENCLAW_PROOFS_SERVICE_LOG_REQUIRED:-true}" == "true" ]]; then
      POSTPROCESS_RC=1
    fi

    EVIDENCE_JSON="null"
    if [[ -s "$RUN_DIR/evidence.jsonl" ]]; then
      EVIDENCE_JSON="$(head -n 1 "$RUN_DIR/evidence.jsonl")"
      if [[ -z "$EVIDENCE_JSON" ]]; then EVIDENCE_JSON="null"; fi
    fi
    EFFECTIVE_RC="$k6_rc"
    if [[ "$EFFECTIVE_RC" -eq 0 && "$POSTPROCESS_RC" -ne 0 ]]; then
      EFFECTIVE_RC="$POSTPROCESS_RC"
    fi
    AUTHORITATIVE_RECEIPT=""
    AUTHORITATIVE_RECEIPT_SHA256=""
    AUTHORITATIVE_RECEIPT_SOURCE=""
    if [[ "$ROW_ID" == "R-CD-2" ]]; then
      AUTHORITATIVE_RECEIPT="$R_CD_2_RECEIPT"
      AUTHORITATIVE_RECEIPT_SHA256="$R_CD_2_RECEIPT_SHA256"
      AUTHORITATIVE_RECEIPT_SOURCE="r-cd-2-row-scoped-resolver"
    elif [[ "$ROW_ID" == "R-CD-TOKEN" ]]; then
      AUTHORITATIVE_RECEIPT="$R_CD_TOKEN_RECEIPT"
      AUTHORITATIVE_RECEIPT_SHA256="$R_CD_TOKEN_RECEIPT_SHA256"
      AUTHORITATIVE_RECEIPT_SOURCE="r-cd-token-row-scoped-resolver"
    fi
    jq -n \
      --argjson rc "$k6_rc" \
      --argjson postprocessRc "$POSTPROCESS_RC" \
      --argjson effectiveRc "$EFFECTIVE_RC" \
      --arg ended "$RUN_ENDED_AT" \
      --arg traceStatus "$TRACE_STATUS" \
      --arg traceId "$TRACE_ID" \
      --arg tempoTraceJson "$TEMPO_TRACE_JSON" \
      --arg correlationReceipt "$CORRELATION_RECEIPT" \
      --arg lifecycleReceipt "$R_CD_2_RECEIPT" \
      --arg authoritativeReceipt "$AUTHORITATIVE_RECEIPT" \
      --arg authoritativeReceiptSource "$AUTHORITATIVE_RECEIPT_SOURCE" \
      --arg authoritativeReceiptSha256 "$AUTHORITATIVE_RECEIPT_SHA256" \
      --arg serviceLogStatus "$GATEWAY_JOURNAL_STATUS" \
      --arg verdict "$SUMMARY_VERDICT" \
      --arg verdictSource "$SUMMARY_VERDICT_SOURCE" \
      --arg summaryFileVerdict "$SUMMARY_FILE_VERDICT" \
      --arg vuLogVerdict "$VU_LOG_VERDICT" \
      --argjson summaryFiles "$SUMMARY_FILES_JSON" \
      --argjson evidence "$EVIDENCE_JSON" \
      --argjson reviewPendingReceipts "$REVIEW_PENDING_RECEIPTS" \
      --arg rowReviewStatus "$R_CW_3_REVIEW_STATUS" \
      --arg rowReviewReceipt "$R_CW_3_REVIEW_RECEIPT" \
      --arg rowReviewSha256 "$R_CW_3_REVIEW_SHA256" \
      --arg rowReviewVerdict "$R_CW_3_REVIEW_VERDICT" \
      '{k6ExitCode:$rc, postprocessExitCode:$postprocessRc, effectiveExitCode:$effectiveRc, endedAt:$ended, verdict:(if $verdict == "unknown" then null else $verdict end), verdictSource:$verdictSource, summaryFileVerdict:(if $summaryFileVerdict == "unknown" then null else $summaryFileVerdict end), vuLogVerdict:(if $vuLogVerdict == "" then null else $vuLogVerdict end), summaryFiles:$summaryFiles, evidence:$evidence, candidateOnly:true, foldRequiresReview:true, authoritativeReceipt:(if $authoritativeReceiptSha256 == "" then null else {file:$authoritativeReceipt, sha256:$authoritativeReceiptSha256, validated:true, source:$authoritativeReceiptSource} end), observability:{traceStatus:$traceStatus, traceId:(if $traceId == "" then null else $traceId end), tempoTraceJson:(if $tempoTraceJson == "" then null else $tempoTraceJson end), correlationReceipt:(if $correlationReceipt == "" then null else $correlationReceipt end), lifecycleReceipt:(if $lifecycleReceipt == "" then null else $lifecycleReceipt end), serviceLogStatus:$serviceLogStatus, serviceLog:"gateway-journal.log", serviceLogCapture:"gateway-journal-capture.json", serviceLogRedaction:"gateway-journal-redaction.json"}, review:{status:(if ($reviewPendingReceipts|length)>0 then "review-pending" else "ready-for-human-review" end), pendingReceipts:$reviewPendingReceipts, rowReview:(if $rowReviewStatus == "not-applicable" then null else {receipt:(if $rowReviewReceipt == "" then null else $rowReviewReceipt end), sha256:(if $rowReviewSha256 == "" then null else $rowReviewSha256 end), verdict:(if $rowReviewVerdict == "" then null else $rowReviewVerdict end), status:$rowReviewStatus, source:"r-cw-3-row-scoped-review-join", manualAcceptanceRequired:true, coordinatorAccepted:false} end)}}' \
      > "$RUN_DIR/run-result.json"
    if [[ "$ROW_ID" == "R-CD-TOKEN" ]]; then
      jq \
        --arg endedAt "$RUN_ENDED_AT" \
        --arg verdict "$SUMMARY_VERDICT" \
        --argjson effectiveExitCode "$EFFECTIVE_RC" \
        '. + {endedAt:$endedAt,phase:"terminal-result-written",proofTerminal:true,consumptionState:(if $verdict == "PASS-candidate" then "complete" else "non-pass-terminal" end),automaticRetryAllowed:false,verdict:(if $verdict == "unknown" then "PARTIAL-candidate" else $verdict end),effectiveExitCode:$effectiveExitCode}' \
        "$RUN_DIR/attempt-state.json" > "$RUN_DIR/attempt-state.json.tmp"
      mv "$RUN_DIR/attempt-state.json.tmp" "$RUN_DIR/attempt-state.json"
      ACTIVE_TOKEN_PHASE="terminal-result-written"
      ACTIVE_TOKEN_RUN_DIR=""
    fi
    # A review-complete candidate can now receive a public-safe routing
    # envelope. Review-pending runs intentionally remain represented only by
    # run-result.json so review-debt can route their missing receipts; neither
    # form is canonical proof or an automatic fold input.
    #
    # DOCS_REF was frozen before the first row fired. Ambient HEAD is never
    # re-read here: a mid-matrix checkout change must not silently relabel the
    # harness that produced this receipt.
    if node "$CANDIDATE_RESULT_VALIDATOR" \
      --manifest "$MANIFEST_FILE" \
      --candidate-dir "$RUN_DIR" \
      --docs-ref "$DOCS_REF" \
      --out "$RUN_DIR/candidate-run-result.json" \
      > "$RUN_DIR/candidate-run-result-validation.json" \
      2> "$RUN_DIR/candidate-run-result-validation.error.log"; then
      rm -f "$RUN_DIR/candidate-run-result-validation.error.log"
      echo "[$ROW_ID] CANDIDATE REVIEW ENVELOPE: $RUN_DIR/candidate-run-result.json"
    else
      rm -f "$RUN_DIR/candidate-run-result.json"
      echo "[$ROW_ID] Candidate routing envelope withheld: review is incomplete or its identity contract did not validate." >&2
    fi
    METRICS_ARGS=(--run-dir "$RUN_DIR" --prometheus-out "$RUN_DIR/openclaw-proofs-k6.prom" --otlp-out "$RUN_DIR/openclaw-proofs-k6.otlp.json")
    if [[ -n "${OPENCLAW_PROOFS_K6_OTLP_ENDPOINT:-}" ]]; then
      METRICS_ARGS+=(--push-otlp "$OPENCLAW_PROOFS_K6_OTLP_ENDPOINT")
    fi
    if node scripts/export-row-metrics.mjs "${METRICS_ARGS[@]}" > "$RUN_DIR/metrics-export.json"; then
      echo "[$ROW_ID] METRICS: $RUN_DIR/openclaw-proofs-k6.prom"
    else
      echo "[$ROW_ID] METRICS EXPORT FAILED; see $RUN_DIR/metrics-export.json" >&2
      if [[ "${OPENCLAW_PROOFS_K6_METRICS_REQUIRED:-false}" == "true" ]]; then
        exit 1
      fi
    fi
    rm -f "$RUN_DIR/.started"
    if [[ "$BUDGET_STOPPED_ROW" == "$ROW_ID" ]]; then
      set_budget_row_status "$ROW_ID" "budget-stopped"
    else
      set_budget_row_status "$ROW_ID" "completed"
    fi

    echo "[$ROW_ID] ARTIFACTS: $RUN_DIR"
    if [[ "$EFFECTIVE_RC" -ne 0 ]]; then
      echo "[$ROW_ID] FAILED with effective exit code $EFFECTIVE_RC. Public-safe artifacts preserved."
      MATRIX_ROW_FAILURES+=("$ROW_ID:$EFFECTIVE_RC")
      if [[ "$MATRIX_EXIT_CODE" -eq 0 ]]; then
        MATRIX_EXIT_CODE="$EFFECTIVE_RC"
      fi
      echo "[$ROW_ID] Continuing matrix so later rows retain their one-shot execution and receipts."
      continue
    fi

    echo "[$ROW_ID] COMPLETED."

    # Observability hints
    if [[ "$OFFLINE_ONLY" == "true" ]]; then
      echo "Offline evidence only: no deployed runtime, signed Gateway readiness, session or fresh trace."
    else
      echo "Observability check: query Grafana for run/nonce or review Tempo traces if trace ID was emitted."
    fi
  fi
done

# The meter takes its last reading on the way out, so the receipt also records
# what was consumed after a stop. A trip at any point, that last reading
# included, makes the run a budget abort. A trip found before that reading
# gets its cutoff (if a row stop has not made it already) and the drain
# window, metered; a trip found only in the last reading still gets the
# cutoff, but nothing meters after it, and the receipt says so.
if [[ "$TOKEN_BUDGET_ARMED" == "true" ]]; then
  if token_budget_tripped; then
    token_budget_cutoff
    token_budget_drain
  fi
  stop_token_budget_meter
  if [[ -n "$BUDGET_RUNNER_TRIP" ]] || jq -e '.trip != null' "$BUDGET_STATE" >/dev/null 2>&1; then
    if [[ "$BUDGET_CUTOFF_DONE" != "true" ]]; then
      token_budget_cutoff
      BUDGET_DRAIN_METERED=false
      BUDGET_DRAIN_REASON="trip-in-final-reading"
    fi
    write_token_budget_drain
    BUDGET_VERDICT="BUDGET-ABORT"
    for BUDGET_ROW in "${ROW_ARRAY[@]}"; do
      BUDGET_ROW="$(printf '%s' "$BUDGET_ROW" | tr '[:lower:]' '[:upper:]')"
      [[ -n "$BUDGET_ROW" ]] || continue
      if [[ -z "${BUDGET_ROW_STATUS[$BUDGET_ROW]:-}" ]]; then echo "[$BUDGET_ROW] NOT-RUN (budget)"; fi
    done
    BUDGET_ABORT_REASON="$(jq -r '.trip.reason // empty' "$BUDGET_STATE" 2>/dev/null || true)"
    write_token_budget_receipt "BUDGET-ABORT" "$BUDGET_ABORT_EXIT" "${BUDGET_ABORT_REASON:-$BUDGET_RUNNER_TRIP}"
  else
    BUDGET_VERDICT="WITHIN-BUDGET"
    write_token_budget_receipt "WITHIN-BUDGET" 0 ""
  fi
fi

REPORT_PATH="$OUT_ROOT/report.html"
if node scripts/render-run-report.mjs --root "$OUT_ROOT" --out "$REPORT_PATH" > "$OUT_ROOT/report-receipt.json" 2> "$OUT_ROOT/report-error.log"; then
  echo "REPORT: $REPORT_PATH"
else
  echo "REPORT GENERATION FAILED; see $OUT_ROOT/report-error.log" >&2
  if [[ "${OPENCLAW_PROOFS_K6_REPORT_REQUIRED:-false}" == "true" ]]; then
    exit 1
  fi
fi

echo ""
echo "=========================================================="
echo "Runner execution finished."
if [[ "$BUDGET_VERDICT" == "BUDGET-ABORT" ]]; then
  echo "TOKEN BUDGET ABORT: the run was stopped at its token budget; see $OUT_ROOT/token-budget-receipt.json" >&2
  exit "$BUDGET_ABORT_EXIT"
fi
if [[ "${#MATRIX_ROW_FAILURES[@]}" -gt 0 ]]; then
  echo "Rows with non-zero effective exits: ${MATRIX_ROW_FAILURES[*]}" >&2
  exit "$MATRIX_EXIT_CODE"
fi
