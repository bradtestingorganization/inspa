"""Tests for tools/ci_metrics.py (#1135). Stdlib only, no network: python3 -m unittest discover -s tools -p 'test_*.py'"""
from __future__ import annotations

import io
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ci_metrics as cm  # noqa: E402

_ENV = mock.patch.dict(os.environ, {"INSPA_CI_METRICS_NO_CACHE": "1"})  # fixtures reuse run ids: no shared cache


# board.QUOTA is filled by any real gh call an earlier test file made (unittest discover runs them in one process):
# start every test with the quota unknown, so ci_metrics' refusal (#1957) never fires on another file's leftovers.
_QUOTA = mock.patch.dict(cm.board.QUOTA, {"remaining": None, "reset": None, "warned": False})


def setUpModule():
    _ENV.start()
    _QUOTA.start()


def tearDownModule():
    _QUOTA.stop()
    _ENV.stop()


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
                     "first-pass green rate: 25%", "required jobs: 3", "job queue wait p75: 4.0 min",
                     "red runs by failing required job: perf 2, e2e (3) 1"):
            self.assertIn(want, out)


class GreenSteps(unittest.TestCase):
    """#1872: with --jobs, each green check and perf job's steps in minutes, slowest first, so a platform run sees
    which step holds the 7-min budget."""

    def setUp(self):
        def steps(*pairs):
            return [{"name": n, "started_at": a, "completed_at": b} for n, a, b in pairs]
        c1 = job("check", "success", T(0), T(8))
        c1["steps"] = steps(("npm ci", T(0), T(1)), ("vitest", T(1), T(6)), ("tools tests", T(6), T(8)))
        c5 = job("check", "success", T(0), T(6))
        c5["steps"] = steps(("npm ci", T(0), T(1)), ("vitest", T(1), T(5)), ("tools tests", T(5), T(5)))
        p5 = job("perf", "success", T(0), T(12))
        p5["steps"] = steps(("playwright", T(1), T(12)), ("unfinished", T(0), None))
        red = job("perf", "failure", T(0), T(9))
        red["steps"] = steps(("playwright", T(0), T(9)))
        e2e = job("e2e (1)", "success", T(0), T(8))
        e2e["steps"] = steps(("playwright", T(0), T(8)))
        self.m = cm.summarize(RUNS, {1: [c1, red, e2e], 5: [c5, p5]})

    def test_green_check_and_perf_steps_slowest_first(self):
        check = self.m["green_step_minutes"]["check"]
        self.assertEqual([r["step"] for r in check], ["vitest", "tools tests", "npm ci"])
        self.assertEqual((check[0]["p50"], check[0]["p75"], check[0]["runs"]), (4.0, 5.0, 2))
        # perf: the green run's steps only (the red one's 9 min is not a green time); an unfinished step has none.
        self.assertEqual(self.m["green_step_minutes"]["perf"], [{"step": "playwright", "p50": 11.0, "p75": 11.0, "runs": 1}])
        self.assertNotIn("e2e (1)", self.m["green_step_minutes"])  # only check and perf

    def test_render_lists_the_steps_under_their_job(self):
        out = cm.render(self.m, "last 7 days")
        self.assertIn("  check: green p75 8.0 min over 2 runs\n    step vitest: p75 5.0 min (p50 4.0 min, 2 runs)", out)
        self.assertIn("    step playwright: p75 11.0 min (p50 11.0 min, 1 runs)", out)

    def test_more_steps_than_listed_are_summed(self):
        many = {f"s{i}": [float(i)] for i in range(cm.STEP_TOP + 2)}
        rows = cm.green_steps(many)
        self.assertEqual(rows[0]["step"], f"s{cm.STEP_TOP + 1}")
        m = {**self.m, "green_job_p75": {"check": 8.0}, "green_job_runs": {"check": 1},
             "green_step_minutes": {"check": rows}}
        self.assertIn("    2 other steps: p75 1.0 min together", cm.render(m, "w"))


class PushToGreenParts(unittest.TestCase):
    """#1135: where each green head's push-to-green minutes went, so a platform run knows which lever is the limit."""

    def test_without_jobs_splits_reruns_from_the_green_run(self):
        p = cm.summarize(RUNS)["push_to_green_parts"]
        # a: 10:00 -> green attempt starts 10:12 (12 before), runs 18; d: 0 before, runs 8. 38 minutes in all.
        self.assertEqual((p["heads"], p["heads_with_jobs"]), (2, 0))
        self.assertEqual((p["before_green_attempt"]["p50"], p["before_green_attempt"]["p75"]), (0.0, 12.0))
        self.assertAlmostEqual(p["before_green_attempt"]["share"], 12 / 38)
        self.assertAlmostEqual(p["green_run"]["share"], 26 / 38)
        self.assertIsNone(p["green_queue"]["p50"])
        self.assertEqual(p["limit"], "green_run")

    def test_jobs_split_runner_wait_from_job_time(self):
        jobs = {2: [job("check", "success", T(12), T(19)), job("perf", "success", T(20), T(30))],
                5: [job("check", "success", T(0), T(8))]}
        p = cm.summarize(RUNS, jobs)["push_to_green_parts"]
        # a: queue 10:12 -> perf's start 10:20 = 8, work 10; d: queue 0, work 8.
        self.assertEqual(p["heads_with_jobs"], 2)
        self.assertEqual((p["green_queue"]["p50"], p["green_queue"]["p75"]), (0.0, 8.0))
        self.assertAlmostEqual(p["green_queue"]["share"], 8 / 38)
        self.assertAlmostEqual(p["green_work"]["share"], 18 / 38)
        self.assertEqual(p["limit"], "green_work")

    def test_a_long_runner_wait_is_named_the_limit(self):
        g = run(9, "q", "success", T(0), T(0), T(50))
        jobs = {9: [job("check", "success", T(0), T(7)), job("perf", "success", T(40), T(50))]}
        p = cm.summarize([g], jobs)["push_to_green_parts"]
        self.assertEqual((p["green_queue"]["p75"], p["green_work"]["p75"]), (40.0, 10.0))
        self.assertEqual(p["limit"], "green_queue")
        out = cm.render(cm.summarize([g], jobs), "last 1 days")
        self.assertIn("green run waiting for runners: p75 40.0 min (p50 40.0 min), 80% of push-to-green minutes", out)
        self.assertIn("limit: green run waiting for runners", out)

    def test_no_green_head_has_no_parts(self):
        self.assertIsNone(cm.summarize([RED_B, CANCEL_C])["push_to_green_parts"])
        self.assertNotIn("limit:", cm.render(cm.summarize([RED_B]), "x"))

    def test_render_names_the_limit_and_each_target(self):
        out = cm.render(cm.summarize(RUNS), "last 7 days")
        self.assertIn("before the green attempt (reds, reruns, its wait to start): p75 12.0 min (p50 0.0 min), "
                      "32% of push-to-green minutes", out)
        self.assertIn("limit: green run, start to end (add --jobs to split runner wait from job time)", out)
        # push to green p75 30 (target < 12), first pass 1 of 4 (target 75%).
        self.assertIn("targets: push to green p75 < 12 min MISSED; first-pass green >= 75% MISSED; required jobs 3",
                      out)
        met = cm.render(cm.summarize([GREEN_D]), "x")
        self.assertIn("targets: push to green p75 < 12 min met; first-pass green >= 75% met", met)


