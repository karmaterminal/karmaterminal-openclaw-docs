// R-OBS-1 reads the status card, not the agent's opinion of it.
//
// Live on 2026-12-26 the same card, without a continuation line, was answered
// CHAIN yes at ff971816 and 14886adc and CHAIN no at 695f9e87. The cards here
// have the lines those had; every value is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractEvidence } from '../scripts/extract-k6-evidence.mjs';
import { runK6Scenario } from './helpers/k6-node-runtime.mjs';
import { catalogEntry } from './helpers/tool-search-envelope.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SESSION = 'agent:main:r-obs-1-status-card';
const SHA = '695f9e87608c6fac7f829f2fa86c1850590940b9';
const CHAIN = '🔄 Continuation: chain 0/10 | 1 delegates pending';

function card({ sha = '695f9e8', context = '📚 Context: 14k/936k (1%)', chain = CHAIN, route = '{"active":{"channel":"webchat","to":"synthetic"}}' } = {}) {
  return [
    `🦞 OpenClaw 2026.12.21 (${sha})`, '', '🧮 Tokens: 2 in / 173 out', context, '',
    '⚙️ Execution: direct', '🪢 Queue: steer', chain, '',
    ...(route ? ['Route context:', '```json', route, '```'] : []),
  ].filter((line) => line !== null).join('\n');
}

/** One dispatched call and its saved result, content passed through as since openclaw/openclaw#211665. */
function dispatched(id, tool, args, text, { runId = 'run-d', servedAs = {}, isError = false } = {}) {
  return [
    { role: 'assistant', content: [{ type: 'toolCall', id, name: 'dispatch_action', arguments: { id: tool, args } }], __openclaw: { runId } },
    {
      role: 'toolResult', toolCallId: id, toolName: 'dispatch_action', isError,
      content: [{ type: 'text', text }],
      details: { tool: { ...catalogEntry(tool), ...servedAs }, result: { content: [{ type: 'text', text }] } },
      __openclaw: { runId },
    },
  ];
}

function gatewayFor({ rows, says = 'DONE' }) {
  let transcript = [];
  return (frame) => {
    if (frame?.type !== 'req') return [];
    const ok = (payload) => [{ type: 'res', id: frame.id, ok: true, payload }];
    switch (frame.method) {
      case 'connect': return ok({ type: 'hello-ok', features: { methods: [] } });
      case 'sessions.create': return ok({ key: SESSION });
      case 'sessions.messages.subscribe': return ok({ subscribed: true });
      case 'sessions.send': {
        const message = String(frame.params?.message || '');
        const task = /task="([^"]+)"/.exec(message)[1];
        const nonce = /OBS1-STATUS (R-OBS-1-\S+)/.exec(message)[1];
        const done = { role: 'assistant', content: [{ type: 'text', text: `OBS1-STATUS ${nonce} ${says}` }], __openclaw: { runId: 'run-d' } };
        transcript = [{ role: 'user', content: [{ type: 'text', text: message }] }, ...rows(task), done];
        return [...ok({ runId: 'run-d' }), { type: 'event', event: 'session.message', payload: { sessionKey: SESSION, message: done } }];
      }
      case 'sessions.get': return ok({ key: SESSION, messages: transcript });
      default: return [{ type: 'res', id: frame.id, ok: false, error: { code: 'INVALID_REQUEST', message: `unknown method: ${frame.method}` } }];
    }
  };
}

const delegate = (task, status = 'scheduled', options) => (
  dispatched('call-delegate', 'continue_delegate', { task, mode: 'silent', delaySeconds: 30 }, JSON.stringify({ status }), options)
);
const status = (text, options) => dispatched('call-status', 'session_status', {}, text, options);

