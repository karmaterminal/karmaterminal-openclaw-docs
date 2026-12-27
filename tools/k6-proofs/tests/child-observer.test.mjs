// Tests for lib/child-observer.mjs (karmaterminal-openclaw-docs#562).
// Payload shapes follow the gateway at openclaw cut 41b8d69b90:
//   hello-ok: res payload, src/gateway/server/ws-connection/connect-hello.ts:300,
//             packages/gateway-protocol/src/schema/frames.ts:94,106-107
//   refusal:  method-authorization.ts:96-101, error-codes.ts:164-170
//   sessions.list: src/shared/session-types.ts:61-83, session-utils-row.ts:436-565
//   chat.history:  chat-history-handler.ts:558-575; spawn task text from
//                  src/agents/subagents/spawn/subagent-system-prompt.ts:23-36
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ROW_METHODS,
  advertisedMethodsFromHello,
  createChildObserver,
  createPreflightGate,
  failClosedVerdict,
  isChangedRunHistoryRead,
  observationRefusal,
  reconcileChildIdentity,
  preflightMethods,
  subagentTaskText,
} from '../lib/child-observer.mjs';
import { compactTaskIdentityToken } from '../lib/row-child-correlation.mjs';
import { rCd4TaskIdentityToken } from '../lib/r-cd-4-authority.mjs';
import {
  classifyTokenEvidence,
  createTokenSessionLedger,
  observeTokenSessionLedger,
  summarizeTokenSessionLedger,
  tokenPartialReasons,
  tokenSessionLedgerHasTerminalSessions,
} from '../lib/r-cd-token-contract.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PARENT = 'agent:main:r-cd-4-parent-r-cd-4-1791234567890-abcd1234';
const NONCE = 'R-CD-4-1791234567890-abcd1234';

// --- realistic frames -------------------------------------------------------

const ALL_METHODS = [
  'health', 'sessions.list', 'sessions.subscribe', 'sessions.messages.subscribe', 'sessions.describe',
  'sessions.create', 'sessions.send', 'agent.wait', 'chat.history', 'sessions.search', 'audit.run.inspect',
];

function helloOk(methods = ALL_METHODS) {
  return {
    type: 'res',
    id: 'connect-1',
    ok: true,
    payload: {
      type: 'hello-ok',
      protocol: 4,
      server: { version: '2026.9.27' },
      features: { methods, events: ['agent', 'session.message', 'sessions.changed'] },
    },
  };
}

const FORBIDDEN_ADMIN = {
  code: 'FORBIDDEN',
  message: 'missing scope: operator.admin',
  details: { code: 'MISSING_SCOPE', missingScope: 'operator.admin', requiredScopes: ['operator.admin'] },
};

function spawnTaskMessage(task) {
  return {
    role: 'user',
    content: [{
      type: 'text',
      text: `[Subagent Context] You are running as a subagent (depth 1/3). Results auto-announce to your requester.\n\n[Subagent Task]\n\n${task}\n\nBegin. Your assigned task is in the user message above.`,
    }],
    timestamp: 1791234570000,
  };
}

function sessionRow(key, spawnedBy, extra = {}) {
  return {
    key,
    kind: 'direct',
    spawnedBy,
    parentSessionKey: spawnedBy,
    spawnDepth: 1,
    subagentRole: 'orchestrator',
    createdVia: 'spawn',
    status: 'running',
    startedAt: 1791234569000,
    lastRunId: `run-${key.slice(-4)}`,
    modelProvider: 'openai',
    model: 'gpt-5.6-sol',
    ...extra,
  };
}

function listPayload(sessions, extra = {}) {
  return { ts: 1791234571000, path: '/state/sessions', count: sessions.length, defaults: {}, sessions, ...extra };
}

/** A fake gateway: records sends, answers them in the RequestTracker shape. */
function harness(observerOptions) {
  const sent = [];
  let next = 0;
  const observer = createChildObserver(observerOptions);
  observer.attach((method, params) => {
    const id = `req-${++next}`;
    sent.push({ id, method, params });
    return id;
  });
  function answer(request, { ok = true, payload = null, error = null } = {}) {
    const msg = { type: 'res', id: request.id, ok, payload, error };
    const claim = observer.claim(msg);
    assert.ok(claim, `observer claims ${request.method}`);
    return observer.handle(claim, { kind: 'response', method: request.method, ok, payload, error, latencyMs: 1 });
  }
  function take(method) {
    const index = sent.findIndex((r) => r.method === method && !r.answered);
    assert.ok(index >= 0, `a pending ${method} request exists`);
    sent[index].answered = true;
    return sent[index];
  }
  return { observer, sent, answer, take };
}

function bindOne({ h, requester, key, task, status = 'running', extra = {} }) {
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow(key, requester, { status, ...extra })]) });
  h.answer(h.take('chat.history'), {
    payload: { hasMore: false, sessionKey: key, sessionId: 's-1', messages: [spawnTaskMessage(task)] },
  });
}

// --- preflight --------------------------------------------------------------

test('preflight: hello-ok features.methods carrying every row method is ready', () => {
  assert.deepEqual(advertisedMethodsFromHello(helloOk()), ALL_METHODS);
  const gate = createPreflightGate('R-CD-4');
  assert.equal(gate.observe(helloOk()), 'ready');
  assert.equal(gate.result.ok, true);
  assert.deepEqual(failClosedVerdict('PASS-candidate', { gate }), { verdict: 'PASS-candidate', reason: null });
});

test('preflight: a missing row method refuses before dispatch and names the method', () => {
  const gate = createPreflightGate('R-CD-4');
  const sent = [];
  const outcome = gate.observe(helloOk(ALL_METHODS.filter((m) => m !== 'chat.history')));
  if (outcome === 'ready') sent.push('sessions.create');
  assert.equal(outcome, 'refused');
  assert.deepEqual(sent, [], 'nothing is dispatched after a refused preflight');
  assert.deepEqual(gate.result.missing, ['chat.history']);
  const verdict = failClosedVerdict('PASS-candidate', { gate });
  assert.equal(verdict.verdict, 'PARTIAL-candidate');
  assert.match(verdict.reason, /preflight refused before dispatch: gateway does not advertise: chat\.history/);
});

test('preflight: the removed task-ledger method fails preflight for any row that still lists it', () => {
  const result = preflightMethods(['sessions.send', 'tasks.list'], ALL_METHODS);
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ['tasks.list']);
});