class Main(unittest.TestCase):
    def test_fractional_days(self):
        calls = []

        def gh(method, path, body=None, ok404=False):
            calls.append(path)
            return {"workflow_runs": []}

        out = io.StringIO()
        with mock.patch.object(cm.board, "gh", gh), mock.patch.object(cm.board, "repo", lambda: "o/r"), \
                redirect_stdout(out):
            self.assertEqual(cm.main(["--days", "0.25"]), 0)
        self.assertIn("last 0.25 days (since ", out.getvalue())
        self.assertIn("targets: push to green p75 < 12 min -; first-pass green >= 75% -", out.getvalue())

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
        # The green run's jobs (--jobs), and the cancelled run's (always, #1606: was it stopped by a red check?).
        self.assertEqual([p for _, p in calls[1:]], ["repos/o/r/actions/runs/5/jobs?per_page=100",
                                                    "repos/o/r/actions/runs/4/jobs?per_page=100"])
        self.assertIn("since 2026-12-10T23:30:00Z: 2 completed", out.getvalue())


class Window(unittest.TestCase):
    """--until and --compare (#1135): a past window measures the same however late it is read, and before/after."""

    def gh_for(self, calls, runs_by_range):
        def gh(method, path, body=None, ok404=False):
            calls.append(path)
            if "/jobs" in path:
                return {"jobs": []}
            for rng, rs in runs_by_range.items():
                if f"created={rng}" in path:
                    return {"workflow_runs": rs}
            return {"workflow_runs": []}
        return gh

    def run_main(self, argv, gh):
        out = io.StringIO()
        with mock.patch.object(cm.board, "gh", gh), mock.patch.object(cm.board, "repo", lambda: "o/r"), \
                redirect_stdout(out):
            self.assertEqual(cm.main(argv), 0)
        return out.getvalue()

    def test_since_until_is_a_range_and_drops_a_run_created_at_until(self):
        calls = []
        late = run(9, "z", "success", "2026-12-10T11:00:00Z", "2026-12-10T11:00:00Z", "2026-12-10T11:05:00Z")
        gh = self.gh_for(calls, {"2026-12-10T10:00:00Z..2026-12-10T11:00:00Z": [GREEN_D, late]})
        out = self.run_main(["--since", "2026-12-10T10:00:00Z", "--until", "2026-12-10T11:00:00Z"], gh)
        self.assertIn("created=2026-12-10T10:00:00Z..2026-12-10T11:00:00Z", calls[0])
        # The API's range includes its end; a run created exactly at --until is the next window's.
        self.assertIn("since 2026-12-10T10:00:00Z until 2026-12-10T11:00:00Z: 1 completed (1 success", out)

    def test_until_with_days_is_the_days_before_it(self):
        calls = []
        out = self.run_main(["--until", "2026-12-10T12:00:00+00:00", "--days", "0.5"], self.gh_for(calls, {}))
        self.assertIn("created=2026-12-10T00:00:00Z..2026-12-10T12:00:00Z", calls[0])
        self.assertIn("0.5 days until 2026-12-10T12:00:00Z (since 2026-12-10T00:00:00Z)", out)

    def test_compare_measures_both_sides_and_says_each_change(self):
        calls = []
        # Before 12:00: head a red then a green rerun (30 min), head d green in 8. After: head x green in 6.
        x = run(10, "x", "success", "2026-12-10T12:10:00Z", "2026-12-10T12:10:00Z", "2026-12-10T12:16:00Z")
        gh = self.gh_for(calls, {"2026-12-10T00:00:00Z..2026-12-10T12:00:00Z": [RED_A, GREEN_A, GREEN_D],
                                 "2026-12-10T12:00:00Z..": [x]})
        now = cm.ts("2026-12-10T18:00:00Z")
        with mock.patch.object(cm.dt, "datetime", wraps=cm.dt.datetime) as fake:
            fake.now.return_value = now
            out = self.run_main(["--compare", "2026-12-10T12:00:00Z", "--days", "0.5"], gh)
        self.assertIn("created=2026-12-10T00:00:00Z..2026-12-10T12:00:00Z", calls[0])
        # The after window ends now (18:00), not 12 h after: it is half a window so far.
        self.assertTrue(any("created=2026-12-10T12:00:00Z..2026-12-10T18:00:00Z" in c for c in calls))
        self.assertIn("before and after 2026-12-10T12:00:00Z (0.5 days each side)", out)
        self.assertRegex(out, r"push to green p75\s+30\.0 min\s+6\.0 min\s+-24\.0 min")
        # Before: of 3 decided runs only head d's was green on attempt 1 (head a's green was a rerun).
        self.assertRegex(out, r"first-pass green\s+33%\s+100%\s+\+67 pts")
        self.assertIn("before targets: push to green p75 < 12 min MISSED", out)
        self.assertIn("after  targets: push to green p75 < 12 min met", out)
        self.assertIn("#1135 acceptance: all-runs p75 < 12 min over 0.5 days after: 6.0 min not yet a full window "
                      "(0.25 of 0.5 days)", out)

    def test_compare_json_and_acceptance_over_a_full_window(self):
        before, after = cm.summarize([RED_A, GREEN_A, GREEN_D]), cm.summarize([GREEN_D])
        c = cm.compare(before, after, "2026-12-10T12:00:00Z", 7, 7)
        self.assertEqual(c["acceptance"], {"all_p75": 8.0, "full_window": True, "met": True})
        self.assertFalse(cm.compare(before, cm.summarize([RED_B]), "x", 7, 7)["acceptance"]["met"])
        self.assertIsNone(cm.compare(before, after, "x", 7, 3)["acceptance"]["met"])
        self.assertNotIn("job_queue_p75", [r["key"] for r in c["rows"]])  # job rows only with --jobs

    def test_a_window_past_the_apis_1000_runs_warns(self):
        page = [run(i, str(i), "success", T(0), T(0), T(5)) for i in range(100)]
        err = io.StringIO()
        with mock.patch.object(cm.board, "gh", lambda *a, **k: {"workflow_runs": page, "total_count": 1500}), \
                mock.patch.object(cm.board, "repo", lambda: "o/r"), mock.patch("sys.stderr", err):
            self.assertEqual(len(cm.fetch_runs("2026-12-01T00:00:00Z")), 1000)
        self.assertIn("read 1000 of 1500 ci.yml pull_request runs", err.getvalue())

    def test_compare_refuses_flags_it_does_not_measure_and_a_future_time(self):
        for argv in (["--compare", "2026-12-10T12:00:00Z", "--reds"],
                     ["--compare", "2026-12-10T12:00:00Z", "--since", "2026-12-01T00:00:00Z"],
                     ["--compare", "2999-01-01T00:00:00Z"]):
            with self.assertRaises(SystemExit), mock.patch("sys.stderr", io.StringIO()), \
                    mock.patch.object(cm.board, "gh", lambda *a, **k: self.fail("no REST call")):
                cm.main(argv)


def step_job(name, conclusion, started, completed, steps=()):
    return {**job(name, conclusion, started, completed),
            "steps": [{"name": n, "conclusion": c} for n, c in steps]}


# #1606: run 6 (head e) went red on check at 10:05 (lint), and ci.yml's last check step cancelled the rest: e2e (1)
# had run 3 min, e2e (2) and perf were still queued. Run 4 (head c) was cancelled by a newer push while check was
# still running: it stays cancelled.
STOP_E = run(6, "e", "cancelled", T(0), T(0), T(5))
STOP_JOBS = [step_job("check", "failure", T(0), T(5), [("npm run lint", "failure"), ("stop the run (check failed)",
                                                                                     "success")]),
             step_job("e2e (1)", "cancelled", T(2), T(5), [("npm ci", "success")]),
             # Never got a runner: no steps, and started_at is when it was queued (as on #1612).
             step_job("e2e (2)", "cancelled", T(0), T(5)), step_job("perf", "cancelled", None, T(5))]
PUSHED_JOBS = [step_job("check", "cancelled", T(0), T(3), [("npm ci", "success"), ("npm run build", "cancelled")]),
               step_job("e2e (1)", "cancelled", T(1), T(3))]


