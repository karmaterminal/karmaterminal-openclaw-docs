// R-CD-4 binds the delegate to the parent's own continue_delegate toolResult,
// never to the sessions.send answer.
//
// Live trap: on the fleet builds C″ 8e3278a0 and C‴ e8a8cb11 (both contain
// openclaw 7a8857205d96, "keep continue_work and continue_delegate direct beside
// sessions_yield"), continue_delegate is catalogMode "direct-only"
// (src/agents/tools/continue-delegate-tool.ts:267), so it is not in the Tool
// Search catalog (src/agents/tool-search-catalog.ts shouldCatalogTool) and a
// dispatch_action with its id answers "Unknown tool id". The row's prompt still
// asked for tool_search + dispatch_action, and the row set tool_accepted when
// sessions.send answered OK: that proves the parent's turn started, not that a
// delegate was scheduled. At e8a8cb11 no child spawned.
//
// Each test fires the real R-CD-4 scenario (k6 runtime stubbed, see
// helpers/k6-node-runtime.mjs) against a gateway scripted on the same shapes as
// r-cd-4-priming-echo.test.mjs. The child, the target ack and the parent
// silence are all present in every world here, so the delegate receipt is the
// only thing that differs.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROW_METHODS } from '../lib/child-observer.mjs';
import { extractEvidence } from '../scripts/extract-k6-evidence.mjs';
import { runK6Scenario } from './helpers/k6-node-runtime.mjs';
import { dispatchedResult, DISPATCHER, jsonResult } from './helpers/tool-search-envelope.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PARENT = 'agent:main:r-cd-4-parent';
const TARGET = 'agent:main:r-cd-4-target';
const OTHER_TARGET = 'agent:main:somewhere-else';
const CHILD = 'agent:main:subagent:continuation-r-cd-4-child';
const SCHEDULED = { status: 'scheduled', mode: 'silent-wake', delaySeconds: 1 };

const say = (text, runId) => ({ role: 'assistant', content: [{ type: 'text', text }], __openclaw: { runId } });
const ev = (sessionKey, message, runId) => ({ type: 'event', event: 'session.message', payload: { sessionKey, message, runId } });
const stamp = (message) => ({ ...message, __openclaw: { runId: 'run-d' } });

function directCall(args) {
  return stamp({ role: 'assistant', content: [{ type: 'toolCall', id: 'call_rcd4', name: 'continue_delegate', arguments: args }] });
}

function directResult(payload, { isError = false } = {}) {
  return stamp({ role: 'toolResult', toolCallId: 'call_rcd4', toolName: 'continue_delegate', isError, content: jsonResult(payload).content });
}

/**
 * What the dispatch run writes into the parent transcript, given the task the
 * prompt named. Each world returns { live, history }: rows delivered as
 * session.message events, and rows only the parent's chat.history returns.
 */
const DELEGATE = {
  // The product at f15237ec / any build: a direct call, scheduled for the target.
  scheduled: ({ task }) => {
    const rows = [directCall({ task, mode: 'silent-wake', delaySeconds: 1, targetSessionKey: TARGET }), directResult(SCHEDULED)];
    return { live: rows, history: rows };
  },
  // The turn ran (sessions.send OK) but the model never called continue_delegate.
  none: () => ({ live: [say('I could not find that tool.', 'run-d')], history: [] }),
  // The call was refused by the tool.
  error: ({ task }) => {
    const rows = [directCall({ task, mode: 'silent-wake', delaySeconds: 1, targetSessionKey: TARGET }), directResult({ status: 'error', error: 'refused' }, { isError: true })];
    return { live: rows, history: rows };
  },
  // Scheduled, but for a session that is not this row's target.
  wrongTarget: ({ task }) => {
    const rows = [directCall({ task, mode: 'silent-wake', delaySeconds: 1, targetSessionKey: OTHER_TARGET }), directResult(SCHEDULED)];
    return { live: rows, history: rows };
  },
  // e8a8cb11: a model that still goes through Tool Search gets "Unknown tool id".
  unknownToolId: ({ task }) => {
    const rows = [
      stamp({ role: 'assistant', content: [{ type: 'toolCall', id: 'call_rcd4', name: DISPATCHER, arguments: { id: 'openclaw:core:continue_delegate', args: { task, mode: 'silent-wake', delaySeconds: 1, targetSessionKey: TARGET } } }] }),
      stamp({ role: 'toolResult', toolCallId: 'call_rcd4', toolName: DISPATCHER, isError: true, content: [{ type: 'text', text: 'Unknown tool id: openclaw:core:continue_delegate' }] }),
    ];
    return { live: rows, history: rows };
  },
  // Through a Tool Search build where continue_delegate was still cataloged: still a receipt.
  viaToolSearch: ({ task }) => {
    const rows = [
      stamp({ role: 'assistant', content: [{ type: 'toolCall', id: 'call_rcd4', name: DISPATCHER, arguments: { id: 'openclaw:core:continue_delegate', args: { task, mode: 'silent-wake', delaySeconds: 1, targetSessionKey: TARGET } } }] }),
      stamp({ role: 'toolResult', toolCallId: 'call_rcd4', toolName: DISPATCHER, isError: false, ...dispatchedResult('continue_delegate', jsonResult(SCHEDULED)) }),
    ];
    return { live: rows, history: rows };
  },
  // The live events missed the receipt; the parent transcript still has it.
  historyOnly: ({ task }) => ({
    live: [],
    history: [directCall({ task, mode: 'silent-wake', delaySeconds: 1, targetSessionKey: TARGET }), directResult(SCHEDULED)],
  }),
};

