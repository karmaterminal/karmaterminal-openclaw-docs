/**
 * Scenario: R-CW-IDLE-WAKE — continue_work() idle wake after the electing
 * request is gone (docs#638, openclaw-bootstrap#1974).
 *
 * R-CW-1 sends from one socket that stays open through the fire, waits 5 s and
 * binds the wake by transcript order. A wake whose inherited async scope ends
 * with the electing request (the C″ abort: "Embedded agent failed before
 * reply: This operation was aborted") can pass that shape, and a fold grades
 * PARTIAL there. This row removes both escapes:
 *
 *   1. An OBSERVER socket connects first, creates the disposable session and
 *      subscribes to it. It never sends a turn.
 *   2. An ELECTOR socket connects and sends one sessions.send asking for
 *      continue_work with delaySeconds ≥ 45 (manifest: 60).
 *   3. When the observer sees the electing run's lifecycle end, the elector
 *      closes. The request and its connection are both gone long before
 *      dueAt. The elector is closed at dueAt minus the margin regardless.
 *   4. The observer waits for a lifecycle start of a DIFFERENT run in the
 *      session, that run's end, then reads chat.history (read-only; it never
 *      enqueues a turn) to bind CW-IDLE-WOKE <nonce> to that run.
 *
 * The scenario grades only what it can see (gradeIdleWakeObservation). The
 * journal half (idle retry on reply-run end before the timer; no fold, abort
 * or reply-run failure in the window) is graded by run-proofs.sh after the
 * journal capture (scripts/grade-idle-wake.mjs), which can only lower a PASS
 * to FAIL. Any failed predicate is FAIL-candidate, never PARTIAL.
 *
 * Two concurrent sockets need k6/websockets (the event-loop API): k6/ws's
 * connect() blocks its VU until the socket closes.
 *
 * References:
 *   - Plan: karmaterminal/karmaterminal-openclaw-docs#638
 *   - Manifest: tools/k6-proofs/manifests/r-cw-idle-wake.json
 *   - Predicates: tools/k6-proofs/lib/idle-wake-journal.mjs
 */
import { WebSocket } from 'k6/websockets';
import { setTimeout } from 'k6/timers';
import { check } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import crypto from 'k6/crypto';
import { connectFrame, nonce, RequestTracker, redactEvent } from '../lib/gateway-ws.js';
import { loadManifestFromEnv, validateManifest } from '../lib/manifest-loader.js';
import { continueWorkChain } from '../lib/continue-work-chain.mjs';
import { gatewayLifecyclePhase, gatewayLifecycleRunId, gatewayLifecycleSessionKey } from '../lib/gateway-lifecycle.js';
import {
  DUE_MARGIN_MS,
  IDLE_WAKE_DONE_MARKER,
  IDLE_WAKE_ROW,
  IDLE_WAKE_SCHEDULED_MARKER,
  MIN_IDLE_WAKE_DELAY_SECONDS,
  gradeIdleWakeObservation,
  isFoldNoteFor,
} from '../lib/idle-wake-journal.mjs';

const manifest = loadManifestFromEnv();
const DEFAULTS = {
  sessionKey: 'main',
  seat: 'unset',
  delaySeconds: 60,
  reason: 'k6-proof-R-CW-IDLE-WAKE-{{nonce}}',
  idempotencyKeyPrefix: 'R-CW-IDLE-WAKE',
};
const inv = (() => {
  const m = manifest?.invocation || {};
  return {
    delaySeconds: Number(m.delaySeconds ?? DEFAULTS.delaySeconds),
    reason: m.reason || DEFAULTS.reason,
    idempotencyKeyPrefix: m.idempotencyKeyPrefix || DEFAULTS.idempotencyKeyPrefix,
  };
})();
// Wake due, plus the wake turn, plus history reads.
const RUN_BUDGET_MS = (inv.delaySeconds + 120) * 1000;

export const options = {
  scenarios: {
    r_cw_idle_wake: {
      executor: 'shared-iterations',
      vus: 1,
      iterations: 1,
      maxDuration: `${Math.ceil(RUN_BUDGET_MS / 1000) + 30}s`,
    },
  },
  thresholds: {
    proof_failures: ['count==0'],
    r_cw_idle_wake_duration: [`p(95)<${RUN_BUDGET_MS + 20000}`],
  },
};

