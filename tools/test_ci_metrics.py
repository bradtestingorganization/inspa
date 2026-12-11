"""Tests for tools/ci_metrics.py (#1135). Stdlib only, no network: python3 -m unittest discover -s tools -p 'test_*.py'"""
from __future__ import annotations

import io
import os
import sys
import unittest
from contextlib import redirect_stdout
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ci_metrics as cm  # noqa: E402


def run(rid, sha, conclusion, created, started, updated, attempt=1):
    return {"id": rid, "head_sha": sha, "conclusion": conclusion, "created_at": created, "run_started_at": started,
            "updated_at": updated, "run_attempt": attempt}


def job(name, conclusion, started, completed):
    return {"name": name, "conclusion": conclusion, "started_at": started, "completed_at": completed}


T = "2026-12-10T10:{:02d}:00Z".format

# Head a: red at 10:10 (perf), then a green rerun of the same run (attempt 2) ending 10:30. Head b: only red.
# Head c: only cancelled (a newer push replaced it). Head d: green on the first try, 10:00 -> 10:08.
RED_A = run(1, "a", "failure", T(0), T(0), T(10))
GREEN_A = run(2, "a", "success", T(12), T(12), T(30), attempt=2)
RED_B = run(3, "b", "failure", T(0), T(0), T(14))
CANCEL_C = run(4, "c", "cancelled", T(0), T(0), T(3))
GREEN_D = run(5, "d", "success", T(0), T(0), T(8))
RUNS = [RED_A, GREEN_A, RED_B, CANCEL_C, GREEN_D]


class Pct(unittest.TestCase):
    def test_nearest_rank(self):
        self.assertIsNone(cm.pct([], 75))
        self.assertEqual(cm.pct([5.0], 75), 5.0)
        self.assertEqual(cm.pct([4.0, 1.0, 3.0, 2.0], 75), 3.0)
        self.assertEqual(cm.pct([4.0, 1.0, 3.0, 2.0], 50), 2.0)
        self.assertEqual(cm.pct([4.0, 1.0, 3.0, 2.0], 100), 4.0)


class Summarize(unittest.TestCase):
    def setUp(self):
        self.m = cm.summarize(RUNS)

    def test_outcomes_and_cancelled_left_out(self):
        self.assertEqual(self.m["outcomes"], {"success": 2, "failure": 2, "cancelled": 1})
        self.assertEqual(self.m["all_p75"], 14.0)  # 8, 10, 14, 18: cancelled's 3 is not among them
        self.assertEqual(self.m["success_p75"], 18.0)
        self.assertEqual(self.m["success_max"], 18.0)

    def test_push_to_green_spans_the_red_run_and_the_rerun(self):
        # a: 10:00 -> 10:30 = 30; d: 8. b is counted as only red; c (cancelled) is neither.
        self.assertEqual(self.m["push_to_green_p75"], 30.0)
        self.assertEqual(self.m["push_to_green_p50"], 8.0)
        self.assertEqual((self.m["heads_green"], self.m["heads_never_green"]), (2, 1))

    def test_first_pass_rate_counts_only_attempt_one_greens(self):
        self.assertEqual(self.m["first_pass_green_rate"], 0.25)  # d of a-red, a-green(2), b, d

    def test_required_checks_come_from_board(self):
        self.assertEqual(self.m["required_checks"], list(cm.board.REQUIRED_CHECKS))
        self.assertNotIn("job_queue_p75", self.m)


class Jobs(unittest.TestCase):
    def setUp(self):
        jobs = {
            1: [job("check", "success", T(0), T(6)), job("perf", "failure", T(4), T(10)),
                job("e2e (1)", "success", T(1), T(9)), job("e2e (2)", "success", "2026-12-10T10:01:00Z",
                                                            "2026-12-10T10:01:20Z")],
            5: [job("check", "success", T(0), T(5)), job("perf", "success", T(0), T(7)),
                job("e2e (1)", "success", T(1), T(8)), job("desktop", "success", T(0), T(5))],
            3: [job("e2e (3)", "timed_out", T(2), T(12)), job("perf", "failure", T(1), T(9))],
        }
        self.m = cm.summarize(RUNS, jobs)

    def test_a_skipped_required_job_did_no_work(self):
        # run 1: check, perf (red, 6 min), e2e (1) worked, e2e (2) ran 20 s; run 5: check, perf, e2e (1) (desktop is
        # not required); run 3: e2e (3) and perf, both red.
        self.assertEqual(self.m["required_jobs_that_worked_avg"], (3 + 3 + 2) / 3)
        self.assertNotIn("e2e (3)", self.m["green_job_p75"])  # red only: no green time
        self.assertNotIn("e2e (2)", self.m["green_job_p75"])
        self.assertNotIn("desktop", self.m["green_job_p75"])
        self.assertEqual(self.m["green_job_p75"]["check"], 6.0)
        self.assertEqual(self.m["green_job_runs"]["e2e (1)"], 2)

    def test_queue_wait_is_the_last_required_job_start(self):
        # run 1: last start 10:04 -> 4; run 5: 10:01 -> 1; run 3: 10:02 -> 2.
        self.assertEqual(self.m["job_queue_p75"], 4.0)
        self.assertEqual(self.m["job_queue_p50"], 2.0)

    def test_red_runs_by_job(self):
        self.assertEqual(self.m["red_runs_by_job"], {"perf": 2, "e2e (3)": 1})

    def test_render_says_each_number(self):
        out = cm.render(self.m, "last 7 days")
        for want in ("push to green p75: 30.0 min", "success-path p75: 18.0 min", "all-runs p75: 14.0 min",
                     "first-pass green rate: 25%", "required jobs: 6", "job queue wait p75: 4.0 min",
                     "red runs by failing required job: perf 2, e2e (3) 1"):
            self.assertIn(want, out)


