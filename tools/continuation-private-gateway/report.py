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
}


def run_facts(path):
    facts = {}
    if path.exists():
        for line in path.read_text().splitlines():
            for part in line.split(" ") if line.startswith("no_opt=") else [line]:
                key, _, value = part.partition("=")
                facts[key] = value
    return facts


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
    names = (("wake", "WOKE", "wakes"), ("child", None, "child runs"), ("ret", "RETURNED", "answers back"))
    for key, post, name in names:
        seen = got.get(key, 0)
        if seen != want[key]:
            why.append(f"{name} {seen} of {want[key]}")
        elif post and got.get(post, 0) != want[key]:
            why.append(f"{name}: posted {got.get(post, 0)} of {want[key]}")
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
    print("| Case | Calls | First turn | Later turns | Records | Spans (local receiver) | Exit | Cleaned up |")
    print("| --- | --- | --- | --- | --- | --- | --- | --- |")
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
                f"| {name} | {via} | {first} | {shown} | {records_cell(results)} | {spans} "
                f"| {facts.get('exit', '?')} | {cleaned} |"
            )
        if not found:
            untested = True
            print(f"| {name} | - | untested | untested | - | - | - | - |")
    print(f"\nBuild: `{run['build']}`")
    if failed or untested:
        print("\n**Not a full pass.** Every case must pass, on the first and on later turns.")
        return 1 if failed else 3
    print("\nAll cases passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