test('preflight: no method list, a refused connect, or no answer all refuse', () => {
  const noList = createPreflightGate('R-CD-1');
  assert.equal(noList.observe({ type: 'res', id: 'c', ok: true, payload: { type: 'hello-ok', features: {} } }), 'refused');
  assert.match(noList.result.reason, /no features\.methods/);

  const connectRefused = createPreflightGate('R-CD-1');
  assert.equal(connectRefused.observe({ type: 'res', id: 'c', ok: false, error: { code: 'UNAUTHORIZED', message: 'bad token' } }), 'refused');
  assert.match(connectRefused.result.reason, /connect refused: UNAUTHORIZED bad token/);

  const silent = createPreflightGate('R-CD-1');
  assert.equal(silent.observe({ type: 'event', event: 'connect.challenge', payload: {} }), null);
  assert.equal(silent.timeout(10000), true);
  assert.equal(failClosedVerdict('PASS-candidate', { gate: silent }).verdict, 'PARTIAL-candidate');

  const never = createPreflightGate('R-CD-1');
  assert.match(failClosedVerdict('PASS-candidate', { gate: never }).reason, /never completed/);
});

test('ROW_METHODS is the one method list and every manifest matches it', () => {
  const manifests = {
    'R-CD-1': 'r-cd-1', 'R-CD-2': 'r-cd-2', 'R-CD-3': 'r-cd-3', 'R-CD-4': 'r-cd-4',
    'R-CD-CHAINED-DEPTH-2': 'r-cd-chained-depth-2', 'R-CD-MODEL-DEFAULT': 'r-cd-model-default',
    'R-CD-MODEL-DEFAULT-BRACKET': 'r-cd-model-default-bracket',
    'R-CD-MODEL-TOOL': 'r-cd-model-tool', 'R-CD-MODEL-TOKEN': 'r-cd-model-token',
    'R-CD-MODEL-CHAINED-ALT': 'r-cd-model-chained-alt', 'R-CD-TOKEN': 'r-cd-token',
    'R-CW-DELEGATE-SELF-CONTINUATION': 'r-cw-delegate-self', 'R-RC-2': 'r-rc-2',
  };
  assert.deepEqual(Object.keys(ROW_METHODS).sort(), Object.keys(manifests).sort());
  for (const [rowId, file] of Object.entries(manifests)) {
    const manifest = JSON.parse(readFileSync(path.join(root, 'manifests', `${file}.json`), 'utf8'));
    assert.equal(manifest.rowId, rowId);
    const gatewayMethods = manifest.scenario.methods.filter((m) => m.includes('.'));
    assert.deepEqual([...gatewayMethods].sort(), [...ROW_METHODS[rowId]].sort(), rowId);
    assert.ok(!gatewayMethods.includes('tasks.list'), `${rowId} no longer calls tasks.list`);
    assert.ok(!gatewayMethods.includes('sessions.get'), `${rowId} calls no advertise:false method`);
  }
});

// --- fail closed on refusal -------------------------------------------------

test('fail closed: FORBIDDEN on sessions.list is observation_refused, never "child not observed"', () => {
  const h = harness({ rootSessionKey: PARENT });
  h.observer.poll();
  h.answer(h.take('sessions.list'), { ok: false, error: FORBIDDEN_ADMIN });
  assert.deepEqual(h.observer.state.refusal, {
    method: 'sessions.list',
    code: 'FORBIDDEN',
    message: 'missing scope: operator.admin',
  });
  assert.equal(h.observer.summary().observation_refused.method, 'sessions.list');
  const verdict = failClosedVerdict('FAIL-candidate', { observer: h.observer });
  assert.equal(verdict.verdict, 'PARTIAL-candidate');
  assert.match(verdict.reason, /observation refused: sessions\.list FORBIDDEN missing scope: operator\.admin/);
  // A refused observer sends nothing further.
  const before = h.sent.length;
  assert.equal(h.observer.poll(), false);
  assert.equal(h.sent.length, before);
});

test('fail closed: an unknown method answer (admin caller) is also a refusal', () => {
  const refusal = observationRefusal('tasks.list', {
    ok: false,
    error: { code: 'INVALID_REQUEST', message: 'unknown method: tasks.list' },
  });
  assert.deepEqual(refusal, { method: 'tasks.list', code: 'INVALID_REQUEST', message: 'unknown method: tasks.list' });
  assert.equal(observationRefusal('chat.history', { ok: false, error: { code: 'INVALID_REQUEST', message: 'invalid chat.history params' } }), null);
  assert.equal(observationRefusal('chat.history', { ok: true, payload: {} }), null);
});

test('fail closed: a refused chat.history leaves the child unbound and the row PARTIAL', () => {
  const h = harness({ rootSessionKey: PARENT });
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow('agent:main:subagent:c1', PARENT)]) });
  h.answer(h.take('chat.history'), { ok: false, error: FORBIDDEN_ADMIN });
  assert.equal(h.observer.boundChild(NONCE).childSessionKey, null);
  assert.equal(failClosedVerdict('PASS-candidate', { observer: h.observer }).verdict, 'PARTIAL-candidate');
});

// --- binding strictness -----------------------------------------------------

test('binding: spawnedBy and the child own spawn task must both match', () => {
  const h = harness({ rootSessionKey: PARENT });
  h.observer.poll();
  h.answer(h.take('sessions.list'), {
    payload: listPayload([
      sessionRow('agent:main:subagent:other-parent', 'agent:main:someone-else'),
      sessionRow('agent:main:subagent:mine', PARENT),
    ]),
  });
  // Only the row whose own spawnedBy is the parent was taken up.
  assert.deepEqual(h.observer.records().map((r) => r.childSessionKey), ['agent:main:subagent:mine']);
  h.answer(h.take('chat.history'), {
    payload: { hasMore: false, sessionKey: 'agent:main:subagent:mine', messages: [spawnTaskMessage(`Proof nonce ${NONCE}: reply TARGET-RECEIVED`)] },
  });
  assert.equal(h.observer.boundChild(NONCE).childSessionKey, 'agent:main:subagent:mine');
  assert.equal(h.observer.boundChild(NONCE, [], { spawnedBy: 'agent:main:someone-else' }).childSessionKey, null);
});

