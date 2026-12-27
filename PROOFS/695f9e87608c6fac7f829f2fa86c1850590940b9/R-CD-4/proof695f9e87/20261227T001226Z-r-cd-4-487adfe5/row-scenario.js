/**
 * Scenario: R-CD-4 — continue_delegate with targetSessionKey (cross-session return).
 *
 * Repeatable mode creates disposable dispatch/target sessions so the proof does
 * not depend on the live #sprites/main lane. The dispatch session asks the
 * agent to call continue_delegate(..., targetSessionKey=<target>). The harness
 * subscribes to both sessions and verifies the delayed return/wake lands in the
 * target session and not the dispatching parent.
 *
 * The target's TARGET-ACK counts only from a stamped run other than the
 * priming run, after the priming reply, on both the live and the transcript
 * path (openclaw-bootstrap#1727): the priming prompt names the ack, so the
 * priming run restating it used to satisfy the assistant-text path.
 *
 * Dispatch vs delegate. A sessions.send answer proves only that the parent's
 * turn started (dispatch_send_accepted). The delegate counts only from the
 * parent's own continue_delegate call (task carries the row nonce) paired by
 * toolCallId with a non-error toolResult reporting status "scheduled" and
 * naming this row's target (delegate_scheduled), the binding R-CD-1 uses. With
 * only the send accepted, the row fails closed: "no scheduled continue_delegate
 * receipt". The dispatch prompt asks for a direct call: since openclaw
 * 7a8857205d96 continue_delegate is catalogMode "direct-only", absent from the
 * Tool Search catalog, so tool_search/dispatch_action cannot reach it.
 */
import ws from 'k6/ws';
import { check } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import crypto from 'k6/crypto';
import { connectFrame, nonce, RequestTracker, redactEvent } from '../lib/gateway-ws.js';
import { loadManifestFromEnv, validateManifest } from '../lib/manifest-loader.js';
import { childSessionKeysForRow } from '../lib/row-child-correlation.mjs';
import {
  R_CD_4_DURATION_THRESHOLD_MS,
  R_CD_4_OBSERVATION_WINDOW_MS,
  rCd4ChildAuthority,
  rCd4DelegateScheduledReceipt,
  rCd4HistoryObservation,
  rCd4ReturnReceipt,
  rCd4SessionMessageObservation,
  rCd4ShouldScheduleEarlyClose,
  rCd4TargetReadyCandidate,
  rCd4TaskIdentityToken,
  rCd4TaskPrompt,
} from '../lib/r-cd-4-authority.mjs';
import { closeSocketAfterDelay } from '../lib/socket-close.js';
import { createHeartbeatAckTracker, messageRunId } from '../lib/wake-turn-receipt.mjs';
import { createChildObserver, createPreflightGate, failClosedVerdict, reconcileChildIdentity } from '../lib/child-observer.mjs';
import { createToolReceiptTracker, toolReceiptsFromHistory } from '../lib/sentinel-binding.mjs';
import { onMessageWithToolResults } from '../lib/tool-result-backfill.mjs';
import { k6TimeoutMs } from '../lib/k6-timeout.mjs';

export const options = {
  scenarios: {
    r_cd_4_target_session: {
      executor: 'shared-iterations',
      vus: 1,
      iterations: 1,
      maxDuration: '120s',
    },
  },
  thresholds: {
    proof_failures: ['count==0'],
    r_cd_4_duration: [`p(95)<${R_CD_4_DURATION_THRESHOLD_MS}`],
  },
};

const failures = new Counter('proof_failures');
const duration = new Trend('r_cd_4_duration');

const manifest = loadManifestFromEnv();
const DEFAULTS = {
  sessionKey: 'main',
  seat: 'ronan-dgx',
  mode: 'silent-wake',
  delaySeconds: 1,
  promptTemplate: 'RCD4:{{nonceSuffix16}} Proof nonce {{nonce}}: reply with TARGET-RECEIVED and the nonce. Do not mutate files. Do not post to any channel.',
  idempotencyKeyPrefix: 'R-CD-4',
};

function boolEnv(name) {
  return (__ENV[name] || '').toLowerCase() === 'true';
}

