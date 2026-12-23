// R-HB-DELIVERY (docs#638): the scratch-channel guard, the per-case grade and
// the scenario against a scripted gateway and destination reader. Every id,
// account and channel here is a synthetic placeholder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HB_CASES,
  HB_FIRE_ACK,
  HB_FIRE_ACK_ENV,
  HB_SCRATCH_CONFIG_ENV,
  HB_SCRATCH_CONFIG_SCHEMA,
  ROUTE_CHANGED_TEXT,
  cleanupVerified,
  gradeHbCase,
  gradeTransition,
  gradeHbDelivery,
  resolveScratchDeliveryConfig,
} from '../lib/hb-delivery.mjs';
import { extractEvidence } from '../scripts/extract-k6-evidence.mjs';
import { runK6Scenario } from './helpers/k6-node-runtime.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = mkdtempSync(path.join(tmpdir(), 'hb-delivery-'));
const READER_TOKEN = 'hb-reader-fixture-token';
const SENDER_AUTHOR = 'scratch-sender-author-fixture';
const CHANNEL = 'scratch-channel-fixture';

const MUTATIONS = {
  omittedToDefault: { method: 'fixture.route.mutate', params: { id: '{{jobId}}', change: 'omitted-to-default' }, verified: true },
  defaultToOmitted: { method: 'fixture.route.mutate', params: { id: '{{jobId}}', change: 'default-to-omitted' }, verified: true },
  changedAccount: { method: 'fixture.route.mutate', params: { id: '{{jobId}}', change: 'account' }, verified: true },
  changedRecipient: { method: 'fixture.route.mutate', params: { id: '{{jobId}}', change: 'recipient' }, verified: true },
  changedChannel: { method: 'fixture.route.mutate', params: { id: '{{jobId}}', change: 'channel' }, verified: true },
  changedThread: { method: 'fixture.route.mutate', params: { id: '{{jobId}}', change: 'thread' }, verified: true },
};

function baseConfig(overrides = {}) {
  return {
    schema: HB_SCRATCH_CONFIG_SCHEMA,
    scratchOnly: true,
    ownerGo: 'owner go recorded for the scratch channel (fixture)',
    channel: 'discord',
    to: `channel:${CHANNEL}`,
    senderAccountId: 'scratch-sender-fixture',
    deliverySessionKey: 'agent:main:hb-delivery-fixture',
    reader: { tokenEnv: 'HB_READER_TOKEN', expectedAuthorId: SENDER_AUTHOR, apiBase: 'https://reader.invalid/api/v10' },
    runWaitSeconds: 30,
    readbackSeconds: 15,
    ...overrides,
  };
}

let configCount = 0;
function writeConfig(config) {
  configCount += 1;
  const file = path.join(scratch, `scratch-${configCount}.json`);
  writeFileSync(file, `${JSON.stringify(config)}\n`);
  return file;
}

function fireEnv(configFile, extra = {}) {
  return { [HB_SCRATCH_CONFIG_ENV]: configFile, [HB_FIRE_ACK_ENV]: HB_FIRE_ACK, HB_READER_TOKEN: READER_TOKEN, ...extra };
}

const readText = (file) => readFileSync(file, 'utf8');

// --- guard -------------------------------------------------------------------

test('guard: no scratch config, no fire', () => {
  const result = resolveScratchDeliveryConfig({ env: {}, readText });
  assert.equal(result.ok, false);
  assert.match(result.reason, /OPENCLAW_HB_SCRATCH_CONFIG is not set/);
});

test('guard: a config without the exact fire acknowledgement does not fire', () => {
  const file = writeConfig(baseConfig());
  for (const ack of [undefined, '', 'yes', `${HB_FIRE_ACK} `]) {
    const result = resolveScratchDeliveryConfig({ env: { ...fireEnv(file), [HB_FIRE_ACK_ENV]: ack }, readText });
    assert.equal(result.ok, false, String(ack));
    assert.match(result.reason, /OPENCLAW_HB_SCRATCH_FIRE_ACK must be exactly/);
  }
});