class CheckStopped(unittest.TestCase):
    def test_a_run_whose_check_failed_is_red_not_cancelled(self):
        runs = cm.classify(RUNS + [STOP_E], {6: STOP_JOBS, 4: PUSHED_JOBS})
        by_id = {r["id"]: r for r in runs}
        self.assertEqual(by_id[6]["conclusion"], "failure")
        self.assertTrue(by_id[6]["stopped_by_check"])
        self.assertEqual(by_id[4]["conclusion"], "cancelled")  # a newer push: no verdict
        self.assertNotIn("stopped_by_check", by_id[4])
        m = cm.summarize(runs)
        self.assertEqual(m["outcomes"], {"success": 2, "failure": 3, "cancelled": 1})
        self.assertEqual((m["heads_green"], m["heads_never_green"]), (2, 2))  # e is only red
        self.assertEqual(m["all_p75"], 14.0)  # 5, 8, 10, 14, 18
        self.assertEqual(m["check_stopped"]["runs"], 1)

    def test_check_cancelled_by_the_stop_but_with_a_failed_step_still_counts(self):
        # Should the cancel reach the check job before it reported, its failed step still says check went red.
        js = [step_job("check", "cancelled", T(0), T(5), [("npm run lint", "failure")])] + STOP_JOBS[1:]
        runs = cm.classify([STOP_E], {6: js})
        self.assertTrue(runs[0]["stopped_by_check"])
        self.assertEqual(cm.summarize(runs, {6: js})["red_runs_by_job"], {"check": 1})  # as seen on #1612
        self.assertFalse(cm.check_failed(PUSHED_JOBS))

    def test_red_job_is_check_and_saved_minutes(self):
        runs = cm.classify(RUNS + [STOP_E], {6: STOP_JOBS})
        jobs = {5: [job("check", "success", T(0), T(5)), job("perf", "success", T(0), T(7)),
                    job("e2e (1)", "success", T(1), T(8)), job("e2e (2)", "success", T(1), T(10))],
                6: STOP_JOBS}
        m = cm.summarize(runs, jobs)
        self.assertEqual(m["red_runs_by_job"], {"check": 1})  # not the cancelled shards
        # Typical from the green run: e2e (1) 7 - 3 ran = 4, e2e (2) 9, perf 7: 20.
        self.assertEqual(m["check_stopped"], {"runs": 1, "jobs_stopped": 3, "minutes_saved": 20.0,
                                              "typical_from_window": ["e2e (1)", "e2e (2)", "perf"]})
        self.assertEqual(m["job_queue_p75"], 1.0)  # the stopped run's unstarted shards are no queue wait
        out = cm.render(m, "x")
        self.assertIn("check-stopped runs (#1606): 1 (red on check, counted as failure); 3 e2e/perf jobs cancelled, "
                      "~20.0 runner-minutes saved", out)
        self.assertIn("red runs by failing required job: check 1", out)

    def test_main_reads_non_green_runs_jobs_without_jobs_flag(self):
        calls = []

        def gh(method, path, body=None, ok404=False):
            calls.append(path)
            if path.endswith("/runs/6/jobs?per_page=100"):
                return {"jobs": STOP_JOBS}
            if path.endswith("/runs/4/jobs?per_page=100"):
                return {"jobs": PUSHED_JOBS}
            if "/jobs" in path:
                return {"jobs": []}
            return {"workflow_runs": [GREEN_D, CANCEL_C, STOP_E]}

        out = io.StringIO()
        with mock.patch.object(cm.board, "gh", gh), mock.patch.object(cm.board, "repo", lambda: "o/r"), \
                redirect_stdout(out):
            self.assertEqual(cm.main(["--since", "2026-12-10T23:30:00Z"]), 0)
        self.assertEqual(sorted(p for p in calls if "/jobs" in p), ["repos/o/r/actions/runs/4/jobs?per_page=100",
                                                                    "repos/o/r/actions/runs/6/jobs?per_page=100"])
        text = out.getvalue()
        self.assertIn("3 completed (1 success, 1 failure, 1 cancelled)", text)
        # No --jobs: 8 min a job, e2e (1) ran 3: 5 + 8 + 8.
        self.assertIn("1 (red on check, counted as failure); 3 e2e/perf jobs cancelled, ~21.0 runner-minutes saved", text)
        self.assertIn("typical = 8 min, no --jobs", text)

    def test_reds_skips_stopped_shards_and_jobs_skips_a_pushed_over_run(self):
        logs = []

        def gh(method, path, body=None, ok404=False):
            if path.endswith("/runs/6/jobs?per_page=100"):
                return {"jobs": [{**j, "id": 60 + i} for i, j in enumerate(STOP_JOBS)]}
            if path.endswith("/runs/4/jobs?per_page=100"):
                return {"jobs": [{**j, "id": 40 + i} for i, j in enumerate(PUSHED_JOBS)]}
            if "/jobs" in path:
                return {"jobs": [{**job("e2e (1)", "success", T(1), T(8)), "id": 50}]}
            return {"workflow_runs": [GREEN_D, CANCEL_C, STOP_E]}

        out = io.StringIO()
        with mock.patch.object(cm.board, "gh", gh), mock.patch.object(cm.board, "repo", lambda: "o/r"), \
                mock.patch.object(cm.board, "job_log", lambda jid: logs.append(jid) or ""), redirect_stdout(out):
            self.assertEqual(cm.main(["--since", "2026-12-10T23:30:00Z", "--reds", "--json"]), 0)
        self.assertEqual(logs, [])  # the stopped run's cancelled shards are not e2e reds; run 4's are not read at all
        m = __import__("json").loads(out.getvalue())
        self.assertEqual(m["job_queue_p75"], 1.0)  # run 5 only: run 4 (a newer push) and 6 (stopped) are left out
        self.assertEqual(m["red_runs_by_job"], {"check": 1})
        # e2e (1): p50 7 from run 5, minus the 3 it ran; e2e (2) and perf: no green time in the window, 8 each.
        self.assertEqual(m["check_stopped"]["minutes_saved"], 4.0 + 8.0 + 8.0)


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


def step(name, conclusion):
    return {"name": name, "conclusion": conclusion}


class CheckRedSteps(unittest.TestCase):
    """#1802: --reds counts each red `check` by the step it first failed in, to measure pr-open's local gate."""

    def check(self, conclusion, *steps):
        return {**job("check", conclusion, T(0), T(3)), "steps": [step("Set up job", "success"), *steps]}

    def test_red_checks_by_first_failed_step(self):
        runs = [{"id": i} for i in range(1, 7)]
        jobs = {
            1: [self.check("failure", step("Run npm run lint", "failure"), step("stop the run (check failed)",
                                                                                "success"))],
            # #1606: the run's own cancel reached the job first; the failed step still says why.
            2: [self.check("cancelled", step("Run npm run lint", "failure"))],
            3: [self.check("failure", step("format check (touched files)", "failure"))],
            4: [self.check("success", step("Run npm run lint", "success")), job("e2e (1)", "failure", T(0), T(9))],
            5: [self.check("timed_out", step("Run npm run build", "in_progress"))],
            6: [self.check("failure", step("Run npm run build", "failure"), step("Run npm run lint", "skipped"))],
        }
        c = cm.check_red_steps(runs, jobs)
        self.assertEqual(c["check_red_runs"], 5)  # run 4 is green on check (an e2e red is not a check red)
        self.assertEqual(c["by_step"], {"Run npm run lint": 2, "Run npm run build": 1,
                                        "format check (touched files)": 1, "no failed step": 1})
        self.assertEqual(list(c["by_step"])[0], "Run npm run lint")
        self.assertEqual(cm.render_check_steps(c), "check reds by step (5 red check jobs): Run npm run lint 2, "
                         "Run npm run build 1, format check (touched files) 1, no failed step 1")
        self.assertEqual(cm.render_check_steps(cm.check_red_steps(runs, {})), "check reds by step: none")

    def test_main_reds_prints_the_step_breakdown(self):
        def gh(method, path, body=None, ok404=False):
            if "/jobs" in path:
                return {"jobs": [dict(self.check("failure", step("Run npm run build", "failure")), id=32)]}
            return {"workflow_runs": [dict(RED_B, head_branch="agent/1-x")]}

        out = io.StringIO()
        with mock.patch.object(cm.board, "gh", gh), mock.patch.object(cm.board, "repo", lambda: "o/r"), \
                mock.patch.object(cm.board, "job_log", lambda jid: ""), redirect_stdout(out):
            self.assertEqual(cm.main(["--days", "1", "--reds"]), 0)
        self.assertIn("check reds by step (1 red check jobs): Run npm run build 1", out.getvalue())


