#!/usr/bin/env node
/**
 * scenario-credit.mjs — which scenario files may earn behavioral proof credit.
 *
 * Two manifestless legacy scenarios survive from the June harness:
 * scenarios/r-cw-1.js and scenarios/r-cw.js. They GET /health and /status,
 * bump "accepted"/"woke" counters themselves and print
 * "VERDICT: PASS (infrastructure)" without ever invoking continue_work
 * (r-cw-1.js:106-134). run-proof.sh still selects them by basename when no
 * manifest is set, and k6-proof.yml offered `r-cw-1` with an optional
 * manifest, so a "PASS" for R-CW-1 could come from a run that exercised
 * nothing (🌻's review on openclaw-bootstrap#1974, finding 1). The canonical
 * R-CW-1 scenario is r-cw-1-tool-schedule-wake.js, which manifests/r-cw-1.json
 * selects.
 *
 * This module is the one list of those scenarios and the one predicate over
 * k6 output that marks an infrastructure-only verdict. run-proof.sh refuses
 * them unless OPENCLAW_PROOFS_ALLOW_INFRASTRUCTURE_ONLY=1 (and then prints a
 * NO BEHAVIORAL CREDIT banner), k6-proof.yml refuses them for a non-dry run,
 * evidence-writer.mjs refuses their output, and run-proofs.sh never takes a
 * bare "PASS" summary verdict.
 *
 * CLI: node scenario-credit.mjs --scenario-file <basename.js>
 *   exit 0: may earn behavioral credit
 *   exit 3: infrastructure-only; the reason is printed on stdout
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const INFRASTRUCTURE_ONLY_SCENARIOS = Object.freeze({
  'r-cw-1.js': Object.freeze({ row: 'R-CW-1', canonical: 'r-cw-1-tool-schedule-wake.js', manifest: 'manifests/r-cw-1.json' }),
  'r-cw.js': Object.freeze({ row: 'R-CW', canonical: null, manifest: null }),
});

/** The candidate verdict vocabulary; anything else (a bare "PASS") is not a row verdict. */
export const CANDIDATE_VERDICT = /^(PASS|PARTIAL|HONEST-LIMIT|FAIL)-candidate$/;

function basenameOf(file) {
  const base = path.basename(String(file || ''));
  return base.endsWith('.js') ? base : `${base}.js`;
}

/**
 * Credit decision for the scenario file a runner is about to execute.
 * Returns { scenarioFile, behavioralCredit, reason }.
 */
export function scenarioCredit(scenarioFile) {
  const file = basenameOf(scenarioFile);
  const legacy = INFRASTRUCTURE_ONLY_SCENARIOS[file];
  if (!legacy) return { scenarioFile: file, behavioralCredit: true, reason: null };
  const instead = legacy.canonical
    ? `; ${legacy.row} is proved by ${legacy.canonical} through ${legacy.manifest}`
    : '';
  return {
    scenarioFile: file,
    behavioralCredit: false,
    reason: `scenarios/${file} is an infrastructure-only legacy scenario: it never invokes continuation and its "PASS (infrastructure)" carries no behavioral proof credit${instead}`,
  };
}

/** Does this k6 output carry an infrastructure-only verdict line? */
export function hasInfrastructureOnlyVerdict(text) {
  return /VERDICT:\s*(?:PASS|PARTIAL|FAIL)\s*\(infrastructure\)/.test(String(text || ''));
}

/** Is this a candidate verdict (the only form a summary file may contribute)? */
export function isCandidateVerdict(value) {
  return typeof value === 'string' && CANDIDATE_VERDICT.test(value);
}

function main(argv) {
  const index = argv.indexOf('--scenario-file');
  const file = index >= 0 ? argv[index + 1] : null;
  if (!file) {
    console.error('Usage: node scenario-credit.mjs --scenario-file <basename.js>');
    return 2;
  }
  const decision = scenarioCredit(file);
  if (decision.behavioralCredit) return 0;
  console.log(decision.reason);
  return 3;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
