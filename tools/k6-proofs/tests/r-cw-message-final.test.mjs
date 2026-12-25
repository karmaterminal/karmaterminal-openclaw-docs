// R-CW-MESSAGE-FINAL (docs#645): a continuation elected in a turn that is
// answered only through `message` must survive the end of that turn, exactly once.
//
// The rows follow openclaw ccac823b, as emeric's seat recorded them: a direct
// continuation call with a scheduled result, then a script (exec) with a nested
// `message` that carries parentToolCallId. The "dropped" rounds have the shape
// karmaterminal/openclaw#1687 and karmaterminal/openclaw#1690 share: all of
// that, and no wake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractEvidence } from '../scripts/extract-k6-evidence.mjs';
import { gradeRound, gradeRow, readDelegates, readHistory } from '../lib/message-final-round.mjs';
import { runK6Scenario } from './helpers/k6-node-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const N = 'R-CW-MESSAGE-FINAL-1-abc-1';
const TOKEN = 'a1b2c3d4e5f6';
const at = (runId) => ({ __openclaw: { runId } });
const user = (text) => ({ role: 'user', content: [{ type: 'text', text }] });
const say = (text, runId) => ({ role: 'assistant', content: [{ type: 'text', text }], ...at(runId) });
const call = (id, name, args, runId, parentToolCallId) => ({ role: 'assistant', content: [{ type: 'toolCall', id, name, arguments: args, ...(parentToolCallId ? { parentToolCallId } : {}) }], ...at(runId) });
const result = (toolCallId, toolName, body, runId, isError = false) => ({ role: 'toolResult', toolCallId, toolName, isError, content: [{ type: 'text', text: JSON.stringify(body) }], ...at(runId) });
const REPLY = { api: 'openclaw-transcript', provider: 'openclaw', model: 'delivery-mirror' };
/** The product's own row for a delivered message reply. */
const deliveredRow = (toolCallId, text, final = true) => ({ role: 'assistant', content: [{ type: 'text', text }], ...REPLY, openclawDeliveryMirror: { kind: 'message-tool-source-reply', final, toolCallId } });
/** A `message` send as the transcript shows it: call, delivery record, result. */
const send = (id, text, runId, parent) => [call(id, 'message', { action: 'send', message: text }, runId, parent), deliveredRow(id, text), result(id, 'message', { ok: true }, runId)];
const interrupted = { role: 'toolResult', toolCallId: 'call_s', toolName: 'exec', isError: false, content: [{ type: 'text', text: "Code Mode interrupted after message ended the turn. The script's final outcome is unknown." }] };
const finished = result('call_s', 'exec', { status: 'completed' }, 'run-d');
const wake = (n) => user(`[continuation:wake] Turn 1/200. Prior reason: "k6-proof-R-CW-MESSAGE-FINAL-${n}"`);

/** The dispatch turn. `patch` swaps single rows to build the refused shapes. */
function turn(kind, { n = N, final = {}, parent = null, messageParent = 'call_s', status = 'scheduled', messageFirst = false, record, scriptResult = interrupted, messageError = false, messageResult = true } = {}) {
  const tool = kind === 'work' ? 'continue_work' : 'continue_delegate';
  const args = kind === 'work' ? { reason: `k6-proof-R-CW-MESSAGE-FINAL-${n}`, delaySeconds: 5 } : { task: `CWMF-CHILD ${n} TOKEN <that token>`, delaySeconds: 5 };
  const elect = [call('call_c', tool, args, 'run-d', parent), result('call_c', tool, { status }, 'run-d')];
  const message = [call('exec-2', 'message', { action: 'send', message: `CWMF-FINAL ${n}`, ...final }, 'run-d', messageParent),
    ...(record === null ? [] : [record ?? deliveredRow('exec-2', `CWMF-FINAL ${n}`)]),
    ...(messageResult ? [result('exec-2', 'message', { ok: !messageError }, 'run-d', messageError)] : [])];
  const script = [call('call_s', 'exec', { code: '…' }, 'run-d'), ...message, ...(scriptResult ? [scriptResult] : [])];
  return [user(`[k6-proof-harness] ${n}`), ...(messageFirst ? [...script, ...elect] : [...elect, ...script])];
}
const woke = (n = N, runId = 'run-w') => [wake(n), ...send(`m-${runId}`, `CWMF-WOKE ${n}`, runId)];
const child = (n = N) => [user('task'), say(`CWMF-CHILD ${n} TOKEN ${TOKEN}`, 'run-c')];
const returned = (runId = 'run-r', n = N) => [user('[internal] result'), ...send(`m-${runId}`, `CWMF-RETURN ${n} TOKEN ${TOKEN}`, runId)];
const work = (parent, settled = true) => gradeRound({ kind: 'work', nonce: N, parent, settled });
const delegate = (parent, children, settled = true) => gradeRound({ kind: 'delegate', nonce: N, parent, children, settled });

