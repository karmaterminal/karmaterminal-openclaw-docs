/** Scenario: R-CD-MODEL-TOKEN — bracket continue_delegate with model=<provider/model>. */
import ws from 'k6/ws';
import { check } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import crypto from 'k6/crypto';
import { connectFrame, nonce, RequestTracker, redactEvent } from '../lib/gateway-ws.js';
import { loadManifestFromEnv, validateManifest } from '../lib/manifest-loader.js';
import { childSessionKeyForTokenOnly, compactTaskIdentityToken } from '../lib/row-child-correlation.mjs';
import { createChildObserver, createPreflightGate, failClosedVerdict, reconcileChildIdentity } from '../lib/child-observer.mjs';
import {
  activeFallbackFromSessionMetadata,
  classifyModelIdentity,
  modelFromSessionMetadata,
  normalizeModel,
  resolveRequestedModel,
  servedReceiptFromHistory,
} from '../lib/model-identity.mjs';

import { k6TimeoutMs } from '../lib/k6-timeout.mjs';
import { assistantSentinelFromHistory, assistantText, callsTool, createToolReceiptTracker, eventSessionKey } from '../lib/sentinel-binding.mjs';
import { onMessageWithToolResults } from '../lib/tool-result-backfill.mjs';

// Bracket-form evidence comes from product records, never from the parent's
// stream (openclaw-bootstrap#1727): the hop-1 spawn task carries
// MODEL-TOKEN-HOP1, the whole bracket and its model= modifier, so the parent's
// own sessions_spawn call used to satisfy every bracket flag.
//   - spawn: the parent's sessions_spawn toolResult (toolCallId) answered
//     accepted, or hop-1 is bound by the observer (own spawnedBy + own task);
//   - token form: hop-1's own transcript holds its MODEL-TOKEN-HOP1 turn and no
//     typed continue_delegate call, by name or through Tool Search's
//     dispatch_action (review F1: with Tool Search on, a typed call is recorded
//     as dispatch_action { id: "continue_delegate", args }). The check must
//     cover hop 1 until it settled (its row terminal, or its delegate bound;
//     the call row that schedules a delegate is persisted before the spawn),
//     review N10: a typed call persisted later in hop 1's turn than its
//     sentinel is otherwise never read. Coverage is a hop-1 read sent after
//     hop 1's own subscription was acknowledged plus that subscription's live
//     rows, or a read sent after hop 1 settled (hop 1 is cleanup="delete", so
//     a read after it settles can find it gone);
//   - continuation dispatch: the bound delegate's own spawn task carries the
//     product's "[continuation:chain-hop:" prefix. The typed tool and the
//     bracket write the same prefix (delegate-dispatch-request.ts:43), so it
//     proves a continuation dispatch, never which form made it;
//   - model modifier: the delegate's served (else selected) model is the
//     requested one.
const CONTINUATION_DELEGATE_TASK_PREFIX = '[continuation:chain-hop:';

// A typed continue_delegate call by name or through Tool Search's dispatch_action (review F1).
function typedContinueDelegate(messages) {
  return (Array.isArray(messages) ? messages : []).some((m) => callsTool(m, 'continue_delegate'));
}
export const options = {
  scenarios: { r_cd_model_token: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '210s' } },
  thresholds: { proof_failures: ['count==0'], r_cd_model_token_duration: ['p(95)<180000'] },
};

