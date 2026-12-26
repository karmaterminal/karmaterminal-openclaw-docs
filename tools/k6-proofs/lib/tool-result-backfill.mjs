// Tool results the Gateway saves but does not publish live.
//
// Since openclaw/openclaw#198133 (18136c960e, in every build after 2026-11-16) a
// text-only toolResult is written to the transcript and no session.message frame
// is sent for it (src/agents/session-tool-result-guard.ts). A row that waits for
// that frame ends PARTIAL whatever the product did.
//
// onMessageWithToolResults registers a scenario's own message handler. When a
// tool call arrives live and its result does not follow, it reads sessions.get
// for that session, takes the toolResult rows whose toolCallId was called live,
// and hands each to the handler once, as a session.message event marked
// harnessBackfill: 'sessions.get'. The row's own binding checks are unchanged:
// this supplies the frame, never a verdict. A build that still publishes the
// result gets no read and no extra event.
//
// sessions.get answers with the saved rows as they are, details included
// (src/gateway/server-methods/sessions-read-by-key.ts). For a dispatched call
// the details name the tool Tool Search resolved, which is the only proof of
// what a bare name ran. chat.history drops them, so onMessageWithResultDetails
// (part of the above, and usable alone) puts them back: a chat.history answer
// holding a dispatcher result without details waits for one sessions.get read
// and gets that row's own { tool, result } details by toolCallId. When the read
// fails or does not answer in time, the page is delivered as it came, and a
// bare-name row in it stays unreadable (lib/tool-call-identity.mjs).
//
// k6 and Node compatible: no k6 or Node imports.

import { isToolSearchDispatcherName } from './tool-call-identity.mjs';

const ID_PREFIX = 'tool-result-backfill-';
const DETAILS_ID_PREFIX = 'tool-result-details-';
const SAVED_ROWS_LIMIT = 400;
export const DETAILS_READ_TIMEOUT_MS = 10000;
export const BACKFILL_FIRST_READ_MS = 750;
export const BACKFILL_RETRY_MS = 2000;
export const BACKFILL_MAX_READS_PER_SESSION = 60;

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function roleOf(message) {
  return String(message?.role || '').toLowerCase();
}

/** The run of the live call: its result belongs to the same run (one toolCallId). */
function callRunId(payload) {
  const stamped = isRecord(payload.message.__openclaw) ? payload.message.__openclaw.runId : null;
  if (typeof stamped === 'string' && stamped) return stamped;
  return typeof payload.runId === 'string' && payload.runId ? payload.runId : null;
}

function savedRowsRequest(id, sessionKey) {
  return JSON.stringify({ type: 'req', id, method: 'sessions.get', params: { key: sessionKey, limit: SAVED_ROWS_LIMIT } });
}

function isEnvelopeDetails(details) {
  return isRecord(details) && isRecord(details.tool) && isRecord(details.result);
}

function lacksDetails(message) {
  return roleOf(message) === 'toolresult' && typeof message.toolCallId === 'string' && message.toolCallId !== '' &&
    isToolSearchDispatcherName(message.toolName) && !isRecord(message.details);
}

function parseFrame(raw) {
  try {
    const frame = JSON.parse(raw);
    return isRecord(frame) ? frame : null;
  } catch {
    return null; // the scenario's handler reports it
  }
}

/** The page with each detail-less dispatcher row given its saved row's own details, matched by toolCallId. */
function withSavedDetails(frame, savedMessages) {
  const details = new Map();
  for (const row of Array.isArray(savedMessages) ? savedMessages : []) {
    if (roleOf(row) !== 'toolresult' || !isToolSearchDispatcherName(row.toolName) || !isEnvelopeDetails(row.details)) continue;
    if (details.has(row.toolCallId)) details.set(row.toolCallId, null); // two saved rows for one call prove nothing
    else details.set(row.toolCallId, row.details);
  }
  const messages = frame.payload.messages.map((message) => (
    lacksDetails(message) && details.get(message.toolCallId) ? { ...message, details: details.get(message.toolCallId) } : message
  ));
  return { ...frame, payload: { ...frame.payload, messages, harnessDetails: 'sessions.get' } };
}

