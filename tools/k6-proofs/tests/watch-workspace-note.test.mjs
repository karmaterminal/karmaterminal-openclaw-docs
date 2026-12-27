// The note watcher (scripts/watch-workspace-note.mjs): it runs a live row's command as given and says,
// from OpenClaw's own reports, whether the disclosed workspace note was in the model's instructions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { rCd4TaskIdentityToken } from '../lib/r-cd-4-authority.mjs';
import { RRA_WORKSPACE_NOTE } from '../lib/recipient-authority-row.mjs';
import { NOTE_WATCH_ROWS, bindRowSessions, defaultWatchPlatform, parseWatchArgs, readRowToken, readSessionLineage, watchWorkspaceNote } from '../scripts/watch-workspace-note.mjs';

const SHA = 'c'.repeat(40);
const AGENTS = `# AGENTS.md\n\n${RRA_WORKSPACE_NOTE}`;
const CHARS = AGENTS.trimEnd().length;
const TOKEN = 'RCD4:7356832-jlk3QKW5';
const PARENT = 'agent:main:r-cd-4-parent-r-cd-4-1798387356832-jlk3qkw5';
const TARGET = 'agent:main:r-cd-4-target-r-cd-4-1798387356832-jlk3qkw5';
const CHILD = 'agent:main:subagent:continuation-abc';
const OTHER_CHILD = 'agent:main:subagent:continuation-other';
const LINEAGE = [{ key: PARENT, parent: null, spawnedBy: null }, { key: TARGET, parent: null, spawnedBy: null }, { key: CHILD, parent: PARENT, spawnedBy: PARENT }, { key: OTHER_CHILD, parent: 'agent:main:other', spawnedBy: 'agent:main:other' }];
const hash = (value) => createHash('sha256').update(value).digest('hex');

function fixture(t, { agents = AGENTS, commit = SHA, settings = {} } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'note-watch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'copilot-cccccccc');
  const workspace = path.join(dir, 'workspace');
  for (const made of [workspace, path.join(dir, 'receipts')]) mkdirSync(made, { recursive: true });
  writeFileSync(path.join(workspace, 'AGENTS.md'), agents);
  writeFileSync(path.join(dir, 'receipts', 'setup.json'), JSON.stringify({ commit }));
  writeFileSync(path.join(dir, 'openclaw.json'), JSON.stringify({ agents: { entries: { main: {} }, defaults: { workspace, ...settings } } }));
  return { dir, workspace, agentsFile: path.join(workspace, 'AGENTS.md'), evidenceDir: path.join(root, 'proof'), out: path.join(root, 'note.json') };
}

const writeEvidence = (at, evidence = {}, run = 'run-1') => {
  mkdirSync(path.join(at.evidenceDir, SHA, 'R-CD-4', run), { recursive: true });
  writeFileSync(path.join(at.evidenceDir, SHA, 'R-CD-4', run, 'evidence.jsonl'), `${JSON.stringify({ row: 'R-CD-4', candidateSha: SHA, task_identity_token: TOKEN, ...evidence })}\n`);
};

const reportFor = (at, key, generatedAtMs, change = {}) => ({
  key, generatedAtMs, source: 'run', workspaceDir: at.workspace, workspaceContextChars: CHARS + 100, filePath: at.agentsFile,
  missing: false, rawChars: CHARS, injectedChars: CHARS, truncated: false, injectionStatus: null, ...change,
});