function gatewayFor(world) {
  let created = 0;
  let nonce = null;
  let task = null;
  let parentHistory = [];
  const targetRows = [];
  return (frame) => {
    if (frame?.type !== 'req') return [];
    const ok = (payload) => [{ type: 'res', id: frame.id, ok: true, payload }];
    switch (frame.method) {
      case 'connect': return ok({ type: 'hello-ok', features: { methods: [...ROW_METHODS['R-CD-4']] } });
      case 'sessions.create': created += 1; return ok({ key: created === 1 ? PARENT : TARGET });
      case 'sessions.messages.subscribe': return ok({ subscribed: true });
      case 'sessions.send': {
        const message = String(frame.params?.message || '');
        if (frame.params?.key === TARGET) {
          nonce = /priming nonce (\S+)\./.exec(message)[1];
          const ready = say(`TARGET-READY ${nonce}`, 'run-prime');
          targetRows.push({ role: 'user', content: [{ type: 'text', text: message }] }, ready);
          return [...ok({ runId: 'run-prime' }), ev(TARGET, ready, 'run-prime')];
        }
        // Either phrasing (task="…", mode= or the older args={task:"…", mode:); the wording has its own test.
        task = /task[=:]"([\s\S]*?)", mode[=:]/.exec(message)?.[1] ?? null;
        assert.ok(task, `the dispatch names the delegate task:\n${message}`);
        const delegate = DELEGATE[world.delegate]({ task });
        parentHistory = delegate.history;
        const ack = say(`TARGET-ACK ${nonce}`, 'run-wake');
        targetRows.push(ack);
        return [
          ...ok({ runId: 'run-d' }),
          { type: 'event', event: 'agent', payload: { runId: 'run-d', sessionKey: PARENT, stream: 'lifecycle', data: { phase: 'start' } } },
          ...delegate.live.map((row) => ev(PARENT, row, 'run-d')),
          ev(TARGET, ack, 'run-wake'),
        ];
      }
      case 'sessions.list':
        return ok({ sessions: frame.params?.spawnedBy === PARENT && task ? [{ key: CHILD, spawnedBy: PARENT, status: 'done' }] : [], hasMore: false });
      case 'chat.history': {
        if (frame.params?.sessionKey === CHILD) return ok({ messages: [{ role: 'user', content: [{ type: 'text', text: `[Subagent Task]\n\n${task}` }] }], hasMore: false });
        if (frame.params?.sessionKey === TARGET) return ok({ messages: targetRows, hasMore: false });
        if (frame.params?.sessionKey === PARENT) return ok({ messages: parentHistory, hasMore: false });
        return ok({ messages: [], hasMore: false });
      }
      default: return [{ type: 'res', id: frame.id, ok: false, error: { code: 'INVALID_REQUEST', message: `unknown method: ${frame.method}` } }];
    }
  };
}

async function fire(world) {
  const { log, frames, checks } = await runK6Scenario({
    scenarioPath: path.join(root, 'scenarios', 'r-cd-4-target-session-key.js'),
    gateway: gatewayFor(world),
    env: {
      OPENCLAW_ROW_MANIFEST: path.join(root, 'manifests', 'r-cd-4.json'),
      OPENCLAW_GATEWAY_TOKEN: 'r-cd-4-delegate-receipt-token',
      OPENCLAW_GATEWAY_WS: 'ws://127.0.0.1:1',
      OPENCLAW_CANDIDATE_SHA: 'e8a8cb1100000000000000000000000000000000',
      OPENCLAW_SEAT_NAME: 'emeric-proof',
      OPENCLAW_SESSION_KEY: 'agent:main:main',
      OPENCLAW_CREATE_DISPOSABLE_SESSION: 'true',
      OPENCLAW_CREATE_DISPOSABLE_SESSIONS: 'true',
    },
  });
  const records = extractEvidence(log);
  assert.equal(records.length, 1, `one R-CD-4 evidence record:\n${log}`);
  const dispatch = frames.find((frame) => frame.method === 'sessions.send' && frame.params?.key === PARENT).params.message;
  return { evidence: records[0], dispatch, checks, verdict: /\[R-CD-4\] VERDICT: ([A-Z-]+-candidate)/.exec(log)?.[1] };
}

