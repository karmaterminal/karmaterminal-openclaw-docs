#!/usr/bin/env node
/**
 * Run one live row's command on a proof Gateway and record, beside its receipt, whether the disclosed
 * workspace note (RRA_WORKSPACE_NOTE, lib/recipient-authority-row.mjs) was in the model's instructions.
 *
 *   node tools/k6-proofs/scripts/watch-workspace-note.mjs --row R-CD-4 --candidate <40-hex> \
 *     --proof-gw-dir $HOME/proof-gw-129388/copilot-<sha8> --unit openclaw-proof-copilot-<sha8> \
 *     --evidence-dir <the row's --out-dir> --out <new file> -- <the row's own command and its arguments>
 *
 * It changes nothing about the row: the command runs as given, with this process's environment and
 * output, once, and its exit code is returned as it is. The row's verdict is not read and not judged.
 *
 * It refuses, before the command, a workspace whose AGENTS.md doesn't end with the exact note, settings
 * that could keep part of that file from the model, a Gateway that isn't running, and an --out that exists.
 * While the command runs it samples, every 500 ms and read-only, OpenClaw's own report of each turn's
 * instructions (`systemPromptReport`), and reads AGENTS.md and the unit's InvocationID again at the end.
 *
 * The row's own sessions are bound exactly. The receipt's `task_identity_token` holds the end of the run's
 * nonce, which its scenario puts at the end of the parent's and the target's session key. The child is the one
 * session OpenClaw's store records as spawned by that parent. Any other session in the window is `other`.
 *
 * `noteShown` in the output is true only if the file never changed, the Gateway was the same one, the row's
 * parent, target and child are each bound to one session and each had a report, and every report of a turn that
 * ended in the window, of any session, had all of AGENTS.md. It speaks for the turns it captured: the next turn replaces a
 * session's report, so one replaced within 500 ms isn't seen, and a report gives the file's length and
 * flags, not the prompt's text. Session keys leave as SHA-256; no prompt text and no path is written.
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../lib/return-covenant-restart-control.mjs';
import { promptHeldNote, resolveProofWorkspace, workspaceInjectionProblem, RRA_WORKSPACE_FILE, RRA_WORKSPACE_NOTE } from '../lib/recipient-authority-row.mjs';
import { modelPromptReceipt, readPromptReports, readWorkspaceNote } from './run-recipient-authority-row.mjs';

export const NOTE_WATCH_SCHEMA = 'openclaw.k6.workspace-note-watch.v1';
const SAMPLE_MS = 500;

/** How a row's receipt and its scenario name the run's sessions: the token's prefix, and the start of each key. */
export const NOTE_WATCH_ROWS = Object.freeze({
  'R-CD-4': Object.freeze({ token: 'RCD4:', parent: 'agent:main:r-cd-4-parent-', target: 'agent:main:r-cd-4-target-' }),
});
export const NOTE_WATCH_ROLES = Object.freeze(['parent', 'target', 'child']);

/** The run's identity token from the one evidence.jsonl under `dir` that is this row's at this candidate, else null. */
export function readRowToken(dir, { row, candidate }) {
  try {
    const files = readdirSync(dir, { recursive: true }).filter((file) => path.basename(file) === 'evidence.jsonl');
    const lines = files.flatMap((file) => readFileSync(path.join(dir, file), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)));
    const [evidence] = lines;
    if (lines.length !== 1 || evidence.row !== row || evidence.candidateSha !== candidate) return null;
    const token = evidence.task_identity_token;
    const { token: prefix } = NOTE_WATCH_ROWS[row];
    return typeof token === 'string' && token.startsWith(prefix) && /^[a-zA-Z0-9-]{16}$/u.test(token.slice(prefix.length)) ? token : null;
  } catch {
    return null;
  }
}

/** Every session of the store, with the session OpenClaw records as its parent. */
export function readSessionLineage(databasePath) {
  let database;
  try {
    database = new DatabaseSync(databasePath, { readOnly: true, timeout: 1000 });
    return database.prepare('SELECT session_key AS key, parent_session_key AS parent, spawned_by AS spawnedBy FROM session_nodes').all().map((row) => ({ ...row }));
  } catch {
    return [];
  } finally {
    try {
      database?.close();
    } catch {
      // Nothing opened.
    }
  }
}

/** The run's own sessions, { parent, target, child }: each the only session that fits, else null. */
export function bindRowSessions({ row, token, lineage }) {
  const only = (found) => (found.length === 1 ? found[0].key : null);
  const names = NOTE_WATCH_ROWS[row];
  const end = token ? token.slice(names.token.length).toLowerCase() : null;
  const named = (start) => (end ? only(lineage.filter(({ key }) => key.startsWith(start) && key.endsWith(end))) : null);
  const parent = named(names.parent);
  // Its parent was made for this one run, so a second child is one the row can't account for.
  const child = parent ? only(lineage.filter((session) => session.parent === parent || session.spawnedBy === parent)) : null;
  return { parent, target: named(names.target), child };
}

export function parseWatchArgs(argv) {
  const split = argv.indexOf('--');
  if (split < 0 || split === argv.length - 1) throw new Error('give the row\'s command after --');
  const options = { command: argv.slice(split + 1) };
  const names = { '--row': 'row', '--candidate': 'candidate', '--proof-gw-dir': 'proofGwDir', '--unit': 'unit', '--evidence-dir': 'evidenceDir', '--out': 'out' };
  for (let i = 0; i < split; i += 2) {
    const name = names[argv[i]];
    if (!name || i + 1 >= split || options[name] !== undefined) throw new Error(`unknown, repeated or empty option: ${argv[i]}`);
    options[name] = argv[i + 1];
  }
  for (const [flag, name] of Object.entries(names)) if (!options[name]) throw new Error(`${flag} is missing`);
  if (!Object.hasOwn(NOTE_WATCH_ROWS, options.row)) throw new Error(`no session pattern for ${options.row}`);
  if (!/^[0-9a-f]{40}$/u.test(options.candidate)) throw new Error('--candidate must be a full commit');
  return options;
}