test('a scheduled continue_work whose wake never comes fails the round (the seat fault)', () => {
  assert.deepEqual(work(turn('work')), { kind: 'work', election: 'exercised', interrupted: true, wakes: 0, folded: 0, answered: 0, verdict: 'FAIL', reason: 'the scheduled wake never came' });
});

test('a missing wake is only a failure once the watch window has passed', () => {
  assert.equal(work(turn('work'), false).verdict, 'PENDING');
  assert.equal(work([...turn('work'), ...woke()], false).verdict, 'PENDING');
});

test('exactly one answered wake passes, by message or by text', () => {
  assert.equal(work([...turn('work'), ...woke()]).verdict, 'PASS');
  assert.equal(work([...turn('work'), wake(N), say(`CWMF-WOKE ${N}`, 'run-w')]).verdict, 'PASS');
});

test('a second wake fails the round at once', () => {
  const twice = [...turn('work'), ...woke(), ...woke(N, 'run-x')];
  assert.equal(work(twice, false).verdict, 'FAIL');
  assert.equal(work(twice).reason, '2 wakes for one continue_work');
});

test('a wake nobody answered, another round\'s wake, and a folded wake all fail', () => {
  assert.equal(work([...turn('work'), wake(N)]).reason, 'the wake turn never answered');
  assert.equal(work([...turn('work'), ...woke('R-CW-MESSAGE-FINAL-1-abc-2')]).reason, 'the scheduled wake never came');
  assert.equal(work([...turn('work'), user(`[system:continuation-note] ${N}`)]).reason, 'the wake was folded into another run');
});

test('a folded wake beside an answered one fails the round, in either order', () => {
  const folded = user(`[system:continuation-note] It was folded into this turn. Reason: "k6-proof-R-CW-MESSAGE-FINAL-${N}"`);
  for (const after of [[folded, ...woke()], [...woke(), folded]]) {
    for (const settled of [true, false]) {
      const graded = work([...turn('work'), ...after], settled);
      assert.deepEqual([graded.wakes, graded.answered, graded.folded, graded.verdict], [1, 1, 1, 'FAIL']);
      assert.equal(graded.reason, 'one wake came, and another was folded into another run');
    }
  }
  assert.equal(work([...turn('work'), ...woke(), user('[system:continuation-note] for another round')]).verdict, 'PASS');
});

/** The product's stand-ins for a row it left out (openclaw src/gateway/chat-history-budget.ts). */
const oversized = (role) => ({ role, content: [{ type: 'text', text: '[chat.history omitted: message too large]' }], __openclaw: { truncated: true, reason: 'oversized' } });
const unavailable = { role: 'assistant', content: [{ type: 'text', text: '[chat.history unavailable: chat history too large to display; the full history is preserved on disk]' }] };
const cut = { role: 'user', content: [{ type: 'text', text: 'start\n...(truncated)...' }], __openclaw: { truncated: true, reason: 'display-cap' } };

