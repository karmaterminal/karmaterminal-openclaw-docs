// R-CD-MODEL-DEFAULT-BRACKET: the bracket form with no model= modifier. The
// delegate must run on the model that served hop 1, its direct parent.
//
// Each test fires the real scenario (k6 runtime stubbed) against a scripted
// gateway. The root parent runs on another model than hop 1, so a comparison
// with the wrong parent shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROW_METHODS } from '../lib/child-observer.mjs';
import { extractEvidence } from '../scripts/extract-k6-evidence.mjs';
import { runK6Scenario } from './helpers/k6-node-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROW = 'R-CD-MODEL-DEFAULT-BRACKET';
const PARENT = 'agent:main:r-cd-model-default-bracket-parent';
const HOP1 = 'agent:main:subagent:model-default-bracket-hop1';
const DELEGATE = 'agent:main:subagent:continuation-model-default-bracket-delegate';
const HOP1_MODEL = 'openai/gpt-6-sol';
const OTHER_MODEL = 'openai/gpt-5.6-sol';
const ROOT_MODEL = 'github-copilot/claude-sonnet-5';

const user = (text) => ({ role: 'user', content: [{ type: 'text', text }] });
const servedBy = (ref) => (ref ? { provider: ref.split('/')[0], model: ref.split('/')[1], stopReason: 'stop' } : {});
const say = (text, runId, model) => ({ role: 'assistant', content: [{ type: 'text', text }], __openclaw: { runId }, ...servedBy(model) });
const event = (sessionKey, message, runId) => ({ type: 'event', event: 'session.message', payload: { sessionKey, message, runId } });

const HAPPY = {
  typed: false,             // hop 1 calls the typed tool instead of writing the bracket
  bracketSuffix: '',        // extra text inside hop 1's bracket
  bracketText: true,        // hop 1's transcript still holds the bracket
  delegatePrefix: true,     // the delegate's task carries the continuation prefix
  hop1Model: HOP1_MODEL,
  splitModel: null,         // hop 1 writes the sentinel and calls a tool on this model, then the bracket on hop1Model
  lateBracket: false,       // the bracket message arrives only as a live row, after the last history read
  repeatModel: undefined,   // the bracket message arrives again as a live row, with the same text, served by this model
  delegateModel: HOP1_MODEL,
  selectedModel: HOP1_MODEL,
  activeModel: null,
  returned: true,
};