function invocationCfg() {
  const inv = manifest?.invocation || {};
  return {
    tool: inv.tool || 'continue_delegate',
    mode: inv.mode || __ENV.OPENCLAW_DELEGATE_MODE || DEFAULTS.mode,
    delaySeconds: Number(inv.delaySeconds ?? __ENV.OPENCLAW_DELAY_SECONDS ?? DEFAULTS.delaySeconds),
    promptTemplate: inv.promptTemplate || DEFAULTS.promptTemplate,
    idempotencyKeyPrefix: inv.idempotencyKeyPrefix || DEFAULTS.idempotencyKeyPrefix,
    targetSessionKey: inv.targetSessionKey || __ENV.OPENCLAW_TARGET_SESSION_KEY || null,
  };
}

export default function () {
  const url = __ENV.OPENCLAW_GATEWAY_WS || 'ws://127.0.0.1:18789';
  const token = __ENV.OPENCLAW_GATEWAY_TOKEN;
  const requestedSessionKey = manifest?.sessionKey || __ENV.OPENCLAW_SESSION_KEY || DEFAULTS.sessionKey;
  let sessionKey = requestedSessionKey;
  const createDisposableSessions = boolEnv('OPENCLAW_CREATE_DISPOSABLE_SESSIONS') || boolEnv('OPENCLAW_CREATE_DISPOSABLE_SESSION');
  const seat = manifest?.seat || __ENV.OPENCLAW_SEAT_NAME || DEFAULTS.seat;
  const rowNonce = nonce('R-CD-4');
  const taskIdentityToken = rCd4TaskIdentityToken(rowNonce);
  const inv = invocationCfg();
  let targetSessionKey = inv.targetSessionKey;

  if (!token) {
    console.error('OPENCLAW_GATEWAY_TOKEN is required');
    failures.add(1);
    return;
  }

  if (!targetSessionKey && !createDisposableSessions) {
    console.error('OPENCLAW_TARGET_SESSION_KEY is required for R-CD-4 unless OPENCLAW_CREATE_DISPOSABLE_SESSIONS=true');
    failures.add(1);
    return;
  }

  if (manifest) {
    const errors = validateManifest(manifest);
    if (errors.length > 0) {
      console.warn(`Manifest validation warnings: ${errors.join('; ')}`);
    }
  }

  const evidence = {
    row: 'R-CD-4',
    manifest_loaded: !!manifest,
    nonce: rowNonce,
    task_identity_token: taskIdentityToken,
    seat,
    requestedSessionKey,
    sessionKey,
    targetSessionKey,
    parent_session_created: false,
    target_session_created: false,
    target_primed: false,
    target_priming_run_id: null,
    target_return_unbound_reason: null,
    target_return_source: null,
    parent_return_source: null,
    created_parent_session_key: null,
    created_target_session_key: null,
    candidateSha: manifest?.candidateSha || __ENV.OPENCLAW_CANDIDATE_SHA || 'unset',
    started: new Date().toISOString(),
    // sessions.send answered OK for the parent dispatch: the turn started. Not delegate acceptance.
    dispatch_send_accepted: false,
    // The parent's nonce-bound continue_delegate toolResult reported "scheduled" for this target.
    delegate_scheduled: false,
    delegate_receipt: null,
    delegate_receipt_source: null,
    delegate_receipt_reason: null,
    agent_turn_observed: false,
    child_completed: false,
    child_session: null,
    child_session_candidates: [],
    child_session_ambiguous: false,
    child_session_invalid: false,
    return_in_target: false,
    return_in_parent: false,
    target_return_candidate: null,
    parent_return_candidate: null,
    target_return_receipt: null,
    parent_return_receipt: null,
    dispatch_accepted_at_ms: null,
    wake_gate_ms: Number(__ENV.OPENCLAW_MIN_DELEGATE_DELAY_MS || 5000),
    reason_hash: null,
    reason_length: null,
    delegate_mode: null,
    child_status: null,
    event_child_candidates: [],
    child_identity_reason: null,
    return_history_requests: 0,
    trace_id: null,
    preflight: null,
    observation_refused: null,
    verdict_reason: null,
    redacted_events: [],
  };

  const started = Date.now();
  const gate = createPreflightGate('R-CD-4');
  // The delegate child is spawned by the dispatching parent session, so its
  // own row names the parent in spawnedBy.
  const observer = createChildObserver({ rootSessionKey: () => sessionKey });

  const res = ws.connect(url, {}, (socket) => {
    const tracker = new RequestTracker();
    let createPhase = 'none';
    let returnCloseScheduled = false;
    let returnHistoryPollScheduled = false;
    let returnHistoryPollInFlight = false;
    let returnHistoryPhase = null;
    // Created once the parent and target keys are final (startProofFlow).
    let heartbeatTarget = null;
    let heartbeatParent = null;
    let parentDispatchStarted = false;
    let sendPhase = null;
    // Created at dispatch, once the parent key is final (as R-CD-1 does).
    let delegateTracker = null;
    const historyDelegateReceipts = [];

    function settleDelegateReceipt(source) {
      if (evidence.delegate_scheduled) return;
      const receipts = [
        ...(delegateTracker ? delegateTracker.receipts() : []),
        ...historyDelegateReceipts,
      ];
      const graded = rCd4DelegateScheduledReceipt(receipts, { targetSessionKey });
      evidence.delegate_receipt_reason = graded.reason;
      if (!graded.scheduled) return;
      evidence.delegate_scheduled = true;
      evidence.delegate_receipt = graded.receipt;
      evidence.delegate_receipt_source = source;
      console.log(`✓ continue_delegate toolResult scheduled for the target session (${source})`);
    }

    function finalizeReturnReceipts() {
      evidence.target_return_receipt = rCd4ReturnReceipt(
        evidence.target_return_candidate,
        evidence.child_session,
      );
      evidence.parent_return_receipt = rCd4ReturnReceipt(
        evidence.parent_return_candidate,
        evidence.child_session,
      );
      evidence.return_in_target = evidence.target_return_receipt !== null;
      evidence.return_in_parent = evidence.parent_return_receipt !== null;
      if (evidence.return_in_target) {
        evidence.child_completed = true;
      }
    }

    function observeChildSessionKey(possibleChild) {
      if (!possibleChild) return false;
      const authority = rCd4ChildAuthority([
        ...evidence.child_session_candidates,
        possibleChild,
      ]);
      evidence.child_session_candidates = authority.observedChildSessionKeys;
      evidence.child_session_invalid = evidence.child_session_candidates
        .some((value) => value === sessionKey || value === targetSessionKey);
      evidence.child_session = evidence.child_session_invalid
        ? null
        : authority.childSessionKey;
      evidence.child_session_ambiguous = authority.ambiguous;
      if (authority.ambiguous || evidence.child_session_invalid) {
        evidence.child_completed = false;
        console.warn('✗ conflicting or invalid nonce-bound child identity observed');
      }
      finalizeReturnReceipts();
      return !authority.ambiguous &&
        !evidence.child_session_invalid &&
        authority.childSessionKey === possibleChild;
    }

    function applyReturnObservation(observation, source) {
      if (observation.targetCandidate) {
        evidence.target_return_candidate = observation.targetCandidate;
        evidence.target_return_source = observation.targetCandidate.source || 'assistant-text';
        evidence.agent_turn_observed = true;
        console.log(`✓ nonce-bound TARGET-RECEIVED candidate landed in target session (${source})`);
      }
      if (observation.parentCandidate) {
        evidence.parent_return_candidate = observation.parentCandidate;
        evidence.parent_return_source = observation.parentCandidate.source || 'assistant-text';
        console.warn(`✗ nonce-bound TARGET-RECEIVED candidate landed in parent session (${source})`);
      }
      finalizeReturnReceipts();
    }

    function requestReturnHistories(delayMs) {
      if (!evidence.dispatch_send_accepted || returnHistoryPollScheduled || returnHistoryPollInFlight) return;
      returnHistoryPollScheduled = true;
      socket.setTimeout(() => {
        returnHistoryPollScheduled = false;
        returnHistoryPollInFlight = true;
        returnHistoryPhase = 'target';
        // Re-read until a receipt binds or the observation window closes.
        evidence.return_history_requests += 1;
        tracker.send(socket, 'chat.history', { sessionKey: targetSessionKey, limit: 200 });
      }, k6TimeoutMs(delayMs));
    }

    function finishReturnHistoryPoll() {
      returnHistoryPollInFlight = false;
      returnHistoryPhase = null;
      if (!evidence.target_return_receipt && !evidence.parent_return_receipt) {
        requestReturnHistories(2000);
      }
    }

    function createParent(socket) {
      createPhase = 'parent';
      const parentKey = `r-cd-4-parent-${rowNonce}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
      tracker.send(socket, 'sessions.create', {
        key: parentKey,
        label: `k6 R-CD-4 parent ${rowNonce}`,
      });
    }

    function createTarget(socket) {
      createPhase = 'target';
      const targetKey = `r-cd-4-target-${rowNonce}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
      tracker.send(socket, 'sessions.create', {
        key: targetKey,
        label: `k6 R-CD-4 target ${rowNonce}`,
      });
    }

    function dispatchParent(socket) {
      if (parentDispatchStarted) return;
      parentDispatchStarted = true;
      sendPhase = 'parent-dispatch';
      const prompt = rCd4TaskPrompt(inv.promptTemplate, rowNonce);
      evidence.reason_hash = crypto.sha256(prompt, 'hex').slice(0, 16);
      evidence.reason_length = prompt.length;
      evidence.delegate_mode = inv.mode;
      // The proven R-CD-1 phrasing: a direct call (continue_delegate is direct-only since openclaw 7a8857205d96).
      const agentInstruction = `[k6-proof-harness] Call continue_delegate with task="${prompt}", mode="${inv.mode}", delaySeconds=${inv.delaySeconds}, targetSessionKey="${targetSessionKey}". This is a proof run — no other action needed.`;
      delegateTracker = createToolReceiptTracker({ sessionKey, toolName: 'continue_delegate', argField: 'task', needle: rowNonce });
      tracker.send(socket, 'sessions.send', {
        key: sessionKey,
        message: agentInstruction,
        idempotencyKey: `${inv.idempotencyKeyPrefix}-${rowNonce}`,
      });
      for (const delayMs of [8000, 25000, 50000, 70000]) {
        socket.setTimeout(() => observer.poll(), k6TimeoutMs(delayMs));
      }
      socket.setTimeout(() => socket.close(), k6TimeoutMs(R_CD_4_OBSERVATION_WINDOW_MS));
    }

    function startProofFlow(socket) {
      heartbeatTarget = createHeartbeatAckTracker({ sessionKey: targetSessionKey, marker: 'TARGET-ACK', nonce: rowNonce });
      heartbeatParent = createHeartbeatAckTracker({ sessionKey, marker: 'TARGET-ACK', nonce: rowNonce });
      tracker.send(socket, 'sessions.messages.subscribe', { key: sessionKey });
      tracker.send(socket, 'sessions.messages.subscribe', { key: targetSessionKey });

      socket.setTimeout(() => {
        sendPhase = 'target-prime';
        const agentInstruction =
          `[k6-proof-harness] R-CD-4 target priming nonce ${rowNonce}. ` +
          `Reply exactly TARGET-READY ${rowNonce} now. On a later turn, only after an internal ` +
          `task completion contains TARGET-RECEIVED ${rowNonce}, reply exactly TARGET-ACK ${rowNonce}.`;
        tracker.send(socket, 'sessions.send', {
          key: targetSessionKey,
          message: agentInstruction,
          idempotencyKey: `${inv.idempotencyKeyPrefix}-TARGET-PRIME-${rowNonce}`,
        });
      }, 500);
    }

    function afterHello(socket) {
      if (createDisposableSessions) {
        socket.setTimeout(() => createParent(socket), 250);
      } else {
        socket.setTimeout(() => startProofFlow(socket), 500);
      }
    }

    // #563 item 2: only the observer binding (own spawnedBy + own spawn task)
    // binds; nonce-bound event candidates cross-check it. Ambiguity or
    // disagreement marks the identity ambiguous and binds nothing.
    function observeBoundChild() {
      const bound = observer.boundChild(rowNonce, taskIdentityToken ? [taskIdentityToken] : []);
      const identity = reconcileChildIdentity({ observerBinding: bound, eventCandidates: evidence.event_child_candidates });
      evidence.child_identity_reason = identity.reason;
      if (identity.conflict) {
        evidence.child_session_candidates = [...new Set([
          ...evidence.child_session_candidates, ...bound.candidates, ...evidence.event_child_candidates,
        ])];
        evidence.child_session_ambiguous = true;
        evidence.child_session = null;
        evidence.child_completed = false;
        finalizeReturnReceipts();
        return;
      }
      for (const candidate of identity.childSessionKey ? [identity.childSessionKey] : []) {
        if (!observeChildSessionKey(candidate)) continue;
        evidence.child_status = observer.childStatus(candidate);
        // Old ledger predicate: task status 'completed'. Current equivalent:
        // the bound child's own row status 'done' (sessions-row.ts:28-36).
        if (observer.childCompleted(candidate) && !evidence.child_completed) {
          evidence.child_completed = true;
          console.log('✓ Child run completed (session row status done)');
          requestReturnHistories(0);
        }
      }
    }

    socket.on('open', () => {
      socket.send(connectFrame(token));
      observer.attach(
        (method, params) => tracker.send(socket, method, params),
        (delayMs, fn) => socket.setTimeout(fn, k6TimeoutMs(delayMs)),
      );
      socket.setTimeout(() => { if (gate.timeout(10000)) socket.close(); }, 10000);
    });

    onMessageWithToolResults(socket, (raw) => {
      try {
        const msg = JSON.parse(raw);
        const preflight = gate.observe(msg);
        if (preflight === 'refused') {
          console.error(`✗ R-CD-4 preflight refused before dispatch: ${gate.result.reason}`);
          socket.close();
          return;
        }
        if (preflight === 'ready') afterHello(socket);
        const observed = observer.claim(msg);
        const classified = tracker.classify(msg);
        if (observed) {
          observer.handle(observed, classified);
          observeBoundChild();
        }

        evidence.redacted_events.push({
          ts: Date.now(),
          kind: classified.kind,
          method: classified.method || null,
          event: classified.event || null,
          ok: classified.ok !== undefined ? classified.ok : null,
          data: classified.payload ? redactEvent(classified.payload) : null,
        });

        if (classified.kind === 'response' && classified.method === 'sessions.create') {
          if (classified.ok && classified.payload) {
            const createdKey = classified.payload.key;
            if (createPhase === 'parent') {
              sessionKey = createdKey || sessionKey;
              evidence.sessionKey = sessionKey;
              evidence.parent_session_created = true;
              evidence.created_parent_session_key = sessionKey;
              console.log(`✓ disposable parent session created: ${sessionKey}`);
              createTarget(socket);
            } else if (createPhase === 'target') {
              targetSessionKey = createdKey || targetSessionKey;
              evidence.targetSessionKey = targetSessionKey;
              evidence.target_session_created = true;
              evidence.created_target_session_key = targetSessionKey;
              console.log(`✓ disposable target session created: ${targetSessionKey}`);
              createPhase = 'done';
              startProofFlow(socket);
            }
          } else {
            console.error(`✗ sessions.create rejected: ${JSON.stringify(classified.error)}`);
            failures.add(1);
            socket.close();
          }
        }

        if (classified.kind === 'response' && classified.method === 'sessions.send') {
          if (classified.ok && classified.payload) {
            if (sendPhase === 'parent-dispatch') {
              evidence.dispatch_send_accepted = true;
              evidence.dispatch_accepted_at_ms = Date.now();
              if (classified.payload.traceId) evidence.trace_id = classified.payload.traceId;
              console.log('✓ sessions.send accepted — parent turn started for R-CD-4 (not yet a delegate receipt)');
              requestReturnHistories(1000);
            } else {
              console.log('✓ target priming turn accepted');
            }
          } else if (classified.error) {
            console.error(`✗ sessions.send rejected: ${JSON.stringify(classified.error)}`);
            failures.add(1);
          }
        }

        if (!observed && classified.kind === 'response' && classified.method === 'chat.history') {
          const polledSessionKey = returnHistoryPhase === 'parent' ? sessionKey : targetSessionKey;
          if (classified.ok) {
            const messages = Array.isArray(classified.payload?.messages)
              ? classified.payload.messages
              : [];
            if (returnHistoryPhase === 'parent') {
              // Transcript fallback for the delegate receipt, same call/result binding.
              historyDelegateReceipts.splice(0, historyDelegateReceipts.length,
                ...toolReceiptsFromHistory(messages, { toolName: 'continue_delegate', argField: 'task', needle: rowNonce }));
              settleDelegateReceipt('chat.history');
            }
            applyReturnObservation(rCd4HistoryObservation({
              messages,
              sessionKey: polledSessionKey,
              targetSessionKey,
              parentSessionKey: sessionKey,
              nonce: rowNonce,
              elapsedMs: evidence.dispatch_accepted_at_ms
                ? Date.now() - evidence.dispatch_accepted_at_ms
                : 0,
              wakeGateMs: evidence.wake_gate_ms,
            }), 'chat.history');
          }
          if (returnHistoryPhase === 'target') {
            returnHistoryPhase = 'parent';
            tracker.send(socket, 'chat.history', { sessionKey, limit: 200 });
          } else {
            finishReturnHistoryPoll();
          }
        }

        if (classified.kind === 'event') {
          const eventName = classified.event || '';
          const eventData = classified.data || {};
          if (!evidence.target_primed) {
            const ready = rCd4TargetReadyCandidate({
              eventName,
              eventData,
              targetSessionKey,
              nonce: rowNonce,
            });
            if (ready) {
              evidence.target_primed = true;
              // The woken turn must be a different run than this priming turn.
              evidence.target_priming_run_id = messageRunId(eventData.message, eventData);
              // Review F5: an unstamped priming run cannot be excluded, so no target ack
              // can bind (the authority helpers refuse a list with a missing run id).
              if (!evidence.target_priming_run_id) evidence.target_return_unbound_reason = 'the target priming reply carries no run id; the priming run cannot be excluded, so no target ack can bind';
              console.log('✓ target session primed for continuation consumption acknowledgement');
              socket.setTimeout(() => dispatchParent(socket), 100);
            }
          }
          const observedChildren = childSessionKeysForRow(
            eventData,
            rowNonce,
            taskIdentityToken ? [taskIdentityToken] : [],
          );
          for (const observedChild of observedChildren) {
            if (!evidence.event_child_candidates.includes(observedChild)) evidence.event_child_candidates.push(observedChild);
          }
          if (observedChildren.length) observeBoundChild();

          if (delegateTracker && delegateTracker.observe(eventName, eventData)) settleDelegateReceipt('session.message');

          if (eventName === 'agent' && evidence.dispatch_send_accepted) {
            evidence.agent_turn_observed = true;
          }

          if (eventName === 'session.message' && evidence.dispatch_send_accepted) {
            const elapsed = evidence.dispatch_accepted_at_ms ? Date.now() - evidence.dispatch_accepted_at_ms : 0;
            const observation = rCd4SessionMessageObservation({
              eventName,
              eventData,
              targetSessionKey,
              parentSessionKey: sessionKey,
              nonce: rowNonce,
              elapsedMs: elapsed,
              wakeGateMs: evidence.wake_gate_ms,
              // #1727: the priming run's own words never count as the woken ack.
              excludeTargetRunIds: [evidence.target_priming_run_id],
            });
            // #567: a continuation return wakes the target as a heartbeat turn,
            // answered through heartbeat_respond. Bound to the target session,
            // after priming and dispatch, outside the priming run; in the parent
            // any nonce-bound heartbeat ack is a parent landing.
            const targetHeartbeat = heartbeatTarget ? heartbeatTarget.observe(eventData, {
              windowOpen: evidence.target_primed && evidence.dispatch_send_accepted,
              excludeRunIds: [evidence.target_priming_run_id],
            }) : null;
            const parentHeartbeat = heartbeatParent ? heartbeatParent.observe(eventData, { windowOpen: evidence.dispatch_send_accepted }) : null;
            if (targetHeartbeat && !observation.targetCandidate) observation.targetCandidate = targetHeartbeat;
            if (parentHeartbeat && !observation.parentCandidate) observation.parentCandidate = parentHeartbeat;
            applyReturnObservation(observation, 'session.message');

            if (!observation.targetCandidate && !observation.parentCandidate) {
              evidence.agent_turn_observed = true;
              console.log(observation.genericWakeObserved
                ? '✓ generic post-gate session.message event observed'
                : '✓ initial pre-gate session.message event observed (dispatching agent turn)');
            }
          }
        }

        if (evidence.dispatch_send_accepted &&
            rCd4ShouldScheduleEarlyClose({
              parentReturnReceipt: evidence.parent_return_receipt,
            }) &&
            !returnCloseScheduled) {
          returnCloseScheduled = true;
          closeSocketAfterDelay(socket, 2000);
        }
      } catch (e) {
        console.warn(`parse error: ${e}`);
      }
    });

    socket.on('error', (e) => {
      console.error(`ws error: ${e && e.error ? e.error() : e}`);
      failures.add(1);
    });
  });

  evidence.ended = new Date().toISOString();
  evidence.duration_ms = Date.now() - started;
  evidence.preflight = gate.result;
  Object.assign(evidence, observer.summary());
  duration.add(evidence.duration_ms);
  if (!evidence.delegate_scheduled && !evidence.delegate_receipt_reason) {
    evidence.delegate_receipt_reason = rCd4DelegateScheduledReceipt([], { targetSessionKey }).reason;
  }

  check(res, { 'websocket connected': (r) => r && r.status === 101 });
  check(null, {
    'target session primed': () => evidence.target_primed,
    'dispatch sessions.send accepted (turn started)': () => evidence.dispatch_send_accepted,
    'continue_delegate toolResult scheduled for the target (nonce-bound)': () => evidence.delegate_scheduled,
    'dispatching agent turn observed': () => evidence.agent_turn_observed,
    'nonce-bound child identity observed': () => evidence.child_session !== null,
    'nonce-bound child identity is unambiguous': () => !evidence.child_session_ambiguous,
    'nonce-bound child identity is not parent or target': () => !evidence.child_session_invalid,
    'nonce-bound target consumption ack observed': () => evidence.target_return_receipt !== null,
    'no nonce-bound parent return receipt': () => evidence.parent_return_receipt === null,
    'preflight: every row method advertised': () => gate.result?.ok === true,
    'child observer not refused': () => !evidence.observation_refused,
  });

  if (!evidence.target_primed || !evidence.dispatch_send_accepted || !evidence.delegate_scheduled ||
      !evidence.agent_turn_observed || !evidence.child_session ||
      evidence.child_session_ambiguous || evidence.child_session_invalid ||
      !evidence.target_return_receipt || evidence.parent_return_receipt) {
    failures.add(1);
  }

  const passed = evidence.target_primed && evidence.dispatch_send_accepted && evidence.delegate_scheduled &&
    evidence.agent_turn_observed &&
    evidence.child_session !== null && !evidence.child_session_ambiguous &&
    !evidence.child_session_invalid &&
    evidence.target_return_receipt !== null &&
    evidence.parent_return_receipt === null;
  const finalVerdict = failClosedVerdict(passed ? 'PASS-candidate' : 'PARTIAL-candidate', { gate, observer });
  evidence.verdict_reason = finalVerdict.reason;
  if (finalVerdict.reason) failures.add(1);
  // A started turn is not a delegate: with no scheduled receipt the row names why.
  if (!evidence.verdict_reason && evidence.dispatch_send_accepted && !evidence.delegate_scheduled) {
    evidence.verdict_reason = evidence.delegate_receipt_reason;
  }

  console.log(`R_CD_4_EVIDENCE ${JSON.stringify(evidence)}`);
  console.log(`\n--- R-CD-4 EVIDENCE SUMMARY ---`);
  console.log(JSON.stringify(evidence, null, 2));
  console.log(`--- END EVIDENCE ---`);
  console.log(`\n[R-CD-4] VERDICT: ${finalVerdict.verdict}`);
}

export function handleSummary(data) {
  const timestamp = new Date().toISOString();
  const passRate = data.metrics.proof_failures?.values?.count === 0;
  const summary = {
    row: 'R-CD-4',
    sha: __ENV.OPENCLAW_CANDIDATE_SHA || 'unset',
    seat: __ENV.OPENCLAW_SEAT_NAME || 'ronan-dgx',
    timestamp,
    verdict: passRate ? 'PASS-candidate' : 'PARTIAL-candidate',
    metrics: {
      duration_ms: data.metrics.r_cd_4_duration?.values || null,
      failures: data.metrics.proof_failures?.values?.count || 0,
    },
  };

  return {
    stdout: `\n[R-CD-4] Summary: ${summary.verdict} | SHA: ${summary.sha} | Seat: ${summary.seat}\n`,
    'r-cd-4-summary.json': JSON.stringify(summary, null, 2),
  };
}
