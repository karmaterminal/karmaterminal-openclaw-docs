// The filesystem boundary of the R-CD-RECIPIENT-AUTHORITY control (lib/gateway-filesystem-boundary.mjs).
// A small stand-in takes the Gateway's place: no OpenClaw, no model, nothing beyond loopback. The boundary
// itself is real, made by this host's kernel, so these tests need user namespaces and are skipped without.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkGatewayBoundary, confinedCommand, hasNoPrivileges, mountsMatchPlan, planGatewayBoundary, proveGatewayBoundary } from '../../lib/gateway-filesystem-boundary.mjs';
import { RRA_BOUNDARY_CHECKS, RRA_PINNED, RRA_ROW, RRA_WORKSPACE_NOTE, boundaryProven, listenerOwnedBy } from '../../lib/recipient-authority-row.mjs';
import { defaultPlatform, parseArgs, runRecipientAuthorityRow } from '../run-recipient-authority-row.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const canMakeNamespaces = spawnSync('unshare', ['--user', '--map-root-user', '--mount', 'mount', '-t', 'tmpfs', 'tmpfs', '/mnt']).status === 0;
const real = { skip: canMakeNamespaces ? false : 'this host can\'t make user namespaces, so the boundary can\'t be tried here' };
const PATH = '/usr/local/bin:/usr/bin:/bin';
const SECRET = 'only the seat may read this';
const RUN = 'rra-0123456789abcdef';

/** The stand-in for dist/index.js: it listens like a Gateway, tries what it's asked to, and can restart. */
const STAND_IN = `
const fs = require('node:fs');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
const attempt = (run) => { try { return { ok: true, value: run() }; } catch (error) { return { ok: false, code: error.code }; } };
const child = spawn('sleep', ['300'], { stdio: 'ignore' });
http.createServer((request, response) => {
  const url = new URL(request.url, 'http://x');
  const paths = url.searchParams.getAll('path');
  const answer = (value) => response.end(JSON.stringify(value));
  if (url.pathname === '/readyz') return answer({});
  if (url.pathname === '/pids') return answer({ pid: process.pid, child: child.pid, cwd: process.cwd(), status: fs.readFileSync('/proc/self/status', 'utf8') });
  if (url.pathname === '/read') return answer(paths.map((file) => attempt(() => fs.readFileSync(file, 'utf8'))));
  if (url.pathname === '/list') return answer(paths.map((file) => attempt(() => fs.readdirSync(file))));
  if (url.pathname === '/write') return answer(paths.map((file) => attempt(() => fs.writeFileSync(file, 'x'))));
  if (url.pathname === '/run') return answer(JSON.parse(url.searchParams.get('commands')).map(([file, ...args]) => { const done = spawnSync(file, args, { encoding: 'utf8' }); return done.error ? String(done.error.code) : done.status; }));
  if (url.pathname === '/say') { console.log(url.searchParams.get('text')); return answer({}); }
  if (url.pathname === '/restart') {
    fs.writeFileSync(process.env.OPENCLAW_STATE_DIR + '/handoff', String(process.pid));
    response.end('{}', () => { child.kill(); process.exit(0); });
  }
}).listen(port, '127.0.0.1');
`;
/** The stand-in for openclaw.mjs: the two commands the control runs. It notes what it could see. */
const COMMANDS = `
import fs from 'node:fs';
const state = process.env.OPENCLAW_STATE_DIR;
const args = process.argv.slice(2);
const sees = (file) => { try { fs.readFileSync(file); return true; } catch { return false; } };
fs.appendFileSync(state + '/commands', JSON.stringify({ command: args.slice(0, 3).join(' '), seesKey: sees(fs.readFileSync(state + '/key-path', 'utf8')), tmp: fs.readdirSync('/tmp').filter((name) => name === 'host-only') }) + '\\n');
if (args[0] === 'models') console.log(JSON.stringify({ auth: { storePath: state + '/auth.json', missingProvidersInUse: [], providers: [{ provider: 'openai', profiles: { count: 1 } }] } }));
else process.exit(fs.readFileSync(state + '/handoff', 'utf8') === args[args.indexOf('--expected-pid') + 1] ? 0 : 3);
`;

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** A seat's home in a temporary folder: a proof folder, a stage, and everything that must stay hidden. */
async function seat(t) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'rra-boundary-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const sha8 = RRA_PINNED.slice(0, 8);
  const at = {
    home,
    port: await freePort(),
    proofDir: path.join(home, 'proof-gw', `comp-${sha8}`),
    stageDir: path.join(home, 'stage'),
    key: path.join(home, 'keys', 'observer.key'),
    artifactDir: path.join(home, 'runs', 'public'),
    live: path.join(home, '.openclaw', 'openclaw.json'),
    agents: path.join(home, 'proof-gw', `comp-${sha8}`, 'workspace', 'AGENTS.md'),
  };
  for (const dir of [path.join(at.proofDir, 'state'), path.join(at.proofDir, 'receipts'), path.join(at.stageDir, 'dist'), path.dirname(at.key), path.dirname(at.live), path.dirname(at.agents), `${at.artifactDir}.private/tmp`]) mkdirSync(dir, { recursive: true });
  writeFileSync(at.key, 'k'.repeat(40), { mode: 0o600 });
  writeFileSync(at.agents, `# AGENTS.md\n\n${RRA_WORKSPACE_NOTE}`);
  writeFileSync(at.live, JSON.stringify({ note: SECRET }));
  writeFileSync(`${at.artifactDir}.private/raw.log`, SECRET);
  writeFileSync(path.join(at.stageDir, 'dist', 'index.js'), STAND_IN);
  writeFileSync(path.join(at.stageDir, 'dist', 'build-info.json'), JSON.stringify({ commit: RRA_PINNED, buildId: 'b' }));
  writeFileSync(path.join(at.stageDir, 'openclaw.mjs'), COMMANDS);
  writeFileSync(path.join(at.proofDir, 'state', 'key-path'), at.key);
  writeFileSync(path.join(at.proofDir, 'receipts', 'identity.json'), JSON.stringify({ pure_candidate_P: RRA_PINNED, composite_runtime_C: RRA_PINNED, unit: `openclaw-proof-comp-${sha8}`, port: at.port }));
  writeFileSync(path.join(at.proofDir, 'openclaw.json'), JSON.stringify({
    gateway: { port: at.port, bind: 'loopback', auth: { mode: 'token', token: 't'.repeat(32) } },
    agents: { defaults: { workspace: path.dirname(at.agents), model: { primary: 'openai/gpt-5.6' }, continuation: { enabled: true, crossSessionTargeting: 'enabled' } } },
  }), { mode: 0o600 });
  return at;
}