const failures = new Counter('proof_failures');
const duration = new Trend('r_cw_idle_wake_duration');

function sha16(value) {
  return value ? crypto.sha256(String(value), 'hex').slice(0, 16) : null;
}

export default function () {
  const url = __ENV.OPENCLAW_GATEWAY_WS || 'ws://127.0.0.1:18789';
  const token = __ENV.OPENCLAW_GATEWAY_TOKEN;
  const seat = manifest?.seat || __ENV.OPENCLAW_SEAT_NAME || DEFAULTS.seat;
  const rowNonce = nonce(IDLE_WAKE_ROW);
  const wakeReason = inv.reason.replace(/\{\{nonce\}\}/g, rowNonce);
  const started = Date.now();

  const evidence = {
    row: IDLE_WAKE_ROW,
    manifest_loaded: !!manifest,
    nonce: rowNonce,
    seat,
    sessionKey: null,
    session_created: false,
    candidateSha: manifest?.candidateSha || __ENV.OPENCLAW_CANDIDATE_SHA || 'unset',
    started: new Date(started).toISOString(),
    delaySeconds: inv.delaySeconds,
    due_margin_ms: DUE_MARGIN_MS,
    // Receipts (see manifest expectedReceipts).
    tool_invoke_accepted: false,
    continue_work_tool_result_scheduled: false,
    electing_run_ended: false,
    electing_request_drained: false,
    wake_run_distinct: false,
    wake_run_succeeded: false,
    wake_nonce_reply: false,
    no_fold_observed: true,
    no_abort_observed: true,
    // The journal half is graded after capture by run-proofs.sh; a run that
    // skips it cannot PASS (evidence-writer refuses this row).
    journal_grade_required: true,
    // Timeline, harness clock (ms since epoch).
    send_sent_at_ms: null,
    send_response_at_ms: null,
    electing_end_at_ms: null,
    electing_end_yielded: null,
    elector_close_requested_at_ms: null,
    elector_closed_at_ms: null,
    wake_start_at_ms: null,
    wake_end_at_ms: null,
    due_lower_bound_ms: null,
    accepted_run_fingerprint: null,
    wake_run_fingerprint: null,
    chain_reason: null,
    history_reads: 0,
    observation_grade: null,
    reason_hash: crypto.sha256(wakeReason, 'hex').slice(0, 16),
    reason_length: wakeReason.length,
    trace_id: null,
    redacted_events: [],
  };

  if (!token) {
    console.error('OPENCLAW_GATEWAY_TOKEN is required');
    failures.add(1);
    return;
  }
  if (!Number.isFinite(inv.delaySeconds) || inv.delaySeconds < MIN_IDLE_WAKE_DELAY_SECONDS) {
    console.error(`R-CW-IDLE-WAKE refuses delaySeconds=${inv.delaySeconds}: it must be at least ${MIN_IDLE_WAKE_DELAY_SECONDS} so the electing request can drain first`);
    failures.add(1);
    return;
  }
  if (manifest) {
    const errors = validateManifest(manifest);
    if (errors.length > 0) console.warn(`Manifest validation warnings: ${errors.join('; ')}`);
  }

  // Observation state: run ids stay private to this VU; only fingerprints reach evidence.
  let sessionKey = null;
  let acceptedRunId = null;
  let electingEnd = null;
  let wakeStart = null;
  let wakeEnd = null;
  let electorFramesAfterClose = 0;
  let electorClosed = false;
  let historyMessages = [];
  let finalized = false;
  let finalizeOnHistory = false;
  const pendingLifecycle = [];

  const observerTracker = new RequestTracker();
  const electorTracker = new RequestTracker();
  const observer = new WebSocket(url);
  let elector = null;

  function record(socketName, classified) {
    if (evidence.redacted_events.length >= 400) return;
    evidence.redacted_events.push({
      ts: Date.now(),
      socket: socketName,
      kind: classified.kind,
      method: classified.method || null,
      event: classified.event || null,
      ok: classified.ok !== undefined ? classified.ok : null,
      data: classified.payload ? redactEvent(classified.payload) : classified.data ? redactEvent(classified.data) : null,
    });
  }

  function dueLowerBound() {
    return evidence.send_sent_at_ms === null ? null : evidence.send_sent_at_ms + inv.delaySeconds * 1000;
  }

  function closeElector(reason) {
    if (!elector || evidence.elector_close_requested_at_ms !== null) return;
    evidence.elector_close_requested_at_ms = Date.now();
    console.log(`elector closing (${reason})`);
    elector.close();
  }

  function onLifecycle(eventData, atMs) {
    const runId = gatewayLifecycleRunId(eventData);
    const phase = gatewayLifecyclePhase(eventData);
    if (!runId || !phase) return;
    if (!acceptedRunId) {
      if (pendingLifecycle.length < 50) pendingLifecycle.push({ eventData, atMs });
      return;
    }
    if (runId === acceptedRunId) {
      if (phase === 'end' && !electingEnd) {
        electingEnd = { runId, atMs, event: eventData };
        evidence.electing_end_at_ms = atMs;
        evidence.electing_end_yielded = eventData.data?.yielded === true;
        console.log('✓ electing run lifecycle end observed; closing the elector');
        closeElector('electing run ended');
        // The scheduled receipt is in the transcript by now.
        requestHistory(1000);
      }
      return;
    }
    if (gatewayLifecycleSessionKey(eventData) !== sessionKey) return;
    if (phase === 'start' && !wakeStart) {
      wakeStart = { runId, atMs };
      evidence.wake_start_at_ms = atMs;
      evidence.wake_run_fingerprint = sha16(runId);
      console.log('✓ lifecycle start of a different run in the session');
    } else if (phase === 'end' && wakeStart && runId === wakeStart.runId && !wakeEnd) {
      wakeEnd = { runId, atMs, event: eventData };
      evidence.wake_end_at_ms = atMs;
      console.log('✓ wake run lifecycle end observed; reading the transcript');
      requestHistory(1500);
    }
  }

  let historyQueued = false;
  function requestHistory(delayMs) {
    if (historyQueued || finalized || !sessionKey) return;
    historyQueued = true;
    setTimeout(() => {
      historyQueued = false;
      if (finalized) return;
      evidence.history_reads += 1;
      observerTracker.send(observer, 'chat.history', { sessionKey, limit: 200 });
    }, delayMs);
  }

  function onHistory(messages) {
    historyMessages = messages;
    const chain = continueWorkChain(messages, { nonce: rowNonce, scheduledMarkers: [IDLE_WAKE_SCHEDULED_MARKER], doneMarker: IDLE_WAKE_DONE_MARKER });
    evidence.chain_reason = chain.reason;
    if (chain.scheduled >= 1) evidence.continue_work_tool_result_scheduled = true;
    if (messages.some((m) => isFoldNoteFor(m, rowNonce))) evidence.no_fold_observed = false;
    if (finalizeOnHistory) {
      finalize('run budget elapsed');
    } else if (wakeEnd) {
      if (chain.complete || evidence.history_reads >= 4) finalize('wake run ended and transcript read');
      else requestHistory(3000);
    }
  }

  function finalize(why) {
    if (finalized) return;
    finalized = true;
    closeElector('finalize');
    const chain = continueWorkChain(historyMessages, { nonce: rowNonce, scheduledMarkers: [IDLE_WAKE_SCHEDULED_MARKER], doneMarker: IDLE_WAKE_DONE_MARKER });
    const doneRunId = chain.complete ? historyMessages[chain.doneIndex]?.__openclaw?.runId || null : null;
    evidence.due_lower_bound_ms = dueLowerBound();
    const grade = gradeIdleWakeObservation({
      delaySeconds: inv.delaySeconds,
      acceptedRunId,
      acceptedAtMs: evidence.send_sent_at_ms,
      sendResponseOk: evidence.tool_invoke_accepted,
      electingEnd,
      electorClosedAtMs: evidence.elector_closed_at_ms,
      electorFramesAfterClose,
      wakeStart,
      wakeEnd,
      chain: { complete: chain.complete, reason: chain.reason, doneRunId },
      foldNoteSeen: !evidence.no_fold_observed,
    });
    evidence.observation_grade = grade;
    evidence.electing_run_ended = grade.receipts.electingRunEnded;
    evidence.electing_request_drained = grade.receipts.electingRequestDrained;
    evidence.wake_run_distinct = grade.receipts.wakeRunDistinct;
    evidence.wake_run_succeeded = grade.receipts.wakeRunSucceeded;
    evidence.wake_nonce_reply = grade.receipts.wakeNonceReply;
    evidence.no_abort_observed = grade.receipts.noAbort;
    evidence.finalize_reason = why;
    evidence.ended = new Date().toISOString();
    evidence.duration_ms = Date.now() - started;
    duration.add(evidence.duration_ms);

    const passed = grade.ok && evidence.session_created && evidence.continue_work_tool_result_scheduled;
    if (!passed) failures.add(1);
    check(null, {
      'tool-invoke-accepted': () => grade.receipts.toolInvokeAccepted,
      'continue-work-tool-result-scheduled': () => evidence.continue_work_tool_result_scheduled,
      'electing-run-ended before dueAt': () => grade.receipts.electingRunEnded,
      'electing-request-drained before dueAt': () => grade.receipts.electingRequestDrained,
      'wake-run-distinct': () => grade.receipts.wakeRunDistinct,
      'wake-run-succeeded': () => grade.receipts.wakeRunSucceeded,
      'wake-nonce-reply': () => grade.receipts.wakeNonceReply,
    });

    console.log(`\n--- ${IDLE_WAKE_ROW} EVIDENCE SUMMARY ---`);
    console.log(JSON.stringify(evidence, null, 2));
    console.log('--- END EVIDENCE ---');
    for (const f of grade.failures) console.log(`[${IDLE_WAKE_ROW}] predicate failed: ${f.id}: ${f.reason}`);
    // Observation only; run-proofs.sh joins the journal half and can only lower this.
    console.log(`\n[${IDLE_WAKE_ROW}] VERDICT: ${passed ? 'PASS-candidate' : 'FAIL-candidate'}`);
    observer.close();
  }

  // Overall budget: a fold or a lost wake never ends the run by itself. Take
  // one last transcript read (a fold leaves its note there), then finalize.
  setTimeout(() => {
    if (finalized) return;
    finalizeOnHistory = true;
    if (sessionKey) {
      evidence.history_reads += 1;
      observerTracker.send(observer, 'chat.history', { sessionKey, limit: 200 });
    }
    setTimeout(() => finalize('run budget elapsed'), 10000);
  }, RUN_BUDGET_MS);

  function openElector() {
    elector = new WebSocket(url);
    const sendFromElector = (method, params) => {
      if (electorClosed) { electorFramesAfterClose += 1; return null; }
      return electorTracker.send(elector, method, params);
    };
    elector.onopen = () => {
      elector.send(connectFrame(token));
      setTimeout(() => {
        const instruction =
          `[k6-proof-harness] Call continue_work with reason="${wakeReason}" and delaySeconds=${inv.delaySeconds}. ` +
          `After the continue_work tool result reports scheduled, reply exactly ${IDLE_WAKE_SCHEDULED_MARKER} ${rowNonce} and end your turn. ` +
          `On the continuation wake, reply exactly ${IDLE_WAKE_DONE_MARKER} ${rowNonce}. ` +
          'This is a proof run — no other action needed.';
        evidence.send_sent_at_ms = Date.now();
        sendFromElector('sessions.send', { key: sessionKey, message: instruction, idempotencyKey: `${inv.idempotencyKeyPrefix}-${rowNonce}` });
        // Whatever the electing run does, the elector is gone before dueAt.
        setTimeout(() => closeElector('dueAt margin reached'), Math.max(0, inv.delaySeconds * 1000 - DUE_MARGIN_MS - 1000));
      }, 250);
    };
    elector.onmessage = (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch (_) { return; }
      const classified = electorTracker.classify(msg);
      record('elector', classified);
      if (classified.kind === 'response' && classified.method === 'sessions.send') {
        evidence.send_response_at_ms = Date.now();
        acceptedRunId = classified.ok ? gatewayLifecycleRunId(classified.payload) : null;
        if (classified.payload?.traceId) evidence.trace_id = classified.payload.traceId;
        if (!acceptedRunId) {
          console.error(`✗ sessions.send not accepted with a run id: ${JSON.stringify(classified.error)}`);
          finalize('sessions.send rejected');
          return;
        }
        evidence.tool_invoke_accepted = true;
        evidence.accepted_run_fingerprint = sha16(acceptedRunId);
        console.log('✓ sessions.send accepted; waiting for the electing run to end');
        for (const pending of pendingLifecycle.splice(0)) onLifecycle(pending.eventData, pending.atMs);
      }
    };
    elector.onclose = () => {
      electorClosed = true;
      evidence.elector_closed_at_ms = Date.now();
      console.log('✓ elector socket closed');
    };
    elector.onerror = (e) => {
      console.error(`elector ws error: ${e && e.error ? e.error : e}`);
    };
  }

  observer.onopen = () => {
    observer.send(connectFrame(token));
    setTimeout(() => {
      const disposableKey = `r-cw-idle-wake-${rowNonce}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
      observerTracker.send(observer, 'sessions.create', { key: disposableKey, label: `k6 ${IDLE_WAKE_ROW} ${rowNonce}` });
    }, 250);
  };

  observer.onmessage = (event) => {
    const receivedAt = Date.now();
    let msg;
    try { msg = JSON.parse(event.data); } catch (_) { return; }
    const classified = observerTracker.classify(msg);
    record('observer', classified);
    if (classified.kind === 'response' && classified.method === 'sessions.create') {
      if (!classified.ok || !classified.payload?.key) {
        console.error(`✗ sessions.create rejected: ${JSON.stringify(classified.error)}`);
        finalize('sessions.create rejected');
        return;
      }
      sessionKey = classified.payload.key;
      evidence.sessionKey = sessionKey;
      evidence.session_created = true;
      console.log('✓ disposable session created; observer subscribing first');
      observerTracker.send(observer, 'sessions.messages.subscribe', { key: sessionKey });
      return;
    }
    if (classified.kind === 'response' && classified.method === 'sessions.messages.subscribe') {
      if (!classified.ok) {
        console.error(`✗ observer subscribe rejected: ${JSON.stringify(classified.error)}`);
        finalize('observer subscribe rejected');
        return;
      }
      console.log('✓ observer subscribed; opening the elector');
      openElector();
      return;
    }
    if (classified.kind === 'response' && classified.method === 'chat.history') {
      if (classified.ok) onHistory(Array.isArray(classified.payload?.messages) ? classified.payload.messages : []);
      else if (finalizeOnHistory) finalize('run budget elapsed');
      else if (wakeEnd) requestHistory(3000);
      return;
    }
    if (classified.kind === 'event' && classified.event === 'agent') onLifecycle(classified.data || {}, receivedAt);
  };

  observer.onerror = (e) => {
    console.error(`observer ws error: ${e && e.error ? e.error : e}`);
  };
}

export function handleSummary(data) {
  const passRate = data.metrics.proof_failures?.values?.count === 0;
  const summary = {
    row: IDLE_WAKE_ROW,
    sha: __ENV.OPENCLAW_CANDIDATE_SHA || 'unset',
    seat: __ENV.OPENCLAW_SEAT_NAME || 'unset',
    timestamp: new Date().toISOString(),
    verdict: passRate ? 'PASS-candidate' : 'FAIL-candidate',
    journalGradeRequired: true,
    metrics: {
      duration_ms: data.metrics.r_cw_idle_wake_duration?.values || null,
      failures: data.metrics.proof_failures?.values?.count || 0,
    },
  };
  return {
    stdout: `\n[${IDLE_WAKE_ROW}] Summary: ${summary.verdict} (observation half) | SHA: ${summary.sha} | Seat: ${summary.seat}\n`,
    'r-cw-idle-wake-summary.json': JSON.stringify(summary, null, 2),
  };
}
