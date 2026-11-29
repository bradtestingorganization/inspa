"""Tests for tools/board.py. Stdlib only, GitHub mocked: python3 -m unittest discover -s tools -p 'test_*.py'"""
from __future__ import annotations

import argparse
import contextlib
import io
import os
import re
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import board  # noqa: E402

GREEN = {k: "success" for k in board.REQUIRED_CHECKS}


def fake_pr(n=40):
    return {"number": n, "state": "open", "mergeable": True, "node_id": "PR_kwDOtest", "body": "Ticket #128",
            "base": {"ref": "main"}, "labels": [{"name": "qa-approved"}]}


class PrMergeQueue(unittest.TestCase):
    def run_merge(self, rules, graphql_ok=True, ccr_ok=True):
        calls = []

        def gh(method, path, body=None, ok404=False):
            calls.append((method, path))
            if method == "GET" and path.endswith("/pulls/40"):
                return fake_pr()
            if method == "GET" and "/rules/branches/main" in path:
                if isinstance(rules, Exception):
                    raise rules
                return rules
            if method == "PUT" and path.endswith("/ccr/auto_merge"):
                if not ccr_ok:
                    raise RuntimeError("404 Not Found")
                return {}
            if method == "PUT" and path.endswith("/pulls/40/merge"):
                return {"merged": True}
            raise AssertionError(f"unexpected gh {method} {path}")

        def graphql(query, **variables):
            calls.append(("GRAPHQL", variables.get("id")))
            if not graphql_ok:
                raise RuntimeError("GraphQL is not available (HTTP 403)")
            return {"data": {"enqueuePullRequest": {"mergeQueueEntry": {"position": 1}}}}

        notes = []
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), \
                mock.patch.object(board, "gh", gh), mock.patch.object(board, "graphql", graphql), \
                mock.patch.object(board, "wait_checks", lambda n, m: dict(GREEN)), \
                mock.patch.object(board, "comment", lambda n, text: notes.append((n, text))), \
                contextlib.redirect_stdout(out):
            board.cmd_pr_merge(argparse.Namespace(number=40, minutes=1))
        return out.getvalue(), calls, notes

    def test_queue_off_merges_directly_as_before(self):
        out, calls, notes = self.run_merge([{"type": "pull_request"}, {"type": "required_status_checks"}])
        self.assertIn("path: direct merge on main", out)
        self.assertIn("MERGED #40", out)
        self.assertIn(("PUT", "repos/o/r/pulls/40/merge"), calls)
        self.assertNotIn("GRAPHQL", [c[0] for c in calls])
        self.assertEqual(notes, [(128, "PR #40 merged.")])

    def test_no_rules_or_unreadable_rules_count_as_off(self):
        for rules in ([], None, RuntimeError("gh api GET rules: HTTP 500")):
            out, calls, _ = self.run_merge(rules)
            self.assertIn("MERGED #40", out)
            self.assertIn(("PUT", "repos/o/r/pulls/40/merge"), calls)

    def test_queue_required_enqueues_instead_of_merging(self):
        out, calls, notes = self.run_merge([{"type": "merge_queue", "parameters": {"merge_method": "SQUASH"}}])
        self.assertIn("path: merge queue on main (GraphQL enqueuePullRequest)", out)
        self.assertIn("QUEUED #40", out)
        self.assertNotIn("MERGED", out)
        self.assertIn(("GRAPHQL", "PR_kwDOtest"), calls)
        self.assertNotIn(("PUT", "repos/o/r/pulls/40/merge"), calls)
        self.assertEqual(len(notes), 1)
        self.assertIn("merge queue", notes[0][1])

    def test_queue_required_without_graphql_uses_auto_merge_route(self):
        out, calls, _ = self.run_merge([{"type": "merge_queue"}], graphql_ok=False)
        self.assertIn("auto-merge, REST ccr route", out)
        self.assertIn("QUEUED #40", out)
        self.assertIn(("PUT", "repos/o/r/pulls/40/ccr/auto_merge"), calls)
        self.assertNotIn(("PUT", "repos/o/r/pulls/40/merge"), calls)

    def test_queue_required_but_no_route_falls_back_and_says_so(self):
        out, calls, _ = self.run_merge([{"type": "merge_queue"}], graphql_ok=False, ccr_ok=False)
        self.assertIn("QUEUE_UNAVAILABLE", out)
        self.assertIn("path: direct merge on main", out)
        self.assertIn(("PUT", "repos/o/r/pulls/40/merge"), calls)


def run(id_, name, status, conclusion=None):
    return {"id": id_, "name": name, "status": status, "conclusion": conclusion}


