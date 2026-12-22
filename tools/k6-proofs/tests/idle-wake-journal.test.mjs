// R-CW-IDLE-WAKE predicates (docs#638): journal half, observation half, join.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  DUE_MARGIN_MS,
  gradeIdleWake,
  gradeIdleWakeJournal,
  gradeIdleWakeObservation,
  isFoldNoteFor,
  journalTimestampMs,
  parseJournalLine,
} from '../lib/idle-wake-journal.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => readFileSync(path.join(here, 'fixtures', 'idle-wake', name), 'utf8');
const SESSION = 'agent:main:r-cw-idle-wake-fixture';
const PUBLIC_SESSION = '<redacted-session-key>';
const ids = (grade) => grade.failures.map((f) => f.id);

// ---------------------------------------------------------------------------
// Journal half
// ---------------------------------------------------------------------------

test('parses short-iso-precise stamps and work markers', () => {
  const line = '2026-10-29T19:13:12.428766-07:00 proof-host node[1197767]: 2026-10-29T19:13:12.428-07:00 [continuation/work-dispatch] [continuation:work-hedge-fired] session=<redacted-session-key>';
  assert.equal(journalTimestampMs(line), Date.parse('2026-10-29T19:13:12.428-07:00'));
  const parsed = parseJournalLine(line);
  assert.equal(parsed.marker, 'work-hedge-fired');
  assert.equal(parsed.fields.session, PUBLIC_SESSION);
  // [continuation:trace] lines carry no work marker.
  assert.equal(parseJournalLine('2026-10-29T19:13:07.354303-07:00 h node[1]: x [continuation/signal] [continuation:trace] effective-signal: origin=tool-call kind=work session=s').marker, null);
});

test('positive: the live f15237ec idle path (public journal bytes) passes the journal half', () => {
  const grade = gradeIdleWakeJournal(fixture('f15237ec-idle-wake-pass.public.log'), { sessionKey: PUBLIC_SESSION });
  assert.equal(grade.ok, true, JSON.stringify(grade.failures));
  assert.deepEqual(grade.receipts, { parked: true, idleRetryFired: true, hedgeFired: true, workWake: true, noFold: true, noAbort: true });
  assert.ok(grade.timeline.idleRetryFiredAtMs < grade.timeline.hedgeFiredAtMs);
  assert.ok(grade.timeline.hedgeFiredAtMs <= grade.timeline.workWakeAtMs);
  assert.deepEqual(grade.forbidden, []);
});

test('positive: a synthetic 60 s idle wake passes and ignores another session\'s ordinary lines', () => {
  const grade = gradeIdleWakeJournal(fixture('synthetic-idle-wake-pass.log'), { sessionKey: SESSION });
  assert.equal(grade.ok, true, JSON.stringify(grade.failures));
  assert.equal(grade.timeline.hedgeFiredAtMs - grade.timeline.idleRetryFiredAtMs > 45_000, true);
});

test('the grade is public-safe: no raw line, session key or run id in it', () => {
  for (const name of ['synthetic-idle-wake-pass.log', 'synthetic-idle-wake-abort.log']) {
    const text = JSON.stringify(gradeIdleWakeJournal(fixture(name), { sessionKey: SESSION }));
    assert.equal(text.includes(SESSION), false);
    assert.equal(text.includes('wake-run-fixture'), false);
    assert.equal(text.includes('proof-host'), false);
  }
});

test('abort-negative: an aborted wake FAILs on the error line and work-reply-run-failed', () => {
  const grade = gradeIdleWakeJournal(fixture('synthetic-idle-wake-abort.log'), { sessionKey: SESSION });
  assert.equal(grade.ok, false);
  assert.equal(grade.receipts.noAbort, false);
  assert.ok(ids(grade).includes('journal-embedded-agent-failed-before-reply'));
  assert.ok(ids(grade).includes('journal-work-reply-run-failed'));
  // The idle path itself was fine; the abort alone fails it.
  assert.equal(grade.receipts.idleRetryFired && grade.receipts.workWake, true);
});

test('abort-negative: the error line FAILs even when it names no session (it never does)', () => {
  const text = `${fixture('synthetic-idle-wake-pass.log')}2026-12-22T09:01:01.402000-08:00 proof-host node[4242]: Embedded agent failed before reply: This operation was aborted\n`;
  const grade = gradeIdleWakeJournal(text, { sessionKey: SESSION });
  assert.deepEqual(ids(grade), ['journal-embedded-agent-failed-before-reply']);
});

test('abort-negative: a drive-skip in the session FAILs; one in another session does not', () => {
  const other = gradeIdleWakeJournal(fixture('synthetic-idle-wake-other-session-abort.log'), { sessionKey: SESSION });
  assert.equal(other.ok, true, JSON.stringify(other.failures));
  const mine = gradeIdleWakeJournal(
    fixture('synthetic-idle-wake-other-session-abort.log').replaceAll('agent:main:unrelated-fixture', SESSION),
    { sessionKey: SESSION },
  );
  assert.deepEqual(ids(mine), ['journal-work-drive-skipped']);
});

