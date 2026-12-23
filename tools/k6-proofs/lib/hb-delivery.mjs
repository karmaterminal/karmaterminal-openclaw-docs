// R-HB-DELIVERY: scheduled (cron/heartbeat) delivery survives the queue-time
// vs run-time route recheck, and a real route change is still refused
// (docs#638, openclaw-bootstrap#1974; product guard src/cron/session-run.ts:167-203).
//
// The fix compares `(accountId ?? DEFAULT_ACCOUNT_ID)` on both sides
// (session-run.ts:194-195); before it, an omitted account at queue time and
// an explicit "default" at run time refused a delivery that was going to the
// same place. A `delivered` status is not delivery: PASS needs the nonce read
// back from the destination channel by an independent reader (🩸's ruling on
// docs#638; 🌻's finding 3).
//
// This module owns two things, both pure:
//
// 1. resolveScratchDeliveryConfig(): the row cannot fire without an explicit,
//    non-public scratch-channel config AND an explicit fire acknowledgement.
//    The isolated proof launcher strips every channel, so delivery needs a
//    scratch Discord account and channel added on purpose, with the owner's
//    go; that config never enters the repository. Without it the scenario
//    opens no socket and sends nothing.
//
// 2. gradeHbDelivery(): per-case and row grades.
//    - a positive case PASSes only when the run finished ok AND the reader
//      found the case's nonce in the destination channel (or thread), from
//      the scratch sender, after the anchor taken before the fire;
//    - a positive case with a route mutation is CAPPED, never PASS (🩸's P1
//      on docs#639, re-review at 0bd5026e). The guard compares two resolved
//      targets inside one run: the run-start resolution and the
//      beforeDeliver recheck. Nothing outside the product observes either.
//      Two things are necessary but not sufficient: a changed stored route
//      (cron.get before and after the mutation), and the order runAtMs <
//      mutation sent < read-back < delivered message. The mutation can still
//      land after the recheck and before the message. So the transition gate
//      rules out only two things. A mutation acknowledged with the stored
//      route unchanged FAILs (the no-op), and a visibly misordered one stays
//      unproven. Everything else is capped, and the row is
//      HONEST-LIMIT-candidate at best. A refusal on these cases (the RED)
//      shows the guard fired in that run. On its own it does not attribute
//      the refusal, or the original heartbeat failure, to the account
//      mismatch (🩸, 46f92463);
//    - cleanup is part of the verdict (🩸's P2): every scheduled job must be
//      removed (cron.remove ok, removed not false) AND a cron.get read-back
//      must answer "not found"; anything else FAILs the case;
//    - a refusal control PASSes only when the run error carries the guard
//      text, deliveryStatus is not "delivered", AND a complete bounded
//      read-back of the destination found no nonce (absence of output alone
//      proves nothing);
//    - a case whose route change has no configured, verified mechanism is
//      "not-built". The row is then HONEST-LIMIT-candidate, never PASS.
//    Row: any failed case FAIL-candidate; else any unproven case
//    PARTIAL-candidate; else any not-built or capped case
//    HONEST-LIMIT-candidate; else PASS-candidate.
//
// Outputs are public-safe: ids are never echoed, only fingerprints computed
// by the caller.
//
// k6 and Node compatible: no k6 or Node imports.

export const HB_ROW = 'R-HB-DELIVERY';
export const HB_SCRATCH_CONFIG_SCHEMA = 'openclaw.k6.hb-scratch-delivery.v1';
export const HB_SCRATCH_CONFIG_ENV = 'OPENCLAW_HB_SCRATCH_CONFIG';
export const HB_FIRE_ACK_ENV = 'OPENCLAW_HB_SCRATCH_FIRE_ACK';
/** The exact acknowledgement an operator sets once the owner has said yes for this scratch channel. */
export const HB_FIRE_ACK = 'scratch-channel-only-owner-go-recorded';
/** The product's refusal text (src/cron/session-run.ts:200 at openclaw e8a8cb11). */
export const ROUTE_CHANGED_TEXT = 'Automation delivery policy or route changed while queued';

/**
 * The cases (🌻's finding 3). `route` is what the job stores at cron.add;
 * `mutation` names the configured change applied while the run is queued.
 * A case whose mutation the config does not supply is not built.
 */