test('a history answer is complete only with no older page and every row shown in full', () => {
  const messages = [...turn('work'), ...woke()];
  assert.deepEqual(readHistory({ messages, hasMore: false }), { messages, complete: true });
  assert.equal(readHistory({ messages: [...messages, { ...oversized('toolResult'), toolCallId: 'x' }], hasMore: false }).complete, true);
  for (const payload of [{ messages }, { messages, hasMore: true, nextOffset: 200 }, ...[oversized('user'), oversized('assistant'), unavailable, cut, null, 'row', {}].map((row) => ({ messages: [...messages, row], hasMore: false }))]) {
    assert.equal(readHistory(payload).complete, false, JSON.stringify(payload).slice(-160));
    assert.ok(readHistory(payload).messages);
  }
  for (const payload of [null, undefined, {}, { hasMore: false }, { messages: {}, hasMore: false }]) assert.deepEqual(readHistory(payload), { messages: null, complete: false });
});

test('a list of delegates is complete only with no next page and no row it cannot place', () => {
  const own = { key: 'c1', spawnedBy: 'p' };
  assert.deepEqual(readDelegates({ sessions: [own], hasMore: false }, 'p'), { keys: ['c1'], complete: true });
  assert.deepEqual(readDelegates({ sessions: [], hasMore: false }, 'p'), { keys: [], complete: true });
  for (const sessions of [[own, { key: 'c2' }], [own, { key: 'c2', spawnedBy: 'q' }], [own, { spawnedBy: 'p' }], [own, null]]) {
    assert.deepEqual(readDelegates({ sessions, hasMore: false }, 'p'), { keys: ['c1'], complete: false });
  }
  assert.deepEqual(readDelegates({ sessions: [own], hasMore: true, nextOffset: 20 }, 'p'), { keys: ['c1'], complete: false });
  assert.deepEqual(readDelegates({ sessions: [own] }, 'p'), { keys: ['c1'], complete: false });
  for (const payload of [null, {}, { sessions: {}, hasMore: false }]) assert.deepEqual(readDelegates(payload, 'p'), { keys: [], complete: false });
});

for (const [name, parent, reason] of [
  ['a plain-text answer', [...turn('work').slice(0, 3), say(`CWMF-FINAL ${N}`, 'run-d')], /did not go out as message/],
  ['a continuation called inside a script', turn('work', { parent: 'call_s' }), /inside a script, not directly/],
  ['a final message called directly', turn('work', { messageParent: null }), /not sent from inside a script/],
  ['a turn that also answers in plain text', [...turn('work'), say('Done.', 'run-d')], /also answered in plain text/],
  ['message before the election', turn('work', { messageFirst: true }), /sent before continue_work/],
  ['a progress message', turn('work', { final: { final: false } }), /marked as progress/],
  ['a final send that failed', turn('work', { messageError: true, record: null }), /was not delivered/],
  ['a final send whose result is an error, whatever was saved', turn('work', { messageError: true }), /was not delivered/],
  ['a final send that left no delivery record', turn('work', { record: null }), /was not delivered/],
  ['a send with neither a result nor a record', turn('work', { record: null, messageResult: false }), /was not delivered/],
  ['a delivery record for another call', turn('work', { record: deliveredRow('exec-9', 'x') }), /was not delivered/],
  ['a reply that was not delivered as final', turn('work', { record: deliveredRow('exec-2', 'x', false) }), /not as the final reply/],
  ['an election that was refused', turn('work', { status: 'rejected' }), /not "scheduled"/],
]) {
  test(`${name} is not exercised: neither a pass nor a failure`, () => {
    const graded = work([...parent, ...woke()]);
    assert.equal(graded.verdict, 'NOT-EXERCISED');
    assert.match(graded.reason, reason);
  });
}

test('a wake answer that was not delivered is not an answer', () => {
  const failed = [wake(N), call('m-w', 'message', { action: 'send', message: `CWMF-WOKE ${N}` }, 'run-w'), result('m-w', 'message', { ok: false }, 'run-w', true)];
  assert.equal(work([...turn('work'), ...failed]).reason, 'the wake turn never answered');
  assert.equal(work([...turn('work'), ...failed.slice(0, 2)]).reason, 'the wake turn never answered');
});