test('guard: each missing scratch field refuses', () => {
  const cases = [
    [{ schema: 'other' }, /schema must be/],
    [{ scratchOnly: false }, /scratchOnly: true/],
    [{ ownerGo: '' }, /ownerGo/],
    [{ channel: 'slack' }, /channel must be "discord"/],
    [{ to: 'user:someone' }, /channel:<scratch channel>/],
    [{ senderAccountId: '' }, /senderAccountId/],
    [{ deliverySessionKey: undefined }, /deliverySessionKey/],
    [{ reader: { tokenEnv: 'HB_READER_TOKEN' } }, /expectedAuthorId/],
  ];
  for (const [override, reason] of cases) {
    const result = resolveScratchDeliveryConfig({ env: fireEnv(writeConfig(baseConfig(override))), readText });
    assert.equal(result.ok, false, JSON.stringify(override));
    assert.match(result.reason, reason);
  }
  const noToken = resolveScratchDeliveryConfig({ env: { ...fireEnv(writeConfig(baseConfig())), HB_READER_TOKEN: '' }, readText });
  assert.match(noToken.reason, /reader\.tokenEnv/);
  const unreadable = resolveScratchDeliveryConfig({ env: fireEnv(path.join(scratch, 'absent.json')), readText });
  assert.match(unreadable.reason, /unreadable or not JSON/);
  assert.doesNotMatch(unreadable.reason, /absent\.json|scratch-/, 'the refusal names no path');
});

test('guard: only cases with a verified mutation are built', () => {
  const plain = resolveScratchDeliveryConfig({ env: fireEnv(writeConfig(baseConfig())), readText });
  assert.equal(plain.ok, true);
  assert.deepEqual(plain.cases.filter((c) => c.built).map((c) => c.id), ['unchanged-named-account']);
  const unverified = resolveScratchDeliveryConfig({
    env: fireEnv(writeConfig(baseConfig({ mutations: { ...MUTATIONS, changedThread: { ...MUTATIONS.changedThread, verified: false } } }))),
    readText,
  });
  assert.deepEqual(unverified.cases.filter((c) => !c.built).map((c) => c.id), ['changed-thread']);
});

// --- per-case grade ----------------------------------------------------------

const finished = (status, extra = {}) => ({ finished: true, status, deliveryStatus: status === 'ok' ? 'delivered' : 'not-delivered', ...extra });
const read = (found, complete = true) => ({ complete, found, authorMatches: found, channelMatches: found });

test('grade: a positive passes only on the destination read-back', () => {
  assert.equal(gradeHbCase({ id: 'p', kind: 'positive', built: true, run: finished('ok'), readback: read(true) }).outcome, 'pass');
  const deliveredOnly = gradeHbCase({ id: 'p', kind: 'positive', built: true, run: finished('ok'), readback: read(false) });
  assert.equal(deliveredOnly.outcome, 'fail');
  assert.match(deliveredOnly.reason, /says delivered, but a complete read-back/);
  assert.equal(gradeHbCase({ id: 'p', kind: 'positive', built: true, run: finished('ok'), readback: read(false, false) }).outcome, 'unproven');
  const wrongAuthor = gradeHbCase({ id: 'p', kind: 'positive', built: true, run: finished('ok'), readback: { complete: true, found: true, authorMatches: false, channelMatches: true } });
  assert.equal(wrongAuthor.outcome, 'fail');
  const refused = gradeHbCase({ id: 'p', kind: 'positive', built: true, run: finished('error', { error: `${ROUTE_CHANGED_TEXT}; inspect the run` }), readback: read(false) });
  assert.equal(refused.outcome, 'fail');
  assert.match(refused.reason, /route-changed refusal/);
});