test('binding: a nonce outside the child own spawn task never binds', () => {
  const h = harness({ rootSessionKey: PARENT });
  h.observer.poll();
  h.answer(h.take('sessions.list'), {
    payload: listPayload([sessionRow('agent:main:subagent:stale', PARENT, { label: `k6 ${NONCE}`, displayName: NONCE })]),
  });
  h.answer(h.take('chat.history'), {
    payload: {
      hasMore: false,
      sessionKey: 'agent:main:subagent:stale',
      messages: [
        spawnTaskMessage('Proof nonce R-CD-4-older-run: reply TARGET-RECEIVED'),
        { role: 'user', content: `later message mentioning ${NONCE}` },
        { role: 'assistant', content: [{ type: 'text', text: `TARGET-RECEIVED ${NONCE}` }] },
      ],
    },
  });
  // Label, display name and later messages carry the nonce; the spawn task does not.
  assert.equal(h.observer.boundChild(NONCE).childSessionKey, null);
});

test('binding: two children bound to the same row are ambiguous and bind nothing', () => {
  const h = harness({ rootSessionKey: PARENT });
  h.observer.poll();
  h.answer(h.take('sessions.list'), {
    payload: listPayload([sessionRow('agent:main:subagent:a', PARENT), sessionRow('agent:main:subagent:b', PARENT)]),
  });
  for (const key of ['agent:main:subagent:a', 'agent:main:subagent:b']) {
    h.answer(h.take('chat.history'), { payload: { hasMore: false, sessionKey: key, messages: [spawnTaskMessage(`nonce ${NONCE}`)] } });
  }
  const bound = h.observer.boundChild(NONCE);
  assert.equal(bound.childSessionKey, null);
  assert.equal(bound.ambiguous, true);
  assert.deepEqual(bound.candidates.sort(), ['agent:main:subagent:a', 'agent:main:subagent:b']);
});

test('binding: the root and requester keys are never taken as children', () => {
  const h = harness({ rootSessionKey: PARENT });
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow(PARENT, PARENT)]) });
  assert.deepEqual(h.observer.records(), []);
});

test('subagentTaskText reads only the first user message, after the marker', () => {
  assert.equal(subagentTaskText([
    { role: 'assistant', content: 'x' },
    spawnTaskMessage('THE TASK'),
    { role: 'user', content: 'second' },
  ]).startsWith('THE TASK'), true);
  // #563 item 7 required the marker. Since #593 a transcript with no marker anywhere is
  // display-stripped and its first user message is the task; a raw one still needs the marker.
  assert.equal(subagentTaskText([{ role: 'user', content: 'no marker task' }]), 'no marker task');
  assert.equal(subagentTaskText([{ role: 'user', content: 'no marker task' }, spawnTaskMessage('later')]), null);
  assert.equal(subagentTaskText([]), null);
});

// --- token exclusion (nested hops) ------------------------------------------

test('token exclusion: the delegate under hop-1 binds; hop-1 carrying both tokens does not', () => {
  const nonce = 'R-CD-MODEL-TOKEN-1791234567890-abcdefgh';
  const hop1Token = compactTaskIdentityToken('MTOK1', nonce);
  const delegateToken = compactTaskIdentityToken('MTOKD', nonce);
  const hop1 = 'agent:main:subagent:hop1';
  const delegate = 'agent:main:subagent:delegate';
  const h = harness({ rootSessionKey: PARENT, maxDepth: 2 });
  h.observer.poll();
  bindOne({
    h, requester: PARENT, key: hop1,
    task: `${hop1Token} hop-1 nonce ${nonce}. [[CONTINUE_DELEGATE: ${delegateToken} delegate nonce ${nonce} +1s | model=openai/gpt-5.6-terra]]`,
  });
  h.observer.poll();
  h.take('sessions.list'); // root page answered below with the same row
  const hop1List = h.sent.find((r) => r.method === 'sessions.list' && r.params.spawnedBy === hop1);
  assert.ok(hop1List, 'hop-1 becomes a requester at depth 2');
  hop1List.answered = true;
  h.answer(hop1List, { payload: listPayload([sessionRow(delegate, hop1, { spawnDepth: 2 })]) });
  h.answer(h.take('chat.history'), {
    payload: { hasMore: false, sessionKey: delegate, messages: [spawnTaskMessage(`[continuation:chain-hop:1] Delegated task (turn 1/200): ${delegateToken} delegate nonce ${nonce}`)] },
  });
  assert.equal(h.observer.boundChild(hop1Token, [], { spawnedBy: PARENT }).childSessionKey, hop1);
  assert.equal(h.observer.boundChildForTokenOnly(delegateToken, hop1Token, { spawnedBy: hop1 }), delegate);
  // Across all lineages the delegate token alone matches hop-1 too; exclusion removes it.
  assert.equal(h.observer.boundChild(delegateToken, [], { spawnedBy: null }).ambiguous, true);
  assert.equal(h.observer.boundChildForTokenOnly(delegateToken, hop1Token), delegate);
  // The delegate is not under the parent, so a parent-lineage query cannot return it.
  assert.equal(h.observer.boundChildForTokenOnly(delegateToken, hop1Token, { spawnedBy: PARENT }), null);
});

// --- mapped predicates ------------------------------------------------------

test('R-CD-1 / R-CD-2 optional child context: nonce in the child own spawn task under the parent', () => {
  const nonce = 'R-CD-1-1791234567890-zzzzyyyy';
  const h = harness({ rootSessionKey: PARENT });
  h.observer.poll();
  bindOne({
    h, requester: PARENT, key: 'agent:main:subagent:cd1',
    task: `[continuation:chain-hop:1] Delegated task (turn 1/200): Proof nonce ${nonce}: reply with DONE and the nonce only.`,
  });
  assert.equal(h.observer.boundChild(nonce).childSessionKey, 'agent:main:subagent:cd1');
});

test('R-CD-4: RCD4 task token binds the child; completion is the bound row status done', () => {
  const token = rCd4TaskIdentityToken(NONCE);
  const child = 'agent:main:subagent:rcd4';
  const h = harness({ rootSessionKey: PARENT });
  h.observer.poll();
  bindOne({ h, requester: PARENT, key: child, task: `[continuation:chain-hop:1] Delegated task (turn 1/200): ${token} reply with TARGET-RECEIVED` });
  assert.equal(h.observer.boundChild(NONCE, [token]).childSessionKey, child);
  assert.equal(h.observer.childCompleted(child), false, 'running is not completed');
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow(child, PARENT, { status: 'done', endedAt: 1791234590000 })]) });
  assert.equal(h.observer.childCompleted(child), true);
  assert.equal(h.observer.childTerminal(child), true);
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow(child, PARENT, { status: 'failed' })]) });
  assert.equal(h.observer.childCompleted(child), false, 'failed is terminal but not completed');
  assert.equal(h.observer.childTerminal(child), true);
});

