// Wake journal join for R-CW-IDLE-WAKE and R-CW-1 (docs#638).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gradeWakeRow } from '../grade-idle-wake.mjs';

const run = promisify(execFile);
const proofs = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const grader = path.join(proofs, 'scripts/grade-idle-wake.mjs');
const writer = path.join(proofs, 'scripts/evidence-writer.mjs');
const runner = path.join(proofs, 'scripts/run-proofs.sh');
const fixtures = path.join(proofs, 'tests/fixtures/idle-wake');
const SESSION = 'agent:main:r-cw-idle-wake-fixture';

const passingObservation = {
  ok: true,
  receipts: { toolInvokeAccepted: true, electingRunEnded: true, electingRequestDrained: true, wakeRunDistinct: true, wakeRunSucceeded: true, wakeNonceReply: true, noFold: true, noAbort: true },
  failures: [],
};
const idleEvidence = (overrides = {}) => ({ row: 'R-CW-IDLE-WAKE', sessionKey: SESSION, observation_grade: passingObservation, journal_grade_required: true, ...overrides });
const journal = (name) => readFile(path.join(fixtures, name), 'utf8');

test('R-CW-IDLE-WAKE: observation + idle journal is PASS-candidate', async () => {
  const grade = gradeWakeRow({ row: 'R-CW-IDLE-WAKE', evidence: idleEvidence(), journalText: await journal('synthetic-idle-wake-pass.log') });
  assert.equal(grade.verdict, 'PASS-candidate', JSON.stringify(grade.failures));
});

test('R-CW-IDLE-WAKE: abort, fold or missing drain in the journal is FAIL-candidate', async () => {
  for (const [name, id] of [
    ['synthetic-idle-wake-abort.log', 'journal-embedded-agent-failed-before-reply'],
    ['synthetic-idle-wake-fold.log', 'journal-work-folded-active'],
    ['synthetic-idle-wake-no-drain.log', 'journal-no-idle-drain'],
  ]) {
    const grade = gradeWakeRow({ row: 'R-CW-IDLE-WAKE', evidence: idleEvidence(), journalText: await journal(name) });
    assert.equal(grade.verdict, 'FAIL-candidate', name);
    assert.ok(grade.failures.some((f) => f.id === id), `${name}: ${JSON.stringify(grade.failures)}`);
  }
});

test('R-CW-IDLE-WAKE: no journal, or no observation grade, is FAIL-candidate', async () => {
  assert.equal(gradeWakeRow({ row: 'R-CW-IDLE-WAKE', evidence: idleEvidence(), journalText: null }).verdict, 'FAIL-candidate');
  const noObs = gradeWakeRow({ row: 'R-CW-IDLE-WAKE', evidence: idleEvidence({ observation_grade: null }), journalText: await journal('synthetic-idle-wake-pass.log') });
  assert.equal(noObs.verdict, 'FAIL-candidate');
  assert.ok(noObs.failures.some((f) => f.id === 'observation-missing'));
  assert.equal(gradeWakeRow({ row: 'R-CW-IDLE-WAKE', evidence: null, journalText: await journal('synthetic-idle-wake-pass.log') }).verdict, 'FAIL-candidate');
});

test('R-CW-1: fold or abort lines FAIL; a clean or missing journal leaves the scenario verdict (null)', async () => {
  const evidence = { row: 'R-CW-1', sessionKey: SESSION };
  assert.equal(gradeWakeRow({ row: 'R-CW-1', evidence, journalText: await journal('synthetic-idle-wake-abort.log') }).verdict, 'FAIL-candidate');
  assert.equal(gradeWakeRow({ row: 'R-CW-1', evidence, journalText: await journal('synthetic-idle-wake-fold.log') }).verdict, 'FAIL-candidate');
  // A 5 s R-CW-1 wake has no idle drain to require.
  assert.equal(gradeWakeRow({ row: 'R-CW-1', evidence, journalText: await journal('synthetic-idle-wake-no-drain.log') }).verdict, null);
  assert.equal(gradeWakeRow({ row: 'R-CW-1', evidence, journalText: null }).verdict, null);
});

test('CLI writes a public-safe grade from private inputs', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'idle-wake-grade-'));
  try {
    const evidenceFile = path.join(dir, 'evidence.jsonl');
    await writeFile(evidenceFile, `${JSON.stringify(idleEvidence())}\n`);
    const out = path.join(dir, 'idle-wake-grade.json');
    const { stdout } = await run(process.execPath, [grader, '--row', 'R-CW-IDLE-WAKE', '--evidence', evidenceFile, '--journal', path.join(fixtures, 'synthetic-idle-wake-abort.log'), '--out', out]);
    assert.equal(JSON.parse(stdout).verdict, 'FAIL-candidate');
    const text = await readFile(out, 'utf8');
    assert.equal(text.includes(SESSION), false);
    assert.equal(text.includes('wake-run-fixture'), false);
    assert.equal(JSON.parse(text).verdict, 'FAIL-candidate');
    // No --journal: the journal half is missing, so the row fails.
    const { stdout: noJournal } = await run(process.execPath, [grader, '--row', 'R-CW-IDLE-WAKE', '--evidence', evidenceFile, '--out', out]);
    assert.deepEqual(JSON.parse(noJournal).failures, ['journal-unavailable']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('evidence-writer refuses R-CW-IDLE-WAKE: it cannot join the journal', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'idle-wake-writer-'));
  try {
    const input = path.join(dir, 'k6.txt');
    await writeFile(input, `--- R-CW-IDLE-WAKE EVIDENCE SUMMARY ---\n${JSON.stringify(idleEvidence({ redacted_events: [] }))}\n--- END EVIDENCE ---\n`);
    await assert.rejects(
      run(process.execPath, [writer, '--input', input, '--row', 'R-CW-IDLE-WAKE', '--seat', 'fixture-seat', '--sha', 'a'.repeat(40), '--seat-readiness', path.join(dir, 'missing.json')], { cwd: dir }),
      (error) => /graded only by run-proofs\.sh/.test(error.stderr),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('run-proofs.sh joins the journal after capture, before redaction and before the private files go', async () => {
  const source = await readFile(runner, 'utf8');
  const capture = source.indexOf('> "$RUN_DIR/gateway-journal-capture.json"');
  const join = source.indexOf('node "$WAKE_JOURNAL_GRADER" "${WAKE_GRADE_ARGS[@]}"');
  const sanitizer = source.indexOf('if ! node "$ARTIFACT_SANITIZER"');
  const privateRemoved = source.indexOf('rm -f "$PRIVATE_K6_LOG" "$PRIVATE_EVIDENCE_FILE" "$PRIVATE_GATEWAY_LOG"');
  const resultWritten = source.indexOf('> "$RUN_DIR/run-result.json"', join);
  assert.ok(capture > 0 && join > capture, 'grade after the journal capture');
  assert.ok(join < sanitizer, 'grade before redaction');
  assert.ok(join < privateRemoved, 'grade while the private inputs exist');
  assert.ok(resultWritten > join, 'the lowered verdict reaches run-result.json');
  assert.match(source, /WAKE_JOURNAL_GRADER="\$SCRIPT_DIR\/grade-idle-wake\.mjs"/);
  // Only a FAIL lowers; nothing here can raise a verdict.
  assert.match(source, /if \[\[ "\$WAKE_GRADE_VERDICT" == "FAIL-candidate" && "\$SUMMARY_VERDICT" != "FAIL-candidate" \]\]/);
});
