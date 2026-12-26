import { callTargetById, isToolSearchDispatcherName, toolCallTarget, unwrapToolResult } from './tool-call-identity.mjs';
import { hasExactSentinelText } from './wake-turn-receipt.mjs';
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function effectiveToolNames(payload) {
  const names = [];
  for (const group of Array.isArray(payload?.groups) ? payload.groups : []) {
    for (const tool of Array.isArray(group?.tools) ? group.tools : []) {
      const name = typeof tool === 'string' ? tool : tool?.id || tool?.name;
      if (typeof name === 'string' && name) names.push(name);
    }
  }
  return [...new Set(names)];
}

export function hasEffectiveTool(payload, expectedName) {
  return effectiveToolNames(payload).includes(expectedName);
}

export function requestCompactionToolCallIdForNonce(messages, rowNonce) {
  if (typeof rowNonce !== 'string' || !rowNonce) return null;
  const matchingCallIds = new Set();
  let unidentifiedMatch = false;
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      // By name or through Tool Search's dispatch_action (#1727 review F1/N1).
      const target = toolCallTarget(part);
      if (!target || target.name !== 'request_compaction') continue;
      const reason = target.args.reason;
      if (typeof reason === 'string' && reason.includes(rowNonce)) {
        if (typeof part.id === 'string' && part.id) matchingCallIds.add(part.id);
        else unidentifiedMatch = true;
      }
    }
  }
  if (unidentifiedMatch || matchingCallIds.size !== 1) return null;
  return [...matchingCallIds][0];
}

/**
 * Classify one sessions.messages session.message event for an authoritative
 * request_compaction tool-result receipt. Assistant prose is intentionally not
 * accepted here: only a role=toolResult row of request_compaction can pass.
 * That is a row named request_compaction, or a Tool Search dispatcher row
 * (named dispatch_action) whose { tool, result } envelope names the OpenClaw
 * request_compaction, or, given the bound call's `toolCallId`, the dispatcher's
 * row for exactly that call, read through the same envelope (#129388 H1), or on
 * `call`, that call's target, when the row carries no envelope. The
 * receipt is the tool's own answer, never the dispatcher's envelope.
 */
export function classifyRequestCompactionReceipt(eventPayload, { toolCallId = null, call = null } = {}) {
  const message = eventPayload?.message || eventPayload?.payload?.message || eventPayload;
  if (!isRecord(message) || message.role !== 'toolResult') return { kind: 'unrelated' };
  const read = unwrapToolResult(message, 'request_compaction', toolCallId && message.toolCallId === toolCallId ? call : null);
  const dispatcherRow = isToolSearchDispatcherName(message.toolName);
  const boundDispatcherRow = dispatcherRow && Boolean(toolCallId) && message.toolCallId === toolCallId;
  const namedDispatcherRow = dispatcherRow && read.payload !== null;
  if (message.toolName !== 'request_compaction' && !boundDispatcherRow && !namedDispatcherRow) return { kind: 'unrelated' };

  const receipt = read.payload;
  if (!receipt) {
    return {
      kind: 'invalid',
      error: `request_compaction tool result did not contain a structured receipt (${read.reason})`,
      toolCallId: message.toolCallId || null,
    };
  }

  if (receipt.status === 'rejected' && receipt.guard === 'context_threshold') {
    return {
      kind: 'threshold_rejected',
      receipt,
      toolCallId: message.toolCallId || null,
    };
  }

  return {
    kind: 'non_threshold_result',
    receipt,
    toolCallId: message.toolCallId || null,
  };
}

export function findRequestCompactionReceipt(messages, { rowNonce, toolCallId } = {}) {
  const items = Array.isArray(messages) ? messages : [];
  const expectedToolCallId = toolCallId || requestCompactionToolCallIdForNonce(items, rowNonce);
  if (!expectedToolCallId) return { kind: 'missing' };

  const call = callTargetById(items, expectedToolCallId);
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const result = classifyRequestCompactionReceipt(items[index], { toolCallId: expectedToolCallId, call });
    if (result.kind === 'unrelated' || result.toolCallId !== expectedToolCallId) continue;
    return { ...result, nonceBound: true };
  }
  return { kind: 'missing' };
}