test('R-CD-CHAINED-DEPTH-2: lineage separates child from grandchild although both carry the nonce', () => {
  const nonce = 'R-CD-CHAIN-1791234567890-qqqqwwww';
  const child = 'agent:main:subagent:depth1';
  const grandchild = 'agent:main:subagent:depth2';
  const h = harness({ rootSessionKey: PARENT, maxDepth: 2 });
  h.observer.poll();
  bindOne({ h, requester: PARENT, key: child, task: `CHILD nonce ${nonce}: call continue_delegate with task="GRANDCHILD nonce ${nonce}"` });
  h.observer.poll();
  h.take('sessions.list');
  const childList = h.sent.find((r) => r.method === 'sessions.list' && r.params.spawnedBy === child);
  childList.answered = true;
  h.answer(childList, { payload: listPayload([sessionRow(grandchild, child, { spawnDepth: 2 })]) });
  h.answer(h.take('chat.history'), { payload: { hasMore: false, sessionKey: grandchild, messages: [spawnTaskMessage(`GRANDCHILD nonce ${nonce}`)] } });
  assert.equal(h.observer.boundChild(nonce, [], { spawnedBy: PARENT }).childSessionKey, child);
  assert.equal(h.observer.boundChild(nonce, [], { spawnedBy: child }).childSessionKey, grandchild);
  assert.equal(h.observer.record(grandchild).depth, 2);
});

test('model rows: MTOOL / MDEF tokens bind the delegate child under the parent', () => {
  const nonce = 'R-CD-MODEL-TOOL-1791234567890-mmmmnnnn';
  const token = compactTaskIdentityToken('MTOOL', nonce);
  const h = harness({ rootSessionKey: PARENT });
  h.observer.poll();
  bindOne({ h, requester: PARENT, key: 'agent:main:subagent:mtool', task: `${token} Proof nonce ${nonce}: reply exactly MODEL-TOOL-CHILD ${nonce} MODEL <provider/model>` });
  assert.equal(h.observer.boundChild(nonce, [token]).childSessionKey, 'agent:main:subagent:mtool');
  assert.equal(h.observer.boundChild('R-CD-MODEL-TOOL-other', [compactTaskIdentityToken('MTOOL', 'R-CD-MODEL-TOOL-other-nonce-xyz')]).childSessionKey, null);
});

test('R-RC-2: the RRC2 token binds the delegated child', () => {
  const nonce = 'R-RC-2-1791234567890-rrrrcccc';
  const token = compactTaskIdentityToken('RRC2', nonce);
  const h = harness({ rootSessionKey: PARENT });
  h.observer.poll();
  bindOne({ h, requester: PARENT, key: 'agent:main:subagent:rc2', task: `${token} call request_compaction with reason containing the row nonce` });
  assert.equal(h.observer.boundChild(nonce, [token]).childSessionKey, 'agent:main:subagent:rc2');
});

test('R-CD-TOKEN: label + spawnedBy origin, marker + lineage delegate bind without TaskFlow IDs', () => {
  const hash = (v) => String(v).padEnd(16, '0').slice(0, 16).replace(/[^0-9a-f]/g, 'a');
  const originTitle = 'RCDT-O-0123456789abcdef';
  const delegateMarker = 'D-0123456789ab';
  const origin = 'agent:main:subagent:origin';
  const delegate = 'agent:main:subagent:token-delegate';
  const records = [
    { childSessionKey: origin, spawnedBy: PARENT, depth: 1, label: originTitle, status: 'done', lastRunId: 'run-origin', task: 'Reply exactly RCDT-HOP1-...' },
    { childSessionKey: 'agent:main:subagent:imposter', spawnedBy: 'agent:main:elsewhere', depth: 1, label: originTitle, status: 'done', lastRunId: 'run-x', task: 'x' },
    { childSessionKey: delegate, spawnedBy: origin, depth: 2, label: null, status: 'done', lastRunId: 'run-delegate', task: `[continuation:chain-hop:1] Delegated task (turn 1/200): ${delegateMarker} reply exactly RCDT-RETURN-tag` },
    { childSessionKey: 'agent:main:subagent:wrong-lineage', spawnedBy: PARENT, depth: 1, label: null, status: 'done', lastRunId: 'run-y', task: `${delegateMarker} stray` },
  ];
  const ledger = createTokenSessionLedger({ surfaceClass: 'raw-final-text' });
  observeTokenSessionLedger(ledger, { records, originTitle, delegateMarker, parentSessionKey: PARENT, hash });
  const summary = summarizeTokenSessionLedger(ledger);
  assert.equal(summary.origin_task_unique_count, 1);
  assert.equal(summary.delegate_task_unique_count, 1);
  assert.equal(summary.delegate_requester_matches_origin_child, true);
  assert.equal(summary.origin_task_status, 'completed');
  assert.equal(tokenSessionLedgerHasTerminalSessions(ledger), true);
  assert.equal(summary.origin_task_id_hash, null);
  const evidence = {
    ...summary,
    session_created: true, disposable_origin_ready: true, prompt_injected: true, send_accepted: true,
    origin_subscription_accepted: true, delegate_return_observed: true,
    task_snapshot_consistent: true, task_snapshot_stable_count: 3,
    send_run_id_hash: hash('s'), row_nonce_hash: hash('n'), attempt_id_hash: hash('a'),
    return_target_session_hash: summary.origin_child_session_hash,
    return_source_session_hash: summary.delegate_child_session_hash,
    interrupted: false,
  };
  assert.equal(classifyTokenEvidence(evidence), 'PASS-candidate');
  assert.deepEqual(tokenPartialReasons(evidence), []);
  for (const override of [
    { observer_traversals_refused: 1 },
    { delegate_requester_matches_origin_child: false },
    { delegate_task_unique_count: 2 },
    { return_source_session_hash: hash('other-child') },
    { return_target_session_hash: hash('other-origin') },
  ]) {
    assert.equal(classifyTokenEvidence({ ...evidence, ...override }), 'PARTIAL-candidate');
  }
});