function gatewayFor(world) {
  let childTask = null;
  let nonce = null;
  let delegateTask = null;
  return (frame) => {
    if (frame?.type !== 'req') return [];
    const ok = (payload) => [{ type: 'res', id: frame.id, ok: true, payload }];
    const spawned = () => say(`MODEL-DEFAULT-BRACKET-PARENT-SPAWNED ${nonce}`, 'run-d', ROOT_MODEL);
    switch (frame.method) {
      case 'connect': return ok({ type: 'hello-ok', features: { methods: [...ROW_METHODS[ROW]] } });
      case 'sessions.create': return ok({ key: PARENT });
      case 'sessions.messages.subscribe': return ok({ subscribed: true });
      case 'sessions.send': {
        const message = String(frame.params?.message || '');
        childTask = JSON.parse(/task=("(?:[^"\\]|\\.)*")/.exec(message)[1]);
        nonce = new RegExp(`nonce (${ROW}-\\d+-[a-z0-9]+)`).exec(childTask)[1];
        delegateTask = /\[\[CONTINUE_DELEGATE: ([\s\S]*?) \+\d+s\]\]/.exec(childTask)[1];
        const call = { role: 'assistant', content: [{ type: 'toolCall', id: 'sp-1', name: 'sessions_spawn', arguments: { task: childTask, runtime: 'subagent' } }], __openclaw: { runId: 'run-d' } };
        const result = { role: 'toolResult', toolCallId: 'sp-1', toolName: 'sessions_spawn', content: [{ type: 'text', text: JSON.stringify({ status: 'accepted', childSessionKey: HOP1 }) }], __openclaw: { runId: 'run-d' } };
        return [
          ...ok({ runId: 'run-d' }),
          event(PARENT, call, 'run-d'),
          event(PARENT, result, 'run-d'),
          event(PARENT, spawned(), 'run-d'),
          ...(world.returned ? [{ type: 'event', event: 'chat', payload: { runId: 'run-g', sessionKey: DELEGATE, state: 'final', message: say(`MODEL-DEFAULT-BRACKET-DELEGATE-DONE ${nonce} MODEL ${HOP1_MODEL}`, 'run-g') } }] : []),
        ];
      }
      case 'sessions.list': {
        if (!childTask) return ok({ sessions: [], hasMore: false });
        if (frame.params?.spawnedBy === PARENT) return ok({ sessions: [{ key: HOP1, spawnedBy: PARENT, status: 'done' }], hasMore: false });
        if (frame.params?.spawnedBy === HOP1) return ok({ sessions: [{ key: DELEGATE, spawnedBy: HOP1, status: 'done' }], hasMore: false });
        return ok({ sessions: [], hasMore: false });
      }
      case 'sessions.describe': {
        if (!world.selectedModel) return ok({ session: null });
        const [modelProvider, model] = world.selectedModel.split('/');
        const [activeModelProvider, activeModel] = (world.activeModel || '/').split('/');
        return ok({ session: { key: DELEGATE, modelProvider, model, ...(activeModel ? { activeModelProvider, activeModel } : {}) } });
      }
      case 'chat.history': {
        if (frame.params?.sessionKey === PARENT) return ok({ messages: [user(`task ${childTask}`), spawned()], hasMore: false });
        if (frame.params?.sessionKey === HOP1) {
          const rows = [user(`[Subagent Task]\n\n${childTask}`)];
          if (world.typed) {
            rows.push({ role: 'assistant', content: [{ type: 'toolCall', id: 'cd-1', name: 'continue_delegate', arguments: { task: delegateTask } }], __openclaw: { runId: 'run-h' }, ...servedBy(world.hop1Model) });
            rows.push({ role: 'toolResult', toolCallId: 'cd-1', toolName: 'continue_delegate', content: [{ type: 'text', text: JSON.stringify({ status: 'scheduled' }) }], __openclaw: { runId: 'run-h' } });
          }
          const bracket = world.bracketText && !world.typed ? `\n[[CONTINUE_DELEGATE: ${delegateTask} +1s${world.bracketSuffix}]]` : '';
          if (world.splitModel) {
            rows.push({ ...say(`MODEL-DEFAULT-BRACKET-HOP1 ${nonce}`, 'run-h', world.splitModel), stopReason: 'toolUse' });
            rows[rows.length - 1].content.push({ type: 'toolCall', id: 'rd-1', name: 'read', arguments: { path: 'README.md' } });
            rows.push({ role: 'toolResult', toolCallId: 'rd-1', toolName: 'read', content: [{ type: 'text', text: 'ok' }], __openclaw: { runId: 'run-h' } });
          }
          const last = say(`${world.splitModel ? '' : `MODEL-DEFAULT-BRACKET-HOP1 ${nonce}`}${bracket}`, 'run-h', world.hop1Model);
          if (world.lateBracket) return [...ok({ messages: rows, hasMore: false }), event(HOP1, last, 'run-h')];
          rows.push(last);
          if (world.repeatModel !== undefined) {
            const { provider, model, ...bare } = last;
            return [...ok({ messages: rows, hasMore: false }), event(HOP1, { ...bare, ...servedBy(world.repeatModel) }, 'run-h')];
          }
          return ok({ messages: rows, hasMore: false });
        }
        if (frame.params?.sessionKey === DELEGATE) {
          const spawn = `${world.delegatePrefix ? '[continuation:chain-hop:2] Delegated task (turn 2/200): ' : ''}${delegateTask}`;
          return ok({ messages: [user(spawn), say(`MODEL-DEFAULT-BRACKET-DELEGATE-DONE ${nonce} MODEL ${HOP1_MODEL}`, 'run-g', world.delegateModel)], hasMore: false });
        }
        return ok({ messages: [], hasMore: false });
      }
      default: return [{ type: 'res', id: frame.id, ok: false, error: { code: 'INVALID_REQUEST', message: `unknown method: ${frame.method}` } }];
    }
  };
}

