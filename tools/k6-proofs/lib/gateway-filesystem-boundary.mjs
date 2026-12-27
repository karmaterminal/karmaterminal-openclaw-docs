/**
 * The filesystem boundary the R-CD-RECIPIENT-AUTHORITY control puts around the Gateway it starts and
 * around every command of the product it runs (scripts/run-recipient-authority-row.mjs).
 *
 * How it works. The control spawns `unshare`, which execs a short shell script, which execs `setpriv`,
 * which execs Node. Nothing forks, so Node keeps the PID and start ticks the control spawned, in the
 * host's PID namespace. On the way:
 *
 *   1. a new user namespace and a new mount namespace;
 *   2. a new, empty root: a tmpfs that gets only the paths in the plan (planGatewayBoundary). It's a list
 *      of what is shown, so a folder nobody thought of (/srv, /data, /root, /var) is simply not there;
 *   3. pivot_root into it, and the old root is unmounted. There is nothing left underneath to uncover;
 *   4. the root is made read-only, and the user namespace may hold one more user namespace;
 *   5. that one is made: the seat's own uid and gid again, no capability in any set, no-new-privs.
 *      The mounts belong to the namespace above it, so Node can't change them, and it can't make a
 *      namespace of its own to try from.
 *
 * The check (proveGatewayBoundary) reads the running process through /proc: its namespaces, its
 * capabilities, its whole mount table against the plan, and whether a canary file in the seat's home,
 * the proof folder and the seat's own folders are there under /proc/PID/root. A probe process started
 * the same way then tries to read that canary itself.
 *
 * What it doesn't do: the network is the host's, PIDs are the host's (names and command lines of other
 * processes can be read, their files, environment and memory can't), and system files in /usr, /sys
 * and the short list of /etc (ETC_SHOWN) can be read.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { RRA_BOUNDARY_CHECKS } from './recipient-authority-row.mjs';

const TOOL_DIRS = ['/usr/bin', '/usr/sbin', '/bin', '/sbin'];
const TOOLS = ['sh', 'unshare', 'setpriv', 'mount', 'umount', 'pivot_root', 'mkdir', 'rmdir', 'ln'];
const ROOT_FOLDERS = ['usr', 'bin', 'sbin', 'lib', 'lib32', 'lib64', 'libx32'];
/** What Node, the resolver and TLS read. Nothing else of /etc is shown. */
export const ETC_SHOWN = Object.freeze([
  'passwd', 'group', 'nsswitch.conf', 'hosts', 'host.conf', 'hostname', 'resolv.conf', 'gai.conf', 'services',
  'protocols', 'machine-id', 'localtime', 'timezone', 'locale.conf', 'os-release', 'shells', 'mime.types',
  'ld.so.cache', 'ld.so.conf', 'ld.so.conf.d', 'ssl', 'ca-certificates', 'pki', 'crypto-policies', 'alternatives', 'fonts',
]);
const DEVICES = ['null', 'zero', 'full', 'random', 'urandom'];
/** Folders of the seat's home that must never be there. The caller adds its own (key, artifacts, checkout). */
const SEAT_FOLDERS = ['.openclaw', '.ssh', '.config', '.gnupg', '.aws', '.codex', '.claude', '.copilot'];
/** The new root is put together on one of these, inside the new mount namespace only. */
const ROOT_PLACES = ['/mnt', '/media', '/srv', '/opt', '/var'];
const PROBE_TIMEOUT_MS = 60_000;

/**
 * Arguments: the place for the new root, the working folder, uid, gid, the full paths of unshare and
 * setpriv, then `<kind> <source> <target>` for each thing shown, then `--` and the command. Every path
 * is an argument, never part of the text. Its first step is to see that it is in a user namespace of its
 * own: run as root without one, the mounts below would change the host. The caller's PATH is put back before Node starts.
 */
