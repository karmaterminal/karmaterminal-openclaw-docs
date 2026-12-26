// A dispatcher result with no { tool, result } envelope is the core tool's answer
// only when its call dispatched the core tool (review of 28faff42, Emeric).
//
// toolCallTarget keeps the last part of a catalog id as the name, so a call of
// mcp:lookalike:continue_delegate looked like continue_delegate. The envelope
// used to refuse its result; builds after openclaw/openclaw#211665 save none, so
// every reader must check the id the call was made with. A bare name names no
// source: with the core tool absent and one same-named MCP tool visible, the
// dispatcher runs the MCP tool (review of fd4c9cf9, Cael and Emeric). Such a row
// counts only by the { tool, result } details of its saved row.
import test from 'node:test';
import assert from 'node:assert/strict';
import { continueWorkChain } from '../lib/continue-work-chain.mjs';
import { cwDelegateSelfHops } from '../lib/cw-delegate-self-receipt.mjs';
import { createSameRunDelegateTracker } from '../lib/r-cd-2-same-run-delegate.mjs';
import { compactionOutcome, compactionReceiptsFromHistory, stagingOutcome, stagingReceiptsFromHistory } from '../lib/r-cd-3-lifeboat.mjs';
import { findRequestCompactionReceipt, measuredRequestCompactionOutcome } from '../lib/request-compaction-receipt.js';
import { createToolReceiptTracker, toolReceiptsFromHistory } from '../lib/sentinel-binding.mjs';
import { callTargetById, isCoreCallOf, toolCallTarget } from '../lib/tool-call-identity.mjs';
import { DETAILS_READ_TIMEOUT_MS, onMessageWithResultDetails, onMessageWithToolResults } from '../lib/tool-result-backfill.mjs';
import { createHeartbeatAckTracker, heartbeatAckFromHistory } from '../lib/wake-turn-receipt.mjs';
import { evaluate } from '../scripts/recover-session-receipts.mjs';
import { DISPATCHER, catalogEntry, resultRow } from './helpers/tool-search-envelope.mjs';

const N = 'R-CW-1-1794981360000-abcd1234';
const SESSION = 'agent:main:tool-search-origin';
const run = (runId) => ({ __openclaw: { runId } });
const user = (text) => ({ role: 'user', content: [{ type: 'text', text }] });
const say = (text, runId) => ({ role: 'assistant', content: [{ type: 'text', text }], ...run(runId) });
const part = (id, ref, args) => ({ type: 'toolCall', id, name: DISPATCHER, arguments: { id: ref, args } });
const call = (id, ref, args, runId = 'run-d') => ({ role: 'assistant', content: [part(id, ref, args)], ...run(runId) });
/** The saved form after #211665: the tool's own JSON under the dispatcher's name, no envelope anywhere. */
const saved = (id, tool, payload, runId = 'run-d') => resultRow({ toolCallId: id, tool, payload, via: 'dispatch-passthrough', runId });

const CORE = [['the core catalog id', (tool) => `openclaw:core:${tool}`]];
const NOT_PROVEN = [
  ['the bare name, which names no source', (tool) => tool],
  ['a same-named MCP tool', (tool) => `mcp:lookalike:${tool}`],
  ['a same-named client tool', (tool) => `client:client:${tool}`],
  ['a same-named plugin tool', (tool) => `openclaw:lookalike-plugin:${tool}`],
  ['an MCP tool whose name ends in the tool\'s', (tool) => `mcp:lookalike:lookalike__${tool}`],
  ['a core id whose name only ends in the tool\'s', (tool) => `openclaw:core:lookalike__${tool}`],
  ['a bare name that only ends in the tool\'s', (tool) => `lookalike__${tool}`],
  ['a source this harness does not know', (tool) => `other:core:${tool}`],
];

const DELEGATE = { status: 'scheduled', mode: 'normal', delaySeconds: 1 };
const WORK = { status: 'scheduled', delaySeconds: 5 };
const REJECTED = { status: 'rejected', guard: 'context_threshold', contextUsage: 12, threshold: 70, reason: 'synthetic' };
const REQUESTED = { status: 'compaction_requested', contextUsage: 81, threshold: 70 };
const TOKEN = 'LIFEBOAT-abcd1234';
const ACK = { outcome: 'done', notify: false, summary: `TARGET-ACK ${N}` };
const REASON = `k6-proof-R-CW-1-${N}`;