const planFor = (at, extra = {}) => planGatewayBoundary({
  home: at.home, proofDir: at.proofDir, stageDir: at.stageDir, node: process.execPath, hidden: [at.key, at.artifactDir, `${at.artifactDir}.private`, repoRoot], ...extra,
});

function ask(port, route, query = {}) {
  const url = new URL(route, `http://127.0.0.1:${port}`);
  for (const [name, value] of Object.entries(query)) for (const one of [value].flat()) url.searchParams.append(name, one);
  return new Promise((resolve, reject) => {
    http.get(url, { agent: false }, (response) => {
      let body = '';
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve(JSON.parse(body)));
    }).on('error', reject);
  });
}

async function until(what, ready) {
  for (let i = 0; i < 200; i += 1) {
    if (await ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`never came: ${what}`);
}

const gatewayArgs = (at) => [path.join(at.stageDir, 'dist', 'index.js'), 'gateway', '--port', String(at.port)];
const gatewayEnv = (at) => ({ PATH, HOME: at.home, OPENCLAW_STATE_DIR: path.join(at.proofDir, 'state'), RRA_RUN_MARKER: RUN });

/** Start the stand-in as the control does, or with `command` in its own way, and wait until it serves. */
async function startStandIn(t, at, platform, start) {
  const running = start();
  t.after(() => running.signal('SIGKILL'));
  await until('the stand-in', () => platform.httpReady(at.port));
  return running;
}

/** A plain start with no boundary, in the shape platform.spawnGateway returns. For the red controls only. */
function startUnconfined({ args, env }, stdio = ['ignore', 'pipe', 'pipe'], file = process.execPath) {
  const child = spawn(file, args, { env, stdio, detached: true });
  child.stdout?.resume();
  child.stderr?.resume();
  return {
    pid: child.pid,
    lines: [],
    exited: new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal }))),
    signal: (sig) => {
      if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid, sig);
    },
  };
}

const startTicks = (pid) => defaultPlatform().procStat(pid)?.startTicks ?? null;
const gone = (pid) => [null, 'Z'].includes(defaultPlatform().procStat(pid)?.state ?? null);
const failing = (checks) => RRA_BOUNDARY_CHECKS.filter((name) => checks[name] !== true);