test('R-CD-TOKEN traversal: pagination follows nextOffset; duplicates or a refused page void the round', () => {
  const rounds = [];
  const h = harness({ rootSessionKey: PARENT, onRoundComplete: (input, round) => rounds.push({ input, round }) });
  h.observer.poll();
  const first = h.take('sessions.list');
  h.answer(first, { payload: listPayload([sessionRow('agent:main:subagent:p1', PARENT)], { hasMore: true, nextOffset: 1 }) });
  const second = h.take('sessions.list');
  assert.equal(second.params.offset, 1);
  h.answer(second, { payload: listPayload([sessionRow('agent:main:subagent:p2', PARENT)], { hasMore: false }) });
  assert.equal(rounds.length, 1);
  assert.equal(rounds[0].round.valid, true);
  assert.deepEqual(rounds[0].input.map((r) => r.key), ['agent:main:subagent:p1', 'agent:main:subagent:p2']);

  h.observer.poll();
  const dupFirst = h.take('sessions.list');
  h.answer(dupFirst, { payload: listPayload([sessionRow('agent:main:subagent:p1', PARENT)], { hasMore: true, nextOffset: 1 }) });
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow('agent:main:subagent:p1', PARENT)]) });
  assert.equal(rounds[1].round.valid, false, 'the same child twice in one traversal is inconsistent');

  h.observer.poll();
  h.answer(h.take('sessions.list'), { ok: false, error: { code: 'UNAVAILABLE', message: 'store busy' } });
  assert.equal(rounds[2].round.valid, false);
  assert.equal(h.observer.state.refusal, null, 'a non-refusal error is recorded as an error, not a refusal');
  assert.equal(h.observer.summary().observation_errors[0].code, 'UNAVAILABLE');
  assert.equal(failClosedVerdict('PASS-candidate', { observer: h.observer }).verdict, 'PARTIAL-candidate');
});

// --- #563 review item 4: non-refusal observer errors fail closed ------------

test('item 4: a non-refusal sessions.list error makes the row PARTIAL with the error named', () => {
  const h = harness({ rootSessionKey: PARENT });
  h.observer.poll();
  h.answer(h.take('sessions.list'), { ok: false, error: { code: 'UNAVAILABLE', message: 'session store busy' } });
  assert.equal(h.observer.state.refusal, null);
  assert.deepEqual(h.observer.incomplete(), { method: 'sessions.list', code: 'UNAVAILABLE', message: 'session store busy' });
  assert.deepEqual(h.observer.summary().observation_incomplete, { method: 'sessions.list', code: 'UNAVAILABLE', message: 'session store busy' });
  const verdict = failClosedVerdict('FAIL-candidate', { observer: h.observer });
  assert.equal(verdict.verdict, 'PARTIAL-candidate', 'an observer error never ends FAIL');
  assert.match(verdict.reason, /observation incomplete: sessions\.list UNAVAILABLE session store busy/);
});

test('item 4: hasMore without a usable nextOffset is a truncated traversal, not a complete one', () => {
  const rounds = [];
  const h = harness({ rootSessionKey: PARENT, onRoundComplete: (input, round) => rounds.push(round) });
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow('agent:main:subagent:p1', PARENT)], { hasMore: true }) });
  assert.equal(rounds[0].valid, false);
  assert.equal(h.observer.incomplete().code, 'PAGINATION_TRUNCATED');
  assert.equal(failClosedVerdict('PASS-candidate', { observer: h.observer }).verdict, 'PARTIAL-candidate');
});

test('item 4: an invalid traversal (duplicate child) alone fails closed', () => {
  const h = harness({ rootSessionKey: PARENT });
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow('agent:main:subagent:d', PARENT), sessionRow('agent:main:subagent:d', PARENT)]) });
  assert.equal(h.observer.incomplete().code, 'INVALID_TRAVERSAL');
  assert.equal(failClosedVerdict('PASS-candidate', { observer: h.observer }).verdict, 'PARTIAL-candidate');
});

test('item 4: keepProvenFail keeps an authoritative FAIL and records the observer problem', () => {
  const h = harness({ rootSessionKey: PARENT });
  h.observer.poll();
  h.answer(h.take('sessions.list'), { ok: false, error: { code: 'UNAVAILABLE', message: 'later poll failed' } });
  const kept = failClosedVerdict('FAIL-candidate', { observer: h.observer, keepProvenFail: true });
  assert.equal(kept.verdict, 'FAIL-candidate');
  assert.match(kept.observerReason, /observation incomplete/);
  // It never upgrades anything else, and a preflight refusal still wins.
  assert.equal(failClosedVerdict('PASS-candidate', { observer: h.observer, keepProvenFail: true }).verdict, 'PARTIAL-candidate');
  const gate = createPreflightGate('R-CD-MODEL-TOOL');
  gate.observe(helloOk(['sessions.send']));
  assert.equal(failClosedVerdict('FAIL-candidate', { gate, observer: h.observer, keepProvenFail: true }).verdict, 'PARTIAL-candidate');
});

// --- #563 review item 3: history race --------------------------------------

test('item 3: a transcript read that lands before the spawn message is retried until bound', () => {
  const timers = [];
  const h = harness({ rootSessionKey: PARENT, schedule: (ms, fn) => timers.push({ ms, fn }), maxHistoryAttempts: 4 });
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow('agent:main:subagent:race', PARENT)]) });
  // First read: the spawn message is not persisted yet.
  h.answer(h.take('chat.history'), { payload: { hasMore: false, sessionKey: 'agent:main:subagent:race', messages: [] } });
  assert.equal(h.observer.boundChild(NONCE).childSessionKey, null);
  assert.equal(timers.length, 1, 'one bounded retry is scheduled');
  assert.equal(timers[0].ms, 2000);
  timers.shift().fn();
  h.answer(h.take('chat.history'), { payload: { hasMore: false, sessionKey: 'agent:main:subagent:race', messages: [spawnTaskMessage(`nonce ${NONCE}`)] } });
  assert.equal(h.observer.boundChild(NONCE).childSessionKey, 'agent:main:subagent:race');
  assert.equal(h.observer.summary().observer_history_retries, 1);
  assert.equal(h.observer.record('agent:main:subagent:race').historyAttempts, 2);
});

test('item 3: a failed transcript read that later succeeds is recovered, not an incomplete observation', () => {
  const timers = [];
  const h = harness({ rootSessionKey: PARENT, schedule: (ms, fn) => timers.push(fn) });
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow('agent:main:subagent:flaky', PARENT)]) });
  h.answer(h.take('chat.history'), { ok: false, error: { code: 'UNAVAILABLE', message: 'transcript busy' } });
  assert.equal(h.observer.incomplete().code, 'UNAVAILABLE');
  timers.shift()();
  h.answer(h.take('chat.history'), { payload: { hasMore: false, sessionKey: 'agent:main:subagent:flaky', messages: [spawnTaskMessage(`nonce ${NONCE}`)] } });
  assert.equal(h.observer.incomplete(), null);
  assert.equal(h.observer.boundChild(NONCE).childSessionKey, 'agent:main:subagent:flaky');
});

