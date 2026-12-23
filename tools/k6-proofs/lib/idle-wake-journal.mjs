// R-CW-IDLE-WAKE predicates: an idle continue_work wake that fires after the
// electing request is gone (docs#638, openclaw-bootstrap#1974).
//
// Why a separate row. R-CW-1 binds its wake by transcript turn order, keeps
// the electing socket open through the fire and never reads the journal, so a
// wake that aborts because its inherited async scope ended, or one folded into
// an active turn, grades PARTIAL there, never FAIL. Log lines alone cannot
// prove success either: every in-turn election logs "parked", "work-wake" is
// written before the turn runs, a successful wake writes no line, and a fold
// also ends with its record "succeeded" (survey §4).
//
// So this row needs two halves, and this module owns both:
//
// 1. gradeIdleWakeObservation(): what the harness itself observed over the
//    gateway WebSocket, from an observer socket subscribed before the
//    election:
//      - the electing run's lifecycle end, for the sessions.send runId,
//        before the earliest possible dueAt (minus a margin);
//      - the electing request drained: its sessions.send response came back
//        and the elector's own socket was closed after that end and before
//        dueAt, so no request or connection the election started is held open
//        through the fire;
//      - a lifecycle start for a DIFFERENT run id in the session, at or after
//        dueAt and after the elector closed;
//      - that run's lifecycle end without abort, error or yield;
//      - the nonce marker (CW-IDLE-WOKE) in assistant text of that same run,
//        through the transcript chain (continue-work-chain.mjs).
//
// 2. gradeIdleWakeJournal(): what the gateway journal for the run window
//    says, read from journalctl after the fire (run-proofs.sh):
//      - for the session, in journal order: work-parked-on-turn-end, then
//        work-idle-retry-fired trigger=reply-run-ended (the reply run drained
//        before the wake was due), then work-hedge-fired, then work-wake;
//      - anywhere in the window: no work-folded-active, no
//        "Embedded agent failed before reply", no work-reply-run-failed;
//      - for the session: no other fold, drive-skip, cancel or error line.
//
// gradeIdleWake() joins both. Anything short of every predicate is FAIL, never
// PARTIAL: a row built to catch an aborted or folded wake must not let one
// through as "incomplete".
//
// Log formats are the product's at openclaw e8a8cb11 (survey §4):
//   src/auto-reply/continuation/work-dispatch.ts:178,182,373,397,729
//   src/auto-reply/continuation/work-dispatch-execution.ts:355,530,570,588
//   src/auto-reply/reply/agent-runner-error-handler.ts:444,452
// as captured by `journalctl --output=short-iso-precise`.
//
// Outputs are public-safe: counts, booleans, millisecond timestamps and
// predicate ids. No raw line, session key or run id is returned.
//
// k6 and Node compatible: no k6 or Node imports.

import { gatewayLifecycleSucceeded } from './gateway-lifecycle.js';

export const IDLE_WAKE_ROW = 'R-CW-IDLE-WAKE';
export const IDLE_WAKE_SCHEDULED_MARKER = 'CW-IDLE-SCHEDULED';
export const IDLE_WAKE_DONE_MARKER = 'CW-IDLE-WOKE';
export const IDLE_WAKE_GRADE_SCHEMA = 'openclaw.k6.idle-wake-grade.v1';
/** The wake must be due long after the electing turn can finish (docs#638). */
export const MIN_IDLE_WAKE_DELAY_SECONDS = 45;
/** The electing end and the elector close must both land this long before dueAt. */
export const DUE_MARGIN_MS = 5000;

/**
 * Lines that FAIL the row wherever they appear in the window. The
 * "Embedded agent failed before reply" line names no session
 * (agent-runner-error-handler.ts:444,452), so none of these is scoped; the
 * row runs on an isolated proof gateway, where any of them is this row's.
 */
export const WINDOW_FORBIDDEN = Object.freeze([
  Object.freeze({ id: 'work-folded-active', kind: 'fold', test: (e) => e.marker === 'work-folded-active' }),
  Object.freeze({ id: 'embedded-agent-failed-before-reply', kind: 'abort', test: (e) => e.raw.includes('Embedded agent failed before reply') }),
  Object.freeze({ id: 'work-reply-run-failed', kind: 'abort', test: (e) => e.marker === 'work-reply-run-failed' }),
]);