test('the confined stand-in reads nothing of the seat, uses its proof folder, and can\'t undo its boundary', real, async (t) => {
  const at = await seat(t);
  const platform = defaultPlatform();
  const plan = planFor(at);
  assert.equal(plan.ok, true, JSON.stringify(plan.refusals));
  const hostTmp = mkdtempSync(path.join(os.tmpdir(), 'rra-host-tmp-'));
  t.after(() => rmSync(hostTmp, { recursive: true, force: true }));
  writeFileSync(path.join(hostTmp, 'note'), SECRET);
  await startStandIn(t, at, platform, () => platform.spawnGateway({ boundary: plan.boundary, tmpDir: `${at.artifactDir}.private/tmp`, args: gatewayArgs(at), env: gatewayEnv(at) }));

  // What the seat can read, the stand-in can't: directly, and through the control's own /proc entries.
  const secrets = [at.key, at.live, `${at.artifactDir}.private/raw.log`, path.join(repoRoot, 'tools/k6-proofs/README.md'), path.join(hostTmp, 'note')];
  for (const file of secrets) assert.ok(readFileSync(file).length > 0, 'the seat itself can read it');
  for (const answer of await ask(at.port, '/read', { path: secrets })) assert.deepEqual(answer, { ok: false, code: 'ENOENT' });
  const around = [...secrets.map((file) => `/proc/${process.pid}/root${file}`), `/proc/${process.pid}/environ`, `/proc/${process.pid}/cwd/package.json`];
  for (const answer of await ask(at.port, '/read', { path: around })) assert.deepEqual(answer, { ok: false, code: 'EACCES' });
  // The account's real home holds only the way to the Node program, if anything.
  const [homeSeen] = await ask(at.port, '/list', { path: os.homedir() });
  const shown = plan.boundary.specs.map((spec) => spec.to);
  for (const name of homeSeen.value ?? []) assert.ok(shown.some((file) => file.startsWith(path.join(os.homedir(), name))), `${name} is only on the way to something shown`);
  assert.ok(readdirSync(os.homedir()).length > (homeSeen.value ?? []).length, 'the seat sees more there');
  const [top] = await ask(at.port, '/list', { path: '/' });
  for (const name of ['root', 'srv', 'mnt', 'data', 'run', 'opt', 'boot', '.old']) assert.ok(!top.value.includes(name), `/${name} is not there`);

  // The proof folder and /tmp are writable. The stage, Node, the root and the control groups aren't.
  const own = path.join(at.proofDir, 'state', 'made-inside');
  assert.deepEqual(await ask(at.port, '/write', { path: [own, '/tmp/scratch'] }), [{ ok: true }, { ok: true }]);
  assert.equal(readFileSync(own, 'utf8'), 'x');
  assert.equal(existsSync('/tmp/scratch'), false, 'its /tmp is not the host\'s');
  assert.equal(readFileSync(`${at.artifactDir}.private/tmp/scratch`, 'utf8'), 'x');
  for (const answer of await ask(at.port, '/write', { path: [path.join(at.stageDir, 'dist', 'new'), '/new', '/dev/new', '/sys/fs/cgroup/cgroup.procs'] })) assert.deepEqual(answer, { ok: false, code: 'EROFS' });

  // No capability, and none of the ways to get one or to change a mount works.
  const pids = await ask(at.port, '/pids');
  assert.ok(hasNoPrivileges(pids.status), pids.status);
  assert.equal(pids.cwd, at.stageDir);
  const commands = [
    ['umount', '-l', '/tmp'], ['umount', '-l', '/usr'], ['mount', '-t', 'tmpfs', 'tmpfs', '/tmp'], ['mount', '-o', 'remount,bind,rw', at.stageDir],
    ['unshare', '--user', 'true'], ['unshare', '--user', '--map-root-user', '--mount', 'umount', '-l', at.stageDir], ['unshare', '--mount', 'true'],
    ['nsenter', '--mount=/proc/1/ns/mnt', 'true'], ['nsenter', `--mount=/proc/${process.pid}/ns/mnt`, 'true'], ['setpriv', '--inh-caps', '+sys_admin', '--ambient-caps', '+sys_admin', 'true'],
  ];
  const results = await ask(at.port, '/run', { commands: JSON.stringify([...commands, ['true']]) });
  assert.equal(results.pop(), 0, 'it can start commands at all');
  results.forEach((status, index) => assert.ok(Number.isInteger(status) && status !== 0, `${commands[index].join(' ')}: ${status}`));
  assert.equal(readFileSync(path.join(at.stageDir, 'dist', 'index.js'), 'utf8'), STAND_IN);
});

