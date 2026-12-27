/**
 * Generated sources a candidate no longer commits.
 *
 * Since openclaw/openclaw b82c4425778 the Gateway protocol validators are built,
 * not tracked, and the product imports them. A plain Vitest run in a fresh
 * worktree then fails before any test is collected. The candidate's own
 * generator makes them, from the candidate's own bytes.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync } from 'node:fs';
import path from 'node:path';

const GENERATOR = 'scripts/generate-gateway-validators.mts';
const LOADER = 'scripts/tsx.mjs';

/** Runs the generator if the candidate has one. Throws if it fails; returns what ran, or null. */
export function generateCandidateSources(worktreeDir, { env = process.env } = {}) {
  const generator = path.join(worktreeDir, GENERATOR);
  if (!existsSync(generator)) return null;
  for (const file of [GENERATOR, LOADER]) {
    const full = path.join(worktreeDir, file);
    if (!existsSync(full) || !lstatSync(full).isFile()) throw new Error(`candidate generator is not a regular file: ${file}`);
  }
  const args = ['--import', `./${LOADER}`, GENERATOR];
  const child = spawnSync(process.execPath, args, {
    cwd: worktreeDir,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
  if (child.error || child.status !== 0) {
    throw new Error(`candidate source generation failed with exit ${child.status ?? 'none'}: ${GENERATOR}`);
  }
  return { command: ['node', ...args], exitCode: 0 };
}
