#!/usr/bin/env bash
# k6 PROOFS runner — fires a proof scenario with full stack integration
# Usage: ./run-proof.sh <scenario> [extra k6 args]
# Example: ./run-proof.sh preflight
#          ./run-proof.sh r-cd-1 --env GATEWAY_HOST=10.0.0.246
#
# Outputs:
#   - Metrics → ${OPENCLAW_PROOFS_PROMETHEUS_RW_URL:-Prometheus remote write} → Grafana
#   - Logs → stdout + Loki (via journal)
#   - Summary → ./<scenario>-summary.json + report.html (if handleSummary defined)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCENARIOS_DIR="${SCRIPT_DIR}/scenarios"

SCENARIO="${1:?Usage: ./run-proof.sh <scenario-name> [k6 args]}"
shift || true

# lib/gateway-ws.js connectFrame lets HARNESS_CLIENT_ID / HARNESS_CLIENT_MODE replace the
# harness client identity, the only one seat readiness checks admission for. Refuse either,
# from the environment (even empty) or anywhere in the k6 arguments (-e/--env), before k6 runs.
for HARNESS_OVERRIDE in HARNESS_CLIENT_ID HARNESS_CLIENT_MODE; do
  HARNESS_OVERRIDE_SET=""
  [[ -n "${!HARNESS_OVERRIDE+set}" ]] && HARNESS_OVERRIDE_SET=1
  for ARG in "$@"; do
    [[ "$ARG" == *"$HARNESS_OVERRIDE"* ]] && HARNESS_OVERRIDE_SET=1
  done
  if [[ -n "$HARNESS_OVERRIDE_SET" ]]; then
    echo "ERROR: harness-client-override-set:${HARNESS_OVERRIDE}; unset it: seat readiness vouches only for the harness client identity (lib/gateway-client-identity.mjs)" >&2
    exit 2
  fi
done

LOCK_FD=""
if [[ -n "${OPENCLAW_ROW_MANIFEST:-}" ]]; then
  GUARD_VARS="$(node "${SCRIPT_DIR}/scripts/live-run-guard.mjs" --manifest "${OPENCLAW_ROW_MANIFEST}" --shell)"
  eval "$GUARD_VARS"
  if [[ "${K6_PROOF_LOCK_REQUIRED:-0}" == "1" ]]; then
    LOCK_FD=9
    exec 9>"${K6_PROOF_LOCK_PATH}"
    if ! flock -n 9; then
      echo "ERROR: another k6 proof run is active for ${K6_PROOF_LOCK_LABEL}; same-session concurrency is not safe for this row" >&2
      exit 1
    fi
  fi
fi

# Resolve scenario file. The supplied manifest is the declaration of record for
# WHICH scenario proves a row. Several rows are proved by the shared
# static-corpus-row-validator and have no same-named scenario, so resolving by
# row name alone either runs an unrelated same-named file or reports a runnable
# row as missing. Name-based resolution stays the fallback, so invocations that
# pass no manifest are unaffected.
SCENARIO_FILE="${SCENARIOS_DIR}/${SCENARIO}.js"
if [[ -n "${K6_PROOF_SCENARIO_FILE:-}" && -f "${SCENARIOS_DIR}/${K6_PROOF_SCENARIO_FILE}" ]]; then
  DECLARED_SCENARIO_FILE="${SCENARIOS_DIR}/${K6_PROOF_SCENARIO_FILE}"
  if [[ "$DECLARED_SCENARIO_FILE" != "$SCENARIO_FILE" ]]; then
    echo "note: ${OPENCLAW_ROW_MANIFEST} declares scenario ${K6_PROOF_SCENARIO_FILE}; using it instead of ${SCENARIO}.js"
  fi
  SCENARIO_FILE="$DECLARED_SCENARIO_FILE"
