import { directChildSessionKeyForRow } from './row-child-correlation.mjs';
import { heartbeatAckFromHistory, messageRunId, runExclusion } from './wake-turn-receipt.mjs';

export const R_CD_4_OBSERVATION_WINDOW_MS = 90_000;
export const R_CD_4_DURATION_THRESHOLD_MS = 110_000;

const HARNESS_MARKER = '[k6-proof-harness]';
const R_CD_4_TASK_TOKEN_SUFFIX_CHARS = 16;

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function directSessionKey(eventData) {
  if (!eventData || typeof eventData !== 'object' || Array.isArray(eventData)) return null;
  const candidates = [eventData.sessionKey, eventData.session]
    .filter((value) => typeof value === 'string' && value.length > 0);
  const unique = [...new Set(candidates)];
  return unique.length === 1 ? unique[0] : null;
}

function directMessageRole(eventData) {
  const message = eventData?.message;
  if (!message || typeof message !== 'object' || Array.isArray(message)) return null;
  return typeof message.role === 'string' ? message.role : null;
}

function directMessageText(eventData) {
  const message = eventData?.message;
  if (!message || typeof message !== 'object' || Array.isArray(message)) return null;
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return null;
  const textParts = message.content
    .filter((part) => (
      part
      && typeof part === 'object'
      && !Array.isArray(part)
      && part.type === 'text'
      && typeof part.text === 'string'
    ))
    .map((part) => part.text);
  return textParts.length > 0 ? textParts.join('\n') : null;
}

function hasExactSentinel(eventData, marker, nonce) {
  const messageText = directMessageText(eventData);
  if (!messageText || messageText.includes(HARNESS_MARKER)) return false;
  const pattern = new RegExp(
    `(?:^|[^A-Za-z0-9_-])${escapeRegex(marker)}\\s+${escapeRegex(nonce)}(?=$|[^A-Za-z0-9_-])`,
  );
  return pattern.test(messageText);
}

/**
 * Identify the target/parent session event that proves the recipient consumed
 * the prompt-only continuation return and acted in the named session.
 *
 * This deliberately accepts only the structured top-level event session. A
 * session key or nonce appearing in nested prompt text must not route the
 * receipt. Child identity is bound separately after a nonce-correlated spawn
 * event is observed.
 */
export function rCd4ReturnCandidate({ eventName, eventData, expectedSessionKey, nonce, excludeRunIds = null }) {
  if (eventName !== 'session.message') return null;
  if (!expectedSessionKey || !nonce) return null;
  const sessionKey = directSessionKey(eventData);
  if (sessionKey !== expectedSessionKey) return null;
  if (directMessageRole(eventData) !== 'assistant') return null;
  if (!hasExactSentinel(eventData, 'TARGET-ACK', nonce)) return null;
  // openclaw-bootstrap#1727: the priming run can restate its own prompt, which
  // names the ack. When runs are excluded, only a stamped later run counts, and
  // an unstamped priming run (a missing run id in the list) binds nothing (review F5).
  if (Array.isArray(excludeRunIds)) {
    const excluded = runExclusion(excludeRunIds);
    const runId = messageRunId(eventData.message, eventData);
    if (!excluded || !runId || excluded.has(runId)) return null;
  }
  return {
    eventName,
    sessionKey,
    nonce,
    marker: `TARGET-ACK ${nonce}`,
    role: 'assistant',
  };
}

export function rCd4TargetReadyCandidate({ eventName, eventData, targetSessionKey, nonce }) {
  if (eventName !== 'session.message') return null;
  if (!targetSessionKey || !nonce) return null;
  if (directSessionKey(eventData) !== targetSessionKey) return null;
  if (directMessageRole(eventData) !== 'assistant') return null;
  if (!hasExactSentinel(eventData, 'TARGET-READY', nonce)) return null;
  return {
    eventName,
    sessionKey: targetSessionKey,
    nonce,
    marker: `TARGET-READY ${nonce}`,
    role: 'assistant',
  };
}

export function rCd4TaskIdentityToken(nonce) {
  if (typeof nonce !== 'string' || nonce.length === 0) return null;
  return `RCD4:${nonce.slice(-R_CD_4_TASK_TOKEN_SUFFIX_CHARS)}`;
}

export function rCd4TaskPrompt(template, nonce) {
  if (typeof template !== 'string' || typeof nonce !== 'string' || nonce.length === 0) {
    return null;
  }
  return template
    .replaceAll('{{nonceSuffix16}}', nonce.slice(-R_CD_4_TASK_TOKEN_SUFFIX_CHARS))
    .replaceAll('{{nonce}}', nonce);
}