test('grade: a refusal passes only with the guard text, no delivery and a complete read-back', () => {
  const guardError = `${ROUTE_CHANGED_TEXT}; inspect the run and retry with the current destination`;
  assert.equal(gradeHbCase({ id: 'r', kind: 'refusal', built: true, run: finished('error', { error: guardError }), readback: read(false) }).outcome, 'pass');
  assert.equal(gradeHbCase({ id: 'r', kind: 'refusal', built: true, run: finished('error', { error: guardError }), readback: read(false, false) }).outcome, 'unproven');
  assert.equal(gradeHbCase({ id: 'r', kind: 'refusal', built: true, run: finished('error', { error: 'something else' }), readback: read(false) }).outcome, 'fail');
  assert.equal(gradeHbCase({ id: 'r', kind: 'refusal', built: true, run: finished('error', { error: guardError }), readback: read(true) }).outcome, 'fail');
  assert.equal(gradeHbCase({ id: 'r', kind: 'refusal', built: true, run: { ...finished('error', { error: guardError }), deliveryStatus: 'delivered' }, readback: read(false) }).outcome, 'fail');
  assert.equal(gradeHbCase({ id: 'r', kind: 'refusal', built: true, mutationOk: false, run: finished('ok'), readback: read(true) }).outcome, 'unproven');
  assert.equal(gradeHbCase({ id: 'r', kind: 'refusal', built: true, run: { finished: false }, readback: read(false) }).outcome, 'unproven');
});

// 🩸's P1 (docs#639): an acknowledged mutation is not a changed route.
const T0 = 1_800_000_000_000;
const NAMED = { channel: 'discord', to: 'channel:x', accountId: 'named' };
const OMITTED = { channel: 'discord', to: 'channel:x' };
const DEFAULT = { channel: 'discord', to: 'channel:x', accountId: 'default' };
const ordered = (before = OMITTED, after = DEFAULT) => ({ before, after, runAtMs: T0, mutationSentAtMs: T0 + 10, afterObservedAtMs: T0 + 20, deliveredAtMs: T0 + 5000 });
const cleaned = { required: true, removeOk: true, removedFlag: true, absentAfter: true };

test('transition: stored-changed only with a raw route change, ordered run start < mutation sent and read-back < delivered', () => {
  assert.equal(gradeTransition(ordered()).state, 'stored-changed');
  assert.equal(gradeTransition(ordered(DEFAULT, OMITTED)).state, 'stored-changed');
  assert.equal(gradeTransition(ordered(OMITTED, { ...OMITTED })).state, 'noop', 'acknowledged, nothing changed');
  assert.equal(gradeTransition(null).state, 'unobserved');
  assert.equal(gradeTransition({ ...ordered(), after: null }).state, 'unobserved');
  assert.equal(gradeTransition({ ...ordered(), runAtMs: null }).state, 'unordered');
  assert.equal(gradeTransition({ ...ordered(), runAtMs: T0 + 10 }).state, 'unordered', 'run start not before the mutation');
  assert.equal(gradeTransition({ ...ordered(), deliveredAtMs: T0 + 20 }).state, 'unordered', 'delivery not after the changed read-back');
  // omitted and "default" are the same route to the fixed guard but different raw routes here.
  assert.notEqual(JSON.stringify(OMITTED), JSON.stringify(DEFAULT));
});

// 🩸's re-review at 0bd5026e: a changed stored route and that ordering do not place the
// mutation between the two resolutions beforeDeliver compares, so these cases never PASS.
test('grade: a positive with a mutation is capped (never PASS); a no-op mutation FAILs', () => {
  const base = { id: 'omitted-to-default', kind: 'positive', built: true, mutationOk: true, run: finished('ok'), readback: read(true) };
  const capped = gradeHbCase({ ...base, transition: ordered() });
  assert.equal(capped.outcome, 'capped');
  assert.match(capped.reason, /no same-run evidence/);
  assert.equal(gradeHbDelivery([{ ...base, transition: ordered() }]).cases[1].outcome, 'capped');
  const noop = gradeHbCase({ ...base, transition: ordered(OMITTED, OMITTED) });
  assert.equal(noop.outcome, 'fail');
  assert.match(noop.reason, /acknowledged but the stored route did not change/);
  assert.equal(gradeHbCase({ ...base }).outcome, 'unproven', 'no transition recorded');
  assert.equal(gradeHbCase({ ...base, transition: { ...ordered(), runAtMs: T0 + 50 } }).outcome, 'unproven', 'mutation before the run started');
  // the unchanged case has no mutation and needs no transition
  assert.equal(gradeHbCase({ ...base, id: 'unchanged-named-account' }).outcome, 'pass');
});