fi
if [[ ! -f "$SCENARIO_FILE" ]]; then
  echo "ERROR: Scenario file not found: ${SCENARIO_FILE}"
  echo "Available scenarios:"
  ls "${SCENARIOS_DIR}"/*.js 2>/dev/null | xargs -I{} basename {} .js
  exit 1
fi

# Behavioral credit. The manifestless legacy scenarios (scenarios/r-cw-1.js,
# scenarios/r-cw.js) print "PASS (infrastructure)" without invoking any
# continuation, so selecting one by basename must never stand in for the row
# (openclaw-bootstrap#1974, 🌻 finding 1). Refuse them unless the operator
# explicitly asks for the infrastructure smoke, and then say it earns nothing.
set +e
CREDIT_NOTE="$(node "${SCRIPT_DIR}/scripts/scenario-credit.mjs" --scenario-file "$(basename "$SCENARIO_FILE")")"
CREDIT_RC=$?
set -e
if [[ "$CREDIT_RC" -eq 3 ]]; then
  if [[ "${OPENCLAW_PROOFS_ALLOW_INFRASTRUCTURE_ONLY:-}" != "1" ]]; then
    echo "ERROR: ${CREDIT_NOTE}" >&2
    echo "ERROR: refusing to run it; set OPENCLAW_PROOFS_ALLOW_INFRASTRUCTURE_ONLY=1 only for an infrastructure smoke, which is never row evidence" >&2
    exit 3
  fi
  echo "NOTICE: NO BEHAVIORAL CREDIT: ${CREDIT_NOTE}"
elif [[ "$CREDIT_RC" -ne 0 ]]; then
  echo "ERROR: scenario credit check failed for ${SCENARIO_FILE}" >&2
  exit 1
fi

# Auto-detect seat and SHA. Prefer OPENCLAW_* names used by manifests/workflow,
# but keep legacy PROOF_* as compatibility aliases.
SEAT="${OPENCLAW_SEAT_NAME:-${PROOF_SEAT:-$(hostname)}}"
SHA="${OPENCLAW_CANDIDATE_SHA:-${PROOF_SHA:-$(openclaw --version 2>/dev/null | awk '{print $3}' | tr -d '()' || echo 'unknown')}}"

# Portable observability endpoints. Fleet defaults keep current prince behavior, while
# OPENCLAW_PROOFS_* env vars let reviewers point the suite at their own stack.
TEMPO_BASE_URL="${OPENCLAW_PROOFS_TEMPO_BASE_URL:-${TEMPO_BASE_URL:-http://tempo.dandelion.cult}}"
LOKI_BASE_URL="${OPENCLAW_PROOFS_LOKI_BASE_URL:-${LOKI_BASE_URL:-http://loki.dandelion.cult}}"
PROMETHEUS_BASE_URL="${OPENCLAW_PROOFS_PROMETHEUS_BASE_URL:-${PROMETHEUS_BASE_URL:-http://prometheus.dandelion.cult}}"
PROM_URL="${OPENCLAW_PROOFS_PROMETHEUS_RW_URL:-${K6_PROMETHEUS_RW_SERVER_URL:-${PROMETHEUS_BASE_URL%/}/api/v1/write}}"

echo "═══════════════════════════════════════════════════════"
echo " k6 PROOFS: ${SCENARIO}"
echo " Seat: ${SEAT} | SHA: ${SHA}"
echo " Prometheus RW: ${PROM_URL}"
echo " Tempo: ${TEMPO_BASE_URL}"
echo " Loki: ${LOKI_BASE_URL}"
echo "═══════════════════════════════════════════════════════"

exec k6 run "${SCENARIO_FILE}" \
  --out "experimental-prometheus-rw" \
  --env "PROOF_SHA=${SHA}" \
  --env "PROOF_SEAT=${SEAT}" \
  --env "OPENCLAW_CANDIDATE_SHA=${SHA}" \
  --env "OPENCLAW_SEAT_NAME=${SEAT}" \
  --env "K6_PROMETHEUS_RW_SERVER_URL=${PROM_URL}" \
  --env "OPENCLAW_PROOFS_TEMPO_BASE_URL=${TEMPO_BASE_URL}" \
  --env "TEMPO_BASE_URL=${TEMPO_BASE_URL}" \
  --env "OPENCLAW_PROOFS_LOKI_BASE_URL=${LOKI_BASE_URL}" \
  --env "LOKI_BASE_URL=${LOKI_BASE_URL}" \
  --env "OPENCLAW_PROOFS_PROMETHEUS_BASE_URL=${PROMETHEUS_BASE_URL}" \
  --env "PROMETHEUS_BASE_URL=${PROMETHEUS_BASE_URL}" \
  "$@"