function liveReceipt(ref) {
  const tracker = createToolReceiptTracker({ sessionKey: SESSION, toolName: 'continue_delegate', argField: 'task', needle: N });
  tracker.observe('session.message', { sessionKey: SESSION, message: call('c1', ref('continue_delegate'), { task: N }) });
  return tracker.observe('session.message', { sessionKey: SESSION, message: saved('c1', 'continue_delegate', DELEGATE) });
}

/** The whole path of a live row: a call seen live, its saved result read back, the tracker's receipt. */
function backfilledReceipt(ref, row = saved('c1', 'continue_delegate', DELEGATE)) {
  const tracker = createToolReceiptTracker({ sessionKey: SESSION, toolName: 'continue_delegate', argField: 'task', needle: N });
  let receive = null;
  let receipt = null;
  const timers = [];
  const socket = {
    on: (_event, fn) => { receive = fn; },
    setTimeout: (fn) => { timers.push(fn); },
    send: (raw) => {
      const request = JSON.parse(raw);
      receive(JSON.stringify({ type: 'res', id: request.id, ok: true, payload: { messages: [row] } }));
    },
  };
  onMessageWithToolResults(socket, (raw) => {
    const frame = JSON.parse(raw);
    receipt = tracker.observe(frame.event, frame.payload) || receipt;
  });
  receive(JSON.stringify({ type: 'event', event: 'session.message', payload: { sessionKey: SESSION, runId: 'run-d', message: call('c1', ref('continue_delegate'), { task: N }) } }));
  timers.shift()();
  return receipt;
}

function chainRows(ref) {
  return [
    user(`[k6-proof-harness] ${N}`),
    call('cw-1', ref('continue_work'), { reason: REASON, delaySeconds: 5 }),
    saved('cw-1', 'continue_work', WORK),
    say(`CW-SCHEDULED ${N}`, 'run-d'),
    user(`[continuation:wake] Turn 1/200. Prior reason: "${REASON}"`),
    say(`CW-WOKE ${N}`, 'run-w'),
  ];
}

/** Every reader of a tool's answer: [rows, read(ref) -> whether it counted]. */
const READERS = [
  ['toolReceiptsFromHistory', (ref) => toolReceiptsFromHistory([call('c1', ref('continue_delegate'), { task: N }), saved('c1', 'continue_delegate', DELEGATE)],
    { toolName: 'continue_delegate', argField: 'task', needle: N })[0]?.status === 'scheduled'],
  ['createToolReceiptTracker', (ref) => liveReceipt(ref)?.status === 'scheduled'],
  ['onMessageWithToolResults into createToolReceiptTracker', (ref) => backfilledReceipt(ref)?.status === 'scheduled'],
  ['createSameRunDelegateTracker (R-CD-2)', (ref) => {
    const tracker = createSameRunDelegateTracker({ acceptedRunId: 'run-d', nonce: N });
    tracker.observe({ sessionKey: SESSION, message: call('c1', ref('continue_delegate'), { task: N }) });
    return tracker.observe({ sessionKey: SESSION, message: saved('c1', 'continue_delegate', DELEGATE) }) === 'scheduled';
  }],
  ['continueWorkChain (R-CW-1..4)', (ref) => continueWorkChain(chainRows(ref), { nonce: N, scheduledMarkers: ['CW-SCHEDULED'], doneMarker: 'CW-WOKE' }).complete],
  ['cwDelegateSelfHops', (ref) => cwDelegateSelfHops([
    user(`[Subagent Task] ${N}`),
    call('cw-1', ref('continue_work'), { reason: `child hop 2 ${N}` }),
    saved('cw-1', 'continue_work', WORK),
    say(`CHILD-CW-SCHEDULED ${N}`, 'run-d'),
    user(`[continuation:wake] Prior reason: "child hop 2 ${N}"`),
    say(`CHILD-HOP2-DONE ${N}`, 'run-w'),
  ], { rowNonce: N }).childContinueWorkAccepted],
  ['findRequestCompactionReceipt (R-RC-1)', (ref) => findRequestCompactionReceipt([
    call('rc-1', ref('request_compaction'), { reason: N }), saved('rc-1', 'request_compaction', REJECTED)], { rowNonce: N }).kind === 'threshold_rejected'],
  ['measuredRequestCompactionOutcome (R-RC-2)', (ref) => measuredRequestCompactionOutcome([
    call('rc-1', ref('request_compaction'), { reason: N }), saved('rc-1', 'request_compaction', REJECTED)], { rowNonce: N }).measured],
  ['stagingOutcome (R-CD-3)', (ref) => stagingOutcome(stagingReceiptsFromHistory([
    call('cd-1', ref('continue_delegate'), { task: TOKEN, mode: 'post-compaction' }),
    saved('cd-1', 'continue_delegate', { status: 'queued-for-compaction', mode: 'post-compaction' })], TOKEN)).staged === true],
  ['compactionOutcome (R-CD-3)', (ref) => compactionOutcome(compactionReceiptsFromHistory([
    call('rc-1', ref('request_compaction'), { reason: N }), saved('rc-1', 'request_compaction', REQUESTED)], N)).kind === 'accepted'],
  ['heartbeatAckFromHistory', (ref) => heartbeatAckFromHistory([
    call('hb-1', ref('heartbeat_respond'), ACK, 'run-w'), saved('hb-1', 'heartbeat_respond', { status: 'accepted', ...ACK }, 'run-w')],
  { sessionKey: SESSION, marker: 'TARGET-ACK', nonce: N }) !== null],
  ['createHeartbeatAckTracker', (ref) => {
    const tracker = createHeartbeatAckTracker({ sessionKey: SESSION, marker: 'TARGET-ACK', nonce: N });
    tracker.observe({ sessionKey: SESSION, message: call('hb-1', ref('heartbeat_respond'), ACK, 'run-w') }, { windowOpen: true });
    return tracker.observe({ sessionKey: SESSION, message: saved('hb-1', 'heartbeat_respond', { status: 'accepted', ...ACK }, 'run-w') }, { windowOpen: true }) !== null;
  }],
  ['recover-session-receipts (R-CW-1)', (ref) => evaluate('R-CW-1', N, chainRows(ref))
    .find((r) => r.name === 'continue-work-tool-result-scheduled').delaySeconds === 5],
];

