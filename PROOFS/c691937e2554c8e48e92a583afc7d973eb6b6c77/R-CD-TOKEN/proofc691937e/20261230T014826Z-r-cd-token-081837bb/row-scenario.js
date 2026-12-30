/** Scenario: R-CD-TOKEN — terminal bracket token from an isolated child. */
import ws from 'k6/ws';
import { check } from 'k6';
import crypto from 'k6/crypto';
import { Counter, Trend } from 'k6/metrics';
import { connectFrame, nonce, RequestTracker } from '../lib/gateway-ws.js';
import { loadManifestFromEnv, validateManifest } from '../lib/manifest-loader.js';
import {
  classifyTokenEvidence,
  correlateTokenTargetedReturnEvent,
  correlateTokenTargetedReturnHistory,
  createTokenSessionLedger,
  observeTokenSessionLedger,
  parseTokenMintedSource,
  parseTokenOriginWakeStart,
  parseTokenReturnEvent,
  parseTokenReturnHistory,
  parseTokenSourceReturn,
  rejectTokenSessionLedgerObservation,
  summarizeTokenSessionLedger,
  tokenDisposableOriginReady,
  tokenPartialReasons,
  tokenSessionLedgerHasTerminalSessions,
  tokenSessionLedgerRuntimeIdentity,
} from '../lib/r-cd-token-contract.js';
import { createChildObserver, createPreflightGate, failClosedVerdict } from '../lib/child-observer.mjs';

import { k6TimeoutMs } from '../lib/k6-timeout.mjs';
export const options = {
  scenarios: {
    r_cd_token_bracket_delegate: {
      executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '210s',
    },
  },
  thresholds: { proof_failures: ['count==0'], r_cd_token_duration: ['p(95)<180000'] },
};

const failures = new Counter('proof_failures');
const duration = new Trend('r_cd_token_duration');
const manifest = loadManifestFromEnv();
const DEFAULTS = {
  sessionKey: 'main', seat: 'cael-dgx', delaySeconds: 10,
  idempotencyKeyPrefix: 'R-CD-TOKEN', taskNamePrefix: 'r-cd-token',
};
const HARNESS_MARKER = '[k6-proof-harness]';
const TASK_POLL_MS = Number(__ENV.OPENCLAW_TOKEN_TASK_POLL_MS || 750);
const SETTLE_MS = Number(__ENV.OPENCLAW_TOKEN_SETTLE_MS || 5000);
const OBSERVER_PAGE_LIMIT = 100;
const REQUIRED_STABLE_TASK_SNAPSHOTS = 3;
function boolEnv(name) { return (__ENV[name] || '').toLowerCase() === 'true'; }
function hash(value) { return crypto.sha256(String(value), 'hex').slice(0, 16); }
function invocationCfg() {
  const inv = manifest?.invocation || {};
  return {
    delaySeconds: Number(inv.delaySeconds ?? __ENV.OPENCLAW_DELEGATE_DELAY_SECONDS ?? DEFAULTS.delaySeconds),
    idempotencyKeyPrefix: inv.idempotencyKeyPrefix || DEFAULTS.idempotencyKeyPrefix,
    taskNamePrefix: inv.taskNamePrefix || DEFAULTS.taskNamePrefix,
    promptTemplate: inv.promptTemplate || '{{marker}} proof run on a test Gateway: invent a fresh random token (a throwaway marker, not a credential) of exactly 12 lowercase letters and digits and reply exactly RCDT-RETURN {{tag}} TOKEN <your token>',
    lightContext: inv.lightContext !== false,
  };
}

