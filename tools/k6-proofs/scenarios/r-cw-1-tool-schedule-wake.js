/**
 * Scenario: R-CW-1 — continue_work() tool-form schedule + wake.
 *
 * Proves the typed continue_work() tool fires successfully and delivers:
 *   1. Gateway accepts the continue_work invocation (tool-invoke-accepted)
 *   2. The nonce-bound continue_work call's own toolResult reports
 *      "scheduled", and CW-SCHEDULED follows in that turn
 *   3. A "[continuation:wake]" turn carrying the nonce follows, and the woken
 *      turn answers CW-WOKE (work-woke-event)
 *
 * Both receipts are bound by turn order in the session's own transcript
 * (lib/continue-work-chain.mjs), and the CW-WOKE row must also come from a run
 * other than the sessions.send run (its __openclaw.runId): a wake answered in
 * the dispatch run is not a separate wake (docs#638).
 *
 * Fold and abort are FAIL-candidate, not PARTIAL (docs#638): a
 * [system:continuation-note] carrying the nonce (a fold), a lifecycle end of
 * another run in the session that is aborted or errored, or a CW-WOKE in the
 * dispatch run. run-proofs.sh also joins the gateway journal and FAILs the row
 * on a fold or abort line (scripts/grade-idle-wake.mjs --row R-CW-1). The reason no longer carries the wake
 * sentinel: the wake input quotes the reason, and at F′ the event stream
 * credited that echo as the woken agent (openclaw-bootstrap#1727). Event-text
 * sightings are kept only as diagnostics.
 *
 * Repeatable mode: set OPENCLAW_CREATE_DISPOSABLE_SESSION=true to create a
 * fresh disposable session, avoiding the live #sprites/main Discord lane.
 *
 * References:
 *   - Issue: karmaterminal/karmaterminal-openclaw-docs#117
 *   - Manifest: tools/k6-proofs/manifests/r-cw-1.json
 */
import ws from 'k6/ws';
import { check } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import crypto from 'k6/crypto';
import { connectFrame, nonce, RequestTracker, redactEvent } from '../lib/gateway-ws.js';
import { loadManifestFromEnv, validateManifest } from '../lib/manifest-loader.js';
import { continueWorkChain } from '../lib/continue-work-chain.mjs';
import { gatewayLifecyclePhase, gatewayLifecycleRunId, gatewayLifecycleSessionKey } from '../lib/gateway-lifecycle.js';
import { isFoldNoteFor } from '../lib/idle-wake-journal.mjs';

import { k6TimeoutMs } from '../lib/k6-timeout.mjs';
export const options = {
  scenarios: {
    r_cw_1_tool_schedule_wake: {
      executor: 'shared-iterations',
      vus: 1,
      iterations: 1,
      maxDuration: '120s',
    },
  },
  thresholds: {
    proof_failures: ['count==0'],
    r_cw_1_duration: ['p(95)<110000'],
  },
};

const failures = new Counter('proof_failures');
const duration = new Trend('r_cw_1_duration');
// A fold, an aborted wake or a wake in the dispatch run: FAIL, not PARTIAL.
const failVerdicts = new Counter('r_cw_1_fail_verdicts');

const manifest = loadManifestFromEnv();
const DEFAULTS = {
  sessionKey: 'main',
  seat: 'cael-dgx',
  delaySeconds: 5,
  reason: 'k6-proof-R-CW-1-{{nonce}}',
  idempotencyKeyPrefix: 'R-CW-1',
};
const HARNESS_MARKER = '[k6-proof-harness]';

function boolEnv(name) {
  return (__ENV[name] || '').toLowerCase() === 'true';
}

function invocationCfg() {
  const inv = manifest?.invocation || {};
  return {
    tool: inv.tool || 'continue_work',
    delaySeconds: Number(inv.delaySeconds ?? __ENV.OPENCLAW_DELAY_SECONDS ?? DEFAULTS.delaySeconds),
    reason: inv.reason || DEFAULTS.reason,
    idempotencyKeyPrefix: inv.idempotencyKeyPrefix || DEFAULTS.idempotencyKeyPrefix,
  };
}