def mc(rid, title, conclusion, created, updated):
    return {"id": rid, "display_title": title, "conclusion": conclusion, "created_at": created,
            "run_started_at": created, "updated_at": updated}


H, B = "a" * 40, "b" * 16
# #10 green alone at 10:00-10:08, then rechecked in a batch with #11 (#11 new: not a recheck) at 10:20, red on a
# conflict. Then #10 and #11 both green-checked, so the 10:40 batch of the two is a recheck; it goes green. #12: one red
# first run in vitest. #13: a stale dispatch.
MC_RUNS = [
    mc(1, f"merge-check #10 {H} onto {B}", "success", T(0), T(8)),
    mc(2, f"merge-check #10 {H} onto {B} batch 10,11", "failure", T(20), T(22)),
    mc(3, f"merge-check #11 {H} onto {B}", "success", T(23), T(31)),
    mc(4, f"merge-check #10 {H} onto {B} batch 10,11", "success", T(40), T(50)),
    mc(5, f"merge-check #12 {H} onto {B}", "failure", T(0), T(7)),
    mc(6, f"merge-check #13 {H} onto {B}", "failure", T(0), T(1)),
]
MC_STEPS = {2: "merge the PR's head onto main", 5: "Run node e2e/affected.mjs --vitest", 6: "check the inputs"}


