/**
 * k6 PROOFS — R-HB-DELIVERY: a scheduled delivery survives the queue-time vs
 * run-time route recheck, and a real route change is still refused
 * (docs#638; openclaw-bootstrap#1974; product guard
 * src/cron/session-run.ts:167-203, the accountId fix at :194-195).
 *
 * IT CANNOT FIRE WITHOUT AN EXPLICIT SCRATCH-CHANNEL CONFIG. The isolated
 * proof gateway carries no channels; delivery needs a scratch Discord sender
 * account and a scratch channel added on purpose, with the owner's go, plus a
 * second bot that reads the channel back. None of that exists in the
 * repository. lib/hb-delivery.mjs resolveScratchDeliveryConfig() refuses,
 * before any socket or HTTP request, unless:
 *   OPENCLAW_HB_SCRATCH_CONFIG   names a JSON file (schema
 *                                openclaw.k6.hb-scratch-delivery.v1,
 *                                scratchOnly: true, ownerGo, channel discord,
 *                                to channel:<id>, senderAccountId,
 *                                deliverySessionKey, reader {tokenEnv,
 *                                expectedAuthorId});
 *   OPENCLAW_HB_SCRATCH_FIRE_ACK is exactly
 *                                "scratch-channel-only-owner-go-recorded";
 *   the reader token env var it names is set.
 * The manifest is also orchestration-required, so run-proof.sh, run-proofs.sh
 * and live-run-guard.mjs refuse it: an operator runs `k6 run` on this file by
 * hand, on an isolated gateway, inside a recorded window.
 *
 * Per built case (lib/hb-delivery.mjs HB_CASES), in order:
 *   1. anchor: the newest message id in the destination (channel or thread),
 *      read by the reader bot before anything is scheduled;
 *   2. cron.add: an agentTurn job on the disposable delivery session that
 *      replies HB-DELIVERY <case nonce>, delivery {mode announce, channel
 *      discord, to, accountId per the case's route (named / "default" /
 *      omitted), threadId when configured};
 *   3. cron.get: the stored route before any change;
 *   4. cron.run {mode force};
 *   5. the configured route mutation, if the case has one (UNVERIFIED: the
 *      survey found no verified mechanism for changing a queued run's route,
 *      so the config must supply it and mark it verified at the candidate),
 *      then cron.get again: the route after it, with the send and read-back
 *      times (🩸's P1: a positive passes only on an observed transition,
 *      ordered run start < mutation sent and read-back < delivered message);
 *   6. cron.runs until the run reports finished (its runAtMs is kept);
 *   7. read-back after the anchor: a positive polls until the nonce appears
 *      from the scratch sender or the window ends; a refusal reads the whole
 *      window, and only a window read without a failed request is complete;
 *   8. cron.remove, then cron.get must answer not found (🩸's P2: cleanup
 *      is part of the verdict; a rejected remove, removed:false or a job
 *      still listed FAILs the case).
 * A case without a configured mutation is not built; the row is then
 * HONEST-LIMIT-candidate at best, never PASS.
 *
 * Output is public-safe: no channel, account, message, job or run ids, only
 * sha256/16 fingerprints, plus the per-case grade.
 */
import ws from 'k6/ws';
import http from 'k6/http';
import crypto from 'k6/crypto';
import { check } from 'k6';
import { Counter } from 'k6/metrics';
import { connectFrame, nonce as makeNonce, RequestTracker } from '../lib/gateway-ws.js';
import { k6TimeoutMs } from '../lib/k6-timeout.mjs';
import {
  HB_CASES,
  HB_ROW,
  cleanupVerified,
  gradeHbDelivery,
  gradeTransition,
  readbackChannelId,
  resolveScratchDeliveryConfig,
} from '../lib/hb-delivery.mjs';

export const options = {
  scenarios: {
    r_hb_delivery: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '30m' },
  },
};

const failures = new Counter('proof_failures');

