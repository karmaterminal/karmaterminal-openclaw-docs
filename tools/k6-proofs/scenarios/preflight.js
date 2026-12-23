/**
 * Scenario: preflight — read-only gateway/session/tool inventory.
 *
 * Verifies the proof harness can authenticate to the target gateway and collect
 * the basic session/tool inventory needed before firing live proof rows.
 *
 * Continuation tools. The row fails closed unless continue_delegate AND
 * continue_work are in the effective tool set (tools.effective) of the exact
 * session shape the continuation rows use: with OPENCLAW_CREATE_DISPOSABLE_SESSION(S)
 * =true it first creates a disposable session exactly as they do
 * (sessions.create { key, label: "k6 <ROW> <nonce>" }) and reads that session;
 * otherwise it reads the configured session key, as those rows would use it.
 * tools.effective refuses a key with no session ("unknown session key"): the
 * old preflight sent the selector agent:main:proof-disposable without creating
 * it. The answer lists tools under groups[].tools[] (and toolAccess.tools[]),
 * not payload.tools, so the old count read 0 on every live answer
 * (lib/preflight-continuation-tools.mjs).
 *
 * The only write is that one disposable session, labelled like every row's.
 *
 * Manifest-driven: reads row config from OPENCLAW_ROW_MANIFEST env var when set.
 * References:
 *   - Issue: karmaterminal/karmaterminal-openclaw-docs#101
 *   - Manifest: tools/k6-proofs/manifests/preflight.example.json
 */
import ws from 'k6/ws';
import { check } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import { connectFrame, nonce, RequestTracker, redactEvent } from '../lib/gateway-ws.js';
import { loadManifestFromEnv, validateManifest } from '../lib/manifest-loader.js';
import { gradeContinuationTools, PREFLIGHT_CONTINUATION_TOOLS } from '../lib/preflight-continuation-tools.mjs';

export const options = {
  scenarios: {
    preflight_inventory: {
      executor: 'shared-iterations',
      vus: 1,
      iterations: 1,
      maxDuration: '45s',
    },
  },
  thresholds: {
    proof_failures: ['count==0'],
    preflight_duration: ['p(95)<30000'],
  },
};

const failures = new Counter('proof_failures');
const duration = new Trend('preflight_duration');

const manifest = loadManifestFromEnv();
const DEFAULTS = {
  sessionKey: 'main',
  seat: 'ci-runner',
};

function boolEnv(name) {
  return (__ENV[name] || '').toLowerCase() === 'true';
}

export default function () {
  const url = __ENV.OPENCLAW_GATEWAY_WS || 'ws://127.0.0.1:18789';
  const token = __ENV.OPENCLAW_GATEWAY_TOKEN;
  const sessionKey = manifest?.sessionKey || __ENV.OPENCLAW_SESSION_KEY || DEFAULTS.sessionKey;
  const seat = manifest?.seat || __ENV.OPENCLAW_SEAT_NAME || DEFAULTS.seat;
  // The same switch, and the same create, the continuation rows use.
  const createDisposableSession = boolEnv('OPENCLAW_CREATE_DISPOSABLE_SESSION') || boolEnv('OPENCLAW_CREATE_DISPOSABLE_SESSIONS');
  const rowNonce = nonce('PREFLIGHT');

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
    row: 'preflight',
    manifest_loaded: !!manifest,
    seat,
    sessionKey,
    candidateSha: manifest?.candidateSha || __ENV.OPENCLAW_CANDIDATE_SHA || 'unset',
    started: new Date().toISOString(),
    connected: false,
    sessions_list_ok: false,
    disposable_session_requested: createDisposableSession,
    session_created: false,
    created_session_key: null,
    // The session tools.effective was asked about.
    effective_session_key: null,
    tools_effective_ok: false,
    tool_inventory_count: 0,
    continuation_tools_required: [...PREFLIGHT_CONTINUATION_TOOLS],
    continuation_tools_ok: false,
    continuation_tools_present: [],
    continuation_tools_missing: [...PREFLIGHT_CONTINUATION_TOOLS],
    continuation_tools_excluded: [],
    tool_profile: null,
    verdict_reason: null,
    redacted_events: [],
  };

  const started = Date.now();

  const res = ws.connect(url, {}, (socket) => {
    const tracker = new RequestTracker();
    let toolsGraded = false;

    function readEffectiveTools(key) {
      evidence.effective_session_key = key;
      tracker.send(socket, 'tools.effective', { sessionKey: key });
    }

    socket.on('open', () => {
      evidence.connected = true;
      socket.send(connectFrame(token));

      socket.setTimeout(() => tracker.send(socket, 'sessions.list', { limit: 10 }), 500);
      socket.setTimeout(() => {
        if (createDisposableSession) {
          const disposableKey = `preflight-${rowNonce}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
          tracker.send(socket, 'sessions.create', { key: disposableKey, label: `k6 PREFLIGHT ${rowNonce}` });
        } else {
          readEffectiveTools(sessionKey);
        }
      }, 1000);
      socket.setTimeout(() => socket.close(), 12000);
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

        if (classified.kind === 'response' && classified.method === 'sessions.list') {
          evidence.sessions_list_ok = classified.ok;
          if (!classified.ok) {
            console.error(`sessions.list failed: ${JSON.stringify(classified.error)}`);
            failures.add(1);
          }
        }

        if (classified.kind === 'response' && classified.method === 'sessions.create') {
          if (classified.ok && typeof classified.payload?.key === 'string' && classified.payload.key) {
            evidence.session_created = true;
            evidence.created_session_key = classified.payload.key;
            readEffectiveTools(classified.payload.key);
          } else {
            toolsGraded = true;
            evidence.verdict_reason = `sessions.create rejected; no continuation-row session to read: ${JSON.stringify(classified.error || null)}`;
            console.error(`✗ ${evidence.verdict_reason}`);
          }
        }

        if (classified.kind === 'response' && classified.method === 'tools.effective') {
          toolsGraded = true;
          evidence.tools_effective_ok = classified.ok === true;
          const graded = gradeContinuationTools(classified, { sessionKey: evidence.effective_session_key });
          evidence.tool_inventory_count = graded.toolCount;
          evidence.tool_profile = typeof classified.payload?.profile === 'string' ? classified.payload.profile : null;
          evidence.continuation_tools_ok = graded.ok;
          evidence.continuation_tools_present = graded.present;
          evidence.continuation_tools_missing = graded.missing;
          evidence.continuation_tools_excluded = graded.excluded;
          if (!graded.ok) {
            evidence.verdict_reason = graded.reason;
            console.error(`✗ ${graded.reason}`);
          } else {
            console.log(`✓ continuation tools present in ${evidence.effective_session_key}: ${graded.present.join(', ')}`);
          }
        }

        if (evidence.sessions_list_ok && toolsGraded) {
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
  if (!evidence.continuation_tools_ok && !evidence.verdict_reason) {
    evidence.verdict_reason = evidence.effective_session_key
      ? `tools.effective never answered for ${evidence.effective_session_key}`
      : 'no session was read for continuation tools';
  }
  check(null, {
    'sessions.list accepted': () => evidence.sessions_list_ok,
    'tools.effective accepted': () => evidence.tools_effective_ok,
    'continuation tools present (continue_delegate, continue_work)': () => evidence.continuation_tools_ok,
  });

  if (!evidence.sessions_list_ok || !evidence.tools_effective_ok || !evidence.continuation_tools_ok) {
    failures.add(1);
  }

  console.log(`PREFLIGHT_EVIDENCE ${JSON.stringify(evidence)}`);
}