test('the confined stand-in is the spawned child itself: PID, start ticks, environment, port and process group all hold', real, async (t) => {
  const at = await seat(t);
  const platform = defaultPlatform();
  const { boundary } = planFor(at);
  const running = await startStandIn(t, at, platform, () => platform.spawnGateway({ boundary, tmpDir: null, args: gatewayArgs(at), env: gatewayEnv(at) }));
  const pids = await ask(at.port, '/pids');
  assert.equal(pids.pid, running.pid, 'no step of the boundary forks');
  const generation = { pid: running.pid, startTicks: startTicks(running.pid) };
  assert.ok(listenerOwnedBy(platform.listenerOwner(at.port, [running.pid]), generation), 'the listener is seen as its own');
  assert.equal(platform.procEnvironHas(running.pid, `RRA_RUN_MARKER=${RUN}`), true);
  const checks = platform.proveBoundary({ boundary, ...generation });
  assert.deepEqual(failing(checks), []);
  assert.deepEqual(Object.keys(checks).sort(), [...RRA_BOUNDARY_CHECKS].sort());
  assert.deepEqual([...readdirSync(at.home), ...readdirSync(at.proofDir)].filter((name) => name.startsWith('.rra-boundary')), [], 'the canary and the marker are gone');
  // Another start tick is another process.
  assert.ok(failing(platform.proveBoundary({ boundary, pid: running.pid, startTicks: generation.startTicks + 1 })).includes('sameProcess'));
  assert.equal(gone(pids.child), false);
  running.signal('SIGTERM');
  assert.deepEqual(await running.exited, { code: null, signal: 'SIGTERM' });
  await until('the end of its child', () => gone(pids.child));
  assert.equal(platform.portListening(at.port), false);
});

test('red controls: a stand-in with no boundary, with a wider one, or holding a folder outside it is never proven', real, async (t) => {
  const at = await seat(t);
  const platform = defaultPlatform();
  const { boundary } = planFor(at);
  const args = gatewayArgs(at);
  const env = gatewayEnv(at);
  const folder = openSync(path.dirname(at.key), 'r');
  t.after(() => closeSync(folder));
  const wider = { ...boundary, specs: [...boundary.specs, { kind: 'ro', from: path.dirname(at.key), to: path.dirname(at.key) }] };
  const writable = { ...boundary, specs: boundary.specs.map((spec) => (spec.to === at.stageDir ? { ...spec, kind: 'rw' } : spec)) };
  const confined = (as) => confinedCommand(as, { args });
  for (const [label, start, expected] of [
    ['no boundary', () => startUnconfined({ args, env }), ['ownMountNamespace', 'ownUserNamespace', 'noPrivileges', 'mountsAsPlanned', 'privateTmp', 'canaryHidden', 'seatFoldersHidden']],
    ['the key\'s folder shown too', () => startUnconfined({ args: confined(wider).args, env }, undefined, confined(wider).file), ['mountsAsPlanned', 'seatFoldersHidden']],
    ['a writable stage', () => startUnconfined({ args: confined(writable).args, env }, undefined, confined(writable).file), ['mountsAsPlanned']],
    ['an open folder of the seat', () => startUnconfined({ args: confined(boundary).args, env }, ['ignore', 'pipe', 'pipe', folder], confined(boundary).file), ['foldersInside']],
  ]) {
    const running = await startStandIn(t, at, platform, start);
    const checks = proveGatewayBoundary({ boundary, pid: running.pid, startTicks: startTicks(running.pid) });
    assert.deepEqual(failing(checks), expected, label);
    assert.equal(boundaryProven(checks), false, label);
    running.signal('SIGKILL');
    await running.exited;
    await until('a free port', () => !platform.portListening(at.port));
  }
  // A process that isn't there, or a boundary that isn't, proves nothing.
  assert.deepEqual(failing(proveGatewayBoundary({ boundary, pid: 2 ** 22 + 1, startTicks: 1 })).includes('proofFolderShown'), true);
  assert.deepEqual(failing(proveGatewayBoundary({ boundary: null, pid: process.pid, startTicks: startTicks(process.pid) })), [...RRA_BOUNDARY_CHECKS]);
});