export function onMessageWithResultDetails(socket, handler) {
  const waiting = new Map();
  let nextRead = 0;
  socket.on('message', (raw) => {
    const frame = parseFrame(raw);
    if (frame?.type === 'res' && waiting.has(frame.id)) {
      const page = waiting.get(frame.id);
      waiting.delete(frame.id);
      const answered = frame.ok !== false && !frame.error;
      handler(answered ? JSON.stringify(withSavedDetails(page.frame, frame.payload?.messages)) : page.raw);
      return;
    }
    const sessionKey = frame?.type === 'res' && isRecord(frame.payload) ? frame.payload.sessionKey : null;
    if (typeof sessionKey !== 'string' || !sessionKey || !Array.isArray(frame.payload.messages) || !frame.payload.messages.some(lacksDetails)) {
      handler(raw);
      return;
    }
    nextRead += 1;
    const id = `${DETAILS_ID_PREFIX}${nextRead}`;
    waiting.set(id, { raw, frame });
    socket.send(savedRowsRequest(id, sessionKey));
    socket.setTimeout(() => {
      if (!waiting.has(id)) return;
      waiting.delete(id);
      handler(raw);
    }, DETAILS_READ_TIMEOUT_MS);
  });
}

export function onMessageWithToolResults(socket, handler) {
  const sessions = new Map();
  const reads = new Map();
  let nextRead = 0;

  function scheduleRead(sessionKey, delayMs) {
    const state = sessions.get(sessionKey);
    if (state.scheduled || state.pending.size === 0 || state.reads >= BACKFILL_MAX_READS_PER_SESSION) return;
    state.scheduled = true;
    socket.setTimeout(() => {
      state.scheduled = false;
      if (state.pending.size === 0) return;
      state.reads += 1;
      nextRead += 1;
      const id = `${ID_PREFIX}${nextRead}`;
      reads.set(id, sessionKey);
      socket.send(savedRowsRequest(id, sessionKey));
      scheduleRead(sessionKey, BACKFILL_RETRY_MS);
    }, delayMs);
  }

  function noteLive(payload) {
    const { sessionKey, message } = payload;
    if (typeof sessionKey !== 'string' || !sessionKey || !isRecord(message)) return;
    if (!sessions.has(sessionKey)) sessions.set(sessionKey, { pending: new Map(), done: new Set(), reads: 0, scheduled: false });
    const state = sessions.get(sessionKey);
    if (roleOf(message) === 'toolresult' && typeof message.toolCallId === 'string') {
      state.pending.delete(message.toolCallId);
      state.done.add(message.toolCallId);
      return;
    }
    if (roleOf(message) !== 'assistant' || !Array.isArray(message.content)) return;
    for (const part of message.content) {
      if (isRecord(part) && part.type === 'toolCall' && typeof part.id === 'string' && part.id && !state.done.has(part.id)) {
        state.pending.set(part.id, callRunId(payload));
      }
    }
    scheduleRead(sessionKey, BACKFILL_FIRST_READ_MS);
  }

  function deliver(sessionKey, frame) {
    const state = sessions.get(sessionKey);
    const payload = isRecord(frame.payload) ? frame.payload : {};
    for (const message of Array.isArray(payload.messages) ? payload.messages : []) {
      if (roleOf(message) !== 'toolresult' || !state.pending.has(message.toolCallId)) continue;
      const runId = state.pending.get(message.toolCallId);
      state.pending.delete(message.toolCallId);
      state.done.add(message.toolCallId);
      handler(JSON.stringify({
        type: 'event',
        event: 'session.message',
        payload: { sessionKey, message, ...(runId ? { runId } : {}), harnessBackfill: 'sessions.get' },
      }));
    }
  }

  onMessageWithResultDetails(socket, (raw) => {
    const frame = parseFrame(raw);
    if (frame?.type === 'res' && reads.has(frame.id)) {
      const sessionKey = reads.get(frame.id);
      reads.delete(frame.id);
      if (frame.ok !== false && !frame.error) deliver(sessionKey, frame);
      return;
    }
    handler(raw);
    if (frame?.type === 'event' && frame.event === 'session.message' && isRecord(frame.payload)) noteLive(frame.payload);
  });
}
