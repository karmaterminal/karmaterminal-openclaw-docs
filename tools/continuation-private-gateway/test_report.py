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


class Table(unittest.TestCase):
    def table(self, cases):
        with tempfile.TemporaryDirectory() as tmp:
            for name, (rows, exit_code, build) in cases.items():
                run = f"build={build}\nno_opt=0 parent_revision=0 long_id=0\nexit={exit_code}\nprocesses_left=0\n"
                pathlib.Path(tmp, f"{name}.run.txt").write_text(run)
                if rows is not None:
                    data = {"want": WANT, "results": rows, "pass": all(r["pass"] for r in rows)}
                    pathlib.Path(tmp, f"{name}.json").write_text(json.dumps(data))
            done = subprocess.run(
                [sys.executable, str(HERE / "report.py"), tmp], capture_output=True, text=True, check=True
            )
            return done.stdout

    def line(self, text, name):
        return next(row for row in text.splitlines() if row.startswith(f"| {name} |"))

    def test_a_case_that_never_ran_is_untested(self):
        text = self.table({"del-msg-direct": ([turn(1), turn(2)], 0, BUILD)})
        self.assertIn("| pass | pass |", self.line(text, "`continue_delegate`, message-only ending"))
        self.assertIn("untested | untested", self.line(text, "`continue_work`, normal ending"))
        self.assertIn("Not a full pass", text)

    def test_a_case_without_a_result_file_is_untested(self):
        text = self.table({"del-msg-direct": (None, 124, BUILD)})
        row = self.line(text, "`continue_delegate`, message-only ending")
        self.assertIn("untested | untested", row)
        self.assertIn("| 124 |", row)

    def test_a_lost_answer_is_named_even_when_the_record_succeeded(self):
        lost = turn(2, False, after={**GOOD, "ret": 0, "RETURNED": 0})
        text = self.table({"del-msg-direct": ([turn(1), lost], 1, BUILD)})
        row = self.line(text, "`continue_delegate`, message-only ending")
        self.assertIn("| pass | **FAIL**: answers back 0 of 1 | delegate succeeded |", row)

    def test_a_repeat_after_the_restart_is_named(self):
        twice = turn(1, False, after={**GOOD, "child": 2}, noReplay=False)
        text = self.table({"del-msg-direct": ([twice], 1, BUILD)})
        row = self.line(text, "`continue_delegate`, message-only ending")
        self.assertIn("child runs 2 of 1, changed after a restart", row)

    def test_a_turn_cut_off_before_the_last_check_is_untested(self):
        cut = turn(1, False)
        del cut["after"]
        text = self.table({"del-msg-direct": ([cut], 1, BUILD)})
        self.assertIn("untested | untested", self.line(text, "`continue_delegate`, message-only ending"))

    def test_a_case_that_skipped_a_planned_step_says_so(self):
        short = turn(1, False, missed=["prompt step 2 (delegate)"])
        text = self.table({"del-msg-direct": ([short, turn(2)], 1, BUILD)})
        row = self.line(text, "`continue_delegate`, message-only ending")
        self.assertIn("**NOT TESTED AS WRITTEN**: never ran prompt step 2 (delegate) | pass", row)
        self.assertIn("Not a full pass", text)

    def test_mixed_builds_are_called_out(self):
        text = self.table(
            {"del-msg-direct": ([turn(1)], 0, BUILD), "del-text-direct": ([turn(1)], 0, "b" * 40)}
        )
        self.assertIn("different builds", text)


if __name__ == "__main__":
    unittest.main()
