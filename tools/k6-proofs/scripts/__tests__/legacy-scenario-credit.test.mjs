// Infrastructure-only legacy scenarios earn no behavioral credit
// (openclaw-bootstrap#1974, 🌻 finding 1): scenarios/r-cw-1.js prints
// "VERDICT: PASS (infrastructure)" without invoking continue_work, and
// run-proof.sh used to select it by basename whenever no manifest was set.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { INFRASTRUCTURE_ONLY_SCENARIOS, hasInfrastructureOnlyVerdict, isCandidateVerdict, scenarioCredit } from '../scenario-credit.mjs';

const run = promisify(execFile);
const proofs = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const repoRoot = path.resolve(proofs, '../..');
const runProof = path.join(proofs, 'run-proof.sh');
const writer = path.join(proofs, 'scripts/evidence-writer.mjs');
const runner = path.join(proofs, 'scripts/run-proofs.sh');
const workflow = path.join(repoRoot, '.github/workflows/k6-proof.yml');

test('the two manifestless legacy scenarios are infrastructure-only; the canonical R-CW-1 scenario is not', async () => {
  assert.deepEqual(Object.keys(INFRASTRUCTURE_ONLY_SCENARIOS).sort(), ['r-cw-1.js', 'r-cw.js']);
  for (const file of ['r-cw-1.js', 'r-cw-1', 'r-cw.js']) assert.equal(scenarioCredit(file).behavioralCredit, false, file);
  assert.match(scenarioCredit('r-cw-1').reason, /r-cw-1-tool-schedule-wake\.js through manifests\/r-cw-1\.json/);
  for (const file of ['r-cw-1-tool-schedule-wake.js', 'r-cw-idle-wake.js', 'r-cw-2-immediate-wake.js']) {
    assert.equal(scenarioCredit(file).behavioralCredit, true, file);
  }
  // The list is the truth on disk: each legacy file still prints the infrastructure verdict.
  for (const file of Object.keys(INFRASTRUCTURE_ONLY_SCENARIOS)) {
    const source = await readFile(path.join(proofs, 'scenarios', file), 'utf8');
    assert.match(source, /VERDICT: \$\{[^}]+\} \(infrastructure\)|VERDICT: PASS \(infrastructure\)/, file);
  }
  // r-cw-1.json selects the canonical scenario, never the legacy one.
  const manifest = JSON.parse(await readFile(path.join(proofs, 'manifests/r-cw-1.json'), 'utf8'));
  assert.equal(manifest.scenario.file, 'r-cw-1-tool-schedule-wake.js');
});

test('verdict vocabulary: infrastructure lines and bare PASS are not candidate verdicts', () => {
  assert.equal(hasInfrastructureOnlyVerdict('[R-CW-1] VERDICT: PASS (infrastructure) — 42ms'), true);
  assert.equal(hasInfrastructureOnlyVerdict('[R-CW] VERDICT: PARTIAL (infrastructure) — 42ms'), true);
  assert.equal(hasInfrastructureOnlyVerdict('[R-CW-1] VERDICT: PASS-candidate'), false);
  assert.equal(isCandidateVerdict('PASS'), false);
  assert.equal(isCandidateVerdict('PASS-candidate'), true);
  assert.equal(isCandidateVerdict('FAIL-candidate'), true);
});