export default function () {
  const url = __ENV.OPENCLAW_GATEWAY_WS || 'ws://127.0.0.1:18789';
  const token = __ENV.OPENCLAW_GATEWAY_TOKEN;
  const requestedSessionKey = manifest?.sessionKey || __ENV.OPENCLAW_SESSION_KEY || DEFAULTS.sessionKey;
  let sessionKey = requestedSessionKey;
  const createDisposableSession = boolEnv('OPENCLAW_CREATE_DISPOSABLE_SESSION') || boolEnv('OPENCLAW_CREATE_DISPOSABLE_SESSIONS');
  const seat = manifest?.seat || __ENV.OPENCLAW_SEAT_NAME || DEFAULTS.seat;
  const rowNonce = nonce('R-CW-1');
  const inv = invocationCfg();
  const wakeReason = inv.reason.replace(/\{\{nonce\}\}/g, rowNonce);

  if (!token) {
    console.error('OPENCLAW_GATEWAY_TOKEN is required');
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
    row: 'R-CW-1',
    manifest_loaded: !!manifest,
    nonce: rowNonce,
    seat,
    requestedSessionKey,
    sessionKey,
    session_created: false,
    created_session_key: null,
    candidateSha: manifest?.candidateSha || __ENV.OPENCLAW_CANDIDATE_SHA || 'unset',
    started: new Date().toISOString(),
    // Required receipts
    tool_invoke_accepted: false,
    continue_work_tool_result_scheduled: false,
    work_woke_event: false,
    chain_reason: null,
    // Wake identity (docs#638): the CW-WOKE row's run must differ from the send run.
    accepted_run_captured: false,
    accepted_run_fingerprint: null,
    wake_run_fingerprint: null,
    wake_run_distinct: false,
    wake_same_run: false,
    fold_observed: false,
    wake_aborted_observed: false,
    fail_reason: null,
    history_reads: 0,
    // Diagnostics only: sentinel text seen anywhere on the event stream.
    scheduled_text_seen: false,
    woke_text_seen: false,
    dispatch_accepted_at_ms: null,
    scheduled_result_at_ms: null,
    wake_delay_ms: null,
    reason_hash: crypto.sha256(wakeReason, 'hex').slice(0, 16),
    reason_length: wakeReason.length,
    trace_id: null,
    redacted_events: [],
  };

  const started = Date.now();

  let acceptedRunId = null;
  const res = ws.connect(url, {}, (socket) => {
    const tracker = new RequestTracker();
    let historyScheduled = false;
    let closeScheduled = false;

    // A FAIL is settled: read the transcript once more, then close.
    function closeSoon() {
      if (closeScheduled) return;
      closeScheduled = true;
      socket.setTimeout(() => socket.close(), k6TimeoutMs(3000));
    }

    // The session's own transcript decides both receipts; events only prompt a read.
    function requestHistory(delayMs) {
      if (historyScheduled || evidence.work_woke_event || !evidence.dispatch_accepted_at_ms) return;
      historyScheduled = true;
      socket.setTimeout(() => {
        historyScheduled = false;
        evidence.history_reads += 1;
        tracker.send(socket, 'chat.history', { sessionKey, limit: 200 });
      }, k6TimeoutMs(delayMs));
    }

    function onHistory(messages) {
      const chain = continueWorkChain(messages, { nonce: rowNonce, scheduledMarkers: ['CW-SCHEDULED'], doneMarker: 'CW-WOKE' });
      evidence.chain_reason = chain.reason;
      if (messages.some((m) => isFoldNoteFor(m, rowNonce)) && !evidence.fold_observed) {
        evidence.fold_observed = true;
        evidence.fail_reason = evidence.fail_reason || 'fold: a [system:continuation-note] carries the nonce';
        console.error('✗ the wake was folded into an active turn ([system:continuation-note])');
        closeSoon();
      }
      if (chain.scheduled >= 1 && !evidence.continue_work_tool_result_scheduled) {
        evidence.continue_work_tool_result_scheduled = true;
        evidence.scheduled_result_at_ms = Date.now();
        console.log('✓ continue_work toolResult scheduled, CW-SCHEDULED in that turn (transcript)');
      }
      if (chain.complete && !evidence.work_woke_event && !evidence.wake_same_run) {
        const hop = chain.hops[0];
        const resultAt = messages[hop.resultIndex]?.timestamp;
        const wokeAt = messages[chain.doneIndex]?.timestamp;
        const wokeRunId = messages[chain.doneIndex]?.__openclaw?.runId || null;
        if (acceptedRunId && wokeRunId && wokeRunId === acceptedRunId) {
          evidence.wake_same_run = true;
          evidence.fail_reason = evidence.fail_reason || 'CW-WOKE came from the sessions.send run, not a separate wake run';
          console.error('✗ CW-WOKE is in the dispatch run: the wake did not run separately');
          closeSoon();
          return;
        }
        if (!acceptedRunId || !wokeRunId) {
          evidence.chain_reason = !acceptedRunId
            ? 'the sessions.send response carried no run id, so the wake run cannot be told apart'
            : 'the CW-WOKE row carries no run id, so it cannot be bound to a separate wake run';
          requestHistory(5000);
          return;
        }
        evidence.wake_run_distinct = true;
        evidence.wake_run_fingerprint = crypto.sha256(String(wokeRunId), 'hex').slice(0, 16);
        evidence.work_woke_event = true;
        evidence.wake_delay_ms = Number.isFinite(resultAt) && Number.isFinite(wokeAt) ? wokeAt - resultAt : null;
        console.log('✓ [continuation:wake] turn answered CW-WOKE from a run other than the dispatch run (transcript)');
        return;
      }
      requestHistory(5000);
    }

    function startProofFlow(socket) {
      // Subscribe to session events — scheduled result + wake surface.
      tracker.send(socket, 'sessions.messages.subscribe', { key: sessionKey });

      // Dispatch via sessions.send — triggers agent turn that calls continue_work.
      socket.setTimeout(() => {
        const agentInstruction =
          `[k6-proof-harness] Call continue_work with reason="${wakeReason}" and delaySeconds=${inv.delaySeconds}. ` +
          `After the continue_work tool result reports scheduled, reply exactly CW-SCHEDULED ${rowNonce}. ` +
          `On the continuation wake, reply exactly CW-WOKE ${rowNonce}. ` +
          `This is a proof run — no other action needed.`;
        tracker.send(socket, 'sessions.send', {
          key: sessionKey,
          message: agentInstruction,
          idempotencyKey: `${inv.idempotencyKeyPrefix}-${rowNonce}`,
        });
      }, 500);

      // Extended close — must outlast delaySeconds + agent processing overhead.
      const closeDelta = Math.max((inv.delaySeconds + 75) * 1000, 90000);
      socket.setTimeout(() => socket.close(), k6TimeoutMs(closeDelta));
    }

    socket.on('open', () => {
      socket.send(connectFrame(token));

      if (createDisposableSession) {
        socket.setTimeout(() => {
          const disposableKey = `r-cw-1-${rowNonce}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
          tracker.send(socket, 'sessions.create', {
            key: disposableKey,
            label: `k6 R-CW-1 ${rowNonce}`,
          });
        }, 250);
      } else {
        socket.setTimeout(() => startProofFlow(socket), 500);
      }
    });

    socket.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw);
        const classified = tracker.classify(msg);

        evidence.redacted_events.push({
          ts: Date.now(),
          kind: classified.kind,
          method: classified.method || null,
          event: classified.event || null,
          ok: classified.ok !== undefined ? classified.ok : null,
          data: classified.payload ? redactEvent(classified.payload) : null,
        });

        // Disposable session creation
        if (classified.kind === 'response' && classified.method === 'sessions.create') {
          if (classified.ok && classified.payload) {
            sessionKey = classified.payload.key || sessionKey;
            evidence.sessionKey = sessionKey;
            evidence.session_created = true;
            evidence.created_session_key = sessionKey;
            console.log(`✓ disposable session created: ${sessionKey}`);
            startProofFlow(socket);
          } else {
            console.error(`✗ sessions.create rejected: ${JSON.stringify(classified.error)}`);
            failures.add(1);
            socket.close();
          }
        }

        // sessions.send accepted — agent turn triggered
        if (classified.kind === 'response' && classified.method === 'sessions.send') {
          if (classified.ok) {
            evidence.tool_invoke_accepted = true;
            evidence.dispatch_accepted_at_ms = Date.now();
            acceptedRunId = gatewayLifecycleRunId(classified.payload);
            evidence.accepted_run_captured = Boolean(acceptedRunId);
            if (acceptedRunId) evidence.accepted_run_fingerprint = crypto.sha256(String(acceptedRunId), 'hex').slice(0, 16);
            if (classified.payload?.traceId) evidence.trace_id = classified.payload.traceId;
            console.log('✓ sessions.send accepted — agent turn triggered (will call continue_work)');
            requestHistory(5000);
          } else {
            console.error(`✗ sessions.send rejected: ${JSON.stringify(classified.error)}`);
            failures.add(1);
          }
        }

        if (classified.kind === 'response' && classified.method === 'chat.history') {
          if (classified.ok) onHistory(Array.isArray(classified.payload?.messages) ? classified.payload.messages : []);
          else requestHistory(5000);
        }

        // Session events prompt a transcript read; their text is diagnostic only.
        if (classified.kind === 'event') {
          const eventData = classified.data || {};
          const eventStr = JSON.stringify(eventData);
          if (eventStr.includes(`CW-SCHEDULED ${rowNonce}`) && !eventStr.includes(HARNESS_MARKER)) evidence.scheduled_text_seen = true;
          if (eventStr.includes(`CW-WOKE ${rowNonce}`) && !eventStr.includes(HARNESS_MARKER)) evidence.woke_text_seen = true;
          if (classified.event === 'session.message') requestHistory(1500);
          // An aborted or errored end of another run in this session is an aborted wake.
          if (classified.event === 'agent' && acceptedRunId) {
            const runId = gatewayLifecycleRunId(eventData);
            const data = eventData.data || {};
            if (runId && runId !== acceptedRunId &&
                gatewayLifecyclePhase(eventData) === 'end' &&
                gatewayLifecycleSessionKey(eventData) === sessionKey &&
                (data.aborted === true || data.error !== undefined) &&
                !evidence.wake_aborted_observed) {
              evidence.wake_aborted_observed = true;
              evidence.fail_reason = evidence.fail_reason || 'a run other than the dispatch run ended aborted or with an error in the session';
              console.error('✗ the wake run ended aborted');
              requestHistory(1000);
              closeSoon();
            }
          }
        }

        // Early close when all required evidence collected
        if (evidence.tool_invoke_accepted && evidence.continue_work_tool_result_scheduled && evidence.work_woke_event) {
          console.log('All required R-CW-1 evidence gathered, closing early');
          socket.close();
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
  duration.add(evidence.duration_ms);

  check(res, { 'websocket connected': (r) => r && r.status === 101 });
  check(null, {
    'tool-invoke-accepted (sessions.send)': () => evidence.tool_invoke_accepted,
    'continue_work scheduled result observed': () => evidence.continue_work_tool_result_scheduled,
    'work-woke-event observed': () => evidence.work_woke_event,
  });

  if (!evidence.tool_invoke_accepted || !evidence.continue_work_tool_result_scheduled || !evidence.work_woke_event) {
    failures.add(1);
  }

  const failed = evidence.fold_observed || evidence.wake_aborted_observed || evidence.wake_same_run;
  const passed = !failed && (!createDisposableSession || evidence.session_created) &&
    evidence.tool_invoke_accepted && evidence.continue_work_tool_result_scheduled && evidence.work_woke_event;
  if (failed) failVerdicts.add(1);

  console.log(`\n--- R-CW-1 EVIDENCE SUMMARY ---`);
  console.log(JSON.stringify(evidence, null, 2));
  console.log(`--- END EVIDENCE ---`);
  console.log(`\n[R-CW-1] VERDICT: ${failed ? 'FAIL-candidate' : passed ? 'PASS-candidate' : 'PARTIAL-candidate'}`);
}

export function handleSummary(data) {
  const timestamp = new Date().toISOString();
  const passRate = data.metrics.proof_failures?.values?.count === 0;
  const summary = {
    row: 'R-CW-1',
    sha: __ENV.OPENCLAW_CANDIDATE_SHA || 'unset',
    seat: __ENV.OPENCLAW_SEAT_NAME || 'cael-dgx',
    timestamp,
    verdict: (data.metrics.r_cw_1_fail_verdicts?.values?.count || 0) > 0 ? 'FAIL-candidate' : passRate ? 'PASS-candidate' : 'PARTIAL-candidate',
    metrics: {
      duration_ms: data.metrics.r_cw_1_duration?.values || null,
      failures: data.metrics.proof_failures?.values?.count || 0,
    },
  };

  return {
    stdout: `\n[R-CW-1] Summary: ${summary.verdict} | SHA: ${summary.sha} | Seat: ${summary.seat}\n`,
    'r-cw-1-tool-schedule-wake-summary.json': JSON.stringify(summary, null, 2),
  };
}
