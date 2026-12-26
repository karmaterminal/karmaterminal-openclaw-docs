import test from 'node:test';
import assert from 'node:assert/strict';
import { BACKFILL_MAX_READS_PER_SESSION, onMessageWithToolResults } from '../lib/tool-result-backfill.mjs';
import { createToolReceiptTracker } from '../lib/sentinel-binding.mjs';

const KEY = 'agent:main:proof-disposable-x';
const NONCE = 'R-CD-1-1-aaaa';
const CALL = { role: 'assistant', content: [{ type: 'toolCall', id: 'toolu_1', name: 'continue_delegate', arguments: { task: `do ${NONCE}`, mode: 'normal' } }] };
const RESULT = { role: 'toolResult', toolCallId: 'toolu_1', toolName: 'continue_delegate', isError: false, content: [{ type: 'text', text: '{"status":"scheduled","mode":"normal"}' }] };
const event = (message, sessionKey = KEY) => JSON.stringify({ type: 'event', event: 'session.message', payload: { sessionKey, message } });

function rig() {
  const timers = []; const sent = []; const seen = []; let onMessage;
  const socket = { on: (name, fn) => { assert.equal(name, 'message'); onMessage = fn; }, setTimeout: (fn) => timers.push(fn), send: (raw) => sent.push(JSON.parse(raw)) };
  onMessageWithToolResults(socket, (raw) => seen.push(raw));
  return { sent, seen, timers, push: (raw) => onMessage(raw), tick: () => timers.splice(0).forEach((fn) => fn()),
    answer: (messages, extra = {}) => onMessage(JSON.stringify({ type: 'res', id: sent.at(-1).id, ok: true, payload: { messages }, ...extra })) };
}

test('a saved but unpublished tool result reaches the row once, and its own tracker reads it as scheduled', () => {
  const r = rig(); const tracker = createToolReceiptTracker({ sessionKey: KEY, toolName: 'continue_delegate', argField: 'task', needle: NONCE });
  r.push(event(CALL)); assert.equal(r.sent.length, 0); r.tick();
  assert.deepEqual([r.sent[0].method, r.sent[0].params], ['chat.history', { sessionKey: KEY, limit: 200 }]);
  r.answer([CALL, RESULT]);
  assert.equal(r.seen.length, 2, 'the history response itself never reaches the row');
  const receipts = r.seen.map((raw) => JSON.parse(raw)).map((m) => tracker.observe(m.event, m.payload)).filter(Boolean);
  assert.equal(receipts.length, 1); assert.equal(receipts[0].status, 'scheduled'); assert.equal(receipts[0].isError, false);
  assert.equal(JSON.parse(r.seen[1]).payload.harnessBackfill, 'chat.history');
  r.tick(); r.tick(); assert.equal(r.sent.length, 1, 'no read once nothing is pending');
});

test('a build that still publishes the result gets no read and no extra event', () => {
  const r = rig(); r.push(event(CALL)); r.push(event(RESULT)); r.tick(); r.tick();
  assert.equal(r.sent.length, 0); assert.equal(r.seen.length, 2);
});

test('a result that comes live after a read started is not handed over twice', () => {
  const r = rig(); r.push(event(CALL)); r.tick(); r.push(event(RESULT)); r.answer([CALL, RESULT]);
  assert.equal(r.seen.length, 2);
});

test('results of calls that were not seen live, and an error answer, supply nothing', () => {
  const r = rig(); r.push(event(CALL)); r.tick();
  r.answer([{ ...RESULT, toolCallId: 'toolu_other' }, { role: 'toolResult', content: [] }, { role: 'user', content: 'toolu_1' }]); assert.equal(r.seen.length, 1);
  r.tick(); r.answer([CALL, RESULT], { ok: false, error: { message: 'no' } }); assert.equal(r.seen.length, 1);
  r.tick(); r.answer([CALL, RESULT]); assert.equal(r.seen.length, 2);
});

test('the result carries the run of its live call', () => {
  const r = rig(); r.push(JSON.stringify({ type: 'event', event: 'session.message', payload: { sessionKey: KEY, message: CALL, runId: 'run-1' } })); r.tick(); r.answer([CALL, RESULT]);
  assert.equal(JSON.parse(r.seen[1]).payload.runId, 'run-1');
});

test('sessions stay apart', () => {
  const r = rig(); r.push(event(CALL)); r.push(event(CALL, 'agent:main:other')); r.tick();
  assert.deepEqual(r.sent.map((f) => f.params.sessionKey), [KEY, 'agent:main:other']);
  r.answer([RESULT]); assert.equal(JSON.parse(r.seen.at(-1)).payload.sessionKey, 'agent:main:other'); assert.equal(r.seen.length, 3);
});

test('an unanswered call stops being read for after a fixed number of reads', () => {
  const r = rig(); r.push(event(CALL)); for (let i = 0; i < BACKFILL_MAX_READS_PER_SESSION + 20; i += 1) r.tick();
  assert.equal(r.sent.length, BACKFILL_MAX_READS_PER_SESSION);
});

test('everything else passes through unchanged, malformed input included', () => {
  const r = rig(); const raws = ['{', '[]', JSON.stringify({ type: 'res', id: '7', ok: true }), JSON.stringify({ type: 'event', event: 'chat', payload: {} })];
  raws.forEach(r.push); assert.deepEqual(r.seen, raws);
});