const failures = new Counter('proof_failures');
const duration = new Trend('r_cd_model_token_duration');
const manifest = loadManifestFromEnv();
// #559: no default override model. A bare alias such as "gpt" resolved to a
// model the seat did not have and the row still reported the echoed alias.
const DEFAULTS = { sessionKey: 'main', seat: 'cael-dgx', delaySeconds: 1, idempotencyKeyPrefix: 'R-CD-MODEL-TOKEN', taskNamePrefix: 'r-cd-model-token' };
const HARNESS_MARKER = '[k6-proof-harness]';
// Re-read the served transcript until the sentinel binds; bounded and recorded.
const SERVED_HISTORY_MAX_ATTEMPTS = 15;
const POST_DISPATCH_EVIDENCE_GATE_MS = Number(__ENV.OPENCLAW_MIN_TOKEN_EVIDENCE_DELAY_MS || 1500);
function boolEnv(name) { return (__ENV[name] || '').toLowerCase() === 'true'; }
function escapeRegex(value) { return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function invocationCfg() {
  const inv = manifest?.invocation || {};
  const requested = resolveRequestedModel(__ENV.OPENCLAW_ALT_MODEL, inv.model);
  return {
    delaySeconds: Number(inv.delaySeconds ?? __ENV.OPENCLAW_DELEGATE_DELAY_SECONDS ?? DEFAULTS.delaySeconds),
    requestedModel: requested.model,
    requestedModelRefusal: requested.refusal,
    idempotencyKeyPrefix: inv.idempotencyKeyPrefix || DEFAULTS.idempotencyKeyPrefix,
    taskNamePrefix: inv.taskNamePrefix || DEFAULTS.taskNamePrefix,
    lightContext: inv.lightContext !== false,
  };
}
let finalEvidence = null;

export default function () {
  const url = __ENV.OPENCLAW_GATEWAY_WS || 'ws://127.0.0.1:18789';
  const token = __ENV.OPENCLAW_GATEWAY_TOKEN;
  const requestedSessionKey = manifest?.sessionKey || __ENV.OPENCLAW_SESSION_KEY || DEFAULTS.sessionKey;
  let sessionKey = requestedSessionKey;
  const createDisposableSession = boolEnv('OPENCLAW_CREATE_DISPOSABLE_SESSION') || boolEnv('OPENCLAW_CREATE_DISPOSABLE_SESSIONS');
  const seat = manifest?.seat || __ENV.OPENCLAW_SEAT_NAME || DEFAULTS.seat;
  const rowNonce = nonce('R-CD-MODEL-TOKEN');
  const inv = invocationCfg();
  // The hop-1 task embeds the delegate task inside its bracket, so the hop-1
  // child carries both tokens and the delegate child carries only its own.
  const hop1Token = compactTaskIdentityToken('MTOK1', rowNonce);
  const delegateToken = compactTaskIdentityToken('MTOKD', rowNonce);
  if (!token) { console.error('OPENCLAW_GATEWAY_TOKEN is required'); failures.add(1); return; }
  if (manifest) { const errors = validateManifest(manifest); if (errors.length > 0) console.warn('Manifest validation warnings: ' + errors.join('; ')); }
  const evidence = {
    row: 'R-CD-MODEL-TOKEN', manifest_loaded: !!manifest, nonce: rowNonce, seat, requestedSessionKey, sessionKey,
    session_created: false, created_session_key: null, candidateSha: manifest?.candidateSha || __ENV.OPENCLAW_CANDIDATE_SHA || 'unset',
    started: new Date().toISOString(), requested_model_byte: inv.requestedModel, requested_model_source: 'bracket model= modifier',
    dispatch_refused: null, prompt_injected: false, subagent_spawn_requested: false,
    subagent_spawn_accepted: false, bracket_token_observed: false, bracket_model_modifier_observed: false,
    hop1_child_session_key: null, child_session_observed: false, child_session_key: null,
    event_hop1_candidates: [], event_child_candidates: [], child_identity_conflict: false, child_identity_reason: null,
    // Selection (sessions.describe) and run-window SERVED model (chat.history) are separate.
    child_session_metadata_observed: false, child_selected_model_byte: null, child_selected_model_source: null,
    child_active_fallback: null, child_served_model_byte: null, child_served_receipt: null,
    child_self_reported_model: null, child_session_metadata: null, model_matches: false, selection_matches: false, return_payload: false,
    hop1_token: hop1Token, delegate_token: delegateToken,
    // The bracket delegate's task (what the parser hands the dispatch span) is
    // known only here; the collector matches the trace by it (#600).
    reason_hash: null, reason_length: null, delegate_mode: null,
    dispatch_accepted_at_ms: null, trace_id: null, model_classification_reason: null,
    spawn_receipt_status: null, hop1_turn_bound: false, hop1_typed_continue_delegate: false, hop1_history_reads: 0, hop1_post_end_read: false,
    delegate_task_continuation_prefix: false, hop1_bracket_text_seen: false,
    // Diagnostics only: substrings seen on the parent stream.
    spawn_text_seen: false, bracket_text_seen: false, model_modifier_text_seen: false,
    preflight: null, observation_refused: null, verdict_reason: null, redacted_events: [],
  };
  const started = Date.now();
  const gate = createPreflightGate('R-CD-MODEL-TOKEN');
  // Depth 2: hop-1 names the parent in spawnedBy; the bracket delegate names hop-1.
  const observer = createChildObserver({ rootSessionKey: () => sessionKey, maxDepth: 2 });
  if (inv.requestedModelRefusal || !hop1Token || !delegateToken) {
    // Refuse before dispatch: nothing is sent and no attempt is spent.
    evidence.dispatch_refused = inv.requestedModelRefusal || 'row task identity tokens could not be rendered';
    evidence.model_classification_reason = evidence.dispatch_refused;
    evidence.ended = new Date().toISOString(); evidence.duration_ms = Date.now() - started; duration.add(evidence.duration_ms);
    finalEvidence = { ...evidence, verdict: 'PARTIAL-candidate' };
    failures.add(1);
    console.error('✗ R-CD-MODEL-TOKEN refused before dispatch: ' + evidence.dispatch_refused);
    console.log('\n--- R-CD-MODEL-TOKEN EVIDENCE SUMMARY ---'); console.log(JSON.stringify(evidence, null, 2)); console.log('--- END EVIDENCE ---'); console.log('\n[R-CD-MODEL-TOKEN] VERDICT: PARTIAL-candidate');
    return;
  }
  const res = ws.connect(url, {}, (socket) => {
    const tracker = new RequestTracker();
    let spawnTracker = null;
    let hop1ReadScheduled = false;
    let hop1ReadInFlight = false;
    let hop1ReadAfterEnd = false;
    let hop1SubscribeId = null;
    let hop1Subscribed = false;
    let hop1ReadCovered = false;
    // A hop-1 read with the sentinel, sent after hop 1's subscription was acknowledged.
    let hop1CoveredRead = false;
    // Hop 1 has ended, or its delegate exists (so any typed call that made it is persisted).
    function hop1Settled() {
      return Boolean(evidence.hop1_child_session_key) &&
        (observer.childTerminal(evidence.hop1_child_session_key) || Boolean(evidence.child_session_key));
    }
    function updateBracketForm() {
      // A covered read plus the live rows since hold hop 1 up to the moment it settled.
      if (!evidence.hop1_post_end_read && hop1CoveredRead && hop1Settled()) evidence.hop1_post_end_read = true;
      const delegateTask = evidence.child_session_key ? observer.record(evidence.child_session_key)?.task : null;
      evidence.delegate_task_continuation_prefix = typeof delegateTask === 'string' && delegateTask.includes(CONTINUATION_DELEGATE_TASK_PREFIX);
      const bound = evidence.hop1_turn_bound && evidence.hop1_post_end_read && !evidence.hop1_typed_continue_delegate &&
        evidence.child_session_observed && evidence.delegate_task_continuation_prefix;
      if (bound && !evidence.bracket_token_observed) console.log('✓ token form bound: hop-1 turn with no typed continue_delegate call (by name or dispatch_action), plus a continuation-dispatched delegate');
      evidence.bracket_token_observed = bound;
    }
    // Read hop 1 until its turn is bound by a covered read, else once more after it settles (N10).
    function requestHop1History(delayMs) {
      if (!evidence.hop1_child_session_key || evidence.hop1_post_end_read || hop1ReadScheduled || hop1ReadInFlight || evidence.hop1_history_reads >= 40) return;
      if (evidence.hop1_turn_bound && (hop1CoveredRead || !hop1Settled())) return;
      hop1ReadScheduled = true;
      socket.setTimeout(() => {
        hop1ReadScheduled = false;
        evidence.hop1_history_reads += 1;
        hop1ReadAfterEnd = hop1Settled();
        hop1ReadCovered = hop1Subscribed;
        if (observer.refreshHistory(evidence.hop1_child_session_key, 200, 'hop1')) hop1ReadInFlight = true;
        else requestHop1History(3000);
      }, k6TimeoutMs(delayMs));
    }
    function onHop1History(messages) {
      hop1ReadInFlight = false;
      evidence.hop1_typed_continue_delegate = evidence.hop1_typed_continue_delegate || typedContinueDelegate(messages);
      evidence.hop1_bracket_text_seen = evidence.hop1_bracket_text_seen || messages.some((m) => {
        const text = assistantText(m);
        return Boolean(text) && text.includes('[[CONTINUE_DELEGATE:') && text.includes(delegateToken);
      });
      if (assistantSentinelFromHistory(messages, { marker: 'MODEL-TOKEN-HOP1', nonce: rowNonce, requireRunId: false })) {
        evidence.hop1_turn_bound = true;
        if (hop1ReadAfterEnd) evidence.hop1_post_end_read = true;
        if (hop1ReadCovered) hop1CoveredRead = true;
      }
      if (!evidence.hop1_post_end_read) requestHop1History(3000);
      updateBracketForm();
    }
    let childMetadataAttempts = 0;
    let childMetadataRequestInFlight = false;
    function requestChildMetadata(socket, delayMs = 1) {
      if (!evidence.child_session_key || childMetadataRequestInFlight || evidence.child_session_metadata_observed || childMetadataAttempts >= 6) return;
      socket.setTimeout(() => {
        if (childMetadataRequestInFlight || evidence.child_session_metadata_observed) return;
        childMetadataRequestInFlight = true;
        childMetadataAttempts += 1;
        tracker.send(socket, 'sessions.describe', { key: evidence.child_session_key });
      }, k6TimeoutMs(delayMs));
    }
    const served = { attempts: 0, inFlight: false, done: false };
    function requestServed(delayMs) {
      if (!evidence.child_session_key || served.done || served.inFlight || served.attempts >= SERVED_HISTORY_MAX_ATTEMPTS) return;
      served.inFlight = true;
      socket.setTimeout(() => {
        served.attempts += 1;
        evidence.child_served_history_attempts = served.attempts;
        if (!observer.refreshHistory(evidence.child_session_key, 100, 'served-child')) served.inFlight = false;
      }, k6TimeoutMs(delayMs));
    }
    function onServedHistory(messages) {
      served.inFlight = false;
      const receipt = servedReceiptFromHistory(messages, { anchor: delegateToken, sentinel: 'MODEL-TOKEN-DELEGATE-DONE ' + rowNonce });
      evidence.child_served_receipt = receipt;
      evidence.child_served_model_byte = receipt.served;
      if (receipt.served || receipt.conflict) { served.done = true; return; }
      requestServed(2000);
    }
    function noteEventCandidate(list, key) {
      if (key && !list.includes(key)) list.push(key);
    }
    function markConflict(reason) {
      evidence.child_identity_conflict = true;
      evidence.child_identity_reason = reason;
    }
    // #562 / #563 item 2: hop-1's own row names the parent and its own spawn
    // task carries the hop-1 token; the delegate's own row names hop-1 and its
    // own task carries only the delegate token (hop-1 embeds both, so token-only
    // excludes it). Only these observer bindings bind; event-path candidates
    // cross-check them and any disagreement or ambiguity fails closed.
    function observeDelegateLineage(socket) {
      if (evidence.child_identity_conflict) return;
      const hop1 = reconcileChildIdentity({
        observerBinding: observer.boundChild(hop1Token, [], { spawnedBy: sessionKey }),
        eventCandidates: evidence.event_hop1_candidates,
      });
      if (hop1.conflict) return markConflict(`hop-1: ${hop1.reason}`);
      if (!hop1.childSessionKey) return;
      if (evidence.hop1_child_session_key && evidence.hop1_child_session_key !== hop1.childSessionKey) return markConflict('hop-1 identity changed');
      if (!evidence.hop1_child_session_key) {
        evidence.hop1_child_session_key = hop1.childSessionKey;
        // A hop-1 child bound by its own row and task is an accepted spawn.
        evidence.subagent_spawn_accepted = true;
        // Live hop-1 rows carry any call persisted after the covered read (N10).
        hop1SubscribeId = tracker.send(socket, 'sessions.messages.subscribe', { key: hop1.childSessionKey });
        requestHop1History(500);
      }
      const delegate = reconcileChildIdentity({
        observerBinding: observer.boundChildTokenOnly(delegateToken, hop1Token, { spawnedBy: hop1.childSessionKey }),
        eventCandidates: evidence.event_child_candidates,
      });
      if (delegate.conflict) return markConflict(`delegate: ${delegate.reason}`);
      if (!delegate.childSessionKey) return;
      if (evidence.child_session_key && evidence.child_session_key !== delegate.childSessionKey) return markConflict('delegate identity changed');
      if (evidence.child_session_key) return;
      evidence.child_session_observed = true;
      evidence.child_session_key = delegate.childSessionKey;
      requestChildMetadata(socket);
      updateBracketForm();
    }
    function startProofFlow(socket) {
      tracker.send(socket, 'sessions.messages.subscribe', { key: sessionKey });
      socket.setTimeout(() => {
        const taskName = (inv.taskNamePrefix + '-' + rowNonce).toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 80);
        // Neither task names the requested model; only the bracket modifier does.
        // No fill-in placeholder: hop 1 relays this text, and a relay that fills it in
        // changes the bytes the dispatch span is matched by.
        const delegateTask = delegateToken + ' Proof R-CD-MODEL-TOKEN delegate nonce ' + rowNonce + ': reply exactly MODEL-TOKEN-DELEGATE-DONE ' + rowNonce + ', then a space, the word MODEL, a space, and the provider/model you are running on, from runtime context. Do not mutate files. Do not post externally.';
        const bracket = '[[CONTINUE_DELEGATE: ' + delegateTask + ' +' + inv.delaySeconds + 's | model=' + inv.requestedModel + ']]';
        evidence.reason_hash = crypto.sha256(delegateTask, 'hex').slice(0, 16);
        evidence.reason_length = delegateTask.length;
        evidence.delegate_mode = 'normal';
        const childTask = hop1Token + ' k6 proof R-CD-MODEL-TOKEN nonce ' + rowNonce + '. Reply exactly MODEL-TOKEN-HOP1 ' + rowNonce + ', then end your entire response with this exact terminal bracket on its own final line: ' + bracket + ' Do not call continue_delegate tool. Do not put any text after the closing brackets. Do not mutate files.';
        const agentInstruction = HARNESS_MARKER + ' Call sessions_spawn exactly once with runtime="subagent", mode="run", taskName="' + taskName + '", label="k6 R-CD-MODEL-TOKEN ' + rowNonce + '", lightContext=' + (inv.lightContext ? 'true' : 'false') + ', context="isolated", cleanup="delete", and task=' + JSON.stringify(childTask) + '. After the sessions_spawn tool result is accepted, reply exactly MODEL-TOKEN-PARENT-SPAWNED ' + rowNonce + '. This is a proof run.';
        evidence.subagent_spawn_requested = true;
        spawnTracker = createToolReceiptTracker({ sessionKey, toolName: 'sessions_spawn', argField: 'task', needle: hop1Token });
        tracker.send(socket, 'sessions.send', { key: sessionKey, message: agentInstruction, idempotencyKey: inv.idempotencyKeyPrefix + '-DISPATCH-' + rowNonce });
      }, 500);
      for (const delayMs of [15000, 30000, 60000, 90000]) socket.setTimeout(() => observer.poll(), k6TimeoutMs(delayMs));
      socket.setTimeout(() => socket.close(), 180000);
    }
    function afterHello(socket) {
      if (createDisposableSession) {
        socket.setTimeout(() => {
          const disposableKey = ('r-cd-model-token-' + rowNonce).toLowerCase().replace(/[^a-z0-9-]/g, '-');
          tracker.send(socket, 'sessions.create', { key: disposableKey, label: 'k6 R-CD-MODEL-TOKEN ' + rowNonce });
        }, 250);
      } else socket.setTimeout(() => startProofFlow(socket), 500);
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
          console.error('✗ R-CD-MODEL-TOKEN preflight refused before dispatch: ' + gate.result.reason);
          socket.close();
          return;
        }
        if (preflight === 'ready') afterHello(socket);
        const observed = observer.claim(msg);
        const classified = tracker.classify(msg);
        evidence.redacted_events.push({ ts: Date.now(), kind: classified.kind, method: classified.method || null, event: classified.event || null, ok: classified.ok !== undefined ? classified.ok : null, data: classified.payload ? redactEvent(classified.payload) : null });
        if (classified.kind === 'response' && classified.method === 'sessions.create') {
          if (classified.ok && classified.payload) { sessionKey = classified.payload.key || sessionKey; evidence.sessionKey = sessionKey; evidence.session_created = true; evidence.created_session_key = sessionKey; console.log('✓ disposable session created: ' + sessionKey); startProofFlow(socket); }
          else { console.error('✗ sessions.create rejected: ' + JSON.stringify(classified.error)); failures.add(1); socket.close(); }
        }
        if (classified.kind === 'response' && classified.method === 'sessions.send') {
          if (classified.ok) { evidence.prompt_injected = true; evidence.dispatch_accepted_at_ms = Date.now(); if (classified.payload?.traceId) evidence.trace_id = classified.payload.traceId; console.log('✓ sessions.send accepted — parent agent turn triggered'); }
          else { console.error('✗ sessions.send rejected: ' + JSON.stringify(classified.error)); failures.add(1); }
        }
        if (observed) {
          const history = observer.handle(observed, classified);
          if (observed.purpose === 'served-child') {
            if (history) onServedHistory(history);
            else { served.inFlight = false; if (!observer.state.refusal) requestServed(2000); }
          }
          if (observed.purpose === 'hop1') {
            if (Array.isArray(history)) onHop1History(history);
            else { hop1ReadInFlight = false; requestHop1History(3000); }
          }
          observeDelegateLineage(socket);
          if (evidence.hop1_turn_bound && !evidence.hop1_post_end_read) requestHop1History(500);
        }
        if (classified.kind === 'response' && classified.method === 'sessions.messages.subscribe' && msg.id === hop1SubscribeId) {
          hop1Subscribed = classified.ok === true;
        }
        if (classified.kind === 'event' && classified.event === 'session.message' && evidence.hop1_child_session_key &&
            eventSessionKey(classified.data) === evidence.hop1_child_session_key && typedContinueDelegate([classified.data?.message])) {
          evidence.hop1_typed_continue_delegate = true;
          updateBracketForm();
        }
        if (classified.kind === 'response' && classified.method === 'sessions.describe') {
          childMetadataRequestInFlight = false;
          const child = classified.payload?.session || null;
          if (child && (!child.key || child.key === evidence.child_session_key)) {
            evidence.child_session_metadata_observed = true;
            evidence.child_selected_model_byte = modelFromSessionMetadata(child);
            evidence.child_selected_model_source = 'gateway sessions.describe persisted model selection (delegate child; not a served receipt)';
            evidence.child_active_fallback = activeFallbackFromSessionMetadata(child);
            evidence.child_session_metadata = { key: child.key || null, provider: child.modelProvider || child.provider || null, model: child.model || null, modelSelectionLocked: child.modelSelectionLocked === true };
            console.log('✓ delegate child session metadata observed');
          } else if (!classified.ok) {
            evidence.model_classification_reason = 'gateway sessions.describe unavailable while resolving delegate child metadata';
          } else requestChildMetadata(socket, 250);
        }
        if (classified.kind === 'event') {
          const eventData = classified.data || {}; const eventStr = JSON.stringify(eventData);
          if (eventData.traceId) evidence.trace_id = eventData.traceId;
          if (eventData.childSessionKey && eventStr.includes(hop1Token)) noteEventCandidate(evidence.event_hop1_candidates, eventData.childSessionKey);
          noteEventCandidate(evidence.event_child_candidates, childSessionKeyForTokenOnly(eventData, delegateToken, hop1Token));
          observeDelegateLineage(socket);
          if (spawnTracker) {
            const receipt = spawnTracker.observe(classified.event || '', eventData);
            if (receipt) {
              evidence.spawn_receipt_status = receipt.status;
              if (!receipt.isError && receipt.status === 'accepted') evidence.subagent_spawn_accepted = true;
            }
          }
          if (eventStr.includes(rowNonce)) {
            if (eventStr.includes(HARNESS_MARKER)) console.log('ℹ Ignoring harness prompt echo event');
            else if (evidence.prompt_injected && evidence.dispatch_accepted_at_ms && (Date.now() - evidence.dispatch_accepted_at_ms) >= POST_DISPATCH_EVIDENCE_GATE_MS) {
              // Diagnostics only: the parent's own call carries all of these.
              if (eventStr.includes('MODEL-TOKEN-PARENT-SPAWNED') || eventStr.includes('sessions_spawn')) evidence.spawn_text_seen = true;
              if (eventStr.includes('MODEL-TOKEN-HOP1 ' + rowNonce) || eventStr.includes('[[CONTINUE_DELEGATE:')) evidence.bracket_text_seen = true;
              if (eventStr.includes('model=' + evidence.requested_model_byte)) evidence.model_modifier_text_seen = true;
              const done = eventStr.match(new RegExp('MODEL-TOKEN-DELEGATE-DONE\\s+' + escapeRegex(rowNonce) + '\\s+MODEL\\s+([A-Za-z0-9_.\\/-]+)'));
              if (done) {
                evidence.return_payload = true;
                evidence.child_self_reported_model = normalizeModel(done[1]);
                requestServed(500);
                console.log('✓ MODEL-TOKEN-DELEGATE-DONE return sentinel observed (self-report is auxiliary, not used for equality)');
              }
            }
          }
        }
        if (evidence.return_payload && evidence.child_session_key && !served.done) requestServed(500);
        if (evidence.prompt_injected && evidence.subagent_spawn_accepted && evidence.bracket_token_observed && evidence.return_payload && evidence.child_session_metadata_observed && served.done) { console.log('All required R-CD-MODEL-TOKEN evidence gathered, closing early'); socket.close(); }
      } catch (e) { console.warn('parse error: ' + e); }
    });
    socket.on('error', (e) => { console.error('ws error: ' + (e && e.error ? e.error() : e)); failures.add(1); });
  });
  evidence.ended = new Date().toISOString(); evidence.duration_ms = Date.now() - started; duration.add(evidence.duration_ms);
  const delegateModel = evidence.child_served_model_byte || evidence.child_selected_model_byte;
  evidence.bracket_model_modifier_observed = Boolean(delegateModel && evidence.requested_model_byte &&
    normalizeModel(delegateModel) === normalizeModel(evidence.requested_model_byte));
  const complete = (!createDisposableSession || evidence.session_created) && evidence.prompt_injected && evidence.subagent_spawn_requested && evidence.subagent_spawn_accepted && evidence.bracket_token_observed && evidence.bracket_model_modifier_observed && evidence.child_session_observed && evidence.return_payload;
  evidence.preflight = gate.result;
  Object.assign(evidence, observer.summary());
  const identity = classifyModelIdentity({
    baseline: evidence.requested_model_byte,
    selected: evidence.child_selected_model_byte,
    served: evidence.child_served_model_byte,
    servedConflict: evidence.child_served_receipt?.conflict === true,
    activeFallback: evidence.child_active_fallback,
    complete,
  });
  // A served/selection mismatch on a bound child is authoritative; an unrelated
  // later observer error does not erase it (it is recorded as observer_reason).
  const finalVerdict = failClosedVerdict(identity.verdict, { gate, observer, keepProvenFail: true });
  if (evidence.child_identity_conflict) {
    // A conflicting child identity means no FAIL or PASS is about a proven child.
    finalVerdict.verdict = 'PARTIAL-candidate';
    finalVerdict.reason = finalVerdict.reason || `child identity conflict: ${evidence.child_identity_reason || 'observer and event path disagree'}`;
  }
  evidence.observer_reason = finalVerdict.observerReason || null;
  evidence.model_matches = identity.modelMatches;
  evidence.selection_matches = identity.selectionMatches;
  evidence.model_classification_reason = finalVerdict.reason || identity.reason || evidence.model_classification_reason;
  evidence.verdict_reason = finalVerdict.reason;
  finalEvidence = { ...evidence, verdict: finalVerdict.verdict };
  check(res, { 'websocket connected': (r) => r && r.status === 101 });
  check(null, { 'prompt injected': () => evidence.prompt_injected, 'subagent spawn requested': () => evidence.subagent_spawn_requested, 'subagent spawn accepted': () => evidence.subagent_spawn_accepted, 'bracket token observed': () => evidence.bracket_token_observed, 'bracket model modifier observed': () => evidence.bracket_model_modifier_observed, 'delegate return observed': () => evidence.return_payload, 'delegate-child selected model recorded': () => !!evidence.child_selected_model_byte, 'delegate-child served model (run-window bound)': () => !!evidence.child_served_model_byte, 'requested model served': () => evidence.model_matches });
  if (finalVerdict.verdict !== 'PASS-candidate') failures.add(1);
  console.log('\n--- R-CD-MODEL-TOKEN EVIDENCE SUMMARY ---'); console.log(JSON.stringify(evidence, null, 2)); console.log('--- END EVIDENCE ---'); console.log('\n[R-CD-MODEL-TOKEN] VERDICT: ' + finalVerdict.verdict);
}

export function handleSummary(data) {
  const timestamp = new Date().toISOString();
  const summary = { row: 'R-CD-MODEL-TOKEN', sha: __ENV.OPENCLAW_CANDIDATE_SHA || 'unset', seat: __ENV.OPENCLAW_SEAT_NAME || 'cael-dgx', timestamp, verdict: finalEvidence?.verdict || 'PARTIAL-candidate', requestedModel: finalEvidence?.requested_model_byte || null, servedModel: finalEvidence?.child_served_model_byte || null, selectedModel: finalEvidence?.child_selected_model_byte || null, selectedModelSource: finalEvidence?.child_selected_model_source || null, dispatchRefused: finalEvidence?.dispatch_refused || null, auxiliarySelfReport: finalEvidence?.child_self_reported_model || null, classificationReason: finalEvidence?.model_classification_reason || null, metrics: { duration_ms: data.metrics.r_cd_model_token_duration?.values || null, failures: data.metrics.proof_failures?.values?.count || 0 } };
  return { stdout: '\n[R-CD-MODEL-TOKEN] Summary: ' + summary.verdict + ' | SHA: ' + summary.sha + ' | Seat: ' + summary.seat + '\n', 'r-cd-model-token-summary.json': JSON.stringify(summary, null, 2) };
}
