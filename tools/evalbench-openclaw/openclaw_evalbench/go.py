"""The seat owner's go, read back from GitHub and bound to one run (🪨, docs#631 review 6101021006).

`--go` used to take any 17 to 20 digits, so a made-up id passed. Now it is the URL of a GitHub comment on a karmaterminal
issue or pull request, and `run` refuses unless:

- the comment can be read (`gh api`); a go nobody can read is no go, so a lookup that fails refuses the run;
- its author is the firing seat's owner (SEAT_OWNERS, by this host's name);
- it carries, on a line of its own, this run's binding line, which `./run.sh go-request` prints: a sha256 of the harness
  commit, the seat, the arms and their gateways, the model, the trials and prompts, and every budget and cap. A canary's
  go is not the fire's, and a go for one commit is not a go for the next;
- when a cap is above the documented ones (the fire's, README.md: Firing it), a second line states those caps, so the
  owner says so in words of his own and not only inside a hash;
- it has not been used by an earlier run (LEDGER, beside the leases).
"""

import fcntl
import hashlib
import json
import re
import subprocess

SCHEMA = "openclaw.evalbench.go.v1"
MARK, CAPS_MARK = "evalbench-go:", "evalbench-go-caps:"
LEDGER = "go-ledger.jsonl"
# Live fire is each seat owner's call on his own seat (CANARY-PACKET.md).
SEAT_OWNERS = {seat: f"{seat}-dandelion-cult" for seat in ("cael", "elliott", "emeric", "ronan", "rune", "silas")}
REFERENCE = re.compile(r"https://github\.com/(karmaterminal)/([A-Za-z0-9._-]+)/(?:issues|pull)/\d+#issuecomment-(\d+)")
LOOKUP_SECONDS = 30


class GoRefused(Exception):
    """No verifiable go for this run."""


def parse_reference(text):
    """(owner, repo, comment id) of a go's URL, or GoRefused."""
    found = REFERENCE.fullmatch((text or "").strip())
    if not found:
        raise GoRefused("--go needs the GitHub comment URL of the seat owner's go "
                        "(https://github.com/karmaterminal/<repo>/issues/<n>#issuecomment-<id>; README.md, Firing it)")
    return found.groups()


def binding(*, harness_head, seat, arms, gateway_urls, model, num_trials, scenarios, token_budget, run_tokens, run_seconds, documented):
    """What a go approves: this run and no other."""
    return {"schema": SCHEMA, "harnessHead": harness_head, "seat": seat, "arms": list(arms), "gatewayUrls": dict(sorted(gateway_urls.items())),
            "model": model, "numTrials": num_trials, "scenarios": list(scenarios) if scenarios else None,
            "tokenBudgetPerArm": token_budget, "runTokenCap": run_tokens, "runSeconds": run_seconds,
            "aboveDocumentedCaps": run_tokens > documented[0] or run_seconds > documented[1]}


def token(bound):
    return hashlib.sha256(json.dumps(bound, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def lines(bound):
    """The line, or two, the owner posts."""
    out = [f"{MARK} {token(bound)}"]
    if bound["aboveDocumentedCaps"]:
        out.append(f"{CAPS_MARK} run-token-cap={bound['runTokenCap']} run-seconds={bound['runSeconds']}")
    return out


def fetch_comment(owner, repo, comment_id):
    """The comment, as GitHub's REST API returns it, read with this host's own `gh`."""
    done = subprocess.run(["gh", "api", f"repos/{owner}/{repo}/issues/comments/{comment_id}"], capture_output=True, text=True,
                          timeout=LOOKUP_SECONDS, check=False, stdin=subprocess.DEVNULL)
    if done.returncode != 0:
        raise RuntimeError(f"gh api: {(done.stderr or done.stdout).strip()[:200] or done.returncode}")
    return json.loads(done.stdout)


def verify(text, bound, *, fetch=fetch_comment):
    """The receipt of the go at URL `text` if it approves `bound`, or GoRefused."""
    reference = parse_reference(text)
    owner_login = SEAT_OWNERS.get(bound["seat"])
    if not owner_login:
        raise GoRefused(f"this host, {bound['seat']}, is not a seat with an owner, so nobody here can give a go")
    org, repo, comment_id = reference
    try:
        comment = fetch(org, repo, comment_id)
    except Exception as error:  # every way a lookup fails is a refusal
        raise GoRefused(f"the go could not be read ({type(error).__name__}: {error}); no live run without a verifiable go") from None
    if not isinstance(comment, dict) or str(comment.get("id")) != comment_id or not isinstance(comment.get("body"), str):
        raise GoRefused(f"the go could not be read (GitHub returned no comment {comment_id}); no live run without a verifiable go")
    author = (comment.get("user") or {}).get("login")
    if author != owner_login:
        raise GoRefused(f"the go is {author}'s, not {owner_login}'s, and {bound['seat']} is {owner_login}'s seat")
    said = {line.strip() for line in comment["body"].splitlines()}
    wanted = lines(bound)
    if wanted[0] not in said:
        raise GoRefused("the go does not name this run: it has no line `" + wanted[0] + "` (./run.sh go-request prints this run's)")
    if bound["aboveDocumentedCaps"] and wanted[1] not in said:
        raise GoRefused("the caps are above the documented caps, and the go does not say so in its own line `" + wanted[1] + "`")
    return {"url": text.strip(), "comment": f"{org}/{repo}#{comment_id}", "author": author,
            "htmlUrl": comment.get("html_url"), "createdAt": comment.get("created_at"), "updatedAt": comment.get("updated_at"),
            "bodySha256": hashlib.sha256(comment["body"].encode()).hexdigest(), "token": token(bound), "binding": bound}


def spend(receipt, directory, *, run):
    """Record that a run used this go, or refuse a go an earlier run used. Called under the run's lease."""
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    with open(directory / LEDGER, "a+") as ledger:
        fcntl.flock(ledger, fcntl.LOCK_EX)
        ledger.seek(0)
        for line in ledger:
            try:
                used = json.loads(line)
            except ValueError:
                continue
            if used.get("comment") == receipt["comment"]:
                raise GoRefused(f"that go was used already, by run {used.get('run')}; a go is one run's")
        ledger.write(json.dumps({"comment": receipt["comment"], "url": receipt["url"], "author": receipt["author"], "token": receipt["token"],
                                 "run": str(run)}) + "\n")
        ledger.flush()
