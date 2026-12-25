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
import { gradeRound, gradeRow } from '../lib/message-final-round.mjs';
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
 * is the nth read of a work session from which its transcript shows a second wake.
 */
function gateway({ dropAt = 0, clock, visibleReplies = 'message_tool', configOk = true, refuse = () => false, secondWakeAt = Infinity }) {
  const sessions = {};
  const reads = {};
  const nth = (key) => { reads[key] = (reads[key] || 0) + 1; return reads[key]; };
  let works = 0;
  return (frame) => {
    if (frame?.type !== 'req') return [];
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
        if (refuse({ method: 'sessions.list', child: false, nth: nth(`list ${p.spawnedBy}`) })) return refused(frame);
        return ok({ sessions: Object.entries(sessions).filter(([, s]) => s.parent === p.spawnedBy).map(([key]) => ({ key, spawnedBy: p.spawnedBy })) });
      case 'chat.history': {
        const session = sessions[p.sessionKey];
        if (!session.parent) clock.now += 5000;
        const read = nth(`history ${p.sessionKey}`);
        if (refuse({ method: 'chat.history', child: Boolean(session.parent), nth: read })) return refused(frame);
        return ok({ messages: session.kind === 'work' && read >= secondWakeAt ? [...session.rows, ...woke(session.n, 'run-x')] : session.rows });
      }
      default: return [{ type: 'res', id: frame.id, ok: false, error: { code: 'INVALID_REQUEST', message: frame.method } }];
    }
  };
}

const refused = (frame) => [{ type: 'res', id: frame.id, ok: false, error: { code: 'UNAVAILABLE', message: 'try later' } }];

async function fire(shape = {}) {
  const clock = { now: Date.now() };
  const realNow = Date.now;
  Date.now = () => clock.now;
  try {
    const { log } = await runK6Scenario({
      scenarioPath: path.join(root, 'scenarios', 'r-cw-message-final.js'),
      gateway: gateway({ ...shape, clock }),
      env: {
        OPENCLAW_ROW_MANIFEST: path.join(root, 'manifests', 'r-cw-message-final.json'),
        OPENCLAW_GATEWAY_TOKEN: 'r-cw-message-final-token',
        OPENCLAW_GATEWAY_WS: 'ws://127.0.0.1:1',
        OPENCLAW_CANDIDATE_SHA: 'ccac823be2dba662ea6c5d8233f9db2dbe41de54',
        OPENCLAW_SEAT_NAME: 'emeric-proof',
      },
    });
    return { log, evidence: extractEvidence(log).at(-1) };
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