export function rCd4ChildAuthority(candidates) {
  const observedChildSessionKeys = [...new Set(
    candidates.filter((value) => typeof value === 'string' && value.length > 0),
  )];
  return {
    observedChildSessionKeys,
    childSessionKey: observedChildSessionKeys.length === 1 ? observedChildSessionKeys[0] : null,
    ambiguous: observedChildSessionKeys.length > 1,
  };
}

/**
 * Inspect return authority for every post-dispatch session.message.
 *
 * `wakeGateMs` is intentionally diagnostic-only: it tells the caller whether
 * a generic message arrived after the expected wake delay, but it never gates
 * nonce-bound target or parent authority. A legitimate continuation return can
 * arrive before the generic wake timer, especially when delaySeconds is below
 * the default observation gate.
 */
export function rCd4SessionMessageObservation({
  eventName,
  eventData,
  targetSessionKey,
  parentSessionKey,
  nonce,
  elapsedMs,
  wakeGateMs,
  excludeTargetRunIds = null,
}) {
  const elapsed = Number.isFinite(elapsedMs) ? elapsedMs : 0;
  const gate = Number.isFinite(wakeGateMs) ? wakeGateMs : 0;
  return {
    targetCandidate: rCd4ReturnCandidate({
      eventName,
      eventData,
      expectedSessionKey: targetSessionKey,
      nonce,
      excludeRunIds: excludeTargetRunIds,
    }),
    parentCandidate: rCd4ReturnCandidate({
      eventName,
      eventData,
      expectedSessionKey: parentSessionKey,
      nonce,
    }),
    genericWakeObserved: elapsed >= gate,
  };
}

/**
 * Index and run of the target's priming reply (assistant TARGET-READY <nonce>)
 * in a transcript page, or index -1. The woken turn must come after it and in
 * another run: the return delivery row itself is hidden from readers
 * (#567; chat-display-projection.history.ts:329-334, 366).
 */
export function rCd4PrimingAnchor(messages, { targetSessionKey, nonce }) {
  const list = Array.isArray(messages) ? messages : [];
  let anchor = { index: -1, runId: null };
  list.forEach((message, index) => {
    if (rCd4TargetReadyCandidate({
      eventName: 'session.message',
      eventData: { sessionKey: targetSessionKey, message },
      targetSessionKey,
      nonce,
    })) {
      anchor = { index, runId: messageRunId(message) };
    }
  });
  return anchor;
}

/**
 * Heartbeat-path acknowledgement (#567). A continuation return wakes the
 * recipient as a heartbeat turn, answered through heartbeat_respond. For the
 * target it counts only after the priming reply and outside the priming run;
 * in the parent ANY nonce-bound heartbeat ack is a parent landing (the
 * negative control stays at least as strict as before).
 */
export function rCd4HeartbeatHistoryObservation({ messages, sessionKey, targetSessionKey, parentSessionKey, nonce }) {
  if (sessionKey === targetSessionKey) {
    const anchor = rCd4PrimingAnchor(messages, { targetSessionKey, nonce });
    if (anchor.index < 0) return { targetCandidate: null, parentCandidate: null };
    return {
      targetCandidate: heartbeatAckFromHistory(messages, {
        sessionKey, marker: 'TARGET-ACK', nonce, afterIndex: anchor.index, excludeRunIds: [anchor.runId],
      }),
      parentCandidate: null,
    };
  }
  if (sessionKey === parentSessionKey) {
    return {
      targetCandidate: null,
      parentCandidate: heartbeatAckFromHistory(messages, { sessionKey, marker: 'TARGET-ACK', nonce }),
    };
  }
  return { targetCandidate: null, parentCandidate: null };
}

