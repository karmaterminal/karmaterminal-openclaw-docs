# R-CW-MESSAGE-FINAL: a continuation survives the message that ends its turn

## Purpose

Catch karmaterminal/openclaw#1687: an agent called `continue_work`, and then a script sent the
final answer with the `message` tool. The answer ended the turn while the script was still
running, the turn was recorded as failed, and the scheduled wake was dropped.

It also catches karmaterminal/openclaw#1690, which was hidden behind #1687: the turn ends cleanly,
but its only answer went through `message`, so the product no longer finds the turn's request and
drops it without a log line. The row grades by whether the wake came, so it needs no rule of its own.

The continuation call is always a direct one. The Gateway doesn't offer `continue_work` inside
scripts: a script that tries fails with `tools.continue_work is not a function`.

`R-CW-1` can't catch this. Its agent answers in plain text, and it stops at the first wake.

- Manifest: `tools/k6-proofs/manifests/r-cw-message-final.json`
- Scenario: `tools/k6-proofs/scenarios/r-cw-message-final.js`
- Grading: `tools/k6-proofs/lib/message-final-round.mjs`
- Issue: docs#645

## Gateway

Use an isolated proof Gateway with `messages.visibleReplies: "message_tool"`, and an agent that
runs on the Codex harness with Code Mode. In that reply mode a web session also answers only
through `message`, so no Discord room is needed. Don't change a seat's own config for this row.

The agent also needs `continue_work`, `continue_delegate` and `message` on every turn, the wake
turn included. The seats get that from `tools.profile: "full"`. Under the `coding` profile
`continue_work` isn't offered, and a wake turn can't use `message`.

If the Gateway has another reply mode, the row stops before its first session and gives
PARTIAL-candidate. Other rows expect plain-text answers, so this row needs its own Gateway or
its own pass.

## Rounds

There are 10 `continue_work` rounds and 3 `continue_delegate` rounds. Each has its own
disposable session, and they run one after another. In each round:

1. The agent calls the continuation tool directly. Then it runs one script, whose only call is
   `message(action=send)` with `CWMF-FINAL <nonce>`.
2. The row checks the transcript: the continuation call has no `parentToolCallId`, the message
   call has one, they are in that order, and the continuation result says `scheduled`.
   The message was also **delivered** as the final reply: the product saved its own delivery
   record for that call. A call without that record proves only an attempt.
3. It waits for the wake or the delegate's return, then watches 20 more seconds for a second
   one. The watch ends 150 seconds after the start at the latest.
4. It is graded on a complete read of the session, its delegates and the list of delegates, made
   **after** the watch ended. If there is none within 60 seconds, the round is `NOT-OBSERVED`:
   rows that are old or left out can't show that no second wake came.

A read is not complete if it was refused, wasn't answered within 15 seconds, or was answered but
leaves something out: no rows at all, no `hasMore: false`, a row the Gateway cut or replaced
because it was too large, or a listed session that doesn't name this round's session as its
parent. A cut tool result is fine, because it can't hide a wake or a return. The row doesn't fetch
further pages: a round's session is new, so everything fits on one. Each round records its
`refused_reads`, `unanswered_reads` and `incomplete_reads`.

What an incomplete read does show still counts. A second wake on it fails the round at once.

k6 stops the row after 40 minutes and writes no evidence then, so no round starts that could still
be running by that time. The row then ends as PARTIAL-candidate with the rounds it has.

A return counts only if the parent repeats the token that the delegate made up. A wake answer
or a return sent with `message` counts only if it was delivered.

Each round also records `interrupted`: whether the reply ended the turn while the script was
still running. #1687 needs that moment; #1690 doesn't.

`OPENCLAW_MESSAGE_FINAL_WORK_ROUNDS` and `OPENCLAW_MESSAGE_FINAL_DELEGATE_ROUNDS` change the
number of rounds, but a manifest that sets `workRounds` and `delegateRounds` is what the row
declares. Say so in the evidence if a run used other numbers.

## Verdict

| Verdict | When |
| --- | --- |
| FAIL-candidate | in any round that ran as described: no wake or return, more than one, a wake folded into another run, even beside one that came, or a wake turn that never answered |
| PASS-candidate | every planned round ran as described and passed, and at least one round of each kind was `interrupted` |
| PARTIAL-candidate | anything else, such as a plain-text answer, a message that wasn't delivered, a continuation called from a script, plain text beside the message, a round without a complete read after its watch ended, a run that ran out of time, the wrong reply mode, or no `interrupted` round |

One failed round fails the row, whatever the other rounds did. #1687 is a race, so it doesn't
show in every round. #1690 showed in every round on `ccac823b`.

The Tempo receipt covers round 1 only. The counts come from the transcripts.

## Still owed

This row hasn't run on a proof Gateway yet. The same calls have run on a private Gateway with a
scripted stand-in for the model (docs#647): the wake was lost in 3 of 3 rounds on `ccac823b`, and
came exactly once in 10 of 10 with the fix. Before the row itself is trusted, it needs both:

- **a failing run** on `ccac823be2dba662ea6c5d8233f9db2dbe41de54`, with at least 3 rounds. It has
  the fix for #1687 and still has #1690, and a `continue_work` was lost on it on a real seat
- **a passing run** on `3d6898c3c828f7bf4cfefd134c94ef747dcc3890`, which also has the fix for #1690

If the first one passes, the row doesn't reproduce the fault yet, and a pass on the second
proves nothing. `afcbb3b8eedf918962081070308aaa13d03566ba` has both faults.
