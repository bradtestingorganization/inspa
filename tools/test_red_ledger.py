"""Tests for tools/red_ledger.py (#1527). Stdlib only, no network:
python3 -m unittest discover -s tools -p 'test_*.py'"""
from __future__ import annotations

import io
import os
import sys
import unittest
from contextlib import redirect_stdout
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ci_metrics as cm  # noqa: E402
import red_ledger as rl  # noqa: E402

_ENV = mock.patch.dict(os.environ, {"INSPA_CI_METRICS_NO_CACHE": "1"})  # #1957: fixtures reuse run ids: no jobs cache


# board.QUOTA is filled by any real gh call an earlier test file made (unittest discover runs them in one process):
# start every test with the quota unknown, so ci_metrics' refusal (#1957) never fires on another file's leftovers.
_QUOTA = mock.patch.dict(cm.board.QUOTA, {"remaining": None, "reset": None, "warned": False})


def setUpModule():
    _ENV.start()
    _QUOTA.start()


def tearDownModule():
    _QUOTA.stop()
    _ENV.stop()

T = "2026-12-11T10:{:02d}:00Z".format
X = "e2e/v3-canvas.spec.ts › reduced motion › T-CV-06: header lane"
Y = "e2e/editor-surfaces.spec.ts › SF-8: drop a component on a frame"
Z = "e2e/home.spec.ts › H-1: opens"
LANES = {"e2e/v3-canvas.spec.ts": "editor", "e2e/editor-surfaces.spec.ts": "editor", "e2e/home.spec.ts": "feature"}


def red(rid, branch, names, at=T(0)):
    return ({"id": rid, "head_branch": branch, "created_at": at}, {"started_at": at}, set(names))


def reds():
    # X: red on three branches (main-red). Y: one branch, but red on main twice. Z: one branch only.
    return cm.red_tests(
        [red(1, "a", [X], T(1)), red(2, "b", [X, Z], T(2)), red(3, "c", [X], T(3)), red(4, "a", [Y], T(4))],
        [red(90, "main", [Y], T(5)), red(91, "main", [Y], T(6))],
        lane=LANES.get)


class Rows(unittest.TestCase):
    def test_rows_have_branches_main_fails_lane_and_what_to_file(self):
        r = reds()
        by = {t["test"]: t for t in r["tests"]}
        self.assertEqual((by[X]["branches"], by[X]["branch_names"], by[X]["main_fails"]), (3, ["a", "b", "c"], 0))
        self.assertEqual((by[Y]["branches"], by[Y]["main_fails"], by[Y]["lane"]), (1, 2, "editor"))
        self.assertEqual({t["test"] for t in r["tests"] if t["to_file"]}, {X, Y})
        self.assertEqual(r["main_red_runs"], 2)
        self.assertEqual(r["e2e_red_runs"], 4)  # main runs are not PR runs
        self.assertEqual((by[Y]["first"], by[Y]["last"]), (T(4), T(6)))

    def test_ledger_names_each_red_test(self):
        md = rl.render_ledger(reds(), "last 24 h", {X: "#1498 (commented)"})
        self.assertIn(f"| `{X}` **file** | editor | 3 (a, b, c) | 0 |", md)
        self.assertIn("#1498 (commented)", md)
        self.assertIn(f"| `{Z}` | platform (triage) | 1 (b) | 0 |", md)  # never `feature`
        self.assertIn("No red e2e test", rl.render_ledger(cm.red_tests([]), "w"))
        # A red shard whose log had no test (unread, or a crash before the summary) is counted, never silent.
        empty = cm.red_tests([red(1, "a", [])])
        self.assertIn("**1 red e2e job log(s) had no failed test to read**", rl.render_ledger(empty, "w"))