test('fold-negative: work-folded-active FAILs, in any session', () => {
  const grade = gradeIdleWakeJournal(fixture('synthetic-idle-wake-fold.log'), { sessionKey: SESSION });
  assert.equal(grade.ok, false);
  assert.equal(grade.receipts.noFold, false);
  assert.ok(ids(grade).includes('journal-work-folded-active'));
  // Fold in an unrelated session on the proof gateway still fails the window.
  const elsewhere = gradeIdleWakeJournal(
    `${fixture('synthetic-idle-wake-pass.log')}2026-12-22T09:01:01.103000-08:00 proof-host node[4242]: 2026-12-22T09:01:01.103-08:00 [continuation/work-dispatch] [continuation:work-folded-active] flowId=none session=agent:main:unrelated-fixture hop=1 overdueMs=3 folded into active turn\n`,
    { sessionKey: SESSION },
  );
  assert.deepEqual(ids(elsewhere), ['journal-work-folded-active']);
});

test('missing-drain-negative: no idle retry before the timer FAILs', () => {
  const none = gradeIdleWakeJournal(fixture('synthetic-idle-wake-no-drain.log'), { sessionKey: SESSION });
  assert.deepEqual(ids(none), ['journal-no-idle-drain']);
  assert.equal(none.receipts.idleRetryFired, false);
  const late = gradeIdleWakeJournal(fixture('synthetic-idle-wake-late-drain.log'), { sessionKey: SESSION });
  assert.equal(late.ok, false);
  assert.deepEqual(ids(late), ['journal-no-idle-drain']);
  assert.match(late.failures[0].reason, /precedes the idle retry/);
});

test('an empty journal, a wrong session or no session key FAILs', () => {
  assert.ok(ids(gradeIdleWakeJournal('', { sessionKey: SESSION })).includes('journal-empty'));
  assert.ok(ids(gradeIdleWakeJournal(fixture('synthetic-idle-wake-pass.log'), {})).includes('journal-session-unscoped'));
  assert.deepEqual(ids(gradeIdleWakeJournal(fixture('synthetic-idle-wake-pass.log'), { sessionKey: 'agent:main:other' })), ['journal-not-parked']);
});

// ---------------------------------------------------------------------------
// Observation half
// ---------------------------------------------------------------------------

const T0 = 1_797_958_800_000;
function observation(overrides = {}) {
  const base = {
    delaySeconds: 60,
    acceptedRunId: 'electing-run',
    acceptedAtMs: T0,
    sendResponseOk: true,
    electingEnd: { runId: 'electing-run', atMs: T0 + 4_000, event: { runId: 'electing-run', stream: 'lifecycle', data: { phase: 'end', aborted: false, yielded: true } } },
    electorClosedAtMs: T0 + 4_100,
    electorFramesAfterClose: 0,
    wakeStart: { runId: 'wake-run', atMs: T0 + 61_200 },
    wakeEnd: { runId: 'wake-run', atMs: T0 + 66_000, event: { runId: 'wake-run', stream: 'lifecycle', data: { phase: 'end', aborted: false, stopReason: 'stop' } } },
    chain: { complete: true, reason: null, doneRunId: 'wake-run' },
    foldNoteSeen: false,
  };
  return { ...base, ...overrides };
}

test('positive observation: ended, drained, distinct run, clean end, nonce reply', () => {
  const grade = gradeIdleWakeObservation(observation());
  assert.equal(grade.ok, true, JSON.stringify(grade.failures));
  assert.deepEqual(grade.receipts, {
    toolInvokeAccepted: true,
    electingRunEnded: true,
    electingRequestDrained: true,
    wakeRunDistinct: true,
    wakeRunSucceeded: true,
    wakeNonceReply: true,
    noFold: true,
    noAbort: true,
  });
  assert.equal(grade.dueLowerBoundMs, T0 + 60_000);
});

test('same-run-negative: a wake inside the electing run FAILs', () => {
  const grade = gradeIdleWakeObservation(observation({
    wakeStart: { runId: 'electing-run', atMs: T0 + 61_200 },
    wakeEnd: { runId: 'electing-run', atMs: T0 + 66_000, event: { runId: 'electing-run', stream: 'lifecycle', data: { phase: 'end', aborted: false } } },
    chain: { complete: true, reason: null, doneRunId: 'electing-run' },
  }));
  assert.equal(grade.ok, false);
  assert.ok(ids(grade).includes('wake-same-run'));
  assert.equal(grade.receipts.wakeRunDistinct, false);
  assert.equal(grade.receipts.wakeNonceReply, false);
});

test('same-run-negative: the nonce reply from another run than the wake FAILs', () => {
  const grade = gradeIdleWakeObservation(observation({ chain: { complete: true, reason: null, doneRunId: 'electing-run' } }));
  assert.deepEqual(ids(grade), ['wake-reply-other-run']);
});

