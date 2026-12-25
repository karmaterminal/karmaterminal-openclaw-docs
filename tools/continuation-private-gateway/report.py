#!/usr/bin/env python3
"""Print one table for a directory of private-Gateway results.

Every known case gets a row. A case with no finished result is "untested", never "pass".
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
        return "**NOT TESTED AS WRITTEN**: never ran " + ", ".join(row["missed"])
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


def main(directory):
    out = pathlib.Path(directory)
    print("| Case | Calls | First turn | Later turns | Records | Spans (local receiver) | Exit | Left running |")
    print("| --- | --- | --- | --- | --- | --- | --- | --- |")
    ok = True
    builds = set()
    for shape, name in CASES.items():
        found = False
        for via in ("direct", "script"):
            facts = run_facts(out / f"{shape}-{via}.run.txt")
            if not facts:
                continue
            found = True
            builds.add(facts.get("build", "unknown"))
            path = out / f"{shape}-{via}.json"
            data = json.loads(path.read_text()) if path.exists() else {"results": [], "want": {}}
            results = [{**r, "want": data["want"]} for r in data["results"]]
            first = round_cell(results, 1)
            numbers = [r["round"] for r in results if r["round"] > 1]
            later = [round_cell(results, n) for n in numbers] or ["untested"]
            shown = later[0] if len(set(later)) == 1 else "; ".join(f"{n}: {c}" for n, c in zip(numbers, later))
            spans = "/".join(str(r.get("spans", 0)) for r in results) or "0"
            ok = ok and data.get("pass") is True and facts.get("exit") == "0"
            print(
                f"| {name} | {via} | {first} | {shown} | {records_cell(results)} | {spans} "
                f"| {facts.get('exit', '?')} | {facts.get('processes_left', '?')} |"
            )
        if not found:
            ok = False
            print(f"| {name} | - | untested | untested | - | - | - | - |")
    print()
    print("Build: " + (", ".join(f"`{b}`" for b in sorted(builds)) or "none"))
    if len(builds) > 1:
        ok = False
        print("\n**These results are from different builds.**")
    print("\nAll cases passed." if ok else "\n**Not a full pass.** Every case must pass, on the first and on later turns.")


main(sys.argv[1])