class Filing(unittest.TestCase):
    def setUp(self):
        self.posts, self.comments = [], []

        def gh(method, path, body=None, ok404=False):
            self.posts.append((method, path, body))
            return {"number": 2000, "body": body["body"], "title": body["title"], "labels": []}

        self.patches = [mock.patch.object(rl.board, "gh", gh), mock.patch.object(rl.board, "repo", lambda: "o/r"),
                        mock.patch.object(rl.board, "comment", lambda n, t: self.comments.append((n, t))),
                        mock.patch.object(rl.board, "comments", lambda n, since=None: self.existing.get(n, []))]
        for p in self.patches:
            p.start()
        self.existing = {}

    def tearDown(self):
        for p in self.patches:
            p.stop()

    def test_new_ticket_in_the_lane_or_a_comment_on_the_open_one(self):
        # #1498 names X's title: it gets a comment, not a second ticket. Y has none: a new editor ticket.
        open_issues = [{"number": 1135, "title": "CI", "body": "reduced motion › T-CV-06: header lane", "labels": []},
                       {"number": 1498, "title": "T-CV-06 flake",
                        "body": "reduced motion › T-CV-06: header lane is red", "labels": [{"name": "lane:editor"}]}]
        out = rl.file_reds(reds(), open_issues, "2026-12-11")
        self.assertEqual(out, {X: "#1498 (commented)", Y: "#2000 (new)"})
        self.assertEqual([n for n, _ in self.comments], [1498])
        self.assertIn("red on 3 branches", self.comments[0][1])
        (method, path, body), = self.posts
        self.assertEqual((method, path), ("POST", "repos/o/r/issues"))
        self.assertEqual(body["labels"], ["todo", "P2", "lane:editor"])
        self.assertIn(rl.KEY_MARK.format(rl.key(Y)), body["body"])
        self.assertIn("red on main", body["body"])
        self.assertNotIn("skip", body["title"].lower())

    def test_no_duplicates_the_next_day_or_the_same_day(self):
        open_issues = [{"number": 2000, "title": "Red e2e test", "body": rl.KEY_MARK.format(rl.key(Y)), "labels": []},
                       {"number": 1498, "title": "x", "body": "reduced motion › T-CV-06: header lane", "labels": []}]
        self.existing = {1498: [{"body": rl.ROW_MARK.format(rl.key(X), "2026-12-11")}]}
        out = rl.file_reds(reds(), open_issues, "2026-12-11")
        self.assertEqual(out, {X: "#1498 (already today)", Y: "#2000 (commented)"})
        self.assertEqual(self.posts, [])  # no new ticket
        self.assertEqual([n for n, _ in self.comments], [2000])

    def test_an_unowned_spec_goes_to_platform_and_dry_run_writes_nothing(self):
        r = cm.red_tests([red(1, "main-ish", [Z])], [red(9, "main", [Z])], lane=LANES.get)
        self.assertEqual(rl.file_reds(r, [], "2026-12-11", dry_run=True), {Z: "new in platform (dry run)"})
        self.assertEqual((self.posts, self.comments), ([], []))
        rl.file_reds(r, [], "2026-12-11")
        self.assertEqual(self.posts[0][2]["labels"][-1], "lane:platform")
        self.assertIn("platform triages it", self.posts[0][2]["body"])


    def test_a_ticket_naming_the_test_id_takes_it_and_new_tests_group_per_spec_file(self):
        a = "e2e/editor-composer-core.spec.ts › offline, prompts queue locally and go in order once back"
        b = "e2e/editor-composer-core.spec.ts › @ lists the screens and agents; a pick is a grey chip (dark)"
        r = cm.red_tests([red(i, br, [X, a, b]) for i, br in enumerate("abc")], lane=LANES.get)
        open_issues = [{"number": 1324, "title": "T-CV-06 is red on main", "body": "", "labels": []},
                       {"number": 1135, "title": "CI T-CV-06", "body": "", "labels": []},
                       {"number": 77, "title": "T-CV-066 other", "body": "", "labels": []},
                       {"number": 5, "title": "Surfaces as V3-11 draws them", "body": "T-CV-06 polish", "labels": []}]
        out = rl.file_reds(r, open_issues, "2026-12-11")
        self.assertEqual(out, {X: "#1324 (commented)", a: "#2000 (new)", b: "#2000 (new)"})
        (_, _, body), = self.posts  # one ticket for the spec file's two tests
        self.assertIn("(+1 more)", body["title"])
        self.assertIn(rl.FILE_MARK.format("e2e/editor-composer-core.spec.ts"), body["body"])
        self.assertIn(rl.KEY_MARK.format(rl.key(a)), body["body"])
        self.assertIn(rl.KEY_MARK.format(rl.key(b)), body["body"])
        # Tomorrow a third test of that file goes to the same ticket, by its file marker.
        c = "e2e/editor-composer-core.spec.ts › two selected screens and one prompt start two runs"
        r2 = cm.red_tests([red(i, br, [c]) for i, br in enumerate("abc")], lane=LANES.get)
        self.assertEqual(rl.file_reds(r2, open_issues, "2026-12-12"), {c: "#2000 (commented)"})
        self.assertEqual(len(self.posts), 1)


    def test_a_lane_ticket_claiming_the_spec_family_takes_it_before_a_new_ticket(self):
        # CS-3's 20/20 tickets name families, not tests: v3-* to #1699, editor-* to #1700. A feature ticket that
        # mentions the glob, Markdown bold, and a hyphenless glob claim nothing.
        open_issues = [
            {"number": 1699, "title": "Canvas e2e specs pass first time: every v3-* spec 20/20",
             "body": "**Specs in scope:** e2e/v3-*.spec.ts (canvas, history)", "labels": [{"name": "lane:editor"}]},
            {"number": 1700, "title": "Editor e2e specs pass first time",
             "body": "**Specs in scope:** e2e/editor-*.spec.ts", "labels": [{"name": "lane:editor"}]},
            {"number": 40, "title": "Surfaces polish", "body": "touches e2e/editor-*.spec.ts", "labels": []},
            {"number": 41, "title": "home e2e is red", "body": "**home** and home* specs", "labels": []}]
        out = rl.file_reds(reds(), open_issues, "2026-12-11")
        self.assertEqual(out, {X: "#1699 (commented)", Y: "#1700 (commented)"})
        self.assertEqual(self.posts, [])
        self.assertEqual(sorted(n for n, _ in self.comments), [1699, 1700])
        r = cm.red_tests([red(i, br, [Z]) for i, br in enumerate("abc")], lane=LANES.get)
        self.assertEqual(rl.file_reds(r, open_issues, "2026-12-11", dry_run=True), {Z: "new in platform (dry run)"})

    def test_a_lane_ticket_naming_the_spec_takes_it_and_the_ledger_shows_its_lane(self):
        # #1701 lists bare spec names beside its globs. A hyphenless word (`prod`) or a longer name claims nothing.
        cp = "e2e/check-pass.spec.ts › a step that misses goes back once"
        fc = "e2e/first-change-later.spec.ts › the first change lands"
        pr = "e2e/prod.spec.ts › serves the build"
        lanes = {"e2e/check-pass.spec.ts": "feature", "e2e/first-change-later.spec.ts": "feature",
                 "e2e/prod.spec.ts": "feature"}
        open_issues = [{"number": 1701, "title": "Engine e2e specs pass first time",
                        "body": "**Specs in scope:** launcher-*, prod, dev, check-pass, blast-radius, first-change "
                                "(engine-owned features).", "labels": [{"name": "lane:engine"}]}]
        r = cm.red_tests([red(i, br, [cp, fc, pr]) for i, br in enumerate("abc")], lane=lanes.get)
        out = rl.file_reds(r, open_issues, "2026-12-12", dry_run=True)
        self.assertEqual(out, {cp: "#1701 (commented)", fc: "new in platform (dry run)",
                               pr: "new in platform (dry run)"})
        md = rl.render_ledger(r, "last 24 h", out)
        self.assertIn(f"| `{cp}` **file** | engine |", md)
        self.assertIn(f"| `{pr}` **file** | platform (triage) |", md)
        self.assertTrue(rl.covers(open_issues[0], "e2e/blast-radius.spec.ts"))
        self.assertTrue(rl.covers({"title": "red e2e", "body": "see e2e/check-pass.spec.ts."}, "e2e/check-pass.spec.ts"))
        self.assertFalse(rl.covers({"title": "Check pass polish", "body": "check-pass"}, "e2e/check-pass.spec.ts"))


    def test_a_test_whose_ticket_closed_after_its_last_red_is_fixed_not_filed_again(self):
        # Y's newest red run was created at T(6). #1689 names it and closed at T(7): the fix came after every red.
        closed = [{"number": 1689, "title": "e2e flake: editor-surfaces SF-8", "closed_at": T(7),
                   "body": "SF-8: drop a component on a frame fails CI", "labels": [{"name": "lane:engine"}]}]
        r = reds()
        out = rl.file_reds(r, [], "2026-12-11", closed=closed)
        self.assertEqual(out[Y], "fixed: #1689")
        self.assertEqual(out[X], "#2000 (new)")  # no closed ticket names X: filed as before
        self.assertEqual(len(self.posts), 1)
        self.assertNotIn("SF-8", self.posts[0][2]["body"])
        md = rl.render_ledger(r, "w", out)
        self.assertIn("fixed: #1689", md)
        self.assertIn(f"| `{Y}` **file** | engine |", md)  # the fixing ticket's lane
        day = {"first_pass_green_rate": 0.5, "outcomes": {"success": 1, "failure": 1}, "push_to_green_p75": 1.0}
        line5 = rl.summary(day, day, r, out, None).strip().splitlines()[5]
        self.assertIn("Filed or updated: #2000; fixed since (ticket closed after the last red): #1689", line5)

    def test_a_rerun_after_the_close_is_still_the_old_code_but_a_new_run_is_red_again(self):
        closed = [{"number": 1689, "title": "e2e flake", "closed_at": T(7),
                   "body": "SF-8: drop a component on a frame", "labels": []}]
        # A rerun: its job started at T(9), after the close, but the run (its merge ref) was created at T(4).
        rerun = cm.red_tests([], [({"id": 90, "head_branch": "main", "created_at": T(4)}, {"started_at": T(9)}, {Y})])
        self.assertEqual(rerun["tests"][0]["last_run"], T(4))
        self.assertEqual(rl.file_reds(rerun, [], "2026-12-11", closed=closed), {Y: "fixed: #1689"})
        self.assertEqual(self.posts, [])
        # A run created at T(8), after the close: red again, a new ticket that names the closed one.
        again = cm.red_tests([], [red(91, "main", [Y], T(8))], lane=LANES.get)
        self.assertEqual(rl.file_reds(again, [], "2026-12-11", closed=closed), {Y: "#2000 (new)"})
        self.assertIn("(red again after #1689 closed)", self.posts[0][2]["body"])
        # An open ticket still wins over a closed one; a ticket with no close time, or closed as not planned or as a
        # duplicate, is no fix.
        self.posts.clear()
        for no_fix in (dict(closed[0], closed_at=None), dict(closed[0], state_reason="not_planned"),
                       dict(closed[0], state_reason="duplicate")):
            self.assertEqual(rl.file_reds(rerun, [], "2026-12-11", dry_run=True, closed=[no_fix]),
                             {Y: "new in platform (dry run)"})  # `rerun` has no lane: platform triages it
        self.assertEqual(rl.file_reds(rerun, [{"number": 5, "title": "t", "body": rl.KEY_MARK.format(rl.key(Y)),
                                               "labels": []}], "2026-12-11", dry_run=True, closed=closed),
                         {Y: "#5 (commented)"})

    def test_closed_since_reads_closed_issues_without_prs(self):
        pages = {1: [{"number": n} for n in range(100)] + [], 2: [{"number": 7, "pull_request": {}}, {"number": 8}]}
        pages[1][0]["pull_request"] = {}
        seen = []

        def gh(method, path, body=None, ok404=False):
            seen.append(path)
            return pages[int(path.rsplit("page=", 1)[1])]

        with mock.patch.object(rl.board, "gh", gh), mock.patch.object(rl.board, "repo", lambda: "o/r"):
            got = rl.closed_since("2026-12-11T00:00:00Z")
        self.assertEqual([i["number"] for i in got], list(range(1, 100)) + [8])
        self.assertIn("issues?state=closed&since=2026-12-11T00:00:00Z", seen[0])
        self.assertEqual(len(seen), 2)