// ---------------------------------------------------------------------------
// R-RC-2 measured-wake shape (#562 review, figs).
//
// At openclaw cut 41b8d69b90 request_compaction measures usage from the
// session entry's fresh totalTokens, which is written at turn end
// (src/agents/command/session-store.ts:168-182 via post-run.ts:266). A
// delegated child runs through the gateway `agent` path, whose attempt reads a
// session snapshot taken at attempt start
// (src/agents/command/attempt-execution.continuation.ts:82-88), so on the
// child's FIRST turn usage is null and the tool returns the "unknown" branch:
// { status: "rejected", guard: "context_threshold", reason } with no
// contextUsage / threshold (src/agents/tools/request-compaction-tool.ts:211-217).
// Only a later turn can carry a measured { contextUsage: N, threshold: 70 }
// (request-compaction-tool.ts:219-229; MIN_CONTEXT_THRESHOLD = 0.7 at :26).
// The accepted branch reports status "compaction_requested" (:338-348).
//
// chat.history keeps the toolResult content text (the pretty-printed JSON,
// tool-results.ts:10-11) but drops `details` (chat-display-projection
// sanitize.ts:441-460), so the receipt is parsed from content text.
// ---------------------------------------------------------------------------

// Exact status strings at openclaw 41b8d69b90 request-compaction-tool.ts:
// rejections return status "rejected" (:211-229, also rate_limit :236-247);
// acceptance returns status "compaction_requested" (:338-348). There is no
// "accepted" status, so it is not accepted here (#563 review item 1).
export const RC2_REJECTED_STATUS = 'rejected';
export const RC2_ACCEPTED_STATUS = 'compaction_requested';
export const RC2_ACCEPTED_STATUSES = Object.freeze([RC2_ACCEPTED_STATUS]);

function toolCallsFor(messages, toolName) {
  const calls = [];
  (Array.isArray(messages) ? messages : []).forEach((message, index) => {
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) return;
    for (const part of message.content) {
      const target = toolCallTarget(part);
      if (!target || target.name !== toolName) continue;
      calls.push({ index, id: typeof part.id === 'string' ? part.id : null, args: target.args });
    }
  });
  return calls;
}

/**
 * The child's turn-1 yield: exactly one continue_work tool call whose reason
 * carries the row nonce. Returns { index, toolCallId } or null.
 */
export function continueWorkYieldForNonce(messages, rowNonce) {
  if (typeof rowNonce !== 'string' || !rowNonce) return null;
  const calls = toolCallsFor(messages, 'continue_work')
    .filter((call) => typeof call.args.reason === 'string' && call.args.reason.includes(rowNonce));
  if (calls.length !== 1) return null;
  return { index: calls[0].index, toolCallId: calls[0].id };
}

function plainText(message) {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((part) => part && part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text).join('\n');
}

/**
 * The continue_work wake turn: a user-role message after the yield whose text
 * is the gateway's wake prompt ("[continuation:wake] ... Prior reason:
 * \"<reason>\"", openclaw 41b8d69b90 work-dispatch-execution.ts:197-215, sent
 * as the turn Body at :365-372) and carries the row nonce through the quoted
 * reason. Returns its index, or -1.
 */
export function wakeTurnIndexAfter(messages, afterIndex, rowNonce) {
  const items = Array.isArray(messages) ? messages : [];
  for (let i = afterIndex + 1; i < items.length; i += 1) {
    const m = items[i];
    if (String(m?.role || '').toLowerCase() !== 'user') continue;
    const text = plainText(m);
    if (text.startsWith('[continuation:wake]') && text.includes(rowNonce)) return i;
  }
  return -1;
}

/**
 * Classify the R-RC-2 child receipt for both turns.
 * kinds: missing | invalid | context_unknown | threshold_rejected_measured |
 *        accepted | other
 * yieldBound: the nonce-bound continue_work call, then a nonce-bound wake turn
 * (#563 review item 6: a real turn boundary, not just call order), then the
 * nonce-bound request_compaction call, all in the same child transcript (the
 * wake runs on the child session, work-dispatch-execution.ts:540-545).
 * contextUsage and threshold must both be numbers to count as measured; one
 * without the other is invalid, not unknown.
 */
