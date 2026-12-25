"""Runs run.sh with stand-ins for OpenClaw: no Gateway, no model, no network."""
import json
import os
import pathlib
import shutil
import signal
import subprocess
import tempfile
import time
import unittest

HERE = pathlib.Path(__file__).parent

# Stands in for node: writes the result file a passing case writes, after the setup line it is given.
NODE = """#!/usr/bin/env bash
[ "$1" = --version ] && { echo v0; exit 0; }
out=${@: -1} rounds=${@: -2:1}
%s
python3 -I - "$out" "$rounds" <<'PY'
import json, sys
want = {"wake": 1, "child": 0, "ret": 0}
after = {"wake": 1, "child": 0, "ret": 0, "DONE": 1, "WOKE": 1, "RETURNED": 0}
rows = [{"round": n + 1, "pass": True, "after": after, "noReplay": True, "recordsClean": True, "spans": 1}
        for n in range(int(sys.argv[2]))]
json.dump({"want": want, "results": rows, "pass": True, "cleaned": True}, open(sys.argv[1], "w"))
PY
"""

# Stands in for bwrap: leaves a real sandbox running and says the case ran in it.
LEAKY = """#!/usr/bin/env bash
setsid %s --unshare-pid --dev-bind / / --proc /proc --info-fd 8 sleep 60 </dev/null >/dev/null 2>&1 &
echo $! >"%s"
sleep 1
"""