class Summary(unittest.TestCase):
    def test_five_lines_with_rate_trend_and_top_tests(self):
        day = {"first_pass_green_rate": 0.5, "outcomes": {"success": 6, "failure": 4, "cancelled": 1},
               "push_to_green_p75": 20.0}
        week = {"first_pass_green_rate": 0.41}
        text = rl.summary(day, week, reds(), {X: "#1498 (commented)", Y: "#2000 (new)"}, 0.45, "https://x/run")
        lines = text.strip().splitlines()
        self.assertEqual(len(lines), 6)  # the marker and five lines
        self.assertEqual(rl.previous_rate([{"body": text}]), 0.5)
        self.assertIn("**50%** of 10 runs (7 days 41%; vs the last summary +5 pts", lines[1])
        self.assertIn(f"`{X}` (3 br, 0 main, editor)", lines[4])
        self.assertIn("#1498, #2000; ledger: https://x/run", lines[5])
        self.assertIsNone(rl.previous_rate([{"body": "no marker"}]))


class Main(unittest.TestCase):
    def test_reads_only_red_runs_jobs_and_main_e2e_reds(self):
        calls, logs = [], []
        pr_run = {"id": 1, "head_branch": "agent/1-x", "head_sha": "a", "conclusion": "failure", "created_at": T(0),
                  "run_started_at": T(0), "updated_at": T(9), "run_attempt": 1}
        green = dict(pr_run, id=2, head_sha="b", conclusion="success")
        main_run = dict(pr_run, id=3, head_branch="main")
        log = "2026-12-11T07:10:00.0Z   1 failed\n2026-12-11T07:10:00.0Z     [e2e] › " \
              "e2e/v3-canvas.spec.ts:211:7 › reduced motion › T-CV-06: header lane ───\n"

        def gh(method, path, body=None, ok404=False):
            calls.append(path)
            if "/jobs" in path:
                return {"jobs": [{"id": 10 + int(path.split("/runs/")[1].split("/")[0]), "name": "e2e (2)",
                                  "conclusion": "failure", "started_at": T(1)}]}
            if "main-e2e.yml" in path:
                return {"workflow_runs": [main_run]}
            return {"workflow_runs": [pr_run, green]}

        out = io.StringIO()
        with mock.patch.object(cm.board, "gh", gh), mock.patch.object(cm.board, "repo", lambda: "o/r"), \
                mock.patch.object(cm.board, "job_log", lambda j: logs.append(j) or log), \
                mock.patch.object(cm, "test_lane", lambda: LANES.get), redirect_stdout(out):
            self.assertEqual(rl.main(["--ledger", os.devnull]), 0)
        self.assertEqual(sorted(logs), [11, 13])  # the PR run's and main's red shards; the green run is not read
        self.assertFalse(any("/runs/2/jobs" in c for c in calls))
        self.assertIn(f"| `{X}` **file** | editor | 1 (agent/1-x) | 1 |", out.getvalue())


if __name__ == "__main__":
    unittest.main()