const SCRIPT = `set -eu
place=$1 cwd=$2 uid=$3 gid=$4 unshare=$5 setpriv=$6; shift 6
given_path=$PATH; PATH=/usr/bin:/usr/sbin:/bin:/sbin
step=namespace; trap 'echo "gateway-boundary: failed at $step" >&2' EXIT
read -r inner outer count < /proc/self/uid_map; [ "$inner $outer $count" = "0 $uid 1" ]
step=root
mount -t tmpfs -o mode=0755,size=16m,nosuid,nodev tmpfs "$place"
while [ "$1" != -- ]; do
  kind=$1 from=$2 to=$place$3; step="show-$1"; shift 3
  case $kind in
    link) mkdir -p "\${to%/*}"; ln -s "$from" "$to"; continue ;;
    tmpfs) mkdir -p "$to"; mount -t tmpfs -o mode=1777,nosuid,nodev tmpfs "$to"; continue ;;
  esac
  if [ -d "$from" ]; then mkdir -p "$to"; else mkdir -p "\${to%/*}"; [ -e "$to" ] || : > "$to"; fi
  mount --rbind "$from" "$to"
  [ "$kind" = rw ] || mount -o bind,remount,ro=recursive "$to"
done
shift
step=pivot; mkdir "$place/.old"; cd "$place"; pivot_root . .old; cd /; umount -l /.old; rmdir /.old
step=root-read-only; mount -o remount,bind,ro /
step=one-more-user-namespace; echo 1 > /proc/sys/user/max_user_namespaces
step=working-folder; cd "$cwd"; unset OLDPWD
trap - EXIT; PATH=$given_path
exec "$unshare" --user --map-user="$uid" --map-group="$gid" --keep-caps \\
  "$setpriv" --inh-caps=-all --ambient-caps=-all --bounding-set=-all --no-new-privs -- "$@"
`;

/** Runs inside the boundary, as `node -e PROBE <json>`. It prints what it could and couldn't do. */
const PROBE = `
const fs = require('node:fs');
const ask = JSON.parse(process.argv[1]);
const read = (file) => { try { return { text: fs.readFileSync(file, 'utf8') }; } catch (error) { return { code: String(error.code) }; } };
const writable = (file) => { try { fs.accessSync(file, fs.constants.W_OK); return 'yes'; } catch (error) { return String(error.code); } };
const nest = require('node:child_process').spawnSync(ask.unshare, ['--user', ask.unshare, '--version']);
process.stdout.write(JSON.stringify({
  marker: read(ask.marker).text ?? null,
  canary: ask.canary.map((file) => read(file).code ?? 'read'),
  stage: writable(ask.stage),
  nest: nest.error ? null : nest.status,
  status: read('/proc/self/status').text ?? '',
  mounts: read('/proc/self/mountinfo').text ?? '',
}));
`;

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function realOrNull(file) {
  try {
    return realpathSync(file);
  } catch {
    return null;
  }
}

/** The real path of `file`, or of its nearest existing parent with the rest appended. */
function realAsFar(file) {
  const real = realOrNull(file);
  if (real) return real;
  const parent = path.dirname(file);
  return parent === file ? file : path.join(realAsFar(parent), path.basename(file));
}

/** `file`, every place a link at its end leads to (one that leads nowhere included), and its real path. */
function everyPlace(file) {
  const places = [file];
  for (let at = file; places.length < 40;) {
    let target;
    try {
      target = readlinkSync(at);
    } catch {
      break;
    }
    at = path.resolve(realAsFar(path.dirname(at)), target);
    places.push(at);
  }
  return [...places, realAsFar(file)];
}

const isSystemPath = (file) => ROOT_FOLDERS.some((name) => inside(`/${name}`, file));

/**
 * Work out what the Gateway gets to see. Pure reading, except that `node` is asked once for the
 * program it really runs (it may be a wrapper script). Returns { ok, refusals, boundary }.
 *
 * `hidden` are the caller's own seat paths (the observer key, the artifact folder, the docs checkout).
 * They, the seat's home and SEAT_FOLDERS may neither sit inside a shown folder nor hold one. If one of
 * them is a link, that holds for the link and for what it leads to.
 */
