#!/usr/bin/env bash
# Runs continuation cases against a private Gateway on one built OpenClaw checkout.
# See README.md in this directory.
set -uo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
all="work-text:direct work-msg:direct wake-empty:script prompt-empty:direct del-text:direct del-msg:direct wake-del-text:direct wake-del-msg:direct wake-del-empty:script prompt-del-empty:script del-busy:direct work-busy:direct dup-inbound:direct restart-work:direct restart-child:direct"
build='' sha='' out='' work='' node='' cases='' rounds=2 limit=900 noopt=0 revision='' longid=''

usage() {
  cat >&2 <<'USAGE'
usage: run.sh --build DIR --sha FULL_SHA --out DIR --work DIR [options]
  --build DIR      built OpenClaw checkout (built with OPENCLAW_BUILD_PRIVATE_QA=1)
  --sha SHA        the exact 40-character commit the build must be
  --out DIR        where results go
  --work DIR       short, empty directory for the Gateway's HOME and sockets
  --cases "A:B .." shape:direct or shape:script (default: all of them)
  --rounds N       turns per case; the first is the first turn after start (default 2)
  --limit SEC      time limit per case (default 900)
  --node PATH      node binary (default: the one on PATH)
  --no-opt         run every node process with V8's optimiser off
  --parent-revision  reset the parent session first, so it has a revision
  --long-id N      before round 2, make one stored tool-call id N characters longer
USAGE
  exit 2
}

while [ $# -gt 0 ]; do
  case $1 in
    --build) build=${2:?}; shift 2 ;;
    --sha) sha=${2:?}; shift 2 ;;
    --out) out=${2:?}; shift 2 ;;
    --work) work=${2:?}; shift 2 ;;
    --cases) cases=${2:?}; shift 2 ;;
    --rounds) rounds=${2:?}; shift 2 ;;
    --limit) limit=${2:?}; shift 2 ;;
    --node) node=${2:?}; shift 2 ;;
    --no-opt) noopt=1; shift ;;
    --parent-revision) revision=1; shift ;;
    --long-id) longid=${2:?}; shift 2 ;;
    *) usage ;;
  esac
done

[ -n "$build" ] && [ -n "$out" ] && [ -n "$work" ] || usage
[[ $sha =~ ^[0-9a-f]{40}$ ]] || { echo "--sha needs the full 40-character commit" >&2; exit 2; }
if [ -n "$longid" ] && [ "$rounds" -lt 2 ]; then
  echo "--long-id changes the history before round 2: use --rounds 2 or more" >&2
  exit 2
fi
[ -n "$cases" ] || cases=$all
[ -n "$node" ] || node=$(command -v node) || { echo "no node" >&2; exit 2; }
command -v bwrap >/dev/null || { echo "bwrap is needed to keep the run off the network" >&2; exit 2; }
build=$(cd "$build" && pwd) || exit 2
mkdir -p "$out" "$work/home" || exit 2
out=$(cd "$out" && pwd)
work=$(cd "$work" && pwd)

exec 9>"$work/lock"
flock -n 9 || { echo "another run is using $work" >&2; exit 9; }

if [ "$(git -C "$build" rev-parse HEAD)" != "$sha" ]; then
  echo "the checkout is not $sha" >&2
  exit 8
fi
if [ -n "$(git -C "$build" status --porcelain --untracked-files=no)" ]; then
  echo "the checkout has changed files" >&2
  exit 8
fi
if ! grep -q "$sha" "$build/dist/build-info.json"; then
  echo "the build is not from $sha" >&2
  exit 8
fi

# Every process of a run carries this HOME, so what is left over can be counted without
# matching names.
left() {
  local n=0 p
  for p in /proc/[0-9]*; do
    if tr '\0' '\n' 2>/dev/null <"$p/environ" | grep -qx "HOME=$work/home"; then
      n=$((n + 1))
    fi
  done 2>/dev/null
  echo "$n"
}

chrt -i -p 0 $$ 2>/dev/null
renice -n 19 $$ >/dev/null 2>&1

failed=0
for c in $cases; do
  shape=${c%%:*}
  via=${c#*:}
  o="$out/$shape-$via"
  if [ "$(left)" != 0 ]; then
    echo "stopping: a process of an earlier case is still alive" >&2
    exit 7
  fi
  vars=(
    HOME="$work/home" PATH="$(dirname "$node"):/usr/bin:/bin" LANG=C.UTF-8
    TMPDIR="$work" OPENCLAW_INTERNAL_WORKER_TMPDIR="$work"
    OPENCLAW_BUILD_PRIVATE_QA=1 OPENCLAW_ENABLE_PRIVATE_QA_CLI=1
    QA_VIA="$via"
  )
  flags=()
  [ -n "$revision" ] && vars+=(QA_PARENT_REVISION=1)
  [ -n "$longid" ] && vars+=(QA_LONGID="$longid")
  if [ "$noopt" = 1 ]; then
    vars+=(NODE_OPTIONS="--require=$here/noopt.cjs" QA_NOOPT_LOG="$o.noopt.txt")
    flags+=(--no-opt)
  fi
  started=$(date -u +%FT%TZ)
  (cd "$build" && env -i "${vars[@]}" timeout -k 20 "$limit" \
    bwrap --unshare-net --die-with-parent --dev-bind / / \
    "$node" "${flags[@]}" --import ./scripts/tsx.mjs "$here/shape.mts" "$build" "$shape" "$rounds" "$o.json") \
    >"$o.out.txt" 2>&1 9>&-
  rc=$?
  sleep 2
  still=$(left)
  {
    echo "case=$shape:$via"
    echo "build=$sha"
    echo "harness=$(sha256sum "$here/shape.mts" | cut -d' ' -f1)"
    echo "node=$("$node" --version)"
    echo "no_opt=$noopt parent_revision=${revision:-0} long_id=${longid:-0}"
    echo "started=$started"
    echo "ended=$(date -u +%FT%TZ)"
    echo "exit=$rc"
    echo "processes_left=$still"
  } >"$o.run.txt"
  echo "$shape $via: exit $rc, $still processes left"
  [ "$rc" = 0 ] || failed=1
  if [ "$still" != 0 ]; then
    echo "stopping: $still processes of this case are still alive" >&2
    exit 7
  fi
done

python3 -I "$here/report.py" "$out" >"$out/TABLE.md" || failed=1
cat "$out/TABLE.md"
exit "$failed"
