import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bindingEnvironment, launch } from '../run-routine-proof.mjs';
import { signedSeatReadinessFixture } from './helpers/seat-readiness-fixture.mjs';

const binding = {
  candidateSha: 'a'.repeat(40), runtimeSha: 'a'.repeat(40), docsSha: 'c'.repeat(40),
  gatewayWs: 'ws://127.0.0.1:18899', unit: 'private-proof.service', seat: 'cael',
  session: 'agent:main:proof-disposable-test', rows: ['R-CD-1'], requiredDepth: 2, expectedDepth: 5,
};
const inherited = { PATH: '/usr/bin:/bin', OPENCLAW_GATEWAY_TOKEN: 'test-only-gateway-token',
  OPENAI_API_KEY: 'not-to-forward', GITHUB_TOKEN: 'not-to-forward', OPENCLAW_RUNTIME_SHA: 'ambient' };
const models = { defaultModel: 'github-copilot/claude-sonnet-5', alternateModel: 'github-copilot/claude-haiku-4.5' };
const overrideRows = ['R-CD-MODEL-TOOL', 'R-CD-MODEL-TOKEN', 'R-CD-MODEL-CHAINED-ALT'];

for (const row of overrideRows) {
  for (const execute of [false, true]) test(`${row} requires explicit distinct models before readiness, execute=${execute}`, (t) => {
    for (const fields of [{}, { defaultModel: models.defaultModel }, { alternateModel: models.alternateModel },
      { ...models, alternateModel: models.defaultModel }, { ...models, alternateModel: 'alias' },
      { ...models, defaultModel: '' }, { ...models, alternateModel: ' github-copilot/claude-haiku-4.5' },
      { ...models, alternateModel: null }, { ...models, defaultModel: 42 },
      { ...models, alternateModel: models.defaultModel.toUpperCase() },
      { ...models, alternateModel: `${models.alternateModel}\n` },
      ...['.', '..', ':', '::', '.;:'].flatMap((suffix) => [
        { ...models, alternateModel: models.defaultModel + suffix },
        { ...models, defaultModel: models.defaultModel + suffix },
      ])]) {
      assert.throws(() => launch({ ...binding, ...fields, rows: ['R-CD-1', row] }, {
        outDir: fixture(t), inherited, execute, run: () => assert.fail('must refuse before child'),
      }), /model/);
    }
  });
  test(`${row} preserves binding model IDs in both child environments`, (t) => {
    const calls = [];
    launch({ ...binding, ...models, rows: [row] }, { outDir: fixture(t), inherited, execute: true,
      verify: () => ({ valid: true }), run: (...args) => {
        calls.push(args); return { status: 0, stdout: '{}' };
      } });
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.equal(call[2].env.OPENCLAW_ALT_MODEL, models.alternateModel);
      assert.equal(call[2].env.OPENCLAW_EXPECTED_MODEL, models.defaultModel);
      assert.equal(call[2].env.OPENAI_API_KEY, undefined);
      assert.equal(call[2].env.GITHUB_TOKEN, undefined);
    }
  });
}

test('base rows remain model-field optional; explicit or ambient malformed overrides refuse', () => {
  assert.equal(bindingEnvironment(binding, inherited).OPENCLAW_ALT_MODEL, undefined);
  for (const key of ['OPENCLAW_ALT_MODEL', 'OPENCLAW_EXPECTED_MODEL']) {
    for (const value of ['', 'alias', models.alternateModel]) {
      assert.throws(() => bindingEnvironment({ ...binding, ...models }, { ...inherited, [key]: value }), /model/);
    }
  }
  assert.throws(() => bindingEnvironment({ ...binding, alternateModel: 'alias' }, inherited), /model/);
});
function fixture(t) {
  const outDir = mkdtempSync(join(tmpdir(), 'routine-proof-test-'));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  return outDir;
}