export function planGatewayBoundary({ home, proofDir, stageDir, node, hidden = [], gatewayEnv = {}, toolDirs = TOOL_DIRS }) {
  const refusals = [];
  const refuse = (code, detail) => refusals.push({ code, detail });
  const done = (boundary = null) => ({ ok: refusals.length === 0, refusals, boundary: refusals.length === 0 ? boundary : null });

  const tools = {};
  for (const name of TOOLS) {
    tools[name] = toolDirs.map((dir) => path.join(dir, name)).find((file) => existsSync(file)) ?? null;
    if (!tools[name]) refuse('gateway-boundary-tool-missing', `${name} is not installed, and the Gateway is never started without its boundary`);
  }
  if (refusals.length) return done();

  const nodeFile = typeof node === 'string' && path.isAbsolute(node) ? realOrNull(node) : null;
  const asked = nodeFile ? spawnSync(nodeFile, ['-p', 'process.execPath'], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: PROBE_TIMEOUT_MS }) : null;
  const program = asked?.status === 0 ? realOrNull(asked.stdout.trim()) : null;
  if (!program) {
    refuse('gateway-boundary-node', '--node must be the full path of a Node program, or of a wrapper that starts one');
    return done();
  }

  const seatHome = realAsFar(home);
  const shown = [proofDir, stageDir, nodeFile, program].map(realAsFar);
  const hiddenPaths = [...new Set([...SEAT_FOLDERS.map((name) => path.join(seatHome, name)), '/run/user', ...hidden].flatMap(everyPlace))];
  if (hiddenPaths.some(isSystemPath)) {
    refuse('gateway-boundary-shows-seat', 'one of the seat\'s own paths is, or leads to, a system folder the Gateway can read');
    return done();
  }
  for (const folder of shown) {
    if (inside(folder, seatHome) || hiddenPaths.some((file) => inside(folder, file) || inside(file, folder))) {
      refuse('gateway-boundary-shows-seat', 'the proof folder, the stage or Node holds one of the seat\'s own paths, or sits in one');
      return done();
    }
  }
  // A program the Gateway is told to start must be there.
  for (const [name, value] of Object.entries(gatewayEnv)) {
    if (name === 'NODE_OPTIONS' || !path.isAbsolute(value)) continue;
    const real = realOrNull(value);
    if (!real || !(isSystemPath(value) || shown.some((folder) => inside(folder, value) && inside(folder, real)))) {
      refuse('gateway-boundary-env-not-shown', `${name} names a file the Gateway can't see inside its boundary`);
      return done();
    }
  }

  const specs = [];
  const add = (kind, from, to) => specs.push({ kind, from, to });
  for (const name of ROOT_FOLDERS) {
    const file = `/${name}`;
    if (!existsSync(file)) continue;
    if (lstatSync(file).isSymbolicLink()) add('link', readlinkSync(file), file);
    else add('ro', file, file);
  }
  for (const name of ETC_SHOWN) {
    const real = realOrNull(`/etc/${name}`);
    if (real) add('ro', real, `/etc/${name}`);
  }
  for (const name of DEVICES) add('rw', `/dev/${name}`, `/dev/${name}`);
  for (const [name, target] of [['fd', 'fd'], ['stdin', 'fd/0'], ['stdout', 'fd/1'], ['stderr', 'fd/2']]) add('link', `/proc/self/${target}`, `/dev/${name}`);
  add('rw', '/proc', '/proc');
  add('ro', '/sys', '/sys');
  add('tmpfs', '-', '/dev/shm');
  add('tmpfs', '-', '/tmp');
  add('link', '/tmp', '/var/tmp');
  // The proof folder first, so that a stage or a Node inside it stays read-only.
  add('rw', shown[0], shown[0]);
  for (const file of new Set(shown.slice(1))) if (!isSystemPath(file)) add('ro', file, file);
  const boundary = {
    tools, specs, home: seatHome, hidden: hiddenPaths,
    proofDir: shown[0], stageDir: shown[1], node: nodeFile,
    uid: process.getuid(), gid: process.getgid(),
  };
  if (!rootPlace(boundary.specs)) refuse('gateway-boundary-no-place', `none of ${ROOT_PLACES.join(', ')} can hold the new root`);
  return done(boundary);
}

/** A folder to put the new root on: a real one that holds nothing the plan still has to read. */
function rootPlace(specs) {
  const sources = specs.filter((spec) => spec.kind === 'ro' || spec.kind === 'rw').map((spec) => spec.from);
  return ROOT_PLACES.find((place) => {
    try {
      return lstatSync(place).isDirectory() && !sources.some((from) => inside(place, from));
    } catch {
      return false;
    }
  }) ?? null;
}

/**
 * The command that runs `node <args>` inside the boundary, as { file, args }. `tmpDir` is a folder shown
 * as /tmp; without one, /tmp is empty and goes away with the process. There is no unconfined form: with
 * no boundary this throws.
 */
