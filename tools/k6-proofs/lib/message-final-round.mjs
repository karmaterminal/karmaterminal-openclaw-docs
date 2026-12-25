// A continuation elected directly, in a turn answered only through the final
// `message` from inside a Code Mode script (docs#645).
//
// Two faults were found with these calls on a live seat, one behind the other:
//   - karmaterminal/openclaw#1687: the delivered `message` ended the turn while
//     its script was still running, the turn was recorded as failed, and the
//     elected wake was dropped;
//   - karmaterminal/openclaw#1690: the turn ended cleanly, and the elected wake
//     was dropped anyway, because the turn had no text and no error to match it
//     by. That one doesn't need the script to be interrupted.
// A round only counts when the transcript shows all of these; anything else is
// "not exercised", never a pass and never a fail:
//   - the continuation tool is a direct call (no parentToolCallId): the gateway
//     doesn't offer it inside scripts (`tools.continue_work is not a function`);
//   - `message` is a nested call of a script (toolCall.parentToolCallId, written
//     by the Codex harness at ccac823b
//     extensions/codex/src/app-server/event-projector-tool-transcript.ts:684-764
//     and kept by chat.history, chat-display-projection.sanitize.ts:173-245);
//   - `message` is sent after the continuation call and carries the round's
//     final sentinel, and it is not marked as progress (`final: false`);
//   - the message was DELIVERED as the turn's final reply. A call proves only an
//     attempt. A web session's delivered reply is saved by the product as its own
//     row, `openclawDeliveryMirror: { kind: "message-tool-source-reply", final,
//     toolCallId }` (src/infra/outbound/source-reply-mirror.ts:478-505,
//     src/config/sessions/transcript.ts:337-339); that row is what counts here;
//   - the continuation call's own result says "scheduled".
//
// The same holds for a wake answer or a return sent with `message`.
//
// Counting, not sighting: the seats' acceptance is exactly one wake and exactly
// one return, so a second one fails the round.
//
// k6 and Node compatible: no k6 or Node imports.

import { HARNESS_MARKER, assistantText, isContinuationWakeInput, isToolCallOf, mintedTokenFromHistory, rowRunId, textParts, toolResultPayload } from './sentinel-binding.mjs';
import { toolCallTarget } from './tool-call-identity.mjs';
import { hasExactSentinelText } from './wake-turn-receipt.mjs';

export const FINAL_MARKER = 'CWMF-FINAL';
export const WOKE_MARKER = 'CWMF-WOKE';
export const CHILD_MARKER = 'CWMF-CHILD';
export const RETURN_MARKER = 'CWMF-RETURN';

const KINDS = Object.freeze({
  work: { tool: 'continue_work', argField: 'reason' },
  delegate: { tool: 'continue_delegate', argField: 'task' },
});

function role(message) {
  return String(message?.role || '').toLowerCase();
}

function rows(messages) {
  return Array.isArray(messages) ? messages : [];
}

/** Tool calls of one assistant row, in order: [{ part, id, parent, name, args }]. */
function calls(message) {
  if (role(message) !== 'assistant' || !Array.isArray(message.content)) return [];
  return message.content.flatMap((part) => {
    const target = toolCallTarget(part);
    if (!target || typeof part.id !== 'string' || !part.id) return [];
    const parent = typeof part.parentToolCallId === 'string' && part.parentToolCallId ? part.parentToolCallId : null;
    return [{ part, id: part.id, parent, name: target.name, args: target.args }];
  });
}

/** What a `message(action=send)` call says, or null for any other call. */
function sentText(call) {
  if (!isToolCallOf(call.part, 'message') || call.args.action !== 'send') return null;
  return [call.args.message, call.args.text, call.args.content].find((value) => typeof value === 'string') ?? null;
}

/** The product's own record of a delivered `message` reply, or null. */
function deliveryRecord(message) {
  if (role(message) !== 'assistant') return null;
  const record = message.openclawDeliveryMirror;
  if (!record || typeof record !== 'object' || record.kind !== 'message-tool-source-reply') return null;
  return typeof record.toolCallId === 'string' && record.toolCallId ? record : null;
}

