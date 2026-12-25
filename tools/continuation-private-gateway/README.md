# Continuation on a private Gateway

Runs `continue_work` and `continue_delegate` end to end on one built OpenClaw checkout, before that
build goes to anyone's machine. It uses a real Gateway, the real Codex runtime, OpenClaw's own QA
channel, and a scripted stand-in for the model.

It needs no sign-in, no credentials and no network. A full set takes about an hour and a half.

## Run it

Build the checkout first with `OPENCLAW_BUILD_PRIVATE_QA=1`, then:

```bash
tools/continuation-private-gateway/run.sh \
  --build /path/to/openclaw \
  --sha  <the full 40-character commit> \
  --out  /path/to/new-results \
  --work /short/empty/dir
```

`--work` holds the Gateway's home directory and its sockets, so keep the path short.
`--cases "del-msg:direct restart-work:direct"` runs only some cases.

The last thing it prints is a table, also saved as `TABLE.md` in the results directory. **Every case
has a row. One that didn't run or didn't finish says "untested".**

| Exit code | Meaning |
| --- | --- |
| 0 | every case passed, on the first turn and on later turns |
| 1 | something failed |
| 3 | nothing failed, but something is untested: you chose only some cases or `--rounds 1`, or a case ran out of time |
| 7 | a case was still running after its end, or that couldn't be checked; the run stopped there |
| 2, 8, 9 | nothing ran: a wrong option, the wrong build, or another run using the same `--work` |

`--out` has to be new or empty, so results from an earlier run can never count for this one.

## What a pass means

For each turn:

- every step the case plans really ran, so a turn that ended early can't pass
- the reply, the wake, the child run and the child's answer each happened exactly once
- nothing happened a second time after a Gateway restart at the end
- in the restart cases, the wake or the child was still waiting when the Gateway stopped; if not, the
  row says "NOT TESTED AS WRITTEN"
- in `wake-visited`, the wake was still running just before and just after the person's message was sent;
  if not, the row says the same
- with `--long-history`, the prompts really had the sizes listed under "Long conversations"; if not, the
  row says the same, with the size it measured
- each continuation record has an end time and says `succeeded`, or `failed` in `wake-error`
- trace spans arrived at the local receiver
- OpenClaw confirmed that the Gateway stopped

The first turn after start and the later turns are reported separately, because OpenClaw sets some
things up during the first one.

**A record that says `succeeded` means the turn completed, not that anyone got a message.** A wake may
choose to say nothing. So the table has its own column for how many wakes really posted, and silence,
a confirmed send and a failed send are separate cases:

| The wake | Case | It has to post | Its record |
| --- | --- | --- | --- |
| posts, then ends | `work-msg`, `wake-empty` | once | succeeded |
| chooses to say nothing | `wake-silent` | nothing | succeeded |
| tries to post, and the send fails | `wake-bad-send` | nothing | succeeded |
| ends in a provider error | `wake-error` | nothing | failed |
| runs inside a delegate's session, ends without an answer, and answers when asked | `child-wake-empty` | the answer reaches the parent once | succeeded |
| the same, but never answers | `child-wake-never` | nothing | failed |

A person's message never joins a running wake, even with the setting that lets several people steer one
turn. It waits and gets a turn of its own. `wake-visited` checks that it gets one answer.

## Long conversations

`--long-history` fills the room with long messages first. Then it runs four turns for each case, whose
room turns have prompts of these sizes:

| Turn | Aims at | Counts as tested |
| --- | --- | --- |
| 1 | about 409,000 bytes | 350,000 to 474,288 |
| 2 | about 4,000 bytes below 524,288 | 514,288 to 523,288 |
| 3 | 524,288 bytes | within 500 bytes of it, on either side |
| 4 and later | about 90,000 bytes above it | 574,288 or more |

The same sizes have to hold for the first wake's prompt, in the cases that have a wake.

524,288 bytes is the most OpenClaw will read back when a turn ends without an answer and it asks for the
missing one: the prompt and the turn's tool results together. OpenClaw limits the characters of history
it puts in a prompt, but this limit is about bytes, so the long messages use characters that take several
bytes.