export function measuredRequestCompactionOutcome(messages, { rowNonce } = {}) {
  const items = Array.isArray(messages) ? messages : [];
  const toolCallId = requestCompactionToolCallIdForNonce(items, rowNonce);
  const callIndex = toolCallId
    ? toolCallsFor(items, 'request_compaction').find((call) => call.id === toolCallId)?.index ?? -1
    : -1;
  const yieldCall = continueWorkYieldForNonce(items, rowNonce);
  const wakeIndex = yieldCall ? wakeTurnIndexAfter(items, yieldCall.index, rowNonce) : -1;
  const wakeTurnBound = Boolean(yieldCall && wakeIndex > yieldCall.index && callIndex > wakeIndex);
  const yieldBound = wakeTurnBound;
  const found = findRequestCompactionReceipt(items, { rowNonce });
  const base = {
    yieldBound,
    yieldCallObserved: Boolean(yieldCall),
    wakeTurnBound,
    toolCallId: toolCallId || null,
    receipt: found.receipt || null,
    nonceBound: found.nonceBound === true,
  };
  if (found.kind === 'missing') return { ...base, kind: 'missing', measured: false };
  if (found.kind === 'invalid') return { ...base, kind: 'invalid', measured: false };
  const receipt = found.receipt || {};
  const hasUsage = typeof receipt.contextUsage === 'number' && Number.isFinite(receipt.contextUsage);
  const hasThreshold = typeof receipt.threshold === 'number' && Number.isFinite(receipt.threshold);
  const measured = hasUsage && hasThreshold;
  const partialFields = 'contextUsage' in receipt || 'threshold' in receipt;
  if (receipt.status === 'rejected' && receipt.guard === 'context_threshold') {
    // The unknown branch carries neither field (request-compaction-tool.ts:211-217).
    if (!measured && partialFields) return { ...base, kind: 'invalid', measured: false };
    if (!measured) return { ...base, kind: 'context_unknown', measured: false };
    return receipt.contextUsage < receipt.threshold
      ? { ...base, kind: 'threshold_rejected_measured', measured: true }
      : { ...base, kind: 'invalid', measured: true };
  }
  if (RC2_ACCEPTED_STATUSES.includes(receipt.status)) return { ...base, kind: 'accepted', measured };
  return { ...base, kind: 'other', measured };
}

/**
 * The child's own report sentinel, read from the CHILD's transcript.
 *
 * The parent cannot observe it: at openclaw 41b8d69b90 the delivered-return row
 * is hidden from the parent's chat.history and session.message projections
 * (chat-display-projection.history.ts:329-334), so the parent-subscription path
 * never sees the child's reply. The re-run on emeric (2026-10-05) had the
 * measured receipt (context_usage 5 vs threshold 70) and still ended PARTIAL on
 * delegate_child_report_observed:false.
 *
 * Bound: an assistant message AFTER the nonce-bound request_compaction
 * toolResult and before the next user message (the same wake turn), whose
 * plain text carries the exact sentinel for this row's nonce. A sentinel in the
 * spawn task, before the toolResult, or in a later turn does not count.
 * Returns { kind: 'threshold' | 'accepted' | null, usage, threshold, index }.
 */
/** End offset of the first word-bounded `<marker> <nonce>` in text, or -1. */
function exactSentinelEnd(text, marker, nonce) {
  if (!hasExactSentinelText(text, marker, nonce)) return -1;
  const sentinel = `${marker} ${nonce}`;
  for (let at = text.indexOf(sentinel); at >= 0; at = text.indexOf(sentinel, at + 1)) {
    const end = at + sentinel.length;
    const before = at === 0 ? '' : text[at - 1];
    const after = end >= text.length ? '' : text[end];
    if (!/[A-Za-z0-9_-]/.test(before) && !/[A-Za-z0-9_-]/.test(after)) return end;
  }
  return -1;
}