async function fire(change = {}) {
  const { log, frames } = await runK6Scenario({
    scenarioPath: path.join(root, 'scenarios', 'r-cd-model-token.js'),
    gateway: gatewayFor({ ...HAPPY, ...change }),
    env: {
      OPENCLAW_ROW_MANIFEST: path.join(root, 'manifests', 'r-cd-model-default-bracket.json'),
      OPENCLAW_GATEWAY_TOKEN: 'r-cd-model-default-bracket-token',
      OPENCLAW_GATEWAY_WS: 'ws://localhost:1',
      OPENCLAW_CANDIDATE_SHA: 'f15237ec921879d918482cdf372b0718d4c1aab9',
      OPENCLAW_SEAT_NAME: 'emeric-proof',
      OPENCLAW_SESSION_KEY: 'agent:main:main',
      OPENCLAW_CREATE_DISPOSABLE_SESSION: 'true',
      OPENCLAW_ALT_MODEL: OTHER_MODEL,
      OPENCLAW_MIN_TOKEN_EVIDENCE_DELAY_MS: '0',
    },
  });
  const records = extractEvidence(log);
  assert.equal(records.length, 1, `one ${ROW} evidence record:\n${log}`);
  const verdict = new RegExp(`\\[${ROW}\\] VERDICT: ([A-Z-]+-candidate)`).exec(log)?.[1];
  return { evidence: records[0], verdict, sent: frames.find((frame) => frame.method === 'sessions.send').params.message };
}

test('PASS: a bracket with no model= starts a delegate on hop 1\'s served model', async () => {
  const { evidence, verdict, sent } = await fire();
  assert.equal(verdict, 'PASS-candidate', evidence.model_classification_reason);
  assert.equal(evidence.row, ROW);
  assert.equal(evidence.bracket_token_observed, true);
  assert.equal(evidence.bracket_without_model_observed, true);
  assert.equal(evidence.hop1_served_model_byte, HOP1_MODEL);
  assert.equal(evidence.child_served_model_byte, HOP1_MODEL);
  assert.equal(evidence.root_served_model_byte, ROOT_MODEL, 'extra evidence: the root is not the baseline');
  assert.equal(evidence.requested_model_byte, null);
  // An alternate model set in the environment never reaches a prompt.
  assert.doesNotMatch(sent, /model\s*=/i);
  assert.ok(!sent.includes(OTHER_MODEL));
});

test('a typed continue_delegate call instead of the bracket is PARTIAL', async () => {
  const { evidence, verdict } = await fire({ typed: true });
  assert.equal(evidence.hop1_typed_continue_delegate, true);
  assert.equal(evidence.bracket_token_observed, false);
  assert.equal(verdict, 'PARTIAL-candidate');
});

test('a bracket that carries model= is PARTIAL, whatever model served the delegate', async () => {
  for (const [bracketSuffix, delegateModel] of [
    [` | model=${HOP1_MODEL}`, HOP1_MODEL],
    [' | Model = default', HOP1_MODEL],
    [` | model=${OTHER_MODEL}`, OTHER_MODEL],
  ]) {
    const { evidence, verdict } = await fire({ bracketSuffix, delegateModel, selectedModel: delegateModel });
    assert.equal(evidence.bracket_token_observed, true, 'the bracket form itself is bound');
    assert.equal(evidence.bracket_without_model_observed, false, bracketSuffix);
    assert.equal(verdict, 'PARTIAL-candidate', bracketSuffix);
    assert.match(evidence.model_classification_reason, /carries model=/);
  }
});

test('a hop-1 transcript without the bracket text is recorded as not observed and is PARTIAL', async () => {
  const { evidence, verdict } = await fire({ bracketText: false });
  assert.equal(evidence.bracket_token_observed, true);
  assert.equal(evidence.bracket_without_model_observed, null);
  assert.equal(verdict, 'PARTIAL-candidate');
});