/** toolCallId -> { final } for every `message` reply the product delivered and whose own result is not an error. */
function deliveredReplies(list) {
  const failed = new Set(list.filter((m) => role(m) === 'toolresult' && m.isError === true).map((m) => m.toolCallId));
  const delivered = new Map();
  list.forEach((m) => {
    const record = deliveryRecord(m);
    if (record && !failed.has(record.toolCallId)) delivered.set(record.toolCallId, { final: record.final === true });
  });
  return delivered;
}

/**
 * What an assistant row told the chat: its own text, and its `message` sends
 * that were delivered. A delivery record itself never counts: its text is a
 * copy of a send that is already counted by its call.
 */
function spokenTexts(message, delivered) {
  if (message?.openclawDeliveryMirror) return [];
  const texts = calls(message).filter((call) => delivered.has(call.id)).map(sentText);
  return [assistantText(message), ...texts].filter((text) => typeof text === 'string' && !text.includes(HARNESS_MARKER));
}

/**
 * Whether the reply ended the turn while its script was still running: the
 * script has no result, a "missing" error (afcbb3b8), or the product's note
 * that it was interrupted (ccac823b). This is the moment #1687 needs.
 */
function scriptInterrupted(turnRows, scriptId) {
  const result = turnRows.find((m) => role(m) === 'toolresult' && m.toolCallId === scriptId);
  if (!result) return true;
  const text = textParts(result) || '';
  return text.includes('Code Mode interrupted after ') || (result.isError === true && text.includes(`toolCallId=${scriptId}`));
}

function dispatchWindow(list, nonce) {
  const start = list.findIndex((m) => {
    const text = role(m) === 'user' ? textParts(m) : null;
    return typeof text === 'string' && text.includes(HARNESS_MARKER) && text.includes(nonce);
  });
  if (start < 0) return null;
  let end = start + 1;
  while (end < list.length && role(list[end]) !== 'user') end += 1;
  return { start, end };
}

/**
 * Whether the dispatch turn did what the row asks for. Returns
 * { exercised, reason, scriptId, runId, windowEnd, interrupted }.
 */
export function messageFinalElection(messages, { kind, nonce } = {}) {
  const list = rows(messages);
  const spec = KINDS[kind];
  const no = (reason) => ({ exercised: false, reason, scriptId: null, runId: null, windowEnd: -1, interrupted: false });
  if (!spec || !nonce) return no('no round kind or nonce to bind');
  const window = dispatchWindow(list, nonce);
  if (!window) return no('no dispatch turn in the transcript');
  let elected = null;
  let final = null;
  let order = 0;
  for (let i = window.start + 1; i < window.end; i += 1) {
    for (const call of calls(list[i])) {
      order += 1;
      const bound = typeof call.args[spec.argField] === 'string' && call.args[spec.argField].includes(nonce);
      if (isToolCallOf(call.part, spec.tool) && bound) {
        if (elected) return no(`${spec.tool} was called more than once`);
        elected = { ...call, order, runId: rowRunId(list[i]) };
      }
      const text = sentText(call);
      if (text && hasExactSentinelText(text, FINAL_MARKER, nonce)) final = { ...call, order };
    }
  }
  if (!elected) return no(`no nonce-bound ${spec.tool} call in the dispatch turn`);
  if (!final) return no(`the final answer did not go out as message(action=send) with ${FINAL_MARKER}`);
  if (final.args.final === false) return no('the message was marked as progress (final=false)');
  if (elected.parent) return no(`${spec.tool} was called inside a script, not directly`);
  if (!final.parent) return no('the final message was not sent from inside a script');
  if (final.order < elected.order) return no(`message was sent before ${spec.tool}`);
  const turnRows = list.slice(window.start + 1, window.end);
  const reply = deliveredReplies(list).get(final.id);
  if (!reply) return no('the message was not delivered (no delivery record for it, or its result is an error)');
  if (!reply.final) return no('the message was delivered, but not as the final reply');
  // Text beside the message gives the turn a payload to match its request by, which hides #1690.
  if (turnRows.some((m) => role(m) === 'assistant' && !m.openclawDeliveryMirror && (assistantText(m) || '').trim())) {
    return no('the turn also answered in plain text');
  }
  const result = turnRows
    .find((m) => role(m) === 'toolresult' && m.toolCallId === elected.id);
  if (!result || result.isError === true || toolResultPayload(result, spec.tool)?.status !== 'scheduled') {
    return no(`the ${spec.tool} result is not "scheduled"`);
  }
  return { exercised: true, reason: null, scriptId: final.parent, runId: elected.runId, windowEnd: window.end, interrupted: scriptInterrupted(turnRows, final.parent) };
}

