/**
 * Scenario: R-OBS-1 — status-card observability via session_status tool.
 *
 * This is the k6 candidate counterpart to the manual R-OBS-1 corpus row. It
 * creates a disposable session, has the agent elect one silent delegate and then
 * call session_status, and reads the saved card: the build must be the
 * candidate's, and the context, continuation chain and route lines must be on
 * it. The chain line exists only while something is pending, so the delegate
 * comes first. The agent's sentinel only says the turn is over
 * (lib/status-card-receipt.mjs). It does not mutate config.
 */
import ws from 'k6/ws';
import { check } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import { connectFrame, nonce, RequestTracker, redactEvent } from '../lib/gateway-ws.js';
import { k6TimeoutMs } from '../lib/k6-timeout.mjs';
import { loadManifestFromEnv, validateManifest } from '../lib/manifest-loader.js';
import { statusCardAfterDelegate } from '../lib/status-card-receipt.mjs';

export const options = {
  scenarios: {
    r_obs_1: {
      executor: 'shared-iterations',
      vus: 1,
      iterations: 1,
      maxDuration: '90s',
    },
  },
  thresholds: {
    proof_failures: ['count==0'],
    r_obs_1_duration: ['p(95)<75000'],
  },
};

const failures = new Counter('proof_failures');
const duration = new Trend('r_obs_1_duration');
const manifest = loadManifestFromEnv();
const HARNESS_MARKER = '[k6-proof-harness]';

function boolEnv(name, defaultValue = false) {
  const raw = __ENV[name];
  if (raw === undefined || raw === '') return defaultValue;
  return String(raw).toLowerCase() === 'true';
}

const CARD_READ_MS = 2000;
const CARD_READS = 10;