test('grade: cleanup is part of the verdict (🩸 P2)', () => {
  assert.equal(cleanupVerified(cleaned).ok, true);
  assert.equal(cleanupVerified({ required: false }).ok, true);
  assert.match(cleanupVerified({ ...cleaned, removeOk: false }).reason, /rejected/);
  assert.match(cleanupVerified({ ...cleaned, removedFlag: false }).reason, /removed:false/);
  assert.match(cleanupVerified({ ...cleaned, absentAfter: false }).reason, /did not confirm/);
  assert.match(cleanupVerified({ ...cleaned, absentAfter: null }).reason, /did not confirm/);
  const passing = { id: 'unchanged-named-account', kind: 'positive', built: true, run: finished('ok'), readback: read(true) };
  assert.equal(gradeHbCase({ ...passing, cleanup: cleaned }).outcome, 'pass');
  const left = gradeHbCase({ ...passing, cleanup: { ...cleaned, removedFlag: false } });
  assert.equal(left.outcome, 'fail');
  assert.match(left.reason, /removed:false/);
  const guardError = `${ROUTE_CHANGED_TEXT}; inspect the run`;
  const refusal = gradeHbCase({ id: 'changed-recipient', kind: 'refusal', built: true, run: finished('error', { error: guardError }), readback: read(false, false), cleanup: { ...cleaned, removeOk: false } });
  assert.equal(refusal.outcome, 'fail', 'an unproven case with a job left behind is FAIL');
});

test('grade: the row is never PASS with an unbuilt case', () => {
  assert.equal(gradeHbDelivery([]).verdict, 'HONEST-LIMIT-candidate');
  const onlyUnchanged = gradeHbDelivery([{ id: 'unchanged-named-account', kind: 'positive', built: true, run: finished('ok'), readback: read(true) }]);
  assert.equal(onlyUnchanged.verdict, 'HONEST-LIMIT-candidate');
  assert.equal(onlyUnchanged.redCaseBuilt, false);
  const guardError = ROUTE_CHANGED_TEXT;
  const all = HB_CASES.map((c) => (c.kind === 'positive'
    ? { id: c.id, kind: c.kind, built: true, run: finished('ok'), readback: read(true), transition: c.mutation ? ordered() : null, cleanup: cleaned }
    : { id: c.id, kind: c.kind, built: true, run: finished('error', { error: guardError }), readback: read(false), cleanup: cleaned }));
  // The mutation positives are capped, so even a perfect run is HONEST-LIMIT; nothing else holds it back.
  const perfect = gradeHbDelivery(all);
  assert.equal(perfect.verdict, 'HONEST-LIMIT-candidate');
  assert.deepEqual(perfect.cases.filter((c) => c.outcome !== 'pass').map((c) => [c.id, c.outcome]), [['omitted-to-default', 'capped'], ['default-to-omitted', 'capped']]);
  assert.equal(gradeHbDelivery(all.map((r, i) => (i === 3 ? { ...r, readback: read(false, false) } : r))).verdict, 'PARTIAL-candidate');
  assert.equal(gradeHbDelivery(all.map((r, i) => (i === 1 ? { ...r, readback: read(false) } : r))).verdict, 'FAIL-candidate');
  assert.equal(gradeHbDelivery(all.map((r, i) => (i === 1 ? { ...r, transition: null } : r))).verdict, 'PARTIAL-candidate');
  assert.equal(gradeHbDelivery(all.map((r, i) => (i === 0 ? { ...r, cleanup: { ...cleaned, removeOk: false } } : r))).verdict, 'FAIL-candidate');
});

// --- scenario ----------------------------------------------------------------

const scenarioPath = path.join(root, 'scenarios', 'r-hb-delivery.js');
const gatewayEnv = { OPENCLAW_GATEWAY_TOKEN: 'hb-gateway-fixture-token', OPENCLAW_GATEWAY_WS: 'ws://127.0.0.1:1', OPENCLAW_CANDIDATE_SHA: 'e'.repeat(40) };

