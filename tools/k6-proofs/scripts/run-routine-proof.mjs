#!/usr/bin/env node
// Reuse an authenticated target. Never log in, copy provider credentials, or create sessions.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, lstatSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateReadinessReceipt } from './target-readiness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const SHA = /^[a-f0-9]{40}$/u;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9._:@/-]*$/u;
const FIELDS = ['candidateSha', 'runtimeSha', 'docsSha', 'gatewayWs', 'unit', 'seat',
  'session', 'rows', 'requiredDepth', 'expectedDepth', 'defaultModel', 'alternateModel'];
const MODEL = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.:/-]+$/u;
const OVERRIDE_ROWS = new Set(['R-CD-MODEL-TOOL', 'R-CD-MODEL-TOKEN', 'R-CD-MODEL-CHAINED-ALT']);

function validateModels(binding, inherited) {
  if (['OPENCLAW_ALT_MODEL', 'OPENCLAW_EXPECTED_MODEL'].some((key) => Object.hasOwn(inherited, key))) {
    throw new Error('model overrides must be supplied in the binding');
  }
  for (const key of ['defaultModel', 'alternateModel']) {
    if (Object.hasOwn(binding, key) &&
        (typeof binding[key] !== 'string' || binding[key] !== binding[key].trim() ||
          /[.,;:]+$/u.test(binding[key]) || !MODEL.test(binding[key]))) {
      throw new Error('model fields require exact provider/model IDs');
    }
  }
  const needsAlternate = binding.rows.some((row) => OVERRIDE_ROWS.has(row));
  if ((needsAlternate || Object.hasOwn(binding, 'alternateModel')) &&
      (!binding.defaultModel || !binding.alternateModel)) {
    throw new Error('override model rows require defaultModel and alternateModel');
  }
  if (binding.alternateModel && binding.alternateModel.toLowerCase() === binding.defaultModel.toLowerCase()) {
    throw new Error('alternate model must differ from default model');
  }
}

function rowDeclarations() {
  const directory = join(HERE, '../manifests');
  let files;
  try { files = readdirSync(directory).filter((file) => file.endsWith('.json')).sort(); }
  catch { throw new Error('unknown or unreadable row declaration'); }
  const declarations = new Map();
  for (const file of files) {
    let manifest;
    try { manifest = JSON.parse(readFileSync(join(directory, file), 'utf8')); }
    catch { throw new Error('unknown or unreadable row declaration'); }
    if (typeof manifest?.rowId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(manifest.rowId)) {
      throw new Error('invalid row declaration');
    }
    // Match the canonical runner's case-insensitive identity, but require the
    // exact selected spelling below. Never choose a winner for duplicate IDs.
    const key = manifest.rowId.toUpperCase();
    if (declarations.has(key)) throw new Error('duplicate row declaration');
    declarations.set(key, manifest);
  }
  return declarations;
}

export function bindingEnvironment(binding, inherited = {}, tokenBudget) {
  if (Object.keys(inherited).some((key) => key.startsWith('OPENCLAW_PROOFS_TOKEN_BUDGET') &&
      key !== 'OPENCLAW_PROOFS_TOKEN_BUDGET')) throw new Error('unsupported token budget setting');
  const suppliedBudgets = [inherited.OPENCLAW_PROOFS_TOKEN_BUDGET, tokenBudget]
    .filter((value) => value !== undefined);
  if (suppliedBudgets.some((value) => typeof value !== 'string' || !/^[1-9][0-9]{0,14}$/u.test(value)) ||
      new Set(suppliedBudgets).size > 1) throw new Error('invalid or conflicting token budget');
  const budget = suppliedBudgets[0];
  if (!binding || typeof binding !== 'object' || Array.isArray(binding) ||
      Object.keys(binding).some((key) => !FIELDS.includes(key))) throw new Error('invalid binding fields');
  for (const key of ['candidateSha', 'runtimeSha', 'docsSha']) {
    if (!SHA.test(binding[key] ?? '')) throw new Error(`invalid ${key}`);
  }
  if (binding.candidateSha !== binding.runtimeSha) throw new Error('exact candidate runtime required');
  for (const key of ['unit', 'seat', 'session']) {
    if (!ID.test(binding[key] ?? '')) throw new Error(`invalid ${key}`);
  }
  if (!/^agent:[^:]+:proof-disposable[-:][A-Za-z0-9:_-]+$/u.test(binding.session)) {
    throw new Error('an explicitly created proof-disposable session is required');
  }
  if (!Array.isArray(binding.rows) || !binding.rows.length ||
      binding.rows.some((row) => typeof row !== 'string' || !/^R-[A-Z0-9-]+$/u.test(row)) ||
      new Set(binding.rows).size !== binding.rows.length) throw new Error('explicit unique row IDs required');
  // This is a trusted-local routing check, not source attestation. The canonical
  // runner revalidates approved snapshot bytes before any row is dispatched.
  const declarations = rowDeclarations();
  for (const row of binding.rows) {
    const manifest = declarations.get(row);
    if (!manifest) throw new Error('unknown or unreadable row declaration');
    if (manifest.schema !== 'openclaw.k6.proof-row-manifest.v1' || manifest.rowId !== row ||
        manifest.scenario?.status !== 'runnable' ||
        manifest.liveRunSafety?.classification !== 'k6-runnable' || manifest.transport !== 'websocket' ||
        manifest.liveRunSafety?.requiresLiveGatewayToken !== true) {
      throw new Error('row requires a different execution route');
    }
  }
  validateModels(binding, inherited);
  for (const key of ['requiredDepth', 'expectedDepth']) {
    if (!Number.isSafeInteger(binding[key]) || binding[key] < 1) throw new Error(`invalid ${key}`);
  }
  if (binding.expectedDepth < binding.requiredDepth) throw new Error('insufficient expected depth');
  const url = new URL(binding.gatewayWs);
  if (url.username || url.password || url.search || url.hash ||
      !['ws:', 'wss:'].includes(url.protocol) ||
      (url.protocol === 'ws:' && !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))) {
    throw new Error('target requires loopback ws or authenticated-transport wss; no URL credentials');
  }
  if (['HARNESS_CLIENT_ID', 'HARNESS_CLIENT_MODE'].some((key) => Object.hasOwn(inherited, key))) {
    throw new Error('harness identity overrides are not supported');
  }
  if (typeof inherited.OPENCLAW_GATEWAY_TOKEN !== 'string' || !inherited.OPENCLAW_GATEWAY_TOKEN.trim()) {
    throw new Error('protected OPENCLAW_GATEWAY_TOKEN environment is required; no login will be attempted');
  }
  const env = {};
  for (const key of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'K6_BIN',
    'OPENCLAW_PROOFS_TEMPO_BASE_URL']) {
    if (inherited[key] !== undefined) env[key] = inherited[key];
  }
  if (budget !== undefined) env.OPENCLAW_PROOFS_TOKEN_BUDGET = budget;
  if (binding.defaultModel !== undefined) env.OPENCLAW_EXPECTED_MODEL = binding.defaultModel;
  if (binding.alternateModel !== undefined) env.OPENCLAW_ALT_MODEL = binding.alternateModel;
  return Object.assign(env, {
    OPENCLAW_GATEWAY_TOKEN: inherited.OPENCLAW_GATEWAY_TOKEN,
    OPENCLAW_CANDIDATE_SHA: binding.candidateSha, OPENCLAW_RUNTIME_SHA: binding.runtimeSha,
    OPENCLAW_RUNTIME_BUILD_SHA: binding.runtimeSha,
    OPENCLAW_DOCS_SHA: binding.docsSha, OPENCLAW_GATEWAY_WS: binding.gatewayWs,
    OPENCLAW_GATEWAY_UNIT: binding.unit, OPENCLAW_SEAT_NAME: binding.seat,
    OPENCLAW_SESSION_KEY: binding.session, OPENCLAW_SELECTED_ROWS: binding.rows.join(','),
    OPENCLAW_REQUIRED_MAX_SPAWN_DEPTH: String(binding.requiredDepth),
    OPENCLAW_EXPECTED_MAX_SPAWN_DEPTH: String(binding.expectedDepth),
  });
}