test('a return that was not delivered is not a return, and one delivered return is counted once', () => {
  const [note, attempt] = returned();
  assert.equal(delegate([...turn('delegate'), note, attempt], [child()]).returns, 0);
  assert.equal(delegate([...turn('delegate'), ...returned()], [child()]).returns, 1);
});

test('a round knows whether the reply interrupted the script', () => {
  const missing = { ...interrupted, isError: true, content: [{ type: 'text', text: 'no result toolCallId=call_s; toolName=exec' }] };
  for (const [scriptResult, expected] of [[interrupted, true], [missing, true], [null, true], [finished, false]]) {
    assert.equal(work([...turn('work', { scriptResult }), ...woke()]).interrupted, expected);
  }
});

test('a delegate that never starts fails; one bound return passes; two fail', () => {
  assert.equal(delegate(turn('delegate'), []).reason, 'the scheduled delegate never started');
  assert.equal(delegate(turn('delegate'), [child()]).reason, 'the delegate finished and its return never came');
  assert.equal(delegate([...turn('delegate'), ...returned()], [child()]).verdict, 'PASS');
  assert.equal(delegate([...turn('delegate'), ...returned(), ...returned('run-q')], [child()], false).reason, '2 returns for one continue_delegate');
  assert.equal(delegate(turn('delegate'), [child(), child()]).reason, '2 delegates for one continue_delegate');
});

test('a return with a token the child never minted is not a return', () => {
  const other = [user('x'), say(`CWMF-RETURN ${N} TOKEN zzzzzzzzzzzz`, 'run-r')];
  assert.equal(delegate([...turn('delegate'), ...other], [child()]).verdict, 'FAIL');
});

test('the row: one failed round outweighs the passing ones, and a short count is PARTIAL', () => {
  const pass = (kind, raced = true) => ({ kind, verdict: 'PASS', interrupted: raced });
  const need = { minWork: 2, minDelegate: 1 };
  assert.equal(gradeRow([pass('work'), pass('work'), pass('delegate')], need).verdict, 'PASS-candidate');
  assert.equal(gradeRow([pass('work'), { kind: 'work', verdict: 'FAIL', reason: 'x' }, pass('delegate')], need).verdict, 'FAIL-candidate');
  assert.equal(gradeRow([pass('work'), { kind: 'work', verdict: 'NOT-EXERCISED' }, pass('delegate')], need).verdict, 'PARTIAL-candidate');
  // Every round passed, but no reply ever cut a script short: the fault had no chance to show.
  assert.match(gradeRow([pass('work', false), pass('work', false), pass('delegate')], need).reason, /no work round had its script interrupted/);
  assert.equal(gradeRow([pass('work', false), pass('work'), pass('delegate')], need).verdict, 'PASS-candidate');
  assert.equal(gradeRow([], need).verdict, 'PARTIAL-candidate');
});

/**
 * A gateway for whole rounds. `dropAt` is the 1-based work round whose wake is lost. `refuse(read)` says
 * whether a read is refused: { method, child, nth } with nth counted per method and session. `secondWakeAt`
 * is the nth read of a work session from which its transcript shows a second wake. `answer(read, payload)` may
 * change what a read gets, and `silent(frame, read)` is asked for every request: true and it is never answered,
 * 'late' and its answer comes only with the next poll's.
 */