function noGateway(seen) {
  return (frame) => {
    seen.push(frame);
    return [];
  };
}

test('scenario: without the scratch config it throws before any socket or HTTP request', async () => {
  for (const env of [gatewayEnv, { ...gatewayEnv, [HB_SCRATCH_CONFIG_ENV]: writeConfig(baseConfig()), HB_READER_TOKEN: READER_TOKEN }]) {
    const frames = [];
    const httpCalls = [];
    await assert.rejects(
      runK6Scenario({ scenarioPath, env, gateway: noGateway(frames), http: (url) => { httpCalls.push(url); return { status: 500 }; } }),
      /R-HB-DELIVERY refused to fire/,
    );
    assert.deepEqual(frames, [], 'no gateway frame');
    assert.deepEqual(httpCalls, [], 'no destination read');
  }
});

/**
 * A scripted product: cron.add stores the job's route; the configured
 * mutation changes it; cron.run delivers to the destination when the route at
 * run time matches the stored one as the fixed guard compares it (omitted and
 * "default" equal), and otherwise records the route-changed refusal.
 * `liar` reports delivered without posting anything; `red` compares accountId
 * raw, as before the fix (openclaw 8e3278a0). 🩸's controls (docs#639):
 * `noopMutation` acknowledges the mutation and changes nothing;
 * `remove` 'reject' | 'removed-false' | 'lies' leaves the job behind
 * (rejected, ok with removed:false, or ok with removed:true while cron.get
 * still finds it). The run is dated 1 s before cron.run answers and the
 * reply 5 s after, as an agent turn would; `runStartsLate` dates the run
 * after the mutation, `deliveredEarly` dates the reply before the read-back.
 * `storedOnly` (🩸's re-review control at 0bd5026e) changes what cron.get
 * reads back while the resolved route the run compares stays unchanged.
 */
