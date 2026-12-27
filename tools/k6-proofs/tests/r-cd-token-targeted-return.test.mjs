// R-CD-TOKEN return on the product's targeted-return route
// (karmaterminal/openclaw-bootstrap#1727).
//
// Live trap (emeric isolated gateway, runtime and candidate
// 8ba08c76d8f74a63238f2ce79302168748c31965, run 20261029T133725Z): the row
// ended PARTIAL, "bound delegate return not observed (window expired)". The
// gateway journal shows the product completing the path: origin child
// bracket-parse kind=delegate (06:37:39.084 PDT), delegate-spawned hop=1/200
// mode=normal (06:37:49.257), delegate run continuation:<id>:1 ended
// (06:37:52.017), `[continuation:targeted-return] Delivered to <origin child>
// from <delegate child>` (06:37:52.074), a turn on the origin child
// (06:37:58.681), then the origin's own announce run on the parent
// (06:38:07.258).
//
// Product shape at karmaterminal/openclaw 8ba08c76d8 (source walk of a clean
// detached checkout; no fresh GitNexus index exists for that SHA):
// - since the substrate restore 2273ef64d5 (2026-09-12) every pending delegate
//   carries a recipient-authority binding for its requester, so
//   routeSubagentContinuationReturn (subagent-announce.continuation-return.ts
//   :98-212) handles every delegate return as a targeted return; the
//   direct-announce delivery (deliverSubagentAnnouncement, sourceTool
//   subagent_announce) is never reached for a continuation delegate.
// - enqueueContinuationReturnDeliveries (auto-reply/continuation/targeting.ts
//   :175-381) writes a durable systemEvent row and queues a system event whose
//   text is the runtime-context "[Internal task completion event]" block
//   (session_key: <delegate child>, then the child result carrying
//   RCDT-RETURN <tag>), then requests a `delegate-return` wake on the origin
//   child after a 250 ms coalesce (continuation-wake.ts:41, :186-206).
// - the wake hands that text to an ordinary session-event turn on the origin
//   child as its own user message (session-event-context.ts:87-110), with
//   provenance { internal_system, sourceTool: "continuation", runId: <delegate
//   run> }. Display projection strips the runtime-context block, leaving an
//   empty user row that is hidden from session.message and chat.history
//   (chat-display-projection.history.ts:416-421); runtime-context carriers are
//   hidden too (:373-378). The run's lifecycle data names no delegate (the
//   shape R-CD-2 binds, lib/gateway-lifecycle.js). What a subscriber sees is
//   that run's lifecycle start/end on the origin key and the run's own
//   assistant answer, stamped __openclaw.runId.
// - the delegate child is spawned with the default cleanup "keep"
//   (subagent-spawn-request.ts:100): its own transcript keeps its answer,
//   stamped with its own run. The origin child is cleanup "delete": the
//   delegate's cleanup resumes the origin's held announce, which delivers to
//   the parent and deletes the origin in its finally block
//   (subagents/announce/subagent-announce.ts:659-677). Nothing orders that
//   delete after the wake: it can follow the woken turn (the live journal),
//   abort it, or pre-empt it ("Session event origin is missing",
//   session-event-handoff.ts:499-501). After the delete the origin transcript
//   reads empty.
// The scenario bound the return only to an "[Inter-session message] ...
// sourceTool=subagent_announce sourceSession=<delegate child>" user row (both
// `bound-session-message-return` and `bound-target-transcript-return` used that
// one parser). This product never writes that row for a delegate, and display
// projection hides it even where the direct announce still runs
// (chat-display-projection.history.ts:413-415), so the row could never bind.
//
// Negative control (🌊's review of docs#612 at 8b44456d): the two visible legs
// show that the delegate answered and that the origin answered later; they do
// not tie that origin run to receipt of this delegate's result. At the
// integration candidate karmaterminal/openclaw 9f1b83f9d0 (source walk; no
// exact GitNexus index) the only record naming the delegate run on the
// recipient is the woken turn's hidden user row (provenance runId = the
// delegate run, session-event-context.ts:180-192; __openclaw
// sessionDeliveryAckIds). That row carries no run stamp of its own: only
// assistant and tool rows are run-stamped (transcript-events.ts:41-58), and a
// session-event input is keyed by its occurrence id
// (get-reply-run-execute.ts:299-300, session-event-handoff.ts:531-533). So an
// unrelated origin wake after the delegate ended, echoing the sentinel the
// origin already knows, is indistinguishable from the targeted return on every
// surface the harness reads, and must stay unbound. The scripted gateway keeps
// the hidden product state (`state.originInputs`) to make that difference
// explicit.
//
// Each test fires the real R-CD-TOKEN scenario (k6 runtime stubbed, see
// helpers/k6-node-runtime.mjs) against a gateway scripted on the shapes above,
// passes its log through the real extractor, and resolves the evidence with the
// real row-scoped resolver. Date.now() follows the journal timeline at one
// observer round (750 ms) per traversal. No live gateway, seat or Tempo is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROW_METHODS } from '../lib/child-observer.mjs';
import { resolveRcdTokenAuthoritativeReceipt } from '../lib/r-cd-token-authoritative-receipt.mjs';
import { classifyTokenEvidence } from '../lib/r-cd-token-contract.js';
import { extractEvidence } from '../scripts/extract-k6-evidence.mjs';
import { runK6Scenario } from './helpers/k6-node-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scenarioPath = path.join(root, 'scenarios/r-cd-token-bracket-delegate.js');
const manifestPath = path.join(root, 'manifests/r-cd-token.json');
const SHA = '8ba08c76d8f74a63238f2ce79302168748c31965';
const SIGNING_KEY = 'docs-1727-r-cd-token-targeted-return-key';
const ROW_NONCE = 'R-CD-TOKEN-1727-fossil-nonce';
const OTHER_RUN_NONCE = 'R-CD-TOKEN-1727-other-run-nonce';
const ATTEMPT_ID = 'R-CD-TOKEN-1727-fossil-attempt';
const ORIGIN = 'agent:main:subagent:5f0c2a9e-7d41-4b8a-9e3c-1a2b3c4d5e6f';
const DELEGATE = 'agent:main:subagent:9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const UNRELATED = 'agent:main:subagent:00000000-0000-4000-8000-000000000000';
const ORIGIN_RUN = '2c1d7e3a-6b5f-4e2d-9a1c-8f7e6d5c4b3a';
const DELEGATE_RUN = 'continuation:7e6d5c4b-3a29-4180-9f8e-7d6c5b4a3928:1';
const WAKE_RUN = 'b4e5f6a7-0c1d-4e2f-8a3b-6c7d8e9f0a1b';
const UNRELATED_WAKE_RUN = 'e1f2a3b4-c5d6-4e7f-8091-a2b3c4d5e6f7';
// Journal (PDT + 7h): send accepted ~13:37:37.4, origin bracket run ended
// 13:37:39.100, delegate spawned 13:37:49.257, delegate ended 13:37:52.017,
// targeted return 13:37:52.074, origin wake turn ended 13:37:58.681, origin
// announce on the parent 13:38:07.258.
const ACCEPTED_AT_MS = Date.parse('2026-10-29T13:37:37.400Z');
const ROUND_MS = 750;
const at = (iso) => Math.ceil((Date.parse(iso) - ACCEPTED_AT_MS) / ROUND_MS);
const ORIGIN_DONE_ROUND = at('2026-10-29T13:37:39.100Z');
const DELEGATE_SPAWN_ROUND = at('2026-10-29T13:37:49.257Z');
const DELEGATE_DONE_ROUND = at('2026-10-29T13:37:52.017Z');
const WAKE_END_ROUND = at('2026-10-29T13:37:58.681Z');
const ORIGIN_DELETED_ROUND = at('2026-10-29T13:38:07.258Z') + 1;