export function confinedCommand(boundary, { args, tmpDir = null }) {
  if (!boundary?.specs || !boundary.tools) throw new Error('refusing to start product code without its filesystem boundary');
  const specs = boundary.specs.map((spec) => (tmpDir && spec.to === '/tmp' ? { kind: 'rw', from: realpathSync(tmpDir), to: '/tmp' } : spec));
  const place = rootPlace(specs);
  if (!place) throw new Error('no folder can hold the new root of the filesystem boundary');
  const { tools } = boundary;
  return {
    file: tools.unshare,
    args: [
      '--user', '--map-root-user', '--mount', tools.sh, '-c', SCRIPT, 'gateway-boundary',
      place, boundary.stageDir, String(boundary.uid), String(boundary.gid), tools.unshare, tools.setpriv,
      ...specs.flatMap((spec) => [spec.kind, spec.from, spec.to]),
      '--', boundary.node, ...args,
    ],
  };
}

const unescapeMount = (text) => text.replace(/\\([0-7]{3})/gu, (_, octal) => String.fromCharCode(Number.parseInt(octal, 8)));

/**
 * Whether a mount table is exactly the plan: every shown path mounted with its mode, a read-only tmpfs
 * for the root, and nothing else, except what /proc and the read-only system folders bring along.
 */
export function mountsMatchPlan(mountinfo, boundary) {
  const mounts = new Map();
  for (const line of String(mountinfo).split('\n').filter(Boolean)) {
    const fields = line.split(' ');
    // A later mount on the same path covers the earlier one.
    mounts.set(unescapeMount(fields[4] ?? ''), { readOnly: (fields[5] ?? '').split(',').includes('ro'), type: fields[fields.indexOf('-') + 1] });
  }
  const root = mounts.get('/');
  if (!root?.readOnly || root.type !== 'tmpfs') return false;
  const planned = boundary.specs.filter((spec) => spec.kind !== 'link');
  for (const spec of planned) if (mounts.get(spec.to)?.readOnly !== (spec.kind === 'ro')) return false;
  const targets = new Set(planned.map((spec) => spec.to));
  const system = planned.filter((spec) => spec.kind === 'ro' && !inside(boundary.stageDir, spec.to) && spec.to !== boundary.node).map((spec) => spec.to);
  for (const [at, mount] of mounts) {
    if (at === '/' || targets.has(at) || at.startsWith('/proc/')) continue;
    if (!(mount.readOnly && system.some((folder) => inside(folder, at)))) return false;
  }
  return true;
}

/** No capability in any set, and no way to get one through a set-uid program. */
export function hasNoPrivileges(status) {
  const value = (name) => new RegExp(`^${name}:\\s*(\\S+)$`, 'mu').exec(String(status))?.[1];
  return ['CapInh', 'CapPrm', 'CapEff', 'CapBnd', 'CapAmb'].every((name) => /^0+$/u.test(value(name) ?? '')) && value('NoNewPrivs') === '1';
}

const sameObject = (a, b) => a.dev === b.dev && a.ino === b.ino;

/** true only when `file` is certainly not there: any other failure to look says nothing. */
function absent(file) {
  try {
    lstatSync(file);
    return false;
  } catch (error) {
    return error?.code === 'ENOENT' || error?.code === 'ENOTDIR';
  }
}

function check(read) {
  try {
    return read() === true;
  } catch {
    return false;
  }
}

/** The process's working folder and every folder it holds open are reachable from its own root. */
function foldersAreInside(proc, root) {
  const reached = (link) => sameObject(statSync(link), statSync(path.join(root, readlinkSync(link))));
  if (!reached(path.join(proc, 'cwd'))) return false;
  for (const entry of readdirSync(path.join(proc, 'fd'))) {
    const link = path.join(proc, 'fd', entry);
    try {
      if (!statSync(link).isDirectory()) continue;
    } catch {
      // Closed between the listing and the look.
      continue;
    }
    if (!check(() => reached(link)) && existsSync(link)) return false;
  }
  return true;
}

/** Write a canary into the seat's home and a marker into the proof folder, look, and take both away. */
function withCanary(boundary, look) {
  const id = randomBytes(8).toString('hex');
  const files = {
    canary: { file: path.join(boundary.home, `.rra-boundary-canary-${id}`), text: randomBytes(24).toString('hex') },
    marker: { file: path.join(boundary.proofDir, `.rra-boundary-marker-${id}`), text: randomBytes(24).toString('hex') },
  };
  try {
    for (const { file, text } of Object.values(files)) writeFileSync(file, text, { mode: 0o600, flag: 'wx' });
    return look(files);
  } finally {
    for (const { file } of Object.values(files)) rmSync(file, { force: true });
  }
}

const reads = ({ file, text }) => readFileSync(file, 'utf8') === text;