def all_green_runs():
    names = ["check", "perf", "e2e (1)", "e2e (2)", "e2e (3)", "e2e (4)", "desktop"]
    return [run(100 + i, n, "completed", "success") for i, n in enumerate(names)]


def with_run(runs, name, status, conclusion=None):
    """The runs with `name` replaced by a newer run (a higher id, as a rerun or a later workflow run gets)."""
    return [r for r in runs if r["name"] != name] + [run(900, name, status, conclusion)]


class CheckVerdict(unittest.TestCase):
    """#265: pr-wait, pr-approve and pr-merge judge every check run on the head, from a fake check-runs reply."""

    def board_with(self, runs):
        def gh(method, path, body=None, ok404=False):
            if method == "GET" and path.endswith("/pulls/40"):
                return {**fake_pr(), "head": {"sha": "abc123", "ref": "agent/40-x"}}
            if method == "GET" and path.endswith("/commits/abc123/check-runs?per_page=100"):
                return {"check_runs": runs}
            raise AssertionError(f"unexpected gh {method} {path}")
        return gh

    def pr_wait(self, runs):
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), mock.patch.object(board, "gh", self.board_with(runs)), \
                mock.patch.object(board.time, "sleep", lambda s: None), contextlib.redirect_stdout(out):
            board.cmd_pr_wait(argparse.Namespace(number=40, minutes=0))
        return out.getvalue().splitlines()

    def pr_merge(self, runs):
        merged = []
        gh = self.board_with(runs)

        def gh_or_merge(method, path, body=None, ok404=False):
            if method == "PUT":
                merged.append(path)
                return {"merged": True}
            if "/rules/branches/" in path:
                return []
            return gh(method, path, body, ok404)
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), mock.patch.object(board, "gh", gh_or_merge), \
                mock.patch.object(board, "comment", lambda n, text: None), \
                mock.patch.object(board.time, "sleep", lambda s: None), contextlib.redirect_stdout(out):
            board.cmd_pr_merge(argparse.Namespace(number=40, minutes=0))
        return out.getvalue(), merged

    def test_all_green(self):
        lines = self.pr_wait(all_green_runs())
        self.assertEqual(lines[-1], "GREEN")
        self.assertIn("e2e (4): success", lines)
        out, merged = self.pr_merge(all_green_runs())
        self.assertIn("MERGED #40", out)
        self.assertEqual(merged, ["repos/o/r/pulls/40/merge"])

    def test_one_failed_e2e_shard_is_red(self):
        runs = with_run(all_green_runs(), "e2e (4)", "completed", "failure")
        lines = self.pr_wait(runs)
        self.assertEqual(lines[-1], "RED")
        self.assertIn("e2e (4): failure", lines)
        out, merged = self.pr_merge(runs)
        self.assertIn("RED: {'e2e (4)': 'failure'}", out)
        self.assertEqual(merged, [])

    def test_one_queued_e2e_shard_is_pending(self):
        runs = with_run(all_green_runs(), "e2e (2)", "queued")
        lines = self.pr_wait(runs)
        self.assertEqual(lines[-1], "PENDING")
        self.assertIn("e2e (2): queued", lines)
        out, merged = self.pr_merge(runs)
        self.assertIn("PENDING: {'e2e (2)': 'queued'}", out)
        self.assertEqual(merged, [])

    def test_failed_and_queued_together_is_red(self):
        # PR #118 head 424ffda: e2e (4) failed while e2e (2) was still queued, and pr-wait said GREEN.
        runs = with_run(with_run(all_green_runs(), "e2e (4)", "completed", "failure"), "e2e (2)", "queued")
        self.assertEqual(self.pr_wait(runs)[-1], "RED")
        out, merged = self.pr_merge(runs)
        self.assertIn("RED: {'e2e (2)': 'queued', 'e2e (4)': 'failure'}", out)
        self.assertEqual(merged, [])

    def test_a_check_outside_the_required_list_counts_when_present(self):
        self.assertEqual(self.pr_wait(with_run(all_green_runs(), "desktop", "completed", "failure"))[-1], "RED")
        self.assertEqual(self.pr_wait(with_run(all_green_runs(), "desktop", "in_progress"))[-1], "PENDING")
        # Skipped (desktop on a merge group) or absent is fine for a run nobody requires.
        self.assertEqual(self.pr_wait(with_run(all_green_runs(), "desktop", "completed", "skipped"))[-1], "GREEN")
        self.assertEqual(self.pr_wait([r for r in all_green_runs() if r["name"] != "desktop"])[-1], "GREEN")

    def test_a_missing_required_check_is_pending_and_a_skipped_one_is_red(self):
        lines = self.pr_wait([r for r in all_green_runs() if r["name"] != "e2e (3)"])
        self.assertEqual(lines[-1], "PENDING")
        self.assertIn("e2e (3): missing", lines)
        self.assertEqual(self.pr_wait([])[-1], "PENDING")
        self.assertEqual(self.pr_wait(with_run(all_green_runs(), "perf", "completed", "skipped"))[-1], "RED")

    def test_the_newest_run_of_a_name_wins(self):
        # A rerun of a failed shard is a newer run: queued until it finishes, then its own conclusion.
        failed = with_run(all_green_runs(), "e2e (4)", "completed", "failure")
        rerun = failed + [run(901, "e2e (4)", "queued")]
        self.assertEqual(self.pr_wait(rerun)[-1], "PENDING")
        self.assertEqual(self.pr_wait(failed + [run(901, "e2e (4)", "completed", "success")])[-1], "GREEN")