export function childReportAfterReceipt(messages, { rowNonce } = {}) {
  const items = Array.isArray(messages) ? messages : [];
  const none = { kind: null, usage: null, threshold: null, index: -1 };
  if (typeof rowNonce !== 'string' || !rowNonce) return none;
  const toolCallId = requestCompactionToolCallIdForNonce(items, rowNonce);
  if (!toolCallId) return none;
  const call = callTargetById(items, toolCallId);
  let resultIndex = -1;
  for (let i = 0; i < items.length; i += 1) {
    const result = classifyRequestCompactionReceipt(items[i], { toolCallId, call });
    if (result.kind !== 'unrelated' && result.toolCallId === toolCallId) { resultIndex = i; break; }
  }
  if (resultIndex < 0) return none;
  // Word-bounded exact sentinels (#568's hasExactSentinelText): a longer nonce
  // with the same prefix (NONCE-x) never matches NONCE.
  for (let i = resultIndex + 1; i < items.length; i += 1) {
    const role = String(items[i]?.role || '').toLowerCase();
    if (role === 'user') break;
    if (role !== 'assistant') continue;
    const text = plainText(items[i]);
    const thresholdAt = exactSentinelEnd(text, 'REQUEST_COMPACTION_REJECTED_CONTEXT_THRESHOLD', rowNonce);
    if (thresholdAt >= 0) {
      const tail = text.slice(thresholdAt);
      const usage = tail.match(/CONTEXT[^0-9A-Za-z]+(\d+)/)?.[1];
      const threshold = tail.match(/THRESHOLD[^0-9A-Za-z]+(\d+)/)?.[1];
      return { kind: 'threshold', usage: usage ? Number(usage) : null, threshold: threshold ? Number(threshold) : null, index: i };
    }
    if (hasExactSentinelText(text, 'REQUEST_COMPACTION_ACCEPTED', rowNonce)) return { kind: 'accepted', usage: null, threshold: null, index: i };
  }
  return none;
}

/**
 * The child's post-compaction report, from the CHILD's own transcript
 * (openclaw-bootstrap#1727): after the nonce-bound request_compaction
 * toolResult answered compaction_requested, an assistant row whose text parts
 * carry the exact `REQUEST_COMPACTION_POST_COMPACTION <nonce>`, in a later
 * turn (after a user row) or in a run other than the one that made the call.
 * The parent stream used to set this flag from the parent's own
 * continue_delegate call, whose child task carries every R-RC-2 sentinel.
 * Returns { index } with -1 when unbound.
 */
export function childPostCompactionReport(messages, { rowNonce } = {}) {
  const items = Array.isArray(messages) ? messages : [];
  if (typeof rowNonce !== 'string' || !rowNonce) return { index: -1 };
  const toolCallId = requestCompactionToolCallIdForNonce(items, rowNonce);
  if (!toolCallId) return { index: -1 };
  const runOf = (m) => (typeof m?.__openclaw?.runId === 'string' && m.__openclaw.runId) || null;
  const call = callTargetById(items, toolCallId);
  let callRun = null;
  let resultIndex = -1;
  items.forEach((m, i) => {
    if (m?.role === 'assistant' && Array.isArray(m.content) && m.content.some((p) => p?.type === 'toolCall' && p.id === toolCallId)) callRun = runOf(m);
    const result = classifyRequestCompactionReceipt(m, { toolCallId, call });
    if (resultIndex < 0 && result.kind !== 'unrelated' && result.toolCallId === toolCallId &&
        RC2_ACCEPTED_STATUSES.includes(result.receipt?.status)) resultIndex = i;
  });
  if (resultIndex < 0) return { index: -1 };
  let laterTurn = false;
  for (let i = resultIndex + 1; i < items.length; i += 1) {
    const role = String(items[i]?.role || '').toLowerCase();
    if (role === 'user') { laterTurn = true; continue; }
    if (role !== 'assistant') continue;
    const run = runOf(items[i]);
    const otherRun = Boolean(run && callRun && run !== callRun);
    if ((laterTurn || otherRun) && hasExactSentinelText(plainText(items[i]), 'REQUEST_COMPACTION_POST_COMPACTION', rowNonce)) return { index: i };
  }
  return { index: -1 };
}

/**
 * The one R-RC-2 verdict, shared by the scenario and the manual
 * postprocessor (scripts/postprocess-k6-summary.mjs) so the two cannot drift
 * (#563 review item 1). Fail closed first: a preflight that did not pass, a
 * refused or incomplete observation, or a child-identity conflict is PARTIAL
 * with the reason named, never HONEST-LIMIT, PASS or FAIL.
 */
