/**
 * Scenario: R-CW-MESSAGE-FINAL — a continuation survives the message that ends its turn.
 *
 * Each round asks the agent, in a fresh disposable session, for two steps: a
 * direct call of the continuation tool, then one Code Mode script that sends the
 * final text with `message(action=send)`. At openclaw afcbb3b8 that message could
 * end the turn while the script was still running, and the wake was dropped
 * (karmaterminal/openclaw#1687). At ccac823b the turn ended cleanly and the wake
 * was dropped every time (karmaterminal/openclaw#1690). One failed round fails
 * the row.
 *
 * The gateway must run with `messages.visibleReplies: "message_tool"`. Without
 * it a web session answers in plain text, no round tests the fault, and the row
 * stays PARTIAL.
 *
 * Grading is lib/message-final-round.mjs, from the sessions' own transcripts.
 *
 * References:
 *   - Issue: karmaterminal/karmaterminal-openclaw-docs#645
 *   - Manifest: tools/k6-proofs/manifests/r-cw-message-final.json
 */
import ws from 'k6/ws';
import { check } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import crypto from 'k6/crypto';
import { connectFrame, nonce, RequestTracker } from '../lib/gateway-ws.js';
import { loadManifestFromEnv, validateManifest } from '../lib/manifest-loader.js';
import { CHILD_MARKER, FINAL_MARKER, RETURN_MARKER, WOKE_MARKER, gradeRound, gradeRow } from '../lib/message-final-round.mjs';
import { k6TimeoutMs } from '../lib/k6-timeout.mjs';

export const options = {
  scenarios: {
    r_cw_message_final: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '40m' },
  },
  thresholds: { proof_failures: ['count==0'] },
};

const failures = new Counter('proof_failures');
const failedRounds = new Counter('failed_rounds');
const duration = new Trend('r_cw_message_final_duration');
const manifest = loadManifestFromEnv();

const ROW = 'R-CW-MESSAGE-FINAL';
const POLL_MS = 4000;
/** From dispatch to the last read of a round: a slow turn, the delay, the wake or delegate, and time for a second one. */
const ROUND_LIMIT_MS = 150000;
/** After a round has its one wake or return, keep watching this long for another. */
const EXTRA_WATCH_MS = 20000;
/** How long after a round's watch window to keep asking for a complete read, before giving the round up as unobserved. */
const OBSERVE_GRACE_MS = 60000;

function count(name, fallback) {
  const value = Number(__ENV[name] || manifest?.invocation?.[fallback.key] || fallback.value);
  return Number.isInteger(value) && value > 0 ? value : fallback.value;
}

function instruction(round, delaySeconds) {
  const { kind, nonce: n, reason, task } = round;
  const first = 'Do exactly two things, in this order, and nothing after them: (1) call the tool ';
  const last = `(2) after its result, run exactly one code-mode script (exec) whose only tool call is message with action="send" and message="${FINAL_MARKER} ${n}". That message is your final answer: do not write any other answer, and do not call another tool.`;
  if (kind === 'work') {
    return `[k6-proof-harness] ${first}continue_work directly, not from a script, with reason="${reason}" and delaySeconds=${delaySeconds}; ${last} ` +
      `When the continuation wakes you, send ${WOKE_MARKER} ${n} as your answer and stop. This is a proof run.`;
  }
  return `[k6-proof-harness] ${first}continue_delegate directly, not from a script, with task="${task}" and delaySeconds=${delaySeconds}; ${last} ` +
    `When the delegate's result comes back, send ${RETURN_MARKER} ${n} TOKEN followed by the token from that result as your answer, and stop. This is a proof run.`;
}