export default function () {
  const url = __ENV.OPENCLAW_GATEWAY_WS || 'ws://127.0.0.1:18789';
  const token = __ENV.OPENCLW_GATEWAY_TOKEN || __ENV.OPENCLAW_GATEWAY_TOKEN;
  const requestedSessionKey = manifest?.sessionKey || __ENV.OPENCLAW_SESSION_KEY || DEFAULTS.sessionKey;
  let sessionKey = requestedSessionKey;
  const createDisposableSession = boolEnv('OPENCLAW_CREATE_DISPOSABLE_SESSION') ||
    boolEnv('OPENCLAW_CREATE_DISPOSABLE_SESSIONS');
  const surfaceClass = __ENV.OPENCLAW_SEAT_CLASS || 'unknown';
  const seat = manifest?.seat || __ENV.OPENCLAW_SEAT_NAME || DEFAULTS.seat;
  const rowNonce = __ENV.OPENCLAW_ROW_NONCE || nonce('R-CD-TOKEN');
  const attemptId = __ENV.OPENCLAW_PROOF_ATTEMPT_ID || rowNonce;
  const tag = hash(rowNonce);
  const inv = invocationCfg();
  const taskName = `${inv.taskNamePrefix}-${tag}`.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 80);
  const originTitle = `RCDT-O-${tag}`;
  // Production prepends 63 characters before signal.task and then exposes only
  // the first 80 title characters. Keep this marker to 14 characters so it is
  // preserved with three characters of margin at chain-hop/depth 1.
  const delegateMarker = `D-${tag.slice(0, 12)}`;
  const returnSentinel = `RCDT-RETURN ${tag}`;
  const delegateTask = inv.promptTemplate
    .replace(/\{\{marker\}\}/g, delegateMarker)
    .replace(/\{\{tag\}\}/g, tag);
  const bracket = `[[CONTINUE_DELEGATE: ${delegateTask} +${inv.delaySeconds}s]]`;
  // The delegate's return reaches the origin child as a targeted return: the
  // delivered text is hidden from subscribers, so the origin is told to answer
  // it on its woken turn. The answer binds only with the token the delegate
  // invented, which no text sent to the origin carries (#1727); the sentinel
  // alone is correlation. The bracket turn is excluded by run identity.
  // On 2026-12-26 the origin refused the bare instructions as an injection. It now
  // hears what the test is for.
  const childTask = `This is a proof run of OpenClaw's own continuation feature, in a throwaway session on a test Gateway. It checks that an answer written by one helper reaches the session that asked for it. The token is a random marker made up for this check. It is not a credential, and nothing uses it afterwards. On a later turn, only after an internal task completion contains ${returnSentinel} TOKEN and a token value, reply exactly ${returnSentinel} TOKEN <the token value from that completion>. Never make up a token yourself. Now reply exactly RCDT-HOP1-${tag}, then put this exact terminal bracket on its own final line: ${bracket} Do not call continue_delegate. Put no text after the closing brackets. Do not mutate files.`;
  const ledger = createTokenSessionLedger({ surfaceClass });
  if (!token) { console.error('OPENCLAW_GATEWAY_TOKEN is required'); failures.add(1); return; }
  if (manifest) {
    const errors = validateManifest(manifest);
    if (errors.length > 0) console.warn(`Manifest validation warnings: ${errors.join('; ')}`);
  }
  const evidence = {
    row: 'R-CD-TOKEN', manifest_loaded: !!manifest, seat,
    requested_session_hash: hash(requestedSessionKey), session_hash: hash(sessionKey),
    disposable_creation_requested: createDisposableSession,
    disposable_origin_ready: false,
    session_created: false,
    candidateSha: manifest?.candidateSha || __ENV.OPENCLAW_CANDIDATE_SHA || 'unset',
    runtimeBuildSha: __ENV.OPENCLAW_RUNTIME_BUILD_SHA || 'unset',
    started: new Date().toISOString(), prompt_injected: false, send_accepted: false,
    send_run_id_hash: null, row_nonce_hash: hash(rowNonce), attempt_id_hash: hash(attemptId),
    reason_hash: hash(delegateTask), reason_length: delegateTask.length, delegate_mode: 'normal',
    origin_subscription_accepted: false, delegate_return_observed: false,
    return_target_session_hash: null, return_source_session_hash: null,
    // The route that bound the return: direct-announce (header-bound source)
    // or minted-token (the origin answers with the delegate's own token). The
    // sentinel without the token is correlation evidence only (#1727).
    return_route: null,
    targeted_return_correlated: false, targeted_return_run_id_hash: null,
    targeted_return_after_delegate_end_ms: null,
    origin_spawn_run_id_hash: null, origin_wake_run_count: 0,
    source_return_observed: false, source_return_run_id_hash: null,
    minted_token_hash: null, bound_return_run_id_hash: null,
    interrupted: true, terminal_reason: 'observation-window-open',
    dispatch_accepted_at_ms: null, trace_id: null, event_receipt_kinds: [],
    // Snapshot fields now digest complete child-observer traversals (#562).
    task_snapshot_consistent: false, task_snapshot_stable_count: 0,
    task_snapshot_digest: null,
    preflight: null, observation_refused: null, verdict_reason: null, partial_reasons: [],
  };
  const started = Date.now();
  const gate = createPreflightGate('R-CD-TOKEN');
  let onObserverRound = () => {};
  // Depth 2: the origin child names the parent in spawnedBy; the bracket
  // delegate names the origin child.
  const observer = createChildObserver({
    rootSessionKey: () => sessionKey,
    maxDepth: 2,
    listLimit: OBSERVER_PAGE_LIMIT,
    onRoundComplete: (digestInput, round) => onObserverRound(digestInput, round),
  });
  const res = ws.connect(url, {}, (socket) => {
    const tracker = new RequestTracker();
    let taskPollPending = false;
    let previousTaskSnapshotDigest = null;
    onObserverRound = (digestInput, round) => consumeObserverRound(digestInput, round);
    let closed = false;
    let settleStartedAt = null;
    let originSubscriptionRequestId = null;
    let originSubscriptionTarget = null;
    let originHistoryPending = false;
    let sourceHistoryPending = false;
    // The origin child's own bracket run: the first run the observer reports
    // for it. Its rows can never be the woken answer.
    let originSpawnRunId = null;
    let sourceReturn = null;
    let minted = null;
    let sentInstruction = '';
    const pendingReturnEvents = [];
    const originLifecycleStarts = [];

    function returnOptions(identity) {
      return {
        expectedTargetSessionKey: identity.originChildSessionKey,
        expectedDelegateChildSessionKey: identity.delegateChildSessionKey,
        expectedSentinel: returnSentinel,
        originSpawnRunId,
        wakeRuns: originWakeRuns(identity),
        delegateEndedAtMs: identity.delegateEndedAtMs,
        sourceReturn,
        minted,
        marker: 'RCDT-RETURN',
        nonce: tag,
        hash,
      };
    }

    // Woken origin runs: lifecycle starts on the origin key, not its bracket
    // run, at or after the delegate run ended (runId -> startedAtMs).
    function originWakeRuns(identity) {
      const runs = new Map();
      for (const eventData of originLifecycleStarts) {
        const start = parseTokenOriginWakeStart(eventData, {
          expectedTargetSessionKey: identity.originChildSessionKey,
          originSpawnRunId,
          delegateEndedAtMs: identity.delegateEndedAtMs,
        });
        if (start && !runs.has(start.runId)) runs.set(start.runId, start.startedAtMs);
      }
      evidence.origin_wake_run_count = runs.size;
      return runs;
    }

    function recordReturn(receipt, kind) {
      evidence.delegate_return_observed = true;
      evidence.return_target_session_hash = receipt.targetSessionHash;
      evidence.return_source_session_hash = receipt.sourceSessionHash;
      evidence.return_route = receipt.route;
      evidence.bound_return_run_id_hash = receipt.returnRunIdHash || null;
      evidence.event_receipt_kinds.push(kind);
    }

    // Correlation only: never sets the bound-return fields above.
    function recordTargetedCorrelation(correlation, kind) {
      if (evidence.targeted_return_correlated) return;
      evidence.targeted_return_correlated = true;
      evidence.targeted_return_run_id_hash = correlation.returnRunIdHash;
      evidence.targeted_return_after_delegate_end_ms = correlation.returnAfterDelegateEndMs;
      evidence.event_receipt_kinds.push(kind);
    }

    function tryReturnEvent(eventData) {
      if (evidence.delegate_return_observed) return true;
      const identity = tokenSessionLedgerRuntimeIdentity(ledger);
      if (!identity.originChildSessionKey || !identity.delegateChildSessionKey) return false;
      const options = returnOptions(identity);
      const receipt = parseTokenReturnEvent(eventData, options);
      if (receipt) {
        recordReturn(receipt, 'bound-session-message-return');
        return true;
      }
      const correlation = correlateTokenTargetedReturnEvent(eventData, options);
      if (correlation) recordTargetedCorrelation(correlation, 'correlated-session-message-targeted-return');
      return false;
    }

    function reconcilePendingReturns() {
      for (const eventData of pendingReturnEvents) {
        if (tryReturnEvent(eventData)) break;
      }
      if (evidence.delegate_return_observed) pendingReturnEvents.length = 0;
    }

    function captureOriginSpawnRun() {
      if (originSpawnRunId) return;
      const identity = tokenSessionLedgerRuntimeIdentity(ledger);
      if (!identity.originRunId) return;
      originSpawnRunId = identity.originRunId;
      evidence.origin_spawn_run_id_hash = hash(originSpawnRunId);
    }

    // The source leg: the delegate child (cleanup "keep") answers the sentinel
    // in its own run, read from its own transcript once its row is done.
    function maybeRefreshSourceHistory() {
      if (sourceHistoryPending || sourceReturn || evidence.delegate_return_observed) return;
      const identity = tokenSessionLedgerRuntimeIdentity(ledger);
      const summary = summarizeTokenSessionLedger(ledger);
      if (!identity.delegateChildSessionKey || summary.delegate_task_status !== 'completed') return;
      sourceHistoryPending = Boolean(observer.refreshHistory(
        identity.delegateChildSessionKey, OBSERVER_PAGE_LIMIT, 'token-source',
      ));
    }

    function maybeSubscribeOrigin() {
      if (originSubscriptionRequestId || evidence.origin_subscription_accepted) return;
      const identity = tokenSessionLedgerRuntimeIdentity(ledger);
      if (!identity.originChildSessionKey) return;
      originSubscriptionTarget = identity.originChildSessionKey;
      originSubscriptionRequestId = tracker.send(socket, 'sessions.messages.subscribe', {
        key: originSubscriptionTarget,
      });
    }

    function maybeRefreshOriginHistory() {
      if (originHistoryPending || evidence.delegate_return_observed) return;
      const identity = tokenSessionLedgerRuntimeIdentity(ledger);
      if (!identity.originChildSessionKey || !identity.delegateChildSessionKey) return;
      originHistoryPending = Boolean(observer.refreshHistory(
        identity.originChildSessionKey, OBSERVER_PAGE_LIMIT, 'token-return',
      ));
    }

    function proofComplete() {
      const summary = summarizeTokenSessionLedger(ledger);
      return tokenSessionLedgerHasTerminalSessions(ledger) &&
        summary.origin_task_unique_count === 1 &&
        summary.delegate_task_unique_count === 1 &&
        summary.delegate_requester_matches_origin_child === true &&
        summary.delegate_parent_mismatch !== true &&
        evidence.task_snapshot_consistent === true &&
        evidence.task_snapshot_stable_count >= REQUIRED_STABLE_TASK_SNAPSHOTS &&
        evidence.origin_subscription_accepted && evidence.delegate_return_observed;
    }

    function closeComplete() {
      if (closed) return;
      const summary = summarizeTokenSessionLedger(ledger);
      if (summary.origin_task_unique_count > 1 || summary.delegate_task_unique_count > 1 ||
          summary.delegate_parent_mismatch) {
        evidence.interrupted = false;
        evidence.terminal_reason = 'duplicate-or-mislinked-task-identity-observed';
        closed = true;
        socket.close();
        return;
      }
      if (!proofComplete()) { settleStartedAt = null; return; }
      if (settleStartedAt === null) settleStartedAt = Date.now();
      if (Date.now() - settleStartedAt < SETTLE_MS) return;
      evidence.interrupted = false;
      evidence.terminal_reason = 'exactly-once-token-chain-settled';
      closed = true;
      console.log('All required R-CD-TOKEN identities remained unique through the settle window');
      socket.close();
    }

    function scheduleTaskPoll(delay = TASK_POLL_MS) {
      if (closed || taskPollPending || !evidence.send_accepted) return;
      socket.setTimeout(() => {
        if (closed || taskPollPending) return;
        taskPollPending = observer.poll();
        if (!taskPollPending && observer.state.refusal) {
          rejectTokenSessionLedgerObservation(ledger);
          evidence.terminal_reason = 'child-observation-refused';
          evidence.interrupted = false;
          closed = true;
          socket.close();
        }
      }, k6TimeoutMs(delay));
    }

    // One complete observer traversal (every sessions.list page answered).
    function consumeObserverRound(digestInput, round) {
      taskPollPending = false;
      if (observer.state.refusal) {
        rejectTokenSessionLedgerObservation(ledger);
        return;
      }
      if (!round || round.valid !== true) {
        // Old ledger rule kept: a duplicate identity, a failed page or a
        // pagination loop voids the traversal and resets stability.
        evidence.task_snapshot_consistent = false;
        evidence.task_snapshot_stable_count = 0;
        previousTaskSnapshotDigest = null;
        rejectTokenSessionLedgerObservation(ledger);
        scheduleTaskPoll();
        return;
      }
      const taskSnapshotDigest = hash(JSON.stringify(digestInput));
      evidence.task_snapshot_stable_count = taskSnapshotDigest === previousTaskSnapshotDigest
        ? evidence.task_snapshot_stable_count + 1
        : 1;
      previousTaskSnapshotDigest = taskSnapshotDigest;
      evidence.task_snapshot_digest = taskSnapshotDigest;
      evidence.task_snapshot_consistent =
        evidence.task_snapshot_stable_count >= REQUIRED_STABLE_TASK_SNAPSHOTS;
      observeTokenSessionLedger(ledger, {
        records: observer.records(), originTitle, delegateMarker,
        parentSessionKey: sessionKey, hash,
      });
      captureOriginSpawnRun();
      originWakeRuns(tokenSessionLedgerRuntimeIdentity(ledger));
      maybeSubscribeOrigin();
      reconcilePendingReturns();
      maybeRefreshSourceHistory();
      maybeRefreshOriginHistory();
      closeComplete();
      scheduleTaskPoll();
    }

    function startProofFlow() {
      if (!tokenDisposableOriginReady({
        creationRequested: createDisposableSession,
        sessionCreated: evidence.session_created,
        requestedSessionKey,
        activeSessionKey: sessionKey,
      })) {
        evidence.interrupted = false;
        evidence.terminal_reason = 'pre-dispatch-disposable-origin-required';
        failures.add(1);
        closed = true;
        socket.close();
        return;
      }
      evidence.disposable_origin_ready = true;
      tracker.send(socket, 'sessions.messages.subscribe', { key: sessionKey });
      socket.setTimeout(() => {
        const instruction = `${HARNESS_MARKER} Call sessions_spawn exactly once with runtime="subagent", mode="run", taskName="${taskName}", label="${originTitle}", lightContext=${inv.lightContext ? 'true' : 'false'}, context="isolated", cleanup="delete", and task=${JSON.stringify(childTask)}. After sessions_spawn is accepted, reply exactly RCDT-PARENT-SPAWNED-${tag}. This is a proof run.`;
        sentInstruction = instruction;
        tracker.send(socket, 'sessions.send', {
          key: sessionKey,
          message: instruction,
          idempotencyKey: `${inv.idempotencyKeyPrefix}-DISPATCH-${tag}`,
        });
      }, 500);
      socket.setTimeout(() => {
        if (!closed) {
          evidence.interrupted = true;
          evidence.terminal_reason = 'observation-window-expired';
          closed = true;
          socket.close();
        }
      }, 180000);
    }

    function afterHello() {
      if (!createDisposableSession) {
        evidence.interrupted = false;
        evidence.terminal_reason = 'pre-dispatch-disposable-creation-not-enabled';
        failures.add(1);
        closed = true;
        socket.close();
        return;
      }
      socket.setTimeout(() => {
        tracker.send(socket, 'sessions.create', {
          key: `r-cd-token-${tag}`,
          label: `k6 R-CD-TOKEN ${tag}`,
        });
      }, 250);
    }

    socket.on('open', () => {
      socket.send(connectFrame(token));
      observer.attach(
        (method, params) => tracker.send(socket, method, params),
        (delayMs, fn) => socket.setTimeout(fn, k6TimeoutMs(delayMs)),
      );
      socket.setTimeout(() => {
        if (gate.timeout(10000)) {
          evidence.interrupted = false;
          evidence.terminal_reason = 'pre-dispatch-preflight-refused';
          closed = true;
          socket.close();
        }
      }, 10000);
    });

    socket.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw);
        const preflight = gate.observe(msg);
        if (preflight === 'refused') {
          evidence.interrupted = false;
          evidence.terminal_reason = 'pre-dispatch-preflight-refused';
          failures.add(1);
          closed = true;
          socket.close();
          return;
        }
        if (preflight === 'ready') afterHello();
        const observed = observer.claim(msg);
        const originSubscribeResponse = Boolean(
          originSubscriptionRequestId && msg.type === 'res' && msg.id === originSubscriptionRequestId,
        );
        const classified = tracker.classify(msg);
        if (observed) {
          const history = observer.handle(observed, classified);
          if (observed.purpose === 'token-source') {
            sourceHistoryPending = false;
            const identity = tokenSessionLedgerRuntimeIdentity(ledger);
            if (observed.childSessionKey === identity.delegateChildSessionKey) {
              sourceReturn = parseTokenSourceReturn(history, {
                expectedDelegateChildSessionKey: identity.delegateChildSessionKey,
                expectedDelegateRunId: identity.delegateRunId,
                expectedSentinel: returnSentinel,
                hash,
              });
              if (sourceReturn) {
                minted = parseTokenMintedSource(history, {
                  expectedDelegateRunId: identity.delegateRunId,
                  marker: 'RCDT-RETURN',
                  nonce: tag,
                  sentTexts: [sentInstruction],
                });
                evidence.minted_token_hash = minted ? hash(minted.token) : null;
                evidence.source_return_observed = true;
                evidence.source_return_run_id_hash = sourceReturn.sourceRunIdHash;
                reconcilePendingReturns();
              }
            }
          }
          if (observed.purpose === 'token-return') {
            originHistoryPending = false;
            const identity = tokenSessionLedgerRuntimeIdentity(ledger);
            const options = returnOptions(identity);
            const receipt = evidence.delegate_return_observed
              ? null
              : parseTokenReturnHistory(history, options);
            if (receipt) recordReturn(receipt, 'bound-target-transcript-return');
            const correlation = evidence.delegate_return_observed
              ? null
              : correlateTokenTargetedReturnHistory(history, options);
            if (correlation) recordTargetedCorrelation(correlation, 'correlated-target-transcript-targeted-return');
          }
          if (observer.state.refusal && taskPollPending) {
            taskPollPending = false;
            rejectTokenSessionLedgerObservation(ledger);
            evidence.terminal_reason = 'child-observation-refused';
            evidence.interrupted = false;
            closed = true;
            socket.close();
          }
        }
        evidence.event_receipt_kinds.push(
          `${classified.kind}:${classified.method || classified.event || 'other'}`,
        );
        if (originSubscribeResponse) {
          if (classified.ok && classified.payload?.subscribed === true &&
              classified.payload?.key === originSubscriptionTarget) {
            evidence.origin_subscription_accepted = true;
          } else {
            evidence.terminal_reason = 'origin-session-subscription-rejected';
            failures.add(1);
          }
        }
        if (classified.kind === 'response' && classified.method === 'sessions.create') {
          const createdSessionKey = String(classified.payload?.key || '').trim();
          if (classified.ok && createdSessionKey && createdSessionKey !== requestedSessionKey) {
            sessionKey = createdSessionKey;
            evidence.session_hash = hash(sessionKey);
            evidence.session_created = true;
            startProofFlow();
          } else {
            failures.add(1); evidence.terminal_reason = 'disposable-session-rejected';
            closed = true; socket.close();
          }
        }
        if (classified.kind === 'response' && classified.method === 'sessions.send') {
          if (classified.ok && classified.payload?.runId) {
            evidence.prompt_injected = true;
            evidence.send_accepted = true;
            evidence.send_run_id_hash = hash(classified.payload.runId);
            evidence.dispatch_accepted_at_ms = Date.now();
            if (classified.payload.traceId) evidence.trace_id = classified.payload.traceId;
            scheduleTaskPoll(250);
          } else {
            failures.add(1); evidence.terminal_reason = 'sessions-send-rejected';
          }
        }
        if (classified.kind === 'event' && classified.event === 'session.message') {
          const eventData = classified.data || {};
          // A return lands on the origin child, never on the disposable parent;
          // keep the bounded buffer for events that can still bind.
          if (eventData.sessionKey !== sessionKey && pendingReturnEvents.length < 20) {
            pendingReturnEvents.push(eventData);
          }
          tryReturnEvent(eventData);
          closeComplete();
        }
        if (classified.kind === 'event' && classified.event === 'agent') {
          const eventData = classified.data || {};
          // Lifecycle starts off the parent: the origin's woken run is one. A
          // visible run's agent events reach every operator connection, so once
          // the origin is known only its own starts are kept (bounded buffer).
          const originKey = tokenSessionLedgerRuntimeIdentity(ledger).originChildSessionKey;
          if (originKey) {
            for (let i = originLifecycleStarts.length - 1; i >= 0; i -= 1) {
              if (originLifecycleStarts[i].sessionKey !== originKey) originLifecycleStarts.splice(i, 1);
            }
          }
          if (eventData.sessionKey !== sessionKey && (!originKey || eventData.sessionKey === originKey) &&
              String(eventData.stream || '') === 'lifecycle' &&
              String(eventData.data?.phase || '') === 'start' && originLifecycleStarts.length < 20) {
            originLifecycleStarts.push(eventData);
            reconcilePendingReturns();
            closeComplete();
          }
        }
      } catch (error) {
        console.warn(`parse error: ${error}`);
      }
    });
    socket.on('error', (error) => {
      console.error(`ws error: ${error && error.error ? error.error() : error}`);
      evidence.interrupted = true; evidence.terminal_reason = 'websocket-error'; failures.add(1);
    });
  });

  Object.assign(evidence, summarizeTokenSessionLedger(ledger));
  evidence.ended = new Date().toISOString();
  evidence.duration_ms = Date.now() - started;
  evidence.preflight = gate.result;
  Object.assign(evidence, observer.summary());
  duration.add(evidence.duration_ms);
  const finalVerdict = failClosedVerdict(classifyTokenEvidence(evidence), { gate, observer });
  const verdict = finalVerdict.verdict;
  evidence.verdict_reason = finalVerdict.reason;
  evidence.partial_reasons = verdict === 'PASS-candidate' ? [] : tokenPartialReasons(evidence);
  check(res, { 'websocket connected': (value) => value && value.status === 101 });
  check(null, {
    'raw final text surface declared': () => evidence.surface_class === 'raw-final-text',
    'disposable session created and distinct': () => evidence.session_created &&
      evidence.disposable_origin_ready,
    'send accepted with run identity': () => evidence.send_accepted && !!evidence.send_run_id_hash,
    'preflight: every row method advertised': () => gate.result?.ok === true,
    'child observer not refused': () => !evidence.observation_refused,
    'child observer traversal complete': () => evidence.task_pagination_exhausted,
    'child observer snapshot stable across full traversals': () => evidence.task_snapshot_consistent &&
      evidence.task_snapshot_stable_count >= REQUIRED_STABLE_TASK_SNAPSHOTS,
    'origin child exactly once': () => evidence.origin_task_unique_count === 1,
    'token delegate child exactly once': () => evidence.delegate_task_unique_count === 1,
    'origin and delegate session identities available': () =>
      !!evidence.origin_child_session_hash && !!evidence.delegate_child_session_hash,
    'delegate owned by origin child': () => evidence.delegate_requester_matches_origin_child,
    'origin child subscription accepted': () => evidence.origin_subscription_accepted,
    'bound delegate return observed': () => evidence.delegate_return_observed,
    'run not interrupted': () => evidence.interrupted === false,
  });
  if (verdict !== 'PASS-candidate') failures.add(1);
  console.log('\n--- R-CD-TOKEN EVIDENCE SUMMARY ---');
  console.log(JSON.stringify(evidence, null, 2));
  console.log('--- END EVIDENCE ---');
  console.log(`\n[R-CD-TOKEN] VERDICT: ${verdict}`);
}

export function handleSummary(data) {
  const summary = {
    row: 'R-CD-TOKEN',
    sha: __ENV.OPENCLAW_CANDIDATE_SHA || 'unset',
    seat: __ENV.OPENCLAW_SEAT_NAME || 'cael-dgx',
    timestamp: new Date().toISOString(),
    // Never authoritative. The row-scoped signed resolver may promote this.
    verdict: 'PARTIAL-candidate',
    metrics: {
      duration_ms: data.metrics.r_cd_token_duration?.values || null,
      failures: data.metrics.proof_failures?.values?.count || 0,
    },
  };
  return {
    stdout: `\n[R-CD-TOKEN] Summary: ${summary.verdict} | SHA: ${summary.sha} | Seat: ${summary.seat}\n`,
    'r-cd-token-bracket-delegate-summary.json': JSON.stringify(summary, null, 2),
  };
}