const tagOf = (nonce) => createHash('sha256').update(String(nonce)).digest('hex').slice(0, 16);
const hash16 = (value) => createHash('sha256').update(String(value)).digest('hex').slice(0, 16);
const TAG = tagOf(ROW_NONCE);
const SENTINEL = `RCDT-RETURN ${TAG}`;
const TOKEN = 'k3v9x2m7q1za';
const MINTED = `${SENTINEL} TOKEN ${TOKEN}`;

const event = (name, payload) => ({ type: 'event', event: name, payload });

function lifecycle({ runId, sessionKey, phase, data = {} }) {
  const at = phase === 'start' ? { startedAt: Date.now() } : { endedAt: Date.now() };
  return event('agent', { runId, stream: 'lifecycle', ts: Date.now(), sessionKey, agentId: 'main', data: { phase, ...at, ...data } });
}

/** A transcript row as the product stamps it: its run and its timestamp. */
function stamped(message, runId, timestamp = Date.now()) {
  return { ...message, timestamp, ...(runId ? { __openclaw: { runId } } : {}) };
}

function transcript({ sessionKey, message, runId }) {
  return event('session.message', { sessionKey, agentId: 'main', message: stamped(message, runId) });
}

const text = (role, body) => ({ role, content: [{ type: 'text', text: body }] });
const runtimeContext = (body) => `<<<BEGIN_OPENCLAW_INTERNAL_CONTEXT>>>\n${body}\n<<<END_OPENCLAW_INTERNAL_CONTEXT>>>`;

/**
 * The hidden input row that starts an origin wake, as 9f1b83f9d0 stores it.
 * A targeted return: the runtime-context completion text with provenance
 * internal_system / continuation / the delegate run and the durable delivery
 * row's id; no stamp names the run it starts. Display projection empties and
 * hides it (chat-display-projection.history.ts:416-420), so neither
 * session.message nor chat.history carries it.
 */
function continuationReturnInput(sentinel) {
  return {
    ...text('user', runtimeContext(`[Internal task completion event]\nsource: subagent\nsession_key: ${DELEGATE}\nstatus: completed; ready for parent review\n\n${sentinel}`)),
    provenance: { kind: 'internal_system', sourceTool: 'continuation', runId: DELEGATE_RUN },
    __openclaw: { sessionDeliveryAckIds: [`continuation-return:${DELEGATE_RUN}:${ORIGIN}`] },
  };
}

/** An unrelated session event on the origin (an exec completion), with no delegate in it. */
function unrelatedWakeInput() {
  return {
    ...text('user', runtimeContext('Exec completed (background-job, code 0)')),
    provenance: { kind: 'internal_system', sourceTool: 'exec' },
  };
}

/**
 * The 8ba08c76d8 targeted return as a subscriber of the origin child sees it:
 * the woken session-event run's lifecycle start, its own assistant answer and
 * its lifecycle end. The delivery row itself is hidden from session.message.
 * `order: 'answer-first'` delivers the answer ahead of the lifecycle start.
 */
function targetedReturnWake({ sentinel, sessionKey = ORIGIN, answerRunId = WAKE_RUN, startRunId = WAKE_RUN, answer, order = 'start-first' }) {
  const start = lifecycle({ runId: startRunId, sessionKey, phase: 'start' });
  const reply = transcript({ sessionKey, runId: answerRunId, message: text('assistant', answer ?? sentinel) });
  const end = lifecycle({ runId: startRunId, sessionKey, phase: 'end', data: { aborted: false, stopReason: 'stop', executionSettled: true } });
  return order === 'answer-first' ? [reply, start, end] : [start, reply, end];
}