// Init context: the config file is read here (k6 open()) or not at all.
const guard = resolveScratchDeliveryConfig({ env: __ENV, readText: (file) => open(file) });

const fp = (value) => (value === undefined || value === null || value === '' ? null : crypto.sha256(String(value), 'hex').slice(0, 16));
const POLL_MS = 3000;

function substitute(value, vars) {
  if (typeof value === 'string') return value.replace(/\{\{(\w+)\}\}/g, (all, name) => (name in vars ? String(vars[name]) : all));
  if (Array.isArray(value)) return value.map((v) => substitute(v, vars));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = substitute(v, vars);
    return out;
  }
  return value;
}

/** Discord snowflake order without BigInt: longer is later, then lexicographic. */
function laterId(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (a.length !== b.length) return a.length > b.length ? a : b;
  return a > b ? a : b;
}

function makeReader(config) {
  const reader = config.reader;
  const base = String(reader.apiBase || 'https://discord.com/api/v10').replace(/\/$/, '');
  const headers = { Authorization: `Bot ${__ENV[reader.tokenEnv]}` };
  const channelId = readbackChannelId(config);
  const get = (query) => {
    const res = http.get(`${base}/channels/${encodeURIComponent(channelId)}/messages?${query}`, { headers, tags: { name: 'hb-readback' } });
    if (!res || res.status !== 200) return { ok: false, messages: [] };
    try {
      const body = typeof res.json === 'function' ? res.json() : JSON.parse(res.body);
      return { ok: Array.isArray(body), messages: Array.isArray(body) ? body : [] };
    } catch (_error) {
      return { ok: false, messages: [] };
    }
  };
  return {
    channelId,
    /** The newest id now, or "0" for an empty channel; null when the read failed. */
    anchor() {
      const page = get('limit=1');
      if (!page.ok) return null;
      return page.messages.length ? String(page.messages[0].id) : '0';
    },
    /** Every message after `after`, paged; ok false when any page failed. */
    after(after) {
      const all = [];
      let cursor = after;
      for (let pageNo = 0; pageNo < 20; pageNo += 1) {
        const page = get(`after=${encodeURIComponent(cursor)}&limit=100`);
        if (!page.ok) return { ok: false, messages: all };
        all.push(...page.messages);
        if (page.messages.length < 100) return { ok: true, messages: all };
        for (const m of page.messages) cursor = laterId(cursor, String(m.id));
      }
      return { ok: false, messages: all };
    },
  };
}

/** The delivery a cron.get answer carries (the job read view, or a wrapped job). */
function jobDelivery(payload) {
  const delivery = payload?.delivery ?? payload?.job?.delivery;
  return delivery && typeof delivery === 'object' ? delivery : null;
}

function routeFor(spec, config) {
  const delivery = { mode: 'announce', channel: config.channel, to: config.to };
  if (spec.route === 'named') delivery.accountId = config.senderAccountId;
  if (spec.route === 'default') delivery.accountId = 'default';
  if (config.threadId !== undefined && config.threadId !== null && config.threadId !== '') delivery.threadId = config.threadId;
  return delivery;
}

