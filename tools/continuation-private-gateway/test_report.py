import json
import pathlib
import subprocess
import sys
import tempfile
import unittest

HERE = pathlib.Path(__file__).parent
BUILD = "a" * 40
WANT = {"wake": 0, "child": 1, "ret": 1}
GOOD = {"wake": 0, "child": 1, "ret": 1, "DONE": 1, "WOKE": 0, "RETURNED": 1}


def turn(number, passed=True, **changes):
    row = {
        "round": number,
        "pass": passed,
        "after": dict(GOOD),
        "noReplay": True,
        "recordsClean": True,
        "spans": 100,
        "records": [{"kind": "delegate", "status": "succeeded"}],
    }
    row.update(changes)
    return row


CASES = "work-text work-msg wake-empty prompt-empty del-text del-msg wake-del-text wake-del-msg wake-del-empty \
prompt-del-empty del-busy work-busy dup-inbound restart-work restart-child wake-silent wake-bad-send wake-error wake-chain work-empty wake-visited child-wake-empty child-wake-never".split()


class Table(unittest.TestCase):
    def report(self, cases, rounds=2):
        """cases: name -> (rows, exit code, changes to the run facts or the result file)."""
        with tempfile.TemporaryDirectory() as tmp:
            pathlib.Path(tmp, "run.json").write_text(json.dumps({"run": "r1", "build": BUILD, "rounds": rounds}))
            for name, (rows, exit_code, changes) in cases.items():
                facts = {"run": "r1", "build": BUILD, "exit": exit_code, "still_running": "no", "long_history": "0"}
                facts.update({k: v for k, v in changes.items() if k in facts})
                lines = [f"{k}={v}\n" for k, v in facts.items() if k != "long_history"]
                lines.append(f"no_opt=0 long_history={facts['long_history']}\n")
                pathlib.Path(tmp, f"{name}.run.txt").write_text("".join(lines))
                if rows is not None:
                    data = {"want": WANT, "results": rows, "pass": all(r["pass"] for r in rows), "cleaned": True}
                    data.update({k: v for k, v in changes.items() if k in data})
                    pathlib.Path(tmp, f"{name}.json").write_text(json.dumps(data))
            return subprocess.run([sys.executable, str(HERE / "report.py"), tmp], capture_output=True, text=True)

    def table(self, cases, code):
        done = self.report(cases)
        self.assertEqual(done.returncode, code, done.stdout + done.stderr)
        return done.stdout

    def full(self, rows=None, rounds=2, **changes):
        rows = rows if rows is not None else [turn(1), turn(2)]
        good = {f"{name}-direct": ([turn(n + 1) for n in range(rounds)], 0, {}) for name in CASES}
        return self.report({**good, "del-msg-direct": (rows, 0, changes)}, rounds)

    def test_every_case_on_first_and_later_turns_is_a_full_pass(self):
        done = self.full()
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertIn("All cases passed.", done.stdout)

    def test_a_first_turn_alone_is_not_a_full_pass(self):
        last_missing = self.full([turn(1), turn(2)], rounds=3)
        for done in (self.full([turn(1)]), self.full([]), self.full([turn(1)], rounds=1), last_missing):
            self.assertEqual(done.returncode, 3, done.stdout)
            self.assertIn("Not a full pass", done.stdout)

    def test_turns_that_do_not_match_the_run_are_a_failure(self):
        for rows in ([turn(1), turn(1)], [turn(1), turn(2), turn(3)], [turn(0), turn(1), turn(2)]):
            self.assertEqual(self.full(rows).returncode, 1)

    def test_a_cleanup_that_was_not_confirmed_is_a_failure(self):
        for changes in ({"cleaned": False}, {"still_running": "yes"}, {"still_running": "unknown"}):
            done = self.full(**changes)
            self.assertEqual(done.returncode, 1, done.stdout)
            self.assertIn("**NO**", self.line(done.stdout, "`continue_delegate`, message-only ending"))

    def test_a_failing_exit_or_verdict_is_a_failure_even_when_every_turn_passed(self):
        self.assertEqual(self.full(exit=1).returncode, 1)
        self.assertEqual(self.full(**{"pass": False}).returncode, 1)

    def test_results_of_another_run_or_build_are_refused(self):
        for changes in ({"run": "r0"}, {"build": "b" * 40}):
            done = self.full(**changes)
            self.assertEqual(done.returncode, 1)
            self.assertNotIn("All cases passed", done.stdout)

    def line(self, text, name):
        return next(row for row in text.splitlines() if row.startswith(f"| {name} |"))

    def test_a_case_that_never_ran_is_untested(self):
        text = self.table({"del-msg-direct": ([turn(1), turn(2)], 0, {})}, 3)
        self.assertIn("| pass | pass |", self.line(text, "`continue_delegate`, message-only ending"))
        self.assertIn("untested | untested", self.line(text, "`continue_work`, normal ending"))
        self.assertIn("Not a full pass", text)

    def test_a_case_without_a_result_file_is_untested(self):
        text = self.table({"del-msg-direct": (None, 124, {})}, 3)
        row = self.line(text, "`continue_delegate`, message-only ending")
        self.assertIn("untested | untested", row)
        self.assertIn("| 124 |", row)

    def test_a_lost_answer_is_named_even_when_the_record_succeeded(self):
        lost = turn(2, False, after={**GOOD, "ret": 0, "RETURNED": 0})
        text = self.table({"del-msg-direct": ([turn(1), lost], 1, {})}, 1)
        row = self.line(text, "`continue_delegate`, message-only ending")
        self.assertIn("| pass | **FAIL**: answers back 0 of 1 | delegate succeeded | - |", row)

    def test_a_repeat_after_the_restart_is_named(self):
        twice = turn(1, False, after={**GOOD, "child": 2}, noReplay=False)
        text = self.table({"del-msg-direct": ([twice], 1, {})}, 1)
        row = self.line(text, "`continue_delegate`, message-only ending")
        self.assertIn("child runs 2 of 1, changed after a restart", row)

    def test_a_turn_cut_off_before_the_last_check_is_untested(self):
        cut = turn(1, False)
        del cut["after"]
        text = self.table({"del-msg-direct": ([cut], 1, {})}, 3)
        self.assertIn("untested | untested", self.line(text, "`continue_delegate`, message-only ending"))

    def test_silence_passes_only_where_the_case_plans_it(self):
        silent = {**GOOD, "wake": 1, "child": 0, "ret": 0, "RETURNED": 0}
        for want, code in (({"woke": 0}, 3), ({}, 1)):
            rows = [turn(n, code == 3, after=silent) for n in (1, 2)]
            want = {"wake": 1, "child": 0, "ret": 0, **want}
            text = self.table({"wake-silent-direct": (rows, 0 if code == 3 else 1, {"want": want})}, code)
            row = self.line(text, "wake that chooses to say nothing")
            self.assertIn("| 0 of 1 |", row)
            self.assertEqual("wakes: posted 0 of 1" in row, code == 1)

    def test_a_long_run_shows_each_prompt_and_thread(self):
        sizes = [{"role": "prompt", "bytes": 834, "thread": "a"}, {"role": "wake", "bytes": 524288, "thread": "b"}, {"role": "wake", "bytes": 900, "thread": "b"}]
        text = self.table({"wake-chain-direct": ([turn(1, sizes=sizes), turn(2)], 0, {"long_history": "1"})}, 3)
        self.assertIn("| wake that asks for another wake | 1 | pass | 834 | 524,288, 900 | - | yes, no | ? |", text)
        self.assertNotIn("Prompt sizes", self.table({"wake-chain-direct": ([turn(1), turn(2)], 0, {})}, 3))

    def test_a_case_that_skipped_a_planned_step_says_so(self):
        short = turn(1, False, missed=["prompt step 2 (delegate)"])
        text = self.table({"del-msg-direct": ([short, turn(2)], 1, {})}, 3)
        row = self.line(text, "`continue_delegate`, message-only ending")
        self.assertIn("**NOT TESTED AS WRITTEN**: missing prompt step 2 (delegate) | pass", row)
        self.assertIn("Not a full pass", text)


if __name__ == "__main__":
    unittest.main()