/** The legacy direct-announce delivery (deliverSubagentAnnouncement) on the origin child. */
function directAnnounce({ sentinel, sourceSession = DELEGATE }) {
  return [
    transcript({
      sessionKey: ORIGIN,
      message: text('user', `[Inter-session message] sourceSession=${sourceSession} sourceChannel=internal sourceTool=subagent_announce isUser=false\n[Internal task completion event]\nsource: subagent\nsession_key: ${sourceSession}\nstatus: completed; ready for parent review\n\n${sentinel}`),
    }),
  ];
}

/**
 * A gateway scripted on the 8ba08c76d8 shapes. The origin child lists under the
 * disposable parent with the row's label; the token delegate lists under the
 * origin child with its own spawn task. Session rows clear lastRunId while a
 * run is active and set it (and endedAt) when the run settles
 * (session-run-lifecycle-projection.ts:215, :274-281).
 *
 * Delivery follows the product: session.message reaches only subscribers of
 * its session (server-session-events.ts:598), while a visible run's agent
 * events reach every operator connection (server-chat.ts:836-841). The origin
 * bracket run's and the delegate run's lifecycle events are broadcast too.
 *
 * Options shape the product evidence:
 * - wake(state): frames for the origin wake (default: targeted return)
 * - wakeAtRound: the observer round the wake frames arrive with (default:
 *   the round after the delegate finished)
 * - delegateAnswer / delegateAnswerRunId / delegateAnswerRound: the delegate's
 *   own final answer, its run, and when its transcript shows it
 * - originHistory(state): extra origin transcript rows after the bracket run
 * - originDeleted / deleteAtRound: cleanup "delete" removes the origin
 * - deliverUnsubscribed: also hand the scenario session.message frames for
 *   sessions it never subscribed to, so the parser (not the gateway) rejects them
 * - preIdentityFrames: frames broadcast with the dispatch, before the origin
 *   child is known
 * - targetedDelivery: whether the product delivered this delegate's return to
 *   the origin (default true). Hidden product state only: it decides the wake's
 *   input row (`state.originInputs`), which no surface the harness reads shows
 * - delegateTaskSuffix: text the origin added to the task it handed over
 * - wakeRunId: the woken run's id as the origin row reports it (lastRunId)
 */