class MergeCheck(unittest.TestCase):
    def setUp(self):
        self.m = cm.merge_check(list(reversed(MC_RUNS)), MC_STEPS)  # any order: sorted by created_at

    def test_runs_minutes_and_runs_per_pr(self):
        self.assertEqual(self.m["runs"], 6)
        self.assertEqual(self.m["outcomes"], {"success": 3, "failure": 3, "cancelled": 0})
        self.assertEqual(self.m["minutes"], 8 + 2 + 8 + 10 + 7 + 1)
        self.assertEqual(self.m["prs"], 4)
        self.assertEqual(self.m["runs_per_pr"], {1: 2, 3: 2})  # #12, #13 once; #10 and #11 three times each
        self.assertEqual(self.m["batch_sizes"], {1: 4, 2: 2})

    def test_a_recheck_is_a_run_whose_every_pr_was_already_green(self):
        # Run 2 names #11, which had no green yet: a first run. Only run 4 is a recheck.
        self.assertEqual(self.m["rechecks_after_green"], 1)
        self.assertEqual(self.m["rechecks_after_green_outcomes"], {"success": 1, "failure": 0, "cancelled": 0})
        self.assertEqual(self.m["rechecks_after_green_minutes"], 10)

    def test_reds_by_the_step_they_failed_in(self):
        self.assertEqual(self.m["reds_by_kind"]["first"], {"stale": 1, "conflict": 1, "check": 1})
        self.assertEqual(self.m["reds_by_kind"]["recheck"], {"stale": 0, "conflict": 0, "check": 0})
        self.assertEqual(cm.red_kind(None), "check")  # no failed step (a timeout): counted as a check failure

    def test_a_red_recheck_is_split_out(self):
        m = cm.merge_check(MC_RUNS + [mc(7, f"merge-check #10 {H} onto {B}", "failure", T(55), T(58))],
                           {7: "npm run typecheck:built"})
        self.assertEqual(m["reds_by_kind"]["recheck"], {"stale": 0, "conflict": 0, "check": 1})
        self.assertEqual(m["rechecks_after_green"], 2)

    def test_failing_step(self):
        self.assertEqual(cm.failing_step([{"steps": [{"name": "a", "conclusion": "success"},
                                                     {"name": "b", "conclusion": "failure"}]}]), "b")
        self.assertIsNone(cm.failing_step([{"steps": [{"name": "a", "conclusion": "success"}]}]))

    def test_render(self):
        out = cm.render_merge_check(self.m)
        for want in ("merge-check.yml runs: 6 (3 success, 3 failure, 0 cancelled), 36.0 min in all",
                     "PRs checked: 4; runs per PR: 1x 2, 3x 2; batch sizes: 1: 4, 2: 2",
                     "rechecks after a green (every PR in the run already had a green merge-check): 1 runs (17%)",
                     "first-run reds: 1 failed check (build, lint, typecheck or tests), 1 conflicted, 1 stale inputs",
                     "recheck reds: 0 failed check"):
            self.assertIn(want, out)

    def test_main_reads_merge_check_runs_and_only_red_runs_jobs(self):
        calls = []

        def gh(method, path, body=None, ok404=False):
            calls.append((method, path))
            if "/jobs" in path:
                return {"jobs": [{"steps": [{"name": "check the inputs", "conclusion": "failure"}]}]}
            if "merge-check.yml" in path:
                return {"workflow_runs": MC_RUNS}
            return {"workflow_runs": []}

        out = io.StringIO()
        with mock.patch.object(cm.board, "gh", gh), mock.patch.object(cm.board, "repo", lambda: "o/r"), \
                redirect_stdout(out):
            self.assertEqual(cm.main(["--days", "1", "--merge-check"]), 0)
        self.assertTrue(all(m == "GET" for m, _ in calls))
        mc_list = [p for _, p in calls if "merge-check.yml" in p]
        self.assertEqual(len(mc_list), 1)
        self.assertIn("event=workflow_dispatch", mc_list[0])
        self.assertEqual(sorted(p for _, p in calls if "/jobs" in p),
                         [f"repos/o/r/actions/runs/{i}/jobs?per_page=100" for i in (2, 5, 6)])
        self.assertIn("first-run reds: 0 failed check (build, lint, typecheck or tests), 0 conflicted, 3 stale",
                      out.getvalue())

    def test_check_reds_list_run_prs_step_and_tests(self):
        m = cm.merge_check(MC_RUNS, MC_STEPS, {5: ["packages/core/src/a.test.ts › A > b"]})
        self.assertEqual(m["check_reds"], [{"run": 5, "prs": ["12"], "recheck": False,
                                            "step": "Run node e2e/affected.mjs --vitest",
                                            "tests": ["packages/core/src/a.test.ts › A > b"], "likely_flake": []}])
        self.assertIn("check red: run 5 (#12; first run) in Run node e2e/affected.mjs --vitest: "
                      "packages/core/src/a.test.ts › A > b", cm.render_merge_check(m))

    def test_a_test_red_for_two_pr_sets_is_a_likely_flake(self):
        t = "packages/core/src/decisions.test.ts › listDecisions (#657) > builds 200 picks"
        runs = MC_RUNS + [mc(7, f"merge-check #10 {H} onto {B} batch 10,11", "failure", T(55), T(59))]
        steps = {**MC_STEPS, 7: "Run node e2e/affected.mjs --vitest"}
        m = cm.merge_check(runs, steps, {5: [t], 7: [t, "x.test.ts"]})
        by_run = {c["run"]: c for c in m["check_reds"]}
        self.assertTrue(by_run[7]["recheck"])
        self.assertEqual(by_run[7]["likely_flake"], [t])
        self.assertEqual(by_run[5]["likely_flake"], [t])
        out = cm.render_merge_check(m)
        self.assertIn("run 7 (#10, #11; recheck)", out)
        self.assertIn(t + " [likely flake: red for other PRs too]; x.test.ts", out)

    def test_vitest_failures_reads_the_end_of_run_list(self):
        e = "\x1b"
        log = "\n".join([
            f"2026-12-11T11:11:40.29Z {e}[31m     {e}[31m\u00d7{e}[31m builds 200 picks{e}[39m",  # live line: not it
            f"2026-12-11T11:15:17.23Z {e}[41m{e}[1m FAIL {e}[22m{e}[49m {e}[30m{e}[45m packages {e}[49m{e}[39m "
            f"packages/core/src/decisions.test.ts{e}[2m > {e}[22mlistDecisions (#657){e}[2m > {e}[22mbuilds 200 picks",
            f"2026-12-11T11:15:17.24Z  FAIL  src/editor2/x.test.tsx > a > b",
            f"2026-12-11T11:15:17.25Z  FAIL  packages/ui/src/broken.test.ts [ packages/ui/src/broken.test.ts ]",
            f"2026-12-11T11:15:17.26Z  FAIL  src/editor2/x.test.tsx > a > b",
        ])
        self.assertEqual(cm.vitest_failures(log), [
            "packages/core/src/decisions.test.ts › listDecisions (#657) > builds 200 picks",
            "src/editor2/x.test.tsx › a > b",
            "packages/ui/src/broken.test.ts",
        ])

    def test_queued_to_start_and_runs_cancelled_as_stale(self):
        # #1871: three batches on three mains; the first two were cancelled while they waited (main moved), then a
        # batch on main c was replaced on the same main (not stale) and the last one ran.
        def at(base, i, conclusion, created, started, updated):
            r = mc(i, f"merge-check #10 {H} onto {base} batch 10,11", conclusion, created, updated)
            r["run_started_at"] = started
            return r
        runs = [at("a" * 16, 1, "cancelled", T(0), T(0), T(3)), at("b" * 16, 2, "cancelled", T(3), T(3), T(6)),
                at("c" * 16, 3, "cancelled", T(6), T(6), T(7)), at("c" * 16, 4, "success", T(7), T(9), T(20)),
                mc(5, f"merge-check #12 {H} onto {'c' * 16}", "failure", T(8), T(12))]
        m = cm.merge_check(runs)
        self.assertEqual(m["cancelled_stale"], 2)
        self.assertEqual(m["queued_to_start"], {"runs": 2, "p50": 0.0, "p75": 2.0, "to": "run start"})
        out = cm.render_merge_check(m)
        self.assertIn("queued to start (run start, concurrency wait only: --jobs for the runner; 2 runs that got a "
                      "runner): p50 0.0 min, p75 2.0 min; cancelled as stale (main moved before it finished): 2 of 3 "
                      "cancelled", out)
        m = cm.merge_check(runs, job_starts={4: T(15), 5: T(10)})  # --jobs: the job's start, runner wait included
        self.assertEqual(m["queued_to_start"], {"runs": 2, "p50": 2.0, "p75": 8.0, "to": "job start"})

    def test_main_with_jobs_reads_each_run_that_got_a_runner_once(self):
        calls = []

        def gh(method, path, body=None, ok404=False):
            calls.append((method, path))
            if "/jobs" in path:
                return {"jobs": [{"started_at": T(30), "steps": [{"name": "check the inputs",
                                                                   "conclusion": "failure"}]}]}
            if "merge-check.yml" in path:
                return {"workflow_runs": MC_RUNS}
            return {"workflow_runs": []}

        out = io.StringIO()
        with mock.patch.object(cm.board, "gh", gh), mock.patch.object(cm.board, "repo", lambda: "o/r"), \
                redirect_stdout(out):
            self.assertEqual(cm.main(["--days", "1", "--merge-check", "--jobs"]), 0)
        jobs = [p for _, p in calls if "/jobs" in p]
        self.assertEqual(sorted(jobs), [f"repos/o/r/actions/runs/{i}/jobs?per_page=100" for i in range(1, 7)])
        self.assertIn("queued to start (job start; 6 runs that got a runner)", out.getvalue())

    def test_runs_per_merged_pr(self):
        # #1642: 6 runs over 4 merged PRs; #10, #11, #12 were checked in a run, #10 and #11 in a batch, #99 in none.
        m = cm.merge_check(MC_RUNS, MC_STEPS, merged=[10, 11, 12, 99])
        self.assertEqual(m["per_merged_pr"], {"merged": 4, "runs_per_merged": 1.5, "checked": 3, "batched": 2})
        self.assertIn("merge-check runs per merged PR: 1.5 (6 runs, 4 PRs merged; 3 of them checked in a run, 2 in a "
                      "batch)", cm.render_merge_check(m))
        self.assertIsNone(self.m["per_merged_pr"])  # not read: no line
        self.assertNotIn("per merged PR", cm.render_merge_check(self.m))
        none = cm.merge_check(MC_RUNS, MC_STEPS, merged=[])
        self.assertIn("merge-check runs per merged PR: - (6 runs, 0 PRs merged", cm.render_merge_check(none))

    def test_fetch_merged_reads_closed_pulls_until_one_was_updated_before_the_window(self):
        calls = []

        def pr(n, merged, updated):
            return {"number": n, "merged_at": merged, "updated_at": updated}

        page1 = [pr(i, "2026-12-11T12:00:00Z", "2026-12-11T12:00:00Z") for i in range(100)]
        page1[5]["merged_at"] = None  # closed without merging
        page2 = [pr(200, "2026-12-11T10:30:00Z", "2026-12-11T10:30:00Z"),
                 pr(201, "2026-12-11T09:00:00Z", "2026-12-11T11:00:00Z"),  # merged before the window, updated in it
                 pr(202, "2026-12-10T09:00:00Z", "2026-12-10T09:00:00Z")] + \
            [pr(300 + i, "2026-12-10T08:00:00Z", "2026-12-10T08:00:00Z") for i in range(97)]

        def gh(method, path, body=None, ok404=False):
            calls.append(path)
            return {1: page1, 2: page2}.get(int(path.rsplit("page=", 1)[1]), [])

        with mock.patch.object(cm.board, "gh", gh), mock.patch.object(cm.board, "repo", lambda: "o/r"):
            got = cm.fetch_merged("2026-12-11T10:00:00Z")
        self.assertEqual(got, [i for i in range(100) if i != 5] + [200])
        self.assertEqual(len(calls), 2)  # page 2 ends before the window: no page 3
        self.assertIn("pulls?state=closed&sort=updated&direction=desc&per_page=100&page=1", calls[0])

    def test_main_reads_the_log_of_check_reds_only(self):
        logs = []

        def gh(method, path, body=None, ok404=False):
            if "/runs/5/jobs" in path:
                return {"jobs": [{"id": 55, "steps": [{"name": "Run node e2e/affected.mjs --vitest",
                                                       "conclusion": "failure"}]}]}
            if "/jobs" in path:
                return {"jobs": [{"id": 9, "steps": [{"name": "check the inputs", "conclusion": "failure"}]}]}
            if "merge-check.yml" in path:
                return {"workflow_runs": MC_RUNS}
            return {"workflow_runs": []}

        def job_log(jid):
            logs.append(jid)
            return "2026-12-11T11:15:17.24Z  FAIL  src/a.test.ts > b"

        out = io.StringIO()
        with mock.patch.object(cm.board, "gh", gh), mock.patch.object(cm.board, "repo", lambda: "o/r"), \
                mock.patch.object(cm.board, "job_log", job_log), redirect_stdout(out):
            self.assertEqual(cm.main(["--days", "1", "--merge-check"]), 0)
        self.assertEqual(logs, [55])
        self.assertIn("check red: run 5 (#12; first run) in Run node e2e/affected.mjs --vitest: src/a.test.ts › b",
                      out.getvalue())


