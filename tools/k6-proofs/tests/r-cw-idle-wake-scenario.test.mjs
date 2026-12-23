// R-CW-IDLE-WAKE scenario end to end in Node (docs#638): the real scenario,
// manifest and libraries against a scripted gateway in virtual time
// (helpers/k6-event-loop-runtime.mjs). The script models the product's
// observable surface only: lifecycle envelopes on the subscribed socket and
// chat.history rows; every value is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractEvidence } from '../scripts/extract-k6-evidence.mjs';
import { sanitizeEvidenceRecords } from '../scripts/sanitize-k6-artifacts.mjs';
import { runK6EventLoopScenario } from './helpers/k6-event-loop-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scenarioPath = path.join(root, 'scenarios', 'r-cw-idle-wake.js');
const manifestPath = path.join(root, 'manifests', 'r-cw-idle-wake.json');

const user = (text) => ({ role: 'user', content: [{ type: 'text', text }] });
const say = (text, runId) => ({ role: 'assistant', content: [{ type: 'text', text }], __openclaw: { runId } });
const call = (id, reason, runId) => ({ role: 'assistant', content: [{ type: 'toolCall', id, name: 'continue_work', arguments: { reason, delaySeconds: 60 } }], __openclaw: { runId } });
const result = (id) => ({ role: 'toolResult', toolCallId: id, toolName: 'continue_work', content: [{ type: 'text', text: JSON.stringify({ status: 'scheduled' }) }] });
const lifecycle = (runId, sessionKey, data) => ({ type: 'event', event: 'agent', payload: { runId, sessionKey, stream: 'lifecycle', data } });

/**
 * A scripted gateway. Options bend one behaviour at a time:
 *   electingEndMs: when the electing run ends after sessions.send
 *   wakeRunId: the run the wake starts in ('electing' reuses the electing run)
 *   wakeAborted: the wake run ends aborted and answers nothing
 *   fold: no wake run; a continuation note lands in the transcript
 *   replyRunId: the run id stamped on the CW-IDLE-WOKE row
 *   noEnd: the electing run never ends
 */
function idleWakeGateway(opts = {}) {
  const transcript = [];
  const subscribers = new Set();
  let sessionKey = null;
  const electingRun = 'electing-run-1';
  const fanout = (ctx, afterMs, message) => { for (const s of subscribers) ctx.emit(afterMs, message, s); };
  return {
    transcript,
    gateway(frame, ctx) {
      if (frame?.type !== 'req') return [];
      const ok = (payload) => [{ type: 'res', id: frame.id, ok: true, payload }];
      switch (frame.method) {
        case 'connect':
          return ok({ type: 'hello-ok' });
        case 'sessions.create':
          sessionKey = `agent:main:${frame.params.key}`;
          return ok({ key: sessionKey });
        case 'sessions.messages.subscribe':
          subscribers.add(ctx.socket);
          return ok({ subscribed: true });
        case 'sessions.send': {
          const nonce = /CW-IDLE-WOKE (\S+)\./.exec(frame.params.message)[1];
          const reason = `k6-proof-R-CW-IDLE-WAKE-${nonce}`;
          transcript.push(user(frame.params.message), call('c1', reason, electingRun), result('c1'), say(`CW-IDLE-SCHEDULED ${nonce}`, electingRun));
          fanout(ctx, 50, lifecycle(electingRun, sessionKey, { phase: 'start' }));
          if (!opts.noEnd) fanout(ctx, opts.electingEndMs ?? 3000, lifecycle(electingRun, sessionKey, { phase: 'end', aborted: false, yielded: true }));
          const dueMs = 60_000 + 400;
          if (opts.fold) {
            transcript.push(user(`[system:continuation-note] folded: ${reason}`));
            return ok({ runId: electingRun });
          }
          const wakeRun = opts.wakeRunId === 'electing' ? electingRun : opts.wakeRunId || 'wake-run-2';
          fanout(ctx, dueMs, lifecycle(wakeRun, sessionKey, { phase: 'start' }));
          setTranscriptLater(transcript, nonce, reason, wakeRun, opts);
          fanout(ctx, dueMs + 4000, lifecycle(wakeRun, sessionKey, opts.wakeAborted ? { phase: 'end', aborted: true } : { phase: 'end', aborted: false, stopReason: 'stop' }));
          return ok({ runId: electingRun, traceId: null });
        }
        case 'chat.history':
          return ok({ messages: transcript.slice() });
        default:
          return [{ type: 'res', id: frame.id, ok: false, error: { code: 'INVALID_REQUEST', message: frame.method } }];
      }
    },
  };
}

function setTranscriptLater(transcript, nonce, reason, wakeRun, opts) {
  // Rows are visible to history reads after the wake ends (history is read only then).
  transcript.push(user(`[continuation:wake] Turn 1/200. Prior reason: ${JSON.stringify(reason)}`));
  if (!opts.wakeAborted) transcript.push(say(`CW-IDLE-WOKE ${nonce}`, opts.replyRunId || wakeRun));
}