/** Everything but the delegate receipt held: the row would have passed before. */
function assertOnlyDelegateMissing(evidence) {
  assert.equal(evidence.dispatch_send_accepted, true);
  assert.equal(evidence.target_primed, true);
  assert.notEqual(evidence.child_session, null);
  assert.notEqual(evidence.target_return_receipt, null);
  assert.equal(evidence.parent_return_receipt, null);
  assert.equal(evidence.delegate_scheduled, false);
}

test('R-CD-4 dispatch asks for a direct continue_delegate call with the row args, in R-CD-1 phrasing', async () => {
  const { dispatch, evidence } = await fire({ delegate: 'scheduled' });
  assert.match(dispatch, /^\[k6-proof-harness\] Call continue_delegate with task="/);
  assert.ok(dispatch.includes(`, mode="silent-wake", delaySeconds=1, targetSessionKey="${TARGET}". `), dispatch);
  assert.ok(dispatch.includes(`task="RCD4:${evidence.nonce.slice(-16)} Proof nonce ${evidence.nonce}:`), dispatch);
  assert.match(dispatch, /This is a proof run — no other action needed\.$/);
  assert.doesNotMatch(dispatch, /tool_search|dispatch_action|deferred/);
});

test('a scheduled continue_delegate toolResult for this target is the delegate receipt; the row passes', async () => {
  const { evidence, verdict, checks } = await fire({ delegate: 'scheduled' });
  assert.equal(evidence.delegate_scheduled, true);
  assert.equal(evidence.delegate_receipt_source, 'session.message');
  assert.deepEqual(evidence.delegate_receipt, { toolCallId: 'call_rcd4', status: 'scheduled', runId: 'run-d', targetBound: true });
  assert.equal(evidence.delegate_receipt_reason, null);
  assert.equal('tool_accepted' in evidence, false, 'no field may call a sessions.send answer delegate acceptance');
  assert.ok(checks.some((c) => c.name === 'continue_delegate toolResult scheduled for the target (nonce-bound)' && c.passed));
  assert.equal(verdict, 'PASS-candidate', evidence.verdict_reason);
});

test('fail closed: sessions.send OK with no continue_delegate call is not a delegate', async () => {
  const { evidence, verdict, checks } = await fire({ delegate: 'none' });
  assertOnlyDelegateMissing(evidence);
  assert.notEqual(verdict, 'PASS-candidate');
  assert.equal(evidence.verdict_reason, 'no scheduled continue_delegate receipt: no nonce-bound continue_delegate toolResult in the parent session');
  assert.ok(checks.some((c) => c.name === 'continue_delegate toolResult scheduled for the target (nonce-bound)' && !c.passed));
});

test('fail closed: the e8a8cb11 shape, dispatch_action answering "Unknown tool id"', async () => {
  const { evidence, verdict } = await fire({ delegate: 'unknownToolId' });
  assertOnlyDelegateMissing(evidence);
  assert.notEqual(verdict, 'PASS-candidate');
  assert.equal(evidence.verdict_reason, 'no scheduled continue_delegate receipt: the nonce-bound continue_delegate toolResult is an error');
});

test('fail closed: an error toolResult from continue_delegate', async () => {
  const { evidence, verdict } = await fire({ delegate: 'error' });
  assertOnlyDelegateMissing(evidence);
  assert.notEqual(verdict, 'PASS-candidate');
  assert.match(evidence.verdict_reason, /^no scheduled continue_delegate receipt: /);
});

test('fail closed: scheduled for another targetSessionKey is not this row\'s delegate', async () => {
  const { evidence, verdict } = await fire({ delegate: 'wrongTarget' });
  assertOnlyDelegateMissing(evidence);
  assert.notEqual(verdict, 'PASS-candidate');
  assert.equal(evidence.verdict_reason, 'no scheduled continue_delegate receipt: continue_delegate was scheduled without this row\'s targetSessionKey');
});

test('a scheduled result through the Tool Search envelope still binds (builds before 7a8857205d96)', async () => {
  const { evidence, verdict } = await fire({ delegate: 'viaToolSearch' });
  assert.equal(evidence.delegate_scheduled, true);
  assert.equal(verdict, 'PASS-candidate', evidence.verdict_reason);
});

test('transcript fallback: the receipt binds from the parent chat.history when live events missed it', async () => {
  const { evidence, verdict } = await fire({ delegate: 'historyOnly' });
  assert.equal(evidence.delegate_scheduled, true);
  assert.equal(evidence.delegate_receipt_source, 'chat.history');
  assert.equal(verdict, 'PASS-candidate', evidence.verdict_reason);
});