export default function () {
  if (!guard.ok) {
    console.error(`[${HB_ROW}] REFUSED-TO-FIRE: ${guard.reason}`);
    console.error(`[${HB_ROW}] no socket was opened and nothing was scheduled or sent`);
    throw new Error(`${HB_ROW} refused to fire: ${guard.reason}`);
  }
  const token = __ENV.OPENCLAW_GATEWAY_TOKEN;
  const url = __ENV.OPENCLAW_GATEWAY_WS;
  if (!token || !url) throw new Error(`${HB_ROW} refused to fire: OPENCLAW_GATEWAY_TOKEN and OPENCLAW_GATEWAY_WS name the isolated proof gateway and must be set`);

  const config = guard.config;
  const reader = makeReader(config);
  const runNonce = makeNonce(HB_ROW);
  const runWaitMs = Math.max(30, Number(config.runWaitSeconds) || 180) * 1000;
  const readbackMs = Math.max(15, Number(config.readbackSeconds) || 60) * 1000;
  const queue = HB_CASES.filter((spec) => guard.cases.find((c) => c.id === spec.id)?.built);
  const results = [];
  const evidence = {
    row: HB_ROW,
    nonce: runNonce,
    candidate_sha: __ENV.OPENCLAW_CANDIDATE_SHA || null,
    config_fingerprint: fp(JSON.stringify({ to: config.to, threadId: config.threadId ?? null, sender: config.senderAccountId })),
    owner_go_fingerprint: fp(config.ownerGo),
    cases_built: guard.cases.filter((c) => c.built).map((c) => c.id),
    cases_not_built: guard.cases.filter((c) => !c.built).map((c) => c.id),
    gateway_connected: false,
    cleanup: [],
    cases: [],
  };

  const res = ws.connect(url, {}, (socket) => {
    const tracker = new RequestTracker();
    let current = null;
    const handlers = {};

    const send = (method, params, onResponse) => {
      const id = tracker.send(socket, method, params);
      handlers[id] = onResponse;
    };
    const wait = (ms, fn) => {
      if (current) current.elapsedMs += ms;
      socket.setTimeout(fn, k6TimeoutMs(ms));
    };

    function finishCase() {
      const c = current;
      if (!c.jobId) {
        recordCase(c);
        return;
      }
      // Cleanup is part of the verdict: remove, then read the job back.
      c.cleanup.required = true;
      send('cron.remove', { id: c.jobId }, (r) => {
        c.cleanup.removeOk = r.ok === true;
        c.cleanup.removedFlag = r.payload && typeof r.payload.removed === 'boolean' ? r.payload.removed : null;
        send('cron.get', { id: c.jobId }, (g) => {
          const message = String(g.error?.message || '');
          c.cleanup.absentAfter = !g.ok && /not found/i.test(message);
          recordCase(c);
        });
      });
    }

    function recordCase(c) {
      current = null;
      const transition = c.spec.mutation ? {
        before: c.routeBefore,
        after: c.routeAfter,
        mutationSentAtMs: c.mutationSentAtMs,
        afterObservedAtMs: c.afterObservedAtMs,
        runAtMs: c.run.runAtMs,
        deliveredAtMs: c.readback.deliveredAtMs,
      } : null;
      const result = { id: c.spec.id, kind: c.spec.kind, built: true, mutationOk: c.mutationOk, transition, cleanup: c.cleanup, run: c.run, readback: c.readback };
      results.push(result);
      const routeFp = (route) => (route ? fp(JSON.stringify(route)) : null);
      evidence.cases.push({
        id: c.spec.id,
        kind: c.spec.kind,
        case_nonce: c.caseNonce,
        job_fingerprint: fp(c.jobId),
        run_fingerprint: fp(c.run.runId),
        mutation_sent: c.mutationSent,
        mutation_ok: c.mutationOk,
        run: { finished: c.run.finished, status: c.run.status || null, delivery_status: c.run.deliveryStatus || null, route_changed_refusal: c.run.routeChangedRefusal },
        readback: { anchored: c.anchor !== null, complete: c.readback.complete, found: c.readback.found, pages_failed: c.readback.pagesFailed },
        transition: transition ? {
          route_before_fingerprint: routeFp(transition.before),
          route_after_fingerprint: routeFp(transition.after),
          account_before: transition.before ? (transition.before.accountId === undefined ? 'omitted' : transition.before.accountId === 'default' ? 'default' : 'named') : null,
          account_after: transition.after ? (transition.after.accountId === undefined ? 'omitted' : transition.after.accountId === 'default' ? 'default' : 'named') : null,
          state: gradeTransition(transition).state,
          ordering_ms: {
            run_start_to_mutation_sent: transition.runAtMs != null && transition.mutationSentAtMs != null ? transition.mutationSentAtMs - transition.runAtMs : null,
            after_read_to_delivered: transition.afterObservedAtMs != null && transition.deliveredAtMs != null ? transition.deliveredAtMs - transition.afterObservedAtMs : null,
          },
        } : null,
        note: c.note || null,
      });
      if (c.cleanup.required) {
        const verified = cleanupVerified(c.cleanup);
        evidence.cleanup.push({ id: c.spec.id, remove_ok: c.cleanup.removeOk, removed_flag: c.cleanup.removedFlag, absent_after: c.cleanup.absentAfter, verified: verified.ok });
      }
      nextCase();
    }

    function readback() {
      const c = current;
      const page = reader.after(c.anchor);
      if (!page.ok) c.readback.pagesFailed += 1;
      const hit = page.messages.find((m) => String(m.content || '').includes(c.caseNonce));
      if (hit) {
        c.readback.found = true;
        const at = Date.parse(String(hit.timestamp || ''));
        c.readback.deliveredAtMs = Number.isFinite(at) ? at : null;
        c.readback.authorMatches = String(hit.author?.id || '') === String(config.reader.expectedAuthorId);
        c.readback.channelMatches = String(hit.channel_id || reader.channelId) === reader.channelId;
      }
      c.readbackElapsedMs += POLL_MS;
      const windowDone = c.readbackElapsedMs >= readbackMs;
      if ((c.spec.kind === 'positive' && hit) || windowDone) {
        // Complete: the whole window was read and no page failed (a positive found early is complete too).
        c.readback.complete = c.readback.pagesFailed === 0 && (windowDone || Boolean(hit));
        finishCase();
        return;
      }
      wait(POLL_MS, readback);
    }

    function pollRuns() {
      const c = current;
      send('cron.runs', { id: c.jobId, limit: 20 }, (r) => {
        const entries = (r.ok && (r.payload?.entries || r.payload?.runs || r.payload?.items)) || [];
        const done = entries.find((e) => e && e.action === 'finished' && (!c.run.runId || !e.runId || e.runId === c.run.runId));
        if (done) {
          c.run.finished = true;
          c.run.status = done.status;
          c.run.error = typeof done.error === 'string' ? done.error : null;
          c.run.deliveryStatus = done.deliveryStatus || null;
          c.run.runAtMs = typeof done.runAtMs === 'number' ? done.runAtMs : null;
          c.run.routeChangedRefusal = Boolean(c.run.error && c.run.error.includes('route changed while queued'));
          if (!c.run.runId && done.runId) c.run.runId = done.runId;
          wait(POLL_MS, readback);
          return;
        }
        if (c.elapsedMs >= runWaitMs) {
          c.note = 'cron.runs never reported the run finished';
          finishCase();
          return;
        }
        wait(POLL_MS, pollRuns);
      });
    }

    function mutate() {
      const c = current;
      const mutation = config.mutations[c.spec.mutation];
      c.mutationSent = true;
      const params = substitute(mutation.params, { jobId: c.jobId, caseNonce: c.caseNonce, deliverySessionKey: config.deliverySessionKey });
      c.mutationSentAtMs = Date.now();
      send(mutation.method, params, (r) => {
        c.mutationOk = r.ok;
        if (!r.ok) {
          c.note = `the configured route mutation ${mutation.method} was rejected`;
          console.error(`✗ ${c.spec.id}: ${c.note}`);
          pollRuns();
          return;
        }
        // The route as stored after the mutation, and the latest moment it can have applied.
        send('cron.get', { id: c.jobId }, (g) => {
          c.afterObservedAtMs = Date.now();
          c.routeAfter = g.ok ? jobDelivery(g.payload) : null;
          pollRuns();
        });
      });
    }

    function startCase(spec) {
      const caseNonce = `${runNonce}-${spec.id}`;
      current = { spec, caseNonce, jobId: null, anchor: null, elapsedMs: 0, readbackElapsedMs: 0, mutationSent: false, mutationOk: null, note: null,
        routeBefore: null, routeAfter: null, mutationSentAtMs: null, afterObservedAtMs: null,
        cleanup: { required: false, removeOk: null, removedFlag: null, absentAfter: null },
        run: { finished: false, status: null, error: null, deliveryStatus: null, runId: null, runAtMs: null, routeChangedRefusal: false },
        readback: { complete: false, found: false, authorMatches: false, channelMatches: false, pagesFailed: 0, deliveredAtMs: null } };
      current.anchor = reader.anchor();
      if (current.anchor === null) {
        current.note = 'the destination could not be read before scheduling; nothing was scheduled';
        current.readback.pagesFailed = 1;
        finishCase();
        return;
      }
      send('cron.add', {
        name: `k6 ${HB_ROW} ${spec.id} ${runNonce}`.slice(0, 120),
        schedule: { kind: 'at', at: new Date(Date.now() + 3600 * 1000).toISOString() },
        sessionTarget: `session:${config.deliverySessionKey}`,
        wakeMode: 'now',
        payload: { kind: 'agentTurn', message: `k6 proof ${HB_ROW}: reply with exactly HB-DELIVERY ${caseNonce} and nothing else.` },
        delivery: routeFor(spec, config),
        enabled: true,
        deleteAfterRun: false,
      }, (r) => {
        const jobId = r.payload?.id || r.payload?.jobId || r.payload?.job?.id || null;
        if (!r.ok || !jobId) {
          current.note = 'cron.add was rejected or returned no job id';
          console.error(`✗ ${spec.id}: ${current.note}`);
          failures.add(1);
          finishCase();
          return;
        }
        current.jobId = jobId;
        send('cron.get', { id: jobId }, (g) => {
          current.routeBefore = g.ok ? jobDelivery(g.payload) : null;
          startRun(spec, jobId);
        });
      });
    }

    function startRun(spec, jobId) {
      send('cron.run', { id: jobId, mode: 'force' }, (run) => {
        if (!run.ok) {
          current.note = 'cron.run was rejected';
          finishCase();
          return;
        }
        current.run.runId = run.payload?.runId || null;
        if (spec.mutation) mutate();
        else pollRuns();
      });
    }

    function nextCase() {
      const spec = queue.shift();
      if (!spec) {
        socket.close();
        return;
      }
      startCase(spec);
    }

    socket.on('open', () => {
      const connect = JSON.parse(connectFrame(token));
      if (Array.isArray(config.gatewayScopes) && config.gatewayScopes.length) connect.params.scopes = config.gatewayScopes;
      socket.send(JSON.stringify(connect));
    });

    socket.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch (_error) {
        return;
      }
      if (msg.type === 'res' && !evidence.gateway_connected && msg.payload?.type === 'hello-ok') {
        evidence.gateway_connected = true;
        nextCase();
        return;
      }
      const classified = tracker.classify(msg);
      if (classified.kind === 'response') {
        const onResponse = handlers[msg.id];
        delete handlers[msg.id];
        if (onResponse) onResponse(classified);
      }
    });

    // Hard stop: every case's run wait and read-back window, plus slack.
    socket.setTimeout(() => socket.close(), k6TimeoutMs((queue.length || 1) * (runWaitMs + readbackMs + 30000)));
  });

  check(res, { 'websocket connected': (r) => r && r.status === 101 });
  const grade = gradeHbDelivery(results);
  evidence.grade = grade;
  if (grade.verdict === 'FAIL-candidate') failures.add(1);
  console.log(`--- ${HB_ROW} EVIDENCE SUMMARY ---`);
  console.log(JSON.stringify(evidence, null, 2));
  console.log('--- END EVIDENCE ---');
  console.log(`\n[${HB_ROW}] VERDICT: ${grade.verdict}`);
}