export function classifyRrc2Evidence(evidence) {
  const e = evidence || {};
  if (e.row !== undefined && e.row !== 'R-RC-2') {
    return { verdict: 'PARTIAL-candidate', reason: `not R-RC-2 evidence (${e.row})` };
  }
  if (!e.preflight || e.preflight.ok !== true) {
    return { verdict: 'PARTIAL-candidate', reason: `preflight did not pass: ${e.preflight?.reason || 'no preflight result'}` };
  }
  if (e.observation_refused) {
    const r = e.observation_refused;
    return { verdict: 'PARTIAL-candidate', reason: `observation refused: ${r.method} ${r.code || ''} ${r.message || ''}`.replace(/\s+/g, ' ').trim() };
  }
  if (e.observation_incomplete) {
    const r = e.observation_incomplete;
    return { verdict: 'PARTIAL-candidate', reason: `observation incomplete: ${r.method} ${r.code || ''} ${r.message || ''}`.replace(/\s+/g, ' ').trim() };
  }
  if (e.child_identity_conflict === true) {
    return { verdict: 'PARTIAL-candidate', reason: `child identity conflict: ${e.child_identity_reason || 'observer and event path disagree'}` };
  }
  const receiptBase = e.child_session_observed === true &&
    e.request_compaction_tool_result_observed === true &&
    e.request_compaction_receipt_role === 'toolResult' &&
    e.request_compaction_receipt_tool_name === 'request_compaction' &&
    e.request_compaction_invocation_bound === true &&
    e.child_yield_bound === true &&
    e.child_wake_turn_bound === true;
  const thresholdReceipt = receiptBase &&
    e.request_compaction_receipt_status === RC2_REJECTED_STATUS &&
    e.request_compaction_rejected_context_threshold === true &&
    e.request_compaction_context_measured === true &&
    e.guard === 'context_threshold';
  const acceptedReceipt = receiptBase &&
    e.request_compaction_receipt_status === RC2_ACCEPTED_STATUS &&
    e.request_compaction_accepted === true;
  const dispatched = e.parent_dispatch_accepted === true && e.delegate_requested === true;
  const verifiedThreshold = dispatched && thresholdReceipt &&
    e.delegate_child_report_observed === true && e.child_reported_context_threshold === true;
  const verifiedPostCompaction = dispatched && acceptedReceipt &&
    e.delegate_child_report_observed === true && e.post_compaction_path_observed === true;
  if (verifiedPostCompaction) return { verdict: 'PASS-candidate', reason: null, thresholdReceipt, acceptedReceipt };
  if (verifiedThreshold) return { verdict: 'HONEST-LIMIT-candidate', reason: null, thresholdReceipt, acceptedReceipt };
  const partialEvidence = thresholdReceipt || acceptedReceipt ||
    e.delegate_child_report_observed === true || e.child_reported_context_threshold === true ||
    e.request_compaction_accepted === true || e.request_compaction_accepted_reported === true ||
    e.post_compaction_path_observed === true || e.request_compaction_context_unknown === true;
  let reason = null;
  if (e.request_compaction_context_unknown === true) {
    reason = 'request_compaction answered context unknown (no measured contextUsage); HONEST-LIMIT needs a measured below-threshold receipt';
  } else if (e.request_compaction_tool_result_observed === true && e.child_wake_turn_bound !== true) {
    reason = 'request_compaction receipt is not preceded by the nonce-bound continue_work yield and its wake turn';
  }
  return { verdict: partialEvidence ? 'PARTIAL-candidate' : 'FAIL-candidate', reason, thresholdReceipt, acceptedReceipt };
}

/**
 * k6 invokes handleSummary in a separate JS isolate from the VU, where its
 * module-local evidence is normally null. A green metric cannot substitute
 * for the VU's nonce-bound compaction receipt and child return. If evidence
 * is available, require its VU verdict to agree with the shared classifier;
 * the VU's observation gates can only lower that verdict.
 */
export function summaryRrc2Verdict(evidence) {
  if (!evidence) return 'PARTIAL-candidate';
  const classified = classifyRrc2Evidence(evidence).verdict;
  return evidence.verdict === classified ? classified : 'PARTIAL-candidate';
}