test('a delegate served by another model is FAIL', async () => {
  for (const selectedModel of [OTHER_MODEL, HOP1_MODEL]) {
    const { evidence, verdict } = await fire({ delegateModel: OTHER_MODEL, selectedModel });
    assert.equal(evidence.model_matches, false);
    assert.equal(verdict, 'FAIL-candidate');
  }
  // The root parent's model is another model too, not a second baseline.
  assert.equal((await fire({ delegateModel: ROOT_MODEL, selectedModel: ROOT_MODEL })).verdict, 'FAIL-candidate');
});

test('no hop-1 served receipt is PARTIAL, even when the delegate served another model', async () => {
  for (const delegateModel of [HOP1_MODEL, OTHER_MODEL]) {
    const { evidence, verdict } = await fire({ hop1Model: null, delegateModel, selectedModel: delegateModel });
    assert.equal(evidence.hop1_served_model_byte, null);
    assert.equal(verdict, 'PARTIAL-candidate');
    assert.match(evidence.model_classification_reason, /hop 1 served model unproven/);
  }
});

test('a split hop-1 turn is judged by the model that wrote the bracket', async () => {
  for (const lateBracket of [false, true]) {
    const where = lateBracket ? 'bracket seen live only' : 'bracket in the history';
    const same = await fire({ splitModel: HOP1_MODEL, lateBracket });
    assert.equal(same.verdict, 'PASS-candidate', `${where}: ${same.evidence.model_classification_reason}`);
    assert.equal(same.evidence.hop1_served_model_byte, HOP1_MODEL);
    // Sentinel on A, bracket on B: neither model can be hop 1's one served model.
    for (const delegateModel of [HOP1_MODEL, OTHER_MODEL]) {
      const { evidence, verdict } = await fire({ splitModel: HOP1_MODEL, hop1Model: OTHER_MODEL, delegateModel, selectedModel: delegateModel, lateBracket });
      assert.equal(evidence.hop1_served_receipt.conflict, true, where);
      assert.equal(evidence.hop1_served_model_byte, null, where);
      assert.equal(verdict, 'PARTIAL-candidate', where);
    }
  }
});

test('the same bracket text seen twice counts as one model only if both rows name it', async () => {
  for (const [repeatModel, expected, conflict] of [
    [HOP1_MODEL, 'PASS-candidate', false],
    [OTHER_MODEL, 'PARTIAL-candidate', true],
    [null, 'PARTIAL-candidate', false],
  ]) {
    const { evidence, verdict } = await fire({ splitModel: HOP1_MODEL, repeatModel });
    assert.equal(verdict, expected, `repeat on ${repeatModel}: ${evidence.model_classification_reason}`);
    assert.equal(evidence.hop1_served_receipt.conflict, conflict);
  }
});

test('missing or contrary delegate evidence is never PASS', async () => {
  for (const [name, change, expected] of [
    ['no continuation prefix', { delegatePrefix: false }, 'PARTIAL-candidate'],
    ['no return', { returned: false }, 'PARTIAL-candidate'],
    ['no delegate served receipt', { delegateModel: null }, 'PARTIAL-candidate'],
    ['selected on another model, served on hop 1\'s', { selectedModel: OTHER_MODEL }, 'PARTIAL-candidate'],
    ['fell back to hop 1\'s model', { selectedModel: OTHER_MODEL, activeModel: HOP1_MODEL }, 'PARTIAL-candidate'],
    ['no delegate session row', { selectedModel: null }, 'PARTIAL-candidate'],
    ['active fallback to another model', { activeModel: OTHER_MODEL }, 'FAIL-candidate'],
  ]) {
    assert.equal((await fire(change)).verdict, expected, name);
  }
});

test('the manifest is a leg of R-CD-MODEL-DEFAULT, not a row of its own', () => {
  const manifest = JSON.parse(readFileSync(path.join(root, 'manifests', 'r-cd-model-default-bracket.json'), 'utf8'));
  assert.equal(manifest.supplementalTo, 'R-CD-MODEL-DEFAULT');
  assert.deepEqual(manifest.invocation.forms, ['bracket-token-no-model']);
  assert.equal(manifest.invocation.model, undefined);
  assert.match(manifest.review.notes, /not an additional required row/);
  assert.match(manifest.review.notes, /both reviewed for the same product commit/);
});