function product({ liar = false, refuseMutation = false, red = false, noopMutation = false, storedOnly = false, remove = 'ok', runStartsLate = false, deliveredEarly = false } = {}) {
  const jobs = new Map();
  const destination = [];
  let nextId = 5000;
  const post = (content) => destination.push({
    id: String((nextId += 1)), content, channel_id: CHANNEL, author: { id: SENDER_AUTHOR },
    timestamp: new Date(Date.now() + (deliveredEarly ? -60_000 : 5000)).toISOString(),
  });
  const notFound = (frame, id) => [{ type: 'res', id: frame.id, ok: false, error: { code: 'INVALID_REQUEST', message: `cron job not found: ${id}. List automations and retry with a current job id.` } }];
  post('an older message before the anchor');
  const gateway = (frame) => {
    if (frame?.type !== 'req') return [];
    const ok = (payload) => [{ type: 'res', id: frame.id, ok: true, payload }];
    const p = frame.params || {};
    switch (frame.method) {
      case 'connect': return ok({ type: 'hello-ok', features: { methods: [] } });
      case 'cron.add': {
        const id = `job-${jobs.size + 1}`;
        const nonce = /HB-DELIVERY (\S+)/.exec(p.payload.message)[1];
        jobs.set(id, { stored: p.delivery, runtime: { ...p.delivery }, shown: null, nonce, runs: [], runAtMs: null });
        return ok({ id });
      }
      case 'cron.get': {
        const job = jobs.get(p.id);
        return job ? ok({ id: p.id, delivery: { ...(job.shown || job.runtime) } }) : notFound(frame, p.id);
      }
      case 'cron.run': {
        jobs.get(p.id).runAtMs = Date.now() + (runStartsLate ? 60_000 : -1000);
        return ok({ ok: true, ran: true, runId: `run-${p.id}` });
      }
      case 'fixture.route.mutate': {
        if (refuseMutation) return [{ type: 'res', id: frame.id, ok: false, error: { code: 'INVALID_REQUEST', message: 'no' } }];
        const job = jobs.get(p.id);
        if (noopMutation) return ok({ ok: true });
        if (storedOnly) job.shown = { ...job.runtime };
        const r = storedOnly ? job.shown : job.runtime;
        if (p.change === 'omitted-to-default') r.accountId = 'default';
        if (p.change === 'default-to-omitted') delete r.accountId;
        if (p.change === 'account') r.accountId = 'another-account-fixture';
        if (p.change === 'recipient') r.to = 'channel:another-channel-fixture';
        if (p.change === 'channel') r.channel = 'telegram';
        if (p.change === 'thread') r.threadId = 'another-thread-fixture';
        return ok({ ok: true });
      }
      case 'cron.runs': {
        const job = jobs.get(p.id);
        if (!job.runs.length) {
          const a = job.stored;
          const b = job.runtime;
          const same = a.channel === b.channel && a.to === b.to && (red ? a.accountId === b.accountId : (a.accountId ?? 'default') === (b.accountId ?? 'default')) && (a.threadId ?? null) === (b.threadId ?? null);
          if (same && !liar) post(`HB-DELIVERY ${job.nonce}`);
          job.runs.push(same
            ? { action: 'finished', status: 'ok', deliveryStatus: 'delivered', runId: `run-${p.id}`, runAtMs: job.runAtMs }
            : { action: 'finished', status: 'error', error: `${ROUTE_CHANGED_TEXT}; inspect the run and retry with the current destination`, deliveryStatus: 'not-delivered', runId: `run-${p.id}`, runAtMs: job.runAtMs });
          return ok({ entries: [] }); // first poll: still running
        }
        return ok({ entries: job.runs });
      }
      case 'cron.remove': {
        if (remove === 'reject') return [{ type: 'res', id: frame.id, ok: false, error: { code: 'INVALID_REQUEST', message: 'remove refused (fixture)' } }];
        if (remove === 'removed-false') return ok({ ok: true, removed: false });
        if (remove === 'lies') return ok({ ok: true, removed: true });
        return ok({ ok: true, removed: jobs.delete(p.id) });
      }
      default: return [{ type: 'res', id: frame.id, ok: false, error: { code: 'INVALID_REQUEST', message: frame.method } }];
    }
  };
  const http = (url, params) => {
    assert.equal(params.headers.Authorization, `Bot ${READER_TOKEN}`);
    const u = new URL(url);
    assert.equal(u.pathname, `/api/v10/channels/${CHANNEL}/messages`);
    const after = u.searchParams.get('after');
    const newestFirst = [...destination].reverse();
    const body = after === null ? newestFirst.slice(0, Number(u.searchParams.get('limit'))) : newestFirst.filter((m) => Number(m.id) > Number(after));
    return { status: 200, json: () => body };
  };
  return { gateway, http, jobs };
}

async function fire(config, productOptions) {
  const scripted = product(productOptions);
  const { log } = await runK6Scenario({ scenarioPath, env: { ...gatewayEnv, ...fireEnv(writeConfig(config)) }, gateway: scripted.gateway, http: scripted.http });
  const records = extractEvidence(log);
  return { log, evidence: records[records.length - 1], verdict: /\[R-HB-DELIVERY\] VERDICT: ([A-Z-]+-candidate)/.exec(log)?.[1], jobs: scripted.jobs };
}

test('scenario: every case built and the fixed guard behaving: HONEST-LIMIT (mutation positives capped), jobs cleaned up, output public-safe', async () => {
  const { log, evidence, verdict, jobs } = await fire(baseConfig({ mutations: MUTATIONS }));
  assert.equal(verdict, 'HONEST-LIMIT-candidate', JSON.stringify(evidence?.grade, null, 2));
  assert.deepEqual(evidence.grade.cases.map((c) => c.outcome), HB_CASES.map((c) => (c.kind === 'positive' && c.mutation ? 'capped' : 'pass')));
  assert.equal(jobs.size, 0, 'every job removed');
  assert.equal(evidence.cleanup.length, HB_CASES.length);
  assert.ok(evidence.cleanup.every((c) => c.verified && c.absent_after === true));
  const transitions = evidence.cases.filter((c) => c.transition);
  // positives: stored route changed (capped, not proven); refusals have no delivered message to order against, but the route did change
  assert.deepEqual(transitions.filter((c) => c.kind === 'positive').map((c) => c.transition.state), ['stored-changed', 'stored-changed']);
  assert.ok(transitions.every((c) => c.transition.route_before_fingerprint && c.transition.route_before_fingerprint !== c.transition.route_after_fingerprint));
  assert.deepEqual(transitions.slice(0, 2).map((c) => [c.transition.account_before, c.transition.account_after]), [['omitted', 'default'], ['default', 'omitted']]);
  for (const secret of [READER_TOKEN, 'hb-gateway-fixture-token', CHANNEL, SENDER_AUTHOR, 'scratch-sender-fixture', 'job-1', 'run-job-1']) {
    assert.ok(!log.includes(secret), `${secret} leaked into the output`);
  }
});