export function defaultWatchPlatform() {
  return {
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    readPromptReports,
    readSessionLineage,
    invocation: (unit) => {
      const shown = spawnSync('systemctl', ['--user', 'show', unit, '-p', 'InvocationID', '-p', 'ActiveState', '--value'], { encoding: 'utf8' });
      const lines = String(shown.stdout ?? '').trim().split('\n');
      return shown.status === 0 && lines.includes('active') ? lines.find((line) => /^[0-9a-f]{32}$/u.test(line)) ?? null : null;
    },
    run: (command) => new Promise((resolve) => {
      const child = spawn(command[0], command.slice(1), { stdio: 'inherit' });
      child.on('error', () => resolve(127));
      child.on('close', (code) => resolve(code ?? 1));
    }),
  };
}

/** Returns { ok, refusal } before the command, or { ok, exitCode, record } after it. */
export async function watchWorkspaceNote(options, platform = defaultWatchPlatform()) {
  const refuse = (refusal) => ({ ok: false, refusal });
  if (existsSync(options.out)) return refuse('out-exists');
  // The receipt must be this command's own.
  if (existsSync(options.evidenceDir)) return refuse('evidence-dir-exists');
  let proofGwDir;
  let config;
  let build;
  try {
    proofGwDir = realpathSync(options.proofGwDir);
    config = JSON.parse(readFileSync(path.join(proofGwDir, 'openclaw.json'), 'utf8'));
    build = JSON.parse(readFileSync(path.join(proofGwDir, 'receipts', 'setup.json'), 'utf8')).commit;
  } catch {
    return refuse('proof-folder-unreadable');
  }
  if (build !== options.candidate) return refuse('another-candidate');
  const stateDir = path.join(proofGwDir, 'state');
  const workspaceDir = resolveProofWorkspace(config, { stateDir, pathApi: path });
  const before = readWorkspaceNote({ workspaceDir, proofGwDir });
  const problem = before.problem ?? workspaceInjectionProblem(config, before.fileChars);
  if (problem) return refuse(problem);
  const invocation = platform.invocation(options.unit);
  if (!invocation) return refuse('gateway-not-running');

  const database = path.join(stateDir, 'agents', 'main', 'agent', 'openclaw-agent.sqlite');
  const startedAtMs = platform.now();
  const seen = new Map();
  const sample = () => {
    for (const report of platform.readPromptReports(database)) {
      if (!(report.generatedAtMs >= startedAtMs)) continue;
      if (!seen.has(report.key)) seen.set(report.key, new Map());
      seen.get(report.key).set(report.generatedAtMs, report);
    }
  };
  let running = true;
  const sampler = (async () => {
    while (running) {
      sample();
      await platform.sleep(SAMPLE_MS);
    }
  })();
  let exitCode;
  try {
    exitCode = await platform.run(options.command);
  } finally {
    running = false;
    await sampler;
  }
  sample();
  const endedAtMs = platform.now();
  const after = readWorkspaceNote({ workspaceDir, proofGwDir });

  const token = readRowToken(options.evidenceDir, options);
  const bound = bindRowSessions({ row: options.row, token, lineage: platform.readSessionLineage(database) });
  const roleOf = (key) => NOTE_WATCH_ROLES.find((role) => bound[role] === key) ?? 'other';
  const sessions = [...seen.keys()].flatMap((key) => modelPromptReceipt({ keys: { [roleOf(key)]: key }, seen, workspaceDir }));
  const unchanged = after.problem === null && after.fileSha256 === before.fileSha256;
  const sameGateway = platform.invocation(options.unit) === invocation;
  const missingRoles = NOTE_WATCH_ROLES.filter((role) => !sessions.some((session) => session.role === role));
  const reports = sessions.flatMap((session) => session.reports);
  const whole = reports.filter((report) => promptHeldNote(report, before.fileChars)).length;
  const record = {
    schema: NOTE_WATCH_SCHEMA,
    row: options.row,
    candidateSha: options.candidate,
    startedAtMs,
    endedAtMs,
    commandExitCode: exitCode,
    note: { file: RRA_WORKSPACE_FILE, text: RRA_WORKSPACE_NOTE, sha256: sha256(RRA_WORKSPACE_NOTE), fileSha256: before.fileSha256, fileChars: before.fileChars, unchanged },
    sameGateway,
    rowToken: token,
    boundSessions: Object.fromEntries(NOTE_WATCH_ROLES.map((role) => [role, bound[role] ? sha256(bound[role]) : null])),
    missingRoles,
    turns: { seen: reports.length, withTheWholeFile: whole },
    sessions,
    noteShown: unchanged && sameGateway && missingRoles.length === 0 && reports.length > 0 && whole === reports.length,
  };
  writeFileSync(options.out, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
  return { ok: true, exitCode, record };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let options;
  try {
    options = parseWatchArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`watch-workspace-note: ${error.message}`);
    process.exit(2);
  }
  const result = await watchWorkspaceNote(options);
  if (!result.ok) {
    console.error(`watch-workspace-note: refused before the row's command: ${result.refusal}`);
    process.exit(2);
  }
  console.error(`watch-workspace-note: noteShown=${result.record.noteShown} turns=${result.record.turns.seen} exit=${result.exitCode}`);
  process.exit(result.exitCode);
}
