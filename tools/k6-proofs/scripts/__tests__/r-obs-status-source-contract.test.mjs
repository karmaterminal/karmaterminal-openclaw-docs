import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { extractExportedFunctionBody } from '../../lib/source-function-extractor.js';
import { runK6Scenario } from '../../tests/helpers/k6-node-runtime.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const proofsRoot = path.resolve(here, '../..');
const manifestPath = path.join(proofsRoot, 'manifests/r-obs-status.json');
const scenarioPath = path.join(proofsRoot, 'scenarios/r-obs-status.js');
const signatureEnd = '}): string | undefined {';
const candidateSha = 'a5866bd24865a556b2e38768fa39826189b1ae87';

const splitModuleSource = `
export function formatStatusTextContinuationLine(params: {
  maxChainLength: number;
  chainCount: number;
  pending: number;
  staged: number;
  volitional: number;
}): string | undefined {
  const { maxChainLength, chainCount, pending, staged, volitional } = params;
  if (chainCount === 0 && pending === 0 && staged === 0 && volitional === 0) {
    return undefined;
  }
  const parts = [\`chain \${chainCount}/\${maxChainLength}\`];
  if (pending > 0) parts.push(\`\${pending} delegates pending\`);
  if (staged > 0) parts.push(\`\${staged} post-compaction staged\`);
  if (volitional > 0) parts.push(\`volitional: \${volitional}\`);
  return \`🔄 Continuation: \${parts.join(' | ')}\`;
}
`;

const sessionModuleSource = `
export function formatContinuationStatusLine(args: {
  config?: OpenClawConfig;
  sessionKey?: string;
  sessionEntry?: SessionEntry;
}): string | null {
  const continuation = args.config?.agents?.defaults?.continuation;
  if (!continuation?.enabled || !args.sessionKey) return null;
  const { maxChainLength } = resolveContinuationRuntimeConfig(args.config);
  const chainCount = args.sessionEntry?.continuationChainCount ?? 0;
  let pending = 0;
  let staged = 0;
  let volitional = 0;
  try { pending = pendingDelegateCount(args.sessionKey); } catch {}
  try { staged = stagedPostCompactionDelegateCount(args.sessionKey); } catch {}
  try { volitional = getVolitionalCompactionCount(args.sessionKey); } catch {}
  if (chainCount === 0 && pending === 0 && staged === 0 && volitional === 0) return null;
  const parts = [\`chain \${chainCount}/\${maxChainLength}\`];
  if (pending > 0) parts.push(\`\${pending} \${pending === 1 ? "delegate" : "delegates"} pending\`);
  if (staged > 0) parts.push(\`\${staged} post-compaction staged\`);
  if (volitional > 0) parts.push(\`volitional: \${volitional}\`);
  return \`🔄 Continuation: \${parts.join(" | ")}\`;
}
`;

