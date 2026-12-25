# R-CW-MESSAGE-FINAL: a continuation survives the message that ends its turn

## Purpose

Catch karmaterminal/openclaw#1687: an agent's script called `continue_work` and then sent the
final answer with the `message` tool. The answer ended the turn while the script was still
running, the turn was recorded as failed, and the scheduled wake was dropped.

It also catches karmaterminal/openclaw#1690, which was hidden behind #1687: the turn ends cleanly,
but its only answer went through `message`, so the product no longer finds the turn's request and
drops it without a log line. The row grades by whether the wake came, so it needs no rule of its own.

`R-CW-1` can't catch this. Its agent answers in plain text, and it stops at the first wake.

- Manifest: `tools/k6-proofs/manifests/r-cw-message-final.json`
- Scenario: `tools/k6-proofs/scenarios/r-cw-message-final.js`
- Grading: `tools/k6-proofs/lib/message-final-round.mjs`
- Issue: docs#645

## Gateway

Use an isolated proof Gateway with `messages.visibleReplies: "message_tool"`, and an agent that
runs on the Codex harness with Code Mode. In that reply mode a web session also answers only
through `message`, so no Discord room is needed. Don't change a seat's own config for this row.

If the Gateway has another reply mode, the row stops before its first session and gives
PARTIAL-candidate. Other rows expect plain-text answers, so this row needs its own Gateway or
its own pass.

## Rounds

There are 10 `continue_work` rounds and 3 `continue_delegate` rounds. Each has its own
disposable session, and they run one after another. In each round:

1. The agent runs one script with two calls: the continuation tool, then
   `message(action=send)` with `CWMF-FINAL <nonce>`.
2. The row checks the transcript: both calls have the same `parentToolCallId`, they are in that
   order, and the continuation result says `scheduled`.
   The message was also **delivered** as the final reply: the product saved its own delivery
   record for that call. A call without that record proves only an attempt.
3. It waits for the wake or the delegate's return, then watches 20 more seconds for a second
   one. A round ends after 150 seconds at the latest.

A return counts only if the parent repeats the token that the delegate made up. A wake answer
or a return sent with `message` counts only if it was delivered.

Each round also records `interrupted`: whether the reply ended the turn while the script was
still running. That is the moment the fault needs.

`OPENCLAW_MESSAGE_FINAL_WORK_ROUNDS` and `OPENCLAW_MESSAGE_FINAL_DELEGATE_ROUNDS` change the
number of rounds, but a manifest that sets `workRounds` and `delegateRounds` is what the row
declares. Say so in the evidence if a run used other numbers.

## Verdict

| Verdict | When |
| --- | --- |
| FAIL-candidate | in any round that ran as described: no wake or return, more than one, a wake folded into another run, or a wake turn that never answered |
| PASS-candidate | every planned round ran as described and passed, and at least one round of each kind was `interrupted` |
| PARTIAL-candidate | anything else, such as a plain-text answer, a message that wasn't delivered, two scripts instead of one, the wrong reply mode, or no `interrupted` round |

The fault is a race. One failed round fails the row, whatever the other rounds did.

The Tempo receipt covers round 1 only. The counts come from the transcripts.

## Still owed

No live run yet. Before the row is trusted, it needs both:

- **a failing run** on `ccac823be2dba662ea6c5d8233f9db2dbe41de54`, with at least 3 rounds. It has
  the fix for #1687 and still has #1690, and a `continue_work` was lost on it on a real seat
- **a passing run** on the commit that also has the fix for #1690

If the first one passes, the row doesn't reproduce the fault yet, and a pass on the second
proves nothing. `afcbb3b8eedf918962081070308aaa13d03566ba` has both faults.