export function launch(binding, { outDir, execute = false, inherited = process.env,
  tokenBudget, run = spawnSync, verify = validateReadinessReceipt } = {}) {
  const env = bindingEnvironment(binding, inherited, tokenBudget);
  if (!outDir) throw new Error('empty private output directory is required');
  const output = resolve(outDir);
  mkdirSync(output, { recursive: true, mode: 0o700 });
  const stat = lstatSync(output);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 ||
      (process.getuid && stat.uid !== process.getuid()) || readdirSync(output).length) {
    throw new Error('output must be an empty private directory owned by this user');
  }
  const ready = run(process.execPath, [join(HERE, 'seat-readiness-preflight.mjs'), '--json'], {
    cwd: ROOT, env, encoding: 'utf8', timeout: 60000, maxBuffer: 2 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // Do not forward child errors: even a failing binary must not leak credentials.
  if (ready.error || ready.status !== 0) throw new Error('readiness failed; no rows dispatched');
  let receipt;
  try { receipt = JSON.parse(ready.stdout); } catch { throw new Error('invalid readiness output; no rows dispatched'); }
  const verified = verify(receipt, {
    signingKey: env.OPENCLAW_GATEWAY_TOKEN, candidateSha: binding.candidateSha,
    runtimeSha: binding.runtimeSha, docsSha: binding.docsSha, gatewayWs: binding.gatewayWs,
    seat: binding.seat, unit: binding.unit, rows: binding.rows,
    requiredDepth: binding.requiredDepth, expectedDepth: binding.expectedDepth,
  });
  if (!verified.valid) throw new Error('readiness binding refused; no rows dispatched');
  writeFileSync(join(output, 'seat-readiness.json'), JSON.stringify(receipt, null, 2), { mode: 0o600 });
  if (!execute) return { phase: 'readiness-only', dispatched: false, certified: false };
  const result = run('bash', [join(HERE, 'run-proofs.sh'), '--live', '--session', binding.session,
    '--docs-ref', binding.docsSha, '--out-dir', join(output, 'rows'),
    binding.rows.join(','), binding.candidateSha], { cwd: ROOT, env, stdio: 'inherit' });
  return { phase: 'runner-finished', dispatched: true, certified: false, exitCode: result.status ?? 1 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const options = {};
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--execute') options.execute = true;
      else if (['--binding', '--out-dir', '--token-budget'].includes(args[i]) && args[i + 1] && !args[i + 1].startsWith('--')) {
        const name = { '--binding': 'binding', '--out-dir': 'outDir', '--token-budget': 'tokenBudget' }[args[i]];
        if (options[name] !== undefined) throw new Error('duplicate option');
        options[name] = args[++i];
      } else throw new Error('usage: run-routine-proof.mjs --binding file.json --out-dir empty-private-dir [--token-budget tokens] [--execute]');
    }
    if (!options.binding) throw new Error('--binding is required');
    const binding = JSON.parse(readFileSync(options.binding, 'utf8'));
    const result = launch(binding, options);
    console.log(JSON.stringify(result));
    process.exitCode = result.exitCode ?? 0;
  } catch {
    console.error('routine proof launch refused; check binding, budget, protected token, private output and readiness (no automatic login or retry)');
    process.exitCode = 2;
  }
}
