import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUNNER_CANDIDATE_SHA, runRowThroughRunner } from './helpers/row-runner-fixture.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const modelBinding = { defaultModel: 'github-copilot/claude-sonnet-5', alternateModel: 'github-copilot/claude-haiku-4.5' };

async function assertModelHandoff(beforeCommit = null) {
  const fixture = await runRowThroughRunner(root, {
    rowId: 'R-CD-MODEL-TOOL', evidence: { row: 'R-CD-MODEL-TOOL' }, routineLauncher: true,
    modelBinding, beforeCommit,
    tempo: (_url, response) => response.writeHead(200).end('{"traces":[]}'),
  });
  try {
    assert.equal(await readFile(join(fixture.root, 'k6-model-env.txt'), 'utf8'),
      `${modelBinding.alternateModel}\n${modelBinding.defaultModel}\n`);
  } finally { await fixture.cleanup(); }
}

test('explicit model binding reaches stub k6 through real launcher and canonical snapshot runner', { timeout: 90000 }, async () => {
  await assertModelHandoff();
});

test('removing only alternate handoff breaks the composed boundary control', { timeout: 90000 }, async () => {
  await assert.rejects(assertModelHandoff(async ({ proofsDir }) => {
    const file = join(proofsDir, 'scripts/run-routine-proof.mjs');
    const original = await readFile(file, 'utf8');
    const changed = original.replace('  if (binding.alternateModel !== undefined) env.OPENCLAW_ALT_MODEL = binding.alternateModel;\n', '');
    assert.notEqual(changed, original);
    await writeFile(file, changed);
  }), { code: 'ERR_ASSERTION' });
});

test('real launcher refuses a row without declared token requirement before readiness', { timeout: 90000 }, async () => {
  let fixture;
  try {
    await assert.rejects(async () => {
      fixture = await runRowThroughRunner(root, {
        rowId: 'R-CD-1', evidence: { row: 'R-CD-1' }, routineLauncher: true,
        tempo: (_url, response) => response.writeHead(200).end('{"traces":[]}'),
        beforeCommit: async ({ proofsDir }) => {
          const file = join(proofsDir, 'manifests/r-cd-1.json');
          const manifest = JSON.parse(await readFile(file, 'utf8'));
          assert.equal(manifest.liveRunSafety.requiresLiveGatewayToken, true);
          delete manifest.liveRunSafety.requiresLiveGatewayToken;
          await writeFile(file, JSON.stringify(manifest));
        },
      });
    }, /routine proof launch refused/);
  } finally { await fixture?.cleanup(); }
});

for (const source of ['environment', 'flag']) test(`real launcher preserves ${source} budget: unavailable meter refuses before k6`, { timeout: 90000 }, async () => {
  const fixture = await runRowThroughRunner(root, {
    rowId: 'R-CD-1', evidence: { row: 'R-CD-1' }, routineLauncher: true,
    tokenBudget: source === 'environment' ? '100' : undefined,
    launcherArgs: source === 'flag' ? ['--token-budget', '100'] : [],
    expectBudgetRefusal: true,
    tempo: (_url, response) => response.writeHead(200).end('{"traces":[]}'),
  });
  try {
    assert.match(fixture.result.stdout, /Token budget: 100/);
    assert.equal(fixture.budgetReceipt.verdict, 'BUDGET-UNENFORCEABLE');
  } finally { await fixture.cleanup(); }
});

test('removed budget handoff is caught by composed refusal control', { timeout: 90000 }, async () => {
  await assert.rejects(runRowThroughRunner(root, {
    rowId: 'R-CD-1', evidence: { row: 'R-CD-1' }, routineLauncher: true,
    tokenBudget: '100', expectBudgetRefusal: true,
    tempo: (_url, response) => response.writeHead(200).end('{"traces":[]}'),
    beforeCommit: async ({ proofsDir }) => {
      const file = join(proofsDir, 'scripts/run-routine-proof.mjs');
      const original = await readFile(file, 'utf8');
      const changed = original.replace('  if (budget !== undefined) env.OPENCLAW_PROOFS_TOKEN_BUDGET = budget;\n', '');
      assert.notEqual(changed, original);
      await writeFile(file, changed);
    },
  }), /expected budget refusal before rows/);
});

for (const rowId of ['R-CD-1', 'R-CW-DELEGATE-SELF-CONTINUATION']) test(`real launcher supplies build stamp through real runner readiness and reaches stub k6: ${rowId}`, { timeout: 90000 }, async () => {
  const fixture = await runRowThroughRunner(root, {
    rowId, evidence: { row: rowId }, routineLauncher: true,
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