test('item 3: retries are bounded; an exhausted unbound child fails closed', () => {
  const timers = [];
  const h = harness({ rootSessionKey: PARENT, schedule: (ms, fn) => timers.push(fn), maxHistoryAttempts: 2 });
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow('agent:main:subagent:never', PARENT)]) });
  h.answer(h.take('chat.history'), { payload: { hasMore: false, sessionKey: 'agent:main:subagent:never', messages: [] } });
  timers.shift()();
  h.answer(h.take('chat.history'), { payload: { hasMore: false, sessionKey: 'agent:main:subagent:never', messages: [] } });
  assert.equal(timers.length, 0, 'no retry beyond the cap');
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow('agent:main:subagent:never', PARENT)]) });
  assert.equal(h.sent.filter((r) => r.method === 'chat.history').length, 2, 'a later poll does not exceed the cap');
  assert.deepEqual(h.observer.summary().observer_history_unbound, [{ attempts: 2, exhausted: true, paging: null }]);
  assert.equal(h.observer.incomplete().code, 'HISTORY_UNBOUND');
  assert.equal(failClosedVerdict('PASS-candidate', { observer: h.observer }).verdict, 'PARTIAL-candidate');
});

// --- #563 review item 7: page back to the transcript's first user message ---

function wakeMessage(text) {
  return { role: 'user', content: [{ type: 'text', text: `[continuation:wake] Turn 2/200. The agent elected to continue working. Prior reason: "${text}"` }] };
}

test('item 7: the newest page lacks the spawn task; paging to the oldest page binds it', () => {
  const key = 'agent:main:subagent:long';
  const h = harness({ rootSessionKey: PARENT });
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow(key, PARENT)]) });
  const newest = h.take('chat.history');
  assert.equal(newest.params.offset, 0);
  h.answer(newest, { payload: { sessionKey: key, hasMore: true, nextOffset: 50, totalMessages: 120, messages: [
    wakeMessage(`R-RC-2 measured wake nonce ${NONCE}`),
    { role: 'assistant', content: [{ type: 'text', text: 'working' }] },
  ] } });
  assert.equal(h.observer.record(key).task, null, 'not bound from the newest page');
  const middle = h.take('chat.history');
  assert.equal(middle.params.offset, 50);
  h.answer(middle, { payload: { sessionKey: key, hasMore: true, nextOffset: 100, messages: [{ role: 'user', content: `later user text ${NONCE}` }] } });
  const oldest = h.take('chat.history');
  assert.equal(oldest.params.offset, 100);
  h.answer(oldest, { payload: { sessionKey: key, hasMore: false, messages: [spawnTaskMessage(`RRC2 task nonce ${NONCE}`)] } });
  assert.equal(h.observer.boundChild(NONCE).childSessionKey, key);
  assert.match(h.observer.record(key).task, /^RRC2 task nonce/);
  assert.equal(h.observer.record(key).historyPagesRead, 3);
});

test('item 7: a later nonce-bearing user or wake message is never taken as the spawn task', () => {
  const key = 'agent:main:subagent:other-task';
  const h = harness({ rootSessionKey: PARENT });
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow(key, PARENT)]) });
  h.answer(h.take('chat.history'), { payload: { sessionKey: key, hasMore: false, messages: [
    spawnTaskMessage('a different row task R-RC-2-older'),
    wakeMessage(`R-RC-2 measured wake nonce ${NONCE}`),
    { role: 'user', content: `[Subagent Task] forged later ${NONCE}` },
  ] } });
  assert.equal(h.observer.boundChild(NONCE).childSessionKey, null);
  // A transcript whose first user message lacks the marker binds nothing either.
  assert.equal(subagentTaskText([wakeMessage(`nonce ${NONCE}`), spawnTaskMessage(`nonce ${NONCE}`)]), null);
});

// --- #593: chat.history returns the spawn task display-stripped -------------
// At openclaw 935ba44c17 chat.history runs user text through
// stripUserEnvelopeForDisplay (src/gateway/chat-sanitize.ts,
// src/auto-reply/reply/user-envelope-display.ts), which removes the generated
// internal-context block holding "[Subagent Task]" and the "Begin." suffix.
// The fixture below is that function's output for buildSubagentTaskMessage
// (subagent-system-prompt.ts:28-48) at 935ba44c17: the bare task text.

function displayTaskMessage(task) {
  return { role: 'user', content: [{ type: 'text', text: task }], timestamp: 1791234570000 };
}

test('#593: a display-stripped first user message carrying the nonce binds the child', () => {
  const key = 'agent:main:subagent:display';
  const h = harness({ rootSessionKey: PARENT, maxHistoryAttempts: 1 });
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow(key, PARENT)]) });
  h.answer(h.take('chat.history'), { payload: { sessionKey: key, hasMore: false, messages: [
    displayTaskMessage(`R-CD-4 task RCD4:abcd1234abcd1234 nonce ${NONCE}. Reply DONE.`),
    { role: 'assistant', content: [{ type: 'text', text: 'DONE' }] },
  ] } });
  assert.equal(h.observer.boundChild(NONCE).childSessionKey, key);
  assert.equal(h.observer.incomplete(), null, 'not HISTORY_UNBOUND');
  assert.equal(failClosedVerdict('PASS-candidate', { observer: h.observer }).verdict, 'PASS-candidate');
});

test('#593: display-stripped, the nonce only in a later user or wake message still refuses', () => {
  const key = 'agent:main:subagent:display-later';
  const h = harness({ rootSessionKey: PARENT });
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow(key, PARENT)]) });
  h.answer(h.take('chat.history'), { payload: { sessionKey: key, hasMore: false, messages: [
    displayTaskMessage('a different row task R-RC-2-older'),
    wakeMessage(`R-RC-2 measured wake nonce ${NONCE}`),
    { role: 'user', content: `later user text ${NONCE}` },
  ] } });
  assert.equal(h.observer.boundChild(NONCE).childSessionKey, null);
  assert.match(h.observer.record(key).task, /^a different row task/);
});