test('abort-negative: an aborted wake run end FAILs and clears noAbort', () => {
  const grade = gradeIdleWakeObservation(observation({
    wakeEnd: { runId: 'wake-run', atMs: T0 + 61_300, event: { runId: 'wake-run', stream: 'lifecycle', data: { phase: 'end', aborted: true } } },
    chain: { complete: false, reason: 'CW-IDLE-WOKE is not in the final wake turn' },
  }));
  assert.equal(grade.receipts.noAbort, false);
  assert.ok(ids(grade).includes('wake-run-not-succeeded'));
  assert.ok(ids(grade).includes('wake-chain-incomplete'));
});

test('fold-negative: a fold note in the transcript FAILs', () => {
  const grade = gradeIdleWakeObservation(observation({ foldNoteSeen: true, chain: { complete: false, reason: 'hop 1: no nonce-bound [continuation:wake] turn follows the scheduled turn' } }));
  assert.equal(grade.receipts.noFold, false);
  assert.ok(ids(grade).includes('fold-note-in-transcript'));
  assert.equal(isFoldNoteFor({ role: 'user', content: [{ type: 'text', text: '[system:continuation-note] k6-proof-R-CW-IDLE-WAKE-n1' }] }, 'n1'), true);
  assert.equal(isFoldNoteFor({ role: 'user', content: '[continuation:wake] n1' }, 'n1'), false);
});

test('missing-drain-negative: an elector held open through the fire FAILs', () => {
  const open = gradeIdleWakeObservation(observation({ electorClosedAtMs: null }));
  assert.ok(ids(open).includes('elector-not-closed'));
  assert.equal(open.receipts.electingRequestDrained, false);
  const late = gradeIdleWakeObservation(observation({ electorClosedAtMs: T0 + 60_000 - DUE_MARGIN_MS }));
  assert.ok(ids(late).includes('elector-closed-late'));
  const reused = gradeIdleWakeObservation(observation({ electorFramesAfterClose: 1 }));
  assert.deepEqual(ids(reused), ['elector-reused']);
});

test('missing-drain-negative: an electing end at or after the margin, or missing, FAILs', () => {
  const late = gradeIdleWakeObservation(observation({
    electingEnd: { runId: 'electing-run', atMs: T0 + 56_000, event: { runId: 'electing-run', stream: 'lifecycle', data: { phase: 'end', aborted: false } } },
    electorClosedAtMs: T0 + 56_100,
  }));
  assert.ok(ids(late).includes('electing-end-late'));
  const missing = gradeIdleWakeObservation(observation({ electingEnd: null }));
  assert.ok(ids(missing).includes('electing-end-missing'));
  const otherRun = gradeIdleWakeObservation(observation({ electingEnd: { runId: 'someone-else', atMs: T0 + 4_000, event: {} } }));
  assert.ok(ids(otherRun).includes('electing-end-missing'));
});

test('a short delay, an early wake or a wake while the elector is open FAILs', () => {
  assert.ok(ids(gradeIdleWakeObservation(observation({ delaySeconds: 5 }))).includes('delay-too-short'));
  assert.ok(ids(gradeIdleWakeObservation(observation({ wakeStart: { runId: 'wake-run', atMs: T0 + 59_000 } }))).includes('wake-early'));
  assert.ok(ids(gradeIdleWakeObservation(observation({ sendResponseOk: false }))).includes('send-not-accepted'));
});

// ---------------------------------------------------------------------------
// Join
// ---------------------------------------------------------------------------

test('join: PASS-candidate only when both halves pass', () => {
  const pass = gradeIdleWake({
    observation: gradeIdleWakeObservation(observation()),
    journal: gradeIdleWakeJournal(fixture('synthetic-idle-wake-pass.log'), { sessionKey: SESSION }),
  });
  assert.equal(pass.verdict, 'PASS-candidate');
  assert.equal(pass.receipts.idleRetryFired, true);
  assert.equal(pass.receipts.noFold && pass.receipts.noAbort, true);
});

test('join: any failing predicate is FAIL-candidate, never PARTIAL', () => {
  const cases = [
    { observation: gradeIdleWakeObservation(observation()), journal: gradeIdleWakeJournal(fixture('synthetic-idle-wake-abort.log'), { sessionKey: SESSION }) },
    { observation: gradeIdleWakeObservation(observation()), journal: gradeIdleWakeJournal(fixture('synthetic-idle-wake-fold.log'), { sessionKey: SESSION }) },
    { observation: gradeIdleWakeObservation(observation()), journal: gradeIdleWakeJournal(fixture('synthetic-idle-wake-no-drain.log'), { sessionKey: SESSION }) },
    { observation: gradeIdleWakeObservation(observation({ wakeStart: { runId: 'electing-run', atMs: T0 + 61_200 } })), journal: gradeIdleWakeJournal(fixture('synthetic-idle-wake-pass.log'), { sessionKey: SESSION }) },
    { observation: gradeIdleWakeObservation(observation()), journal: null },
  ];
  for (const input of cases) {
    const grade = gradeIdleWake(input);
    assert.equal(grade.verdict, 'FAIL-candidate');
    assert.ok(grade.failures.length > 0);
  }
  assert.deepEqual(gradeIdleWake({ observation: gradeIdleWakeObservation(observation()), journal: null }).failures.map((f) => f.id), ['journal-unavailable']);
});