function gateway({ dropAt = 0, answer = (_read, payload) => payload, silent = () => false, visibleReplies = 'message_tool', configOk = true, refuse = () => false, secondWakeAt = Infinity }) {
  const sessions = {};
  const reads = {};
  const nth = (key) => { reads[key] = (reads[key] || 0) + 1; return reads[key]; };
  let works = 0;
  let late = [];
  let read = null;
  const respond = (frame) => {
    const ok = (payload) => [{ type: 'res', id: frame.id, ok: true, payload }];
    const p = frame.params || {};
    switch (frame.method) {
      case 'connect': return ok({ type: 'hello-ok', features: { methods: [] } });
      case 'config.get': return configOk ? ok({ config: { messages: visibleReplies ? { visibleReplies } : {} } }) : [{ type: 'res', id: frame.id, ok: false, error: { code: 'INVALID_REQUEST', message: 'missing scope' } }];
      case 'sessions.create': return ok({ key: `agent:main:${p.key}` });
      case 'sessions.send': {
        const n = /CWMF-FINAL (\S+?)"/.exec(p.message)[1];
        const kind = p.message.includes('the tool continue_work') ? 'work' : 'delegate';
        works += kind === 'work' ? 1 : 0;
        const head = [user(p.message), ...turn(kind, { n }).slice(1)];
        sessions[p.key] = { kind, n, rows: kind === 'work' ? [...head, ...(works === dropAt ? [] : woke(n))] : [...head, ...returned('run-r', n)] };
        if (kind === 'delegate') sessions[`${p.key}:child`] = { rows: child(n), parent: p.key };
        return ok({ runId: 'run-d' });
      }
      case 'sessions.list':
        read = { method: 'sessions.list', child: false, nth: nth(`list ${p.spawnedBy}`) };
        if (refuse(read)) return refused(frame);
        return ok(answer(read, { hasMore: false, sessions: Object.entries(sessions).filter(([, s]) => s.parent === p.spawnedBy).map(([key]) => ({ key, spawnedBy: p.spawnedBy })) }));
      case 'chat.history': {
        const session = sessions[p.sessionKey];
        read = { method: 'chat.history', child: Boolean(session.parent), kind: session.kind, n: session.n, nth: nth(`history ${p.sessionKey}`) };
        if (refuse(read)) return refused(frame);
        return ok(answer(read, { hasMore: false, messages: session.kind === 'work' && read.nth >= secondWakeAt ? [...session.rows, ...woke(session.n, 'run-x')] : session.rows }));
      }
      default: return [{ type: 'res', id: frame.id, ok: false, error: { code: 'INVALID_REQUEST', message: frame.method } }];
    }
  };
  return (frame) => {
    if (frame?.type !== 'req') return [];
    read = null;
    const replies = respond(frame);
    const quiet = silent(frame, read);
    if (quiet === 'late') { late = replies; return []; }
    const held = frame.method === 'sessions.list' ? late.splice(0) : [];
    return quiet ? held : [...held, ...replies];
  };
}

const refused = (frame) => [{ type: 'res', id: frame.id, ok: false, error: { code: 'UNAVAILABLE', message: 'try later' } }];

async function fire(shape = {}) {
  const realNow = Date.now;
  const start = realNow();
  let virtual = 0;
  Date.now = () => start + virtual;
  try {
    const { log } = await runK6Scenario({
      scenarioPath: path.join(root, 'scenarios', 'r-cw-message-final.js'),
      gateway: gateway(shape),
      onTime: (ms) => { virtual = ms; },
      env: {
        OPENCLAW_ROW_MANIFEST: path.join(root, 'manifests', 'r-cw-message-final.json'),
        OPENCLAW_GATEWAY_TOKEN: 'r-cw-message-final-token',
        OPENCLAW_GATEWAY_WS: 'ws://127.0.0.1:1',
        OPENCLAW_CANDIDATE_SHA: 'ccac823be2dba662ea6c5d8233f9db2dbe41de54',
        OPENCLAW_SEAT_NAME: 'emeric-proof',
      },
    });
    return { log, evidence: extractEvidence(log).at(-1), minutes: virtual / 60000 };
  } finally {
    Date.now = realNow;
  }
}

test('scenario: 10 work and 3 delegate rounds that each come back once pass', async () => {
  const { log, evidence } = await fire();
  assert.match(log, /\[R-CW-MESSAGE-FINAL\] VERDICT: PASS-candidate/, log);
  assert.equal(evidence.rounds.filter((r) => r.kind === 'work' && r.verdict === 'PASS').length, 10);
  assert.equal(evidence.rounds.filter((r) => r.kind === 'delegate' && r.verdict === 'PASS').length, 3);
  assert.equal(evidence.reason_length, `k6-proof-R-CW-MESSAGE-FINAL-${evidence.nonce}`.length);
});