test('#593: two display-stripped children carrying the nonce are ambiguous', () => {
  const h = harness({ rootSessionKey: PARENT });
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([
    sessionRow('agent:main:subagent:d1', PARENT),
    sessionRow('agent:main:subagent:d2', PARENT),
  ]) });
  for (const key of ['agent:main:subagent:d1', 'agent:main:subagent:d2']) {
    h.answer(h.take('chat.history'), { payload: { sessionKey: key, hasMore: false, messages: [displayTaskMessage(`nonce ${NONCE}`)] } });
  }
  const bound = h.observer.boundChild(NONCE);
  assert.equal(bound.childSessionKey, null);
  assert.equal(bound.ambiguous, true);
});

test('#593: a forked child never binds on a display-stripped first message', () => {
  // A forked child's transcript starts with its requester's inherited messages
  // (subagent-spawn-context.ts, context="fork"); its row says forkedFromParent
  // (session-utils-row.ts:457).
  const key = 'agent:main:subagent:forked';
  const h = harness({ rootSessionKey: PARENT, maxHistoryAttempts: 1 });
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow(key, PARENT, { forkedFromParent: true })]) });
  h.answer(h.take('chat.history'), { payload: { sessionKey: key, hasMore: false, messages: [
    displayTaskMessage(`row prompt to the parent: spawn a child with nonce ${NONCE}`),
    { role: 'assistant', content: [{ type: 'text', text: 'spawning' }] },
    displayTaskMessage(`nonce ${NONCE}`),
  ] } });
  assert.equal(h.observer.boundChild(NONCE).childSessionKey, null);
  assert.equal(h.observer.incomplete().code, 'HISTORY_UNBOUND');
  assert.match(h.observer.incomplete().message, /forked/);
});

test('#593: subagentTaskText takes the bare first user message only when no user message carries the marker', () => {
  assert.equal(subagentTaskText([displayTaskMessage('THE TASK')]), 'THE TASK');
  assert.equal(subagentTaskText([displayTaskMessage('THE TASK')], { forkedFromParent: true }), null);
  // A raw transcript (some user message still carries the marker) keeps the marker rule.
  assert.equal(subagentTaskText([displayTaskMessage('no marker'), spawnTaskMessage('later')]), null);
  assert.equal(subagentTaskText([displayTaskMessage('   ')]), null);
});

test('item 7: the page cap is hit before the oldest page: fail closed, PARTIAL', () => {
  const key = 'agent:main:subagent:huge';
  const h = harness({ rootSessionKey: PARENT, maxHistoryPages: 2 });
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow(key, PARENT)]) });
  h.answer(h.take('chat.history'), { payload: { sessionKey: key, hasMore: true, nextOffset: 50, messages: [] } });
  h.answer(h.take('chat.history'), { payload: { sessionKey: key, hasMore: true, nextOffset: 100, messages: [] } });
  assert.equal(h.sent.filter((r) => r.method === 'chat.history').length, 2, 'no third page');
  assert.equal(h.observer.incomplete().code, 'HISTORY_PAGING_CAP');
  const verdict = failClosedVerdict('PASS-candidate', { observer: h.observer });
  assert.equal(verdict.verdict, 'PARTIAL-candidate');
  assert.match(verdict.reason, /observation incomplete: chat\.history HISTORY_PAGING_CAP/);
  // A later poll does not restart a failed paging walk.
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow(key, PARENT)]) });
  assert.equal(h.sent.filter((r) => r.method === 'chat.history').length, 2);
});

test('item 7: paging unavailable (no hasMore) or a non-advancing cursor fails closed', () => {
  const h = harness({ rootSessionKey: PARENT });
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow('agent:main:subagent:a', PARENT), sessionRow('agent:main:subagent:b', PARENT)]) });
  h.answer(h.take('chat.history'), { payload: { sessionKey: 'agent:main:subagent:a', messages: [spawnTaskMessage(`nonce ${NONCE}`)] } });
  assert.equal(h.observer.record('agent:main:subagent:a').task, null, 'no hasMore: first user message unproven');
  assert.equal(h.observer.incomplete().code, 'HISTORY_PAGING_UNAVAILABLE');
  h.answer(h.take('chat.history'), { payload: { sessionKey: 'agent:main:subagent:b', hasMore: true, nextOffset: 0, messages: [] } });
  assert.ok(h.observer.state.errors.some((e) => e.code === 'HISTORY_PAGING_TRUNCATED'));
  assert.equal(failClosedVerdict('PASS-candidate', { observer: h.observer }).verdict, 'PARTIAL-candidate');
});

// --- #563 review item 2: event path never bypasses lineage or ambiguity -----

test('item 2: an event-path candidate alone binds nothing', () => {
  const r = reconcileChildIdentity({ observerBinding: { childSessionKey: null, ambiguous: false }, eventCandidates: ['agent:main:subagent:evt'] });
  assert.equal(r.childSessionKey, null);
  assert.equal(r.conflict, false);
  assert.match(r.reason, /awaits observer lineage binding/);
});

test('item 2: observer ambiguity is not masked by an event naming one of the children', () => {
  const h = harness({ rootSessionKey: PARENT });
  h.observer.poll();
  h.answer(h.take('sessions.list'), { payload: listPayload([sessionRow('agent:main:subagent:a', PARENT), sessionRow('agent:main:subagent:b', PARENT)]) });
  for (const key of ['agent:main:subagent:a', 'agent:main:subagent:b']) {
    h.answer(h.take('chat.history'), { payload: { hasMore: false, sessionKey: key, messages: [spawnTaskMessage(`nonce ${NONCE}`)] } });
  }
  const r = reconcileChildIdentity({ observerBinding: h.observer.boundChild(NONCE), eventCandidates: ['agent:main:subagent:a'] });
  assert.equal(r.childSessionKey, null);
  assert.equal(r.conflict, true);
});

test('item 2: event and observer disagreeing, or two event children, is a conflict', () => {
  assert.equal(reconcileChildIdentity({ observerBinding: 'agent:main:subagent:obs', eventCandidates: ['agent:main:subagent:evt'] }).conflict, true);
  assert.equal(reconcileChildIdentity({ observerBinding: 'agent:main:subagent:obs', eventCandidates: ['agent:main:subagent:obs', 'agent:main:subagent:evt'] }).conflict, true);
  const agree = reconcileChildIdentity({ observerBinding: { childSessionKey: 'agent:main:subagent:obs', ambiguous: false }, eventCandidates: ['agent:main:subagent:obs'] });
  assert.deepEqual(agree, { childSessionKey: 'agent:main:subagent:obs', conflict: false, reason: null });
  assert.equal(reconcileChildIdentity({ observerBinding: 'agent:main:subagent:obs' }).childSessionKey, 'agent:main:subagent:obs');
});