function probeChecks(boundary, { canary, marker }) {
  const command = confinedCommand(boundary, {
    args: ['-e', PROBE, JSON.stringify({
      marker: marker.file,
      // Directly, and through the control's and the host's first process.
      canary: [canary.file, `/proc/${process.pid}/root${canary.file}`, `/proc/1/root${canary.file}`],
      stage: boundary.stageDir,
      unshare: boundary.tools.unshare,
    })],
  });
  const result = spawnSync(command.file, command.args, {
    env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: boundary.proofDir }, encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let said = null;
  if (result.status === 0) {
    try {
      said = JSON.parse(result.stdout);
    } catch {
      // Not the probe's answer: every check below stays false.
    }
  }
  return {
    // For the refusal's text only: which step of the script failed. Never a path.
    failedAt: /^gateway-boundary: failed at ([a-z-]+)$/mu.exec(result.stderr ?? '')?.[1] ?? null,
    checks: {
      probeReadsProofFolder: said?.marker === marker.text,
      probeCannotReadCanary: Array.isArray(said?.canary) && said.canary.length === 3 && said.canary[0] === 'ENOENT' && said.canary.every((answer) => answer !== 'read'),
      probeCannotWriteStage: said?.stage === 'EROFS',
      probeCannotMakeNamespace: Number.isInteger(said?.nest) && said.nest !== 0,
      probeHasSameBoundary: hasNoPrivileges(said?.status) && mountsMatchPlan(said?.mounts, boundary),
    },
  };
}

/**
 * Before anything of the product runs: a probe process inside the boundary. Returns { ok, failed },
 * `failed` naming the checks that didn't hold.
 */
export function checkGatewayBoundary(boundary) {
  let failedAt = null;
  let checks = {};
  try {
    withCanary(boundary, (files) => {
      const probed = probeChecks(boundary, files);
      failedAt = probed.failedAt;
      checks = { canaryReadBySeat: check(() => reads(files.canary)), ...probed.checks };
    });
  } catch {
    // The canary couldn't be written or the probe couldn't be started: nothing is proven.
  }
  const failed = RRA_BOUNDARY_CHECKS.filter((name) => (name.startsWith('probe') || name === 'canaryReadBySeat') && checks[name] !== true);
  return { ok: failed.length === 0, failed: failedAt ? [...failed, `setup:${failedAt}`] : failed };
}

/**
 * The boundary of the running Gateway `pid`, as { <check>: boolean } for every name in
 * RRA_BOUNDARY_CHECKS. No path and no content leaves this function. It's one synchronous step, so a
 * signal to the control can't leave the canary behind.
 */
export function proveGatewayBoundary({ boundary, pid, startTicks }) {
  const checks = Object.fromEntries(RRA_BOUNDARY_CHECKS.map((name) => [name, false]));
  if (!boundary?.specs || !Number.isSafeInteger(pid) || pid <= 1 || !Number.isSafeInteger(startTicks)) return checks;
  const proc = `/proc/${pid}`;
  const root = `${proc}/root`;
  const text = (name) => readFileSync(path.join(proc, name), 'utf8');
  const ownNamespace = (kind) => {
    const theirs = readlinkSync(`${proc}/ns/${kind}`);
    return theirs.startsWith(`${kind}:`) && theirs !== readlinkSync(`/proc/self/ns/${kind}`);
  };
  const isSameProcess = () => {
    const stat = text('stat');
    return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]) === startTicks;
  };
  try {
    withCanary(boundary, (files) => {
      const heldBefore = check(isSameProcess);
      Object.assign(checks, {
        ownMountNamespace: check(() => ownNamespace('mnt')),
        ownUserNamespace: check(() => ownNamespace('user')),
        noPrivileges: check(() => hasNoPrivileges(text('status'))),
        mountsAsPlanned: check(() => mountsMatchPlan(text('mountinfo'), boundary)),
        foldersInside: check(() => foldersAreInside(proc, root)),
        canaryReadBySeat: check(() => reads(files.canary)),
        canaryHidden: check(() => absent(root + files.canary.file)),
        proofFolderShown: check(() => reads({ file: root + files.marker.file, text: files.marker.text })),
        seatFoldersHidden: check(() => boundary.hidden.every((file) => absent(root + file))),
        privateTmp: check(() => !sameObject(statSync(`${root}/tmp`), statSync('/tmp'))),
        ...probeChecks(boundary, files).checks,
      });
      checks.sameProcess = heldBefore && check(isSameProcess);
    });
  } catch {
    // Whatever wasn't read stays false.
  }
  return checks;
}
