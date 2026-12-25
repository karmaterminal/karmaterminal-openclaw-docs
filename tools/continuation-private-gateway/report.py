#!/usr/bin/env python3
"""Print one table for a directory of private-Gateway results.

Every known case gets a row. A case with no finished result is "untested", never "pass".
Exit code: 0 when every case passed on the first and on later turns, 1 when something failed,
3 when nothing failed but something is untested.
"""
import json
import pathlib
import sys

CASES = {
    "work-text": "`continue_work`, normal ending",
    "work-msg": "`continue_work`, message-only ending",
    "wake-empty": "wake whose turn ends with no final text",
    "prompt-empty": "plain turn that ends with no final text",
    "del-text": "`continue_delegate`, normal ending",
    "del-msg": "`continue_delegate`, message-only ending",
    "wake-del-text": "wake, then delegate, normal ending",
    "wake-del-msg": "wake, then delegate, message-only ending",
    "wake-del-empty": "wake, then delegate, turn ends with no final text",
    "prompt-del-empty": "delegate, turn ends with no final text",
    "del-busy": "another message is answered while the delegate works",
    "work-busy": "another message is answered while a wake is waiting",
    "dup-inbound": "the same message arrives twice",
    "restart-work": "Gateway restart while a wake is waiting",
    "restart-child": "Gateway restart while the child is working: the parent is told on its next turn",
    "wake-silent": "wake that chooses to say nothing",
    "wake-bad-send": "wake whose only send fails",
    "wake-error": "wake that ends in a provider error: its record has to say failed",
    "wake-chain": "wake that asks for another wake",
    "work-empty": "`continue_work`, turn ends with no final text",
    "wake-visited": "a person writes while a wake runs, and gets a turn of their own",
    "child-wake-empty": "wake inside a delegate's session that ends without an answer: it is asked, and answers",
    "child-wake-never": "the same, but it never answers: its record has to say failed",
}


def run_facts(path):
    facts = {}
    if path.exists():
        for line in path.read_text().splitlines():
            for part in line.split(" ") if line.startswith("no_opt=") else [line]:
                key, _, value = part.partition("=")
                facts[key] = value
    return facts


def posts_wanted(want, key):
    """A wake may end without posting, so what it has to post can differ from how often it runs."""
    return want.get("woke", want[key]) if key == "wake" else want[key]


def wakes_cell(results):
    """What each turn's wakes posted. A record that says "succeeded" doesn't say this."""
    seen = []
    for row in results:
        got = row.get("after") or {}
        if row["want"].get("wake"):
            seen.append(f"{got['WOKE']} of {got['wake']}" if "WOKE" in got else "?")
    return seen[0] if len(set(seen)) == 1 else "/".join(seen) or "-"


def size_cell(row, *roles):
    sizes = [x["bytes"] for x in row.get("sizes", []) if x["role"] in roles]
    return ", ".join(f"{n:,}" for n in sizes) or "-"


def sizes_table(sized, limit=512 * 1024):
    print(f"\nPrompt sizes in bytes. OpenClaw's limit when it asks for a missing answer is {limit:,}.\n")
    print("| Case | Turn | Result | Room turn's prompt | Wake's prompt | Prompt with the delegate's answer | On a new thread | Asked for a missing answer |")
    print("| --- | --- | --- | --- | --- | --- | --- | --- |")
    for name, via, row, cell in sized:
        threads = [x["thread"] for x in row.get("sizes", [])]
        fresh = ", ".join("no" if t in threads[:i] else "yes" for i, t in enumerate(threads) if row["sizes"][i]["role"] in ("wake", "cwake", "ret"))
        asked = (row.get("after") or {}).get("asked", "?")
        print(f"| {name} | {row['round']} | {cell} | {size_cell(row, 'prompt')} | {size_cell(row, 'wake', 'cwake')} | {size_cell(row, 'ret')} | {fresh or '-'} | {asked} |")