class RunnerMinutes(unittest.TestCase):
    """#1522: runner-minutes per PR run and per workflow, the shard balance of full-suite runs, spec durations."""

    @staticmethod
    def shards(*mins, conclusion="success"):
        return [job(f"e2e ({i + 1})", conclusion, T(0), T(m)) for i, m in enumerate(mins)]

    def test_shard_balance_only_on_full_suite_green_runs(self):
        b = cm.shard_balance(self.shards(6, 8, 10, 12) + [job("perf", "success", T(0), T(9))])
        self.assertEqual(b["shards"], [6.0, 8.0, 10.0, 12.0])
        self.assertEqual(b["max"], 12.0)
        self.assertAlmostEqual(b["ratio"], 12 / 9)
        # An affected-only plan: shards 3 and 4 skip their steps in seconds.
        skip = [job("e2e (3)", "success", T(0), "2026-12-10T10:00:20Z"), job("e2e (4)", "success", T(0), T(0))]
        self.assertIsNone(cm.shard_balance(self.shards(6, 8) + skip))
        red = self.shards(1, 1, 1, 4, conclusion="failure")[3:]
        self.assertIsNone(cm.shard_balance(self.shards(6, 8, 10, 12)[:3] + red))
        self.assertIsNone(cm.shard_balance(self.shards(6, 8, 10)))

    def test_shard_balance_reads_six_shard_full_suite_runs(self):
        # #1522 part 4: a full suite runs on 6 shards; a selective plan (at most 5) is not a full suite.
        b = cm.shard_balance(self.shards(7, 8, 8, 8, 8, 9))
        self.assertEqual(b["shards"], [7.0, 8.0, 8.0, 8.0, 8.0, 9.0])
        self.assertAlmostEqual(b["ratio"], 9 / 8)
        self.assertIsNone(cm.shard_balance(self.shards(7, 8, 8, 8, 9)))
        red = self.shards(1, 1, 1, 1, 1, 9, conclusion="failure")[5:]
        self.assertIsNone(cm.shard_balance(self.shards(7, 8, 8, 8, 8) + red))

    def test_runner_minutes_per_pr_run_and_per_workflow(self):
        pr = [dict(GREEN_D, name="ci"), dict(RED_B, name="ci")]
        other = {"id": 9, "name": "merge-check", "conclusion": "success"}
        pr_jobs = {5: self.shards(6, 8, 10, 12) + [job("check", "success", T(0), T(4))],
                   3: [job("check", "failure", T(0), T(2))]}
        all_jobs = {**pr_jobs, 9: [job("check", "success", T(0), T(10))]}
        m = cm.runner_minutes(pr, pr_jobs, pr + [other], all_jobs)
        self.assertEqual((m["pr_runs"], m["pr_run_p50"], m["pr_run_p75"], m["pr_total"]), (2, 2.0, 40.0, 42.0))
        self.assertEqual(m["total"], 52.0)
        self.assertAlmostEqual(m["pr_share"], 42 / 52)
        self.assertEqual(list(m["workflows"]), ["ci", "merge-check"])
        self.assertEqual({k: m["workflows"]["ci"][k] for k in ("runs", "minutes", "per_run_p50")},
                         {"runs": 2, "minutes": 42.0, "per_run_p50": 2.0})
        self.assertEqual((m["full_suite_runs"], m["slowest_shard_max"]), (1, 12.0))
        self.assertAlmostEqual(m["shard_ratio_p50"], 12 / 9)
        text = cm.render_runner_minutes(m)
        self.assertIn("runner-minutes per ci.yml PR run: p50 2.0 min, p75 40.0 min over 2 runs (42.0 min, 81%", text)
        self.assertIn("slowest/mean shard p50 1.33x", text)
        self.assertIn("shards: 6.0, 8.0, 10.0, 12.0 min", text)

    def test_runner_minutes_shard_balance_of_main_e2e_full_suite_runs(self):
        # While PR pushes plan no shard (E2E_DRAIN), main-e2e.yml's green full-suite runs are where the balance shows.
        main = {"id": 21, "name": "main-e2e", "path": ".github/workflows/main-e2e.yml", "conclusion": "success"}
        red = {"id": 22, "name": "main-e2e", "path": ".github/workflows/main-e2e.yml", "conclusion": "failure"}
        other = {"id": 23, "name": "draw-perf", "path": ".github/workflows/draw-perf.yml", "conclusion": "success"}
        all_jobs = {21: self.shards(8, 9, 10, 11) + [job("unit", "success", T(0), T(6))],
                    22: self.shards(9, 9, 9, 14, conclusion="failure"), 23: self.shards(1, 1, 1, 30)}
        m = cm.runner_minutes([], {}, [main, red, other], all_jobs)
        self.assertEqual(m["full_suite_runs"], 0)
        self.assertEqual((m["main_full_suite_runs"], m["main_slowest_shard_max"]), (1, 11.0))
        self.assertAlmostEqual(m["main_shard_ratio_max"], 11 / 9.5)
        self.assertEqual(m["main_full_suite_shards"], [[8.0, 9.0, 10.0, 11.0]])
        text = cm.render_runner_minutes(m)
        self.assertIn("full-suite main-e2e runs (all e2e shards green): 1; slowest/mean shard max 1.16x; "
                      "slowest shard max 11.0 min", text)
        self.assertIn("shards: 8.0, 9.0, 10.0, 11.0 min", text)

    def test_queue_wait_per_hour_and_peak_by_workflow_and_event(self):
        """#1801: each workflow and event's job queue wait (created -> started, jobs that got a runner), its
        runner-minutes per hour of the span read, and the most jobs holding a runner at once."""
        def held(name, created, started, completed, steps=True):
            return dict(job(name, "success", started, completed), created_at=created,
                        steps=[{"name": "run"}] if steps else [])
        pr = {"id": 1, "name": "ci", "event": "pull_request"}
        stress = [{"id": 10 + i, "name": "e2e-stress", "event": "workflow_dispatch"} for i in range(3)]
        # Grouped by workflow file: merge-check-like run names that change per run still land in one row.
        cron = {"id": 20, "name": "main e2e on abc123", "path": ".github/workflows/main-e2e.yml", "event": "schedule"}
        all_jobs = {
            # PR: check queued 2 min, e2e queued 40 min (behind the stress runs); a skipped shard never held a runner.
            1: [held("check", T(0), T(2), T(10)), held("e2e (1)", T(0), T(40), T(50)),
                held("e2e (2)", T(0), T(0), T(0), steps=False)],
            # Three stress runs, all at once from 10:00 to 10:30, no wait.
            **{r["id"]: [held("stress", T(0), T(0), T(30))] for r in stress},
            20: [held("shard", T(20), T(25), T(35)),
                 # Skipped before a runner, ending a second before its start: 0 runner-minutes, not negative.
                 dict(job("skip", "skipped", "2026-12-10T10:20:01Z", T(20)), steps=[])],
        }
        m = cm.runner_minutes([pr], {1: all_jobs[1]}, [pr, *stress, cron], all_jobs)
        self.assertEqual(list(m["workflows"]), ["e2e-stress (workflow_dispatch)", "ci (pull_request)",
                                                "main-e2e (schedule)"])
        st, ci = m["workflows"]["e2e-stress (workflow_dispatch)"], m["workflows"]["ci (pull_request)"]
        self.assertEqual((st["runs"], st["minutes"], st["queue_p75"]), (3, 90.0, 0.0))
        self.assertEqual((ci["minutes"], ci["queue_p50"], ci["queue_p75"]), (18.0, 2.0, 40.0))
        # Span read: 10:00 -> 10:50, 50 min; 118 runner-minutes in it.
        self.assertEqual((m["hours"], m["total"], m["per_hour"]), (0.83, 118.0, 141.6))
        self.assertEqual(st["per_hour"], 108.0)
        # Peak: 3 stress + check from 10:02 (and again 3 stress + main-e2e's shard from 10:25) = 4 jobs; the skipped
        # shard never counts.
        self.assertEqual((m["peak_jobs"], m["peak_at"]), (4, T(2)))
        self.assertEqual((m["queue_p50"], m["queue_p75"]), (0.0, 5.0))  # waits 0, 0, 0, 2, 5, 40
        text = cm.render_runner_minutes(m)
        self.assertIn("all workflows: 141.6 runner-minutes per hour over 0.8 h read; job queue wait p50 0.0 min, "
                      "p75 5.0 min; peak 4 jobs at once (2026-12-10T10:02:00Z)", text)
        self.assertIn("  ci (pull_request): 1 runs, 18.0 min, 21.6/h, p50 18.0 min per run, queue 2.0/40.0 min", text)

    def test_peak_concurrency_frees_a_runner_before_the_next_starts(self):
        def held(started, completed):
            return dict(job("j", "success", started, completed), steps=[{"name": "run"}])
        self.assertEqual(cm.peak_concurrency([held(T(0), T(5)), held(T(5), T(9))]), (1, T(0)))
        self.assertEqual(cm.peak_concurrency([held(T(0), T(5)), held(T(4), T(9))]), (2, T(4)))
        self.assertEqual(cm.peak_concurrency([]), (0, None))

    def test_spec_durations_sums_every_attempt_per_file(self):
        log = "\n".join([
            "2026-12-11T17:45:28.80Z   ✓    2 [prod] › e2e/prod.spec.ts:5:1 › renders (406ms)",
            "2026-12-11T17:45:35.80Z   ✓    5 [e2e] › e2e/blast-radius.spec.ts:87:1 › a (Changes 2) (5.0s)",
            "2026-12-11T17:52:38.75Z   ✘  142 [e2e] › e2e/blast-radius.spec.ts:211:1 › b (7.8s)",
            "2026-12-11T17:52:47.82Z   ✘  145 [e2e] › e2e/blast-radius.spec.ts:211:1 › b (retry #1) (1.2m)",
            "2026-12-11T17:45:27.30Z   -    1 [draw-perf] › e2e/draw-perf.spec.ts:142:1 › skipped (DR-11)",
            "2026-12-11T17:53:45.26Z   1) [e2e] › e2e/editor-lod.spec.ts:211:1 › summary header (3.0s)",
        ])
        self.assertEqual(cm.spec_durations([log, log]), {"e2e/blast-radius.spec.ts": 169.6, "e2e/prod.spec.ts": 0.8})

    def test_main_runner_minutes_and_spec_durations(self):
        def gh(method, path, body=None, ok404=False):
            if "/jobs" in path:
                return {"jobs": [dict(j, id=i) for i, j in enumerate(self.shards(6, 8, 10, 12))]}
            if "actions/workflows/" in path:
                return {"workflow_runs": [dict(GREEN_D, name="ci")]}
            return {"workflow_runs": [dict(GREEN_D, name="ci")]}

        out = io.StringIO()
        with mock.patch.object(cm.board, "gh", gh), mock.patch.object(cm.board, "repo", lambda: "o/r"), \
                redirect_stdout(out):
            self.assertEqual(cm.main(["--days", "1", "--runner-minutes"]), 0)
        self.assertIn("runner-minutes per ci.yml PR run: p50 36.0 min", out.getvalue())
        self.assertIn("full-suite PR runs (4 or 6 green e2e shards): 1", out.getvalue())

        out = io.StringIO()
        log = "2026-12-11T17:45:28.80Z   ✓    2 [prod] › e2e/prod.spec.ts:5:1 › renders (2.0s)"
        with mock.patch.object(cm.board, "gh", gh), mock.patch.object(cm.board, "repo", lambda: "o/r"), \
                mock.patch.object(cm.board, "job_log", lambda jid: log), redirect_stdout(out):
            self.assertEqual(cm.main(["--spec-durations", "7"]), 0)
        self.assertEqual(out.getvalue().strip(), '{\n  "e2e/prod.spec.ts": 8.0\n}')


    def test_runner_minutes_reads_at_most_max_runs_jobs(self):
        calls = []
        many = [dict(GREEN_D, id=100 + i, name="ci", created_at=T(i)) for i in range(10)]

        def gh(method, path, body=None, ok404=False):
            if "/jobs" in path:
                calls.append(path)
                return {"jobs": self.shards(6, 8, 10, 12)}
            return {"workflow_runs": many}

        out = io.StringIO()
        with mock.patch.object(cm.board, "gh", gh), mock.patch.object(cm.board, "repo", lambda: "o/r"), \
                redirect_stdout(out):
            self.assertEqual(cm.main(["--days", "1", "--runner-minutes", "--max-runs", "3"]), 0)
        self.assertEqual(len(calls), 3)
        self.assertIn("actions/runs/109/jobs", calls[0])
        self.assertIn("over the newest 3 runs", out.getvalue())

