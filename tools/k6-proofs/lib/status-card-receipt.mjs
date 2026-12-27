// What the session_status card itself says, for R-OBS-1.
//
// Up to 2026-12-26 the row asked the model whether the card showed the
// continuation chain and took its yes or no. The card has that line only while
// something is pending or has run (src/status/status-continuation-line.ts at
// openclaw/openclaw#129388 returns nothing for an idle session), and the row's
// session was always idle. The model said yes at ff971816 and 14886adc and no
// at 695f9e87, to cards that were alike and had no such line.
//
// So the session elects one delegate first, then reads its status, and this
// reads the saved card. The answer is taken from the first card after the
// scheduled delegate in the same run, never from what the model says about it.
//
// k6 and Node compatible: no k6 or Node imports.

import { callTargetById, isCoreCallOf, isToolSearchDispatcherName } from './tool-call-identity.mjs';
import { rowRunId, toolReceiptsFromHistory } from './sentinel-binding.mjs';

const STATUS_TOOL = 'session_status';
const CORE_STATUS_ID = `openclaw:core:${STATUS_TOOL}`;

function isStatusResult(messages, message) {
  if (String(message?.role || '').toLowerCase() !== 'toolresult' || message.isError === true) return false;
  if (!isToolSearchDispatcherName(message.toolName)) return message.toolName === STATUS_TOOL;
  const servedId = message.details?.tool?.id;
  if (servedId !== undefined) return servedId === CORE_STATUS_ID;
  return isCoreCallOf(callTargetById(messages, message.toolCallId), STATUS_TOOL);
}

function cardText(message) {
  const parts = Array.isArray(message.content) ? message.content : [];
  return parts.filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n');
}

/** The card's route block, `{ origin?, active? }` as fenced JSON, names a channel under `active`. */
function hasActiveRoute(text) {
  const block = text.match(/^Route context:\n```json\n([\s\S]*?)\n```/mu)?.[1];
  if (!block) return false;
  try {
    const channel = JSON.parse(block)?.active?.channel;
    return typeof channel === 'string' && channel.trim() !== '';
  } catch {
    return false;
  }
}

/** The fields one card shows. `build` holds only for the candidate's own commit. */
export function readStatusCard(text, candidateSha) {
  const build = text.match(/^\S+ OpenClaw \S+ \(([0-9a-f]{7,40})\)/mu)?.[1] || null;
  const chain = text.match(/^🔄 Continuation: chain (\d+)\/(\d+)(?: \| (\d+) delegates pending)?/mu);
  return {
    build: Boolean(build) && typeof candidateSha === 'string' && candidateSha.startsWith(build),
    context: /^📚 Context: \S+\/\S+/mu.test(text),
    chain: Boolean(chain) && Number(chain[2]) > 0 && Number(chain[3] || 0) > 0,
    chainLine: chain ? chain[0] : null,
    route: hasActiveRoute(text),
  };
}

/**
 * The card a run read after it scheduled its nonce-bound delegate, from saved
 * rows (sessions.get). { card, reason }: card is null until there is one.
 */
export function statusCardAfterDelegate(messages, { nonce, candidateSha } = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const scheduled = toolReceiptsFromHistory(list, { toolName: 'continue_delegate', argField: 'task', needle: nonce })
    .find((receipt) => receipt.status === 'scheduled' && !receipt.isError);
  if (!scheduled) return { card: null, reason: 'no scheduled continue_delegate result for this nonce' };
  const index = list.findIndex((message, at) => (
    at > scheduled.resultIndex && isStatusResult(list, message) && Boolean(scheduled.runId) && rowRunId(message) === scheduled.runId
  ));
  if (index === -1) return { card: null, reason: 'no session_status result after the delegate in its run' };
  return { card: readStatusCard(cardText(list[index]), candidateSha), reason: null };
}