export const HB_CASES = Object.freeze([
  Object.freeze({ id: 'unchanged-named-account', kind: 'positive', route: 'named', mutation: null }),
  Object.freeze({ id: 'omitted-to-default', kind: 'positive', route: 'omitted', mutation: 'omittedToDefault', red: true }),
  Object.freeze({ id: 'default-to-omitted', kind: 'positive', route: 'default', mutation: 'defaultToOmitted' }),
  Object.freeze({ id: 'changed-named-account', kind: 'refusal', route: 'named', mutation: 'changedAccount' }),
  Object.freeze({ id: 'changed-recipient', kind: 'refusal', route: 'named', mutation: 'changedRecipient' }),
  Object.freeze({ id: 'changed-channel', kind: 'refusal', route: 'named', mutation: 'changedChannel' }),
  Object.freeze({ id: 'changed-thread', kind: 'refusal', route: 'named', mutation: 'changedThread' }),
]);

function nonBlank(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function refuse(reason) {
  return { ok: false, reason, config: null };
}

/** One configured route mutation: a gateway RPC sent while the run is queued. */
function validMutation(value) {
  return value && typeof value === 'object' && nonBlank(value.method) &&
    value.params && typeof value.params === 'object' && !Array.isArray(value.params) &&
    value.verified === true;
}

/**
 * Decide whether the row may fire. `env` is k6's __ENV or process.env;
 * `readText(path)` reads the config (k6 open() at init, fs in Node).
 * Returns { ok, reason, config, cases } — `cases` marks each case built or not.
 */
export function resolveScratchDeliveryConfig({ env = {}, readText } = {}) {
  const configPath = env[HB_SCRATCH_CONFIG_ENV];
  if (!nonBlank(configPath)) {
    return refuse(`${HB_SCRATCH_CONFIG_ENV} is not set: R-HB-DELIVERY needs an explicit scratch Discord account and channel on the isolated proof gateway, and none is configured`);
  }
  if (env[HB_FIRE_ACK_ENV] !== HB_FIRE_ACK) {
    return refuse(`${HB_FIRE_ACK_ENV} must be exactly "${HB_FIRE_ACK}": set it only after the owner's go for this scratch channel is recorded`);
  }
  let config;
  try {
    config = JSON.parse(String(readText(configPath)));
  } catch (error) {
    return refuse(`the scratch config is unreadable or not JSON (${error && error.message ? 'parse/read error' : 'error'})`);
  }
  if (!config || typeof config !== 'object') return refuse('the scratch config is not an object');
  if (config.schema !== HB_SCRATCH_CONFIG_SCHEMA) return refuse(`the scratch config schema must be ${HB_SCRATCH_CONFIG_SCHEMA}`);
  if (config.scratchOnly !== true) return refuse('the scratch config must declare scratchOnly: true (a scratch channel, never a prince room)');
  if (!nonBlank(config.ownerGo)) return refuse('the scratch config must name the owner go it fires under (ownerGo)');
  if (config.channel !== 'discord') return refuse('the scratch config channel must be "discord"');
  if (!nonBlank(config.to) || !/^channel:\S+$/.test(config.to)) return refuse('the scratch config "to" must be channel:<scratch channel>');
  if (!nonBlank(config.senderAccountId)) return refuse('the scratch config must name the scratch sender account (senderAccountId)');
  if (!nonBlank(config.deliverySessionKey)) return refuse('the scratch config must name the disposable delivery session (deliverySessionKey)');
  const reader = config.reader || {};
  if (!nonBlank(reader.tokenEnv) || !nonBlank(env[reader.tokenEnv])) {
    return refuse('the destination reader needs its own bot token in the env var reader.tokenEnv names (a second bot, not the sender)');
  }
  if (!nonBlank(reader.expectedAuthorId)) return refuse('the reader must know the scratch sender\'s author id (reader.expectedAuthorId)');
  const mutations = config.mutations && typeof config.mutations === 'object' ? config.mutations : {};
  const cases = HB_CASES.map((c) => ({
    id: c.id,
    kind: c.kind,
    built: c.mutation === null || validMutation(mutations[c.mutation]),
  }));
  return { ok: true, reason: null, config, cases };
}

/** The destination the reader must search for a case: the thread when one is set. */
export function readbackChannelId(config) {
  const thread = config?.threadId;
  if (nonBlank(String(thread ?? ''))) return String(thread);
  return String(config?.to || '').replace(/^channel:/, '');
}

/** The raw route as the job stores it: omitted and "default" stay distinct here. */
export function rawRouteKey(delivery) {
  if (!delivery || typeof delivery !== 'object') return null;
  const field = (v) => (v === undefined || v === null || v === '' ? null : String(v));
  return JSON.stringify([field(delivery.channel), field(delivery.to), field(delivery.accountId), field(delivery.threadId)]);
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Transition evidence for a positive case with a mutation (🩸's P1):
 *   { before, after }            the job's delivery read back (cron.get) before and after the mutation
 *   { mutationSentAtMs }         when the mutation was sent: the earliest it can have applied
 *   { afterObservedAtMs }        when the changed route was read back: the latest it can have applied
 *   { runAtMs }                  the run's start (cron.runs runAtMs), when the route was snapshotted
 *   { deliveredAtMs }            the destination message's timestamp, after the pre-delivery recheck
 * Returns { state: 'stored-changed'|'noop'|'unobserved'|'unordered', reason }.
 * 'stored-changed' is necessary, never sufficient: it says nothing about the two resolutions the guard compares.
 */
export function gradeTransition(t) {
  if (!t || typeof t !== 'object') return { state: 'unobserved', reason: 'no route read-back around the mutation was recorded' };
  const before = rawRouteKey(t.before);
  const after = rawRouteKey(t.after);
  if (before === null || after === null) return { state: 'unobserved', reason: 'the job route was not read back both before and after the mutation' };
  if (before === after) return { state: 'noop', reason: 'the mutation was acknowledged but the stored route did not change' };
  if (![t.mutationSentAtMs, t.afterObservedAtMs, t.runAtMs, t.deliveredAtMs].every(finite)) {
    return { state: 'unordered', reason: 'the route changed, but the run start, mutation and delivery times were not all observed' };
  }
  if (!(t.runAtMs < t.mutationSentAtMs)) return { state: 'unordered', reason: 'the mutation was not sent after the run started, so the run may have snapshotted the changed route' };
  if (!(t.afterObservedAtMs < t.deliveredAtMs)) return { state: 'unordered', reason: 'the changed route was not observed before the delivered message, so the recheck may have seen the old route' };
  return { state: 'stored-changed', reason: null };
}

/**
 * Cleanup evidence (🩸's P2): { required, removeOk, removedFlag, absentAfter }.
 * Verified only when cron.remove answered ok, did not say removed:false, and a
 * cron.get read-back answered not found.
 */
export function cleanupVerified(cleanup) {
  if (!cleanup || cleanup.required !== true) return { ok: true, reason: null };
  if (cleanup.removeOk !== true) return { ok: false, reason: 'cron.remove was rejected; the job was left behind' };
  if (cleanup.removedFlag === false) return { ok: false, reason: 'cron.remove answered ok but removed:false; the job was left behind' };
  if (cleanup.absentAfter !== true) return { ok: false, reason: 'the job list read-back did not confirm the job is gone' };
  return { ok: true, reason: null };
}

/**
 * Grade one case result:
 *   { id, kind, built, mutationOk?, transition?, cleanup?,
 *     run: { finished, status, error, deliveryStatus },
 *     readback: { complete, found, authorMatches, channelMatches } }
 * `hasMutation` (default: from HB_CASES) says whether the case changes the route.
 * Returns { id, kind, outcome: 'pass'|'fail'|'unproven'|'capped'|'not-built', reason }.
 */
export function gradeHbCase(result = {}) {
  const graded = gradeHbCaseOutcome(result);
  if (graded.outcome === 'not-built') return graded;
  const cleanup = cleanupVerified(result.cleanup);
  if (cleanup.ok) return graded;
  return { ...graded, outcome: 'fail', reason: graded.outcome === 'fail' ? `${graded.reason}; ${cleanup.reason}` : cleanup.reason };
}

function caseHasMutation(result) {
  if (typeof result.hasMutation === 'boolean') return result.hasMutation;
  const spec = HB_CASES.find((c) => c.id === result.id);
  return Boolean(spec && spec.mutation);
}

function gradeHbCaseOutcome(result) {
  const base = { id: result.id, kind: result.kind };
  if (result.built !== true) return { ...base, outcome: 'not-built', reason: 'no verified mechanism is configured for this route change' };
  const run = result.run || {};
  const readback = result.readback || {};
  // A mutation the gateway rejected changed nothing: the case was not exercised.
  if (result.mutationOk === false) return { ...base, outcome: 'unproven', reason: 'the configured route change was rejected, so the case never ran against a changed route' };
  if (run.finished !== true) return { ...base, outcome: 'unproven', reason: 'the cron run never reported finished' };
  if (result.kind === 'positive') {
    if (run.status !== 'ok') return { ...base, outcome: 'fail', reason: `the run finished ${run.status || 'without a status'}${run.error && String(run.error).includes(ROUTE_CHANGED_TEXT) ? ' with the route-changed refusal' : ''}` };
    if (readback.found === true && readback.authorMatches === true && readback.channelMatches === true) {
      if (!caseHasMutation(result)) return { ...base, outcome: 'pass', reason: null };
      const transition = gradeTransition(result.transition);
      if (transition.state === 'stored-changed') return { ...base, outcome: 'capped', reason: 'delivered after an ordered stored-route change, but no same-run evidence shows that the two resolutions beforeDeliver compared differed (capped: unproved, never PASS)' };
      if (transition.state === 'noop') return { ...base, outcome: 'fail', reason: `delivered, but ${transition.reason}: the case never ran against a changed route` };
      return { ...base, outcome: 'unproven', reason: `delivered, but ${transition.reason}` };
    }
    if (readback.complete === true) {
      return { ...base, outcome: 'fail', reason: run.deliveryStatus === 'delivered'
        ? 'cron.runs says delivered, but a complete read-back of the destination found no nonce from the scratch sender'
        : 'a complete read-back of the destination found no nonce from the scratch sender' };
    }
    return { ...base, outcome: 'unproven', reason: 'the destination read-back did not complete' };
  }
  // Refusal control.
  const refused = typeof run.error === 'string' && run.error.includes(ROUTE_CHANGED_TEXT);
  if (readback.found === true) return { ...base, outcome: 'fail', reason: 'the nonce reached the destination: the changed route was not refused' };
  if (run.deliveryStatus === 'delivered') return { ...base, outcome: 'fail', reason: 'cron.runs reports delivered for a changed route' };
  if (!refused) return { ...base, outcome: 'fail', reason: 'the run did not fail with the route-changed refusal' };
  if (readback.complete !== true) return { ...base, outcome: 'unproven', reason: 'refused, but the destination read-back was not a complete bounded observation' };
  return { ...base, outcome: 'pass', reason: null };
}

const RANK = { 'PASS-candidate': 0, 'HONEST-LIMIT-candidate': 1, 'PARTIAL-candidate': 2, 'FAIL-candidate': 3 };

/** Row grade over every case in HB_CASES order; a case missing from `results` is not built. */
export function gradeHbDelivery(results = []) {
  const byId = new Map(results.map((r) => [r.id, r]));
  const cases = HB_CASES.map((c) => gradeHbCase({ id: c.id, kind: c.kind, built: false, ...(byId.get(c.id) || {}) }));
  let verdict = 'PASS-candidate';
  const worse = (v) => { if (RANK[v] > RANK[verdict]) verdict = v; };
  for (const c of cases) {
    if (c.outcome === 'fail') worse('FAIL-candidate');
    else if (c.outcome === 'unproven') worse('PARTIAL-candidate');
    else if (c.outcome === 'not-built' || c.outcome === 'capped') worse('HONEST-LIMIT-candidate');
  }
  return {
    schema: 'openclaw.k6.hb-delivery-grade.v1',
    row: HB_ROW,
    verdict,
    cases,
    redCaseBuilt: cases.some((c) => c.id === 'omitted-to-default' && c.outcome !== 'not-built'),
  };
}
