"""Checks what counts as tested, with node alone: no Gateway, no model, no network."""
import json
import pathlib
import shutil
import subprocess
import unittest

HERE = pathlib.Path(__file__).parent
LIMIT = 512 * 1024


@unittest.skipUnless(shutil.which("node"), "needs node")
class Conditions(unittest.TestCase):
    def ask(self, call):
        code = f"import * as c from {json.dumps((HERE / 'conditions.mjs').as_uri())}; console.log(JSON.stringify({call}))"
        done = subprocess.run(["node", "--input-type=module", "-e", code], capture_output=True, text=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        return json.loads(done.stdout)

    def sizes(self, turn, prompt, wake=None):
        found = [{"role": "prompt", "bytes": prompt}] + ([{"role": "wake", "bytes": wake}] if wake else [])
        return self.ask(f"c.missedSizes({turn}, {json.dumps(found)}, {1 if wake else 0})")

    def test_the_sizes_of_a_real_run_are_accepted(self):
        for turn, prompt, wake in ((1, 409082, 408954), (2, 520288, 520162), (3, 524288, 524162), (4, 614288, 614160)):
            self.assertEqual(self.sizes(turn, prompt, wake), [], turn)
            self.assertEqual(self.sizes(turn, prompt), [], turn)

    def test_four_turns_that_all_stay_below_the_limit_are_not_a_long_history_run(self):
        self.assertEqual(self.sizes(1, 409082, 409082), [])
        for turn in (2, 3, 4):
            missed = self.sizes(turn, 409082, 409082)
            self.assertEqual(len(missed), 2, missed)
            self.assertIn("it was 409082 bytes", missed[0])

    def test_a_wake_of_the_wrong_size_is_missed_when_the_room_turn_was_right(self):
        self.assertEqual(self.sizes(4, 614288, 1775), ["a wake's prompt far above the limit (it was 1775 bytes)"])

    def test_a_wake_that_ran_without_a_measured_size_is_missed(self):
        self.assertEqual(
            self.ask('c.missedSizes(4, [{ role: "prompt", bytes: 614288 }], 1)'),
            ["a wake's prompt far above the limit (not measured)"],
        )

    def test_only_the_first_wake_has_to_carry_the_conversation(self):
        found = [{"role": "prompt", "bytes": 614288}, {"role": "wake", "bytes": 614160}, {"role": "wake", "bytes": 900}]
        self.assertEqual(self.ask(f"c.missedSizes(4, {json.dumps(found)}, 2)"), [])

    def test_a_band_never_reaches_across_the_limit_by_more_than_it_says(self):
        self.assertEqual(len(self.sizes(2, LIMIT)), 1)
        self.assertEqual(len(self.sizes(4, LIMIT + 1)), 1)

    def test_a_person_who_writes_during_the_wake_counts(self):
        self.assertEqual(self.ask("c.missedVisit({ runningBefore: true, runningAfter: true })"), [])

    def test_a_person_who_writes_too_early_or_too_late_does_not(self):
        for visit in ("undefined", "{ runningBefore: false, runningAfter: false }", "{ runningBefore: true, runningAfter: false }"):
            self.assertEqual(self.ask(f"c.missedVisit({visit})"), ["a person's message while the wake was running"], visit)


if __name__ == "__main__":
    unittest.main()
