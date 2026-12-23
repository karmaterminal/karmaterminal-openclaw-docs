// PREFLIGHT fails closed unless the continuation rows' session shape gets
// continue_delegate and continue_work.
//
// Live trap (fleet C‴ e8a8cb11): PREFLIGHT failed with "tools.effective failed:
// INVALID_REQUEST unknown session key": it sent the session selector
// agent:main:proof-disposable to tools.effective without creating that session.
// The continuation rows create a disposable session first (sessions.create
// { key, label: "k6 <ROW> <nonce>" }). And even an accepted answer counted 0
// tools: the scenario read payload.tools || payload.items, while tools.effective
// answers { agentId, profile, groups: [{ tools: [{ id, ... }] }], toolAccess:
// { tools: [{ id, status, reasons }] } } (openclaw e8a8cb11
// packages/gateway-protocol/src/schema/tools-catalog.ts:66-132). On emeric C‴ a
// fresh disposable session reported both continuation tools in group core,
// status available, profile full, 77 tools.
//
// The scenario tests fire the real preflight scenario (k6 runtime stubbed,
// helpers/k6-node-runtime.mjs) against a scripted gateway; the grading tests
// call lib/preflight-continuation-tools.mjs directly.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { effectiveToolIds, gradeContinuationTools } from '../lib/preflight-continuation-tools.mjs';
import { extractEvidence } from '../scripts/extract-k6-evidence.mjs';
import { runK6Scenario } from './helpers/k6-node-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELECTOR = 'agent:main:proof-disposable';

function entry(id, extra = {}) {
  return { id, label: id, description: id, rawDescription: id, source: 'core', ...extra };
}

/** The C‴ answer shape: 77 tools in groups, toolAccess diagnostics beside them. */
function effectiveAnswer({ omit = [], access = {}, deny = [] } = {}) {
  const filler = Array.from({ length: 75 }, (_, i) => `tool_${i}`);
  const ids = ['continue_delegate', 'continue_work', ...filler].filter((id) => !omit.includes(id));
  return {
    agentId: 'main',
    profile: 'full',
    groups: [{ id: 'core', label: 'Core', source: 'core', tools: ids.map((id) => entry(id, deny.includes(id) ? { deniedBySession: true } : {})) }],
    toolAccess: {
      checked: 'live-session',
      profiles: [{ profile: 'full', source: 'config', active: true }],
      tools: ids.map((id) => ({ id, status: access[id] || 'available', reasons: [] })),
    },
  };
}

function gatewayFor({ effective = () => effectiveAnswer(), knownSessions = [] } = {}) {
  const created = new Set(knownSessions);
  return (frame) => {
    if (frame?.type !== 'req') return [];
    const ok = (payload) => [{ type: 'res', id: frame.id, ok: true, payload }];
    switch (frame.method) {
      case 'connect': return ok({ type: 'hello-ok', features: { methods: ['sessions.list', 'sessions.create', 'tools.effective'] } });
      case 'sessions.list': return ok({ sessions: [], hasMore: false });
      case 'sessions.create': {
        const key = `agent:main:${frame.params.key}`;
        created.add(key);
        return ok({ key, sessionId: 'sess-1' });
      }
      case 'tools.effective':
        if (!created.has(frame.params?.sessionKey)) {
          return [{ type: 'res', id: frame.id, ok: false, error: { code: 'INVALID_REQUEST', message: `unknown session key: ${frame.params?.sessionKey}` } }];
        }
        return ok(effective());
      default: return [{ type: 'res', id: frame.id, ok: false, error: { code: 'INVALID_REQUEST', message: `unknown method: ${frame.method}` } }];
    }
  };
}

async function fire({ disposable = true, ...world } = {}) {
  const { log, frames, checks } = await runK6Scenario({
    scenarioPath: path.join(root, 'scenarios', 'preflight.js'),
    gateway: gatewayFor(world),
    env: {
      OPENCLAW_ROW_MANIFEST: path.join(root, 'manifests', 'preflight.example.json'),
      OPENCLAW_GATEWAY_TOKEN: 'preflight-token',
      OPENCLAW_GATEWAY_WS: 'ws://127.0.0.1:1',
      OPENCLAW_SESSION_KEY: SELECTOR,
      ...(disposable ? { OPENCLAW_CREATE_DISPOSABLE_SESSION: 'true', OPENCLAW_CREATE_DISPOSABLE_SESSIONS: 'true' } : {}),
    },
  });
  const records = extractEvidence(log);
  assert.equal(records.length, 1, `one PREFLIGHT evidence record:\n${log}`);
  const check = checks.find((c) => c.name === 'continuation tools present (continue_delegate, continue_work)');
  assert.ok(check, 'the scenario checks the continuation tools');
  return { evidence: records[0], frames, checkPassed: check.passed };
}