test('all existing catalog declarations retain their execution-class admission', (t) => {
  const directory = new URL('../../manifests/', import.meta.url);
  let admitted = 0;
  let excluded = 0;
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.json'))) {
    const manifest = JSON.parse(readFileSync(new URL(file, directory)));
    const action = () => bindingEnvironment({ ...binding, ...models, rows: [manifest.rowId] }, inherited);
    if (/^R-[A-Z0-9-]+$/u.test(manifest.rowId) &&
        manifest.scenario?.status === 'runnable' && manifest.transport === 'websocket' &&
        manifest.liveRunSafety?.classification === 'k6-runnable' &&
        manifest.liveRunSafety?.requiresLiveGatewayToken === true) {
      assert.equal(action().OPENCLAW_SELECTED_ROWS, manifest.rowId, file);
      admitted++;
    } else {
      assert.throws(action, undefined, file);
      excluded++;
    }
  }
  assert.equal(admitted, 22);
  assert.equal(excluded, 22);
  t.diagnostic(`${admitted} admitted declarations; ${excluded} intended exclusions`);
});

for (const row of ['R-CW-7', 'R-CW-5', 'R-CW-5A', 'R-CW-6', 'R-CW-6A',
  'R-CD-RECIPIENT-AUTHORITY', 'R-CD-RETURN-COVENANT-AUTHORITY', 'R-OBS-BACKEND-DISPOSITION',
  'R-CD-RETURN-OVERLAP', 'R-OBS-STATUS', 'R-UNKNOWN-999']) {
  for (const execute of [false, true]) test(`unsupported row ${row} execute=${execute} refuses before token requirement or readiness`, (t) => {
    assert.throws(() => launch({ ...binding, rows: [row] }, {
      outDir: fixture(t), inherited: {}, execute,
      run: () => assert.fail('no child for unsupported route'),
    }), /row requires a different execution route|unknown or unreadable row declaration/);
  });
}

test('mixed supported/unsupported rows refuse as a whole before readiness', (t) => {
  assert.throws(() => launch({ ...binding, rows: ['R-CD-1', 'R-CW-7'] }, {
    outDir: fixture(t), inherited, run: () => assert.fail('no partial launch'),
  }), /different execution route/);
});

for (const key of ['HARNESS_CLIENT_ID', 'HARNESS_CLIENT_MODE']) {
  test(`identity override ${key}, including empty, refuses without a child`, (t) => {
    for (const value of ['', 'backend']) {
      assert.throws(() => launch(binding, { outDir: fixture(t), inherited: { ...inherited, [key]: value },
        run: () => assert.fail('identity override must refuse') }), /identity overrides/);
    }
  });
}

test('readiness-only trusts local source and a signed docs label is not source attestation', (t) => {
  const claimed = { ...binding, docsSha: 'f'.repeat(40) };
  const receipt = signedSeatReadinessFixture({ ...claimed, signingKey: inherited.OPENCLAW_GATEWAY_TOKEN });
  let calls = 0;
  const result = launch(claimed, { outDir: fixture(t), inherited,
    run: () => { calls++; return { status: 0, stdout: JSON.stringify(receipt) }; } });
  assert.equal(calls, 1);
  assert.deepEqual(result, { phase: 'readiness-only', dispatched: false, certified: false });
});

for (const budget of ['', '0', '-1', '1.5', ' 100', '1e3', '1000000000000000', null, 100]) {
  test(`invalid budget ${JSON.stringify(budget)} refuses before readiness`, (t) => {
    let calls = 0;
    assert.throws(() => launch(binding, { outDir: fixture(t), execute: true,
      inherited: { ...inherited, OPENCLAW_PROOFS_TOKEN_BUDGET: budget },
      run: () => { calls++; } }), /token budget/);
    assert.equal(calls, 0);
  });
}