def issue(n, labels=("todo", "lane:platform"), body=""):
    return {"number": n, "state": "open", "title": f"t{n}", "body": body, "labels": [{"name": l} for l in labels]}


class ClaimDependencies(unittest.TestCase):
    """#308: a ticket whose `Depends on #N` is still open is not claimable, even when #N is past the first page."""

    def board_with(self, pages, todo, single=None):
        calls = []

        def gh(method, path, body=None, ok404=False):
            calls.append((method, path))
            if method == "GET" and "issues?state=open&per_page=100&labels=todo" in path:
                return todo if path.endswith("&page=1") else []
            if method == "GET" and "issues?state=open&per_page=100&labels=company-status" in path:
                return []
            if method == "GET" and "issues?state=open&per_page=100&page=" in path:
                page = int(path.rsplit("=", 1)[1])
                return pages[page - 1] if page <= len(pages) else []
            m = re.search(r"/issues/(\d+)$", path)
            if method == "GET" and m:
                return (single or {}).get(int(m.group(1)))
            raise AssertionError(f"unexpected gh {method} {path}")
        return gh, calls

    def claim(self, gh, number=None, lane=None):
        tried = []
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), mock.patch.object(board, "gh", gh), \
                mock.patch.object(board, "lane_prs", lambda lane: []), \
                mock.patch.object(board, "try_claim", lambda i: tried.append(i["number"]) or True), \
                mock.patch.object(board, "show_ticket", lambda i: print(f"#{i['number']}")), \
                contextlib.redirect_stdout(out):
            board.cmd_claim(argparse.Namespace(number=number, lane=lane))
        return out.getvalue(), tried

    def test_lane_claim_skips_a_ticket_whose_dependency_is_open_on_page_two(self):
        # The #197 case: 100 raw items on page 1 (PRs among them), the open dependency #13 on page 2.
        blocked = issue(197, labels=("todo", "P1", "lane:platform"), body="Do it.\n\nDepends on #13\n")
        free = issue(200, labels=("todo", "P2", "lane:platform"))
        page1 = [{"number": 300 + k, "pull_request": {}} for k in range(30)]
        page1 += [issue(400 + k, labels=("in-progress",)) for k in range(68)] + [blocked, free]
        page2 = [issue(13, labels=("todo", "lane:engine"))]
        gh, calls = self.board_with([page1, page2], todo=[blocked, free], single={200: free})
        out, tried = self.claim(gh, lane="platform")
        self.assertEqual(tried, [200])
        self.assertIn(("GET", "repos/o/r/issues?state=open&per_page=100&page=2"), calls)

    def test_lane_claim_takes_the_ticket_once_its_dependency_is_closed(self):
        ticket = issue(197, body="Depends on #13")
        gh, _ = self.board_with([[ticket]], todo=[ticket], single={197: ticket})
        out, tried = self.claim(gh, lane="platform")
        self.assertEqual(tried, [197])

    def test_claim_by_number_refuses_and_names_the_open_dependency(self):
        ticket = issue(197, body="Depends on #13 and #14 (see PR #307)")
        closed = {**issue(14), "state": "closed"}
        gh, _ = self.board_with([], todo=[], single={197: ticket, 13: issue(13), 14: closed, 307: issue(307)})
        out, tried = self.claim(gh, number=197)
        self.assertEqual(tried, [])
        self.assertIn("BLOCKED: #197 depends on #13 (open)", out)
        self.assertEqual(out.strip().splitlines()[-1], "NOTHING_TO_CLAIM")

    def test_claim_by_number_goes_ahead_when_dependencies_are_closed_missing_or_prs(self):
        ticket = issue(197, body="Depends on #13, #99 and #50")
        single = {197: ticket, 13: {**issue(13), "state": "closed"}, 50: {**issue(50), "pull_request": {}}}
        gh, _ = self.board_with([], todo=[], single=single)
        out, tried = self.claim(gh, number=197)
        self.assertEqual(tried, [197])

    def test_dependency_parse(self):
        self.assertEqual(board.deps_of("Depends on #13, #14"), [13, 14])
        self.assertEqual(board.deps_of("depends on #13 and #14 & #15"), [13, 14, 15])
        self.assertEqual(board.deps_of("Depends on #13 (see PR #307)"), [13])
        self.assertEqual(board.deps_of("Part of #5. Depends on #13.\nDepends on #13"), [13])
        self.assertEqual(board.deps_of(None), [])