class Quota(unittest.TestCase):
    """#1957: ci_metrics estimates its REST calls, refuses under the shared floor, and caches finished runs' jobs."""

    RUNS = [dict(GREEN_D, id=200 + i, created_at=T(i)) for i in range(5)]

    def setUp(self):
        self.calls = []
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.cache = tmp.name

    def gh(self, runs=None):
        def gh(method, path, body=None, ok404=False):
            self.calls.append(path)
            if "/jobs" in path:
                return {"jobs": [job("check", "success", T(0), T(6))]}
            return {"workflow_runs": self.RUNS if runs is None else runs}
        return gh

    def run_main(self, argv, quota=None, cache=False, runs=None):
        out, err = io.StringIO(), io.StringIO()
        env = {"INSPA_CI_METRICS_CACHE": self.cache} if cache else {}
        with mock.patch.object(cm.board, "gh", self.gh(runs)), mock.patch.object(cm.board, "repo", lambda: "o/r"), \
                mock.patch.dict(cm.board.QUOTA, quota or {"remaining": None, "reset": None}), \
                mock.patch.dict(os.environ, env), redirect_stdout(out), redirect_stderr(err):
            if cache:
                os.environ.pop("INSPA_CI_METRICS_NO_CACHE", None)
            code = cm.main(argv)
        return code, out.getvalue(), err.getvalue()

    def jobs_calls(self):
        return [p for p in self.calls if "/jobs" in p]

    def test_prints_the_estimate_before_reading_jobs(self):
        code, _, err = self.run_main(["--days", "1", "--jobs"])
        self.assertEqual(code, 0)
        self.assertIn("estimate 5 REST calls for jobs and logs (5 jobs reads, 0 cached; 0 log reads)", err)
        self.assertIn("ci_metrics: 6 REST calls made", err)  # one list page + five jobs reads

    def test_reds_count_a_log_read_per_red_run(self):
        runs = [dict(RED_B, id=300 + i, created_at=T(i)) for i in range(2)]
        _, _, err = self.run_main(["--days", "1", "--reds"], runs=runs)
        # the PR runs' 2 jobs reads, and (the stub serves the same list for main-e2e, all red but not on main) 2 logs
        self.assertIn("(2 jobs reads, 0 cached; 2 log reads)", err)

    def test_refuses_under_the_floor_with_the_reset_time_and_reads_no_jobs(self):
        reset = 1797126840  # 2026-12-13T01:54:00Z
        code, out, err = self.run_main(["--days", "1", "--jobs"], quota={"remaining": 900, "reset": reset})
        self.assertEqual(code, 3)
        self.assertEqual(out, "")
        self.assertEqual(self.jobs_calls(), [])
        line = err.strip().splitlines()[-1]
        self.assertIn("refusing: GitHub REST quota at 900", line)
        self.assertIn("resets at 01:54 UTC", line)
        self.assertIn("--force-quota", line)

    def test_refuses_when_the_estimate_would_cross_the_floor(self):
        code, _, _ = self.run_main(["--days", "1", "--jobs"], quota={"remaining": 1004, "reset": 1797126840})
        self.assertEqual(code, 3)
        code, _, _ = self.run_main(["--days", "1", "--jobs"], quota={"remaining": 1005, "reset": 1797126840})
        self.assertEqual(code, 0)

    def test_force_quota_reads_anyway(self):
        code, out, _ = self.run_main(["--days", "1", "--jobs", "--force-quota"],
                                     quota={"remaining": 900, "reset": 1797126840})
        self.assertEqual(code, 0)
        self.assertEqual(len(self.jobs_calls()), 5)
        self.assertIn("5 completed", out)

    def test_compare_refuses_too(self):
        code, _, err = self.run_main(["--compare", "2026-12-10T10:30:00Z", "--days", "1", "--jobs"],
                                     quota={"remaining": 900, "reset": 1797126840})
        self.assertEqual(code, 3)
        self.assertEqual(self.jobs_calls(), [])
        self.assertIn("refusing", err)

    def test_jobs_honours_max_runs(self):
        code, out, _ = self.run_main(["--days", "1", "--jobs", "--max-runs", "3"])
        self.assertEqual(code, 0)
        self.assertEqual(self.jobs_calls(), [f"repos/o/r/actions/runs/{i}/jobs?per_page=100" for i in (204, 203, 202)])
        self.assertIn("jobs read for the newest 3 of 5 PR runs, --max-runs 3", out)

    def test_a_second_run_reads_only_jobs_it_has_not_cached(self):
        _, first, _ = self.run_main(["--days", "1", "--jobs"], cache=True)
        self.assertEqual(len(self.jobs_calls()), 5)
        self.calls.clear()
        _, second, err = self.run_main(["--days", "1", "--jobs"], cache=True)
        self.assertEqual(self.jobs_calls(), [])
        self.assertIn("(0 jobs reads, 5 cached; 0 log reads)", err)
        self.assertIn("ci_metrics: 1 REST calls made", err)
        self.assertEqual(first, second)
        # A new run in the window: only it is read.
        self.calls.clear()
        self.run_main(["--days", "1", "--jobs"], cache=True, runs=[*self.RUNS, dict(GREEN_D, id=299, created_at=T(9))])
        self.assertEqual(self.jobs_calls(), ["repos/o/r/actions/runs/299/jobs?per_page=100"])

    def test_cache_is_keyed_by_attempt_and_skips_unfinished_jobs(self):
        with mock.patch.object(cm.board, "repo", lambda: "o/r"), \
                mock.patch.dict(os.environ, {"INSPA_CI_METRICS_CACHE": self.cache}):
            os.environ.pop("INSPA_CI_METRICS_NO_CACHE", None)
            with mock.patch.object(cm.board, "gh", self.gh()):
                cm.fetch_jobs(7, 1)
                cm.fetch_jobs(7, 1)
                cm.fetch_jobs(7, 2)  # a rerun: a new attempt is read again
                cm.fetch_jobs(7)  # no attempt known (--spec-durations): never cached
                cm.fetch_jobs(7)
            self.assertEqual(len(self.jobs_calls()), 4)
            running = {"jobs": [dict(job("check", None, T(0), None), status="in_progress")]}
            with mock.patch.object(cm.board, "gh", lambda *a, **k: self.calls.append(a[1]) or running):
                cm.fetch_jobs(8, 1)
                cm.fetch_jobs(8, 1)
            self.assertEqual(len(self.jobs_calls()), 6)
            self.assertEqual(sorted(os.listdir(self.cache)), ["o_r-7-1.json", "o_r-7-2.json"])


