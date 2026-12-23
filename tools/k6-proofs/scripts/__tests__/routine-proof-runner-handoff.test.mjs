import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUNNER_CANDIDATE_SHA, runRowThroughRunner } from './helpers/row-runner-fixture.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

test('real launcher supplies build stamp through real runner readiness and reaches stub k6', { timeout: 90000 }, async () => {
  const fixture = await runRowThroughRunner(root, {
    rowId: 'R-CD-1', evidence: { row: 'R-CD-1' }, routineLauncher: true,
    tempo: (_url, response) => response.writeHead(200, { 'content-type': 'application/json' }).end('{"traces":[]}'),
  });
  try {
    assert.match(fixture.result.stdout, new RegExp(`Deployed Runtime SHA: ${RUNNER_CANDIDATE_SHA}`));
    assert.doesNotMatch(fixture.result.stdout, /Deployed Runtime SHA: unknown/);
    const ready = JSON.parse(await readFile(join(fixture.outDir, 'rows', 'seat-readiness.json'), 'utf8'));
    assert.equal(ready.outcome, 'PASS-candidate');
    assert.equal(ready.bindings.runtimeSha, RUNNER_CANDIDATE_SHA);
    const log = await readFile(join(fixture.runDir, 'k6.log'), 'utf8');
    assert.match(log, /PUBLIC_EVIDENCE/);
    assert.ok(fixture.runResult);
    // Stub evidence is deliberately incomplete: reaching k6 is not a product proof.
    assert.equal(fixture.envelope, null);
  } finally {
    await fixture.cleanup();
  }
});

test('removing the build stamp reproduces unknown runtime before any row', { timeout: 90000 }, async () => {
  await assert.rejects(runRowThroughRunner(root, {
    rowId: 'R-CD-1', evidence: { row: 'R-CD-1' }, routineLauncher: true,
    tempo: (_url, response) => response.writeHead(200).end('{"traces":[]}'),
    beforeCommit: async ({ proofsDir }) => {
      const file = join(proofsDir, 'scripts/run-routine-proof.mjs');
      const original = await readFile(file, 'utf8');
      const changed = original.replace('    OPENCLAW_RUNTIME_BUILD_SHA: binding.runtimeSha,\n', '');
      assert.notEqual(changed, original);
      await writeFile(file, changed);
    },
  }), /Deployed Runtime SHA: unknown/);
});