function scriptedGateway({
  clock,
  wake = (state) => targetedReturnWake({ sentinel: state.sentinel }),
  targetedDelivery = true,
  wakeRunId = WAKE_RUN,
  wakeAtRound = DELEGATE_DONE_ROUND + 1,
  delegateAnswer = (state) => state.sentinel,
  delegateAnswerRunId = DELEGATE_RUN,
  delegateAnswerRound = DELEGATE_DONE_ROUND,
  originHistory = () => [],
  originDeleted = true,
  deleteAtRound = ORIGIN_DELETED_ROUND,
  deliverUnsubscribed = false,
  preIdentityFrames = [],
  delegateTaskSuffix = '',
}) {
  const state = {
    parentKey: null, tag: null, sentinel: null, originTitle: null, childTask: null, delegateTask: null,
    round: 0, woke: false, subscribed: new Set(), wakeFrames: [], times: {},
    targetedDeliveries: 0, originInputs: [],
  };
  const ok = (frame, payload) => ({ type: 'res', id: frame.id, ok: true, payload });
  const originRow = () => {
    const wakeActive = state.woke && state.round < WAKE_END_ROUND;
    const lastRunId = state.round < ORIGIN_DONE_ROUND || wakeActive
      ? undefined
      : state.woke ? wakeRunId : ORIGIN_RUN;
    return {
      key: ORIGIN, spawnedBy: state.parentKey, label: state.originTitle, kind: 'subagent',
      status: state.round >= ORIGIN_DONE_ROUND && !wakeActive ? 'done' : 'running',
      ...(lastRunId ? { lastRunId } : {}),
      ...(state.times.originEnded ? { endedAt: state.times.originEnded } : {}),
    };
  };
  const delegateRow = () => ({
    key: DELEGATE, spawnedBy: ORIGIN, kind: 'subagent',
    status: state.round >= DELEGATE_DONE_ROUND ? 'done' : 'running',
    ...(state.round >= DELEGATE_DONE_ROUND ? { lastRunId: DELEGATE_RUN, endedAt: state.times.delegateEnded } : {}),
  });
  const originTranscript = () => [
    stamped(text('user', `[Subagent Task] ${state.childTask}`), null, state.times.accepted),
    stamped(text('assistant', `RCDT-HOP1-${state.tag}\n[[CONTINUE_DELEGATE: ${state.delegateTask} +10s]]`), ORIGIN_RUN, state.times.accepted + 1),
    ...originHistory(state),
  ];
  const delegateTranscript = () => [
    stamped(text('user', `[Subagent Task] [continuation:chain-hop:1] Delegated task (turn 1/200): ${state.delegateTask}${delegateTaskSuffix}`), null, state.times.delegateSpawned),
    ...(state.round >= delegateAnswerRound && delegateAnswer(state) !== null
      ? [stamped(text('assistant', delegateAnswer(state)), delegateAnswerRunId, state.times.delegateEnded - 1)]
      : []),
  ];
  const deleted = () => originDeleted && state.round >= deleteAtRound;
  // Lifecycle broadcasts of the origin bracket run and of the delegate run.
  const broadcasts = () => {
    const frames = [];
    if (state.round === ORIGIN_DONE_ROUND) {
      state.times.originEnded = Date.now();
      frames.push(lifecycle({ runId: ORIGIN_RUN, sessionKey: ORIGIN, phase: 'end' }));
    }
    if (state.round === DELEGATE_SPAWN_ROUND) {
      state.times.delegateSpawned = Date.now();
      frames.push(lifecycle({ runId: DELEGATE_RUN, sessionKey: DELEGATE, phase: 'start' }));
    }
    if (state.round === DELEGATE_DONE_ROUND) {
      state.times.delegateEnded = Date.now();
      frames.push(lifecycle({ runId: DELEGATE_RUN, sessionKey: DELEGATE, phase: 'end' }));
    }
    return frames;
  };
  const handle = (frame) => {
    if (frame?.type !== 'req') return [];
    switch (frame.method) {
      case 'connect':
        return [ok(frame, { type: 'hello-ok', features: { methods: [...ROW_METHODS['R-CD-TOKEN']] } })];
      case 'sessions.create':
        state.parentKey = `agent:main:${frame.params.key}`;
        return [ok(frame, { key: state.parentKey })];
      case 'sessions.messages.subscribe':
        state.subscribed.add(frame.params.key);
        return [ok(frame, { subscribed: true, key: frame.params.key })];
      case 'sessions.send': {
        const message = frame.params.message;
        state.originTitle = /label="([^"]+)"/u.exec(message)?.[1];
        state.childTask = JSON.parse(/task=("(?:[^"\\]|\\.)*")/u.exec(message)?.[1] || 'null');
        state.tag = /RCDT-O-([0-9a-f]{16})/u.exec(state.originTitle || '')?.[1];
        state.delegateTask = /\[\[CONTINUE_DELEGATE: (.+) \+\d+s\]\]/u.exec(state.childTask || '')?.[1];
        assert.ok(state.originTitle && state.childTask && state.tag && state.delegateTask, 'the dispatch names the origin label, child task and delegate task');
        state.sentinel = `RCDT-RETURN ${state.tag}`;
        clock.set(ACCEPTED_AT_MS);
        state.times.accepted = ACCEPTED_AT_MS;
        return [
          ok(frame, { runId: frame.params.idempotencyKey, status: 'started' }),
          ...preIdentityFrames,
          // The origin's bracket run starts before the observer has seen it.
          lifecycle({ runId: ORIGIN_RUN, sessionKey: ORIGIN, phase: 'start' }),
        ];
      }
      case 'sessions.list': {
        const requester = frame.params?.spawnedBy;
        if (requester === state.parentKey) {
          state.round += 1;
          clock.set(ACCEPTED_AT_MS + state.round * ROUND_MS);
          const sessions = state.round >= 1 && !deleted() ? [originRow()] : [];
          const replies = [ok(frame, { sessions, hasMore: false }), ...broadcasts()];
          if (!state.woke && state.round >= wakeAtRound) {
            state.woke = true;
            state.wakeFrames = wake(state);
            // The hidden input of the woken turn: the delivered return, or an
            // unrelated event when the product delivered nothing.
            if (targetedDelivery) state.targetedDeliveries += 1;
            state.originInputs.push(targetedDelivery ? continuationReturnInput(state.sentinel) : unrelatedWakeInput());
          }
          if (state.wakeFrames.length) {
            const reaches = (f) => f.event === 'agent' || deliverUnsubscribed || state.subscribed.has(f.payload.sessionKey);
            const deliverable = state.wakeFrames.filter(reaches);
            state.wakeFrames = state.wakeFrames.filter((f) => !reaches(f));
            replies.push(...deliverable);
          }
          return replies;
        }
        if (requester === ORIGIN) {
          const sessions = state.round >= DELEGATE_SPAWN_ROUND ? [delegateRow()] : [];
          return [ok(frame, { sessions, hasMore: false })];
        }
        return [ok(frame, { sessions: [], hasMore: false })];
      }
      case 'chat.history': {
        const key = frame.params?.sessionKey;
        if (key === ORIGIN) return [ok(frame, { sessionKey: key, messages: deleted() ? [] : originTranscript(), hasMore: false })];
        if (key === DELEGATE) return [ok(frame, { sessionKey: key, messages: delegateTranscript(), hasMore: false })];
        return [ok(frame, { sessionKey: key, messages: [], hasMore: false })];
      }
      default:
        return [{ type: 'res', id: frame.id, ok: false, error: { code: 'INVALID_REQUEST', message: `unknown method: ${frame.method}` } }];
    }
  };
  return Object.assign(handle, { state });
}

/** Fire the real scenario once against the scripted gateway; resolve its evidence. */
async function fireRcdToken(options = {}) {
  const realNow = Date.now;
  let now = Date.parse('2026-10-29T13:37:36.000Z');
  const clock = { set: (ms) => { now = Math.max(now, ms); } };
  Date.now = () => now;
  const gateway = scriptedGateway({ clock, ...options });
  let fired;
  try {
    fired = await runK6Scenario({
      scenarioPath,
      gateway,
      env: {
        OPENCLAW_ROW_MANIFEST: manifestPath,
        OPENCLAW_GATEWAY_TOKEN: SIGNING_KEY,
        OPENCLAW_GATEWAY_WS: 'ws://127.0.0.1:1',
        OPENCLAW_CANDIDATE_SHA: SHA,
        OPENCLAW_RUNTIME_BUILD_SHA: SHA,
        OPENCLAW_SEAT_NAME: 'emeric-isolated-composite',
        OPENCLAW_SEAT_CLASS: 'raw-final-text',
        OPENCLAW_SESSION_KEY: 'main',
        OPENCLAW_CREATE_DISPOSABLE_SESSION: 'true',
        OPENCLAW_ROW_NONCE: ROW_NONCE,
        OPENCLAW_PROOF_ATTEMPT_ID: ATTEMPT_ID,
      },
    });
  } finally {
    Date.now = realNow;
  }
  const records = extractEvidence(fired.log);
  assert.equal(records.length, 1, `expected one R-CD-TOKEN evidence record:\n${fired.log}`);
  const [evidence] = records;
  const dispatch = fired.frames.find((frame) => frame.method === 'sessions.send').params.message;
  const receipt = resolveRcdTokenAuthoritativeReceipt({
    evidence,
    correlation: null,
    attemptState: {
      schema: 'openclaw.k6.r-cd-token.attempt-state.v1',
      row: 'R-CD-TOKEN',
      attemptIdHash: hash16(ATTEMPT_ID),
      rowNonceHash: hash16(ROW_NONCE),
      candidateSha: SHA,
      runtimeBuildSha: SHA,
      automaticRetryAllowed: false,
    },
    metadata: { row: 'R-CD-TOKEN', candidateSha: SHA, runtimeBuildSha: SHA },
    signingKey: SIGNING_KEY,
  });
  return { evidence, dispatch, receipt, frames: fired.frames, log: fired.log, gatewayState: gateway.state };
}

