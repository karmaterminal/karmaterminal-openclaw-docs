// R-CW-1 repair (docs#638): the CW-WOKE row must come from a run other than
// the sessions.send run, and a fold or an aborted wake is FAIL-candidate,
// not PARTIAL. The real scenario runs against a scripted one-hop gateway; the
// transcript rows follow the shapes in r-cw-wake-binding.test.mjs. Every value
// is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractEvidence } from '../scripts/extract-k6-evidence.mjs';
import { runK6Scenario } from './helpers/k6-node-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SESSION = 'agent:main:r-cw-1-repair-fixture';
const user = (text) => ({ role: 'user', content: [{ type: 'text', text }] });
const say = (text, runId) => ({ role: 'assistant', content: [{ type: 'text', text }], __openclaw: runId ? { runId } : undefined });
const call = (id, reason, runId) => ({ role: 'assistant', content: [{ type: 'toolCall', id, name: 'continue_work', arguments: { reason, delaySeconds: 5 } }], __openclaw: { runId } });
const scheduled = (id, runId) => ({ role: 'toolResult', toolCallId: id, toolName: 'continue_work', content: [{ type: 'text', text: JSON.stringify({ status: 'scheduled', delaySeconds: 5 }, null, 2) }], __openclaw: { runId } });
const wake = (reason) => user(`[continuation:wake] Turn 1/200. The agent elected to continue working. Prior reason: ${JSON.stringify(reason)}`);
const lifecycle = (runId, data) => ({ type: 'event', event: 'agent', payload: { runId, sessionKey: SESSION, stream: 'lifecycle', data } });

/**
 * wokeRun: run id stamped on the CW-WOKE row ('run-d' = the dispatch run, null = none)
 * fold: no wake row; a [system:continuation-note] carrying the reason instead
 * abortWake: the wake run's lifecycle ends aborted and it answers nothing
 */
function gateway({ wokeRun = 'run-w', fold = false, abortWake = false } = {}) {
  const transcript = [];
  return (frame) => {
    if (frame?.type !== 'req') return [];
    const ok = (payload) => [{ type: 'res', id: frame.id, ok: true, payload }];
    switch (frame.method) {
      case 'connect': return ok({ type: 'hello-ok', features: { methods: [] } });
      case 'sessions.create': return ok({ key: SESSION });
      case 'sessions.messages.subscribe': return ok({ subscribed: true });
      case 'sessions.send': {
        const message = String(frame.params?.message || '');
        const nonce = /CW-WOKE (\S+)\./.exec(message)[1];
        const reason = /reason="([^"]+)"/.exec(message)[1];
        transcript.push(user(message), call('cw-1', reason, 'run-d'), scheduled('cw-1', 'run-d'), say(`CW-SCHEDULED ${nonce}`, 'run-d'));
        const events = [lifecycle('run-d', { phase: 'start' }), lifecycle('run-d', { phase: 'end', aborted: false, yielded: true })];
        if (fold) {
          transcript.push(user(`[system:continuation-note] An elected continuation was folded into this turn. Prior reason: ${JSON.stringify(reason)}`));
        } else if (abortWake) {
          transcript.push(wake(reason));
          events.push(lifecycle('run-w', { phase: 'start' }), lifecycle('run-w', { phase: 'end', aborted: true }));
        } else {
          transcript.push(wake(reason), say(`CW-WOKE ${nonce}`, wokeRun));
          events.push(lifecycle(wokeRun || 'run-w', { phase: 'start' }), lifecycle(wokeRun || 'run-w', { phase: 'end', aborted: false }));
        }
        return [...ok({ runId: 'run-d' }), ...events, { type: 'event', event: 'session.message', payload: { sessionKey: SESSION, message: say('noise', 'run-d') } }];
      }
      case 'chat.history': return ok({ messages: transcript, hasMore: false });
      default: return [{ type: 'res', id: frame.id, ok: false, error: { code: 'INVALID_REQUEST', message: frame.method } }];
    }
  };
}

async function fire(options) {
  const { log } = await runK6Scenario({
    scenarioPath: path.join(root, 'scenarios', 'r-cw-1-tool-schedule-wake.js'),
    gateway: gateway(options),
    env: {
      OPENCLAW_ROW_MANIFEST: path.join(root, 'manifests', 'r-cw-1.json'),
      OPENCLAW_GATEWAY_TOKEN: 'r-cw-1-repair-token',
      OPENCLAW_GATEWAY_WS: 'ws://127.0.0.1:1',
      OPENCLAW_CANDIDATE_SHA: 'a'.repeat(40),
      OPENCLAW_SEAT_NAME: 'fixture-seat',
      OPENCLAW_CREATE_DISPOSABLE_SESSION: 'true',
    },
  });
  const records = extractEvidence(log);
  return { evidence: records[records.length - 1], verdict: /\[R-CW-1\] VERDICT: ([A-Z-]+-candidate)/.exec(log)?.[1], log };
}

test('the existing passing shape still passes, now bound to a distinct wake run', async () => {
  const { evidence, verdict, log } = await fire({});
  assert.equal(verdict, 'PASS-candidate', log);
  assert.equal(evidence.work_woke_event, true);
  assert.equal(evidence.wake_run_distinct, true);
  assert.equal(evidence.accepted_run_captured, true);
  assert.notEqual(evidence.wake_run_fingerprint, evidence.accepted_run_fingerprint);
});

test('same-run: CW-WOKE in the dispatch run is FAIL-candidate', async () => {
  const { evidence, verdict } = await fire({ wokeRun: 'run-d' });
  assert.equal(verdict, 'FAIL-candidate');
  assert.equal(evidence.wake_same_run, true);
  assert.equal(evidence.work_woke_event, false);
});

test('fold: a continuation note instead of a wake is FAIL-candidate, not PARTIAL', async () => {
  const { evidence, verdict } = await fire({ fold: true });
  assert.equal(verdict, 'FAIL-candidate');
  assert.equal(evidence.fold_observed, true);
  assert.match(evidence.fail_reason, /fold/);
});

test('abort: an aborted wake run is FAIL-candidate, not PARTIAL', async () => {
  const { evidence, verdict } = await fire({ abortWake: true });
  assert.equal(verdict, 'FAIL-candidate');
  assert.equal(evidence.wake_aborted_observed, true);
});

test('a CW-WOKE row with no run id cannot be bound: PARTIAL-candidate, never PASS', async () => {
  const { evidence, verdict } = await fire({ wokeRun: null });
  assert.equal(verdict, 'PARTIAL-candidate');
  assert.equal(evidence.work_woke_event, false);
  assert.match(evidence.chain_reason, /no run id/);
});