export default function () {
  const url = __ENV.OPENCLAW_GATEWAY_WS || 'ws://127.0.0.1:18789';
  const token = __ENV.OPENCLAW_GATEWAY_TOKEN;
  const requestedSessionKey = manifest?.sessionKey || __ENV.OPENCLAW_SESSION_KEY || 'main';
  let sessionKey = requestedSessionKey;
  const createDisposableSession = boolEnv('OPENCLAW_CREATE_DISPOSABLE_SESSION', true);
  const seat = manifest?.seat || __ENV.OPENCLAW_SEAT_NAME || 'ci-runner';
  const rowNonce = nonce('R-OBS-1');

  if (!token) {
    console.error('OPENCLAW_GATEWAY_TOKEN is required');
    failures.add(1);
    return;
  }
  if (manifest) {
    const errors = validateManifest(manifest);
    if (errors.length > 0) console.warn(`Manifest validation warnings: ${errors.join('; ')}`);
  }

  const evidence = {
    row: 'R-OBS-1',
    manifest_loaded: !!manifest,
    nonce: rowNonce,
    seat,
    requestedSessionKey,
    sessionKey,
    session_created: false,
    created_session_key: null,
    candidateSha: manifest?.candidateSha || __ENV.OPENCLAW_CANDIDATE_SHA || 'unset',
    started: new Date().toISOString(),
    dispatch_accepted: false,
    status_turn_sentinel: false,
    delegate_scheduled: false,
    status_card_observed: false,
    status_card_reason: null,
    continuation_line: null,
    card_reads: 0,
    build_visible: false,
    context_visible: false,
    continuation_chain_visible: false,
    route_visible: false,
    trace_id: null,
    redacted_events: [],
  };

  const started = Date.now();
  const cardReadIds = {};

  const res = ws.connect(url, {}, (socket) => {
    const tracker = new RequestTracker();

    function readCard(delayMs) {
      socket.setTimeout(() => {
        evidence.card_reads += 1;
        cardReadIds[tracker.send(socket, 'sessions.get', { key: sessionKey, limit: 200 })] = true;
      }, k6TimeoutMs(delayMs));
    }

    function onSavedRows(messages) {
      const { card, reason } = statusCardAfterDelegate(messages, { nonce: rowNonce, candidateSha: evidence.candidateSha });
      evidence.status_card_reason = reason;
      if (!card) {
        if (evidence.card_reads < CARD_READS) readCard(CARD_READ_MS);
        else socket.close();
        return;
      }
      evidence.delegate_scheduled = true;
      evidence.status_card_observed = true;
      evidence.build_visible = card.build;
      evidence.context_visible = card.context;
      evidence.continuation_chain_visible = card.chain;
      evidence.continuation_line = card.chainLine;
      evidence.route_visible = card.route;
      console.log(`✓ status card read from the saved result: ${JSON.stringify(card)}`);
      socket.close();
    }

    function startProofFlow() {
      tracker.send(socket, 'sessions.messages.subscribe', { key: sessionKey });
      socket.setTimeout(() => {
        const instruction =
          `${HARNESS_MARKER} For Project 81 row R-OBS-1 nonce ${rowNonce}: ` +
          `first call continue_delegate with task="R-OBS-1 ${rowNonce}: no work; reply NO_REPLY", mode="silent", delaySeconds=30. ` +
          `When its result says scheduled, call the session_status tool for the current session in the same turn. ` +
          `Then reply exactly: OBS1-STATUS ${rowNonce} DONE. No other action.`;
        tracker.send(socket, 'sessions.send', {
          key: sessionKey,
          message: instruction,
          idempotencyKey: `R-OBS-1-${rowNonce}`,
        });
      }, 500);
      socket.setTimeout(() => socket.close(), 60000);
    }

    socket.on('open', () => {
      socket.send(connectFrame(token));
      if (createDisposableSession) {
        socket.setTimeout(() => {
          const disposableKey = `r-obs-1-${rowNonce}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
          tracker.send(socket, 'sessions.create', { key: disposableKey, label: `k6 R-OBS-1 ${rowNonce}` });
        }, 250);
      } else {
        socket.setTimeout(startProofFlow, 500);
      }
    });

    socket.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw);
        const savedRows = msg?.type === 'res' && cardReadIds[msg.id] === true;
        if (savedRows) delete cardReadIds[msg.id];
        const classified = tracker.classify(msg);
        if (savedRows) {
          onSavedRows(msg.payload?.messages);
          return;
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
            sessionKey = classified.payload.key || sessionKey;
            evidence.sessionKey = sessionKey;
            evidence.session_created = true;
            evidence.created_session_key = sessionKey;
            console.log(`✓ disposable session created: ${sessionKey}`);
            startProofFlow();
          } else {
            console.error(`✗ sessions.create rejected: ${JSON.stringify(classified.error)}`);
            failures.add(1);
            socket.close();
          }
        }

        if (classified.kind === 'response' && classified.method === 'sessions.send') {
          if (classified.ok) {
            evidence.dispatch_accepted = true;
            if (classified.payload?.traceId) evidence.trace_id = classified.payload.traceId;
            console.log('✓ sessions.send accepted — agent turn triggered for R-OBS-1 status-card read');
          } else {
            console.error(`✗ sessions.send rejected: ${JSON.stringify(classified.error)}`);
            failures.add(1);
          }
        }

        if (classified.kind === 'event') {
          const eventStr = JSON.stringify(classified.data || {});
          if (eventStr.includes(rowNonce)) {
            if (eventStr.includes(HARNESS_MARKER)) {
              console.log('ℹ Ignoring harness prompt echo event');
            } else if (!evidence.status_turn_sentinel && eventStr.includes(`OBS1-STATUS ${rowNonce} DONE`)) {
              evidence.status_turn_sentinel = true;
              console.log('✓ OBS1-STATUS sentinel observed; reading the saved status card');
              readCard(500);
            }
          }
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
    'dispatch accepted': () => evidence.dispatch_accepted,
    'status card read after a scheduled delegate': () => evidence.status_card_observed,
    'build/context/chain/route visible': () => evidence.build_visible && evidence.context_visible && evidence.continuation_chain_visible && evidence.route_visible,
  });

  if (!evidence.dispatch_accepted || !evidence.status_card_observed || !evidence.build_visible || !evidence.context_visible || !evidence.continuation_chain_visible || !evidence.route_visible) {
    failures.add(1);
  }

  console.log(`R_OBS_1_EVIDENCE ${JSON.stringify(evidence)}`);
}

export function handleSummary(data) {
  const failureMetric = data.metrics.proof_failures && data.metrics.proof_failures.values;
  const failuresCount = failureMetric ? failureMetric.count : 0;
  return {
    'r-obs-1-summary.json': JSON.stringify({
      row: 'R-OBS-1',
      sha: __ENV.OPENCLAW_CANDIDATE_SHA || 'unset',
      verdict: failuresCount === 0 ? 'PASS-candidate' : 'FAIL-candidate',
      metrics: {
        failures: failuresCount,
        duration_ms: data.metrics.r_obs_1_duration ? data.metrics.r_obs_1_duration.values : null,
      },
    }, null, 2),
  };
}
