import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { signedSeatReadinessFixture } from './helpers/seat-readiness-fixture.mjs';

const proofs = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const token = 'catalog-routing-fixture-token';
const selfRow = 'R-CW-DELEGATE-SELF-CONTINUATION';

function fixture(t, rows = [selfRow]) {
  const root = mkdtempSync(join(tmpdir(), 'routine-manifest-routing-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const local = join(root, 'tools/k6-proofs');
  mkdirSync(join(local, 'scripts'), { recursive: true });
  mkdirSync(join(local, 'lib'));
  cpSync(join(proofs, 'manifests'), join(local, 'manifests'), { recursive: true });
  for (const file of ['scripts/run-routine-proof.mjs', 'scripts/target-readiness.mjs',
    'lib/canonical-json.mjs', 'lib/gateway-client-identity.mjs']) {
    cpSync(join(proofs, file), join(local, file));
  }
  const binding = {
    candidateSha: 'a'.repeat(40), runtimeSha: 'a'.repeat(40), docsSha: 'c'.repeat(40),
    gatewayWs: 'ws://127.0.0.1:18899', unit: 'fixture.service', seat: 'fixture',
    session: 'agent:main:proof-disposable-catalog', rows, requiredDepth: 2, expectedDepth: 5,
  };
  const receipt = signedSeatReadinessFixture({ ...binding, signingKey: token });
  writeFileSync(join(root, 'binding.json'), JSON.stringify(binding));
  writeFileSync(join(local, 'scripts/seat-readiness-preflight.mjs'),
    `import { writeFileSync } from 'node:fs';\nwriteFileSync('readiness-marker', 'called');\nconsole.log(${JSON.stringify(JSON.stringify(receipt))});\n`);
  writeFileSync(join(local, 'scripts/run-proofs.sh'), "printf called > runner-marker\n");
  return {
    root, local,
    run: (execute) => spawnSync(process.execPath, [join(local, 'scripts/run-routine-proof.mjs'),
      '--binding', join(root, 'binding.json'), '--out-dir', join(root, 'out'),
      ...(execute ? ['--execute'] : [])], {
      cwd: root, encoding: 'utf8', timeout: 10000,
      env: { PATH: '/usr/bin:/bin', OPENCLAW_GATEWAY_TOKEN: token },
    }),
  };
}

for (const execute of [false, true]) {
  for (const row of ['R-CD-MODEL-TOOL', 'R-CD-MODEL-TOKEN', 'R-CD-MODEL-CHAINED-ALT']) {
    test(`CLI model validation refuses before artifacts: ${row}, execute=${execute}`, (t) => {
      for (const models of [{}, { defaultModel: 'github-copilot/claude-sonnet-5', alternateModel: 'github-copilot/claude-sonnet-5' },
        { defaultModel: 'github-copilot/claude-sonnet-5', alternateModel: 'github-copilot/claude-sonnet-5.' },
        { defaultModel: 'github-copilot/claude-sonnet-5:', alternateModel: 'github-copilot/claude-haiku-4.5' }]) {
        const f = fixture(t, [row]);
        const file = join(f.root, 'binding.json');
        writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file)), ...models }));
        const result = f.run(execute);
        assert.equal(result.status, 2, result.stderr);
        for (const artifact of ['readiness-marker', 'runner-marker', 'out']) {
          assert.equal(existsSync(join(f.root, artifact)), false, artifact);
        }
        assert.equal((result.stdout + result.stderr).includes(token), false);
      }
    });
  }
  test(`declared self-continuation row resolves despite filename mismatch, execute=${execute}`, (t) => {
    const f = fixture(t);
    assert.equal(existsSync(join(f.local, `manifests/${selfRow.toLowerCase()}.json`)), false);
    const result = f.run(execute);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(join(f.root, 'readiness-marker')), true);
    assert.equal(existsSync(join(f.root, 'runner-marker')), execute);
    assert.equal(JSON.parse(result.stdout).certified, false);
    assert.deepEqual(JSON.parse(readFileSync(join(f.root, 'out/seat-readiness.json'))).bindings.selectedRows, [selfRow]);
  });

  for (const defect of ['duplicate selected', 'duplicate unselected', 'case-aliased duplicate',
    'malformed JSON', 'invalid declaration', 'unknown row']) {
    test(`catalog ${defect} refuses before readiness, execute=${execute}`, (t) => {
      const f = fixture(t, defect === 'unknown row' ? ['R-NOT-DECLARED'] : ['R-CD-1']);
      const manifestFile = join(f.local, 'manifests/r-cd-1.json');
      const manifest = JSON.parse(readFileSync(manifestFile));
      if (defect.startsWith('duplicate') || defect === 'case-aliased duplicate') {
        const original = defect === 'duplicate unselected'
          ? JSON.parse(readFileSync(join(f.local, 'manifests/r-cd-2.json'))) : manifest;
        if (defect === 'case-aliased duplicate') original.rowId = original.rowId.toLowerCase();
        writeFileSync(join(f.local, 'manifests/another-name.json'), JSON.stringify(original));
      } else if (defect === 'malformed JSON') {
        writeFileSync(join(f.local, 'manifests/broken.json'), '{');
      } else if (defect === 'invalid declaration') {
        writeFileSync(join(f.local, 'manifests/broken.json'), 'null');
      }
      const result = f.run(execute);
      assert.equal(result.status, 2, result.stderr);
      assert.equal(existsSync(join(f.root, 'readiness-marker')), false);
      assert.equal(existsSync(join(f.root, 'runner-marker')), false);
      assert.equal(existsSync(join(f.root, 'out')), false);
      assert.equal((result.stdout + result.stderr).includes(token), false);
    });
  }
}