/** Lines that FAIL the row when they name the row's session. */
export const SESSION_FORBIDDEN = Object.freeze([
  Object.freeze({ id: 'work-superseded', kind: 'fold', test: (e) => e.marker === 'work-superseded' }),
  Object.freeze({ id: 'work-fold-note-undelivered', kind: 'fold', test: (e) => e.marker === 'work-fold-note-undelivered' }),
  Object.freeze({ id: 'work-drive-skipped', kind: 'abort', test: (e) => e.marker === 'work-drive-skipped' }),
  Object.freeze({ id: 'work-drive-cancelled', kind: 'abort', test: (e) => e.marker === 'work-drive-cancelled' }),
  Object.freeze({ id: 'work-drive-error', kind: 'abort', test: (e) => typeof e.marker === 'string' && e.marker.startsWith('work-drive-error') }),
  Object.freeze({ id: 'work-hedge-error', kind: 'abort', test: (e) => e.marker === 'work-hedge-error' }),
  Object.freeze({ id: 'work-idle-retry-error', kind: 'abort', test: (e) => e.marker === 'work-idle-retry-error' }),
]);

const ISO_PREFIX = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})(?=\s)/;
const WORK_MARKER = /\[continuation:(work-[a-z0-9-]+)\]/;
const FIELD = /(?:^|\s)([A-Za-z][A-Za-z0-9]*)=(\S+)/g;

/** Milliseconds for a journal short-iso-precise stamp (microseconds truncated), or null. */
export function journalTimestampMs(line) {
  const m = ISO_PREFIX.exec(String(line || ''));
  if (!m) return null;
  const fraction = (m[2] || '').padEnd(3, '0').slice(0, 3);
  const zone = m[3] === 'Z' ? 'Z' : m[3].includes(':') ? m[3] : `${m[3].slice(0, 3)}:${m[3].slice(3)}`;
  const ms = Date.parse(`${m[1]}.${fraction}${zone}`);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * One journal line: { index, atMs, marker, fields, raw }. `marker` is the
 * continuation work marker without its brackets ("work-hedge-fired"), or null.
 * `fields` holds the key=value tokens after the marker.
 */
export function parseJournalLine(line, index = 0) {
  const raw = String(line ?? '');
  const markerMatch = WORK_MARKER.exec(raw);
  const fields = {};
  if (markerMatch) {
    const tail = raw.slice(markerMatch.index + markerMatch[0].length);
    for (const f of tail.matchAll(FIELD)) if (!(f[1] in fields)) fields[f[1]] = f[2];
  }
  return { index, atMs: journalTimestampMs(raw), marker: markerMatch ? markerMatch[1] : null, fields, raw };
}

export function parseJournal(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line, index) => parseJournalLine(line, index));
}