async function runSource(source) {
  const temp = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'r-obs-status-source-'));
  const sourcePath = path.join(temp, 'source.ts');
  try {
    fs.writeFileSync(sourcePath, source);
    const result = await runK6Scenario({
      scenarioPath,
      env: { OPENCLAW_CANDIDATE_SHA: candidateSha, OPENCLAW_STATUS_SOURCE_PATH: sourcePath },
      gateway: () => [],
    });
    return result;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

test('R-OBS-STATUS executes the P exported formatter from the exact source bytes', async () => {
  const result = await runSource(sessionModuleSource);
  assert.equal(result.checks.filter((entry) => !entry.passed).length, 0, result.log);
  assert.doesNotMatch(result.log, /candidate status formatter contract evaluation failed/);
});

test('R-OBS-STATUS keeps the older exported formatter path', async () => {
  const result = await runSource(splitModuleSource);
  assert.equal(result.checks.filter((entry) => !entry.passed).length, 0, result.log);
});

test('R-OBS-STATUS names a missing formatter and fails closed', async () => {
  const result = await runSource('export const unrelated = true;');
  assert.match(result.log, /R-OBS-STATUS formatter export missing/);
  assert.ok(result.checks.some((entry) => !entry.passed));
});

test('R-OBS-STATUS source contract names both candidate paths for exact-SHA fallback', () => {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const runner = fs.readFileSync(path.join(proofsRoot, 'scripts/run-proofs.sh'), 'utf8');
  assert.equal(manifest.sourceContract.path, 'src/status/status-session-lines.ts');
  assert.equal(manifest.sourceContract.legacyPath, 'src/status/status-continuation-line.ts');
  assert.match(runner, /SOURCE_CONTRACT_LEGACY_PATH/);
});

test('R-OBS-STATUS fetches the candidate-owned exported formatter module', () => {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const scenario = fs.readFileSync(scenarioPath, 'utf8');
  assert.equal(manifest.sourceContract.path, 'src/status/status-session-lines.ts');
  assert.match(scenario, /src\/status\/status-session-lines\.ts/);
  assert.doesNotMatch(scenario, /src\/status\/status-text\.ts/);
});

test('R-OBS-STATUS candidate body proves clean omission and active rendering', () => {
  const body = extractExportedFunctionBody(
    splitModuleSource,
    'formatStatusTextContinuationLine',
    signatureEnd,
  );
  const format = new Function('params', `'use strict';\n${body}`);
  const clean = format({ maxChainLength: 8, chainCount: 0, pending: 0, staged: 0, volitional: 0 });
  const active = format({ maxChainLength: 8, chainCount: 1, pending: 0, staged: 0, volitional: 0 });
  assert.equal(clean, undefined);
  assert.equal(active, '🔄 Continuation: chain 1/8');
});

test('R-OBS-STATUS candidate body renders pending delegate state', () => {
  const body = extractExportedFunctionBody(splitModuleSource, 'formatStatusTextContinuationLine', signatureEnd);
  const format = new Function('params', `'use strict';\n${body}`);
  assert.equal(
    format({ maxChainLength: 8, chainCount: 0, pending: 2, staged: 0, volitional: 0 }),
    '🔄 Continuation: chain 0/8 | 2 delegates pending',
  );
});

test('R-OBS-STATUS candidate body renders staged post-compaction state', () => {
  const body = extractExportedFunctionBody(splitModuleSource, 'formatStatusTextContinuationLine', signatureEnd);
  const format = new Function('params', `'use strict';\n${body}`);
  assert.equal(
    format({ maxChainLength: 8, chainCount: 0, pending: 0, staged: 1, volitional: 0 }),
    '🔄 Continuation: chain 0/8 | 1 post-compaction staged',
  );
});

test('R-OBS-STATUS candidate body renders volitional state', () => {
  const body = extractExportedFunctionBody(splitModuleSource, 'formatStatusTextContinuationLine', signatureEnd);
  const format = new Function('params', `'use strict';\n${body}`);
  assert.equal(
    format({ maxChainLength: 8, chainCount: 0, pending: 0, staged: 0, volitional: 1 }),
    '🔄 Continuation: chain 0/8 | volitional: 1',
  );
});

test('balanced extraction ignores braces in strings and comments', () => {
  const source = `
export function target(params: { value: number }): string | undefined {
  // } does not close the function
  const left = "{";
  const right = \`literal } \${params.value}\`;
  /* { neither does this } */
  return left + right;
}
export const after = true;
`;
  const body = extractExportedFunctionBody(source, 'target', '): string | undefined {');
  const target = new Function('params', `'use strict';\n${body}`);
  assert.equal(target({ value: 7 }), '{literal } 7');
  assert.doesNotMatch(body, /export const after/);
});

test('balanced extraction rejects the stale re-export-only aggregator', () => {
  const aggregator = `
import { formatStatusTextContinuationLine } from './status-continuation-line.js';
export { formatStatusTextContinuationLine };
`;
  assert.throws(
    () => extractExportedFunctionBody(aggregator, 'formatStatusTextContinuationLine', signatureEnd),
    /export was not found/,
  );
});

test('balanced extraction fails closed on a signature mismatch', () => {
  assert.throws(
    () => extractExportedFunctionBody(splitModuleSource, 'formatStatusTextContinuationLine', '): boolean {'),
    /signature marker was not found/,
  );
});

test('balanced extraction cannot borrow a matching signature from a later export', () => {
  const source = `
export function targetExtra(params: { value: number }): string | undefined {
  return "WRONG-PREFIX-BODY";
}

export function target(params: { value: number }): boolean {
  return params.value > 0;
}

export function later(params: { value: number }): string | undefined {
  return "WRONG-BODY";
}
`;
  assert.throws(
    () => extractExportedFunctionBody(source, 'target', '): string | undefined {'),
    /signature marker was not found/,
  );
});

test('balanced extraction cannot borrow a matching signature from a body comment', () => {
  const source = `
export function target(value): boolean {
  // ): string | undefined {
  return "WRONG-SIGNATURE-ACCEPTED";
}
`;
  assert.throws(
    () => extractExportedFunctionBody(source, 'target', '): string | undefined {'),
    /signature marker was not found/,
  );
});

test('balanced extraction fails closed on an unterminated body', () => {
  const unterminated = `
export function target(params: { value: number }): string | undefined {
  if (params.value) {
    return "value";
  }
`;
  assert.throws(
    () => extractExportedFunctionBody(unterminated, 'target', '): string | undefined {'),
    /closing brace was not found/,
  );
});