test('explicit option budget and environment budget must agree', () => {
  assert.throws(() => bindingEnvironment(binding,
    { ...inherited, OPENCLAW_PROOFS_TOKEN_BUDGET: '100' }, '200'), /conflicting/);
  assert.equal(bindingEnvironment(binding,
    { ...inherited, OPENCLAW_PROOFS_TOKEN_BUDGET: '100' }, '100').OPENCLAW_PROOFS_TOKEN_BUDGET, '100');
});

test('unsupported budget tuning and malformed option refuse before readiness', (t) => {
  for (const options of [
    { inherited: { ...inherited, OPENCLAW_PROOFS_TOKEN_BUDGET_DRAIN_SECONDS: '20' } },
    { inherited, tokenBudget: '' },
    { inherited, tokenBudget: '0' },
  ]) {
    assert.throws(() => launch(binding, { ...options, outDir: fixture(t),
      run: () => assert.fail('must refuse before readiness') }), /token budget/);
  }
});

for (const source of ['environment', 'option']) test(`preserves ${source} budget into both child environments`, (t) => {
  const calls = [];
  launch(binding, { outDir: fixture(t), execute: true,
    inherited: source === 'environment' ? { ...inherited, OPENCLAW_PROOFS_TOKEN_BUDGET: '100' } : inherited,
    tokenBudget: source === 'option' ? '100' : undefined,
    verify: () => ({ valid: true }), run: (...args) => {
      calls.push(args); return { status: 0, stdout: '{}' };
    } });
  assert.equal(calls.length, 2);
  for (const call of calls) assert.equal(call[2].env.OPENCLAW_PROOFS_TOKEN_BUDGET, '100');
});

test('uses binding rather than ambient identity and does not forward provider credentials', () => {
  const env = bindingEnvironment(binding, inherited);
  assert.equal(env.OPENCLAW_RUNTIME_SHA, binding.runtimeSha);
  assert.equal(env.OPENCLAW_RUNTIME_BUILD_SHA, binding.runtimeSha);
  assert.equal(env.OPENCLAW_SESSION_KEY, binding.session);
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.OPENCLAW_GATEWAY_TOKEN, inherited.OPENCLAW_GATEWAY_TOKEN);
});

for (const [name, delta] of [
  ['main session', { session: 'agent:main:main' }],
  ['implicit rows', { rows: ['all'] }],
  ['duplicate rows', { rows: ['R-CD-1', 'R-CD-1'] }],
  ['short revision', { candidateSha: 'abc' }],
  ['different runtime', { runtimeSha: 'b'.repeat(40) }],
  ['remote plaintext transport', { gatewayWs: 'ws://remote.example:18899' }],
  ['URL credential', { gatewayWs: 'wss://user:secret@example.test' }],
  ['query string', { gatewayWs: 'wss://example.test?token=secret' }],
  ['secret in binding', { token: 'not-allowed' }],
  ['depth mismatch', { expectedDepth: 1 }],
]) test(`refuses ${name} without invoking any child`, (t) => {
  let calls = 0;
  assert.throws(() => launch({ ...binding, ...delta }, {
    outDir: fixture(t), inherited, run: () => { calls++; },
  }));
  assert.equal(calls, 0);
});

test('missing gateway token refuses rather than attempting login', (t) => {
  assert.throws(() => launch(binding, { outDir: fixture(t), inherited: {},
    run: () => assert.fail('must not launch') }), /protected OPENCLAW_GATEWAY_TOKEN/);
});

for (const [name, reply, verify] of [
  ['failed readiness', { status: 2, stderr: inherited.OPENCLAW_GATEWAY_TOKEN }],
  ['readiness timeout', { status: null, error: new Error('timeout') }],
  ['invalid receipt JSON', { status: 0, stdout: '{' }],
  ['mismatched receipt', { status: 0, stdout: '{}' }, () => ({ valid: false })],
]) test(`${name} never dispatches rows`, (t) => {
  let calls = 0;
  assert.throws(() => launch(binding, { outDir: fixture(t), inherited, execute: true,
    run: () => { calls++; return reply; }, verify }));
  assert.equal(calls, 1);
});

