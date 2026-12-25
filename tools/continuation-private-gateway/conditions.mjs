// What has to have happened for a turn to count as tested. Kept apart from shape.mts so it can be checked
// without a Gateway. Each function returns what is missing; an empty list means the condition was met.

// OpenClaw's own limit on the prompt text it will re-read when it asks a turn for its missing answer.
export const PROMPT_LIMIT = 512 * 1024;

// The prompt sizes a --long-history run has to reach, by turn. The last band also holds for later turns.
export const BANDS = [
  { name: "well below the limit", from: 350_000, to: PROMPT_LIMIT - 50_000 },
  { name: "just below the limit", from: PROMPT_LIMIT - 10_000, to: PROMPT_LIMIT - 1_000 },
  { name: "at the limit", from: PROMPT_LIMIT - 500, to: PROMPT_LIMIT + 500 },
  { name: "far above the limit", from: PROMPT_LIMIT + 50_000, to: Infinity },
];

// The room turn's prompt and the first wake's prompt both carry the whole conversation, so both have to be in
// the turn's band. A later wake of the same turn, a delegate's wake and a delegate's answer carry only new text.
export function missedSizes(round, sizes, wakesRun) {
  const band = BANDS[Math.min(round, BANDS.length) - 1];
  const roles = [["prompt", "a room turn's prompt"], ...(wakesRun > 0 ? [["wake", "a wake's prompt"]] : [])];
  return roles.flatMap(([role, name]) => {
    const bytes = sizes.find((x) => x.role === role)?.bytes;
    return bytes >= band.from && bytes <= band.to ? [] : [`${name} ${band.name} (${bytes === undefined ? "not measured" : `it was ${bytes} bytes`})`];
  });
}

// The scripted model holds the wake's answer back while the person writes. Only a wake that was still held
// both just before the message was sent and just after it was accepted was running when it arrived.
export const missedVisit = (visit) => (visit?.runningBefore === true && visit.runningAfter === true ? [] : ["a person's message while the wake was running"]);