test('scenario: one dropped wake among 13 rounds fails the row', async () => {
  const { log, evidence } = await fire({ dropAt: 7 });
  assert.match(log, /\[R-CW-MESSAGE-FINAL\] VERDICT: FAIL-candidate/, log);
  assert.equal(evidence.verdict_reason, '1 of 13 rounds failed: the scheduled wake never came');
  assert.equal(evidence.work_woke_exactly_once, false);
});

for (const [name, refuse] of [
  ['the session', (read) => read.method === 'chat.history' && !read.child && read.nth > 1],
  ['the list of delegates', (read) => read.method === 'sessions.list' && read.nth > 1],
  ['the delegate', (read) => read.child && read.nth > 1],
]) {
  test(`scenario: one good read of ${name} and then only refusals is no proof, not a pass`, async () => {
    const { log, evidence } = await fire({ refuse });
    assert.match(log, /\[R-CW-MESSAGE-FINAL\] VERDICT: PARTIAL-candidate/, log);
    const unseen = evidence.rounds.filter((r) => r.verdict === 'NOT-OBSERVED');
    assert.ok(unseen.length > 0 && unseen.every((r) => r.refused_reads > 0));
    assert.equal(evidence.rounds.filter((r) => r.verdict === 'FAIL').length, 0);
  });
}

test('scenario: refused reads that recover before the round is given up still pass', async () => {
  const { log, evidence } = await fire({ refuse: (read) => read.nth > 1 && read.nth < 8 });
  assert.match(log, /VERDICT: PASS-candidate/, log);
  assert.ok(evidence.rounds.every((r) => r.refused_reads > 0));
});

test('scenario: a second wake that came while reads were refused fails the row once they recover', async () => {
  const { evidence } = await fire({ refuse: (read) => read.nth > 1 && read.nth < 8, secondWakeAt: 2 });
  assert.equal(evidence.verdict_reason, '10 of 13 rounds failed: 2 wakes for one continue_work');
});

const later = (read) => read && read.nth > 1;
const isList = (read) => read.method === 'sessions.list';
for (const [name, unseen, answer] of [
  ['a list of delegates that is an empty object', 13, (read, payload) => (later(read) && isList(read) ? {} : payload)],
  ['a list of delegates with a next page', 13, (read, payload) => (later(read) && isList(read) ? { ...payload, hasMore: true, nextOffset: 20 } : payload)],
  ['a transcript with an older page', 13, (read, payload) => (later(read) && !isList(read) ? { ...payload, hasMore: true, nextOffset: 200 } : payload)],
  ['a transcript answer without rows', 13, (read) => (later(read) && !isList(read) ? {} : null)],
  ['a second wake the product left out as too large', 10, (read, payload) => (later(read) && read.kind === 'work' ? { ...payload, messages: [...payload.messages, oversized('user'), ...woke(read.n, 'run-x').slice(1)] } : payload)],
  ['a delegate whose transcript was cut', 3, (read, payload) => (later(read) && read.child ? { ...payload, messages: [...payload.messages, oversized('assistant')] } : payload)],
]) {
  test(`scenario: ${name} is an incomplete read, not a pass`, async () => {
    const { log, evidence } = await fire({ answer: (read, payload) => answer(read, payload) ?? payload });
    assert.match(log, /\[R-CW-MESSAGE-FINAL\] VERDICT: PARTIAL-candidate/, log);
    const unobserved = evidence.rounds.filter((r) => r.verdict === 'NOT-OBSERVED');
    assert.equal(unobserved.length, unseen);
    assert.ok(unobserved.every((r) => r.incomplete_reads > 0 && r.refused_reads === 0));
    // What was read before still counts for what it shows.
    assert.ok(unobserved.every((r) => (r.kind === 'work' ? r.wakes : r.spawned) === 1), JSON.stringify(unobserved));
  });
}

test('scenario: a second wake seen on an incomplete page still fails the row', async () => {
  const { evidence } = await fire({ secondWakeAt: 2, answer: (read, payload) => (later(read) ? { ...payload, hasMore: true, nextOffset: 200 } : payload) });
  assert.match(evidence.verdict_reason, /2 wakes for one continue_work/);
});