test('scenario: the RED guard (raw accountId compare) FAILs omitted-to-default and default-to-omitted', async () => {
  const { verdict, evidence } = await fire(baseConfig({ mutations: MUTATIONS }), { red: true });
  assert.equal(verdict, 'FAIL-candidate');
  const failed = evidence.grade.cases.filter((c) => c.outcome === 'fail').map((c) => c.id);
  assert.deepEqual(failed, ['omitted-to-default', 'default-to-omitted']);
  assert.match(evidence.grade.cases[1].reason, /route-changed refusal/);
});

// 🩸's controls (docs#639 review, 22:07Z): before the fix all seven of these PASSed.
test('scenario P1 control: RED comparator with no-op mutations is never PASS; the no-op positives FAIL', async () => {
  const { verdict, evidence } = await fire(baseConfig({ mutations: MUTATIONS }), { red: true, noopMutation: true });
  assert.equal(verdict, 'FAIL-candidate');
  const byId = Object.fromEntries(evidence.grade.cases.map((c) => [c.id, c]));
  for (const id of ['omitted-to-default', 'default-to-omitted']) {
    assert.equal(byId[id].outcome, 'fail', id);
    assert.match(byId[id].reason, /acknowledged but the stored route did not change/);
  }
  for (const id of ['changed-named-account', 'changed-recipient', 'changed-channel', 'changed-thread']) assert.equal(byId[id].outcome, 'fail', id);
  assert.equal(byId['unchanged-named-account'].outcome, 'pass');
});

test('scenario P1 control: a no-op mutation under the FIXED comparator still FAILs the positives', async () => {
  const { verdict, evidence } = await fire(baseConfig({ mutations: { omittedToDefault: MUTATIONS.omittedToDefault, defaultToOmitted: MUTATIONS.defaultToOmitted } }), { noopMutation: true });
  assert.equal(verdict, 'FAIL-candidate');
  assert.deepEqual(evidence.grade.cases.filter((c) => c.outcome === 'fail').map((c) => c.id), ['omitted-to-default', 'default-to-omitted']);
});

test('scenario P1 control (re-review): stored route changed, resolved route unchanged, RED comparator: no case passes on the change', async () => {
  const { verdict, evidence } = await fire(baseConfig({ mutations: MUTATIONS }), { red: true, storedOnly: true });
  assert.notEqual(verdict, 'PASS-candidate');
  assert.equal(verdict, 'FAIL-candidate', 'the refusal controls see no refusal');
  const byId = Object.fromEntries(evidence.grade.cases.map((c) => [c.id, c]));
  assert.equal(byId['omitted-to-default'].outcome, 'capped');
  assert.equal(byId['default-to-omitted'].outcome, 'capped');
  // positives alone: never PASS either
  const positives = await fire(baseConfig({ mutations: { omittedToDefault: MUTATIONS.omittedToDefault, defaultToOmitted: MUTATIONS.defaultToOmitted } }), { red: true, storedOnly: true });
  assert.equal(positives.verdict, 'HONEST-LIMIT-candidate');
});