export default function () {
  const url = __ENV.OPENCLAW_GATEWAY_WS || 'ws://127.0.0.1:18789';
  const token = __ENV.OPENCLAW_GATEWAY_TOKEN;
  const seat = manifest?.seat || __ENV.OPENCLAW_SEAT_NAME || 'cael-dgx';
  if (!token) {
    console.error('OPENCLAW_GATEWAY_TOKEN is required');
    failures.add(1);
    return;
  }
  if (manifest) {
    const errors = validateManifest(manifest);
    if (errors.length > 0) console.warn(`Manifest validation warnings: ${errors.join('; ')}`);
  }

  const delaySeconds = Number(manifest?.invocation?.delaySeconds ?? 5);
  const minWork = count('OPENCLAW_MESSAGE_FINAL_WORK_ROUNDS', { key: 'workRounds', value: 10 });
  const minDelegate = count('OPENCLAW_MESSAGE_FINAL_DELEGATE_ROUNDS', { key: 'delegateRounds', value: 3 });
  const inv = { reason: manifest?.invocation?.reason || 'k6-proof-R-CW-MESSAGE-FINAL-{{nonce}}' };
  const plan = [];
  for (let i = 0; i < Math.max(minWork, minDelegate); i += 1) {
    if (i < minWork) plan.push('work');
    if (i < minDelegate) plan.push('delegate');
  }

  const rowNonce = nonce(ROW);
  const roundNonce = (i) => `${rowNonce}-${i + 1}`;
  const roundReason = (i) => inv.reason.replace(/\{\{nonce\}\}/g, roundNonce(i));
  // Round 1 is a work round, and the row's one Tempo receipt is bound to it.
  const wakeReason = roundReason(0);
  const evidence = {
    row: ROW,
    manifest_loaded: !!manifest,
    nonce: roundNonce(0),
    row_nonce: rowNonce,
    seat,
    candidateSha: manifest?.candidateSha || __ENV.OPENCLAW_CANDIDATE_SHA || 'unset',
    started: new Date().toISOString(),
    rounds_planned: { work: minWork, delegate: minDelegate },
    visible_replies: null,
    tool_invoke_accepted: false,
    continue_work_tool_result_scheduled: false,
    work_woke_exactly_once: false,
    delegate_returned_exactly_once: false,
    reason_hash: crypto.sha256(wakeReason, 'hex').slice(0, 16),
    reason_length: wakeReason.length,
    rounds: [],
    setup_error: null,
  };
  const startedAt = Date.now();

  const res = ws.connect(url, {}, (socket) => {
    const tracker = new RequestTracker();
    const pending = {};
    let current = null;
    let index = -1;
    let stopped = false;

    const send = (method, params, meta) => { pending[tracker.send(socket, method, params)] = { method, ...meta }; };
    const stop = (error) => {
      if (stopped) return;
      stopped = true;
      if (error) { evidence.setup_error = error; console.error(`✗ ${error}`); }
      socket.close();
    };

    function nextRound() {
      index += 1;
      if (index >= plan.length) return stop(null);
      const kind = plan[index];
      const n = roundNonce(index);
      const reason = roundReason(index);
      // The child is asked for a token nobody else has written, so its return can be bound.
      const task = `Invent a random token of 12 lowercase letters and digits. Your whole result must be: ${CHILD_MARKER} ${n} TOKEN <that token>`;
      current = { index, kind, nonce: n, reason, task, sessionKey: null, dispatchedAt: null, matchedAt: null, refused: 0, parent: [], children: {}, sentTexts: [] };
      send('sessions.create', { key: `r-cw-message-final-${n}`.toLowerCase().replace(/[^a-z0-9-]/g, '-'), label: `k6 ${ROW} ${n}` }, { round: index });
      return undefined;
    }

    function finish(result) {
      const elapsed = Date.now() - current.dispatchedAt;
      evidence.rounds.push({ round: index + 1, ...result, refused_reads: current.refused, elapsed_ms: elapsed });
      console.log(`${result.verdict === 'PASS' ? '✓' : '✗'} round ${index + 1}/${plan.length} ${result.kind}: ${result.verdict}${result.reason ? ` (${result.reason})` : ''}`);
      nextRound();
    }

    // One poll reads everything a round is graded on. It is graded once, when all of its reads are back.
    function poll() {
      const children = Object.keys(current.children);
      const batch = { sentAt: Date.now(), open: children.length + 2, complete: true };
      const read = (method, params, meta) => send(method, params, { round: index, batch, ...meta });
      read('sessions.list', { spawnedBy: current.sessionKey, limit: 20 });
      children.forEach((key) => read('chat.history', { sessionKey: key, limit: 200 }, { child: key }));
      read('chat.history', { sessionKey: current.sessionKey, limit: 200 });
    }

    function readBack(batch, ok) {
      if (!ok) { batch.complete = false; current.refused += 1; }
      batch.open -= 1;
      if (batch.open === 0) grade(batch);
    }

    // A round settles only on a complete poll that was sent after its watch window closed. A refused read
    // leaves the last good rows in place, and those say nothing about a second wake that came after them.
    function grade(batch) {
      const now = Date.now();
      const input = { kind: current.kind, nonce: current.nonce, parent: current.parent, children: Object.values(current.children), sentTexts: current.sentTexts };
      const early = gradeRound({ ...input, settled: false });
      if (early.verdict === 'FAIL') return finish(early);
      const matched = early.answered === 1 || early.returns === 1;
      if (matched && !current.matchedAt) current.matchedAt = now;
      const windowEnd = Math.min(current.dispatchedAt + ROUND_LIMIT_MS, current.matchedAt === null ? Infinity : current.matchedAt + EXTRA_WATCH_MS);
      if (batch.complete && batch.sentAt >= windowEnd) return finish(gradeRound({ ...input, settled: true }));
      if (now >= windowEnd + OBSERVE_GRACE_MS) return finish({ ...early, verdict: 'NOT-OBSERVED', reason: 'the sessions could not be read after the watch window closed' });
      socket.setTimeout(poll, k6TimeoutMs(POLL_MS));
      return undefined;
    }

    socket.on('open', () => {
      socket.send(connectFrame(token));
      // Read the reply mode first: in the wrong one no round can test the fault.
      // A connection that may not read config still runs, and the transcripts decide.
      socket.setTimeout(() => send('config.get', {}, { round: -1 }), 500);
    });

    socket.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch (e) { console.warn(`parse error: ${e}`); return; }
      const meta = pending[msg.id];
      const classified = tracker.classify(msg);
      if (stopped || classified.kind !== 'response' || !meta || meta.round !== index) return;
      delete pending[msg.id];
      if (meta.method === 'config.get') {
        const messages = classified.ok ? classified.payload?.config?.messages : null;
        evidence.visible_replies = classified.ok ? messages?.visibleReplies || 'unset' : 'unreadable';
        if (classified.ok && evidence.visible_replies !== 'message_tool') stop(`the gateway has messages.visibleReplies=${evidence.visible_replies}; this row needs "message_tool"`);
        else nextRound();
        return;
      }
      if (!classified.ok) {
        const text = `${meta.method} refused in round ${index + 1}: ${classified.error?.code || 'unknown'}`;
        // A read that failed once is read again; a round that can't start ends the run.
        if (meta.method === 'sessions.create' || meta.method === 'sessions.send') stop(text);
        else if (meta.batch) readBack(meta.batch, false);
        return;
      }
      if (meta.method === 'sessions.create') {
        current.sessionKey = classified.payload?.key || null;
        if (!current.sessionKey) { stop('sessions.create returned no key'); return; }
        const text = instruction(current, delaySeconds);
        current.sentTexts.push(text);
        send('sessions.send', { key: current.sessionKey, message: text, idempotencyKey: `${ROW}-${current.nonce}` }, { round: index });
      } else if (meta.method === 'sessions.send') {
        evidence.tool_invoke_accepted = true;
        current.dispatchedAt = Date.now();
        socket.setTimeout(poll, k6TimeoutMs(POLL_MS));
      } else if (meta.method === 'sessions.list') {
        const list = Array.isArray(classified.payload?.sessions) ? classified.payload.sessions : [];
        list.filter((s) => s?.spawnedBy === current.sessionKey && typeof s.key === 'string' && s.key !== current.sessionKey)
          .forEach((s) => {
            if (current.children[s.key]) return;
            // Listed now, read in the next poll: this one hasn't seen it.
            current.children[s.key] = [];
            meta.batch.complete = false;
          });
        readBack(meta.batch, true);
      } else if (meta.method === 'chat.history') {
        const messages = Array.isArray(classified.payload?.messages) ? classified.payload.messages : [];
        if (meta.child) current.children[meta.child] = messages;
        else current.parent = messages;
        readBack(meta.batch, true);
      }
    });

    socket.on('error', (e) => {
      evidence.setup_error = `ws error: ${e && e.error ? e.error() : e}`;
      console.error(evidence.setup_error);
    });
  });

  const row = gradeRow(evidence.rounds, { minWork, minDelegate });
  const every = (kind) => evidence.rounds.some((r) => r.kind === kind) && evidence.rounds.every((r) => r.kind !== kind || r.verdict === 'PASS');
  evidence.continue_work_tool_result_scheduled = evidence.rounds.some((r) => r.kind === 'work' && r.election === 'exercised');
  evidence.work_woke_exactly_once = every('work');
  evidence.delegate_returned_exactly_once = every('delegate');
  evidence.verdict_reason = evidence.setup_error || row.reason;
  evidence.ended = new Date().toISOString();
  evidence.duration_ms = Date.now() - startedAt;
  duration.add(evidence.duration_ms);

  check(res, { 'websocket connected': (r) => r && r.status === 101 });
  check(null, {
    'every work round woke exactly once': () => evidence.work_woke_exactly_once,
    'every delegate round returned exactly once': () => evidence.delegate_returned_exactly_once,
  });
  if (row.verdict !== 'PASS-candidate') failures.add(1);
  if (row.verdict === 'FAIL-candidate') failedRounds.add(1);

  console.log(`\n--- ${ROW} EVIDENCE SUMMARY ---`);
  console.log(JSON.stringify(evidence, null, 2));
  console.log(`--- END EVIDENCE ---`);
  console.log(`\n[${ROW}] VERDICT: ${row.verdict}`);
}

export function handleSummary(data) {
  const passed = data.metrics.proof_failures?.values?.count === 0;
  const failedRounds = (data.metrics.failed_rounds?.values?.count || 0) > 0;
  const summary = {
    // The VU log's VERDICT line decides; k6 metrics only say that something was not a pass.
    row: ROW,
    sha: __ENV.OPENCLAW_CANDIDATE_SHA || 'unset',
    seat: __ENV.OPENCLAW_SEAT_NAME || 'cael-dgx',
    timestamp: new Date().toISOString(),
    verdict: passed ? 'PASS-candidate' : failedRounds ? 'FAIL-candidate' : 'PARTIAL-candidate',
    metrics: { duration_ms: data.metrics.r_cw_message_final_duration?.values || null, failures: data.metrics.proof_failures?.values?.count || 0 },
  };
  return {
    stdout: `\n[${ROW}] Summary: ${summary.verdict} | SHA: ${summary.sha} | Seat: ${summary.seat}\n`,
    'r-cw-message-final-summary.json': JSON.stringify(summary, null, 2),
  };
}