/** Wakes of a `work` round: { wakes, folded, answered }. */
export function countWakes(messages, { nonce, from }) {
  const list = rows(messages);
  const delivered = deliveredReplies(list);
  let wakes = 0;
  let folded = 0;
  let answered = 0;
  for (let i = from; i < list.length; i += 1) {
    const text = role(list[i]) === 'user' ? textParts(list[i]) : null;
    if (typeof text === 'string' && text.includes('[system:continuation-note]') && text.includes(nonce)) folded += 1;
    if (!isContinuationWakeInput(list[i], nonce)) continue;
    wakes += 1;
    for (let j = i + 1; j < list.length && role(list[j]) !== 'user'; j += 1) {
      if (spokenTexts(list[j], delivered).some((t) => hasExactSentinelText(t, WOKE_MARKER, nonce))) { answered += 1; break; }
    }
  }
  return { wakes, folded, answered };
}

/**
 * Returns of a `delegate` round: the runs, other than the dispatch run, that
 * reproduce the token the child minted. A row without a run id counts as a run
 * of its own, so a missing stamp can only fail a round, never hide a second
 * return.
 */
export function countReturns(messages, { nonce, from, dispatchRunId, token }) {
  if (!token) return { returns: 0 };
  const list = rows(messages);
  const delivered = deliveredReplies(list);
  const seen = new Set();
  for (let i = from; i < list.length; i += 1) {
    const hit = spokenTexts(list[i], delivered).some((t) => hasExactSentinelText(t, RETURN_MARKER, `${nonce} TOKEN ${token}`));
    if (!hit) continue;
    const runId = rowRunId(list[i]);
    if (runId && runId === dispatchRunId) continue;
    seen.add(runId || `row-${i}`);
  }
  return { returns: seen.size };
}

// The texts the product puts in place of a row that is too large to send
// (openclaw 3d6898c3 src/gateway/chat-history-budget.ts:31-33). Only the first
// also marks the row as truncated.
const LEFT_OUT = ['[chat.history omitted:', '[chat.history unavailable:'];

/** Whether a row shows all it says. A cut tool result can't hide a wake, an answer or a return; any other cut row can. */
function shownInFull(message) {
  if (!message || typeof message !== 'object' || !role(message)) return false;
  if (role(message) === 'toolresult') return true;
  if (message.__openclaw?.truncated === true) return false;
  const text = role(message) === 'assistant' ? assistantText(message) : textParts(message);
  return !LEFT_OUT.some((start) => String(text || '').startsWith(start));
}

/**
 * One `chat.history` answer: { messages, complete }. An answer can succeed and
 * still leave rows out, and a row that wasn't shown is no evidence that no
 * second wake came. It is complete only when the product says there is no older
 * page and every row is shown in full. A round's session is a new one with a few
 * dozen rows, so a second page is refused, not fetched.
 * `messages` is null when the answer has none at all.
 */
export function readHistory(payload) {
  if (!Array.isArray(payload?.messages)) return { messages: null, complete: false };
  return { messages: payload.messages, complete: payload.hasMore === false && payload.messages.every(shownInFull) };
}

/**
 * One `sessions.list` answer for a round's delegates: { keys, complete }. The
 * gateway already filtered by parent, so a row that doesn't name that parent is
 * one this row can't place, and the list isn't a complete answer.
 */
export function readDelegates(payload, parentKey) {
  if (!Array.isArray(payload?.sessions)) return { keys: [], complete: false };
  const own = payload.sessions.filter((s) => s?.spawnedBy === parentKey && typeof s.key === 'string' && s.key && s.key !== parentKey);
  return { keys: own.map((s) => s.key), complete: payload.hasMore === false && own.length === payload.sessions.length };
}

export function childToken(childMessages, { nonce, sentTexts }) {
  return mintedTokenFromHistory(childMessages, { marker: CHILD_MARKER, nonce, sentTexts });
}

