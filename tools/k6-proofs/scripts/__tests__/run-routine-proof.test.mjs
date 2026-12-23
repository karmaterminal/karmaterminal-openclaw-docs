import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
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
function fixture(t) {
  const outDir = mkdtempSync(join(tmpdir(), 'routine-proof-test-'));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  return outDir;
}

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