**A wake starts a new Codex thread**, and so does the next room turn, because the `message` tool is
described differently in the two. A new thread gets the whole conversation as one prompt. That is how
an ordinary busy room reaches the limit with a short message. So the script runs one plain wake before
each turn it tests, and never puts the long text in the tested message itself.

The second wake of `wake-chain` stays on the first one's thread. So do the turn that gets a delegate's
answer and a delegate's own wake. Their prompts are only the new text.

A second table shows each turn's prompt sizes, whether a wake or a delegate's answer started a new
thread, and whether the turn was asked for a missing answer.

## Six faults it can show on demand

| Fault | Run | On a build that has it |
| --- | --- | --- |
| A delegate's answer never reaches a parent session that has no revision (karmaterminal/openclaw#1693) | `--cases "del-msg:direct"` | "answers back 0 of 1", while the record says succeeded |
| A delegate's answer is queued and then thrown away when the parent session has a creator but no owner (karmaterminal/openclaw#1696) | `--cases "del-msg:direct" --parent-revision` | "answers back 0 of 1", and the child's row says `delivered` |
| A delegate's answer is refused because the parent took another turn while the delegate worked (karmaterminal/openclaw#1699) | `--cases "del-busy:direct"` | "answers back 0 of 1", and `[continuation:return-refused]` in the Gateway log |
| One old tool-call id over 256 characters makes turns with no final text fail (karmaterminal/openclaw#1695) | `--cases "wake-del-empty:script" --long-id 400` | the first turn finishes its work, the second ends with failed records |
| A wake that ends silently in a long conversation counts as failed (karmaterminal/openclaw#1704) | `--cases "wake-empty:direct" --long-history` | turns 1 and 2 pass; from 524,288 bytes on, the wake posts once but its record says `failed` |
| A room turn that ends silently in a long conversation loses the wake or the delegate it asked for (karmaterminal/openclaw#1707) | `--cases "work-empty:direct prompt-del-empty:direct" --long-history` | "wakes 0 of 1" or "child runs 0 of 1" in the turns whose own prompt is over the limit, and "No answer was returned" in the room |

For the `--long-id` fault, run the same case with `--long-id 20` too. That makes the same change to the
history and the same restart, but the id stays short, so it shows whether the length is the cause.

`--parent-revision` resets the parent session before the first turn, so it has a revision. Without
it the parent has none, like a session that was never reset. Either way the parent has a creator and
no owner, because the QA channel records who sent the first message.

**Don't trust "delivered".** The delegate faults leave records that say the delegate succeeded. The
table counts the parent's own turn with the answer in it, and its own post in the room.

## Safety

- `run.sh` starts everything in a network namespace that has only loopback. `shape.mts` refuses to
  start anywhere else, and checks every process of the run again during it. An earlier version had no
  namespace, and a background job sent one request to a real model provider with a made-up key.
- One case at a time, at idle priority, with a time limit for each.
- Each case also has its own process namespace. When the case ends, the kernel ends every process in
  it, even one that detached or changed its environment. `run.sh` then checks that the namespace is gone,
  and stops if it isn't or if that can't be checked. It never kills by name.
- It checks that the checkout is the commit you named, has no changed files, and was built from it.

## What it doesn't show

A real model, Discord, a seat's own data, or trace delivery to Tempo. One live test on the seat after
the upgrade is still needed.

## Files

| File | What it is |
| --- | --- |
| `run.sh` | checks the build, contains each case, writes `<case>.run.txt` |
| `alive.sh` | checks that nothing of a case is still running |
| `shape.mts` | one case: the Gateway, the scripted model, the trace receiver, the checks |
| `conditions.mjs` | the prompt sizes and the timing a turn needs before it counts as tested |
| `report.py` | the table |
| `noopt.cjs` | used by `--no-opt`, which turns V8's optimiser off in every process |
| `test_report.py`, `test_run.py`, `test_conditions.py` | tests for the table, `run.sh` and `conditions.mjs`, without a Gateway: `python3 -m unittest discover -s tools/continuation-private-gateway` |

The result files hold the scripted conversation and the private Gateway's log. Nothing in them comes
from a real session.