async function fire(world) {
  const { log } = await runK6Scenario({
    scenarioPath: path.join(root, 'scenarios', 'r-obs-1.js'),
    gateway: gatewayFor(world),
    env: {
      OPENCLAW_ROW_MANIFEST: path.join(root, 'manifests', 'r-obs-1.json'),
      OPENCLAW_GATEWAY_TOKEN: 'r-obs-1-status-card-token',
      OPENCLAW_GATEWAY_WS: 'ws://127.0.0.1:1',
      OPENCLAW_CANDIDATE_SHA: SHA,
      OPENCLAW_SEAT_NAME: 'synthetic-proof',
      OPENCLAW_SESSION_KEY: 'agent:main:main',
      OPENCLAW_CREATE_DISPOSABLE_SESSION: 'true',
    },
  });
  const records = extractEvidence(log);
  assert.equal(records.length, 1, `one R-OBS-1 evidence record:\n${log}`);
  const e = records[0];
  return { e, pass: e.dispatch_accepted && e.status_card_observed && e.build_visible && e.context_visible && e.continuation_chain_visible && e.route_visible };
}

test('a card with all four lines after a scheduled delegate passes', async () => {
  const { e, pass } = await fire({ rows: (task) => [...delegate(task), ...status(card())] });
  assert.equal(pass, true, JSON.stringify(e));
  assert.equal(e.continuation_line, CHAIN);
});

test('a route block with an origin before the active route passes', async () => {
  const route = JSON.stringify({ origin: { channel: 'discord', to: 'synthetic-origin' }, active: { channel: 'webchat', to: 'synthetic' } });
  const { e, pass } = await fire({ rows: (task) => [...delegate(task), ...status(card({ route }))] });
  assert.equal(pass, true, JSON.stringify(e));
});

test('the card of 26 December, with no continuation line, fails whatever the agent says', async () => {
  const { e, pass } = await fire({ rows: (task) => [...delegate(task), ...status(card({ chain: null }))], says: 'DONE BUILD yes CONTEXT yes CHAIN yes ROUTE yes' });
  assert.equal(e.status_card_observed, true);
  assert.equal(e.continuation_chain_visible, false);
  assert.equal(pass, false);
});

for (const [name, text, field] of [
  ['another commit', card({ sha: '14886ad' }), 'build_visible'],
  ['no context line', card({ context: null }), 'context_visible'],
  ['a chain line with nothing pending', card({ chain: '🔄 Continuation: chain 1/10' }), 'continuation_chain_visible'],
  ['no route', card({ route: null }), 'route_visible'],
  ['only an origin route', card({ route: '{"origin":{"channel":"discord"}}' }), 'route_visible'],
  ['an active route without a channel', card({ route: '{"active":{"to":"synthetic"}}' }), 'route_visible'],
  ['an empty active channel', card({ route: '{"active":{"channel":" "}}' }), 'route_visible'],
  ['an active route that is not an object', card({ route: '{"active":"webchat"}' }), 'route_visible'],
  ['a route block that is not JSON', card({ route: '{"active":{"channel":"webchat"' }), 'route_visible'],
]) {
  test(`a card with ${name} fails on that field`, async () => {
    const { e, pass } = await fire({ rows: (task) => [...delegate(task), ...status(text)] });
    assert.equal(e.status_card_observed, true);
    assert.equal(e[field], false);
    assert.equal(pass, false);
  });
}

for (const [name, rows] of [
  ['read before the delegate', (task) => [...status(card()), ...delegate(task)]],
  ['after a delegate that was refused', (task) => [...delegate(task, 'rejected'), ...status(card())]],
  ['after a delegate for another nonce', () => [...delegate('R-OBS-1 other: no work'), ...status(card())]],
  ['from another run', (task) => [...delegate(task), ...status(card(), { runId: 'run-other' })]],
  ['served by another tool', (task) => [...delegate(task), ...status(card(), { servedAs: { id: 'mcp:status:session_status' } })]],
  ['from a failed call', (task) => [...delegate(task), ...status(card(), { isError: true })]],
]) {
  test(`a card ${name} is no receipt`, async () => {
    const { e, pass } = await fire({ rows });
    assert.equal(e.status_card_observed, false);
    assert.ok(e.status_card_reason);
    assert.equal(pass, false);
  });
}
