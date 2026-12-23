import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { signedSeatReadinessFixture } from './helpers/seat-readiness-fixture.mjs';

const repoRoot = new URL('../../../..', import.meta.url).pathname;
const writer = join(repoRoot, 'tools/k6-proofs/scripts/evidence-writer.mjs');
const signingKey = 'evidence-writer-verdict-token';
const candidateSha = '2723dbee783c113cae70e4fb63a4cff9f55402e3';
const docsSha = 'd9fd19c6d3b587d36764d0184143b43885762ee1';
const gatewayWs = 'ws://127.0.0.1:18789';

async function withTmp(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'p81-evidence-writer-verdict-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Runs the writer the way run-proofs.sh does: k6 output plus a signed readiness receipt for the row.
async function writeEvidence(row, evidence) {
  return withTmp(async (dir) => {
    const input = join(dir, 'run.txt');
    const readiness = join(dir, 'seat-readiness.json');
    await writeFile(input, `=== K6-PROOF-EVIDENCE ===\n${JSON.stringify({
      manifest_loaded: true,
      redacted_events: [],
      ...evidence,
    })}\n--- END EVIDENCE ---\n`);
    await writeFile(readiness, `${JSON.stringify(signedSeatReadinessFixture({
      signingKey,
      candidateSha,
      docsSha,
      gatewayWs,
      seat: 'unit-seat',
      unit: 'unit-gateway.service',
      rows: [row],
    }))}\n`);
    const run = spawnSync(process.execPath, [
      writer,
      '--input', input,
      '--row', row,
      '--seat', 'unit-seat',
      '--sha', candidateSha,
      '--seat-readiness', readiness,
    ], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(OPENCLAW_|HARNESS_)/u.test(name))),
        OPENCLAW_GATEWAY_TOKEN: signingKey,
        OPENCLAW_GATEWAY_WS: gatewayWs,
        OPENCLAW_RUNTIME_SHA: candidateSha,
        OPENCLAW_DOCS_SHA: docsSha,
        OPENCLAW_GATEWAY_UNIT: 'unit-gateway.service',
        OPENCLAW_SELECTED_ROWS: row,
        OPENCLAW_REQUIRED_MAX_SPAWN_DEPTH: '2',
        OPENCLAW_EXPECTED_MAX_SPAWN_DEPTH: '5',
      },
    });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    const printed = JSON.parse(run.stdout);
    const result = JSON.parse(await readFile(join(dir, printed.runDir, 'row-result.json'), 'utf8'));
    const markdown = await readFile(join(dir, printed.runDir, 'EVIDENCE.md'), 'utf8');
    return { outcome: result.outcome, printed: printed.outcome, markdown };
  });
}

test('a good R-CD-4 (turn started, delegate scheduled) is not a FAIL-candidate', async () => {
  const { outcome, printed, markdown } = await writeEvidence('R-CD-4', {
    dispatch_send_accepted: true,
    delegate_scheduled: true,
    child_completed: true,
    return_in_target: true,
  });
  assert.notEqual(outcome, 'FAIL-candidate');
  assert.equal(printed, outcome);
  assert.match(markdown, /\| Tool\/prompt accepted \| ✓ \|/u);
  assert.match(markdown, /\| Delegate scheduled \(tool result\) \| ✓ \|/u);
});

test('an R-CD-4 turn that only started is PARTIAL-candidate, never PASS', async () => {
  for (const delegate of [{ delegate_scheduled: false }, {}]) {
    const { outcome, markdown } = await writeEvidence('R-CD-4', { dispatch_send_accepted: true, ...delegate });
    assert.equal(outcome, 'PARTIAL-candidate', JSON.stringify(delegate));
    if ('delegate_scheduled' in delegate) assert.match(markdown, /\| Delegate scheduled \(tool result\) \| ✗ \|/u);
    else assert.doesNotMatch(markdown, /Delegate scheduled/u);
  }
});

test('an R-CD-4 whose delegate was not scheduled is never PASS, whatever child it saw', async () => {
  for (const child of [{ child_spawned: true }, { task_created: true }, { child_spawned: true, task_created: true }]) {
    const { outcome } = await writeEvidence('R-CD-4', { dispatch_send_accepted: true, delegate_scheduled: false, ...child });
    assert.equal(outcome, 'PARTIAL-candidate', JSON.stringify(child));
  }
});

test('R-CD-4 needs an affirmative delegate_scheduled: absent, null or a truthy stand-in is never PASS', async () => {
  const child = { child_spawned: true, task_created: true };
  for (const evidence of [
    { dispatch_send_accepted: true },
    { dispatch_send_accepted: true, delegate_scheduled: null },
    { dispatch_send_accepted: true, delegate_scheduled: 'true' },
    { tool_accepted: true },
    { prompt_sent: true },
  ]) {
    assert.equal((await writeEvidence('R-CD-4', { ...evidence, ...child })).outcome, 'PARTIAL-candidate', JSON.stringify(evidence));
  }
  assert.equal((await writeEvidence('r-cd-4', { dispatch_send_accepted: true, ...child })).outcome, 'PARTIAL-candidate');
  assert.equal((await writeEvidence('R-CD-4', { dispatch_send_accepted: true, delegate_scheduled: true, ...child })).outcome, 'PASS-candidate');
});

test('control: rows without delegate_scheduled keep their verdicts', async () => {
  assert.equal((await writeEvidence('R-CD-1', { tool_accepted: true, child_spawned: true })).outcome, 'PASS-candidate');
  assert.equal((await writeEvidence('R-CD-1', { tool_accepted: true })).outcome, 'PARTIAL-candidate');
  assert.equal((await writeEvidence('R-CD-1', { prompt_sent: true, task_created: true })).outcome, 'PASS-candidate');
  assert.equal((await writeEvidence('R-CD-1', {})).outcome, 'FAIL-candidate');
});