export function rCd4HistoryObservation({
  messages,
  sessionKey,
  targetSessionKey,
  parentSessionKey,
  nonce,
  elapsedMs,
  wakeGateMs,
}) {
  const result = {
    targetCandidate: null,
    parentCandidate: null,
    genericWakeObserved: false,
  };
  const heartbeat = rCd4HeartbeatHistoryObservation({ messages, sessionKey, targetSessionKey, parentSessionKey, nonce });
  result.targetCandidate = heartbeat.targetCandidate;
  result.parentCandidate = heartbeat.parentCandidate;
  // In the target, an assistant-text ack counts only after the priming reply and
  // outside the priming run, the same window the heartbeat path uses (#1727).
  const list = Array.isArray(messages) ? messages : [];
  const anchor = sessionKey === targetSessionKey ? rCd4PrimingAnchor(list, { targetSessionKey, nonce }) : null;
  list.forEach((message, index) => {
    if (anchor && index <= anchor.index) return;
    const observation = rCd4SessionMessageObservation({
      eventName: 'session.message',
      eventData: { sessionKey, message },
      targetSessionKey,
      parentSessionKey,
      nonce,
      elapsedMs,
      wakeGateMs,
      excludeTargetRunIds: anchor ? [anchor.runId] : null,
    });
    if (!anchor || anchor.index >= 0) result.targetCandidate ??= observation.targetCandidate;
    result.parentCandidate ??= observation.parentCandidate;
    result.genericWakeObserved ||= observation.genericWakeObserved;
  });
  return result;
}

/**
 * Legacy record-shaped binding: one structured record binds its real
 * childSessionKey to this row nonce. The scenario no longer polls the task
 * ledger (tasks.list was removed upstream, #562); it binds through
 * child-observer.mjs and maps 'completed' to the child row status 'done'.
 */
export function rCd4TaskObservation(task, nonce) {
  const taskIdentityToken = rCd4TaskIdentityToken(nonce);
  const childSessionKey = directChildSessionKeyForRow(
    task,
    nonce,
    taskIdentityToken ? [taskIdentityToken] : [],
  );
  if (!childSessionKey) {
    return {
      childSessionKey: null,
      completed: false,
      traceId: null,
    };
  }
  return {
    childSessionKey,
    completed: task?.state === 'completed' || task?.status === 'completed',
    traceId: typeof task?.traceId === 'string' && task.traceId.length > 0
      ? task.traceId
      : null,
  };
}

/**
 * A target receipt still needs the remaining observation window to prove that
 * no matching parent receipt arrives later. A parent receipt is already a
 * terminal target-only failure and may close early.
 */
export function rCd4ShouldScheduleEarlyClose({ parentReturnReceipt }) {
  return parentReturnReceipt !== null && parentReturnReceipt !== undefined;
}

/** Finalize only after the row has independently observed its spawned child. */
export function rCd4ReturnReceipt(candidate, childSessionKey) {
  if (!candidate || typeof childSessionKey !== 'string' || childSessionKey.length === 0) {
    return null;
  }
  return { ...candidate, childSessionKey };
}

export const R_CD_4_NO_DELEGATE_RECEIPT = 'no scheduled continue_delegate receipt';

/**
 * The delegate-scheduled receipt (docs: R-CD-4 row runbook). A sessions.send
 * answer only proves the parent's turn started; it says nothing about
 * continue_delegate. The receipt is the parent's own continue_delegate call
 * whose task carries the row nonce, paired by toolCallId with its toolResult
 * (lib/sentinel-binding.mjs createToolReceiptTracker / toolReceiptsFromHistory,
 * the same binding R-CD-1 uses), reporting status "scheduled", not an error,
 * and naming this row's target in targetSessionKey.
 *
 * receipts: what those helpers returned ({ toolCallId, status, isError, args, runId }).
 * Returns { scheduled, receipt, reason }; reason is null only when scheduled.
 */
export function rCd4DelegateScheduledReceipt(receipts, { targetSessionKey }) {
  const list = Array.isArray(receipts) ? receipts.filter((r) => r && typeof r === 'object') : [];
  const scheduled = list.filter((r) => r.isError !== true && r.status === 'scheduled');
  const bound = scheduled.find((r) => typeof targetSessionKey === 'string' && targetSessionKey.length > 0 &&
    r.args?.targetSessionKey === targetSessionKey);
  if (bound) {
    return {
      scheduled: true,
      receipt: { toolCallId: bound.toolCallId, status: bound.status, runId: bound.runId || null, targetBound: true },
      reason: null,
    };
  }
  let detail;
  if (list.length === 0) detail = 'no nonce-bound continue_delegate toolResult in the parent session';
  else if (scheduled.length > 0) detail = 'continue_delegate was scheduled without this row\'s targetSessionKey';
  else {
    const last = list[list.length - 1];
    detail = last.isError === true
      ? 'the nonce-bound continue_delegate toolResult is an error'
      : `the nonce-bound continue_delegate toolResult reports status ${last.status === null || last.status === undefined ? 'none' : JSON.stringify(last.status)}`;
  }
  return { scheduled: false, receipt: null, reason: `${R_CD_4_NO_DELEGATE_RECEIPT}: ${detail}` };
}