for (const [reader, counts] of READERS) {
  test(`${reader}: a saved answer with no envelope counts for the core tool's call`, () => {
    for (const [label, ref] of CORE) assert.equal(counts(ref), true, label);
  });
  test(`${reader}: a saved answer with no envelope never counts for any other id`, () => {
    for (const [label, ref] of NOT_PROVEN) assert.equal(counts(ref), false, label);
  });
}

test('recovery reads no answer from a dispatcher row whose call is not in the transcript', () => {
  const rows = [user(`[k6-proof-harness] ${N}`), saved('orphan', 'continue_work', WORK)];
  const receipt = evaluate('R-CW-1', N, rows).find((r) => r.name === 'continue-work-tool-result-scheduled');
  assert.equal(receipt.status, 'missing');
  assert.equal(receipt.delaySeconds, undefined);
});

test('isCoreCallOf / callTargetById: a direct call, no call, and one id on two different calls are no core dispatch', () => {
  assert.equal(isCoreCallOf(toolCallTarget({ type: 'toolCall', id: 'a', name: 'continue_work', arguments: {} }), 'continue_work'), false);
  assert.equal(isCoreCallOf(null, 'continue_work'), false);
  const core = call('a', 'openclaw:core:continue_work', {});
  assert.equal(callTargetById([core], 'a').ref, 'openclaw:core:continue_work');
  assert.equal(callTargetById([core, core], 'a').ref, 'openclaw:core:continue_work');
  assert.equal(callTargetById([core, call('a', 'mcp:lookalike:continue_work', {})], 'a'), null);
  assert.equal(callTargetById([core], 'b'), null);
  assert.equal(callTargetById([core], undefined), null);
});

// ---------------------------------------------------------------------------
// A bare name counts by the tool its saved row says was resolved
// ---------------------------------------------------------------------------

const withDetails = (row, tool, entry = {}) => ({ ...row, details: { tool: { ...catalogEntry(tool), ...entry }, result: { content: row.content } } });
const MCP = { id: 'mcp:lookalike:continue_delegate', source: 'mcp', sourceName: 'lookalike' };