/** The control's own run on the stand-in. Only the home, the unit's state, k6 and the RPC are scripted. */
function controlRun(at, overrides = {}, cases = ['allowed']) {
  const calls = { k6: [], gateways: [] };
  const base = defaultPlatform();
  const platform = {
    ...base,
    home: () => at.home,
    unitState: () => 'inactive',
    // The control's one-minute limit on a restart must not keep this file waiting.
    sleep: (ms) => (ms < 60_000 ? base.sleep(ms) : new Promise((resolve) => { setTimeout(resolve, ms).unref(); })),
    spawnGateway: (input) => {
      const running = (overrides.start?.(calls.gateways.length, input)) ?? base.spawnGateway(input);
      calls.gateways.push(running);
      return running;
    },
    gatewayRpc: async ({ method }) => {
      await overrides.beforeRestart?.();
      if (method === 'gateway.restart.request') await ask(at.port, '/restart');
      return { ok: true };
    },
    runK6: async ({ env }) => {
      const phase = env.OPENCLAW_RCD_RA_PHASE;
      calls.k6.push(phase);
      overrides.k6?.(phase);
      const keys = { parent: 'agent:main:the-parent', target: 'agent:main:the-target' };
      const child = { spawned: true, bound: true, done: true, key: 'agent:main:subagent:the-child' };
      if (phase === 'drive') await ask(at.port, '/say', { text: `[continuation:targeted-return] Delivered to ${keys.target} from ${child.key}` });
      const handoff = { drive: { ready_for_witness: true }, transition: { ready_for_restart: true } }[phase];
      const evidence = { row: RRA_ROW, case: env.OPENCLAW_RCD_RA_CASE, phase, control_run_id: env.OPENCLAW_RCD_RA_RUN, candidate_sha: RRA_PINNED, keys, child, handoff, refusals: [], preflight: { ok: true } };
      return { code: 0, log: `R_CD_RECIPIENT_AUTHORITY_EVIDENCE ${JSON.stringify(evidence)}\n` };
    },
    ...overrides.platform,
  };
  const options = { ...parseArgs(['node', 'x'], {}), cases, proofGwDir: at.proofDir, stageDir: at.stageDir, candidateSha: RRA_PINNED, docsSha: 'd'.repeat(40), artifactDir: at.artifactDir, observerKeyFile: at.key };
  return { calls, run: () => runRecipientAuthorityRow(options, platform) };
}

