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
  --out DIR        where results go: a new or empty directory
  --work DIR       short, empty directory for the Gateway's HOME and sockets
  --cases "A:B .." shape:direct or shape:script (default: all of them)
  --rounds N       turns per case; the first is the first turn after start (default 2).
                   With 1 there is no later turn, so it can't be a full pass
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
[[ $rounds =~ ^[1-9][0-9]*$ ]] || { echo "--rounds needs a whole number, 1 or more" >&2; exit 2; }
if [ -n "$longid" ] && [ "$rounds" -lt 2 ]; then
  echo "--long-id changes the history before round 2: use --rounds 2 or more" >&2
  exit 2
fi
[ -n "$cases" ] || cases=$all
[ -n "$node" ] || node=$(command -v node) || { echo "no node" >&2; exit 2; }
command -v bwrap >/dev/null || { echo "bwrap is needed to keep the run off the network" >&2; exit 2; }
build=$(cd "$build" && pwd) || exit 2
for c in $cases; do
  case " $all " in *" ${c%%:*}:"*) ;; *) echo "unknown case: $c" >&2; exit 2 ;; esac
  case $c in *:direct | *:script) ;; *) echo "a case is shape:direct or shape:script, not $c" >&2; exit 2 ;; esac
done
mkdir -p "$out" "$work/home" || exit 2
if [ -n "$(ls -A "$out")" ]; then
  echo "$out already has files in it: use a new directory, so old results can't count for this run" >&2
  exit 2
fi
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
built=$(python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1]))["commit"])' "$build/dist/build-info.json") || exit 8
if [ "$built" != "$sha" ]; then
  echo "the build is from $built, not $sha" >&2
  exit 8
fi

# Each case gets its own process namespace. When the case ends, the kernel kills everything in it,
# also processes that detached or changed their environment. This counts what is left, by namespace.
# It prints a number, or "unknown" if a process that could belong to it can't be checked. A process
# can't move itself to another top-level cgroup, so one that is in another (a pod, say) can't belong.
slice() { sed -n 's,^0::/\([^/]*\).*,\1,p' "$1/cgroup" 2>/dev/null; }
left() {
  local ns=$1 n=0 unknown=0 p link own
  own=$(slice /proc/self)
  for p in /proc/[0-9]*; do
    if link=$(readlink "$p/ns/pid" 2>/dev/null); then
      [ "$link" != "pid:[$ns]" ] || n=$((n + 1))
    elif awk -v me="$UID" '/^Uid:/ { mine = $2 == me } /^NSpid:/ { nested = NF > 2 } END { exit !(mine && nested) }' "$p/status" 2>/dev/null \
      && [ "$(slice "$p")" = "$own" ]; then
      unknown=$((unknown + 1))
    fi
  done
  if [ "$n" = 0 ] && [ "$unknown" != 0 ]; then echo unknown; else echo "$n"; fi
}

if [ -s "$work/namespace" ]; then
  still=$(left "$(cat "$work/namespace")")
  if [ "$still" != 0 ]; then
    echo "stopping: processes of the last run in $work are still alive ($still)" >&2
    exit 7
  fi
fi

run=$(cat /proc/sys/kernel/random/uuid)
printf '{"run": "%s", "build": "%s", "rounds": %s, "cases": "%s"}\n' "$run" "$sha" "$rounds" "$cases" >"$out/run.json"

chrt -i -p 0 $$ 2>/dev/null
renice -n 19 $$ >/dev/null 2>&1

for c in $cases; do
  shape=${c%%:*}
  via=${c#*:}
  o="$out/$shape-$via"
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
    bwrap --unshare-net --unshare-pid --die-with-parent --dev-bind / / --proc /proc --info-fd 8 \
    "$node" "${flags[@]}" --import ./scripts/tsx.mjs "$here/shape.mts" "$build" "$shape" "$rounds" "$o.json") \
    >"$o.out.txt" 2>&1 8>"$o.namespace.json" 9>&-
  rc=$?
  sleep 2
  ns=$(sed -n 's/.*"pid-namespace": *\([0-9][0-9]*\).*/\1/p' "$o.namespace.json")
  if [ -n "$ns" ]; then
    echo "$ns" >"$work/namespace"
    still=$(left "$ns")
  else
    still=unknown
  fi
  {
    echo "run=$run"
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
  if [ "$still" != 0 ]; then
    echo "stopping: processes of this case are still alive ($still)" >&2
    break
  fi
done

python3 -I "$here/report.py" "$out" >"$out/TABLE.md"
rc=$?
cat "$out/TABLE.md"
[ "${still:-unknown}" = 0 ] || exit 7
exit "$rc"