/**
 * One finished round. `settled` is true once the round's whole watch window
 * has passed, so a missing wake is a missing wake and not an early read.
 * `parent` is the session's transcript; `children` its delegates' transcripts.
 */
export function gradeRound({ kind, nonce, parent, children = [], sentTexts = [], settled = false } = {}) {
  const election = messageFinalElection(parent, { kind, nonce });
  const base = { kind, election: election.reason ?? 'exercised', interrupted: election.interrupted };
  if (!election.exercised) return { ...base, verdict: 'NOT-EXERCISED', reason: election.reason };
  if (kind === 'work') {
    const counts = countWakes(parent, { nonce, from: election.windowEnd });
    if (counts.wakes > 1) return { ...base, ...counts, verdict: 'FAIL', reason: `${counts.wakes} wakes for one continue_work` };
    if (counts.folded > 0) return { ...base, ...counts, verdict: 'FAIL', reason: counts.wakes === 0 ? 'the wake was folded into another run' : 'one wake came, and another was folded into another run' };
    if (counts.wakes === 1 && counts.answered === 1 && settled) return { ...base, ...counts, verdict: 'PASS', reason: null };
    if (!settled) return { ...base, ...counts, verdict: 'PENDING', reason: 'the watch window is still open' };
    if (counts.wakes === 1) return { ...base, ...counts, verdict: 'FAIL', reason: 'the wake turn never answered' };
    return { ...base, ...counts, verdict: 'FAIL', reason: 'the scheduled wake never came' };
  }
  const minted = children.map((rowsOfChild) => childToken(rowsOfChild, { nonce, sentTexts }).token).filter(Boolean);
  const spawned = children.length;
  const { returns } = countReturns(parent, { nonce, from: election.windowEnd, dispatchRunId: election.runId, token: minted[0] });
  const counts = { spawned, minted: minted.length, returns };
  if (spawned > 1) return { ...base, ...counts, verdict: 'FAIL', reason: `${spawned} delegates for one continue_delegate` };
  if (returns > 1) return { ...base, ...counts, verdict: 'FAIL', reason: `${returns} returns for one continue_delegate` };
  if (!settled) return { ...base, ...counts, verdict: 'PENDING', reason: 'the watch window is still open' };
  if (returns === 1) return { ...base, ...counts, verdict: 'PASS', reason: null };
  if (spawned === 0) return { ...base, ...counts, verdict: 'FAIL', reason: 'the scheduled delegate never started' };
  if (minted.length === 0) return { ...base, ...counts, verdict: 'NOT-EXERCISED', reason: 'the delegate did not mint its token, so its return cannot be bound' };
  return { ...base, ...counts, verdict: 'FAIL', reason: 'the delegate finished and its return never came' };
}

/**
 * The row verdict. One failed round fails the row: the fault depends on timing,
 * so the passing rounds beside it are not evidence against it. A NOT-OBSERVED
 * round, whose sessions couldn't be read to the end, is neither. A row passes only
 * when enough rounds of both kinds ran as described and every one passed, and
 * when at least one round of each kind had its script interrupted. Without that
 * #1687 had no chance to appear, and a pass would say nothing about it.
 */
export function gradeRow(rounds, { minWork, minDelegate }) {
  const list = rows(rounds);
  const failed = list.filter((r) => r.verdict === 'FAIL');
  if (failed.length > 0) return { verdict: 'FAIL-candidate', reason: `${failed.length} of ${list.length} rounds failed: ${failed[0].reason}` };
  const passed = (kind) => list.filter((r) => r.kind === kind && r.verdict === 'PASS').length;
  const work = passed('work');
  const delegate = passed('delegate');
  const quiet = ['work', 'delegate'].filter((kind) => !list.some((r) => r.kind === kind && r.verdict === 'PASS' && r.interrupted));
  if (work >= minWork && delegate >= minDelegate) {
    if (quiet.length === 0) return { verdict: 'PASS-candidate', reason: null };
    return { verdict: 'PARTIAL-candidate', reason: `no ${quiet.join(' or ')} round had its script interrupted by the reply, so the fault could not have shown` };
  }
  return { verdict: 'PARTIAL-candidate', reason: `rounds that ran as described and passed: ${work} of ${minWork} work, ${delegate} of ${minDelegate} delegate` };
}