/** run-proof.sh with a stub k6 that records its argv instead of running anything. */
async function withStubK6(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'legacy-credit-'));
  try {
    const argsOut = path.join(dir, 'k6-args.txt');
    const stub = path.join(dir, 'k6');
    await writeFile(stub, `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsOut}"\n`);
    await chmod(stub, 0o755);
    const env = { PATH: `${dir}:${process.env.PATH}`, HOME: dir, OPENCLAW_CANDIDATE_SHA: 'a'.repeat(40), OPENCLAW_SEAT_NAME: 'fixture-seat' };
    const invoke = (args, extra = {}) => spawnSync('bash', [runProof, ...args], { cwd: proofs, env: { ...env, ...extra }, encoding: 'utf8' });
    const k6Args = async () => (existsSync(argsOut) ? (await readFile(argsOut, 'utf8')).split('\n').filter(Boolean) : null);
    await fn({ invoke, k6Args, argsOut });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('runner selection: run-proof.sh refuses the manifestless legacy r-cw-1 and never starts k6', async () => {
  await withStubK6(async ({ invoke, k6Args }) => {
    for (const name of ['r-cw-1', 'r-cw']) {
      const result = invoke([name]);
      assert.equal(result.status, 3, `${name}: ${result.stdout}${result.stderr}`);
      assert.match(result.stderr, /infrastructure-only legacy scenario/);
      assert.equal(await k6Args(), null, `${name} must not reach k6`);
    }
  });
});

test('runner selection: an explicit infrastructure smoke runs the legacy file under a NO BEHAVIORAL CREDIT banner', async () => {
  await withStubK6(async ({ invoke, k6Args }) => {
    const result = invoke(['r-cw-1'], { OPENCLAW_PROOFS_ALLOW_INFRASTRUCTURE_ONLY: '1' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /NOTICE: NO BEHAVIORAL CREDIT/);
    const args = await k6Args();
    assert.equal(args[0], 'run');
    assert.ok(args[1].endsWith('/scenarios/r-cw-1.js'));
  });
});

test('runner selection: the canonical R-CW-1 scenario runs with no notice', async () => {
  await withStubK6(async ({ invoke, k6Args }) => {
    const result = invoke(['r-cw-1-tool-schedule-wake']);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /NO BEHAVIORAL CREDIT/);
    assert.ok((await k6Args())[1].endsWith('/scenarios/r-cw-1-tool-schedule-wake.js'));
  });
});

test('runner selection: with manifests/r-cw-1.json, the basename r-cw-1 resolves to the canonical scenario', async () => {
  await withStubK6(async ({ invoke, k6Args }) => {
    const result = invoke(['r-cw-1'], {
      OPENCLAW_ROW_MANIFEST: path.join(proofs, 'manifests/r-cw-1.json'),
      OPENCLAW_GATEWAY_TOKEN: 'legacy-credit-fixture-token',
      OPENCLAW_SESSION_KEY: 'agent:main:legacy-credit-fixture',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /declares scenario r-cw-1-tool-schedule-wake\.js; using it instead of r-cw-1\.js/);
    assert.doesNotMatch(result.stdout, /NO BEHAVIORAL CREDIT/);
    assert.ok((await k6Args())[1].endsWith('/scenarios/r-cw-1-tool-schedule-wake.js'));
  });
});

test('evidence-writer refuses infrastructure-only output', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'legacy-credit-writer-'));
  try {
    const input = path.join(dir, 'k6.txt');
    // Even with an evidence block beside it, the infrastructure verdict line bars the output.
    await writeFile(input, [
      '[R-CW-1] Infrastructure verified',
      '--- R-CW-1 EVIDENCE SUMMARY ---',
      JSON.stringify({ row: 'R-CW-1', tool_accepted: true, task_created: true, redacted_events: [] }),
      '--- END EVIDENCE ---',
      '[R-CW-1] VERDICT: PASS (infrastructure) — 41ms',
      '',
    ].join('\n'));
    await assert.rejects(
      run(process.execPath, [writer, '--input', input, '--row', 'R-CW-1', '--seat', 'fixture-seat', '--sha', 'a'.repeat(40), '--seat-readiness', path.join(dir, 'none.json')], { cwd: dir }),
      (error) => /infrastructure-only verdict/.test(error.stderr) && error.code === 1,
    );
    assert.equal(existsSync(path.join(dir, 'PROOFS')), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('run-proofs.sh takes no bare "PASS" from a legacy summary file', async () => {
  const source = await readFile(runner, 'utf8');
  const match = /SUMMARY_FILE_VERDICT="\$\(find "\$RUN_DIR"[^\n]*xargs -0 -r jq -r '([^']+)'/.exec(source);
  assert.ok(match, 'summary verdict jq program');
  const dir = await mkdtemp(path.join(tmpdir(), 'legacy-credit-summary-'));
  try {
    const legacy = path.join(dir, 'r-cw-1-summary.json');
    const canonical = path.join(dir, 'r-cw-1-tool-schedule-wake-summary.json');
    await writeFile(legacy, `${JSON.stringify({ row: 'R-CW-1', verdict: 'PASS' })}\n`);
    await writeFile(canonical, `${JSON.stringify({ row: 'R-CW-1', verdict: 'PARTIAL-candidate' })}\n`);
    const only = spawnSync('jq', ['-r', match[1], legacy], { encoding: 'utf8' });
    assert.equal(only.stdout.trim(), '', 'a bare PASS yields no summary verdict');
    const both = spawnSync('jq', ['-r', match[1], legacy, canonical], { encoding: 'utf8' });
    assert.equal(both.stdout.trim(), 'PARTIAL-candidate');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('k6-proof.yml offers no infrastructure-only scenario and refuses one for a non-dry run', async () => {
  const source = await readFile(workflow, 'utf8');
  const options = source.slice(source.indexOf('options:'), source.indexOf('      row:'));
  for (const file of Object.keys(INFRASTRUCTURE_ONLY_SCENARIOS)) {
    const name = file.replace(/\.js$/, '');
    assert.doesNotMatch(options, new RegExp(`^\\s*-\\s+${name}\\s*$`, 'm'), `${name} is still a workflow choice`);
  }
  assert.match(source, /if \[ "\$DRY_RUN" != "true" \]; then\n\s+set \+e\n\s+credit_note="\$\(node tools\/k6-proofs\/scripts\/scenario-credit\.mjs --scenario-file "\$\{SCENARIO\}\.js"\)"/);
});