class FakeTicket:
    """One issue's comments, labels and label events, with a clock that ticks a second per write."""

    def __init__(self, n=464, labels=("in-progress", "lane:platform")):
        self.n, self.labels, self.comments, self.events, self.t = n, set(labels), [], [], 0
        self.events_fail = False

    def stamp(self):
        self.t += 1
        return f"2026-11-29T04:{self.t // 60:02d}:{self.t % 60:02d}Z"

    def gh(self, method, path, body=None, ok404=False):
        base = f"repos/o/r/issues/{self.n}"
        if method == "POST" and path == f"{base}/comments":
            self.comments.append({"body": body["body"], "created_at": self.stamp(), "user": {"login": "x"}})
            return {}
        if method == "GET" and path == f"{base}/comments?per_page=100":
            return list(self.comments)
        if method == "GET" and path.startswith(f"{base}/events?per_page=100&page="):
            if self.events_fail:
                raise RuntimeError("gh api GET events: HTTP 500")
            page = int(path.rsplit("=", 1)[1])
            return self.events[(page - 1) * 100:page * 100]
        if method == "POST" and path == f"{base}/labels":
            for l in body["labels"]:
                self.labels.add(l)
                self.events.append({"event": "labeled", "label": {"name": l}, "created_at": self.stamp()})
            return {}
        if method == "DELETE" and path.startswith(f"{base}/labels/"):
            self.labels.discard(path.rsplit("/", 1)[1])
            return None
        raise AssertionError(f"unexpected gh {method} {path}")

    def run(self, fn, agent):
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r", "AGENT_ID": agent}), \
                mock.patch.object(board, "gh", self.gh), mock.patch.object(board.time, "sleep", lambda s: None), \
                contextlib.redirect_stdout(io.StringIO()):
            return fn()

    def claim(self, agent):
        return self.run(lambda: board.try_claim({"number": self.n}), agent)

    def move(self, status, agent="mover", note=None):
        self.run(lambda: board.cmd_move(argparse.Namespace(number=self.n, status=status, note=note)), agent)


class StaleClaims(unittest.TestCase):
    """#464: a ticket back in todo with an old claim still first must be claimable again."""

    def stuck(self):
        # The #225 case: claimed by `old`, its PR closed, put back in todo some way other than release.
        t = FakeTicket()
        t.comments.append({"body": "<!-- claim agent=old -->\nClaimed by `old`.", "created_at": t.stamp(), "user": {}})
        t.events.append({"event": "labeled", "label": {"name": "in-progress"}, "created_at": t.stamp()})
        return t

    def test_move_todo_posts_a_release_marker_and_the_next_claim_wins(self):
        t = self.stuck()
        t.events_fail = True  # the marker alone has to do it
        t.move("todo", note="PR closed")
        self.assertIn("todo", t.labels)
        self.assertTrue(any(c["body"].startswith("<!-- release agent=mover -->") and "PR closed" in c["body"]
                            for c in t.comments))
        self.assertTrue(t.claim("new"))
        self.assertEqual(t.labels & {"todo", "in-progress"}, {"in-progress"})

    def test_move_to_another_status_posts_no_marker(self):
        t = self.stuck()
        t.move("in-review", note="PR open")
        self.assertEqual([c["body"] for c in t.comments[1:]], ["PR open"])

    def test_hand_relabelled_todo_ignores_the_claim_from_before_the_label(self):
        t = self.stuck()
        t.gh("POST", "repos/o/r/issues/464/labels", {"labels": ["todo"]})  # no marker comment, as a manual edit
        self.assertTrue(t.claim("new"))

    def test_without_the_label_event_or_a_marker_the_stale_claim_still_wins(self):
        t = self.stuck()
        t.labels.add("todo")
        t.events_fail = True  # events unreadable: no crash, markers only, which is the old behaviour
        self.assertFalse(t.claim("new"))

    def test_two_claims_after_the_todo_label_the_first_still_wins(self):
        t = self.stuck()
        t.gh("POST", "repos/o/r/issues/464/labels", {"labels": ["todo"]})
        t.comments.append({"body": "<!-- claim agent=first -->\nClaimed by `first`.", "created_at": t.stamp(), "user": {}})
        self.assertFalse(t.claim("second"))


if __name__ == "__main__":
    unittest.main()