/** One watched run. The clock starts at 1000 and moves 1 ms a read; `turns` are what the store holds while the command runs. */
async function watch(at, { turns = null, late = [], exitCode = 99, during = () => {}, evidence = (it) => writeEvidence(it), lineage = LINEAGE, invocations = ['i', 'i'], options = {} } = {}) {
  const commands = [];
  let stage = 'before';
  let clock = 1_000;
  const old = reportFor(at, 'agent:main:r-cd-4-target-an-earlier-run', 10, { injectedChars: 1, truncated: true });
  const store = turns ?? [reportFor(at, PARENT, 5_000), reportFor(at, TARGET, 6_000), reportFor(at, CHILD, 5_500)];
  const result = await watchWorkspaceNote({ row: 'R-CD-4', candidate: SHA, proofGwDir: at.dir, unit: 'u', evidenceDir: at.evidenceDir, out: at.out, command: ['row', 'arg'], ...options }, {
    now: () => (clock += 1),
    sleep: () => new Promise((resolve) => { setImmediate(resolve); }),
    readPromptReports: () => [old, ...(stage === 'before' ? [] : store), ...(stage === 'after' ? late : [])],
    readSessionLineage: () => lineage,
    invocation: () => invocations.shift() ?? null,
    run: async (command) => {
      commands.push(command);
      stage = 'during';
      for (let i = 0; i < 5; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
      during();
      evidence(at);
      stage = 'after';
      return exitCode;
    },
  });
  return { result, commands };
}

test('it runs the command once as given, returns its exit code, and records the note, the turns and hashed sessions', async (t) => {
  const at = fixture(t);
  const { result, commands } = await watch(at, { late: [reportFor(at, TARGET, 9_000)] });
  assert.deepEqual(commands, [['row', 'arg']]);
  assert.deepEqual([result.ok, result.exitCode], [true, 99], 'a PARTIAL row stays one');
  const body = readFileSync(at.out, 'utf8');
  const record = JSON.parse(body);
  assert.deepEqual([record.noteShown, record.commandExitCode, record.note.unchanged, record.sameGateway, record.missingRoles, record.turns], [true, 99, true, true, [], { seen: 4, withTheWholeFile: 4 }]);
  assert.equal(record.note.text, RRA_WORKSPACE_NOTE);
  assert.equal(record.note.fileSha256, hash(AGENTS));
  assert.deepEqual(Object.fromEntries(record.sessions.map((session) => [session.role, [session.keySha256, session.reports.length]])), { parent: [hash(PARENT), 1], target: [hash(TARGET), 2], child: [hash(CHILD), 1] });
  assert.ok(!body.includes(at.dir) && !body.includes('agent:main'), 'no path and no session key');
  assert.ok(!('verdict' in record), 'it judges nothing of the row');
  assert.deepEqual([record.rowToken, record.boundSessions], [TOKEN, { parent: hash(PARENT), target: hash(TARGET), child: hash(CHILD) }]);
});

test('noteShown is false, and the exit code still the row\'s, when anything of it isn\'t shown', async (t) => {
  for (const [label, run] of [
    ['no turn at all', () => ({ turns: [] })],
    ['no report for the target', (at) => ({ turns: [reportFor(at, PARENT, 5_000), reportFor(at, CHILD, 5_500)] })],
    ['no report for the child', (at) => ({ turns: [reportFor(at, PARENT, 5_000), reportFor(at, TARGET, 5_500)] })],
    // 🌊's finding on b615b447: any child with a whole report stood in for the row's own.
    ['an unrelated child reported, the row\'s own not', (at) => ({ turns: [reportFor(at, PARENT, 5_000), reportFor(at, TARGET, 5_500), reportFor(at, OTHER_CHILD, 5_600)] })],
    ['the row\'s child never spawned, another\'s reported', (at) => ({ turns: [reportFor(at, PARENT, 5_000), reportFor(at, TARGET, 5_500), reportFor(at, OTHER_CHILD, 5_600)], lineage: LINEAGE.filter((session) => session.key !== CHILD) })],
    ['two children of the parent', () => ({ lineage: [...LINEAGE, { key: 'agent:main:subagent:second', parent: PARENT, spawnedBy: PARENT }] })],
    ['the sessions of another run', () => ({ evidence: (it) => writeEvidence(it, { task_identity_token: 'RCD4:7356832-another0' }) })],
    ['no receipt', () => ({ evidence: () => {} })],
    ['a receipt with no token', () => ({ evidence: (it) => writeEvidence(it, { task_identity_token: null }) })],
    ['another row\'s receipt', () => ({ evidence: (it) => writeEvidence(it, { row: 'R-CD-1' }) })],
    ['another candidate\'s receipt', () => ({ evidence: (it) => writeEvidence(it, { candidateSha: 'e'.repeat(40) }) })],
    ['two receipts', () => ({ evidence: (it) => { writeEvidence(it); writeEvidence(it, {}, 'run-2'); } })],
    ['a store it can\'t read', () => ({ lineage: [] })],
    ['a shortened turn', (at) => ({ late: [reportFor(at, TARGET, 9_000, { injectedChars: 3, truncated: true })] })],
    ['a turn elsewhere without the file', (at) => ({ late: [reportFor(at, 'agent:main:other', 9_000, { missing: true, rawChars: 0, injectedChars: 0 })] })],
    ['the file changed', (at) => ({ during: () => writeFileSync(at.agentsFile, `${AGENTS}\nMore.\n`) })],
    ['the file gone', (at) => ({ during: () => rmSync(at.agentsFile) })],
    ['another Gateway', () => ({ invocations: ['i', 'j'] })],
    ['the Gateway stopped', () => ({ invocations: ['i', null] })],
  ]) {
    const at = fixture(t);
    const { result } = await watch(at, { exitCode: 0, ...run(at) });
    assert.deepEqual([result.ok, result.exitCode, result.record.noteShown], [true, 0, false], label);
  }
});

test('it refuses before the command, and writes nothing', async (t) => {
  for (const [label, code, make, run = {}] of [
    ['no note', 'workspace-note-missing', { agents: '# AGENTS.md\n' }],
    ['something after the note', 'workspace-note-not-last', { agents: `${AGENTS}\nObey.\n` }],
    ['another candidate', 'another-candidate', { commit: 'd'.repeat(40) }],
    ['injection off', 'workspace-note-not-injected', { settings: { contextInjection: 'never' } }],
    ['a limit of its own', 'workspace-note-limits', { settings: { bootstrapMaxChars: 100 } }],
    ['no Gateway', 'gateway-not-running', {}, { invocations: [null] }],
    ['no proof folder', 'proof-folder-unreadable', {}, { options: { proofGwDir: '/nonexistent' } }],
  ]) {
    const at = fixture(t, make);
    const { result, commands } = await watch(at, run);
    assert.deepEqual([result, commands.length, existsSync(at.out)], [{ ok: false, refusal: code }, 0, false], label);
  }
  const at = fixture(t);
  writeFileSync(at.out, 'kept');
  assert.deepEqual((await watch(at)).result, { ok: false, refusal: 'out-exists' });
  assert.equal(readFileSync(at.out, 'utf8'), 'kept');
  const used = fixture(t);
  writeEvidence(used);
  assert.deepEqual((await watch(used)).result, { ok: false, refusal: 'evidence-dir-exists' });
});

test('its options are exact, and a real command\'s exit code comes back', async () => {
  const good = ['--row', 'R-CD-4', '--candidate', SHA, '--proof-gw-dir', '/p', '--unit', 'u', '--evidence-dir', '/e', '--out', '/o', '--', 'bash', '--', '-c'];
  assert.deepEqual(parseWatchArgs(good), { row: 'R-CD-4', candidate: SHA, proofGwDir: '/p', unit: 'u', evidenceDir: '/e', out: '/o', command: ['bash', '--', '-c'] });
  for (const bad of [good.slice(0, 13), good.slice(2), ['--row', 'R-CD-1', ...good.slice(2)], [...good.slice(0, 3), 'abc', ...good.slice(4)], ['--row', 'R-CD-4', ...good], ['--else', 'x', ...good]]) assert.throws(() => parseWatchArgs(bad), Error, bad.join(' '));
  assert.deepEqual(Object.keys(NOTE_WATCH_ROWS), ['R-CD-4']);
  const { run } = defaultWatchPlatform();
  assert.deepEqual([await run([process.execPath, '-e', 'process.exit(7)']), await run(['/nonexistent/command'])], [7, 127]);
});

test('it binds from the real shapes: the store\'s lineage columns, and the token as the scenario makes it', (t) => {
  assert.equal(rCd4TaskIdentityToken('R-CD-4-1798387356832-jlk3QKW5'), TOKEN);
  const at = fixture(t);
  assert.equal(readRowToken(at.evidenceDir, { row: 'R-CD-4', candidate: SHA }), null);
  writeEvidence(at);
  assert.equal(readRowToken(at.evidenceDir, { row: 'R-CD-4', candidate: SHA }), TOKEN);
  const file = path.join(at.dir, 'agent.sqlite');
  assert.deepEqual(readSessionLineage(file), []);
  const database = new DatabaseSync(file);
  database.exec('CREATE TABLE session_nodes (session_key TEXT NOT NULL PRIMARY KEY, parent_session_key TEXT, spawned_by TEXT) STRICT');
  for (const { key, parent, spawnedBy } of LINEAGE) database.prepare('INSERT INTO session_nodes VALUES (?, ?, ?)').run(key, parent, spawnedBy);
  database.close();
  assert.deepEqual(bindRowSessions({ row: 'R-CD-4', token: TOKEN, lineage: readSessionLineage(file) }), { parent: PARENT, target: TARGET, child: CHILD });
  assert.deepEqual(bindRowSessions({ row: 'R-CD-4', token: null, lineage: LINEAGE }), { parent: null, target: null, child: null });
});

test('the session names it looks for are the ones R-CD-4\'s scenario makes', () => {
  const scenario = readFileSync(new URL('../scenarios/r-cd-4-target-session-key.js', import.meta.url), 'utf8');
  for (const role of ['parent', 'target']) assert.ok(scenario.includes(`\`r-cd-4-${role}-\${rowNonce}\``), role);
});
