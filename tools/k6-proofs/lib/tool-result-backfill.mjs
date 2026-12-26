// Tool results the Gateway saves but does not publish live.
//
// Since openclaw/openclaw#198133 (18136c960e, in every build after 2026-11-16) a
// text-only toolResult is written to the transcript and no session.message frame
// is sent for it (src/agents/session-tool-result-guard.ts). A row that waits for
// that frame ends PARTIAL whatever the product did.
//
// onMessageWithToolResults registers a scenario's own message handler. When a
// tool call arrives live and its result does not follow, it reads chat.history
// for that session, takes the toolResult rows whose toolCallId was called live,
// and hands each to the handler once, as a session.message event marked
// harnessBackfill: 'chat.history'. The row's own binding checks are unchanged:
// this supplies the frame, never a verdict. A build that still publishes the
// result gets no read and no extra event.
//
// k6 and Node compatible: no k6 or Node imports.

const ID_PREFIX = 'tool-result-backfill-';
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
      socket.send(JSON.stringify({ type: 'req', id, method: 'chat.history', params: { sessionKey, limit: 200 } }));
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
        payload: { sessionKey, message, ...(runId ? { runId } : {}), harnessBackfill: 'chat.history' },
      }));
    }
  }

  socket.on('message', (raw) => {
    let frame = null;
    try { frame = JSON.parse(raw); } catch { /* the scenario's handler reports it */ }
    if (isRecord(frame) && frame.type === 'res' && reads.has(frame.id)) {
      const sessionKey = reads.get(frame.id);
      reads.delete(frame.id);
      if (frame.ok !== false && !frame.error) deliver(sessionKey, frame);
      return;
    }
    handler(raw);
    if (isRecord(frame) && frame.type === 'event' && frame.event === 'session.message' && isRecord(frame.payload)) noteLive(frame.payload);
  });
}
