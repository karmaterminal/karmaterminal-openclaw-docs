import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runK6Scenario } from '../../tests/helpers/k6-node-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const candidateSha = 'a5866bd24865a556b2e38768fa39826189b1ae87';

function evidenceFrom(log) {
  for (const line of log.split('\n')) {
    const match = / msg=(.+) source=console$/.exec(line);
    if (!match) continue;
    const message = JSON.parse(match[1]);
    if (message.startsWith('{\n  "row": "R-CONFIG-')) return JSON.parse(message);
  }
  throw new Error(`scenario evidence missing: ${log}`);
}

async function runConfigScenario(file, grantedScopes, config, sha = candidateSha) {
  return runK6Scenario({
    scenarioPath: path.join(root, 'tools/k6-proofs/scenarios', file),
    env: { OPENCLAW_GATEWAY_TOKEN: 'fixture-token', OPENCLAW_CANDIDATE_SHA: sha },
    gateway(frame) {
      if (frame.method === 'connect') {
        return [{ type: 'res', id: frame.id, ok: true, payload: {
          type: 'hello-ok', auth: { role: 'operator', scopes: grantedScopes },
        } }];
      }
      if (frame.method === 'config.get') {
        return [{ type: 'res', id: frame.id, ok: true, payload: { valid: true, config } }];
      }
      return [];
    },
  });
}

const fullConfig = { agents: { defaults: { continuation: {
  enabled: true, maxChainLength: 8, maxDelegatesPerTurn: 3,
  costCapTokens: 10000, crossSessionTargeting: 'enabled',
} } } };

for (const file of ['r-config-defaults.js', 'r-config-intersession.js']) {
  test(`${file} requests and records granted admin disclosure on P`, async () => {
    const result = await runConfigScenario(file, ['operator.admin'], fullConfig);
    assert.deepEqual(result.frames[0].params.scopes, ['operator.admin']);
    const evidence = evidenceFrom(result.log);
    assert.deepEqual(evidence.rpc.requested_scopes, ['operator.admin']);
    assert.deepEqual(evidence.rpc.granted_scopes, ['operator.admin']);
    assert.equal(evidence.config_read, true);
  });

  test(`${file} refuses a public-only grant even if config is populated`, async () => {
    const result = await runConfigScenario(file, ['operator.read'], fullConfig);
    const evidence = evidenceFrom(result.log);
    assert.equal(evidence.config_read, false);
    assert.deepEqual(evidence.rpc.granted_scopes, ['operator.read']);
    assert.equal(result.frames.some((frame) => frame.method === 'config.get'), false);
  });

  test(`${file} retains older-SHA full config observation`, async () => {
    const result = await runConfigScenario(
      file, ['operator.admin'], fullConfig, '266b38ceb7dd555a7a94226cc3d0a33032da04e9',
    );
    const evidence = evidenceFrom(result.log);
    assert.equal(evidence.config_read, true);
    assert.equal(result.frames.filter((frame) => frame.method === 'config.get').length, 1);
  });

  test(`${file} keeps a missing continuation partial after admin grant`, async () => {
    const result = await runConfigScenario(file, ['operator.admin'], { agents: { defaults: {} } });
    const evidence = evidenceFrom(result.log);
    assert.equal(evidence.config_read, false);
    assert.deepEqual(evidence.rpc.granted_scopes, ['operator.admin']);
  });
}

for (const file of ['r-config-defaults.js', 'r-config-intersession.js']) {
  test(`${file} uses the direct operator config.get surface, not an owner-only agent tool`, async () => {
    const source = await readFile(path.join(root, 'tools/k6-proofs/scenarios', file), 'utf8');
    assert.match(source, /tracker\.send\(socket, 'config\.get', \{\}\)/);
    assert.match(source, /operator_surface: true/);
    assert.match(source, /query_window_start/);
    assert.doesNotMatch(source, /sessions\.create/);
    assert.doesNotMatch(source, /sessions\.send/);
    assert.doesNotMatch(source, /CONFIG-(?:DEFAULTS|INTERSESSION) \$\{rowNonce\}/);
    assert.doesNotMatch(source, /gateway tool with action=config\.get/);
  });
}

test('R-CONFIG-INTERSESSION accepts only the explicitly enabled configured value', async () => {
  const source = await readFile(
    path.join(root, 'tools/k6-proofs/scenarios/r-config-intersession.js'),
    'utf8',
  );
  assert.match(source, /return value === 'enabled' \? value : null/);
  assert.match(source, /cross-session targeting explicitly enabled/);
  assert.doesNotMatch(source, /typeof value === 'string' && value\.length > 0/);
});
