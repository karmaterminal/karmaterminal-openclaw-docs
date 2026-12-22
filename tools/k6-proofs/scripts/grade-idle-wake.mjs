#!/usr/bin/env node
/**
 * grade-idle-wake.mjs — join a continue_work wake row's k6 observation with
 * the gateway journal captured for its window (docs#638).
 *
 * run-proofs.sh calls this after the journal capture, with the PRIVATE
 * evidence and journal (raw session key and lines), before either is
 * redacted. It writes a public-safe grade (no raw line, session key or run
 * id) and prints { verdict, failures } on stdout.
 *
 *   --row R-CW-IDLE-WAKE  The full idle-wake grade (lib/idle-wake-journal.mjs
 *                         gradeIdleWake): the scenario's observation grade
 *                         AND the journal's idle drain, with no fold, abort
 *                         or reply-run failure. A missing journal, missing
 *                         observation or any failed predicate is
 *                         FAIL-candidate.
 *   --row R-CW-1          The R-CW-1 repair: a fold or abort line in the
 *                         window (or for the session) is FAIL-candidate. The
 *                         wake there is 5 s and not idle, so the idle drain
 *                         is not required; a missing journal leaves the
 *                         scenario's verdict alone (verdict null).
 *
 * The verdict here can only lower the scenario's: run-proofs.sh applies it
 * only when it is FAIL-candidate.
 *
 * Usage:
 *   node grade-idle-wake.mjs --row <R-CW-IDLE-WAKE|R-CW-1> --evidence <private-evidence.jsonl> \
 *     [--journal <private-journal.log>] --out <run-dir>/<grade>.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { IDLE_WAKE_ROW, gradeIdleWake, gradeIdleWakeJournal } from '../lib/idle-wake-journal.mjs';

export const WAKE_JOURNAL_GRADE_SCHEMA = 'openclaw.k6.wake-journal-grade.v1';
export const GRADED_ROWS = Object.freeze([IDLE_WAKE_ROW, 'R-CW-1']);

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--')) throw new Error(`unexpected argument: ${key}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${key}`);
    out[key.slice(2)] = value;
    i += 1;
  }
  return out;
}

function readEvidence(file, row) {
  const records = readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  return records.find((r) => r && String(r.row || '').toUpperCase() === row) || null;
}

/** R-CW-1: fold and abort lines only. */
function gradeRcw1({ evidence, journalText }) {
  if (journalText === null) {
    return { schema: WAKE_JOURNAL_GRADE_SCHEMA, row: 'R-CW-1', verdict: null, journal: null, failures: [], note: 'no journal captured; the scenario verdict stands' };
  }
  const journal = gradeIdleWakeJournal(journalText, { sessionKey: evidence?.sessionKey || '' });
  const failures = journal.failures.filter((f) => !['journal-not-parked', 'journal-no-idle-drain', 'journal-no-wake', 'journal-empty', 'journal-session-unscoped'].includes(f.id));
  return {
    schema: WAKE_JOURNAL_GRADE_SCHEMA,
    row: 'R-CW-1',
    verdict: failures.length ? 'FAIL-candidate' : null,
    receipts: { noFold: journal.receipts.noFold, noAbort: journal.receipts.noAbort },
    journal: { lines: journal.lines, sessionLines: journal.sessionLines, forbidden: journal.forbidden },
    failures,
  };
}

export function gradeWakeRow({ row, evidence, journalText }) {
  if (row === 'R-CW-1') return gradeRcw1({ evidence, journalText });
  if (row !== IDLE_WAKE_ROW) throw new Error(`grade-idle-wake grades ${GRADED_ROWS.join(' and ')}, not ${row}`);
  const observation = evidence?.observation_grade && Array.isArray(evidence.observation_grade.failures)
    ? evidence.observation_grade
    : { ok: false, receipts: {}, failures: [{ id: 'observation-missing', reason: 'the scenario evidence carries no observation grade' }] };
  const journal = journalText === null ? null : gradeIdleWakeJournal(journalText, { sessionKey: evidence?.sessionKey || '' });
  const grade = gradeIdleWake({ observation, journal });
  return { ...grade, schema: WAKE_JOURNAL_GRADE_SCHEMA, gradeSchema: grade.schema };
}

function main() {
  const args = parseArgs(process.argv);
  const row = String(args.row || '').toUpperCase();
  if (!GRADED_ROWS.includes(row) || !args.evidence || !args.out) {
    console.error('Usage: node grade-idle-wake.mjs --row <R-CW-IDLE-WAKE|R-CW-1> --evidence <private-evidence.jsonl> [--journal <journal.log>] --out <grade.json>');
    process.exit(2);
  }
  let evidence = null;
  try {
    evidence = readEvidence(args.evidence, row);
  } catch (error) {
    evidence = null;
    console.error(`evidence unreadable: ${error.message}`);
  }
  let journalText = null;
  if (args.journal) {
    try {
      journalText = readFileSync(args.journal, 'utf8');
    } catch {
      journalText = null;
    }
  }
  const grade = gradeWakeRow({ row, evidence, journalText });
  writeFileSync(args.out, `${JSON.stringify(grade, null, 2)}\n`);
  console.log(JSON.stringify({ row, verdict: grade.verdict, failures: grade.failures.map((f) => f.id) }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error?.message || String(error));
    process.exit(1);
  }
}