/** The return bound to origin (target) and delegate (source); the next gate is Tempo topology. */
function assertReturnBound(fired, receiptKind, route = 'direct-announce') {
  const { evidence, receipt } = fired;
  assert.equal(evidence.delegate_return_observed, true, `partial reasons: ${evidence.partial_reasons?.join('; ')}`);
  // Evidence without a route came from the header parser (the direct announce),
  // the same reading classifyTokenEvidence gives it.
  assert.equal(evidence.return_route ?? 'direct-announce', route);
  assert.equal(evidence.return_target_session_hash, hash16(ORIGIN));
  assert.equal(evidence.return_source_session_hash, hash16(DELEGATE));
  assert.equal(evidence.return_target_session_hash, evidence.origin_child_session_hash);
  assert.equal(evidence.return_source_session_hash, evidence.delegate_child_session_hash);
  assert.ok(evidence.event_receipt_kinds.includes(receiptKind), `receipt kinds: ${evidence.event_receipt_kinds.filter((k) => k.startsWith('bound-')).join(', ')}`);
  assert.equal(evidence.terminal_reason, 'exactly-once-token-chain-settled');
  assert.equal(classifyTokenEvidence(evidence), 'PASS-candidate');
  // With no Tempo topology in this offline fire, the next gate is topology.
  assert.equal(receipt.verdict, 'PARTIAL-candidate');
  assert.equal(receipt.failureCategory, 'missing-continuation-topology');
}

/**
 * A targeted return correlated on both legs, and still unbound: no surface ties
 * the woken run to this delivery, so the row stays PARTIAL with that reason.
 */
function assertTargetedCorrelated(fired, receiptKind) {
  const { evidence, receipt } = fired;
  // Correlation never fills the bound-return fields.
  const bound = evidence.event_receipt_kinds.filter((kind) => kind.startsWith('bound-'));
  assert.equal(evidence.delegate_return_observed, false, `a targeted return bound without a stamped join: ${bound.join(', ')}`);
  assert.deepEqual(bound, []);
  assert.equal(evidence.return_route, null);
  assert.equal(evidence.return_target_session_hash, null);
  assert.equal(evidence.return_source_session_hash, null);
  // Both legs are still checked, and recorded as correlation.
  assert.equal(evidence.targeted_return_correlated, true, `partial reasons: ${evidence.partial_reasons?.join('; ')}`);
  assert.ok(evidence.event_receipt_kinds.includes(receiptKind), `receipt kinds: ${evidence.event_receipt_kinds.filter((k) => k.startsWith('correlated-')).join(', ')}`);
  assert.equal(evidence.source_return_observed, true);
  assert.equal(evidence.source_return_run_id_hash, hash16(DELEGATE_RUN));
  assert.equal(evidence.origin_spawn_run_id_hash, hash16(ORIGIN_RUN));
  assert.equal(evidence.targeted_return_run_id_hash, hash16(WAKE_RUN));
  assert.ok(evidence.targeted_return_after_delegate_end_ms >= 0, `woken ${evidence.targeted_return_after_delegate_end_ms} ms after the delegate ended`);
  assert.deepEqual(evidence.partial_reasons, [NO_STAMPED_JOIN]);
  assert.equal(evidence.terminal_reason, 'observation-window-expired');
  assert.equal(classifyTokenEvidence(evidence), 'PARTIAL-candidate');
  assert.equal(receipt.verdict, 'PARTIAL-candidate');
  assert.equal(receipt.failureCategory, 'incomplete-or-nonunique-lifecycle');
}

/** The return did not bind, and the evidence says so the way the live one did. */
function assertReturnUnbound(fired) {
  const { evidence, receipt } = fired;
  assert.equal(evidence.delegate_return_observed, false);
  // Not even correlated: every correlation binding still holds.
  assert.notEqual(evidence.targeted_return_correlated, true);
  assert.equal(evidence.return_target_session_hash, null);
  assert.equal(evidence.return_source_session_hash, null);
  // The return binding is the only thing missing: the control cannot pass for
  // an unrelated reason (identity, traversal or status).
  assert.deepEqual(evidence.partial_reasons, ['bound delegate return not observed']);
  assert.equal(evidence.terminal_reason, 'observation-window-expired');
  assert.equal(classifyTokenEvidence(evidence), 'PARTIAL-candidate');
  assert.equal(receipt.verdict, 'PARTIAL-candidate');
  assert.equal(receipt.failureCategory, 'incomplete-or-nonunique-lifecycle');
}

test('R-CD-TOKEN run 20261029T133725Z: the targeted return is correlated on both legs and stays PARTIAL', async () => {
  const fired = await fireRcdToken();
  // Everything else the live run needed is present: one origin, one delegate,
  // both done, stable traversals, the origin subscription accepted. Only the
  // product-stamped delivery-to-run join is missing.
  assert.equal(fired.evidence.origin_task_unique_count, 1);
  assert.equal(fired.evidence.delegate_task_unique_count, 1);
  assert.equal(fired.evidence.origin_subscription_accepted, true);
  assertTargetedCorrelated(fired, 'correlated-session-message-targeted-return');
});