async function fire(opts) {
  const { gateway } = idleWakeGateway(opts);
  const run = await runK6EventLoopScenario({
    scenarioPath,
    gateway,
    env: {
      OPENCLAW_ROW_MANIFEST: manifestPath,
      OPENCLAW_GATEWAY_TOKEN: 'idle-wake-fixture-token',
      OPENCLAW_GATEWAY_WS: 'ws://127.0.0.1:1',
      OPENCLAW_CANDIDATE_SHA: 'a'.repeat(40),
      OPENCLAW_SEAT_NAME: 'fixture-seat',
    },
  });
  const records = extractEvidence(run.log);
  assert.equal(records.length, 1, run.log);
  const verdict = /\[R-CW-IDLE-WAKE\] VERDICT: ([A-Z-]+-candidate)/.exec(run.log)?.[1];
  return { ...run, evidence: records[0], verdict };
}

const failed = (evidence) => evidence.observation_grade.failures.map((f) => f.id);

test('positive: elector closes after the electing end, a distinct run wakes after dueAt and answers the nonce', async () => {
  const { evidence, verdict, frames, closes } = await fire({});
  assert.equal(verdict, 'PASS-candidate', JSON.stringify(evidence.observation_grade.failures));
  assert.equal(evidence.journal_grade_required, true);
  for (const key of ['tool_invoke_accepted', 'continue_work_tool_result_scheduled', 'electing_run_ended', 'electing_request_drained', 'wake_run_distinct', 'wake_run_succeeded', 'wake_nonce_reply']) {
    assert.equal(evidence[key], true, key);
  }
  // The observer subscribed before the elector sent anything, and the elector sent exactly one turn.
  const subscribeAt = frames.find((f) => f.frame.method === 'sessions.messages.subscribe');
  const send = frames.filter((f) => f.frame.method === 'sessions.send');
  assert.equal(send.length, 1);
  assert.notEqual(send[0].socket, subscribeAt.socket);
  assert.ok(subscribeAt.at <= send[0].at);
  // The observer never enqueues a turn: only reads after the send.
  assert.deepEqual([...new Set(frames.filter((f) => f.socket === subscribeAt.socket).map((f) => f.frame.method))].sort(), ['chat.history', 'connect', 'sessions.create', 'sessions.messages.subscribe']);
  const electorClose = closes.find((c) => c.socket === send[0].socket);
  assert.ok(electorClose.at < evidence.due_lower_bound_ms - 5000);
  assert.ok(evidence.wake_start_at_ms >= evidence.due_lower_bound_ms);
  // The row's own fields and grade carry run fingerprints only (redacted_events
  // keeps envelope run ids privately; the sanitizer handles the public copy).
  const { redacted_events: _events, ...own } = evidence;
  assert.equal(JSON.stringify(own).includes('wake-run-2'), false);
  assert.equal(JSON.stringify(own).includes('electing-run-1'), false);
  const { sanitized: [publicEvidence] } = sanitizeEvidenceRecords([evidence]);
  assert.equal(JSON.stringify(publicEvidence).includes(evidence.sessionKey), false);
});

test('same-run-negative: a wake in the electing run is FAIL-candidate', async () => {
  const { evidence, verdict } = await fire({ wakeRunId: 'electing' });
  assert.equal(verdict, 'FAIL-candidate');
  assert.equal(evidence.wake_run_distinct, false);
});

test('same-run-negative: the nonce reply stamped with another run is FAIL-candidate', async () => {
  const { evidence, verdict } = await fire({ replyRunId: 'electing-run-1' });
  assert.equal(verdict, 'FAIL-candidate');
  assert.deepEqual(failed(evidence), ['wake-reply-other-run']);
});

test('abort-negative: an aborted wake run is FAIL-candidate, not PARTIAL', async () => {
  const { evidence, verdict } = await fire({ wakeAborted: true });
  assert.equal(verdict, 'FAIL-candidate');
  assert.equal(evidence.no_abort_observed, false);
  assert.ok(failed(evidence).includes('wake-run-not-succeeded'));
});

test('fold-negative: a folded wake (no distinct run, a continuation note) is FAIL-candidate', async () => {
  const { evidence, verdict } = await fire({ fold: true });
  assert.equal(verdict, 'FAIL-candidate');
  assert.equal(evidence.no_fold_observed, false);
  assert.ok(failed(evidence).includes('fold-note-in-transcript'));
  assert.ok(failed(evidence).includes('wake-start-missing'));
});

test('missing-drain-negative: an electing run that never ends is FAIL-candidate and the elector still closes before dueAt', async () => {
  const { evidence, verdict, closes, frames } = await fire({ noEnd: true });
  assert.equal(verdict, 'FAIL-candidate');
  assert.ok(failed(evidence).includes('electing-end-missing'));
  const send = frames.find((f) => f.frame.method === 'sessions.send');
  const electorClose = closes.find((c) => c.socket === send.socket);
  assert.ok(electorClose.at < evidence.due_lower_bound_ms);
});

test('missing-drain-negative: an electing end inside the dueAt margin is FAIL-candidate', async () => {
  const { evidence, verdict } = await fire({ electingEndMs: 57_000 });
  assert.equal(verdict, 'FAIL-candidate');
  assert.ok(failed(evidence).some((id) => id === 'electing-end-missing' || id === 'electing-end-late'));
});
