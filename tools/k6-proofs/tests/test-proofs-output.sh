#!/usr/bin/env bash
set -euo pipefail

SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEST_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/k6-proofs-output.XXXXXX")"
trap 'rm -rf "$TEST_ROOT"' EXIT
mkdir -p "$TEST_ROOT/tools/k6-proofs/scripts" "$TEST_ROOT/home"
cp "$SOURCE/proofs.sh" "$TEST_ROOT/tools/k6-proofs/proofs.sh"
cat > "$TEST_ROOT/tools/k6-proofs/scripts/run-proofs.sh" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$@" > "$PROOF_TEST_ARGS"
printf '%s\n' "${K6_PROOF_OUT_DIR:-}" > "$PROOF_TEST_ENV"
STUB
chmod +x "$TEST_ROOT/tools/k6-proofs/scripts/run-proofs.sh"

PROOFS="$TEST_ROOT/tools/k6-proofs/proofs.sh"
export PROOF_TEST_ARGS="$TEST_ROOT/args" PROOF_TEST_ENV="$TEST_ROOT/env"
SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
DOCS=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb

K6_PROOF_OUT_DIR="$TEST_ROOT/from-env" "$PROOFS" live R-CW-2 "$SHA" --docs-ref "$DOCS" --session test > "$TEST_ROOT/output"
if grep -qx -- '--out-dir' "$PROOF_TEST_ARGS"; then exit 1; fi
[[ "$(cat "$PROOF_TEST_ENV")" == "$TEST_ROOT/from-env" ]]
grep -Fqx "Candidate artifact root: $TEST_ROOT/from-env" "$TEST_ROOT/output"

env -u K6_PROOF_OUT_DIR HOME="$TEST_ROOT/home" "$PROOFS" live R-CW-2 "$SHA" --docs-ref "$DOCS" --session test > "$TEST_ROOT/output"
if grep -qx -- '--out-dir' "$PROOF_TEST_ARGS"; then exit 1; fi
[[ "$(cat "$PROOF_TEST_ENV")" == "$TEST_ROOT/home/proof-runs/"* ]]
[[ -d "$(cat "$PROOF_TEST_ENV")" ]]

K6_PROOF_OUT_DIR="$TEST_ROOT/from-env" "$PROOFS" live R-CW-2 "$SHA" --docs-ref "$DOCS" --session test --out-dir "$TEST_ROOT/explicit" > "$TEST_ROOT/output"
grep -qx -- '--out-dir' "$PROOF_TEST_ARGS"
[[ "$(cat "$PROOF_TEST_ENV")" == "$TEST_ROOT/explicit" ]]

printf 'PASS: live evidence root honors env, defaults durable, and explicit path wins\n'