test('cleanup "delete" removes the origin transcript; the live route still correlates', async () => {
  // The origin is deleted right after its announce; chat.history then answers
  // an empty transcript, and only the live subscription carries the wake.
  const fired = await fireRcdToken({ originDeleted: true });
  assertTargetedCorrelated(fired, 'correlated-session-message-targeted-return');
  assert.equal(fired.evidence.event_receipt_kinds.includes('correlated-target-transcript-targeted-return'), false);
});

test('the origin transcript recovers the correlation the live subscription missed', async () => {
  // The wake ran before any origin subscriber existed (no live frame), and the
  // origin transcript still holds that run's answer.
  const fired = await fireRcdToken({
    originDeleted: false,
    wake: () => [],
    originHistory: (state) => state.round >= WAKE_END_ROUND ? [stamped(text('assistant', state.sentinel), WAKE_RUN)] : [],
  });
  assertTargetedCorrelated(fired, 'correlated-target-transcript-targeted-return');
});

test('agent lifecycle broadcasts from other sessions cannot crowd out the woken run', async () => {
  // A visible run's agent events are broadcast to every operator connection
  // (server-chat.ts:836-841), so a busy gateway sends lifecycle starts of
  // unrelated sessions ahead of the origin's woken run.
  const unrelatedStarts = Array.from({ length: 25 }, (_, i) =>
    lifecycle({ runId: `unrelated-run-${i}`, sessionKey: `agent:main:other-${i}`, phase: 'start' }));
  const fired = await fireRcdToken({
    wake: (state) => [...unrelatedStarts, ...targetedReturnWake({ sentinel: state.sentinel })],
    deliverUnsubscribed: true,
  });
  assertTargetedCorrelated(fired, 'correlated-session-message-targeted-return');
});

test('lifecycle broadcasts before the origin is known cannot crowd out the woken run', async () => {
  const fired = await fireRcdToken({
    preIdentityFrames: Array.from({ length: 25 }, (_, i) =>
      lifecycle({ runId: `early-run-${i}`, sessionKey: `agent:main:early-${i}`, phase: 'start' })),
  });
  assertTargetedCorrelated(fired, 'correlated-session-message-targeted-return');
});

test('delivery order: an answer ahead of its lifecycle start, or ahead of the source leg, still correlates', async () => {
  for (const options of [
    { wake: (state) => targetedReturnWake({ sentinel: state.sentinel, order: 'answer-first' }) },
    // The delegate's transcript shows its answer a few rounds after the wake.
    { delegateAnswerRound: DELEGATE_DONE_ROUND + 4 },
  ]) {
    const fired = await fireRcdToken(options);
    assertTargetedCorrelated(fired, 'correlated-session-message-targeted-return');
  }
});

test('negative: an origin run that started before the delegate finished does not bind', async () => {
  // The origin already knows the sentinel (its own task carries it), so a
  // later origin turn alone proves nothing: the woken run must start after the
  // delegate run ended (row endedAt), the order the targeted return implies.
  for (const wakeAtRound of [6, DELEGATE_SPAWN_ROUND + 1]) {
    const fired = await fireRcdToken({ wakeAtRound });
    assertReturnUnbound(fired);
  }
  // The same on transcript recovery: a sentinel answer written before the
  // delegate ended, in a run other than the bracket run.
  const early = ACCEPTED_AT_MS + 6 * ROUND_MS;
  const fired = await fireRcdToken({
    originDeleted: false,
    wake: () => [],
    originHistory: (state) => [stamped(text('assistant', state.sentinel), 'pre-delegate-run', early)],
  });
  assertReturnUnbound(fired);
});

test('both forms: the direct-announce delivery still binds', async () => {
  const fired = await fireRcdToken({ wake: (state) => directAnnounce({ sentinel: state.sentinel }) });
  assertReturnBound(fired, 'bound-session-message-return', 'direct-announce');
});

const NO_STAMPED_JOIN = 'targeted-return correlated; the origin did not answer with a token the delegate minted';

/** The harness's conclusion, without the two real-clock stamps. */
function harnessView(evidence) {
  const { started: _started, ended: _ended, ...view } = evidence;
  return view;
}

test('negative control: an unrelated origin wake after the delegate ended echoes the sentinel; with no targeted delivery it stays unbound', async () => {
  // The delegate completes and answers correctly (the source leg is present).
  // No targeted delivery reaches the origin. An unrelated session event wakes
  // it after the delegate ended, and that turn echoes the sentinel the origin
  // already knows from its own task.
  const targeted = await fireRcdToken();
  const control = await fireRcdToken({ targetedDelivery: false });
  // The product states differ: only the first delivered the return, and even
  // its input names the delegate run but not the run it starts.
  assert.equal(targeted.gatewayState.targetedDeliveries, 1);
  assert.equal(control.gatewayState.targetedDeliveries, 0);
  assert.deepEqual(targeted.gatewayState.originInputs.map((input) => input.provenance),
    [{ kind: 'internal_system', sourceTool: 'continuation', runId: DELEGATE_RUN }]);
  assert.deepEqual(control.gatewayState.originInputs.map((input) => input.provenance),
    [{ kind: 'internal_system', sourceTool: 'exec' }]);
  // Run ids are opaque. With the same id for both wakes, every byte the
  // harness reads is the same, and so is its conclusion.
  assert.deepEqual(harnessView(control.evidence), harnessView(targeted.evidence));
  const distinctRun = await fireRcdToken({
    targetedDelivery: false,
    wakeRunId: UNRELATED_WAKE_RUN,
    wake: (state) => targetedReturnWake({ sentinel: state.sentinel, startRunId: UNRELATED_WAKE_RUN, answerRunId: UNRELATED_WAKE_RUN }),
  });
  for (const fired of [control, distinctRun]) {
    const bound = fired.evidence.event_receipt_kinds.filter((kind) => kind.startsWith('bound-'));
    assert.equal(fired.evidence.delegate_return_observed, false, `an unrelated echo bound the return: ${bound.join(', ')}`);
    assert.deepEqual(bound, []);
    assert.equal(fired.evidence.return_target_session_hash, null);
    assert.equal(fired.evidence.return_source_session_hash, null);
    assert.deepEqual(fired.evidence.partial_reasons, [NO_STAMPED_JOIN]);
    assert.equal(classifyTokenEvidence(fired.evidence), 'PARTIAL-candidate');
    assert.equal(fired.receipt.verdict, 'PARTIAL-candidate');
    assert.equal(fired.receipt.failureCategory, 'incomplete-or-nonunique-lifecycle');
  }
});