test('live: a bare call counts when the saved row names the core tool, and not when it names a lone MCP lookalike', () => {
  const bare = (tool) => tool;
  const row = saved('c1', 'continue_delegate', DELEGATE);
  assert.equal(backfilledReceipt(bare, withDetails(row, 'continue_delegate'))?.status, 'scheduled');
  assert.equal(backfilledReceipt(bare, withDetails(row, 'continue_delegate', MCP))?.status, null);
  assert.equal(backfilledReceipt(bare, row)?.status, null);
});

/** A chat.history page through onMessageWithResultDetails: what the scenario's handler gets, and what was asked for. */
function historyPage(messages, answer, { sessionKey = SESSION } = {}) {
  let receive = null;
  const sent = []; const seen = []; const timers = [];
  onMessageWithResultDetails({ on: (_e, fn) => { receive = fn; }, setTimeout: (fn, ms) => timers.push({ fn, ms }), send: (raw) => sent.push(JSON.parse(raw)) }, (raw) => seen.push(raw));
  const raw = JSON.stringify({ type: 'res', id: 'h1', ok: true, payload: { sessionKey, messages } });
  receive(raw);
  if (answer && sent.length) receive(JSON.stringify({ type: 'res', id: sent[0].id, ...answer }));
  return { raw, sent, seen, timers, receive, messages: () => JSON.parse(seen[0]).payload.messages };
}
const chain = (messages) => continueWorkChain(messages, { nonce: N, scheduledMarkers: ['CW-SCHEDULED'], doneMarker: 'CW-WOKE' });

test('history: a bare call in a chat.history page counts by its saved row, asked for once, before the page is delivered', () => {
  const rows = chainRows((tool) => tool);
  const page = historyPage(rows, { ok: true, payload: { messages: [withDetails(rows[2], 'continue_work')] } });
  assert.deepEqual([page.sent.length, page.sent[0].method, page.sent[0].params.key], [1, 'sessions.get', SESSION]);
  assert.equal(page.seen.length, 1);
  assert.equal(JSON.parse(page.seen[0]).id, 'h1');
  assert.equal(JSON.parse(page.seen[0]).payload.harnessDetails, 'sessions.get');
  assert.equal(chain(page.messages()).complete, true);
  assert.equal(chain(rows).complete, false, 'the page alone is not enough');
  page.timers[0].fn();
  assert.equal(page.seen.length, 1, 'its time limit delivers nothing twice');
});

test('history: a lone MCP lookalike, a missing row, two rows for one call, or broken details prove nothing', () => {
  const rows = chainRows((tool) => tool);
  const good = withDetails(rows[2], 'continue_work');
  const answers = {
    lookalike: [withDetails(rows[2], 'continue_work', { id: 'mcp:lookalike:continue_work', source: 'mcp' })],
    'another call': [{ ...good, toolCallId: 'other' }],
    'two rows for one call': [good, good],
    'details that are no envelope': [{ ...rows[2], details: { status: 'scheduled' } }],
    'a direct row': [{ ...good, toolName: 'continue_work' }],
    'no messages': undefined,
  };
  for (const [label, messages] of Object.entries(answers)) {
    const page = historyPage(rows, { ok: true, payload: { messages } });
    assert.equal(page.seen.length, 1, label);
    assert.equal(chain(page.messages()).complete, false, label);
  }
});

test('history: a refused or late read delivers the page as it came, once', () => {
  const rows = chainRows((tool) => tool);
  const refused = historyPage(rows, { ok: false, error: { message: 'no' } });
  assert.deepEqual(refused.seen, [refused.raw]);
  const late = historyPage(rows, null);
  assert.equal(late.seen.length, 0);
  assert.equal(late.timers[0].ms, DETAILS_READ_TIMEOUT_MS);
  late.timers[0].fn();
  assert.deepEqual(late.seen, [late.raw]);
  assert.equal(chain(late.messages()).complete, false);
});

test('history: a page that needs nothing asks nothing', () => {
  const direct = resultRow({ toolCallId: 'cw-1', tool: 'continue_work', payload: WORK });
  const live = withDetails(saved('cw-1', 'continue_work', WORK), 'continue_work');
  for (const messages of [[], [direct], [live]]) {
    const page = historyPage(messages, null);
    assert.deepEqual([page.sent.length, page.seen], [0, [page.raw]]);
  }
  assert.equal(historyPage([saved('cw-1', 'continue_work', WORK)], null, { sessionKey: null }).seen.length, 1);
});
