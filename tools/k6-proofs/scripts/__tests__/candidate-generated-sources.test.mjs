import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { generateCandidateSources } from '../lib/candidate-generated-sources.mjs';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function candidate(t, generator) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'candidate-generated-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, 'scripts'));
  writeFileSync(path.join(dir, 'scripts/tsx.mjs'), '');
  if (generator !== null) writeFileSync(path.join(dir, 'scripts/generate-gateway-validators.mts'), generator);
  return dir;
}

test('a candidate that commits its validators needs no generation', (t) => {
  assert.equal(generateCandidateSources(candidate(t, null)), null);
});

test('the candidate generator runs in the candidate worktree', (t) => {
  const dir = candidate(t, "import { writeFileSync } from 'node:fs'; writeFileSync('made.txt', process.cwd());");
  assert.deepEqual(generateCandidateSources(dir), {
    command: ['node', '--import', './scripts/tsx.mjs', 'scripts/generate-gateway-validators.mts'],
    exitCode: 0,
  });
  assert.equal(path.basename(readFileSync(path.join(dir, 'made.txt'), 'utf8')), path.basename(dir));
});

test('a failing or linked generator refuses', (t) => {
  assert.throws(() => generateCandidateSources(candidate(t, 'process.exit(3);')), /generation failed with exit 3/);
  const dir = candidate(t, null);
  writeFileSync(path.join(dir, 'elsewhere.mts'), '');
  symlinkSync(path.join(dir, 'elsewhere.mts'), path.join(dir, 'scripts/generate-gateway-validators.mts'));
  assert.throws(() => generateCandidateSources(dir), /not a regular file/);
});

test('both fixtures generate before their first Vitest run', () => {
  for (const [file, firstRun] of [
    ['run-cost-cap-fixture.mjs', 'const dispatchSuite = runDispatchBoundarySuite('],
    ['run-max-chain-fixture.mjs', "const dispatchRun = runVitestSurface('candidateDelegateSuite')"],
  ]) {
    const source = readFileSync(path.join(scripts, file), 'utf8');
    const generated = source.indexOf('= generateCandidateSources(worktreeDir');
    assert.ok(generated > 0 && generated < source.indexOf(firstRun), file);
  }
});