@unittest.skipUnless(shutil.which("bwrap"), "needs bwrap")
class Run(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = pathlib.Path(tmp.name)
        self.build = self.tmp / "build"
        (self.build / "dist").mkdir(parents=True)
        git = ["git", "-C", str(self.build), "-c", "user.name=t", "-c", "user.email=t@example.com"]
        subprocess.run([*git, "init", "-q"], check=True)
        subprocess.run([*git, "commit", "-q", "--allow-empty", "-m", "x"], check=True)
        self.sha = subprocess.run([*git, "rev-parse", "HEAD"], check=True, capture_output=True, text=True).stdout.strip()
        self.info({"commit": self.sha})
        self.node("")

    def info(self, data):
        (self.build / "dist/build-info.json").write_text(json.dumps(data))

    def node(self, line):
        path = self.tmp / "node"
        path.write_text(NODE % line)
        path.chmod(0o755)

    def run_it(self, *more, out="out", path=None):
        command = ["bash", str(HERE / "run.sh"), "--build", str(self.build), "--sha", self.sha]
        command += ["--out", str(self.tmp / out), "--work", str(self.tmp / "w"), "--node", str(self.tmp / "node")]
        env = {**os.environ, "PATH": f"{path}:{os.environ['PATH']}"} if path else None
        return subprocess.run([*command, *more], capture_output=True, text=True, env=env, timeout=120)

    def test_a_chosen_case_that_passes_is_not_a_full_pass(self):
        done = self.run_it("--cases", "work-text:direct")
        self.assertEqual(done.returncode, 3, done.stdout + done.stderr)
        self.assertIn("work-text direct: exit 0, still running: no", done.stdout)
        self.assertIn("Not a full pass", done.stdout)

    def test_a_process_that_detaches_and_changes_its_home_ends_with_the_case(self):
        mark = self.tmp / "alive"
        loop = f"while :; do date +%s%N >{mark}; sleep 0.1; done"
        self.node(f"trap '' TERM; HOME=/elsewhere setsid bash -c \"trap '' TERM; {loop}\" </dev/null >/dev/null 2>&1 &\nsleep 1")
        done = self.run_it("--cases", "work-text:direct")
        self.assertIn("exit 0, still running: no", done.stdout)
        seen = mark.read_text()
        self.assertTrue(seen)
        time.sleep(1)
        self.assertEqual(mark.read_text(), seen)

    def test_a_case_that_runs_too_long_is_untested_and_leaves_nothing(self):
        self.node("trap '' TERM; sleep 60")
        done = self.run_it("--cases", "work-text:direct", "--limit", "1")
        self.assertEqual(done.returncode, 3, done.stdout + done.stderr)
        self.assertIn("exit 124, still running: no", done.stdout)

    def test_a_process_left_over_stops_the_run_and_the_next_one(self):
        fake, pid = self.tmp / "bin", self.tmp / "pid"
        fake.mkdir()
        (fake / "bwrap").write_text(LEAKY % (shutil.which("bwrap"), pid))
        (fake / "bwrap").chmod(0o755)
        self.node("exit 1")
        try:
            # run.sh starts a case with a plain PATH, so the stand-in goes next to node.
            shutil.copy(fake / "bwrap", self.tmp / "bwrap")
            done = self.run_it("--cases", "work-text:direct work-msg:direct", path=fake)
            self.assertEqual(done.returncode, 7, done.stdout + done.stderr)
            self.assertIn("still running: yes", done.stderr)
            self.assertNotIn("work-msg direct:", done.stdout)
            again = self.run_it("--cases", "work-text:direct", out="out2")
            self.assertEqual(again.returncode, 7, again.stdout + again.stderr)
        finally:
            os.killpg(int(pid.read_text()), signal.SIGKILL)

    def test_old_results_are_refused(self):
        self.assertEqual(self.run_it("--cases", "work-text:direct").returncode, 3)
        done = self.run_it("--cases", "work-msg:direct")
        self.assertEqual(done.returncode, 2)
        self.assertIn("already has files", done.stderr)

    def test_a_build_that_only_mentions_the_commit_is_refused(self):
        self.info({"commit": "b" * 40, "note": self.sha})
        self.assertEqual(self.run_it("--cases", "work-text:direct").returncode, 8)

    def test_a_long_history_runs_four_turns_and_not_fewer(self):
        done = self.run_it("--cases", "wake-empty:direct", "--long-history")
        self.assertEqual(done.returncode, 3, done.stdout + done.stderr)
        self.assertEqual(json.loads((self.tmp / "out/run.json").read_text())["rounds"], 4)
        self.assertIn("long_history=1", (self.tmp / "out/wake-empty-direct.run.txt").read_text())
        few = self.run_it("--cases", "wake-empty:direct", "--long-history", "--rounds", "3", out="out2")
        self.assertEqual(few.returncode, 2)

    def test_no_turns_and_unknown_cases_are_refused(self):
        for more in (("--rounds", "0"), ("--rounds", "x"), ("--cases", "nope:direct"), ("--cases", "work-text:other")):
            self.assertEqual(self.run_it(*more).returncode, 2, more)


@unittest.skipIf(os.getuid() == 0, "root can read everything")
class Alive(unittest.TestCase):
    """alive.sh against a made-up /proc, for process 7 in namespace 42."""

    def alive(self, status=None, ns=None, exists=True, args="7 42"):
        with tempfile.TemporaryDirectory() as tmp:
            proc = pathlib.Path(tmp)
            (proc / "self").mkdir()
            if exists:
                (proc / "7/ns").mkdir(parents=True)
                (proc / "7/status").write_text(status or "")
                if status is None:
                    (proc / "7/status").chmod(0)
                if ns:
                    (proc / "7/ns/pid").symlink_to(f"pid:[{ns}]")
            script = f'set -uo pipefail; . "{HERE}/alive.sh"; alive {args} "{proc}"'
            return subprocess.run(["bash", "-c", script], capture_output=True, text=True, check=True).stdout.strip()

    def status(self, state="S (sleeping)", uid=os.getuid(), nested="\t1"):
        return f"State:\t{state}\nUid:\t{uid}\t0\t0\t0\nNSpid:\t7{nested}\n"

    def test_it_is_alive_while_its_first_process_is(self):
        self.assertEqual(self.alive(self.status(), ns=42), "yes")
        self.assertEqual(self.alive(None, ns=42), "yes")

    def test_what_cannot_be_read_is_unknown(self):
        self.assertEqual(self.alive(self.status()), "unknown")
        self.assertEqual(self.alive(None), "unknown")
        self.assertEqual(self.alive("Name:\tx\n"), "unknown")
        for args in ("'' 42", "7 ''", "'' ''"):
            self.assertEqual(self.alive(self.status(), ns=42, args=args), "unknown")

    def test_only_a_fact_that_was_read_says_no(self):
        self.assertEqual(self.alive(exists=False), "no")
        self.assertEqual(self.alive(self.status(), ns=41), "no")
        self.assertEqual(self.alive(self.status(state="Z (zombie)")), "no")
        self.assertEqual(self.alive(self.status(uid=os.getuid() + 1)), "no")
        self.assertEqual(self.alive(self.status(nested="")), "no")


if __name__ == "__main__":
    unittest.main()