test('PREFLIGHT creates the disposable session the rows use, then reads its effective tools', async () => {
  const { evidence, frames, checkPassed } = await fire();
  const create = frames.find((frame) => frame.method === 'sessions.create');
  assert.ok(create, 'a disposable session is created first');
  assert.match(create.params.key, /^preflight-[a-z0-9-]+$/);
  assert.match(create.params.label, /^k6 PREFLIGHT PREFLIGHT-\d+-[a-z0-9]+$/);
  // RequestTracker adds the agent of OPENCLAW_SESSION_KEY to every row's sessions.create (lib/gateway-ws.js).
  assert.deepEqual(Object.keys(create.params).sort(), ['agentId', 'key', 'label'], 'the same shape as the rows');
  assert.equal(create.params.agentId, 'main');
  const effective = frames.filter((frame) => frame.method === 'tools.effective');
  assert.deepEqual(effective.map((frame) => frame.params), [{ sessionKey: `agent:main:${create.params.key}` }]);
  assert.ok(frames.indexOf(create) < frames.indexOf(effective[0]), 'created before tools.effective');
  assert.equal(evidence.session_created, true);
  assert.equal(evidence.tools_effective_ok, true);
  assert.equal(evidence.tool_inventory_count, 77, 'counted from groups[].tools[], not payload.tools');
  assert.equal(evidence.tool_profile, 'full');
  assert.equal(evidence.continuation_tools_ok, true);
  assert.deepEqual(evidence.continuation_tools_present, ['continue_delegate', 'continue_work']);
  assert.equal(evidence.verdict_reason, null);
  assert.equal(checkPassed, true);
});

test('fail closed: continue_delegate missing from the session\'s effective tools', async () => {
  const { evidence, checkPassed } = await fire({ effective: () => effectiveAnswer({ omit: ['continue_delegate'] }) });
  assert.equal(evidence.tools_effective_ok, true);
  assert.equal(evidence.continuation_tools_ok, false);
  assert.deepEqual(evidence.continuation_tools_missing, ['continue_delegate']);
  assert.match(evidence.verdict_reason, /^continuation tools missing from the effective tool set: continue_delegate \(session agent:main:preflight-/);
  assert.equal(checkPassed, false);
});

test('fail closed: continue_work missing, or both', async () => {
  const work = await fire({ effective: () => effectiveAnswer({ omit: ['continue_work'] }) });
  assert.deepEqual(work.evidence.continuation_tools_missing, ['continue_work']);
  assert.equal(work.checkPassed, false);
  const both = await fire({ effective: () => effectiveAnswer({ omit: ['continue_delegate', 'continue_work'] }) });
  assert.deepEqual(both.evidence.continuation_tools_missing, ['continue_delegate', 'continue_work']);
  assert.equal(both.checkPassed, false);
});

test('fail closed: the session selector with no session behind it (the e8a8cb11 failure)', async () => {
  const { evidence, frames, checkPassed } = await fire({ disposable: false });
  assert.equal(frames.some((frame) => frame.method === 'sessions.create'), false, 'without the disposable switch nothing is created');
  assert.deepEqual(frames.filter((frame) => frame.method === 'tools.effective').map((frame) => frame.params), [{ sessionKey: SELECTOR }]);
  assert.equal(evidence.tools_effective_ok, false);
  assert.equal(evidence.continuation_tools_ok, false);
  assert.match(evidence.verdict_reason, /^tools\.effective refused the session agent:main:proof-disposable: INVALID_REQUEST unknown session key/);
  assert.match(evidence.verdict_reason, /OPENCLAW_CREATE_DISPOSABLE_SESSIONS=true/);
  assert.equal(checkPassed, false);
});

test('a configured session that exists is read as is when the disposable switch is off', async () => {
  const { evidence, checkPassed } = await fire({ disposable: false, knownSessions: [SELECTOR] });
  assert.equal(evidence.effective_session_key, SELECTOR);
  assert.equal(evidence.continuation_tools_ok, true);
  assert.equal(checkPassed, true);
});

test('fail closed: a refused sessions.create leaves no session to read', async () => {
  const gateway = gatewayFor();
  const { log, checks } = await runK6Scenario({
    scenarioPath: path.join(root, 'scenarios', 'preflight.js'),
    gateway: (frame) => (frame?.method === 'sessions.create'
      ? [{ type: 'res', id: frame.id, ok: false, error: { code: 'FORBIDDEN', message: 'missing scope' } }]
      : gateway(frame)),
    env: { OPENCLAW_GATEWAY_TOKEN: 't', OPENCLAW_SESSION_KEY: SELECTOR, OPENCLAW_CREATE_DISPOSABLE_SESSIONS: 'true' },
  });
  const [evidence] = extractEvidence(log);
  assert.equal(evidence.continuation_tools_ok, false);
  assert.match(evidence.verdict_reason, /^sessions\.create rejected/);
  assert.equal(checks.find((c) => c.name === 'continuation tools present (continue_delegate, continue_work)').passed, false);
});

test('grading: denied by session or excluded by tool access is not present', () => {
  const denied = gradeContinuationTools({ ok: true, payload: effectiveAnswer({ deny: ['continue_work'] }) }, { sessionKey: 's' });
  assert.equal(denied.ok, false);
  assert.deepEqual(denied.missing, ['continue_work']);
  const excluded = gradeContinuationTools({ ok: true, payload: effectiveAnswer({ access: { continue_delegate: 'excluded' } }) }, { sessionKey: 's' });
  assert.equal(excluded.ok, false);
  assert.deepEqual(excluded.excluded, ['continue_delegate:excluded']);
  assert.match(excluded.reason, /excluded by tool access: continue_delegate:excluded/);
});

test('grading: the old payload.tools reading is not an inventory; no groups fails closed', () => {
  const legacy = gradeContinuationTools({ ok: true, payload: { tools: [{ id: 'continue_delegate' }, { id: 'continue_work' }] } });
  assert.equal(legacy.ok, false);
  assert.match(legacy.reason, /without a groups list/);
  assert.deepEqual(effectiveToolIds(effectiveAnswer()).slice(0, 2), ['continue_delegate', 'continue_work']);
  assert.equal(effectiveToolIds(effectiveAnswer()).length, 77);
});