if __name__ == "__main__":
    unittest.main()


def group_run(rid, pr, status, conclusion, started=T(0), updated=T(10), base="main"):
    return {"id": rid, "event": "merge_group", "status": status, "conclusion": conclusion, "created_at": started,
            "run_started_at": started, "updated_at": updated,
            "head_branch": f"gh-readonly-queue/{base}/pr-{pr}-{rid:040x}"}


# #1737: #10 built three times (red, cancelled as stale, green), #11 twice (red, still running), #12 once on a base
# with a slash in it (cancelled as stale while queued, 1 min).
GROUP_RUNS = [group_run(1, 10, "completed", "failure"), group_run(2, 10, "completed", "cancelled", T(10), T(12)),
              group_run(3, 10, "completed", "success", T(12), T(30)), group_run(4, 11, "completed", "failure"),
              group_run(5, 11, "in_progress", None), group_run(6, 12, "completed", "cancelled", T(0), T(1), "rel/1")]


class MergeGroup(unittest.TestCase):
    def test_counts_outcomes_minutes_and_builds_per_pr(self):
        m = cm.merge_group(GROUP_RUNS)
        self.assertEqual(m["runs"], 6)
        self.assertEqual(m["outcomes"], {"success": 1, "failure": 2, "cancelled": 2, "other": 0})
        self.assertEqual(m["running"], 1)
        self.assertEqual(m["wall_minutes"], 10 + 2 + 18 + 10 + 1)
        self.assertIsNone(m["runner_minutes"])
        self.assertEqual((m["prs"], m["prs_green"]), (3, 1))
        self.assertEqual(m["builds_per_pr"], {1: 1, 2: 1, 3: 1})
        self.assertEqual(m["most_built"][0], ("10", 3))

    def test_runner_minutes_from_the_jobs_read(self):
        jobs = {1: [job("check", "failure", T(1), T(9)), job("perf", "success", T(2), T(8))],
                3: [job("check", "success", T(13), T(25))]}
        m = cm.merge_group(GROUP_RUNS, jobs)
        self.assertEqual((m["runner_minutes"], m["runner_minutes_runs"]), (8 + 6 + 12, 2))

    def test_render(self):
        text = cm.render_merge_group(cm.merge_group(GROUP_RUNS))
        self.assertIn("merge-group runs (ci.yml): 6 (1 green, 2 red, 2 cancelled as stale, 1 still queued or running)",
                      text)
        self.assertIn("PRs built: 3 (1 with a green group)", text)
        self.assertIn("most built: #10 3x", text)

    def test_main_prints_the_section_from_one_unfiltered_list_call(self):
        paths = []

        def gh(method, path, body=None, ok404=False):
            paths.append(path)
            return {"workflow_runs": GROUP_RUNS if "event=merge_group" in path else []}

        out = io.StringIO()
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), mock.patch.object(cm.board, "gh", gh), \
                redirect_stdout(out):
            self.assertEqual(cm.main(["--days", "1", "--merge-group"]), 0)
        group = [p for p in paths if "event=merge_group" in p]
        self.assertEqual(len(group), 1)
        self.assertNotIn("status=", group[0])  # queued and running runs count too
        self.assertIn("merge-group runs (ci.yml): 6", out.getvalue())