/** A real number, not null or a string that Number() would coerce. */
function isTime(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function firstAfter(entries, from, predicate) {
  return entries.find((e) => e.index > from && predicate(e)) || null;
}

/**
 * Grade the journal half. `sessionKey` is the exact value the product writes
 * after `session=` (the disposable session key, or the public placeholder when
 * replaying a redacted public journal).
 */
export function gradeIdleWakeJournal(text, { sessionKey } = {}) {
  const failures = [];
  const fail = (id, reason) => failures.push({ id, reason });
  const entries = parseJournal(text);
  const result = {
    lines: entries.length,
    sessionLines: 0,
    receipts: { parked: false, idleRetryFired: false, hedgeFired: false, workWake: false, noFold: true, noAbort: true },
    timeline: { parkedAtMs: null, idleRetryFiredAtMs: null, hedgeFiredAtMs: null, workWakeAtMs: null },
    forbidden: [],
  };
  if (entries.length === 0) {
    fail('journal-empty', 'no journal lines were captured for the run window');
  }
  if (typeof sessionKey !== 'string' || sessionKey.length === 0) {
    fail('journal-session-unscoped', 'no session key to scope the journal to');
  }
  const mine = entries.filter((e) => e.marker && e.fields.session === sessionKey);
  result.sessionLines = mine.length;

  const parked = mine.find((e) => e.marker === 'work-parked-on-turn-end') || null;
  const idle = parked ? firstAfter(mine, parked.index, (e) => e.marker === 'work-idle-retry-fired' && e.fields.trigger === 'reply-run-ended') : null;
  const fired = idle ? firstAfter(mine, idle.index, (e) => e.marker === 'work-hedge-fired') : null;
  const wake = fired ? firstAfter(mine, fired.index, (e) => e.marker === 'work-wake') : null;
  result.receipts.parked = Boolean(parked);
  result.receipts.idleRetryFired = Boolean(idle);
  result.receipts.hedgeFired = Boolean(fired);
  result.receipts.workWake = Boolean(wake);
  result.timeline = {
    parkedAtMs: parked?.atMs ?? null,
    idleRetryFiredAtMs: idle?.atMs ?? null,
    hedgeFiredAtMs: fired?.atMs ?? null,
    workWakeAtMs: wake?.atMs ?? null,
  };
  if (!parked) fail('journal-not-parked', 'no work-parked-on-turn-end for the session');
  else if (!idle) {
    // The drain witness: the idle retry fires only once the electing reply run
    // has ended. Without it before the timer, the wake was not an idle wake.
    const late = mine.find((e) => e.marker === 'work-idle-retry-fired' && e.fields.trigger === 'reply-run-ended');
    fail('journal-no-idle-drain', late
      ? 'work-idle-retry-fired trigger=reply-run-ended is not after the park'
      : 'no work-idle-retry-fired trigger=reply-run-ended for the session: the electing reply run never drained');
  } else if (!fired) {
    const early = mine.find((e) => e.marker === 'work-hedge-fired' && e.index < idle.index);
    fail('journal-no-idle-drain', early
      ? 'work-hedge-fired precedes the idle retry: the timer fired before the electing reply run drained'
      : 'no work-hedge-fired after the idle retry');
  } else if (!wake) fail('journal-no-wake', 'no work-wake after work-hedge-fired');

  const counts = new Map();
  const note = (rule) => {
    const prior = counts.get(rule.id) || { id: rule.id, kind: rule.kind, count: 0 };
    prior.count += 1;
    counts.set(rule.id, prior);
  };
  for (const e of entries) for (const rule of WINDOW_FORBIDDEN) if (rule.test(e)) note(rule);
  for (const e of mine) for (const rule of SESSION_FORBIDDEN) if (rule.test(e)) note(rule);
  result.forbidden = [...counts.values()];
  for (const hit of result.forbidden) {
    if (hit.kind === 'fold') result.receipts.noFold = false;
    if (hit.kind === 'abort') result.receipts.noAbort = false;
    fail(`journal-${hit.id}`, `${hit.id} appears ${hit.count} time(s) in the window`);
  }
  return { ...result, ok: failures.length === 0, failures };
}

/**
 * Grade the observation half. All times are the harness's own Date.now() on
 * one host. dueAt is bounded below by acceptance + delay: the tool call comes
 * after the sessions.send acceptance, so the real dueAt is never earlier.
 *
 * obs = {
 *   delaySeconds, acceptedRunId, acceptedAtMs, sendResponseOk,
 *   electingEnd: { runId, atMs, event },        // lifecycle end envelope
 *   electorClosedAtMs,                          // elector socket close event
 *   electorFramesAfterClose,                    // frames the elector sent after it closed (must be 0)
 *   wakeStart: { runId, atMs },                 // first distinct-run lifecycle start in the session
 *   wakeEnd: { runId, atMs, event },            // that run's lifecycle end envelope
 *   chain: { complete, reason, doneRunId },     // continueWorkChain over chat.history + the done row's run
 *   foldNoteSeen,                               // a [system:continuation-note] row carrying the nonce
 * }
 */
export function gradeIdleWakeObservation(obs = {}) {
  const failures = [];
  const fail = (id, reason) => failures.push({ id, reason });
  const delay = isTime(obs.delaySeconds) ? obs.delaySeconds : NaN;
  const acceptedAt = isTime(obs.acceptedAtMs) ? obs.acceptedAtMs : NaN;
  const dueLowerBoundMs = Number.isFinite(delay) && Number.isFinite(acceptedAt) ? acceptedAt + delay * 1000 : null;
  const deadline = dueLowerBoundMs === null ? null : dueLowerBoundMs - DUE_MARGIN_MS;
  const receipts = {
    toolInvokeAccepted: false,
    electingRunEnded: false,
    electingRequestDrained: false,
    wakeRunDistinct: false,
    wakeRunSucceeded: false,
    wakeNonceReply: false,
    noFold: obs.foldNoteSeen !== true,
    noAbort: true,
  };

  if (!Number.isFinite(delay) || delay < MIN_IDLE_WAKE_DELAY_SECONDS) {
    fail('delay-too-short', `delaySeconds must be at least ${MIN_IDLE_WAKE_DELAY_SECONDS}`);
  }
  const accepted = typeof obs.acceptedRunId === 'string' && obs.acceptedRunId.length > 0 && obs.sendResponseOk === true && Number.isFinite(acceptedAt);
  receipts.toolInvokeAccepted = accepted;
  if (!accepted) fail('send-not-accepted', 'sessions.send did not return a run id');

  const end = obs.electingEnd || {};
  const endData = end.event?.data || {};
  if (!accepted || end.runId !== obs.acceptedRunId || !isTime(end.atMs)) {
    fail('electing-end-missing', 'no lifecycle end for the electing run');
  } else if (endData.aborted === true || endData.error !== undefined) {
    receipts.noAbort = false;
    fail('electing-run-aborted', 'the electing run ended aborted or with an error');
  } else if (deadline === null || end.atMs >= deadline) {
    fail('electing-end-late', 'the electing run did not end before dueAt minus the margin');
  } else {
    // A continue_work turn may end yielded; that is the paused electing run, not a failure.
    receipts.electingRunEnded = true;
  }

  const closedAt = isTime(obs.electorClosedAtMs) ? obs.electorClosedAtMs : NaN;
  if (!Number.isFinite(closedAt)) {
    fail('elector-not-closed', 'the elector socket was never closed: the electing request could be held open through the fire');
  } else if (receipts.electingRunEnded && closedAt < end.atMs) {
    fail('elector-closed-early', 'the elector closed before the electing run ended');
  } else if (deadline === null || closedAt >= deadline) {
    fail('elector-closed-late', 'the elector socket was still open within the margin of dueAt');
  } else if (Number(obs.electorFramesAfterClose || 0) !== 0) {
    fail('elector-reused', 'the elector sent frames after it was closed');
  } else if (receipts.electingRunEnded) {
    receipts.electingRequestDrained = true;
  }

  const start = obs.wakeStart || {};
  if (typeof start.runId !== 'string' || !start.runId || !isTime(start.atMs)) {
    fail('wake-start-missing', 'no lifecycle start for a wake run in the session');
  } else if (start.runId === obs.acceptedRunId) {
    fail('wake-same-run', 'the wake ran in the electing run, not a different run');
  } else if (dueLowerBoundMs === null || start.atMs < dueLowerBoundMs) {
    fail('wake-early', 'the wake run started before dueAt could have passed');
  } else if (!Number.isFinite(closedAt) || start.atMs < closedAt) {
    fail('wake-before-elector-closed', 'the wake run started while the elector was still open');
  } else {
    receipts.wakeRunDistinct = true;
  }

  const wakeEnd = obs.wakeEnd || {};
  if (receipts.wakeRunDistinct) {
    if (wakeEnd.runId !== start.runId || !wakeEnd.event) {
      fail('wake-end-missing', 'no lifecycle end for the wake run');
    } else if (!gatewayLifecycleSucceeded(wakeEnd.event)) {
      if (wakeEnd.event?.data?.aborted === true || wakeEnd.event?.data?.error !== undefined) receipts.noAbort = false;
      fail('wake-run-not-succeeded', 'the wake run ended aborted, with an error, yielded or with a failure status');
    } else {
      receipts.wakeRunSucceeded = true;
    }
  }

  const chain = obs.chain || {};
  if (chain.complete !== true) {
    fail('wake-chain-incomplete', `transcript chain incomplete: ${chain.reason || 'not read'}`);
  } else if (!receipts.wakeRunDistinct || chain.doneRunId !== start.runId) {
    fail('wake-reply-other-run', `${IDLE_WAKE_DONE_MARKER} is not in the wake run's own assistant text`);
  } else {
    receipts.wakeNonceReply = true;
  }
  if (obs.foldNoteSeen === true) fail('fold-note-in-transcript', 'a [system:continuation-note] carrying the nonce: the wake was folded');

  return {
    ok: failures.length === 0,
    receipts,
    dueLowerBoundMs,
    marginMs: DUE_MARGIN_MS,
    failures,
  };
}

/**
 * Join both halves into the row grade. `journal` is gradeIdleWakeJournal's
 * result, or null when no journal was captured: a missing journal is a
 * missing PASS predicate, so it FAILs too.
 */
export function gradeIdleWake({ observation, journal }) {
  const failures = [...(observation?.failures || [])];
  if (!journal) failures.push({ id: 'journal-unavailable', reason: 'no gateway journal was captured for the window' });
  else failures.push(...journal.failures);
  const receipts = {
    ...(observation?.receipts || {}),
    idleRetryFired: Boolean(journal?.receipts?.idleRetryFired && journal?.receipts?.hedgeFired),
    noFold: Boolean(observation?.receipts?.noFold && journal?.receipts?.noFold),
    noAbort: Boolean(observation?.receipts?.noAbort && journal?.receipts?.noAbort),
  };
  const ok = failures.length === 0;
  return {
    schema: IDLE_WAKE_GRADE_SCHEMA,
    row: IDLE_WAKE_ROW,
    verdict: ok ? 'PASS-candidate' : 'FAIL-candidate',
    receipts,
    journal: journal ? { lines: journal.lines, sessionLines: journal.sessionLines, timeline: journal.timeline, forbidden: journal.forbidden } : null,
    failures,
  };
}

/** Does a transcript row carry a fold note for this nonce? (fold = no [continuation:wake] row). */
export function isFoldNoteFor(message, nonce) {
  if (!nonce) return false;
  const content = message?.content;
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.filter((p) => p && typeof p.text === 'string').map((p) => p.text).join('\n')
      : '';
  return text.includes('[system:continuation-note]') && text.includes(nonce);
}