test('item 2: event-path child keys reach only the cross-check in every bound-child row', () => {
  const rows = {
    'r-rc-2-delegate-request-compaction.js': /event_child_candidates\.push\(eventChildSessionKey\)/,
    'r-cd-model-default.js': /event_child_candidates\.push\(eventChild\)/,
    'r-cd-model-tool.js': /event_child_candidates\.push\(eventChild\)/,
    'r-cd-model-token.js': /noteEventCandidate\(evidence\.event_child_candidates, childSessionKeyForTokenOnly\(eventData, delegateToken, hop1Token\)\)/,
    'r-cd-model-chained-alt.js': /event_depth_2_candidates\.push\(eventDepth2\)/,
    'r-cd-4-target-session-key.js': /event_child_candidates\.push\(observedChild\)/,
    'r-cd-chained-depth-2.js': /event_child_candidates\.push\(eventChild\)/,
  };
  for (const [file, eventPush] of Object.entries(rows)) {
    const source = readFileSync(path.join(root, 'scenarios', file), 'utf8');
    assert.match(source, eventPush, `${file} records event candidates`);
    if (file !== 'r-cd-chained-depth-2.js') assert.match(source, /reconcileChildIdentity\(/, `${file} reconciles`);
    assert.match(source, /child_identity_conflict|child_session_ambiguous = true|chain_identity_conflict/, `${file} fails closed on conflict`);
    // No event-derived key is assigned as the bound child directly.
    assert.doesNotMatch(source, /child_session_key = observedChildSessionKey/, file);
    assert.doesNotMatch(source, /hop1_child_session_key = eventData\.childSessionKey/, file);
    assert.doesNotMatch(source, /if \(eventData\.childSessionKey\) evidence\.depth_1_child_observed = true/, file);
    assert.doesNotMatch(source, /observeChainSession\(childSessionKeyForRow\(eventData/, file);
  }
});

// --- a run that changes while a purposeful read is answered -------------------
// Live answer of openclaw 14886adc89, R-CD-3 attempt 20261226T203226Z: the
// observer stopped on it 76 ms before the lifeboat's return was delivered.
const CHANGED_RUN = {
  code: 'UNAVAILABLE',
  message: 'session run changed while reading history; reload the conversation',
};
const LIFEBOAT = 'agent:main:subagent:continuation-5606c9b2';

function changedRunHarness({ withSchedule = true, ...options } = {}) {
  const sent = [];
  const timers = [];
  const observer = createChildObserver({ rootSessionKey: PARENT, ...options });
  observer.attach(
    (method, params) => {
      sent.push({ id: `req-${sent.length + 1}`, method, params });
      return sent.at(-1).id;
    },
    withSchedule ? (delayMs, fn) => timers.push({ delayMs, fn }) : null,
  );
  const answer = (classified) => {
    const claimed = observer.claim({ type: 'res', id: sent.at(-1).id });
    return { claimed, messages: observer.handle(claimed, { kind: 'response', ...classified }) };
  };
  return { observer, sent, timers, answer };
}

test('a purposeful read answered "run changed" is asked again unchanged and then answers', () => {
  const { observer, sent, timers, answer } = changedRunHarness();
  observer.refreshHistory(LIFEBOAT, 100, 'lifeboat');
  assert.equal(answer({ ok: false, error: CHANGED_RUN }).messages, null);
  assert.equal(observer.failClosedReason(), null, 'the row may keep observing');
  assert.equal(sent.length, 1, 'nothing is sent before the delay');
  assert.equal(timers.length, 1);
  assert.ok(timers[0].delayMs > 0);

  timers.shift().fn();
  assert.deepEqual(sent[1].params, sent[0].params);
  const messages = [{ role: 'assistant', content: 'report' }];
  const second = answer({ ok: true, payload: { messages } });
  assert.equal(second.claimed.purpose, 'lifeboat');
  assert.equal(second.claimed.childSessionKey, LIFEBOAT);
  assert.deepEqual(second.messages, messages);
  assert.equal(failClosedVerdict('PASS-candidate', { observer }).verdict, 'PASS-candidate');
  assert.deepEqual(observer.summary().observation_changed_run_reads, [
    { childSessionKey: LIFEBOAT, purpose: 'lifeboat', rereads: 1, answered: true },
  ]);
});

test('a changed-run read still open when the row is judged makes it PARTIAL', () => {
  const { observer, answer } = changedRunHarness();
  observer.refreshHistory(LIFEBOAT, 100, 'lifeboat');
  answer({ ok: false, error: CHANGED_RUN });
  const verdict = failClosedVerdict('PASS-candidate', { observer });
  assert.equal(verdict.verdict, 'PARTIAL-candidate');
  assert.match(verdict.reason, /lifeboat.*still unanswered/);
});

test('changed-run re-reads are bounded and then fail closed', () => {
  const { observer, sent, timers, answer } = changedRunHarness({ maxChangedRunRereads: 2 });
  observer.refreshHistory(LIFEBOAT, 100, 'lifeboat');
  answer({ ok: false, error: CHANGED_RUN });
  timers.shift().fn();
  answer({ ok: false, error: CHANGED_RUN });
  timers.shift().fn();
  answer({ ok: false, error: CHANGED_RUN });
  assert.equal(sent.length, 3);
  assert.equal(timers.length, 0);
  assert.match(observer.failClosedReason(), /UNAVAILABLE session run changed/);
});

test('no other failure of a purposeful read is asked again', () => {
  for (const error of [
    { code: 'UNAVAILABLE', message: 'gateway is draining' },
    { code: 'INVALID_REQUEST', message: CHANGED_RUN.message },
    { code: 'FORBIDDEN', message: 'missing scope: operator.read' },
  ]) {
    assert.equal(isChangedRunHistoryRead(error), false);
    const { observer, timers, answer } = changedRunHarness();
    observer.refreshHistory(LIFEBOAT, 100, 'lifeboat');
    answer({ ok: false, error });
    assert.equal(timers.length, 0, error.message);
    assert.ok(observer.failClosedReason(), error.message);
  }
});

test('without a schedule a changed-run read fails closed as before', () => {
  const { observer, answer } = changedRunHarness({ withSchedule: false });
  observer.refreshHistory(LIFEBOAT, 100, 'lifeboat');
  answer({ ok: false, error: CHANGED_RUN });
  assert.match(observer.failClosedReason(), /UNAVAILABLE/);
});