test('negative: the wake answer in another session does not bind', async () => {
  for (const sessionKey of [UNRELATED, DELEGATE, null]) {
    const fired = await fireRcdToken({
      // null: the parent session (the scenario subscribes to it).
      wake: (state) => targetedReturnWake({ sentinel: state.sentinel, sessionKey: sessionKey || state.parentKey }),
      deliverUnsubscribed: true,
    });
    assertReturnUnbound(fired);
  }
  for (const wake of [
    // The answer on the origin, but its run started in another session.
    (state) => [
      lifecycle({ runId: WAKE_RUN, sessionKey: UNRELATED, phase: 'start' }),
      transcript({ sessionKey: ORIGIN, runId: WAKE_RUN, message: text('assistant', state.sentinel) }),
    ],
    // The run started on the origin, but the answer is in another session.
    (state) => [
      lifecycle({ runId: WAKE_RUN, sessionKey: ORIGIN, phase: 'start' }),
      transcript({ sessionKey: UNRELATED, runId: WAKE_RUN, message: text('assistant', state.sentinel) }),
    ],
    // A direct-announce row from the delegate, delivered to another session.
    (state) => directAnnounce({ sentinel: state.sentinel }).map((frame) => ({
      ...frame, payload: { ...frame.payload, sessionKey: UNRELATED },
    })),
  ]) {
    const fired = await fireRcdToken({ wake, deliverUnsubscribed: true });
    assertReturnUnbound(fired);
  }
});

test('negative: transcript recovery keeps every binding', async () => {
  for (const options of [
    // The origin's own bracket run, not a woken run.
    { originHistory: (state) => [stamped(text('assistant', state.sentinel), ORIGIN_RUN)] },
    // An unstamped row.
    { originHistory: (state) => [stamped(text('assistant', state.sentinel), null)] },
    // Another row run's sentinel.
    { originHistory: () => [stamped(text('assistant', `RCDT-RETURN ${tagOf(OTHER_RUN_NONCE)}`), WAKE_RUN)] },
    // No delegate source leg.
    { originHistory: (state) => [stamped(text('assistant', state.sentinel), WAKE_RUN)], delegateAnswer: () => null },
    // Two candidate answers: not exactly one.
    { originHistory: (state) => [stamped(text('assistant', state.sentinel), WAKE_RUN), stamped(text('assistant', state.sentinel), 'second-run')] },
  ]) {
    const fired = await fireRcdToken({
      originDeleted: false,
      wake: () => [],
      ...options,
      originHistory: (state) => state.round >= WAKE_END_ROUND ? options.originHistory(state) : [],
    });
    assertReturnUnbound(fired);
  }
});

test('negative: a wrong sentinel does not bind', async () => {
  for (const answer of [
    (state) => `RCDT-HOP1-${state.tag}`,
    (state) => `${state.sentinel}0`,
    (state) => `RCDT-RETURN-${state.tag}`,
    (state) => `[k6-proof-harness] ${state.sentinel}`,
  ]) {
    const fired = await fireRcdToken({ wake: (state) => targetedReturnWake({ sentinel: state.sentinel, answer: answer(state) }) });
    assertReturnUnbound(fired);
  }
});

test('negative: another run does not bind', async () => {
  const otherSentinel = `RCDT-RETURN ${tagOf(OTHER_RUN_NONCE)}`;
  for (const options of [
    // Another row run's sentinel, from the origin and the delegate alike.
    { wake: () => targetedReturnWake({ sentinel: otherSentinel }), delegateAnswer: () => otherSentinel },
    // The origin's own bracket run, not a woken run: the scheduled bracket echo.
    { wake: (state) => targetedReturnWake({ sentinel: state.sentinel, startRunId: ORIGIN_RUN, answerRunId: ORIGIN_RUN }) },
    // An answer from a run that never started on the origin.
    { wake: (state) => targetedReturnWake({ sentinel: state.sentinel, answerRunId: 'run-that-never-started' }) },
    // An answer with no run identity at all: unbound.
    { wake: (state) => targetedReturnWake({ sentinel: state.sentinel, answerRunId: null }) },
  ]) {
    const fired = await fireRcdToken(options);
    assertReturnUnbound(fired);
  }
});

test('negative: a return without the delegate source binding does not bind', async () => {
  for (const options of [
    // The delegate never answered the sentinel.
    { delegateAnswer: () => 'I could not do that.' },
    // The delegate transcript has no answer at all.
    { delegateAnswer: () => null },
    // The sentinel row in the delegate transcript is not the delegate's run.
    { delegateAnswerRunId: 'continuation:someone-else:1' },
    // A direct-announce row naming another source session.
    { wake: (state) => directAnnounce({ sentinel: state.sentinel, sourceSession: UNRELATED }), delegateAnswer: () => null },
  ]) {
    const fired = await fireRcdToken(options);
    assertReturnUnbound(fired);
  }
});

