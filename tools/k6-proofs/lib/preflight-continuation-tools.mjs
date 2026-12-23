// PREFLIGHT: do the continuation rows' sessions get the continuation tools?
//
// tools.effective (openclaw e8a8cb11 packages/gateway-protocol/src/schema/tools-catalog.ts:66-132)
// takes { sessionKey } and answers
//   { agentId, profile, groups: [{ id, label, source, tools: [{ id, ..., deniedBySession? }] }],
//     notices?, toolAccess?: { checked, profiles, tools: [{ id, status, reasons }] } }
// with status one of allowed | excluded | available | unavailable. An unknown
// session key is INVALID_REQUEST "unknown session key".
//
// A tool counts as present only when a group lists it, not denied by the
// session, and toolAccess (when it reports the tool) does not exclude it.
// Anything else, including a refused or unreadable answer, fails closed.
//
// k6 and Node compatible: no k6 or Node imports.

export const PREFLIGHT_CONTINUATION_TOOLS = Object.freeze(['continue_delegate', 'continue_work']);
const USABLE_ACCESS = new Set(['allowed', 'available']);

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Every tool id the answer's groups list for the session (not deniedBySession), in order, unique. */
export function effectiveToolIds(payload) {
  const ids = [];
  const groups = isRecord(payload) && Array.isArray(payload.groups) ? payload.groups : [];
  for (const group of groups) {
    for (const tool of isRecord(group) && Array.isArray(group.tools) ? group.tools : []) {
      if (!isRecord(tool) || typeof tool.id !== 'string' || !tool.id || tool.deniedBySession === true) continue;
      if (!ids.includes(tool.id)) ids.push(tool.id);
    }
  }
  return ids;
}

/** toolAccess status per tool id, when the answer carries the diagnostics. */
function accessStatuses(payload) {
  const statuses = new Map();
  const tools = isRecord(payload?.toolAccess) && Array.isArray(payload.toolAccess.tools) ? payload.toolAccess.tools : [];
  for (const tool of tools) {
    if (isRecord(tool) && typeof tool.id === 'string') statuses.set(tool.id, tool.status);
  }
  return statuses;
}

/**
 * Grade one tools.effective answer (the RequestTracker classification:
 * { ok, payload, error }) for the session `sessionKey`.
 * Returns { ok, toolCount, present, missing, excluded, reason }.
 */
export function gradeContinuationTools(classified, { sessionKey = null, required = PREFLIGHT_CONTINUATION_TOOLS } = {}) {
  const base = { ok: false, toolCount: 0, present: [], missing: [...required], excluded: [], reason: null };
  if (!classified || classified.ok !== true) {
    const code = classified?.error?.code || 'unknown';
    const message = classified?.error?.message || '';
    const unknownSession = /unknown session key/i.test(message);
    return {
      ...base,
      reason: unknownSession
        ? `tools.effective refused the session ${sessionKey || '(none)'}: ${code} ${message}`.trim() +
          '; the session must exist first (create it as the rows do: OPENCLAW_CREATE_DISPOSABLE_SESSIONS=true)'
        : `tools.effective failed: ${code} ${message}`.trim(),
    };
  }
  const payload = classified.payload;
  if (!isRecord(payload) || !Array.isArray(payload.groups)) {
    return { ...base, reason: 'tools.effective answered without a groups list; no tool can be read as present' };
  }
  const ids = effectiveToolIds(payload);
  const access = accessStatuses(payload);
  const present = [];
  const missing = [];
  const excluded = [];
  for (const id of required) {
    if (access.has(id) && !USABLE_ACCESS.has(access.get(id))) excluded.push(`${id}:${access.get(id)}`);
    else if (ids.includes(id)) present.push(id);
    else missing.push(id);
  }
  const problems = [
    ...(missing.length ? [`missing from the effective tool set: ${missing.join(', ')}`] : []),
    ...(excluded.length ? [`excluded by tool access: ${excluded.join(', ')}`] : []),
  ];
  return {
    ok: problems.length === 0,
    toolCount: ids.length,
    present,
    missing,
    excluded,
    reason: problems.length ? `continuation tools ${problems.join('; ')} (session ${sessionKey || '(none)'})` : null,
  };
}