test('scenario P1: a mutation sent before the run started, or a reply dated before the read-back, leaves the case unproven', async () => {
  const positives = { omittedToDefault: MUTATIONS.omittedToDefault, defaultToOmitted: MUTATIONS.defaultToOmitted };
  for (const option of [{ runStartsLate: true }, { deliveredEarly: true }]) {
    const { verdict, evidence } = await fire(baseConfig({ mutations: positives }), option);
    assert.equal(verdict, 'PARTIAL-candidate', JSON.stringify(option));
    const outcomes = evidence.grade.cases.filter((c) => c.id === 'omitted-to-default' || c.id === 'default-to-omitted');
    assert.deepEqual(outcomes.map((c) => c.outcome), ['unproven', 'unproven']);
    assert.ok(outcomes.every((c) => /not sent after the run started|not observed before the delivered message/.test(c.reason)));
  }
});

test('scenario P2 control: a rejected, removed:false or lying cron.remove FAILs the row and the job read-back shows it', async () => {
  for (const remove of ['reject', 'removed-false', 'lies']) {
    const { verdict, evidence, jobs } = await fire(baseConfig({ mutations: MUTATIONS }), { remove });
    assert.equal(verdict, 'FAIL-candidate', remove);
    assert.equal(jobs.size, HB_CASES.length, `${remove}: every job left behind`);
    assert.ok(evidence.grade.cases.every((c) => c.outcome === 'fail'), remove);
    assert.ok(evidence.cleanup.every((c) => c.verified === false && c.absent_after === false), remove);
  }
});

test('scenario: no mutation configured: only the unchanged case runs and the row is HONEST-LIMIT', async () => {
  const { evidence, verdict } = await fire(baseConfig());
  assert.equal(verdict, 'HONEST-LIMIT-candidate');
  assert.deepEqual(evidence.cases.map((c) => c.id), ['unchanged-named-account']);
  assert.equal(evidence.grade.redCaseBuilt, false);
});

test('scenario: cron.runs saying delivered with nothing at the destination is FAIL', async () => {
  const { verdict, evidence } = await fire(baseConfig(), { liar: true });
  assert.equal(verdict, 'FAIL-candidate');
  assert.match(evidence.grade.cases[0].reason, /says delivered/);
});

test('scenario: a rejected route mutation leaves the case unproven, not passed or failed', async () => {
  const { verdict, evidence } = await fire(baseConfig({ mutations: { changedAccount: MUTATIONS.changedAccount } }), { refuseMutation: true });
  assert.equal(verdict, 'PARTIAL-candidate');
  assert.equal(evidence.grade.cases.find((c) => c.id === 'changed-named-account').outcome, 'unproven');
});

test('manifest: orchestration-required, human-confirmed, and live-run-guard refuses it', async () => {
  const manifest = JSON.parse(readFileSync(path.join(root, 'manifests', 'r-hb-delivery.json'), 'utf8'));
  assert.equal(manifest.liveRunSafety.classification, 'orchestration-required');
  assert.equal(manifest.liveRunSafety.requiresHumanConfirmation, true);
  assert.equal(manifest.invocation.fireAck, HB_FIRE_ACK);
  assert.deepEqual(manifest.invocation.cases, HB_CASES.map((c) => c.id));
  assert.match(manifest.scenario.notes, /NOT FIREABLE WITHOUT A SCRATCH CHANNEL/);
  const { spawnSync } = await import('node:child_process');
  const guard = spawnSync(process.execPath, [path.join(root, 'scripts', 'live-run-guard.mjs'), '--manifest', path.join(root, 'manifests', 'r-hb-delivery.json')], {
    env: { PATH: process.env.PATH, OPENCLAW_GATEWAY_TOKEN: 'x', OPENCLAW_CANDIDATE_SHA: 'e'.repeat(40) },
    encoding: 'utf8',
  });
  assert.notEqual(guard.status, 0);
  assert.match(`${guard.stdout}${guard.stderr}`, /orchestration-required is not directly runnable/);
});

test('evidence-writer refuses R-HB-DELIVERY', () => {
  const source = readFileSync(path.join(root, 'scripts', 'evidence-writer.mjs'), 'utf8');
  assert.match(source, /String\(args\.row\)\.toUpperCase\(\) === 'R-HB-DELIVERY'/);
});