test('the hidden delivery alone (no woken answer) does not bind', async () => {
  const fired = await fireRcdToken({ wake: (state) => [lifecycle({ runId: WAKE_RUN, sessionKey: ORIGIN, phase: 'start' })] });
  assertReturnUnbound(fired);
});

test('cleanup "delete" that pre-empts the wake leaves nothing to bind (fail closed)', async () => {
  // The origin's resumed announce deletes it before the 250 ms wake hands off:
  // no woken run, an empty transcript, and the row stays PARTIAL.
  const fired = await fireRcdToken({ wake: () => [], deleteAtRound: DELEGATE_DONE_ROUND + 1 });
  assertReturnUnbound(fired);
});

test('the origin child is told how to answer the delegate return on its woken turn', async () => {
  // The woken turn's only run-bound receipt is its own answer (input rows are
  // hidden), so the dispatch asks for the exact sentinel there, after the
  // completion arrives, and never in the bracket turn itself.
  const fired = await fireRcdToken();
  const childTask = JSON.parse(/task=("(?:[^"\\]|\\.)*")/u.exec(fired.dispatch)[1]);
  assert.ok(childTask.includes(`only after an internal task completion contains ${SENTINEL} TOKEN and a token value, reply exactly ${SENTINEL} TOKEN <the token value from that completion>.`));
  assert.ok(childTask.indexOf(SENTINEL) < childTask.indexOf('[[CONTINUE_DELEGATE:'), 'the later-turn instruction precedes the terminal bracket');
  assert.ok(childTask.trimEnd().endsWith('Do not mutate files.'));
});

// The delegate invents a token; the origin can only answer with it after
// receiving that delegate's result. No text sent to the origin carries it.
const withToken = (options = {}) => ({
  delegateAnswer: () => MINTED,
  wake: (state) => targetedReturnWake({ sentinel: state.sentinel, answer: MINTED }),
  ...options,
});

test('minted token: the origin answers with the token the delegate invented, and the return binds', async () => {
  const fired = await fireRcdToken(withToken());
  assertReturnBound(fired, 'bound-session-message-return', 'minted-token');
  assert.equal(fired.evidence.minted_token_hash, hash16(TOKEN));
  assert.equal(fired.evidence.bound_return_run_id_hash, hash16(WAKE_RUN));
  assert.deepEqual(fired.evidence.partial_reasons, []);
  const sent = fired.frames.filter((frame) => frame.method === 'sessions.send').map((frame) => JSON.stringify(frame));
  assert.ok(sent.length === 1 && !sent[0].includes(TOKEN), 'no harness text carries the token');
  assert.ok(!fired.log.includes(TOKEN), 'the evidence carries only the token hash');
});

test('minted token: an answer ahead of the source leg, and one only in the transcript, still bind', async () => {
  const early = await fireRcdToken(withToken({ delegateAnswerRound: DELEGATE_DONE_ROUND + 4 }));
  assertReturnBound(early, 'bound-session-message-return', 'minted-token');
  const recovered = await fireRcdToken(withToken({
    wake: () => [lifecycle({ runId: WAKE_RUN, sessionKey: ORIGIN, phase: 'start' })],
    originHistory: (state) => state.round >= WAKE_END_ROUND ? [stamped(text('assistant', MINTED), WAKE_RUN)] : [],
    originDeleted: false,
  }));
  assertReturnBound(recovered, 'bound-target-transcript-return', 'minted-token');
});

test('minted token negatives: a made-up token, a token of another run or session, and the bracket run never bind', async () => {
  const other = `${SENTINEL} TOKEN zzzz00001111`;
  for (const [name, options] of Object.entries({
    'the origin made one up': { wake: (state) => targetedReturnWake({ sentinel: state.sentinel, answer: other }) },
    'the delegate minted none': { delegateAnswer: (state) => state.sentinel },
    'the delegate row is another run': { delegateAnswerRunId: UNRELATED_WAKE_RUN },
    'the token is not 12 characters': {
      delegateAnswer: () => `${SENTINEL} TOKEN short`,
      wake: (state) => targetedReturnWake({ sentinel: state.sentinel, answer: `${SENTINEL} TOKEN short` }),
    },
    'the answer is in another session': {
      wake: (state) => targetedReturnWake({ sentinel: state.sentinel, answer: MINTED, sessionKey: UNRELATED }),
      deliverUnsubscribed: true,
    },
    'the answer is the bracket run': {
      wake: (state) => targetedReturnWake({ sentinel: state.sentinel, answer: MINTED, answerRunId: ORIGIN_RUN, startRunId: ORIGIN_RUN }),
    },
    'the answer has no run': { wake: (state) => targetedReturnWake({ sentinel: state.sentinel, answer: MINTED, answerRunId: null }) },
  })) {
    const { evidence, receipt } = await fireRcdToken(withToken(options));
    assert.equal(evidence.delegate_return_observed, false, name);
    assert.equal(evidence.return_route, null, name);
    assert.equal(classifyTokenEvidence(evidence), 'PARTIAL-candidate', name);
    assert.equal(receipt.verdict, 'PARTIAL-candidate', name);
  }
});

test('minted token: a token already in the delegate task is not minted', async () => {
  const fired = await fireRcdToken(withToken({ delegateTaskSuffix: ` ${TOKEN}` }));
  assert.equal(fired.evidence.minted_token_hash, null);
  assert.equal(fired.evidence.delegate_return_observed, false);
});