class Main(unittest.TestCase):
    def test_since_and_jobs_read_only_through_board_gh(self):
        calls = []

        def gh(method, path, body=None, ok404=False):
            calls.append((method, path))
            if "/jobs" in path:
                return {"jobs": [job("check", "success", T(0), T(6))]}
            return {"workflow_runs": [GREEN_D, CANCEL_C]}

        out = io.StringIO()
        with mock.patch.object(cm.board, "gh", gh), mock.patch.object(cm.board, "repo", lambda: "o/r"), \
                redirect_stdout(out):
            self.assertEqual(cm.main(["--since", "2026-12-10T23:30:00Z", "--jobs"]), 0)
        self.assertTrue(all(m == "GET" for m, _ in calls))
        self.assertIn("created=>=2026-12-10T23:30:00Z", calls[0][1])
        self.assertIn("event=pull_request", calls[0][1])
        self.assertEqual([p for _, p in calls[1:]], ["repos/o/r/actions/runs/5/jobs?per_page=100"])  # not cancelled
        self.assertIn("since 2026-12-10T23:30:00Z: 2 completed", out.getvalue())


# Playwright's list-reporter tail: numbered headers for every red test (flaky ones too), then the summary blocks.
# One failed test in the whole-suite project `e2e`, one flaky test that must not count.
LOG_SUITE = "\n".join(f"2026-12-11T06:40:01.1Z {line}" for line in [
    "  1) [e2e] › e2e/v3-canvas.spec.ts:210:5 › reduced motion › T-CV-06: header lane ────────",
    "  2) [e2e] › e2e/editor-overlay.spec.ts:579:1 › OV-9: double-click the title ───",
    "    Error: expect(received).toBe(expected)",
    "  1 failed",
    "    [e2e] › e2e/v3-canvas.spec.ts:210:5 › reduced motion › T-CV-06: header lane ─────────",
    "  1 flaky",
    "    [e2e] › e2e/editor-overlay.spec.ts:579:1 › OV-9: double-click the title ───",
    "  2 skipped",
    "  40 passed (6.1m)",
]) + "\n"
# The same test in its own selected project, plus a second failure.
LOG_PROJECT = "\n".join(f"2026-12-11T07:10:00.0Z {line}" for line in [
    "  2 failed",
    "    [v3-canvas] › e2e/v3-canvas.spec.ts:211:7 › reduced motion › T-CV-06: header lane",
    "    [editor-surfaces] › e2e/editor-surfaces.spec.ts:9:1 › SF-8: drop ───",
    "  12 passed (3.0m)",
]) + "\n"

def red(rid, branch, names, at=T(0)):
    return ({"id": rid, "head_branch": branch, "created_at": at}, {"started_at": at}, names)


class Reds(unittest.TestCase):
    def test_failed_tests_reads_the_failed_block_in_both_project_forms(self):
        cv06 = "e2e/v3-canvas.spec.ts › reduced motion › T-CV-06: header lane"
        self.assertEqual(cm.failed_tests(LOG_SUITE), {cv06})  # not OV-9: it passed on its retry (flaky)
        self.assertEqual(cm.failed_tests(LOG_PROJECT), {cv06, "e2e/editor-surfaces.spec.ts › SF-8: drop"})
        self.assertEqual(cm.failed_tests("2026-12-11T07:10:00.0Z   ✓  1 [e2e] › e2e/a.spec.ts:1:1 › ok (2s)\n"), set())

    def test_a_test_red_on_three_branches_is_main_red(self):
        r = cm.red_tests([
            red(1, "a", {"x"}, T(1)), red(2, "b", {"x"}, T(5)), red(3, "c", {"x", "y"}, T(3)),
            red(3, "c", {"x"}, T(3)),  # a second red shard of run 3
            red(4, "a", {"y"}, T(2)), red(5, "d", set(), T(2)),  # run 5: a red shard with no test line
        ])
        self.assertEqual(r["e2e_red_runs"], 5)
        self.assertEqual(r["e2e_red_runs_only_main_red"], 2)  # runs 1 and 2; run 3 also failed y (2 branches)
        self.assertEqual(r["unparsed_jobs"], 1)
        top = r["tests"][0]
        self.assertEqual((top["test"], top["branches"], top["jobs"], top["main_red"]), ("x", 3, 4, True))
        self.assertEqual((top["first"], top["last"]), (T(1), T(5)))
        self.assertFalse(r["tests"][1]["main_red"])
        self.assertIn("main-red 3 branches, 4 jobs, 10:01-10:05: x", cm.render_reds(r))

    def test_reds_reads_logs_of_red_e2e_shards_only(self):
        logs = []

        def gh(method, path, body=None, ok404=False):
            if "/jobs" in path:
                return {"jobs": [dict(job("e2e (3)", "failure", T(0), T(9)), id=31),
                                 dict(job("check", "failure", T(0), T(6)), id=32),
                                 dict(job("e2e (1)", "success", T(0), T(8)), id=33)]}
            return {"workflow_runs": [dict(RED_B, head_branch="agent/1-x")]}

        def job_log(jid):
            logs.append(jid)
            return LOG_SUITE

        out = io.StringIO()
        with mock.patch.object(cm.board, "gh", gh), mock.patch.object(cm.board, "repo", lambda: "o/r"), \
                mock.patch.object(cm.board, "job_log", job_log), redirect_stdout(out):
            self.assertEqual(cm.main(["--days", "1", "--reds"]), 0)
        self.assertEqual(logs, [31])
        self.assertIn("e2e-red runs: 1; failed only on likely main-red tests", out.getvalue())
        self.assertIn("1 branches, 1 jobs", out.getvalue())


if __name__ == "__main__":
    unittest.main()