def round_cell(results, number):
    row = next((r for r in results if r["round"] == number), None)
    if row is None or not row.get("after"):
        return "untested"
    if row["pass"]:
        return "pass"
    if row.get("missed"):
        return "**NOT TESTED AS WRITTEN**: missing " + ", ".join(row["missed"])
    why = []
    want, got = row["want"], row["after"]
    names = (("wake", "WOKE", "wakes"), ("child", None, "child runs"), ("cwake", None, "wakes inside the delegate"), ("ret", "RETURNED", "answers back"))
    for key, post, name in names:
        want = {"cwake": 0, **want}
        seen = got.get(key, 0)
        # After an error OpenClaw can ask the model again inside the same wake. The record count shows it's one wake.
        if seen < want[key] or (seen > want[key] and not (key in ("wake", "cwake") and want.get("retries"))):
            why.append(f"{name} {seen} of {want[key]}")
        elif post and got.get(post, 0) != posts_wanted(want, key):
            why.append(f"{name}: posted {got.get(post, 0)} of {posts_wanted(want, key)}")
    if want.get("hello") is not None and got.get("HELLO", 0) != want["hello"]:
        why.append(f"the person's message: answered {got.get('HELLO', 0)} times, not {want['hello']}")
    if want.get("asked") and not got.get("asked"):
        why.append("the turn wasn't asked for its missing answer")
    if want.get("told") and row.get("told") is not True:
        why.append("the parent wasn't told once for each lost result")
    if got.get("DONE") != 1:
        why.append(f"reply posted {got.get('DONE')} times")
    if not row.get("noReplay"):
        why.append("changed after a restart")
    if not row.get("recordsClean"):
        why.append("records not clean")
    if not row.get("spans"):
        why.append("no spans arrived")
    return "**FAIL**: " + (", ".join(why) or "see the result file")


def records_cell(results):
    seen = []
    for row in results:
        for record in row.get("records", []):
            text = f"{record['kind']} {record['status']}"
            if text not in seen:
                seen.append(text)
    return ", ".join(seen) or "none"


def case_cells(results, rounds):
    """The first-turn cell and one cell for each later turn the run was asked for."""
    numbers = [r["round"] for r in results]
    if len(set(numbers)) != len(numbers) or any(not 1 <= n <= rounds for n in numbers):
        return "**FAIL**: the result file has turns the run wasn't asked for", {}
    return round_cell(results, 1), {n: round_cell(results, n) for n in range(2, rounds + 1)}


def main(directory):
    out = pathlib.Path(directory)
    run = json.loads((out / "run.json").read_text())
    print("| Case | Calls | First turn | Later turns | Records | Wakes that posted | Spans (local receiver) | Exit | Cleaned up |")
    print("| --- | --- | --- | --- | --- | --- | --- | --- | --- |")
    sized = []
    failed = untested = False
    for shape, name in CASES.items():
        found = False
        for via in ("direct", "script"):
            facts = run_facts(out / f"{shape}-{via}.run.txt")
            if not facts:
                continue
            if facts.get("run") != run["run"] or facts.get("build") != run["build"]:
                print(f"{shape}-{via} is not from this run", file=sys.stderr)
                return 1
            found = True
            path = out / f"{shape}-{via}.json"
            data = json.loads(path.read_text()) if path.exists() else {"results": [], "want": {}}
            results = [{**r, "want": data["want"]} for r in data["results"]]
            first, later = case_cells(results, run["rounds"])
            cells = [first, *(later.values() or ["untested"])]
            shown = cells[1] if len(set(cells[1:])) == 1 else "; ".join(f"{n}: {c}" for n, c in later.items())
            if facts.get("long_history") == "1":
                sized += [(name, via, r, cells[r["round"] - 1]) for r in results if r["round"] <= len(cells)]
            spans = "/".join(str(r.get("spans", 0)) for r in results) or "0"
            if facts.get("still_running") != "no":
                cleaned = f"**NO**: still running: {facts.get('still_running', 'unknown')}"
            elif not path.exists():
                cleaned = "nothing left running"
            else:
                cleaned = "yes" if data.get("cleaned") is True else "**NO**: the Gateway's stop wasn't confirmed"
            ended = data.get("pass") is True and facts.get("exit") == "0"
            failed = failed or "**NO**" in cleaned or any(c.startswith("**FAIL**") for c in cells)
            if any(c != "pass" for c in cells):
                untested = True
            elif not ended:
                failed = True
            print(
                f"| {name} | {via} | {first} | {shown} | {records_cell(results)} | {wakes_cell(results)} | {spans} "
                f"| {facts.get('exit', '?')} | {cleaned} |"
            )
        if not found:
            untested = True
            print(f"| {name} | - | untested | untested | - | - | - | - | - |")
    if sized:
        sizes_table(sized)
    print(f"\nBuild: `{run['build']}`")
    if failed or untested:
        print("\n**Not a full pass.** Every case must pass, on the first and on later turns.")
        return 1 if failed else 3
    print("\nAll cases passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