test('real verifier refuses a fake unsigned readiness success', (t) => {
  let calls = 0;
  assert.throws(() => launch(binding, { outDir: fixture(t), inherited, execute: true,
    run: () => { calls++; return { status: 0, stdout: '{"verdict":"PASS-candidate"}' }; } }), /binding refused/);
  assert.equal(calls, 1);
});

for (const [name, delta] of [
  ['matching receipt', {}],
  ['wrong target', { gatewayWs: 'ws://127.0.0.1:18898' }],
  ['wrong rows', { rows: ['R-CD-2'] }],
  ['wrong docs revision', { docsSha: 'd'.repeat(40) }],
]) test(`composed real verifier: ${name}`, (t) => {
  const receipt = signedSeatReadinessFixture({ ...binding,
    signingKey: inherited.OPENCLAW_GATEWAY_TOKEN, ...delta });
  let calls = 0;
  const action = () => launch(binding, { outDir: fixture(t), inherited,
    run: () => { calls++; return { status: 0, stdout: JSON.stringify(receipt) }; },
  });
  if (name === 'matching receipt') assert.equal(action().dispatched, false);
  else assert.throws(action, /binding refused/);
  assert.equal(calls, 1);
});

test('default only checks readiness, validates full binding, and saves receipt', (t) => {
  const outDir = fixture(t);
  const calls = [];
  const result = launch(binding, { outDir, inherited,
    run: (...args) => { calls.push(args); return { status: 0, stdout: '{"fixture":true}' }; },
    verify: (receipt, expected) => {
      assert.equal(receipt.fixture, true);
      assert.equal(expected.signingKey, inherited.OPENCLAW_GATEWAY_TOKEN);
      assert.equal(expected.gatewayWs, binding.gatewayWs);
      assert.deepEqual(expected.rows, binding.rows);
      assert.equal(expected.docsSha, binding.docsSha);
      return { valid: true };
    },
  });
  assert.deepEqual(result, { phase: 'readiness-only', dispatched: false, certified: false });
  assert.equal(calls.length, 1);
  assert.equal(JSON.stringify(calls[0].slice(0, 2)).includes(inherited.OPENCLAW_GATEWAY_TOKEN), false);
  assert.deepEqual(JSON.parse(readFileSync(join(outDir, 'seat-readiness.json'))), { fixture: true });
});

test('explicit execution invokes existing runner once and preserves nonzero exit', (t) => {
  const outDir = fixture(t);
  const calls = [];
  const result = launch(binding, { outDir, inherited, execute: true,
    run: (...args) => { calls.push(args); return calls.length === 1
      ? { status: 0, stdout: '{}' } : { status: 7 }; }, verify: () => ({ valid: true }),
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[1][0], 'bash');
  assert.ok(calls[1][1].includes('--live'));
  assert.ok(calls[1][1].includes(binding.docsSha));
  assert.ok(calls[1][1].includes(binding.candidateSha));
  assert.ok(calls[1][1].includes(binding.session));
  assert.equal(calls[1][2].env.OPENCLAW_RUNTIME_BUILD_SHA, binding.runtimeSha);
  assert.equal(calls[1][1].includes(inherited.OPENCLAW_GATEWAY_TOKEN), false);
  assert.equal(result.exitCode, 7);
  assert.equal(result.certified, false);
});

test('output cannot overwrite earlier receipts or use world-readable directory', (t) => {
  const root = fixture(t);
  const outDir = join(root, 'public');
  mkdirSync(outDir, { mode: 0o755 });
  assert.throws(() => launch(binding, { outDir, inherited,
    run: () => assert.fail('must not launch') }), /empty private/);
  mkdirSync(join(root, 'existing'));
  assert.throws(() => launch(binding, { outDir: root, inherited,
    run: () => assert.fail('must not launch') }), /empty private/);
});