for (const [name, silent] of [
  ['the session', (read) => read.method === 'chat.history' && !read.child],
  ['the list of delegates', isList],
  ['the delegate', (read) => read.child],
]) {
  test(`scenario: reads of ${name} that are never answered end each round as unobserved, in bounded time`, async () => {
    const { log, evidence, minutes } = await fire({ silent: (_frame, read) => later(read) && silent(read) });
    assert.match(log, /VERDICT: PARTIAL-candidate/, log);
    assert.equal(evidence.rounds.length, 13);
    const unobserved = evidence.rounds.filter((r) => r.verdict === 'NOT-OBSERVED');
    assert.equal(unobserved.length, name === 'the delegate' ? 3 : 13);
    // A matched read at 4 s ends the watch at 24 s. A delegate's return takes a second read to match, so its
    // watch runs the full 150 s. Then 60 s of asking.
    unobserved.forEach((r) => assert.ok(r.unanswered_reads > 0 && r.elapsed_ms <= (r.kind === 'work' ? 84000 : 210000), JSON.stringify(r)));
    assert.ok(minutes < 40);
  });
}

test('scenario: reads that are never answered at all stop the row before k6 does, with its evidence', async () => {
  const { log, evidence, minutes } = await fire({ silent: (_frame, read) => Boolean(read) });
  assert.match(log, /VERDICT: PARTIAL-candidate/, log);
  assert.equal(evidence.setup_error, `out of time after ${evidence.rounds.length} of 13 rounds`);
  assert.ok(minutes > 30 && minutes < 40, String(minutes));
  assert.ok(evidence.rounds.every((r) => r.verdict !== 'PASS' && r.elapsed_ms <= 210000), JSON.stringify(evidence.rounds[0]));
});

test('scenario: an answer that comes after its poll was given up changes nothing', async () => {
  const polls = {};
  const { log, evidence } = await fire({
    silent: (frame, read) => {
      if (!read || !isList(read)) return false;
      (polls[frame.params.spawnedBy] ||= []).push(Date.now());
      return read.nth === 2 ? 'late' : false;
    },
  });
  assert.match(log, /VERDICT: PASS-candidate/, log);
  // Grading the old poll again would start a second row of polls beside the first.
  Object.values(polls).forEach((times) => times.slice(1).forEach((at, i) => assert.ok(at - times[i] >= 4000, `polls ${at - times[i]} ms apart`)));
  assert.deepEqual(evidence.rounds.map((r) => r.round), Array.from({ length: 13 }, (_, i) => i + 1));
});

for (const method of ['config.get', 'sessions.create', 'sessions.send']) {
  test(`scenario: a ${method} that is never answered ends the run after a minute`, async () => {
    const { log, evidence, minutes } = await fire({ silent: (frame) => frame.method === method });
    assert.match(log, /VERDICT: PARTIAL-candidate/, log);
    assert.equal(evidence.setup_error, `${method} was not answered within 60 seconds`);
    assert.ok(minutes < 1.1);
  });
}

test('scenario: a gateway in the wrong reply mode is PARTIAL before any session exists', async () => {
  const { log, evidence } = await fire({ visibleReplies: null });
  assert.match(log, /VERDICT: PARTIAL-candidate/);
  assert.match(evidence.verdict_reason, /visibleReplies=unset/);
  assert.equal(evidence.rounds.length, 0);
});

test('scenario: a connection that may not read config still runs its rounds', async () => {
  const { evidence } = await fire({ configOk: false });
  assert.equal(evidence.visible_replies, 'unreadable');
  assert.equal(evidence.rounds.length, 13);
});

test('the prompt never carries a wake or return a reader could take for the agent\'s own', () => {
  const manifest = JSON.parse(readFileSync(path.join(root, 'manifests', 'r-cw-message-final.json'), 'utf8'));
  assert.doesNotMatch(manifest.invocation.reason, /CWMF-/);
});