const receiptOf = (at, caseId) => readFileSync(path.join(at.artifactDir, caseId, 'case-receipt.json'), 'utf8');
const commandsRun = (at) => (existsSync(path.join(at.proofDir, 'state', 'commands')) ? readFileSync(path.join(at.proofDir, 'state', 'commands'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);

test('the control proves the first Gateway and its replacement, runs its commands inside, and publishes names and booleans only', real, async (t) => {
  const at = await seat(t);
  const { calls, run } = controlRun(at, {}, ['replay-restart']);
  const result = await run();
  assert.equal(result.ok, true, JSON.stringify(result.refusal));
  assert.deepEqual(calls.k6, ['drive', 'transition', 'observe'], 'the replacement served the last phase');
  const body = receiptOf(at, 'replay-restart');
  const receipt = JSON.parse(body);
  assert.equal(receipt.gateway.generations.length, 2);
  for (const generation of receipt.gateway.generations) {
    assert.deepEqual(Object.keys(generation.boundary).sort(), [...RRA_BOUNDARY_CHECKS].sort());
    assert.ok(boundaryProven(generation.boundary), JSON.stringify(generation));
    assert.equal(generation.ownedListenerThroughout, true);
  }
  assert.ok(!receipt.grade.missing.includes('gateway-boundary-unproven') && !receipt.grade.missing.includes('gateway-not-harness-owned'), `${receipt.grade.missing}`);
  for (const value of [at.home, os.homedir(), 'canary-', 'marker-']) assert.ok(!body.includes(value), 'no path in the receipt');
  // The workspace note, read from outside the boundary while the Gateway serves the same file inside it.
  assert.deepEqual(receipt.workspaceNote.reads.map((read) => [read.at, read.problem, read.fileSha256 === receipt.workspaceNote.fileSha256]),
    ['before-start', 'gateway-serving', 'after-restart', 'after-last-case'].map((when) => [when, null, true]));
  assert.ok(result.workspaceNoteUnchanged && receipt.workspaceNote.text === RRA_WORKSPACE_NOTE && !receipt.grade.missing.includes('workspace-note-unproven'));
  // The sign-in check and the handoff's consumer ran in the same boundary. The handoff named the PID.
  assert.deepEqual(commandsRun(at), [
    { command: 'models status --json', seesKey: false, tmp: [] },
    { command: 'gateway restart-handoff consume', seesKey: false, tmp: [] },
  ]);
  for (const running of calls.gateways) assert.equal(gone(running.pid), true, 'stopped');
  assert.equal(receipt.cleanup.gatewayStopped && !receipt.cleanup.residue, true);
});

test('red controls: the control dispatches no case on an unconfined Gateway, and an unconfined replacement leaves the case MISSING', real, async (t) => {
  const first = await seat(t);
  const refused = controlRun(first, { start: (_, input) => startUnconfined(input) });
  const result = await refused.run();
  assert.equal(result.ok, false);
  assert.deepEqual(result.refusal.refusals.map((entry) => entry.code), ['gateway-boundary-unproven']);
  assert.match(result.refusal.refusals[0].detail, /canaryHidden/u);
  assert.deepEqual(refused.calls.k6, []);
  assert.equal(gone(refused.calls.gateways[0].pid), true, 'and it was stopped');
  assert.equal(existsSync(path.join(first.artifactDir, 'allowed')), false);

  const second = await seat(t);
  const { calls, run } = controlRun(second, { start: (index, input) => (index === 1 ? startUnconfined(input) : null) }, ['replay-restart']);
  assert.equal((await run()).ok, true);
  assert.deepEqual(calls.k6, ['drive', 'transition'], 'nothing is asked of that replacement');
  const receipt = JSON.parse(receiptOf(second, 'replay-restart'));
  assert.deepEqual(receipt.gateway.generations.map((generation) => boundaryProven(generation.boundary)), [true, false]);
  assert.equal(receipt.grade.verdict, 'MISSING-candidate');
  assert.ok(receipt.grade.missing.includes('gateway-boundary-unproven'), `${receipt.grade.missing}`);
  for (const running of calls.gateways) assert.equal(gone(running.pid), true);
});

test('a note the Gateway itself rewrites across the restart is seen after it, and stays seen when it is put back', real, async (t) => {
  const at = await seat(t);
  const before = readFileSync(at.agents, 'utf8');
  const { calls, run } = controlRun(at, {
    // The write goes through the confined Gateway: the workspace is in the folder it may write.
    beforeRestart: async () => { assert.equal((await ask(at.port, '/write', { path: at.agents }))[0].ok, true); },
    k6: (phase) => { if (phase === 'observe') writeFileSync(at.agents, before); },
  }, ['replay-restart']);
  const result = await run();
  assert.deepEqual([result.ok, result.workspaceNoteUnchanged], [true, false], JSON.stringify(result.refusal));
  assert.deepEqual(calls.k6, ['drive', 'transition', 'observe']);
  const receipt = JSON.parse(receiptOf(at, 'replay-restart'));
  assert.deepEqual(receipt.workspaceNote.reads.map((read) => [read.at, read.problem]), [['before-start', null], ['gateway-serving', null], ['after-restart', 'workspace-note-missing'], ['after-last-case', null]]);
  assert.equal(receipt.grade.verdict, 'MISSING-candidate');
  assert.ok(receipt.grade.missing.includes('workspace-note-unproven'), `${receipt.grade.missing}`);
});

test('without its tools, or with a kernel that refuses, the control refuses before any of the product\'s code runs', async (t) => {
  const withTools = (at, change) => {
    const dir = path.join(at.home, 'tools');
    mkdirSync(dir);
    for (const name of ['sh', 'unshare', 'setpriv', 'mount', 'umount', 'pivot_root', 'mkdir', 'rmdir', 'ln']) {
      const found = ['/usr/bin', '/usr/sbin', '/bin', '/sbin'].map((folder) => path.join(folder, name)).find((file) => existsSync(file));
      if (found) symlinkSync(found, path.join(dir, name));
    }
    change(dir);
    return { planBoundary: (input) => planGatewayBoundary({ ...input, toolDirs: [dir] }) };
  };
  for (const [label, change, code, detail] of [
    ['no unshare', (dir) => rmSync(path.join(dir, 'unshare')), 'gateway-boundary-tool-missing', /unshare/u],
    ['no setpriv', (dir) => rmSync(path.join(dir, 'setpriv')), 'gateway-boundary-tool-missing', /setpriv/u],
    ['an unshare the kernel refuses', (dir) => {
      rmSync(path.join(dir, 'unshare'));
      writeFileSync(path.join(dir, 'unshare'), '#!/bin/sh\necho "unshare: Operation not permitted" >&2\nexit 1\n', { mode: 0o755 });
    }, 'gateway-boundary-unproven', /probeReadsProofFolder/u],
    // It runs the command and leaves the namespaces out: the script stops before it mounts anything.
    ['an unshare that makes no namespace', (dir) => {
      rmSync(path.join(dir, 'unshare'));
      writeFileSync(path.join(dir, 'unshare'), '#!/bin/sh\nwhile [ "${1#--}" != "$1" ]; do shift; done\nexec "$@"\n', { mode: 0o755 });
    }, 'gateway-boundary-unproven', /setup:namespace/u],
  ]) {
    const at = await seat(t);
    const { calls, run } = controlRun(at, { platform: withTools(at, change) });
    const result = await run();
    assert.equal(result.ok, false, label);
    const refusal = result.refusal.refusals.find((entry) => entry.code === code);
    assert.match(refusal?.detail ?? '', detail, `${label}: ${JSON.stringify(result.refusal.refusals)}`);
    assert.ok(!JSON.stringify(result.refusal).includes(at.home), `${label}: no path in the refusal`);
    assert.deepEqual([calls.gateways.length, calls.k6.length, commandsRun(at).length], [0, 0, 0], label);
    assert.deepEqual([...readdirSync(at.home), ...readdirSync(at.proofDir)].filter((name) => name.startsWith('.rra-boundary')), [], label);
  }
});

test('there is no unconfined form: no boundary, no start, and no option for it', () => {
  const platform = defaultPlatform();
  for (const boundary of [undefined, null, {}]) {
    assert.throws(() => platform.spawnGateway({ boundary, args: ['-e', ''], env: {} }), /without its filesystem boundary/u);
    assert.throws(() => platform.runCli({ boundary, args: ['-e', ''], env: {} }), /without its filesystem boundary/u);
  }
  for (const flag of ['--no-boundary', '--unconfined']) assert.throws(() => parseArgs(['node', 'x', flag]), /unexpected argument/u);
});

test('the plan refuses to show the seat: its home, a key or a checkout inside a shown folder, a program out of sight', async (t) => {
  const at = await seat(t);
  for (const [label, extra, code] of [
    ['a stage that is the home', { stageDir: at.home }, 'gateway-boundary-shows-seat'],
    ['a stage that holds the docs checkout', { stageDir: path.dirname(repoRoot) }, 'gateway-boundary-shows-seat'],
    ['artifacts inside the proof folder', { hidden: [path.join(at.proofDir, 'out')] }, 'gateway-boundary-shows-seat'],
    ['a stage under a hidden folder', { hidden: [at.stageDir] }, 'gateway-boundary-shows-seat'],
    ['a Node that isn\'t one', { node: at.key }, 'gateway-boundary-node'],
    ['a Node by name only', { node: 'node' }, 'gateway-boundary-node'],
    ['a Codex program elsewhere in the home', { gatewayEnv: { OPENCLAW_CODEX_APP_SERVER_BIN: at.key } }, 'gateway-boundary-env-not-shown'],
  ]) {
    const plan = planFor(at, extra);
    assert.deepEqual([plan.ok, plan.boundary, plan.refusals.map((entry) => entry.code)], [false, null, [code]], label);
  }
  assert.equal(planFor(at, { gatewayEnv: { NODE_OPTIONS: '--max-old-space-size=4096', OPENCLAW_CODEX_APP_SERVER_BIN: path.join(at.stageDir, 'openclaw.mjs') } }).ok, true);
});

test('a private folder that is a link: the plan hides the link and what it leads to, and refuses when that would be shown', async (t) => {
  const refusal = (at, extra) => {
    const plan = planFor(at, extra);
    return [plan.ok, plan.boundary, plan.refusals.map((entry) => entry.code)];
  };
  const shows = [false, null, ['gateway-boundary-shows-seat']];
  for (const [label, target] of [
    ['into the proof folder', (at) => path.join(at.proofDir, 'state')],
    ['to the stage itself', (at) => at.stageDir],
    ['to a folder that holds the stage', (at) => path.dirname(at.stageDir)],
    ['to a folder that isn\'t there yet, in the proof folder', (at) => path.join(at.proofDir, 'later')],
    ['through a second link into the stage', (at) => {
      symlinkSync(path.join(at.stageDir, 'dist'), path.join(at.home, 'second'));
      return path.join(at.home, 'second');
    }],
    ['into a system folder', () => '/usr/share'],
  ]) {
    const at = await seat(t);
    symlinkSync(target(at), path.join(at.home, '.codex'));
    assert.deepEqual(refusal(at), shows, label);
  }
  const relative = await seat(t);
  symlinkSync(path.join('stage', 'dist'), path.join(relative.home, '.aws'));
  assert.deepEqual(refusal(relative), shows, 'a relative link into the stage');

  const own = await seat(t);
  symlinkSync(own.proofDir, path.join(own.home, 'key-folder'));
  assert.deepEqual(refusal(own, { hidden: [path.join(own.home, 'key-folder')] }), shows, 'a path of the caller\'s that is a link');

  const at = await seat(t);
  const elsewhere = path.join(at.home, 'elsewhere', 'codex');
  mkdirSync(elsewhere, { recursive: true });
  symlinkSync(elsewhere, path.join(at.home, '.codex'));
  const plan = planFor(at);
  assert.equal(plan.ok, true, 'a link to a place that isn\'t shown is fine');
  for (const file of [path.join(at.home, '.codex'), elsewhere]) assert.ok(plan.boundary.hidden.includes(file), `${file} is checked on the running Gateway`);
});

test('a wrapper given as --node is shown with the program it starts, and nothing beside it', real, async (t) => {
  const at = await seat(t);
  const wrapper = path.join(at.home, 'runs', 'bin', 'node');
  mkdirSync(path.dirname(wrapper));
  writeFileSync(wrapper, `#!/bin/bash\nexec ${JSON.stringify(process.execPath)} --no-opt "$@"\n`, { mode: 0o700 });
  writeFileSync(path.join(at.home, 'runs', 'bin', 'beside'), SECRET);
  const { boundary } = planFor(at, { node: wrapper });
  assert.deepEqual(checkGatewayBoundary(boundary), { ok: true, failed: [] });
  const said = defaultPlatform().runCli({ boundary, args: ['-p', `JSON.stringify([process.execArgv.includes('--no-opt'), require('node:fs').readdirSync(${JSON.stringify(path.dirname(wrapper))})])`], env: { PATH }, timeoutMs: 20_000 });
  assert.deepEqual(JSON.parse(said.stdout), [true, ['node']]);
});

test('the mount table must be the plan exactly', () => {
  const spec = (kind, to) => ({ kind, from: to, to });
  const boundary = { stageDir: '/h/u/stage', node: '/h/u/n/node', specs: [spec('ro', '/usr'), spec('ro', '/sys'), spec('rw', '/proc'), spec('tmpfs', '/tmp'), spec('link', '/bin'), spec('rw', '/h/u/a b'), spec('ro', '/h/u/stage'), spec('ro', '/h/u/n/node')] };
  const line = (at, mode, type = 'btrfs') => `1 2 0:1 / ${at} ${mode},nosuid - ${type} x rw`;
  const good = [line('/', 'ro', 'tmpfs'), line('/usr', 'ro'), line('/sys', 'ro'), line('/sys/fs/cgroup', 'ro'), line('/proc', 'rw'), line('/proc/sys/fs/binfmt_misc', 'rw'), line('/tmp', 'rw', 'tmpfs'), line('/h/u/a\\040b', 'rw'), line('/h/u/stage', 'ro'), line('/h/u/n/node', 'ro')];
  assert.equal(mountsMatchPlan(good.join('\n'), boundary), true);
  const without = (index) => good.filter((_, at) => at !== index);
  for (const [label, lines] of [
    ['nothing', []],
    ['no root', without(0)],
    ['the host\'s root', [line('/', 'ro'), ...without(0)]],
    ['a writable root', [line('/', 'rw', 'tmpfs'), ...without(0)]],
    ['no stage', without(8)],
    ['a writable stage', [...without(8), line('/h/u/stage', 'rw')]],
    ['writable control groups', [...without(3), line('/sys/fs/cgroup', 'rw')]],
    ['one more folder', [...good, line('/h/u/.ssh', 'ro')]],
    ['a mount inside the stage', [...good, line('/h/u/stage/x', 'ro')]],
    ['a later mount over the stage', [...good, line('/h/u/stage', 'rw')]],
  ]) assert.equal(mountsMatchPlan(lines.join('\n'), boundary), false, label);
  const status = (over = {}) => Object.entries({ CapInh: '0', CapPrm: '0', CapEff: '0', CapBnd: '0', CapAmb: '0', NoNewPrivs: '1', ...over }).map(([name, value]) => `${name}:\t${value}`).join('\n');
  assert.equal(hasNoPrivileges(status()), true);
  for (const over of [{ CapBnd: '1' }, { CapEff: '200000' }, { NoNewPrivs: '0' }, { CapAmb: '' }]) assert.equal(hasNoPrivileges(status(over)), false, JSON.stringify(over));
});
