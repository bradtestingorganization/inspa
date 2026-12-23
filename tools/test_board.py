"""Tests for tools/board.py. Stdlib only, GitHub mocked: python3 -m unittest discover -s tools -p 'test_*.py'"""
from __future__ import annotations

import argparse
import contextlib
import datetime as dt
import io
import json
import os
import pathlib
import re
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import board  # noqa: E402

# #1605: board.py keeps ETags, the call log and the last quota seen (quota.json) in INSPA_BOARD_CACHE; the tests never
# read or write the machine's real one (a real low quota there would make a stubbed call wait for its reset).
_CACHE = tempfile.TemporaryDirectory()
os.environ["INSPA_BOARD_CACHE"] = _CACHE.name

GREEN = {**{k: "success" for k in board.REQUIRED_CHECKS}, "e2e (1)": "success"}  # #1687: one planned shard


def fake_pr(n=40):
    return {"number": n, "state": "open", "mergeable": True, "node_id": "PR_kwDOtest", "body": "Ticket #128\n\nCloses #128",
            "base": {"ref": "main"}, "head": {"sha": "abc123", "ref": "agent/40-x"}, "labels": [{"name": "qa-approved"}]}


class NoQaGate(unittest.TestCase):
    """29 Nov: no QA review. A green PR merges whatever its labels; conflict send-backs don't count toward needs-human."""

    def test_unreviewed_p1_merges_on_green(self):
        pr = dict(fake_pr(), labels=[{"name": "P1"}])
        calls, out = [], io.StringIO()

        def gh(method, path, body=None, ok404=False):
            calls.append((method, path))
            if method == "GET" and path.endswith("/pulls/40"):
                return pr
            if method == "GET" and "/rules/branches/main" in path:
                return []
            if method == "PUT" and path.endswith("/pulls/40/merge"):
                return {"merged": True}
            if method == "GET" and "/compare/" in path:
                return {"ahead_by": 0, "files": []}
            if method == "GET" and ("/actions/variables/" in path or "/comments" in path):
                return None
            raise AssertionError(f"unexpected gh {method} {path}")

        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), mock.patch.object(board, "gh", gh), \
                mock.patch.object(board, "wait_head", lambda n, m, sha=None: ("abc123", dict(GREEN))), \
                mock.patch.object(board, "comment", lambda n, text: None), contextlib.redirect_stdout(out):
            board.cmd_pr_merge(argparse.Namespace(number=40, minutes=1))
        self.assertNotIn("NEEDS_QA", out.getvalue())
        self.assertIn("MERGED #40", out.getvalue())

    def run_reject(self, reason, earlier, pr=None, unhold=None):
        posted, labels = [], []
        got = [{"body": b, "created_at": at, "html_url": f"https://example.test/c/{i}"}
               for i, (b, at) in enumerate(e if isinstance(e, tuple) else (e, None) for e in earlier)]
        with mock.patch.object(board, "gh", lambda *a, **k: pr or fake_pr()), \
                mock.patch.object(board, "ticket_of_pr", lambda pr: 128), \
                mock.patch.object(board, "last_unhold", lambda t, before=None: unhold), \
                mock.patch.object(board, "leave_queue", lambda pr: None), \
                mock.patch.object(board.time, "sleep", lambda s: None), \
                mock.patch.object(board, "comments", lambda n, since=None: got), \
                mock.patch.object(board, "comment", lambda n, text: posted.append((n, text))), \
                mock.patch.object(board, "set_labels", lambda n, add=(), remove=(): labels.append((n, tuple(add)))):
            board.reject(40, reason)
        return posted, labels

    def test_conflicts_never_reach_needs_human(self):
        c = "<!-- sent-back --><!-- conflict -->\nSent back"
        posted, labels = self.run_reject(board.CONFLICT, [c, c, c])
        self.assertIn("<!-- conflict -->", posted[0][1])
        self.assertNotIn((128, ("needs-human",)), labels)

    def test_three_real_send_backs_still_need_a_human(self):
        r = "<!-- sent-back -->\nSent back"
        posted, labels = self.run_reject("the empty state is missing", [r, r, r])
        self.assertIn((128, ("needs-human",)), labels)
        hold = [t for n, t in posted if n == 128][0]
        for i in range(3):  # the hold lists the send-backs it counted
            self.assertIn(f"https://example.test/c/{i}", hold)

    def test_a_dirty_pr_is_a_conflict_whatever_the_reason_says(self):
        r = "<!-- sent-back -->\nSent back"
        dirty = dict(fake_pr(), mergeable=False, mergeable_state="dirty")
        posted, labels = self.run_reject("the tests fail", [r, r], pr=dirty)
        self.assertIn("<!-- conflict -->", posted[0][1])
        clean = dict(fake_pr(), mergeable=True, mergeable_state="blocked")
        posted, _ = self.run_reject("the tests fail", [r, r], pr=clean)
        self.assertNotIn("<!-- conflict -->", posted[0][1])

    def test_mergeable_unknown_is_asked_again(self):
        answers = [dict(fake_pr(), mergeable=None, mergeable_state="unknown")] * 2 + \
                  [dict(fake_pr(), mergeable=False, mergeable_state="dirty")]
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), \
                mock.patch.object(board, "gh", lambda *a, **k: answers.pop(0)), \
                mock.patch.object(board.time, "sleep", lambda s: None):
            self.assertTrue(board.pr_dirty(40))

    def test_conflict_with_main_in_capitals_is_a_conflict(self):
        posted, _ = self.run_reject("CONFLICT with main: merge origin/main in, keep both sides", [])
        self.assertIn("<!-- conflict -->", posted[0][1])
        posted, _ = self.run_reject("Merges with main with no conflicts; the empty state is missing", [])
        self.assertNotIn("<!-- conflict -->", posted[0][1])

    def test_a_legacy_unmarked_conflict_send_back_is_not_counted(self):
        r = "<!-- sent-back -->\nSent back"
        legacy = "<!-- sent-back -->\nSent back by `qa-1`:\n\nCONFLICT with main: merge origin/main in and rerun."
        _, labels = self.run_reject("the empty state is missing", [r, legacy, r])
        self.assertNotIn((128, ("needs-human",)), labels)
        self.assertIn((128, ("todo",)), labels)

    def test_only_send_backs_after_the_last_cleared_hold_count(self):
        r = "<!-- sent-back -->\nSent back"
        old = [(r, "2026-11-29T08:00:00Z")] * 3
        new = [(r, "2026-11-29T11:00:00Z")]
        _, labels = self.run_reject("a red merge-check", old + new, unhold="2026-11-29T10:00:00Z")
        self.assertNotIn((128, ("needs-human",)), labels)
        _, labels = self.run_reject("a red merge-check", old + new * 3, unhold="2026-11-29T10:00:00Z")
        self.assertIn((128, ("needs-human",)), labels)

    def test_last_unhold_reads_the_ticket_events(self):
        ev = [{"event": "labeled", "label": {"name": "needs-human"}, "created_at": "2026-11-29T09:00:00Z"},
              {"event": "unlabeled", "label": {"name": "needs-human"}, "created_at": "2026-11-29T10:00:00Z"},
              {"event": "unlabeled", "label": {"name": "todo"}, "created_at": "2026-11-29T12:00:00Z"},
              {"event": "unlabeled", "label": {"name": "needs-human"}, "created_at": "2026-11-29T14:00:00Z"}]
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), mock.patch.object(board, "gh", lambda *a, **k: ev):
            self.assertEqual(board.last_unhold(128), "2026-11-29T14:00:00Z")
            self.assertEqual(board.last_unhold(128, before="2026-11-29T13:00:00Z"), "2026-11-29T10:00:00Z")

    def test_recount_is_read_only_and_rejudges_a_hold(self):
        r = "<!-- sent-back -->\nSent back by `x`:\n\nthe tests fail"
        legacy = "<!-- sent-back -->\nSent back by `x`:\n\nThe PR conflicts with main. Merge origin/main"
        pr_cs = [{"body": b, "created_at": at, "html_url": f"https://example.test/{i}"}
                 for i, (b, at) in enumerate([(r, "2026-11-29T08:00:00Z"), (r, "2026-11-29T09:00:00Z"),
                                              (legacy, "2026-11-29T09:30:00Z"), (r, "2026-11-29T11:00:00Z")])]
        hold = {"body": "PR #40 was sent back 3 times; needs a human look.", "created_at": "2026-11-29T10:00:00Z"}
        calls = []

        def gh(method, path, body=None, ok404=False):
            calls.append(method)
            return []

        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), mock.patch.object(board, "gh", gh), \
                mock.patch.object(board, "comments", lambda n, since=None: [hold] if n == 128 else pr_cs):
            out = board.recount_hold(128)
        self.assertIn("new rule counts 2 -> would NOT have been placed", out)
        self.assertIn("not counted (conflict): https://example.test/2", out)
        self.assertNotIn("https://example.test/3", out)  # after the hold: not what placed it
        self.assertEqual(set(calls), {"GET"})


FIXTURES = pathlib.Path(__file__).resolve().parent / "fixtures"  # biome.json leaves fixtures/ unformatted


class FakeQueue:
    """GitHub as pr-merge's merge-queue path reads it (#1744): the PR (auto_merge), its timeline, merge_group runs
    (filtered by `created>=` and paged like the REST API), main-e2e, and the two enqueue routes. A fake clock: sleep
    moves it on. `ccr` is what the auto-merge REST route does: "sticks" sets auto_merge, "noop" returns OK and changes
    nothing (what #1698 saw), "refused" raises."""

    def __init__(self, pr, at, timeline=(), runs=(), rules=({"type": "merge_queue"},), graphql_ok=True, ccr="sticks",
                 main_red=False):
        self.pr, self.timeline, self.runs, self.rules = dict(pr), list(timeline), list(runs), rules
        self.clock = board.parse_time(at)
        self.graphql_ok, self.ccr, self.main_red = graphql_ok, ccr, main_red
        self.calls, self.notes, self.slept = [], [], 0

    def stamp(self):
        return self.clock.strftime("%Y-%m-%dT%H:%M:%SZ")

    def gh(self, method, path, body=None, ok404=False):
        self.calls.append((method, path))
        n = self.pr["number"]
        if method == "GET" and path.endswith(f"/pulls/{n}"):
            return dict(self.pr)
        if method == "GET" and "/rules/branches/main" in path:
            if isinstance(self.rules, Exception):
                raise self.rules
            return self.rules
        if method == "GET" and f"/issues/{n}/timeline" in path:
            page = int(re.search(r"&page=(\d+)", path).group(1))
            seen = [e for e in self.timeline if not e.get("created_at") or board.parse_time(e["created_at"]) <= self.clock]
            return seen[(page - 1) * 100:page * 100]
        if method == "GET" and "/actions/runs?event=merge_group" in path:
            since = board.parse_time(re.search(r"created=>=([\w:-]+)", path).group(1))
            page = int(re.search(r"&page=(\d+)", path).group(1))
            got = [r for r in self.runs if since <= board.parse_time(r["created_at"]) <= self.clock]
            got.sort(key=lambda r: r["created_at"], reverse=True)
            return {"total_count": len(got), "workflow_runs": got[(page - 1) * 100:page * 100]}
        if method == "GET" and "/actions/workflows/main-e2e.yml/runs" in path:
            c = "failure" if self.main_red else "success"
            return {"workflow_runs": [{"conclusion": c, "head_sha": "f00d", "html_url": "https://example.test/e2e"}]}
        if method == "PUT" and path.endswith("/ccr/auto_merge"):
            if self.ccr == "refused":
                raise RuntimeError("404 Not Found")
            if self.ccr == "sticks":
                self.pr["auto_merge"] = {"enabled_by": {"login": "bot"}, "merge_method": "squash"}
                self.timeline.append({"event": "auto_merge_enabled", "created_at": self.stamp(),
                                      "actor": {"login": "bot"}})
            return {}
        if method == "DELETE" and path.endswith("/ccr/auto_merge"):  # #1777: a send-back turns auto-merge off
            if self.ccr == "refused":
                raise RuntimeError("404 Not Found")
            if self.pr.get("auto_merge"):
                self.pr["auto_merge"] = None
                self.timeline.append({"event": "auto_merge_disabled", "created_at": self.stamp(),
                                      "actor": {"login": "bot"}})
            return None
        if method == "DELETE" or (method == "POST" and path.endswith("/labels")):
            return None
        if method == "PUT" and path.endswith(f"/pulls/{n}/merge"):
            return {"merged": True}
        if method == "GET" and "/compare/" in path:
            return {"ahead_by": 0, "files": []}  # main has not moved since the PR's base
        if method == "GET" and ("/actions/variables/" in path or "/comments" in path):
            return None  # no kill switch set, no earlier update onto main
        raise AssertionError(f"unexpected gh {method} {path}")

    def graphql(self, query, **variables):
        self.calls.append(("GRAPHQL", variables.get("id")))
        if not self.graphql_ok:
            raise RuntimeError("GraphQL is not available (HTTP 403)")
        if "dequeuePullRequest" in query:  # #1777
            self.calls.append(("DEQUEUE", variables.get("id")))
            self.timeline.append({"event": "removed_from_merge_queue", "created_at": self.stamp(),
                                  "actor": {"login": "bot"}})
            return {"data": {"dequeuePullRequest": {"mergeQueueEntry": None}}}
        self.timeline.append({"event": "added_to_merge_queue", "created_at": self.stamp(), "actor": {"login": "bot"}})
        return {"data": {"enqueuePullRequest": {"mergeQueueEntry": {"position": 1}}}}

    def sleep(self, s):
        self.slept += 1
        self.clock += dt.timedelta(seconds=s)

    def pr_merge(self, confirm=None, checks=None):
        out = io.StringIO()
        a = argparse.Namespace(number=self.pr["number"], minutes=1)
        if confirm is not None:
            a.confirm_minutes = confirm
        got = dict(GREEN) if checks is None else checks
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), \
                mock.patch.object(board, "gh", self.gh), mock.patch.object(board, "graphql", self.graphql), \
                mock.patch.object(board, "wait_head", lambda n, m, sha=None: (self.pr["head"]["sha"], dict(got))), \
                mock.patch.object(board, "comment", lambda n, text: self.notes.append((n, text))), \
                mock.patch.object(board, "now", lambda: self.clock), \
                mock.patch.object(board.time, "time", lambda: self.clock.timestamp()), \
                mock.patch.object(board.time, "sleep", self.sleep), contextlib.redirect_stdout(out):
            board.cmd_pr_merge(a)
        return out.getvalue()

    def enqueued(self):
        return [c for c in self.calls if c[0] == "GRAPHQL" or (c[0] == "PUT" and c[1].endswith("/ccr/auto_merge"))]

    def reject(self, reason="the desktop job is red"):
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), \
                mock.patch.object(board, "gh", self.gh), mock.patch.object(board, "graphql", self.graphql), \
                mock.patch.object(board, "ticket_of_pr", lambda pr: None), \
                mock.patch.object(board, "comment", lambda n, text: self.notes.append((n, text))), \
                mock.patch.object(board, "now", lambda: self.clock), contextlib.redirect_stdout(out):
            board.reject(self.pr["number"], reason)
        return out.getvalue()


def queue_pr(**kw):
    return {**fake_pr(), "auto_merge": None, "merged": False, **kw}


class PrMergeQueue(unittest.TestCase):
    AT = "2026-12-12T03:00:00Z"

    def test_queue_off_merges_directly_as_before(self):
        f = FakeQueue(queue_pr(), self.AT, rules=[{"type": "pull_request"}, {"type": "required_status_checks"}])
        out = f.pr_merge()
        self.assertIn("path: direct merge on main", out)
        self.assertIn("MERGED #40", out)
        self.assertIn(("PUT", "repos/o/r/pulls/40/merge"), f.calls)
        self.assertNotIn("GRAPHQL", [c[0] for c in f.calls])
        self.assertEqual(len(f.notes), 2)
        self.assertEqual(f.notes[0][0], 40)
        self.assertIn("Merged as is", f.notes[0][1])
        self.assertEqual(f.notes[1], (128, "PR #40 merged."))

    def test_no_rules_or_unreadable_rules_count_as_off(self):
        for rules in ([], None, RuntimeError("gh api GET rules: HTTP 500")):
            f = FakeQueue(queue_pr(), self.AT, rules=rules)
            self.assertIn("MERGED #40", f.pr_merge())
            self.assertIn(("PUT", "repos/o/r/pulls/40/merge"), f.calls)

    def test_queue_required_enqueues_and_says_queued_only_with_the_entry_seen(self):
        f = FakeQueue(queue_pr(), self.AT)
        out = f.pr_merge()
        self.assertIn("path: merge queue on main (GraphQL enqueuePullRequest)", out)
        self.assertIn("QUEUED #40: in the queue: added_to_merge_queue at 2026-12-12T03:00:00Z", out)
        self.assertNotIn("MERGED", out)
        self.assertIn(("GRAPHQL", "PR_kwDOtest"), f.calls)
        self.assertNotIn(("PUT", "repos/o/r/pulls/40/merge"), f.calls)
        self.assertEqual(len(f.notes), 1)
        self.assertEqual(f.notes[0][0], 128)
        self.assertIn("merge queue", f.notes[0][1])
        self.assertEqual(f.slept, 0)  # seen on the first look: no wait

    def test_queue_required_without_graphql_uses_auto_merge_route(self):
        f = FakeQueue(queue_pr(), self.AT, graphql_ok=False)
        out = f.pr_merge()
        self.assertIn("auto-merge, REST ccr route", out)
        self.assertIn("QUEUED #40: in the queue: auto-merge on (enabled by bot)", out)
        self.assertIn(("PUT", "repos/o/r/pulls/40/ccr/auto_merge"), f.calls)
        self.assertNotIn(("PUT", "repos/o/r/pulls/40/merge"), f.calls)

    def test_an_enqueue_that_returns_ok_but_leaves_no_entry_is_stuck_not_queued(self):
        f = FakeQueue(queue_pr(), self.AT, graphql_ok=False, ccr="noop")
        out = f.pr_merge(confirm=2)
        self.assertNotIn("QUEUED", out)
        self.assertIn("STUCK #40: auto-merge, REST ccr route returned OK, but after 2 min GitHub shows no entry: "
                      "not in the queue: auto_merge is null", out)
        self.assertGreaterEqual(f.slept, 3)  # it looked again for the whole confirm window
        self.assertEqual(f.notes[0][0], 128)
        self.assertIn("STUCK", f.notes[0][1])
        self.assertNotIn(("PUT", "repos/o/r/pulls/40/merge"), f.calls)

    def test_queue_required_but_no_route_falls_back_and_says_so(self):
        f = FakeQueue(queue_pr(), self.AT, graphql_ok=False, ccr="refused")
        out = f.pr_merge()
        self.assertIn("QUEUE_UNAVAILABLE", out)
        self.assertIn("path: direct merge on main", out)
        self.assertIn(("PUT", "repos/o/r/pulls/40/merge"), f.calls)

    def test_already_merged_by_the_queue(self):
        f = FakeQueue(queue_pr(), self.AT)
        f.pr["merged"] = True
        out = f.pr_merge()
        self.assertIn("MERGED #40 (by the merge queue)", out)
        self.assertEqual(f.enqueued(), [])

    def test_removed_from_the_queue_is_dropped_and_enqueued_again(self):
        tl = [{"event": "added_to_merge_queue", "created_at": "2026-12-12T02:00:00Z", "actor": {"login": "a"}},
              {"event": "removed_from_merge_queue", "created_at": "2026-12-12T02:20:00Z", "actor": {"login": "b"}}]
        f = FakeQueue(queue_pr(), self.AT, timeline=tl)
        out = f.pr_merge()
        self.assertIn("DROPPED #40: removed_from_merge_queue at 2026-12-12T02:20:00Z by b; enqueueing it again", out)
        self.assertIn("QUEUED #40: in the queue: added_to_merge_queue at 2026-12-12T03:00:00Z", out)
        self.assertEqual(len(f.enqueued()), 1)


class SentBackLeavesQueue(unittest.TestCase):
    """#1777: a send-back takes the PR out of auto-merge and the merge queue (#1762 entered the queue red), pr-merge
    never merges or queues a PR labelled changes-requested (#1723 merged red), and a red job nobody requires (desktop,
    bundle) on the PR's own head keeps it out of the queue."""
    AT = "2026-12-12T05:20:00Z"
    ON = {"enabled_by": {"login": "bot"}, "merge_method": "squash"}

    def test_send_back_turns_auto_merge_off_and_says_so(self):
        f = FakeQueue(queue_pr(auto_merge=dict(self.ON)), self.AT, graphql_ok=False,
                      timeline=[{"event": "auto_merge_enabled", "created_at": "2026-12-12T05:16:00Z"}])
        out = f.reject()
        self.assertIn(("DELETE", "repos/o/r/pulls/40/ccr/auto_merge"), f.calls)
        self.assertIsNone(f.pr["auto_merge"])
        self.assertIn("DEQUEUED #40: auto-merge turned off", out)
        back = [t for n, t in f.notes if n == 40 and board.SENT_BACK in t][0]
        self.assertIn("Taken out of the queue (#1777): auto-merge turned off", back)

    def test_send_back_dequeues_a_queue_entry(self):
        f = FakeQueue(queue_pr(), self.AT, graphql_ok=True,
                      timeline=[{"event": "added_to_merge_queue", "created_at": "2026-12-12T05:26:00Z"}])
        f.clock = board.parse_time("2026-12-12T05:30:00Z")
        out = f.reject()
        self.assertIn(("DEQUEUE", "PR_kwDOtest"), f.calls)
        self.assertIn("removed from the merge queue", out)
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), mock.patch.object(board, "gh", f.gh), \
                mock.patch.object(board, "now", lambda: f.clock):
            self.assertIn(board.queue_state(40, "main")["state"], ("DROPPED", "ABSENT"))

    def test_send_back_that_cannot_dequeue_says_so(self):
        f = FakeQueue(queue_pr(auto_merge=dict(self.ON)), self.AT, graphql_ok=False, ccr="refused",
                      timeline=[{"event": "added_to_merge_queue", "created_at": "2026-12-12T05:16:00Z"}])
        out = f.reject()
        self.assertIn("DEQUEUE_FAILED #40", out)
        back = [t for n, t in f.notes if n == 40 and board.SENT_BACK in t][0]
        self.assertIn("could not take it out of the queue", back)
        self.assertIn("still in the merge queue", back)
        self.assertIn("Remove from queue", back)

    def test_auto_merge_off_that_took_the_entry_out_is_no_failure(self):
        # Without GraphQL, turning auto-merge off is the only route; when GitHub then shows the entry removed, the
        # send-back says it left the queue, not that it is stuck.
        f = FakeQueue(queue_pr(auto_merge=dict(self.ON)), self.AT, graphql_ok=False,
                      timeline=[{"event": "added_to_merge_queue", "created_at": "2026-12-12T05:16:00Z"}])
        gh = f.gh

        def gh_drops(method, path, body=None, ok404=False):
            if method == "DELETE" and path.endswith("/ccr/auto_merge"):
                f.timeline.append({"event": "removed_from_merge_queue", "created_at": f.stamp()})
            return gh(method, path, body, ok404)
        f.gh = gh_drops
        out = f.reject()
        self.assertNotIn("DEQUEUE_FAILED", out)
        self.assertIn("DEQUEUED #40: auto-merge turned off", out)

    def test_send_back_of_a_pr_in_no_queue_touches_nothing(self):
        f = FakeQueue(queue_pr(), self.AT, graphql_ok=True)
        out = f.reject()
        self.assertNotIn("DEQUEUE", out)
        self.assertFalse([c for c in f.calls if c[0] in ("DEQUEUE", "GRAPHQL") or c[1].endswith("/ccr/auto_merge")])

    def test_pr_merge_never_queues_a_changes_requested_pr(self):
        f = FakeQueue(queue_pr(labels=[{"name": "changes-requested"}]), self.AT, graphql_ok=True)
        out = f.pr_merge(confirm=0)
        self.assertIn("CHANGES_REQUESTED: #40", out)
        self.assertEqual(f.enqueued(), [])
        self.assertNotIn(("PUT", "repos/o/r/pulls/40/merge"), f.calls)

    def test_pr_merge_never_merges_a_changes_requested_pr_directly(self):
        f = FakeQueue(queue_pr(labels=[{"name": "changes-requested"}]), self.AT, rules=[])
        out = f.pr_merge(confirm=0)
        self.assertIn("CHANGES_REQUESTED", out)
        self.assertNotIn(("PUT", "repos/o/r/pulls/40/merge"), f.calls)

    def test_pr_merge_takes_a_queued_changes_requested_pr_out_within_one_run(self):
        # #1762: sent back, then auto-merge turned on and queued. The next pr-merge takes it out.
        f = FakeQueue(queue_pr(labels=[{"name": "changes-requested"}], auto_merge=dict(self.ON)), self.AT,
                      graphql_ok=False, timeline=[{"event": "auto_merge_enabled", "created_at": "2026-12-12T05:16:00Z"}])
        out = f.pr_merge(confirm=0)
        self.assertIn("DEQUEUED #40", out)
        self.assertIsNone(f.pr["auto_merge"])
        self.assertEqual(f.enqueued(), [])

    def test_enqueue_refuses_a_changes_requested_pr(self):
        f = FakeQueue(queue_pr(labels=[{"name": "changes-requested"}]), self.AT, graphql_ok=True)
        with mock.patch.object(board, "gh", f.gh), mock.patch.object(board, "graphql", f.graphql), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertIsNone(board.enqueue(f.pr))
        self.assertEqual(f.enqueued(), [])

    def test_red_job_nobody_requires_is_red_before_queueing(self):
        for name in ("desktop", "bundle"):
            for state in ("failure", "cancelled", "timed_out"):
                f = FakeQueue(queue_pr(), self.AT, graphql_ok=True)
                out = f.pr_merge(confirm=0, checks={**GREEN, name: state})
                self.assertIn("RED", out, (name, state))
                self.assertEqual(f.enqueued(), [], (name, state))

    def test_batch_member_sent_back_since_its_batch_does_not_land(self):
        pr = dict(fake_pr(41), labels=[{"name": "changes-requested"}], head={"sha": "h41", "ref": "b"})
        with mock.patch.object(board, "gh", lambda *a, **k: pr), \
                mock.patch.object(board, "checks_of", lambda sha: dict(GREEN)):
            block = board.batch_block(41, "h41", {"base": "m0", "batch": [(41, "h41")]}, "main", {}, {})
        self.assertIsNotNone(block)
        self.assertIn("sent back", block[1])


class RecordedQueue1698(unittest.TestCase):
    """#1744 on GitHub's real REST answers for PR #1698 (tools/fixtures/merge_queue_1698.json, recorded 12 Dec):
    added to the queue at 01:08:58, auto_merge null, no merge group of its own until 03:35 while ~30 other groups
    failed on main's lint; then its own groups failed and were rebuilt every few minutes."""

    def setUp(self):
        self.rec = json.loads((FIXTURES / "merge_queue_1698.json").read_text())

    def fake(self, at, **kw):
        pr = dict(self.rec["pull"], body="Ticket #1681\n\nCloses #1681")
        return FakeQueue(pr, at, timeline=self.rec["timeline"], runs=self.rec["merge_group_runs"],
                         graphql_ok=kw.pop("graphql_ok", False), ccr=kw.pop("ccr", "noop"), **kw)

    def test_the_recording_is_what_the_ticket_describes(self):
        added = [e for e in self.rec["timeline"] if e["event"] == "added_to_merge_queue"]
        self.assertEqual([e["created_at"] for e in added], ["2026-12-12T01:08:58Z"])
        self.assertIsNone(self.rec["pull"]["auto_merge"])
        mine = [r for r in self.rec["merge_group_runs"] if board.group_pr(r) == 1698]
        self.assertEqual(min(r["created_at"] for r in mine), "2026-12-12T03:35:16Z")

    def test_at_0310_it_is_stuck_with_the_evidence_not_queued(self):
        f = self.fake("2026-12-12T03:10:00Z")
        out = f.pr_merge()
        self.assertNotIn("QUEUED", out)
        line = next(l for l in out.splitlines() if l.startswith("STUCK #1698"))
        self.assertIn("added_to_merge_queue at 2026-12-12T01:08:58Z by kaiserarg, 121 min ago, and no merge group has "
                      "run for it since", line)
        self.assertRegex(line, r"\d+ merge group runs for \d+ other PRs ran meanwhile \(#\d+")
        self.assertIn("auto_merge is null", line)
        self.assertEqual(f.enqueued(), [])  # an entry GitHub already holds is not enqueued again
        self.assertEqual(f.notes[0][0], 1681)
        self.assertIn("STUCK", f.notes[0][1])

    def test_a_bug_fix_while_main_is_red_says_so_and_recommends_a_direct_merge_or_a_jump(self):
        f = self.fake("2026-12-12T03:10:00Z")
        out = f.pr_merge()
        fix = next(l for l in out.splitlines() if l.startswith("MAIN_RED_FIX"))
        self.assertIn("the last 3 finished merge groups of other PRs all failed", fix)
        self.assertIn("#1698 is labelled bug", fix)
        self.assertIn("merge it directly", fix)
        self.assertIn("jump the queue", fix)
        self.assertIn(fix, f.notes[0][1])  # the ticket's STUCK comment carries the advice too

    def test_main_red_from_main_e2e_counts_too_and_no_bug_label_means_no_advice(self):
        f = self.fake("2026-12-12T01:20:00Z", main_red=True)  # few groups yet: main-e2e says main is red
        f.pr["labels"] = [{"name": "bug"}]
        self.assertIn("MAIN_RED_FIX: main is red (main-e2e on `f00d`", f.pr_merge())
        f = self.fake("2026-12-12T03:10:00Z")
        f.pr["labels"] = [{"name": "P1"}]
        out = f.pr_merge()
        self.assertIn("STUCK #1698", out)
        self.assertNotIn("MAIN_RED_FIX", out)

    def test_soon_after_entering_it_is_queued_and_waiting(self):
        out = self.fake("2026-12-12T01:15:00Z").pr_merge()
        self.assertIn("QUEUED #1698: in the queue: added_to_merge_queue at 2026-12-12T01:08:58Z by kaiserarg, 6 min ago",
                      out)

    def test_while_its_own_group_runs_it_is_queued_with_the_run(self):
        f = self.fake("2026-12-12T04:06:00Z")
        out = f.pr_merge()
        self.assertIn("QUEUED #1698: its merge group is in_progress: https://github.com/", out)
        self.assertIn("pr-1698-ea50e39", "".join(r["head_branch"] for r in self.rec["merge_group_runs"]))
        self.assertEqual(f.enqueued(), [])

    def test_a_group_that_just_failed_is_waiting_for_the_rebuild(self):
        out = self.fake("2026-12-12T04:04:00Z").pr_merge()  # its group of 04:01:49 failed; the next came at 04:05:30
        self.assertIn("QUEUED #1698: its last merge group failed (failure", out)

    def test_a_failed_group_with_none_after_it_is_dropped_and_enqueued_again(self):
        f = self.fake("2026-12-12T03:50:00Z", graphql_ok=True)  # its 03:43:51 group failed; nothing until 03:51:39
        out = f.pr_merge()
        self.assertIn("DROPPED #1698: its last merge group failed (failure, https://github.com/", out)
        self.assertIn("6 min ago) and none has run for it since; auto_merge is null; enqueueing it again", out)
        self.assertIn("QUEUED #1698: in the queue: added_to_merge_queue at 2026-12-12T03:50:00Z", out)
        self.assertEqual(len(f.enqueued()), 1)

    def test_dropped_and_the_enqueue_leaves_no_trace_is_stuck(self):
        f = self.fake("2026-12-12T03:50:00Z")  # no GraphQL here; the REST auto-merge route answers OK, does nothing
        out = f.pr_merge(confirm=1)
        self.assertIn("DROPPED #1698", out)
        self.assertIn("STUCK #1698: auto-merge, REST ccr route returned OK, but after 1 min GitHub shows no entry", out)
        self.assertNotIn("QUEUED", out)


class PagedComments:
    """An issue whose comments the fake API pages at 100 like GitHub (`page`, `since` on updated_at), oldest first."""

    def __init__(self, n, bodies, start=None, step=dt.timedelta(seconds=30)):
        start = start or board.now() - step * len(bodies)
        self.n, self.calls, self.labels = n, [], []
        self.items = [self.item(b, start + step * k) for k, b in enumerate(bodies)]

    @staticmethod
    def item(body, t):
        stamp = t.strftime("%Y-%m-%dT%H:%M:%SZ")
        return {"body": body, "created_at": stamp, "updated_at": stamp, "user": {"login": "x"}}

    def gh(self, method, path, body=None, ok404=False):
        self.calls.append((method, path))
        base = f"repos/o/r/issues/{self.n}"
        if method == "POST" and path == f"{base}/comments":
            self.items.append(self.item(body["body"], board.now()))
            return {}
        if method == "GET" and path.startswith(f"{base}/comments?"):
            q = dict(kv.split("=", 1) for kv in path.split("?", 1)[1].split("&"))
            got = self.items
            if "since" in q:
                since = board.parse_time(q["since"])
                got = [c for c in got if board.parse_time(c["updated_at"]) >= since]
            page, per = int(q.get("page", 1)), int(q.get("per_page", 30))
            return got[(page - 1) * per:page * per]
        if path.startswith(f"{base}/labels"):
            self.labels.append((method, path))
            return {}
        if method == "GET" and path == base:  # try_claim's fresh read (#1239)
            return {"number": self.n, "state": "open", "labels": [{"name": "todo"}]}
        if method == "GET" and path.startswith(f"{base}/events?"):
            return []  # no label events: try_claim goes by the markers alone (#464)
        raise AssertionError(f"unexpected gh {method} {path}")

    def run(self, fn, agent="me"):
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r", "AGENT_ID": agent}), \
                mock.patch.object(board, "gh", self.gh), mock.patch.object(board.time, "sleep", lambda s: None), \
                mock.patch.object(board, "status_issue", lambda: {"number": self.n, "labels": []}), \
                contextlib.redirect_stdout(out):
            result = fn()
        return out.getvalue(), result


class CommentPages(unittest.TestCase):
    """#470: comments() reads every page, so locks and claims past comment 100 count."""

    def lock(self, issue, lane="platform", slot=1):
        out, _ = issue.run(lambda: board.cmd_lock(argparse.Namespace(action="acquire", lane=lane, slot=slot, note=None)))
        return out.strip()

    def test_comments_returns_every_page_in_order(self):
        issue = PagedComments(1, [f"c{k}" for k in range(250)])
        _, cs = issue.run(lambda: board.comments(1))
        self.assertEqual([c["body"] for c in cs], [f"c{k}" for k in range(250)])
        gets = [p for m, p in issue.calls if m == "GET"]
        self.assertEqual(gets, ["repos/o/r/issues/1/comments?per_page=100",
                                "repos/o/r/issues/1/comments?per_page=100&page=2",
                                "repos/o/r/issues/1/comments?per_page=100&page=3"])

    def test_exactly_one_full_page_reads_one_empty_page_more(self):
        issue = PagedComments(1, [f"c{k}" for k in range(100)])
        _, cs = issue.run(lambda: board.comments(1))
        self.assertEqual(len(cs), 100)
        self.assertEqual(len([m for m, _ in issue.calls if m == "GET"]), 2)

    def test_fresh_lock_at_the_end_of_250_comments_is_busy(self):
        bodies = ["chatter"] * 249 + ["<!-- lock lane=platform slot=1 agent=orch-1 -->\nRun started (orch-1)."]
        issue = PagedComments(1, bodies)
        self.assertEqual(self.lock(issue), "BUSY orch-1")
        self.assertFalse([c for c in issue.calls if c[0] == "POST"])

    def test_lock_reads_only_recent_comments(self):
        # 250 comments, all but the last hours old: the lock read asks with `since` and gets one short page.
        old = board.now() - dt.timedelta(hours=10)
        issue = PagedComments(1, ["chatter"] * 249, start=old)
        issue.items.append(issue.item("<!-- lock lane=platform slot=1 agent=orch-1 -->", board.now()))
        self.assertEqual(self.lock(issue), "BUSY orch-1")
        gets = [p for m, p in issue.calls if m == "GET"]
        self.assertEqual(len(gets), 1)
        self.assertIn("&since=", gets[0])

    def test_lock_released_or_expired_or_other_slot_is_acquired(self):
        lock = "<!-- lock lane=platform slot=1 agent=orch-1 -->"
        cases = {
            "released": ["chatter"] * 200 + [lock, "<!-- unlock lane=platform slot=1 -->"],
            "other slot": ["chatter"] * 200 + ["<!-- lock lane=platform slot=2 agent=orch-2 -->"],
            "other lane": ["chatter"] * 200 + ["<!-- lock lane=engine slot=1 agent=orch-3 -->"],
        }
        for name, bodies in cases.items():
            with self.subTest(name):
                issue = PagedComments(1, bodies)
                self.assertEqual(self.lock(issue), "ACQUIRED")
                self.assertIn("<!-- lock lane=platform slot=1 agent=me -->", issue.items[-1]["body"])
        expired = PagedComments(1, ["chatter"] * 200 + [lock], start=board.now() - dt.timedelta(hours=5))
        self.assertEqual(self.lock(expired), "ACQUIRED")

    def test_a_claim_at_comment_150_wins(self):
        issue = PagedComments(470, ["chatter"] * 120 + ["<!-- release agent=x -->"] + ["chatter"] * 28)
        _, won = issue.run(lambda: board.try_claim({"number": 470}), agent="me")
        self.assertEqual(len(issue.items), 150)
        self.assertTrue(won)
        self.assertIn(("POST", "repos/o/r/issues/470/labels"), issue.labels)

    def test_an_earlier_claim_past_comment_100_still_beats_a_later_one(self):
        issue = PagedComments(470, ["chatter"] * 140 + ["<!-- claim agent=other -->"])
        _, won = issue.run(lambda: board.try_claim({"number": 470}), agent="me")
        self.assertFalse(won)
        self.assertFalse(issue.labels)


def run(id_, name, status, conclusion=None):
    return {"id": id_, "name": name, "status": status, "conclusion": conclusion}


def all_green_runs():
    names = ["check", "plan", "perf", "e2e (1)", "e2e (2)", "e2e (3)", "e2e (4)", "desktop"]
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
            if method == "PUT" and path.endswith("/merge"):
                merged.append(path)
                return {"merged": True}
            if "/rules/branches/" in path:
                return []
            if "/compare/" in path:
                return {"ahead_by": 0, "files": []}
            if "/actions/variables/" in path or "/comments" in path:
                return None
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
        lines = self.pr_wait([r for r in all_green_runs() if r["name"] != "plan"])
        self.assertEqual(lines[-1], "PENDING")
        self.assertIn("plan: missing", lines)
        self.assertEqual(self.pr_wait([])[-1], "PENDING")
        self.assertEqual(self.pr_wait(with_run(all_green_runs(), "check", "completed", "skipped"))[-1], "RED")
        self.assertEqual(self.pr_wait(with_run(all_green_runs(), "plan", "completed", "skipped"))[-1], "RED")

    def test_the_plan_starts_only_the_shards_and_perf_it_needs(self):
        # #1687: ci.yml's plan job starts only the planned shards; an unneeded one never exists, and perf may be skipped.
        base = [r for r in all_green_runs() if r["name"] not in ("e2e (2)", "e2e (3)", "e2e (4)")]
        self.assertEqual(self.pr_wait(base)[-1], "GREEN")
        self.assertEqual(self.pr_wait(with_run(base, "perf", "completed", "skipped"))[-1], "GREEN")
        # No shard planned: one skipped matrix job under its unexpanded name.
        none = [r for r in all_green_runs() if not r["name"].startswith("e2e")] + [run(902, "e2e", "completed", "skipped")]
        self.assertEqual(self.pr_wait(with_run(none, "perf", "completed", "skipped"))[-1], "GREEN")
        # The plan is green but no e2e run is there yet: not GREEN until GitHub has created them.
        lines = self.pr_wait([r for r in all_green_runs() if not r["name"].startswith("e2e")])
        self.assertEqual(lines[-1], "PENDING")
        self.assertEqual(self.pr_wait(with_run(base, "e2e (1)", "completed", "failure"))[-1], "RED")

    def test_a_red_check_that_stopped_the_run_is_red_on_check(self):
        # #1606: ci.yml cancels the rest of a pull_request run when check fails. The shards and perf read cancelled
        # (or still in_progress while the cancel lands): RED on check, never PENDING or a newer push's cancel.
        stopped = with_run(all_green_runs(), "check", "completed", "failure")
        for name in ("perf", "e2e (1)", "e2e (2)", "e2e (3)"):
            stopped = with_run(stopped, name, "completed", "cancelled")
        stopped = with_run(stopped, "e2e (4)", "in_progress")
        lines = self.pr_wait(stopped)
        self.assertEqual(lines[-1], "RED")
        self.assertEqual(lines[-2], "failing job: check; check failed: shards stopped to free runners "
                                    "(e2e (1), e2e (2), e2e (3), perf cancelled)")
        out, merged = self.pr_merge(stopped)
        self.assertIn("RED: {'check': 'failure',", out)
        self.assertIn("(failing job: check; check failed: shards stopped to free runners", out)
        self.assertEqual(merged, [])

    def test_a_stopped_run_whose_check_reads_cancelled_is_red_on_its_failed_step(self):
        # As on #1612: the cancel reaches check too, so every job reads cancelled; check's lint step still failed.
        runs = all_green_runs()
        for name in ("check", "perf", "e2e (1)", "e2e (2)", "e2e (3)", "e2e (4)"):
            runs = with_run(runs, name, "completed", "cancelled")
        check_id = max(r["id"] for r in runs if r["name"] == "check")
        gh = self.board_with(runs)

        def gh_jobs(method, path, body=None, ok404=False):
            if path.endswith(f"/actions/jobs/{check_id}"):
                return {"steps": [{"name": "npm run build", "conclusion": "success"},
                                  {"name": "npm run lint", "conclusion": "failure"},
                                  {"name": "stop the run (check failed)", "conclusion": "success"}]}
            return gh(method, path, body, ok404)
        self.board_with = lambda runs: gh_jobs
        lines = self.pr_wait(runs)
        self.assertEqual(lines[-1], "RED")
        self.assertEqual(lines[-2], "failing job: check (step `npm run lint` failed); check failed: shards stopped to "
                                    "free runners (e2e (1), e2e (2), e2e (3), e2e (4), perf cancelled)")

    def test_red_reason_names_the_failing_jobs(self):
        self.assertEqual(board.red_reason({"e2e (4)": "failure", "e2e (2)": "queued"}), "failing job: e2e (4)")
        self.assertEqual(board.red_reason({"perf": "skipped"}), "failing job: perf")
        # A cancel with check green (a person, a runner lost) is not check's stop.
        self.assertEqual(board.red_reason({"e2e (1)": "cancelled"}), "failing job: e2e (1)")
        # One green e2e shard: since #1687 a head needs at least one e2e check run, or it reads e2e=missing.
        with mock.patch.object(board, "checks_of", lambda sha: {**{k: "success" for k in board.REQUIRED_CHECKS},
                                                               "e2e (1)": "success",
                                                               "check": "failure", "perf": "cancelled"}):
            line = board.summarize({"number": 7, "head": {"sha": "s", "ref": "b"}, "labels": [], "title": "t"})
        self.assertIn("ci=RED (check=failure, perf=cancelled) [failing job: check; check failed: shards stopped "
                      "to free runners (perf cancelled)]", line)

    def test_the_newest_run_of_a_name_wins(self):
        # A rerun of a failed shard is a newer run: queued until it finishes, then its own conclusion.
        failed = with_run(all_green_runs(), "e2e (4)", "completed", "failure")
        rerun = failed + [run(901, "e2e (4)", "queued")]
        self.assertEqual(self.pr_wait(rerun)[-1], "PENDING")
        self.assertEqual(self.pr_wait(failed + [run(901, "e2e (4)", "completed", "success")])[-1], "GREEN")


# The workspace graph as it was on 29 Nov ({dir: transitive dependents}), so these tests don't move with the repo.
GRAPH = {
    "packages/protocol": {"packages/overlay", "packages/core", "packages/vite-plugin", "packages/ui", "packages/cli",
                          "packages/next", "examples/ledgerly"},
    "packages/overlay": {"packages/core", "packages/vite-plugin", "packages/ui", "packages/cli", "packages/next",
                         "examples/ledgerly"},
    "packages/core": {"packages/cli"},
    "packages/kit": {"packages/editor", "packages/ui", "packages/cli"},
    "packages/editor": {"packages/ui", "packages/cli"},
    "packages/ui": {"packages/cli"},
    "packages/vite-plugin": {"packages/ui", "packages/cli", "packages/next", "examples/ledgerly"},
    "packages/next": set(), "packages/cli": set(), "packages/agents": {"packages/core", "packages/cli"},
    "examples/ledgerly": set(),
}
# The real file lists: #350 moved the run schemas (merged 01:42), #340 still imported them from the old file.
PR_350 = ["packages/core/src/agent/leases.ts", "packages/core/src/agent/scheduler.ts", "packages/core/src/index.ts",
          "packages/core/src/session/session.ts", "packages/protocol/src/commands/run-follow-up.ts",
          "packages/protocol/src/commands/runs.ts", "packages/protocol/src/run.test.ts", "packages/protocol/src/run.ts"]
PR_340 = ["package-lock.json", "packages/core/package.json", "packages/core/src/edit/run-events.ts",
          "packages/core/src/index.ts", "packages/protocol/src/commands/agent-edit.ts", "packages/protocol/src/index.ts",
          "packages/protocol/src/run-events.ts", "pnpm-lock.yaml"]


class OverlapRule(unittest.TestCase):
    """#402: which commits on main since a PR's base mean its check has to run again on main plus the PR."""

    def hits(self, pr, main):
        return board.overlap(pr, main, GRAPH)

    def test_the_350_340_pair_overlaps_with_and_without_the_lockfiles(self):
        self.assertEqual(self.hits(PR_340, PR_350), {"packages/core", "packages/protocol"})
        no_locks = [p for p in PR_340 if "lock" not in p]
        self.assertEqual(self.hits(no_locks, PR_350), {"packages/core", "packages/protocol"})

    def test_a_lockfile_counts_as_root_unless_a_workspace_package_json_came_with_it(self):
        lock_only = ["package-lock.json", "pnpm-lock.yaml"]
        self.assertEqual(self.hits(["packages/next/src/a.ts"], lock_only), {"root"})
        with_dep = lock_only + ["packages/kit/package.json"]
        self.assertEqual(self.hits(["packages/next/src/a.ts"], with_dep), set())
        self.assertEqual(self.hits(["packages/ui/src/a.ts"], with_dep), {"packages/ui"})
        # A root package.json change (a root devDependency) is still root.
        self.assertEqual(self.hits(["packages/next/src/a.ts"], lock_only + ["package.json"]), {"root"})

    def test_a_dependent_on_either_side_overlaps(self):
        # main changed protocol; the PR changes ui, which depends on it (and the other way round).
        self.assertEqual(self.hits(["packages/ui/src/App.tsx"], ["packages/protocol/src/run.ts"]), {"packages/ui"})
        self.assertEqual(self.hits(["packages/protocol/src/run.ts"], ["packages/ui/src/App.tsx"]), {"packages/ui"})
        self.assertEqual(self.hits(["packages/cli/src/a.ts"], ["packages/kit/src/b.ts"]), {"packages/cli"})

    def test_unrelated_packages_do_not_overlap(self):
        self.assertEqual(self.hits(["packages/kit/src/a.css"], ["packages/next/src/b.ts"]), set())
        self.assertEqual(self.hits(["packages/core/src/a.ts"], ["packages/editor/src/b.ts"]), set())
        # Two packages with a common dependent (ui) but no edge between them: check on each branch covered it.
        self.assertEqual(self.hits(["packages/kit/src/a.ts"], ["packages/protocol/src/b.ts"]), set())

    def test_root_files_overlap_anything_and_docs_nothing(self):
        # #655 moved e2e helpers and most of scripts/ out of root (NarrowRoot below); what a package.json runs, the
        # e2e affected-only planner and .github/ stay root.
        for root in ("package.json", "package-lock.json", "tsconfig.base.json", "scripts/lint-raw-hex.mjs",
                     "scripts/tsc-cached.mjs", "scripts/kit-types/check.ts", ".github/workflows/ci.yml",
                     "e2e/affected.mjs", "playwright.config.ts", "vitest.config.ts", "eslint.config.js", "turbo.json"):
            self.assertEqual(self.hits(["packages/next/src/a.ts"], [root]), {"root"}, root)
            self.assertEqual(self.hits([root], ["tools/board.py"]), {"root"}, root)
        for doc in ("docs/architecture.md", "README.md", "LICENSE", ".claude/skills/qa/SKILL.md"):
            self.assertEqual(self.hits(["packages/ui/src/a.ts", "package.json"], [doc]), set(), doc)
            self.assertEqual(self.hits([doc], ["package.json"]), set(), doc)

    def test_tools_and_e2e_specs_overlap_only_themselves(self):
        self.assertEqual(self.hits(["tools/board.py"], ["tools/test_board.py"]), {"tools"})
        self.assertEqual(self.hits(["tools/board.py"], ["packages/protocol/src/a.ts"]), set())
        self.assertEqual(self.hits(["e2e/canvas.spec.ts"], ["e2e/canvas.spec.ts"]), {"e2e/canvas.spec.ts"})
        self.assertEqual(self.hits(["e2e/canvas.spec.ts"], ["e2e/runs.spec.ts"]), set())

    def test_a_lowered_raw_hex_allow_list_does_not_overlap_a_ui_pr(self):
        # #655: lowering the ratchet comes with the source file whose count fell, which carries its own overlap.
        allow = ["scripts/raw-hex.allow.json"]
        self.assertEqual(self.hits(["packages/ui/src/a.ts"], allow), set())
        self.assertEqual(self.hits(allow, ["packages/ui/src/a.ts", "packages/ui/src/b.css"]), set())
        self.assertEqual(self.hits(allow, ["tools/board.py"]), set())
        self.assertEqual(self.hits(allow, allow), {"scripts/raw-hex.allow.json"})
        # A PR that lowers it for a ui file still overlaps a ui PR through packages/ui.
        self.assertEqual(self.hits(allow + ["packages/ui/src/a.ts"], ["packages/ui/src/c.ts"]), {"packages/ui"})
        # The lint that reads it is still root.
        self.assertEqual(self.hits(["packages/ui/src/a.ts"], ["scripts/lint-raw-hex.mjs"]), {"root"})

    def test_e2e_helpers_overlap_only_e2e(self):
        for helper in ("e2e/helpers.ts", "e2e/fixtures/app.ts", "e2e/launcher-helpers.ts", "e2e/tsconfig.json"):
            self.assertEqual(self.hits(["packages/ui/src/App.tsx"], [helper]), set(), helper)
            self.assertEqual(self.hits([helper], ["tools/board.py", "scripts/branch-cleanup.mjs"]), set(), helper)
            self.assertEqual(self.hits([helper], ["e2e/canvas.spec.ts"]), {"e2e/canvas.spec.ts"}, helper)
            self.assertEqual(self.hits(["e2e/canvas.spec.ts"], [helper]), {"e2e/canvas.spec.ts"}, helper)
            self.assertEqual(self.hits([helper], ["e2e/perf-stats.mjs"]), {"e2e"}, helper)
        # The affected-only planner decides which specs check runs for every PR: still root.
        for planner in ("e2e/affected.mjs", "e2e/affected.json", "e2e/projects.mjs"):
            self.assertEqual(self.hits(["packages/ui/src/App.tsx"], [planner]), {"root"}, planner)

    def test_scripts_are_units_of_their_own(self):
        own = ["scripts/branch-cleanup.mjs"]
        self.assertEqual(self.hits(own, ["scripts/branch-cleanup.test.mjs"]), {"scripts/branch-cleanup"})
        self.assertEqual(self.hits(own, ["packages/ui/src/a.ts"]), set())
        self.assertEqual(self.hits(own, ["scripts/canvas-zoom-perf.mjs"]), set())
        self.assertEqual(self.hits(own, ["e2e/helpers.ts", "e2e/canvas.spec.ts"]), set())
        # A script and the helper it imports share a unit; tests of scripts/desktop/ join it.
        self.assertEqual(self.hits(["scripts/edit-timings.mjs"], ["scripts/edit-timings-ledger.mjs"]),
                         {"scripts/edit-timings"})
        self.assertEqual(self.hits(["scripts/desktop/cef-watch.mjs"], ["scripts/desktop-cef-watch.test.mjs"]),
                         {"scripts/desktop"})
        # Fixtures meet every script (any test may read them), and nothing outside scripts/.
        self.assertEqual(self.hits(["scripts/fixtures/render-diff/a.png"], own), {"scripts/branch-cleanup"})
        self.assertEqual(self.hits(["scripts/fixtures/render-diff/a.png"], ["packages/ui/src/a.ts"]), set())
        # The test of a root script is not root itself (the script it tests is) unless it runs over the real tree.
        self.assertEqual(self.hits(["scripts/lockfile-libc.test.mjs"], ["packages/ui/src/a.ts"]), set())

    def test_scripts_a_package_json_runs_stay_root(self):
        roots = board.root_scripts()
        for path in ("scripts/tsc-cached.mjs", "scripts/lint-raw-hex.mjs", "scripts/lockfile-libc.mjs",
                     "scripts/lockfile-pnpm.mjs", "scripts/format-changed.mjs", "scripts/kit-types/tsconfig.json"):
            self.assertIn(path, roots)
            self.assertEqual(self.hits(["packages/ui/src/a.ts"], [path]), {"root"}, path)
            self.assertEqual(self.hits(["e2e/canvas.spec.ts"], [path]), {"root"}, path)
        self.assertNotIn("scripts/branch-cleanup.mjs", roots)
        # Imported by a root config (eslint.config.js), or a test over the real tree ("finds none under product/",
        # "passes on the repo with the checked-in allowlist"): any PR can break them.
        for path in ("scripts/eslint-boundaries.mjs", "scripts/credential-literals.mjs",
                     "scripts/credential-literals.test.mjs", "scripts/lint-raw-hex.test.mjs",
                     "scripts/draft-imports-all.test.mjs"):
            self.assertEqual(self.hits(["packages/ui/src/a.ts"], [path]), {"root"}, path)
        # Everything in a scripts dir one of them lives in is root too (kit-types typechecks the kit).
        self.assertEqual(self.hits(["packages/ui/src/a.ts"], ["scripts/kit-types/check.ts"]), {"root"})

    def test_root_scripts_read_root_and_workspace_package_files(self):
        with tempfile.TemporaryDirectory() as d:
            root = pathlib.Path(d)
            (root / "packages" / "a").mkdir(parents=True)
            (root / "package.json").write_text(json.dumps({"scripts": {
                "lint": "eslint . && node scripts/lint-x.mjs", "typecheck:kit": "tsc -p scripts/kt/tsconfig.json",
                "pack:install": "node scripts/pack/from-tarballs.mjs",  # check never runs it: not root
                "other": "node packages/a/scripts/own.mjs"}}))
            (root / "packages" / "a" / "package.json").write_text(json.dumps({"scripts": {
                "build": "node ../../scripts/tsc-c.mjs -p tsconfig.json && node scripts/local.mjs"}}))
            (root / "eslint.config.js").write_text('import b from "./scripts/bounds.mjs";\n')
            (root / "turbo.json").write_text('{\n  // scripts/not-a-dep.mjs\n  "globalDependencies": '
                                             '["tsconfig.base.json", "scripts/cache.mjs"]\n}\n')
            got = board.root_scripts(root)
        self.assertEqual(got - board.TREE_SCRIPTS, {"scripts/lint-x.mjs", "scripts/kt/tsconfig.json",
                                                    "scripts/tsc-c.mjs", "scripts/bounds.mjs", "scripts/cache.mjs"})
        self.assertEqual(board.unit_of("scripts/kt/check.ts", {}, got), "root")
        self.assertEqual(board.unit_of("scripts/other.mjs", {}, got), "scripts/other")
        self.assertEqual(board.unit_of("scripts/pack/x.mjs", {}, got), "scripts/pack")

    def test_a_script_overlaps_the_e2e_specs_that_import_it(self):
        self.assertIn("e2e/proxy-webpack-hmr.spec.ts", board.script_readers()["scripts/compat"])
        prepare = ["scripts/compat/lib/prepare.mjs"]
        self.assertEqual(self.hits(prepare, ["e2e/proxy-webpack-hmr.spec.ts"]), {"e2e/proxy-webpack-hmr.spec.ts"})
        self.assertEqual(self.hits(["e2e/proxy-webpack-hmr.spec.ts"], prepare), {"e2e/proxy-webpack-hmr.spec.ts"})
        self.assertEqual(self.hits(prepare, ["e2e/canvas.spec.ts", "packages/ui/src/a.ts"]), set())
        self.assertEqual(self.hits(prepare, ["scripts/compat-matrix.test.mjs"]), {"scripts/compat"})
        # Workspaces that read it by a relative path: next's RSC audit test imports scripts/compat/lib/, the CLI's
        # tests read scripts/compat/test/fixtures/.
        self.assertTrue({"packages/next", "packages/cli"} <= board.script_readers()["scripts/compat"])
        self.assertEqual(self.hits(prepare, ["packages/next/src/a.ts"]), {"packages/next"})

    def test_a_workflow_check_does_not_run_goes_with_its_script(self):
        for wf, unit in (("compat-real-world.yml", "scripts/compat"), ("compat.yml", "scripts/compat"),
                         ("branch-cleanup.yml", "scripts/branch-cleanup"), ("cef-watch.yml", "scripts/desktop"),
                         ("desktop.yml", "scripts/desktop")):
            self.assertEqual(board.unit_of(f".github/workflows/{wf}", GRAPH), unit, wf)
        self.assertEqual(board.unit_of(".github/workflows/ci.yml", GRAPH), "root")  # check runs its steps
        self.assertEqual(board.unit_of(".github/dependabot.yml", GRAPH), "root")  # not a workflow: unknown
        # #621 (13:23 and 13:44 UTC): a compat workflow and its scripts vs a main with no root change.
        pr_621 = [".github/workflows/compat-real-world.yml", "scripts/compat-real-world.test.mjs",
                  "scripts/compat/lib/real-world-run.mjs"]
        self.assertEqual(self.hits(pr_621, ["packages/ui/src/a.ts", "e2e/canvas.spec.ts"]), set())

    def test_a_workflow_with_no_script_overlaps_only_what_names_it(self):
        """#655 (20:15 to 21:15 UTC): 9 of 10 budget merges named `root`, from main commits whose only root file was
        merge-check.yml, main-e2e.yml or warm-main.yml (#774, #777, #782, #784, #796, #797, #801, #803, #804)."""
        wf = ".github/workflows/"
        for name in ("merge-check.yml", "main-e2e.yml", "warm-main.yml", "release.yml", "gate11.yml"):
            self.assertEqual(board.unit_of(wf + name, GRAPH), wf + name, name)
        readers = board.workflow_readers()
        self.assertIn("tools", readers[wf + "merge-check.yml"])  # the ci.yml/merge-check.yml step parity test
        self.assertNotIn("root", readers[wf + "merge-check.yml"])  # e2e/affected.mjs names it only in comments
        self.assertTrue({"tools", "e2e"} <= readers[wf + "main-e2e.yml"])  # flake_ledger, affected.test.mjs
        self.assertIn("apps/desktop", readers[wf + "release.yml"])  # apps/desktop/test/release.test.ts
        self.assertIn("scripts/gate11", readers[wf + "gate11.yml"])  # scripts/gate11/workflow.test.mjs
        ui = ["packages/ui/src/a.ts", "e2e/canvas.spec.ts"]
        for main in ([wf + "merge-check.yml"], [wf + "main-e2e.yml"], [wf + "warm-main.yml"], [wf + "gate11.yml"]):
            self.assertEqual(self.hits(ui, main), set(), main)
            self.assertEqual(self.hits(main, ui), set(), main)
        self.assertEqual(self.hits(["tools/board.py"], [wf + "merge-check.yml"]), {"tools"})
        self.assertEqual(self.hits([wf + "main-e2e.yml"], ["e2e/helpers.ts"]), {"e2e"})
        self.assertEqual(self.hits(["apps/desktop/src/a.ts"], [wf + "release.yml"]), {"apps/desktop"})
        self.assertEqual(self.hits([wf + "warm-main.yml"], [wf + "warm-main.yml"]), {wf + "warm-main.yml"})
        # d2241ed (#782): main-e2e.yml with tools/ files still meets a tools PR, and still misses a packages/ui one.
        d2241ed = [wf + "main-e2e.yml", "tools/flake_ledger.py", "tools/board.py"]
        self.assertEqual(self.hits(["packages/ui/src/a.ts"], d2241ed), set())
        self.assertEqual(self.hits(["tools/test_board.py"], d2241ed), {"tools"})
        self.assertEqual(self.hits(["packages/ui/src/a.ts"], [wf + "ci.yml"]), {"root"})

    def test_workflow_readers_skip_comments_and_a_root_reader_makes_it_root(self):
        with tempfile.TemporaryDirectory() as d:
            root = pathlib.Path(d)
            (root / ".github" / "workflows").mkdir(parents=True)
            for n in ("only-comment.yml", "read.yml", "nobody.yml", "planned.yml"):
                (root / ".github" / "workflows" / n).write_text("on: push\n")
            (root / "e2e").mkdir()
            (root / "e2e" / "affected.mjs").write_text("// see only-comment.yml\n/* read.yml too */\nconst w = 'planned.yml';\n")
            (root / "e2e" / "h.test.mjs").write_text('const p = ".github/workflows/read.yml"; // https://x\n')
            (root / "tools").mkdir()
            (root / "tools" / "t.py").write_text('# only-comment.yml\nopen("read.yml")\n')
            got = board.workflow_readers(root)
        # A root file (the e2e planner) naming one makes it root in unit_of.
        self.assertEqual(got, {".github/workflows/read.yml": {"e2e", "tools"}, ".github/workflows/planned.yml": {"root"}})
        self.assertEqual(board._uncomment('x = "a//b.yml" // c.yml', False), 'x = "a//b.yml" ')

    def test_a_workspace_the_graph_does_not_know_is_its_own_unit(self):
        self.assertEqual(self.hits(["packages/daemon/src/a.ts"], ["packages/daemon/package.json"]), {"packages/daemon"})
        self.assertEqual(self.hits(["packages/daemon/src/a.ts"], ["packages/kit/src/a.ts"]), set())

    def test_renames_count_both_paths(self):
        files = [{"filename": "packages/core/src/x.ts", "previous_filename": "packages/protocol/src/x.ts"}]
        self.assertEqual(board.changed_paths(files), ["packages/core/src/x.ts", "packages/protocol/src/x.ts"])

    def test_the_graph_comes_from_the_workspace_package_files(self):
        g = board.workspace_graph()
        self.assertIn("packages/core", g["packages/protocol"])  # core imports protocol, directly
        self.assertIn("packages/cli", g["packages/protocol"])   # cli through core, transitively
        self.assertEqual(g["packages/cli"], set())


def main_e2e_run(conclusion, sha):
    return {"id": 1, "head_sha": sha, "status": "completed", "conclusion": conclusion,
            "html_url": f"https://example.test/main-e2e/{sha}"}


def stamp(minutes_ago=0):
    return (board.now() - board.dt.timedelta(minutes=minutes_ago)).isoformat()


class FakeRepo:
    """A PR (#40, ticket #128) and main, kept across pr-merge calls: the PR's head and check runs, main's tip, the
    merge-check runs dispatched so far, PR comments. update-branch is never called: any call to it fails the test."""

    def __init__(self, test, pr_files, main_files, behind=1, compare_files=None, dispatch_error=None, variable=None,
                 runs_show_up=True):
        self.test, self.pr_files, self.dispatch_error, self.variable = test, pr_files, dispatch_error, variable
        self.runs_show_up = runs_show_up
        self.head, self.main = "abc123", "main01"
        self.runs = {"abc123": all_green_runs()}
        self.compare = {"abc123": (behind, compare_files if compare_files is not None
                                   else [{"filename": f} for f in main_files])}
        self.main_e2e = [main_e2e_run("success", "main99")]
        self.checks = []  # merge-check runs, oldest first
        self.pr_comments, self.notes, self.calls, self.merged, self.dispatches, self.sleeps = [], [], [], [], [], []
        self.events, self.reruns, self.rerun_error = [], [], None  # ticket #128's events; reruns of failed jobs (#675)
        self.locks, self.lock_ids, self.lock_log = [], 1000, []  # #655: every dispatch holds the status issue's lock

    def gh(self, method, path, body=None, ok404=False):
        self.calls.append((method, path))
        if method == "GET" and "issues?state=open&per_page=100&labels=company-status" in path:
            return [{"number": 1, "labels": [{"name": "company-status"}]}]
        if method == "POST" and path.endswith("/issues/1/comments"):
            self.lock_ids += 1
            c = {"id": self.lock_ids, "body": body["body"], "created_at": stamp()}
            self.locks.append(c)
            self.lock_log.append(("take", c["id"]))
            return c
        if method == "GET" and re.search(r"/issues/1/comments\?per_page=100&since=", path):
            return list(self.locks)
        m = re.search(r"/issues/comments/(\d+)$", path)
        if method == "DELETE" and m:
            self.locks = [c for c in self.locks if c["id"] != int(m.group(1))]
            self.lock_log.append(("release", int(m.group(1))))
            return None
        if method == "GET" and path.endswith("/pulls/40"):
            return {**fake_pr(), "head": {"sha": self.head, "ref": "agent/40-x"}}
        if method == "GET" and "/rules/branches/" in path:
            return []
        if method == "GET" and path.endswith("/actions/variables/INSPA_MERGE_OVERLAP"):
            if isinstance(self.variable, Exception):
                raise self.variable
            return {"name": "INSPA_MERGE_OVERLAP", "value": self.variable} if self.variable else None
        if method == "GET" and "/actions/workflows/main-e2e.yml/runs?branch=main&status=completed" in path:
            if isinstance(self.main_e2e, Exception):
                raise self.main_e2e
            return {"workflow_runs": self.main_e2e}
        if method == "GET" and path.endswith("/commits/main"):
            return {"sha": self.main}
        if method == "GET" and path.endswith("/pulls?state=open&per_page=100"):
            return [{**fake_pr(), "head": {"sha": self.head, "ref": "agent/40-x"}}]  # only this PR: no batch-mates
        m = re.search(r"/commits/(\w+)/check-runs", path)
        if method == "GET" and m:
            return {"check_runs": self.runs[m.group(1)]}
        m = re.search(r"/compare/(\w+)\.\.\.main", path)
        if method == "GET" and m:
            behind, files = self.compare.get(m.group(1), (0, []))
            return {"ahead_by": behind, "files": files}
        if method == "GET" and "/pulls/40/files?" in path:
            return [{"filename": f} for f in self.pr_files] if path.endswith("page=1") else []
        if method == "POST" and path.endswith("/actions/workflows/merge-check.yml/dispatches"):
            if self.dispatch_error:
                raise RuntimeError(self.dispatch_error)
            self.test.assertEqual(body["ref"], "main")
            self.dispatches.append(dict(body["inputs"]))
            self.lock_log.append(("dispatch", tuple(c["id"] for c in self.locks)))
            if self.runs_show_up:
                i = body["inputs"]
                self.checks.append({"id": 500 + len(self.checks), "name": "merge-check", "status": "queued",
                                    "conclusion": None, "html_url": f"https://example.test/run/{500 + len(self.checks)}",
                                    "head_branch": body["ref"],
                                    "display_title": board.check_title(int(i["pr"]), i["head"], i["base"])})
            return None
        if method == "GET" and "/actions/workflows/merge-check.yml/runs?event=workflow_dispatch" in path:
            return {"workflow_runs": list(reversed(self.checks))}  # newest first, as GitHub lists them
        if method == "PUT" and path.endswith("/pulls/40/merge"):
            self.merged.append(body)
            return {"merged": True}
        m = re.search(r"actions/runs/(\d+)/rerun-failed-jobs$", path)
        if method == "POST" and m:
            if self.rerun_error:
                raise RuntimeError(self.rerun_error)
            self.reruns.append(int(m.group(1)))
            return None
        if method == "GET" and "/issues/128/events?" in path:
            return list(self.events)
        m = re.search(r"actions/runs/(\d+)/jobs", path)
        if method == "GET" and m:
            return {"jobs": [{"id": 70, "name": "merge-check", "conclusion": "failure"}]}
        if method == "DELETE" or (method == "POST" and path.endswith("/labels")):
            return None
        if method == "GET" and path.endswith("/issues/40/comments?per_page=100"):
            return [{"body": b, "created_at": at} for b, at in self.pr_comments]
        if method == "GET" and "/timeline?" in path:  # #1777: a send-back reads the PR's queue events
            return []
        raise AssertionError(f"unexpected gh {method} {path}")

    def comment(self, n, text):
        self.notes.append((n, text))
        if "<!-- merge-check head=" in text:
            self.lock_log.append(("marker", n, tuple(c["id"] for c in self.locks)))
        if n == 40:
            self.pr_comments.append((text, stamp()))

    def finish(self, conclusion, status="completed"):
        """The newest merge-check run ends (or moves on) as given."""
        self.checks[-1].update(status=status, conclusion=conclusion if status == "completed" else None)

    def rerun_ends(self, conclusion):
        """The rerun pr-merge started on the newest merge-check run ends as given (its second attempt)."""
        self.test.assertEqual(self.reruns[-1], self.checks[-1]["id"])
        self.checks[-1].update(status="completed", conclusion=conclusion, run_attempt=2)

    def fail_twice(self):
        """The newest merge-check run fails, pr-merge reruns it once (no send-back), and the rerun fails too."""
        self.finish("failure")
        out = self.pr_merge()
        self.test.assertIn("rerunning its failed jobs once", out)
        self.test.assertNotIn("SENT_BACK", out)
        self.rerun_ends("failure")

    def sleep(self, seconds, _real=time.sleep):
        """Keeps board.py's own waits. `subprocess` sleeps through the same function while a slow git call ends."""
        if sys._getframe(1).f_globals.get("__name__") == "subprocess":
            return _real(seconds)
        self.sleeps.append(seconds)

    def pr_merge(self, env=None):
        """One pr-merge call; its output. Notes, calls, merges and sleeps accumulate on the repo."""
        log = "src/edit/run-events.ts(3,10): error TS2305: Module has no exported member 'RunRecordSchema'."
        out = io.StringIO()
        environ = {k: v for k, v in os.environ.items() if k != board.OVERLAP_SWITCH}
        environ.update({"INSPA_REPO": "o/r", **(env or {})})
        with mock.patch.dict(os.environ, environ, clear=True), mock.patch.object(board, "gh", self.gh), \
                mock.patch.object(board, "workspace_graph", lambda root=None: GRAPH), \
                mock.patch.object(board, "job_log", lambda job_id: f"noise\n{log}\n"), \
                mock.patch.object(board, "comment", self.comment), \
                mock.patch.object(board.time, "sleep", self.sleep), contextlib.redirect_stdout(out):
            board.cmd_pr_merge(argparse.Namespace(number=40, minutes=30))
        return out.getvalue()


class PrMergeOverlap(unittest.TestCase):
    """#402: pr-merge runs one `check` job (merge-check.yml) on main plus a PR that is behind main and overlaps it,
    returns at once, and a later pr-merge merges the PR's same head only when that run is green."""

    def repo(self, pr_files=PR_340, main_files=PR_350, **kw):
        return FakeRepo(self, pr_files, main_files, **kw)

    def dispatched(self, r, base="main01", count=1):
        out = r.pr_merge()
        self.assertEqual(len(r.dispatches), count)
        self.assertEqual(r.dispatches[-1], {"pr": "40", "head": "abc123", "base": base})
        self.assertEqual(r.merged, [])
        self.assertIn(f"PENDING: check runs on main {base[:7]} plus abc123 (merge-check.yml)", out)
        self.assertIn(f"<!-- merge-check head=abc123 base={base} -->", r.pr_comments[-1][0])
        self.assertEqual(r.sleeps, [])  # returned at once: no wait for the run
        self.assertFalse(any("update-branch" in p for _, p in r.calls))  # never a push to the PR, so no 7-job re-run
        return out

    def test_replaying_350_then_340_checks_the_second_on_main_and_does_not_merge_it_on_red(self):
        r = self.repo()
        out = self.dispatched(r)
        self.assertIn("main moved 1 commit since this PR's base, overlapping it in packages/core, packages/protocol", out)
        r.fail_twice()
        out = r.pr_merge()
        self.assertEqual(r.merged, [])
        self.assertEqual(r.sleeps, [])
        self.assertIn("SENT_BACK: check on main plus this PR failed (failure)", out)
        self.assertFalse(out.startswith("RED"))  # the orchestrator sends back on RED; this one already is
        sent_back = [t for n, t in r.notes if n == 40 and "<!-- sent-back -->" in t]
        self.assertEqual(len(sent_back), 1)
        self.assertIn("merged `abc123` onto main `main01`", sent_back[0])
        self.assertIn("https://example.test/run/500", sent_back[0])
        self.assertIn("--- job merge-check: failure", sent_back[0])
        self.assertIn("error TS2305", sent_back[0])
        self.assertTrue(any(n == 128 and "sent back" in t for n, t in r.notes))  # the ticket goes back to todo
        self.assertEqual(len(r.dispatches), 1)

    def test_a_red_check_is_rerun_once_and_a_green_rerun_merges_and_notes_the_flake(self):
        r = self.repo()
        self.dispatched(r)
        r.finish("failure")
        out = r.pr_merge()
        self.assertIn("rerunning its failed jobs once", out)
        self.assertEqual(r.reruns, [500])
        self.assertFalse(any("<!-- sent-back -->" in t for _, t in r.notes))
        self.assertIn("<!-- merge-check-rerun run=500 attempt=1 head=abc123 base=main01 -->", r.pr_comments[-1][0])
        self.assertIn("error TS2305", r.pr_comments[-1][0])  # what failed, for the flake note
        # GitHub still shows the old red attempt for a moment after the POST: wait, never a send-back.
        out = r.pr_merge()
        self.assertIn("has not started yet", out)
        self.assertEqual((r.reruns, r.merged), ([500], []))
        r.rerun_ends("success")
        out = r.pr_merge()
        self.assertIn("MERGED #40", out)
        self.assertEqual(len(r.dispatches), 1)  # the rerun is not a dispatch: it uses none of MAX_CHECKS
        self.assertEqual(sum(len(board.CHECK_MARK.findall(b)) for b, _ in r.pr_comments), 1)  # used stays at one
        flake = [t for n, t in r.notes if n == board.FLAKE_TICKET]
        self.assertEqual(len(flake), 1)
        self.assertIn("https://example.test/run/500/attempts/1", flake[0])
        self.assertIn("error TS2305", flake[0])
        self.assertFalse(any("<!-- sent-back -->" in t for _, t in r.notes))

    def test_red_twice_is_sent_back_once_with_both_runs(self):
        r = self.repo()
        self.dispatched(r)
        r.fail_twice()
        out = r.pr_merge()
        self.assertIn("SENT_BACK", out)
        sent_back = [t for n, t in r.notes if n == 40 and "<!-- sent-back -->" in t]
        self.assertEqual(len(sent_back), 1)
        self.assertIn("first run https://example.test/run/500/attempts/1", sent_back[0])
        self.assertIn("rerun https://example.test/run/500", sent_back[0])
        self.assertEqual(r.reruns, [500])
        self.assertEqual([t for n, t in r.notes if n == board.FLAKE_TICKET], [])

    def test_a_refused_rerun_sends_back_as_before(self):
        r = self.repo()
        self.dispatched(r)
        r.finish("failure")
        r.rerun_error = "HTTP 403"
        out = r.pr_merge()
        self.assertIn("RERUN_FAILED", out)
        self.assertIn("SENT_BACK", out)
        sent_back = [t for n, t in r.notes if n == 40 and "<!-- sent-back -->" in t]
        self.assertEqual(len(sent_back), 1)
        self.assertIn("the automatic rerun was refused: HTTP 403", sent_back[0])
        self.assertNotIn("twice", sent_back[0])

    def test_green_check_merges_the_same_head_and_says_so(self):
        r = self.repo([p for p in PR_340 if "lock" not in p], behind=2)
        out = self.dispatched(r)
        self.assertIn("main moved 2 commits since this PR's base", out)
        r.finish("success")
        out = r.pr_merge()
        self.assertIn("path: direct merge on main (checked on main plus this PR)", out)
        self.assertEqual(r.merged, [{"merge_method": "squash", "sha": "abc123"}])
        self.assertEqual(len(r.dispatches), 1)
        self.assertIn("MERGED #40", out)
        path = [t for n, t in r.notes if n == 40 and "<!-- merge-path -->" in t]
        self.assertIn("Checked on main plus this PR", path[0])
        self.assertIn("`main01`", path[0])
        self.assertIn("https://example.test/run/500", path[0])
        self.assertEqual(r.notes[-1], (128, "PR #40 merged."))

    def test_main_moved_elsewhere_during_the_run_still_merges_and_compares_from_the_checked_main(self):
        r = self.repo()
        self.dispatched(r)
        r.main = "main02"
        r.compare["main01"] = (4, [{"filename": "packages/kit/src/a.css"}])
        r.finish("success")
        out = r.pr_merge()
        self.assertIn("(checked on main plus this PR)", out)
        self.assertEqual(r.merged, [{"merge_method": "squash", "sha": "abc123"}])
        self.assertIn(("GET", "repos/o/r/compare/main01...main"), r.calls)

    def test_a_queued_running_or_not_yet_listed_run_returns_at_once(self):
        for status in ("not listed", "queued", "in_progress"):
            r = self.repo(runs_show_up=status != "not listed")
            self.dispatched(r)
            if status != "not listed":
                r.finish(None, status=status)
            notes = len(r.notes)
            for _ in range(3):
                out = r.pr_merge()
                self.assertIn("PENDING: check on main main01 plus abc123", out, status)
            self.assertEqual((r.merged, r.sleeps, len(r.dispatches), len(r.notes)), ([], [], 1, notes), status)

    def test_a_run_that_never_shows_up_is_dispatched_again(self):
        r = self.repo(runs_show_up=False)
        self.dispatched(r)
        r.pr_comments[-1] = (r.pr_comments[-1][0], stamp(board.LOST_MINUTES + 5))
        out = r.pr_merge()
        self.assertIn("never showed up", out)
        self.assertEqual(len(r.dispatches), 2)
        self.assertEqual(r.merged, [])

    def test_a_cancelled_run_is_dispatched_again_not_sent_back(self):
        r = self.repo()
        self.dispatched(r)
        r.finish("cancelled")
        out = r.pr_merge()
        self.assertIn("was cancelled", out)
        self.assertEqual(len(r.dispatches), 2)
        self.assertFalse(any("<!-- sent-back -->" in t for _, t in r.notes))
        r.finish("success")
        r.pr_merge()
        self.assertEqual(r.merged, [{"merge_method": "squash", "sha": "abc123"}])

    def test_with_one_check_per_head_a_green_pr_main_outran_merges_without_a_recheck_and_says_so(self):
        self.assertEqual(board.MAX_CHECKS, 1)  # #1135: rechecks caught no real break in 81 runs
        r = self.repo()
        self.dispatched(r)
        r.finish("success")
        r.main = "main02"  # another PR, checked on main01 too, merged first and overlaps this one
        r.compare["main01"] = (1, [{"filename": "packages/core/src/agent/leases.ts"}])
        out = r.pr_merge()
        self.assertEqual(len(r.dispatches), 1)  # no second run on main02
        self.assertEqual(r.merged, [{"merge_method": "squash", "sha": "abc123"}])
        self.assertIn("path: direct merge on main (check budget used, merged without another run)", out)
        path = [t for n, t in r.notes if n == 40 and "<!-- merge-path -->" in t][0]
        self.assertIn("1 time already (at most 1 per head)", path)
        self.assertIn("main moved 1 commit since the main that check ran on, overlapping it in packages/core", path)
        self.assertIn("not checked with it", path)

    def test_with_one_check_per_head_a_push_still_gets_its_own_first_check(self):
        r = self.repo()
        self.dispatched(r)
        r.finish("success")
        r.head = "fff999"  # #516: a new head is not what the first run checked, so it is checked itself
        r.runs["fff999"] = all_green_runs()
        r.compare["fff999"] = r.compare["abc123"]
        out = r.pr_merge()
        self.assertEqual(r.merged, [])
        self.assertEqual(r.dispatches[-1], {"pr": "40", "head": "fff999", "base": "main01"})
        self.assertIn("PENDING: check runs on main main01 plus fff999", out)

    @mock.patch.object(board, "MAX_CHECKS", 2)  # the recheck path, used when the cap is above one
    def test_overlap_again_after_a_green_run_runs_check_once_more_then_merges_on_the_budget(self):
        r = self.repo()
        self.dispatched(r)
        r.main = "main02"
        r.compare["main01"] = (3, [{"filename": "packages/protocol/src/run.ts"}])
        r.finish("success")
        out = r.pr_merge()  # #516: a recheck is one job, so main plus this PR runs once more on the new main
        self.assertEqual(r.merged, [])
        self.assertEqual(r.dispatches[-1], {"pr": "40", "head": "abc123", "base": "main02"})
        self.assertIn("main moved 3 commits since the main that check ran on", out)
        r.main = "main03"
        r.compare["main02"] = (2, [{"filename": "packages/protocol/src/run.ts"}])
        r.finish("success")
        out = r.pr_merge()
        self.assertEqual(len(r.dispatches), board.MAX_CHECKS)  # no third run
        self.assertEqual(r.merged, [{"merge_method": "squash", "sha": "abc123"}])
        self.assertIn("check budget used", out)
        path = [t for n, t in r.notes if n == 40 and "<!-- merge-path -->" in t][0]
        self.assertIn("main moved 2 commits since the main that check ran on", path)
        self.assertIn("2 times already (at most 2 per head)", path)
        self.assertIn("not checked with it", path)

    @mock.patch.object(board, "MAX_CHECKS", 2)  # the recheck path, used when the cap is above one
    def test_two_prs_green_on_the_same_main_the_second_runs_again_after_the_first_lands(self):
        r = self.repo()
        self.dispatched(r)
        r.finish("success")
        r.main = "main02"  # another PR, checked on main01 too, merged first and overlaps this one
        r.compare["main01"] = (1, [{"filename": "packages/core/src/agent/leases.ts"}])
        out = r.pr_merge()
        self.assertEqual(r.merged, [])
        self.assertIn("PENDING: check runs on main main02 plus abc123", out)

    def test_a_push_while_a_run_is_pending_is_checked_itself_not_merged_on_the_old_head_budget(self):
        r = self.repo()
        r.pr_comments += [(f"<!-- merge-check head=abc123 base=main0{k} -->\nRunning...", stamp(30 - k))
                          for k in range(board.MAX_CHECKS)]  # the old head used its whole budget; its run is pending
        r.head = "fff999"
        r.runs["fff999"] = all_green_runs()
        r.compare["fff999"] = r.compare["abc123"]  # the same overlapping compare
        out = r.pr_merge()
        self.assertEqual(r.merged, [])
        self.assertNotIn("budget used", out)
        self.assertEqual(r.dispatches, [{"pr": "40", "head": "fff999", "base": "main01"}])
        self.assertIn("PENDING: check runs on main main01 plus fff999", out)
        r.finish("success")
        out = r.pr_merge()
        self.assertIn("(checked on main plus this PR)", out)
        self.assertEqual(r.merged, [{"merge_method": "squash", "sha": "fff999"}])

    def test_a_run_of_the_same_name_on_another_branch_is_not_the_check(self):
        r = self.repo()
        self.dispatched(r)
        r.finish("success")
        r.checks[-1]["head_branch"] = "agent/40-x"  # dispatched on a branch, not main: not what pr-merge asked for
        out = r.pr_merge()
        self.assertEqual(r.merged, [])
        self.assertIn("PENDING: check on main main01 plus abc123 has not started yet", out)

    def test_a_new_push_after_the_run_is_judged_afresh(self):
        r = self.repo()
        self.dispatched(r)
        r.finish("success")
        r.head = "fff999"  # pushed after the run: that run says nothing about this head
        r.runs["fff999"] = all_green_runs()
        r.compare["fff999"] = (0, [])
        out = r.pr_merge()
        self.assertIn("(merged as is)", out)
        self.assertEqual(r.merged, [{"merge_method": "squash", "sha": "fff999"}])

    def test_a_send_back_resets_the_budget(self):
        r = self.repo()
        r.pr_comments += [("<!-- merge-check head=old111 base=main00 -->\nRunning...", stamp(90)),
                          ("<!-- sent-back -->\nSent back", stamp(80))]
        self.dispatched(r)

    def test_main_red_is_not_sent_back_and_runs_again_once_main_is_green(self):
        r = self.repo()
        self.dispatched(r)
        r.finish("failure")
        # main's newest runs were cancelled by newer pushes (its head is still running); the last finished one failed.
        r.main_e2e = [main_e2e_run("cancelled", "main99"), main_e2e_run("failure", "main88")]
        for _ in range(2):
            out = r.pr_merge()
            self.assertIn("MAIN_RED: main is red (main-e2e on `main88` (failure", out)
            self.assertIn("#40 (merge-check.yml failure) is not sent back", out)
        self.assertFalse(any("<!-- sent-back -->" in t for _, t in r.notes))
        self.assertEqual(sum("<!-- merge-main-red head=abc123 base=main01 -->" in t for t, _ in r.pr_comments), 1)
        self.assertEqual(r.merged, [])
        r.main, r.main_e2e = "main02", [main_e2e_run("success", "main99"), main_e2e_run("failure", "main88")]
        out = r.pr_merge()
        self.assertEqual(len(r.dispatches), 2)  # ran again on the new main; that one does not use up the budget
        self.assertIn("PENDING: check runs on main main02 plus abc123", out)
        r.finish("success")
        r.pr_merge()
        self.assertEqual(r.merged, [{"merge_method": "squash", "sha": "abc123"}])

    def test_after_main_red_a_red_of_the_pr_own_is_sent_back(self):
        r = self.repo()
        self.dispatched(r)
        r.finish("failure")
        r.main_e2e = [main_e2e_run("failure", "main88")]
        self.assertIn("MAIN_RED", r.pr_merge())
        r.main, r.main_e2e = "main02", [main_e2e_run("success", "main99")]
        r.pr_merge()
        r.fail_twice()
        out = r.pr_merge()
        self.assertIn("SENT_BACK", out)
        self.assertEqual(r.merged, [])

    def test_red_while_main_is_green_or_unreadable_is_sent_back(self):
        for main_e2e in ([main_e2e_run("success", "main99"), main_e2e_run("failure", "main88")], [],
                         RuntimeError("gh: Not Found (HTTP 404)")):
            r = self.repo()
            self.dispatched(r)
            r.fail_twice()
            r.main_e2e = main_e2e
            out = r.pr_merge()
            self.assertIn("SENT_BACK", out, main_e2e)
            self.assertEqual(r.merged, [])

    def test_the_pr_own_red_checks_still_gate_everything(self):
        r = self.repo()
        r.runs["abc123"] = with_run(all_green_runs(), "check", "completed", "failure")
        out = r.pr_merge()
        self.assertTrue(out.startswith("RED"))
        self.assertEqual((r.merged, r.dispatches), ([], []))

    def test_main_moved_elsewhere_merges_as_is_without_a_run(self):
        r = self.repo(["packages/kit/src/button.css"], ["packages/next/src/index.ts"], behind=5)
        out = r.pr_merge()
        self.assertEqual(r.dispatches, [])
        self.assertEqual(r.merged, [{"merge_method": "squash", "sha": "abc123"}])
        self.assertIn("path: direct merge on main (merged as is)", out)
        self.assertIn("Merged as is", r.notes[0][1])

    def test_main_not_moved_never_lists_the_pr_files(self):
        r = self.repo(behind=0)
        r.pr_merge()
        self.assertEqual(r.merged, [{"merge_method": "squash", "sha": "abc123"}])
        self.assertFalse(any("/pulls/40/files" in p for _, p in r.calls))

    def test_a_cut_compare_list_counts_as_overlap(self):
        files = [{"filename": f"docs/n{k}.md"} for k in range(board.COMPARE_FILE_CAP)]
        self.dispatched(self.repo(["packages/kit/a.css"], [], compare_files=files))

    def test_a_failed_dispatch_stops_without_sending_back_or_merging(self):
        for err in ("gh: Resource not accessible by integration (HTTP 403)", "gh: Not Found (HTTP 404)",
                    "gh: Server Error (HTTP 502)", "gh: Unexpected inputs provided (HTTP 422)"):
            r = self.repo(dispatch_error=err)
            out = r.pr_merge()
            self.assertIn("DISPATCH_FAILED", out, err)
            self.assertEqual((r.merged, r.notes), ([], []), err)
            self.assertEqual(r.locks, [], err)  # the lock is taken back

    def test_a_dispatch_with_no_mates_holds_the_lock_until_its_marker_is_posted(self):
        r = self.repo()
        out = self.dispatched(r)
        self.assertEqual(r.lock_log, [("take", 1001), ("dispatch", (1001,)), ("marker", 40, (1001,)),
                                      ("release", 1001)])
        self.assertEqual(r.locks, [])
        self.assertNotIn("runs alone", out)  # nothing to batch: it was never going to be a batch

    def test_a_dispatch_with_no_mates_behind_a_live_lock_waits_then_still_dispatches(self):
        r = self.repo()
        r.locks.append({"id": 900, "body": "<!-- dispatch-lock base=main agent=other -->", "created_at": stamp()})
        out = r.pr_merge()
        self.assertIn("DISPATCH_LOCK_BUSY", out)
        self.assertNotIn("runs alone", out)
        self.assertEqual(r.dispatches, [{"pr": "40", "head": "abc123", "base": "main01"}])
        self.assertEqual([c["id"] for c in r.locks], [900])
        self.assertTrue(r.sleeps)

    def test_a_dispatch_with_no_status_issue_still_dispatches(self):
        r = self.repo()
        real = r.gh

        def no_status(method, path, body=None, ok404=False):
            if "labels=company-status" in path:
                return []
            return real(method, path, body, ok404)

        r.gh = no_status
        out = r.pr_merge()
        self.assertIn("DISPATCH_LOCK_UNAVAILABLE", out)
        self.assertEqual(r.dispatches, [{"pr": "40", "head": "abc123", "base": "main01"}])

    def test_a_parallel_pr_merge_of_the_same_pr_that_dispatched_first_is_not_doubled(self):
        r = self.repo(runs_show_up=False)
        take = board.take_dispatch_lock

        def after_other(base):  # another pr-merge of #40 dispatched on main01 and posted its marker before us
            r.pr_comments.append(("<!-- merge-check head=abc123 base=main01 -->\nRunning...", stamp()))
            return take(base)

        with mock.patch.object(board, "take_dispatch_lock", after_other):
            out = r.pr_merge()
        self.assertIn("PENDING: #40 is in a merge-check another pr-merge dispatched on main main01 meanwhile", out)
        self.assertEqual(r.dispatches, [])
        self.assertEqual(r.locks, [])

    def test_the_kill_switch_merges_as_is_without_comparing(self):
        for env, variable in (({"INSPA_MERGE_OVERLAP": "off"}, None), ({}, "off"), ({}, "FALSE")):
            r = self.repo(variable=variable)
            out = r.pr_merge(env)
            self.assertFalse(any("/compare/" in p or "/comments" in p for _, p in r.calls), (env, variable))
            self.assertEqual(r.merged, [{"merge_method": "squash", "sha": "abc123"}])
            self.assertIn("the overlap check (#402) is off", r.notes[0][1])
            self.assertIn("path: direct merge on main (merged as is)", out)

    def test_the_switch_stays_on_when_unset_unreadable_or_overridden(self):
        for env, variable in (({}, None), ({}, RuntimeError("gh: Resource not accessible (HTTP 403)")),
                              ({"INSPA_MERGE_OVERLAP": "on"}, "off")):
            r = self.repo(variable=variable)
            r.pr_merge(env)
            self.assertEqual(len(r.dispatches), 1, (env, variable))


class LocalConflictTest(unittest.TestCase):
    """#2010: a conflict is found by `git merge-tree` in pr-merge's own checkout (a git fetch, no runner, no REST
    call), never by a merge-check run. A clean merge-tree never turns a dispatch into a merge: it says nothing about the
    tests, so a PR that overlaps main's new commits is still checked."""

    def git(self, d, *args):
        import subprocess
        env = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@localhost", "GIT_COMMITTER_NAME": "t",
               "GIT_COMMITTER_EMAIL": "t@localhost", "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
        r = subprocess.run(["git", "-C", d, *args], capture_output=True, text=True, env=env)
        self.assertEqual(r.returncode, 0, r.stderr)
        return r.stdout.strip()

    def commit(self, d, files, msg):
        for name, text in files.items():
            pathlib.Path(d, name).write_text(text)
        self.git(d, "add", "-A")
        self.git(d, "commit", "-q", "-m", msg)
        return self.git(d, "rev-parse", "HEAD")

    def origin(self, tmp):
        """A bare origin `o/r` with main (main00 then main01, which edits a.txt) and three PR heads on main00: #40
        edits a.txt's line too (conflicts with main01), #41 adds b.txt, #42 adds another b.txt (clean alone,
        conflicts after #41). pr-merge's checkout is a clone of it."""
        bare, work, here = f"{tmp}/o/r.git", f"{tmp}/work", f"{tmp}/here"
        os.makedirs(bare)
        self.git(bare, "init", "-q", "--bare", "-b", "main")
        self.git(tmp, "clone", "-q", bare, work)
        self.git(work, "checkout", "-q", "-b", "main")
        main00 = self.commit(work, {"a.txt": "one\ntwo\n"}, "main00")
        heads = {}
        for n, files in ((40, {"a.txt": "one\nPR\n"}), (41, {"b.txt": "41\n"}), (42, {"b.txt": "42\n"})):
            self.git(work, "checkout", "-q", main00)
            heads[n] = self.commit(work, files, f"pr {n}")
            self.git(work, "push", "-q", "origin", f"HEAD:refs/pull/{n}/head")
        self.git(work, "checkout", "-q", "main")
        tip = self.commit(work, {"a.txt": "one\nmain\n"}, "main01")
        self.git(work, "push", "-q", "origin", "main")
        self.git(tmp, "clone", "-q", bare, here)
        return here, tip, heads

    def test_merge_tree_finds_a_conflict_with_main_and_one_with_an_earlier_batch_member(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}):
            here, tip, h = self.origin(tmp)
            with mock.patch.object(board, "ROOT", pathlib.Path(here)):
                got = board.merge_conflicts("main", tip, [(40, h[40]), (41, h[41]), (42, h[42])])
                self.assertEqual(got, ({40}, {42}))
                self.assertEqual(board.merge_conflicts("main", tip, [(42, h[42])]), (set(), set()))
                self.assertEqual(board.merge_conflicts("main", tip, [(41, h[41]), (42, h[42])]), (set(), {42}))

    def test_unknown_when_the_checkout_is_another_repo_or_a_head_is_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            here, tip, h = self.origin(tmp)
            with mock.patch.object(board, "ROOT", pathlib.Path(here)):
                with mock.patch.dict(os.environ, {"INSPA_REPO": "other/repo"}):
                    self.assertIsNone(board.merge_conflicts("main", tip, [(40, h[40])]))
                with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}):
                    self.assertIsNone(board.merge_conflicts("main", tip, [(43, "f" * 40)]))  # no refs/pull/43

    def run_pr_merge(self, verdict):
        r = FakeRepo(self, PR_340, PR_350)
        with mock.patch.object(board, "merge_conflicts", lambda base, tip, heads: verdict):
            return r, r.pr_merge()

    def test_a_pr_that_conflicts_with_main_is_sent_back_without_a_run(self):
        r, out = self.run_pr_merge(({40}, set()))
        self.assertEqual((r.dispatches, r.merged), ([], []))
        self.assertIn("CONFLICT: #40's head abc123 conflicts with main main01 (a local merge test, no merge-check.yml", out)
        sent_back = [t for n, t in r.notes if n == 40 and "<!-- sent-back -->" in t]
        self.assertEqual(len(sent_back), 1)
        self.assertIn(board.CONFLICT, sent_back[0])
        self.assertFalse(any("<!-- merge-check head=" in t for _, t in r.notes))  # no run, no check marker

    def test_a_clean_or_unknown_merge_tree_still_runs_the_check_on_an_overlapping_pr(self):
        for verdict in ((set(), set()), None):
            r, out = self.run_pr_merge(verdict)
            self.assertEqual(r.dispatches, [{"pr": "40", "head": "abc123", "base": "main01"}], verdict)
            self.assertEqual(r.merged, [], verdict)  # never skipped: main's new commits overlap it
            self.assertIn("PENDING: check runs on main main01 plus abc123", out)


class MergeCheckWorkflow(unittest.TestCase):
    """#402: merge-check.yml is ci.yml's `check` job on main plus a PR, found by its run-name."""

    def read(self, name):
        return (board.ROOT / ".github" / "workflows" / name).read_text()

    def test_it_runs_every_step_of_ci_check(self):
        ci = self.read("ci.yml")
        job = re.search(r"\n  check:\n(.*?)(?=\n  [a-z][\w-]*:\n|\Z)", ci, re.S).group(1)
        runs = re.findall(r"^\s+- run: (.+)$", job, re.M)
        self.assertIn("node e2e/affected.mjs --vitest", runs)  # affected-only vitest (#674), the same plan in both
        mine = self.read("merge-check.yml")
        for cmd in runs:
            self.assertIn(f"- run: {cmd}\n", mine, f"ci.yml's check runs `{cmd}`: run it in merge-check.yml too")

    def test_a_red_check_stops_only_its_pull_request_run(self):
        """#1606: check's last step cancels its own run on failure, pull requests only, with `actions: write` on the
        check job alone; merge-check.yml (main plus a PR) never stops itself."""
        ci = self.read("ci.yml")
        job = re.search(r"\n  check:\n(.*?)(?=\n  [a-z][\w-]*:\n|\Z)", ci, re.S).group(1)
        steps = re.split(r"\n      - ", job)
        last = steps[-1]
        self.assertIn("if: failure() && github.event_name == 'pull_request'", last)
        self.assertIn('actions/runs/$GITHUB_RUN_ID/cancel', last)
        self.assertIn("check failed: shards stopped to free runners", last)
        self.assertIn("GITHUB_STEP_SUMMARY", last)
        self.assertIn("    permissions:\n      contents: read\n      actions: write\n", job)
        top = ci.split("\njobs:\n")[0]
        self.assertNotIn("actions: write", top)  # never the whole workflow's token
        code = [line for line in ci.splitlines() if not line.lstrip().startswith("#")]
        # check (this step and #1737's merge-group stop) and perf (#1737's stop): no other job.
        self.assertEqual(sum("actions: write" in line for line in code), 2)
        perf = re.search(r"\n  perf:\n(.*?)(?=\n  [a-z][\w-]*:\n|\Z)", ci, re.S).group(1)
        self.assertIn("actions: write", perf)
        self.assertIn("stop if the merge group is gone", perf)
        self.assertNotIn("/cancel", self.read("merge-check.yml"))

    def test_its_run_name_is_what_board_looks_for(self):
        mine = self.read("merge-check.yml")
        name = re.search(r'^run-name: "(.+)"$', mine, re.M).group(1)
        # #655: a batch adds " batch <numbers>" (check_title with a batch); a run of one PR adds nothing.
        BATCH = "${{ inputs.batch_prs != '' && format(' batch {0}', inputs.batch_prs) || '' }}"
        self.assertEqual(board.check_title(41, "h1", "b1", [(41, "h1"), (42, "h2")]),
                         board.check_title(41, "h1", "b1") + " batch 41,42")
        self.assertEqual(name.replace("${{ inputs.pr }}", "40").replace("${{ inputs.head }}", "h1")
                         .replace("${{ inputs.base }}", "b1"), board.check_title(40, "h1", "b1") + BATCH)
        self.assertIn("workflow_dispatch:", mine)
        self.assertNotIn("actions/cache@", mine)  # restore only: a PR's code never saves a cache main restores

    def test_no_step_saves_a_cache_after_the_pr_code_ran(self):
        mine = self.read("merge-check.yml")
        steps = "\n".join(line for line in mine.splitlines() if not line.lstrip().startswith("#"))
        self.assertNotIn("cache: npm", steps)  # setup-node's post step saves ~/.npm in main's scope on a key miss (#516)
        self.assertIn("actions/cache/restore@v4", mine)
        self.assertNotIn("only restored, never saved", re.sub(r"\n# ", " ", mine))

    def test_it_runs_only_on_main_and_only_onto_a_main_commit(self):
        mine = self.read("merge-check.yml")
        self.assertIn('[ "$GITHUB_REF" = refs/heads/main ]', mine)
        self.assertIn('git merge-base --is-ancestor "$BASE_SHA" origin/main', mine)

    def merge_step(self):
        """merge-check.yml's merge step's shell, as written."""
        mine = self.read("merge-check.yml")
        block = re.search(r"- name: merge the PR's head onto main\n\s+run: \|\n(.*?)\n\s+- run:", mine, re.S).group(1)
        return "\n".join(line[10:] for line in block.splitlines())

    def run_merge_step(self, heads):
        """Run the merge step in a scratch repo: main has a.txt; each of `heads` ({pr: text for a.txt or b<pr>.txt})
        is a branch off main. Returns (exit code, stderr, the files at HEAD)."""
        import subprocess
        with tempfile.TemporaryDirectory() as d:
            env = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t",
                   "GIT_COMMITTER_EMAIL": "t@t", "GIT_CONFIG_GLOBAL": os.devnull}

            def git(*args):
                return subprocess.run(["git", "-C", d, *args], capture_output=True, text=True, env=env,
                                      check=True).stdout.strip()
            git("init", "-q", "-b", "main")
            pathlib.Path(d, "a.txt").write_text("main\n")
            git("add", "."), git("commit", "-qm", "main")
            base = git("rev-parse", "HEAD")
            git("update-ref", "refs/remotes/origin/main", base)
            pairs = []
            for n, (name, text) in heads.items():
                git("checkout", "-qb", f"pr{n}", base)
                pathlib.Path(d, name).write_text(text)
                git("add", "."), git("commit", "-qm", f"pr {n}")
                pairs.append(f"{n}:{git('rev-parse', 'HEAD')}")
            git("checkout", "-q", "--detach", base)
            r = subprocess.run(["bash", "-e", "-c", self.merge_step()], cwd=d, capture_output=True, text=True,
                               env={**env, "BASE_SHA": base, "PAIRS": " ".join(pairs)})
            files = sorted(p.name for p in pathlib.Path(d).iterdir() if p.name != ".git")
            return r.returncode, r.stderr, files

    def test_a_batch_merges_every_head_in_order_onto_base(self):
        code, err, files = self.run_merge_step({41: ("b41.txt", "x\n"), 42: ("b42.txt", "y\n"), 43: ("b43.txt", "z\n")})
        self.assertEqual(code, 0, err)
        self.assertEqual(files, ["a.txt", "b41.txt", "b42.txt", "b43.txt"])

    def test_a_conflict_in_a_batch_names_the_pr_that_conflicted(self):
        code, err, _ = self.run_merge_step({41: ("a.txt", "pr41\n"), 42: ("a.txt", "pr42\n"), 43: ("b43.txt", "z\n")})
        self.assertEqual(code, 1)
        self.assertIn("#42 conflicts with main at", err)
        self.assertIn("plus #41", err)
        self.assertEqual(board.CONFLICT_LINE.findall(err), ["42"])  # what pr-merge reads from the failed job's log

    def test_one_pr_is_a_batch_of_one(self):
        code, err, files = self.run_merge_step({40: ("b40.txt", "x\n")})
        self.assertEqual(code, 0, err)
        self.assertEqual(files, ["a.txt", "b40.txt"])


class BatchRepo:
    """#655: several open PRs (41, 42, 43; tickets 141..143) and main as a list of commits. Each PR was green in a
    merge-check of its own on main00; then main01 landed, overlapping all three, so each waits on a check again.
    `fresh` (#1642): no PR has had a merge-check yet; each is based on main00, so each needs its first one."""

    def __init__(self, test, members=(41, 42, 43), log="noise\n", fresh=False, concurrency=False):
        self.test, self.log = test, log
        self.concurrency, self.cancels = concurrency, []  # #1871: merge-check.yml's one group, run cancels
        self.main_hist = [("main00", []), ("main01", ["packages/core/src/agent/leases.ts"])]
        self.prs = {n: {"head": f"head{n}", "files": [f"packages/core/src/edit/f{n}.ts"], "merged": None}
                    for n in members}
        self.comments = {n: [] for n in members}
        self.notes, self.merged, self.dispatches, self.reruns = [], [], [], []
        self.checks = []
        self.locks, self.lock_ids, self.lock_log = [], 1000, []  # #655: dispatch-lock comments on the status issue
        self.parts, self.tickets = set(), {}  # #787: PRs opened as parts (no Closes); ticket number -> labels
        for n in () if fresh else members:  # each PR's own earlier run: green on main00
            self.comments[n].append((f"<!-- merge-check head=head{n} base=main00 -->\nRunning...", stamp(40)))
            self.checks.append(self.run(board.check_title(n, f"head{n}", "main00"), "completed", "success"))

    def run(self, title, status="queued", conclusion=None):
        k = 500 + len(self.checks)
        return {"id": k, "name": "merge-check", "status": status, "conclusion": conclusion, "head_branch": "main",
                "html_url": f"https://example.test/run/{k}", "display_title": title}

    def tip(self):
        return self.main_hist[-1][0]

    def compare(self, frm):
        shas = [s for s, _ in self.main_hist]
        i = shas.index(frm) if frm in shas else 0  # a PR head: based on main00
        after = self.main_hist[i + 1:]
        return {"ahead_by": len(after), "files": [{"filename": f} for _, fs in after for f in fs],
                "commits": [{"sha": s} for s, _ in after]}

    def pull(self, n):
        p = self.prs[n]
        body = f"Ticket #{n + 100}" + (" (one slice)" if n in self.parts else f"\n\nCloses #{n + 100}")
        out = {**fake_pr(n), "body": body, "head": {"sha": p["head"], "ref": f"agent/{n}-x"}}
        if p["merged"]:
            out.update(state="closed", merged_at=stamp(), merge_commit_sha=p["merged"])
        return out

    def gh(self, method, path, body=None, ok404=False):
        if method == "GET" and path.endswith("/pulls?state=open&per_page=100"):
            return [self.pull(n) for n in sorted(self.prs, reverse=True) if not self.prs[n]["merged"]]
        m = re.search(r"/pulls/(\d+)$", path)
        if method == "GET" and m:
            return self.pull(int(m.group(1)))
        if method == "GET" and "/rules/branches/" in path:
            return []
        if method == "GET" and path.endswith("/actions/variables/INSPA_MERGE_OVERLAP"):
            return None
        if method == "GET" and "/actions/workflows/main-e2e.yml/runs" in path:
            return {"workflow_runs": [main_e2e_run("success", "main99")]}
        if method == "GET" and path.endswith("/commits/main"):
            return {"sha": self.tip()}
        if method == "GET" and re.search(r"/commits/(\w+)/check-runs", path):
            return {"check_runs": all_green_runs()}
        m = re.search(r"/commits/(\w+)$", path)
        if method == "GET" and m:
            return {"files": [{"filename": f} for f in dict(self.main_hist)[m.group(1)]]}
        m = re.search(r"/compare/(\w+)\.\.\.main", path)
        if method == "GET" and m:
            return self.compare(m.group(1))
        m = re.search(r"/pulls/(\d+)/files\?", path)
        if method == "GET" and m:
            return [{"filename": f} for f in self.prs[int(m.group(1))]["files"]] if path.endswith("page=1") else []
        if method == "POST" and path.endswith("/actions/workflows/merge-check.yml/dispatches"):
            self.test.assertEqual(body["ref"], "main")
            i = body["inputs"]
            self.dispatches.append(dict(i))
            self.lock_log.append(("dispatch", tuple(c["id"] for c in self.locks)))
            batch = [(int(x.split(":")[0]), x.split(":")[1]) for x in i["batch"].split()] if i.get("batch") else None
            run = self.run(board.check_title(int(i["pr"]), i["head"], i["base"], batch))
            if self.concurrency:  # one group, cancel-in-progress off: GitHub's holder (queued for a runner, or in
                # progress) is never replaced; a newer dispatch waits behind it as `pending` and replaces the pending
                for c in self.checks:
                    if c["status"] == "pending":
                        c.update(status="completed", conclusion="cancelled")
                if any(c["status"] in ("queued", "in_progress") and c["id"] not in self.cancels for c in self.checks):
                    run["status"] = "pending"
            self.checks.append(run)
            return None
        m = re.search(r"actions/runs/(\d+)/cancel$", path)
        if method == "POST" and m:  # 202: GitHub cancels it a little later, so it still lists as queued for now
            run = next(c for c in self.checks if c["id"] == int(m.group(1)))
            if run["status"] == "completed":
                raise RuntimeError("409 Cannot cancel a workflow run that is completed")
            self.cancels.append(run["id"])
            return None
        if method == "GET" and "/actions/workflows/merge-check.yml/runs?event=workflow_dispatch" in path:
            return {"workflow_runs": list(reversed(self.checks))}
        m = re.search(r"/pulls/(\d+)/merge$", path)
        if method == "PUT" and m:
            n = int(m.group(1))
            self.test.assertEqual(body["sha"], self.prs[n]["head"])  # pinned to the head the batch checked
            sha = f"merge{n}"
            self.prs[n]["merged"] = sha
            self.main_hist.append((sha, self.prs[n]["files"]))
            self.merged.append(n)
            return {"sha": sha, "merged": True}
        if method == "GET" and re.search(r"actions/runs/(\d+)/jobs", path):
            return {"jobs": [{"id": 70, "name": "merge-check", "conclusion": "failure"}]}
        m = re.search(r"actions/runs/(\d+)/rerun-failed-jobs$", path)
        if method == "POST" and m:  # #675: a red per-PR run gets one rerun of its failed jobs before a send-back
            run = next(c for c in self.checks if c["id"] == int(m.group(1)))
            self.reruns.append(run["id"])
            run.update(status="queued", conclusion=None, run_attempt=int(run.get("run_attempt") or 1) + 1)
            return None
        if method == "GET" and re.search(r"/issues/\d+/events\?per_page=100&page=", path):
            return []  # no needs-human hold was ever cleared
        m = re.search(r"/issues/(\d+)$", path)
        if method == "GET" and m and int(m.group(1)) in self.tickets:
            n = int(m.group(1))
            return {"number": n, "state": "open", "labels": [{"name": l} for l in sorted(self.tickets[n])]}
        m = re.search(r"/issues/(\d+)/labels(?:/([\w-]+))?$", path)
        if m and int(m.group(1)) in self.tickets:
            ls = self.tickets[int(m.group(1))]
            ls.difference_update([m.group(2)]) if method == "DELETE" else ls.update(body["labels"])
            return None
        # #655: the status issue (#1) holds the batch-dispatch lock comments.
        if method == "GET" and "issues?state=open&per_page=100&labels=company-status" in path:
            return [{"number": 1, "labels": [{"name": "company-status"}]}]
        if method == "POST" and path.endswith("/issues/1/comments"):
            self.lock_ids += 1
            c = {"id": self.lock_ids, "body": body["body"], "created_at": stamp()}
            self.locks.append(c)
            self.lock_log.append(("take", c["id"]))
            return c
        if method == "GET" and re.search(r"/issues/1/comments\?per_page=100&since=", path):
            return list(self.locks)
        m = re.search(r"/issues/comments/(\d+)$", path)
        if method == "DELETE" and m:
            self.locks = [c for c in self.locks if c["id"] != int(m.group(1))]
            self.lock_log.append(("release", int(m.group(1))))
            return None
        if method == "DELETE" or (method == "POST" and path.endswith("/labels")):
            return None
        m = re.search(r"/issues/(\d+)/comments\?per_page=100$", path)
        if method == "GET" and m:
            return [{"body": b, "created_at": at} for b, at in self.comments.get(int(m.group(1)), [])]
        if method == "GET" and "/timeline?" in path:  # #1777: a send-back reads the PR's queue events
            return []
        raise AssertionError(f"unexpected gh {method} {path}")

    def comment(self, n, text):
        self.notes.append((n, text))
        if "<!-- merge-check head=" in text:
            self.lock_log.append(("marker", n, tuple(c["id"] for c in self.locks)))
        if n in self.comments:
            self.comments[n].append((text, stamp()))

    def add_pr(self, n):
        """A PR that turned green later, based on main00, with no merge-check yet."""
        self.prs[n] = {"head": f"head{n}", "files": [f"packages/core/src/edit/f{n}.ts"], "merged": None}
        self.comments[n] = []

    def live(self):
        """The merge-check runs not cancelled (by GitHub's concurrency or a cancel call)."""
        return [c for c in self.checks if c["conclusion"] != "cancelled" and c["id"] not in self.cancels]

    def finish(self, conclusion):
        self.checks[-1].update(status="completed", conclusion=conclusion)

    def pr_merge(self, n):
        for c in self.checks:  # #1871: a cancel asked for in an earlier pr-merge has taken effect by now
            if c["id"] in self.cancels and c["status"] != "completed":
                c.update(status="completed", conclusion="cancelled")
        out = io.StringIO()
        environ = {k: v for k, v in os.environ.items() if k != board.OVERLAP_SWITCH}
        environ.update({"INSPA_REPO": "o/r"})
        with mock.patch.dict(os.environ, environ, clear=True), mock.patch.object(board, "gh", self.gh), \
                mock.patch.object(board, "workspace_graph", lambda root=None: GRAPH), \
                mock.patch.object(board, "job_log", lambda job_id: self.log), \
                mock.patch.object(board, "comment", self.comment), \
                mock.patch.object(board.time, "sleep", lambda s: None), contextlib.redirect_stdout(out):
            board.cmd_pr_merge(argparse.Namespace(number=n, minutes=30))
        return out.getvalue()


class PrMergeBatch(unittest.TestCase):
    """#655: green PRs that wait on a check at the same time share one merge-check run, merge together when it is
    green, and go back to their own checks when it is red. A batch mate is a PR whose green check main outran, so
    batches need a cap above one run per head; these tests pin MAX_CHECKS at 2 (#1135 set the default to 1)."""

    def setUp(self):
        patcher = mock.patch.object(board, "MAX_CHECKS", 2)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_with_the_default_one_check_per_head_no_batch_forms(self):
        patcher = mock.patch.object(board, "MAX_CHECKS", 1)
        patcher.start()
        self.addCleanup(patcher.stop)
        r = BatchRepo(self)  # 41, 42, 43 each green on main00, then main01 overlapped all three
        out = r.pr_merge(41)
        self.assertEqual(r.dispatches, [])  # 41's one check is used: no batch with 42 and 43, no run at all
        self.assertEqual(r.merged, [41])
        self.assertIn("(check budget used, merged without another run)", out)

    BATCH = {"pr": "41", "head": "head41", "base": "main01", "batch": "41:head41 42:head42 43:head43",
             "batch_prs": "41,42,43"}

    def batched(self, r):
        out = r.pr_merge(41)
        self.assertEqual(r.dispatches, [self.BATCH])
        self.assertIn("PENDING: check runs on main main01 plus #41, #42, #43 in one batch", out)
        for n in (41, 42, 43):
            self.assertIn("<!-- merge-check head=head%d base=main01 batch=41:head41,42:head42,43:head43 -->" % n,
                          r.comments[n][-1][0])
        return out

    def test_a_mate_that_conflicts_is_left_out_of_the_batch_without_a_run(self):
        r = BatchRepo(self)
        with mock.patch.object(board, "merge_conflicts", lambda base, tip, heads: (set(), {43})):
            out = r.pr_merge(41)  # #2010: 43 conflicts after 41 and 42: a red run would have said so, after a runner
        self.assertEqual(r.dispatches, [{**self.BATCH, "batch": "41:head41 42:head42", "batch_prs": "41,42"}])
        self.assertIn("CONFLICT_SKIPPED: #43 left out of this batch", out)
        self.assertFalse(any("base=main01" in c[0] for c in r.comments[43]))  # no marker: its own pr-merge judges it
        self.assertIn("base=main01 batch=41:head41,42:head42 -->", r.comments[42][-1][0])

    def test_a_pr_that_conflicts_only_with_its_mates_runs_alone(self):
        r = BatchRepo(self)
        with mock.patch.object(board, "merge_conflicts", lambda base, tip, heads: (set(), {41})):
            out = r.pr_merge(41)
        self.assertEqual(r.dispatches, [{"pr": "41", "head": "head41", "base": "main01"}])
        self.assertIn("CONFLICT_SKIPPED: #42, #43 left out of this batch", out)

    def test_three_green_prs_make_one_batch_dispatch_and_the_others_join_it(self):
        r = BatchRepo(self)
        self.batched(r)
        self.assertIn("in a batch with #41, #43", r.comments[42][-1][0])
        for n in (42, 43, 41):
            out = r.pr_merge(n)
            self.assertIn("PENDING: check on main main01 plus head", out)
        self.assertEqual(len(r.dispatches), 1)  # one run for three PRs, however often pr-merge is called
        self.assertEqual(r.merged, [])

    def test_a_pr_with_no_check_of_its_own_that_main_did_not_overlap_or_not_behind_is_not_a_mate(self):
        r = BatchRepo(self)
        r.comments[43] = []  # no check yet (#1642), but main01 does not overlap it: it merges as is, no run needed
        r.prs[43]["files"] = ["packages/kit/src/f43.ts"]
        r.comments[42][0] = ("<!-- merge-check head=head42 base=main01 -->\nRunning...", stamp(5))
        # already on the current main, and running (#1871: a waiting one would be folded into 41's run)
        r.checks.append(r.run(board.check_title(42, "head42", "main01"), "in_progress"))
        out = r.pr_merge(41)
        self.assertEqual(r.dispatches, [{"pr": "41", "head": "head41", "base": "main01"}])
        self.assertIn("PENDING: check runs on main main01 plus head41 (merge-check.yml)", out)

    def test_a_green_pr_with_no_check_of_its_own_yet_that_needs_one_is_a_mate(self):
        r = BatchRepo(self)
        r.comments[43] = []  # #1642: never checked, main01 overlaps it: its first check is this batch
        self.batched(r)

    def test_a_green_batch_merges_all_three_in_order_with_no_second_dispatch(self):
        r = BatchRepo(self)
        self.batched(r)
        r.finish("success")
        out = r.pr_merge(42)  # any member's pr-merge merges the whole batch, in order
        self.assertEqual(r.merged, [41, 42, 43])
        self.assertEqual(len(r.dispatches), 1)
        for n in (41, 42, 43):
            self.assertIn(f"MERGED #{n}", out)
            path = [t for m, t in r.notes if m == n and "<!-- merge-path -->" in t]
            others = ", ".join(f"#{o}" for o in (41, 42, 43) if o != n)
            self.assertIn(f"Checked in batch with {others}", path[0])
            self.assertIn("https://example.test/run/503", path[0])
            self.assertIn((n + 100, f"PR #{n} merged."), r.notes)
        self.assertIn("is closed", r.pr_merge(41))

    def test_a_member_merged_by_its_own_pr_merge_first_counts_as_checked_for_the_rest(self):
        r = BatchRepo(self)
        self.batched(r)
        r.finish("success")
        r.prs = {n: p for n, p in r.prs.items()}
        out = r.pr_merge(41)
        self.assertEqual(r.merged, [41, 42, 43])
        self.assertNotIn("BATCH_STOPPED", out)

    def test_something_else_overlapping_landing_meanwhile_stops_the_batch_there(self):
        r = BatchRepo(self)
        self.batched(r)
        r.finish("success")
        r.prs[41]["merged"] = "merge41"  # 41 merged, then another PR touched what 42 and 43 touch
        r.main_hist += [("merge41", r.prs[41]["files"]), ("other1", ["packages/core/src/edit/f42.ts"])]
        with mock.patch.object(board, "MAX_CHECKS", 3):  # budget left: 42 and 43 are checked again, in one batch
            out = r.pr_merge(42)
        self.assertIn("BATCH_STOPPED: #42: main moved 1 commit besides its batch", out)
        self.assertIn("BATCH_STOPPED: #43: #42, checked before it in its batch, did not land, and overlaps it", out)
        self.assertEqual(r.merged, [])
        self.assertEqual(r.dispatches[-1], {"pr": "42", "head": "head42", "base": "other1",
                                            "batch": "42:head42 43:head43", "batch_prs": "42,43"})

    def test_a_later_member_with_a_new_head_stops_the_batch_after_the_ones_before_it(self):
        r = BatchRepo(self)
        self.batched(r)
        r.finish("success")
        r.prs[43]["head"] = "head43b"  # pushed after the batch ran: that run says nothing about this head
        out = r.pr_merge(41)
        self.assertEqual(r.merged, [41, 42])
        self.assertIn("BATCH_STOPPED: #43: #43, checked in a batch, is not open on `head43` with green CI any more", out)
        self.assertEqual(len(r.dispatches), 1)  # 41 merged: nothing more for its pr-merge to do
        self.assertIn("is closed", r.pr_merge(42))

    def test_a_green_batch_main_outran_is_checked_again_as_one_batch_on_the_new_main(self):
        r = BatchRepo(self)
        self.batched(r)  # each member's second run: MAX_CHECKS used
        r.finish("success")
        r.prs[41]["merged"] = "merge41"
        r.main_hist += [("merge41", r.prs[41]["files"]), ("other1", ["packages/core/src/edit/f42.ts"])]
        out = r.pr_merge(42)
        self.assertIn("BATCH_STOPPED", out)
        self.assertNotIn("budget used", out)  # one run more, for both, not each merged unchecked
        self.assertEqual(r.dispatches[-1], {"pr": "42", "head": "head42", "base": "other1",
                                            "batch": "42:head42 43:head43", "batch_prs": "42,43"})
        r.finish("success")
        r.pr_merge(43)
        self.assertEqual(r.merged, [42, 43])
        self.assertEqual(len(r.dispatches), 2)
        self.assertIn("Checked in batch with #43", [t for n, t in r.notes if n == 42 and "<!-- merge-path -->" in t][0])

    def test_a_stopped_batch_with_the_budget_used_merges_on_todays_rule_and_says_so(self):
        r = BatchRepo(self)
        self.batched(r)
        r.finish("success")
        r.prs[41]["merged"] = "merge41"
        r.main_hist += [("merge41", r.prs[41]["files"]), ("other1", ["packages/core/src/edit/f42.ts"])]
        r.pr_merge(42)  # the one extra run: 42 and 43 again, on other1
        r.finish("success")
        r.main_hist.append(("other2", ["packages/core/src/edit/f42.ts"]))  # main outran that batch too
        out = r.pr_merge(42)
        self.assertIn("BATCH_STOPPED", out)
        self.assertIn("check budget used", out)
        self.assertEqual(len(r.dispatches), 2)  # bounded: MAX_CHECKS + 1 runs per head
        self.assertIn("besides its batch", [t for n, t in r.notes if n == 42 and "<!-- merge-path -->" in t][0])

    def test_a_pr_in_a_run_that_has_not_finished_is_never_a_mate(self):
        r = BatchRepo(self)
        # 43's own run on main01 was dispatched by a parallel pr-merge, which has not posted its marker yet.
        r.checks.append(r.run(board.check_title(43, "head43", "main01")))
        r.pr_merge(41)
        self.assertEqual(r.dispatches[-1], {"pr": "41", "head": "head41", "base": "main01",
                                            "batch": "41:head41 42:head42", "batch_prs": "41,42"})

    def test_a_mate_another_pr_merge_took_while_batch_mates_looked_is_dropped_before_the_dispatch(self):
        r = BatchRepo(self)
        found = board.batch_mates

        def racing(n, base, tip):
            out = found(n, base, tip)  # meanwhile a parallel pr-merge dispatched 42 and 43 in a batch of their own
            r.checks.append(r.run(board.check_title(42, "head42", "main01", [(42, "head42"), (43, "head43")])))
            return out

        with mock.patch.object(board, "batch_mates", racing):
            out = r.pr_merge(41)
        self.assertEqual(r.dispatches, [{"pr": "41", "head": "head41", "base": "main01"}])
        self.assertIn("PENDING: check runs on main main01 plus head41 (merge-check.yml)", out)

    def test_pr_merges_one_after_another_never_put_one_pr_in_two_batches(self):
        r = BatchRepo(self, members=(41, 42, 43, 44, 45))
        for n in (41, 42, 43, 44):
            r.pr_merge(n)
        # #1871: one run waits at a time, and a full batch waits on this main: #45 does not replace it (that would
        # drop one of its members); it waits, and joins the next run once that one has a runner.
        out = r.pr_merge(45)
        self.assertIn("PENDING: a full batch (4 PRs) waits for a runner on main main01", out)
        self.assertEqual(len(r.dispatches), 1)
        r.checks[-1]["status"] = "in_progress"
        r.pr_merge(45)
        seen = [m for d in r.dispatches for m in (d.get("batch_prs") or d["pr"]).split(",")]
        self.assertEqual(sorted(seen), ["41", "42", "43", "44", "45"])

    def test_merge_check_runs_one_at_a_time_and_a_newer_dispatch_replaces_the_waiting_one(self):
        # #1871 (was #655's per-batch group): one group for every merge-check, nothing in progress cancelled, so
        # GitHub keeps one run going and one waiting, and a newer dispatch replaces the waiting one.
        text = (board.ROOT / ".github/workflows/merge-check.yml").read_text()
        self.assertIn("  group: merge-check-${{ github.ref }}\n  cancel-in-progress: false\n", text)
        self.assertNotIn("inputs.batch_prs || inputs.pr }}", text)

    def test_a_mate_whose_own_run_went_green_on_its_rerun_has_the_flake_noted_when_it_joins(self):
        r = BatchRepo(self)
        r.checks[2].update(run_attempt=2)  # 43's run on main00 was red, then green on the rerun pr-merge started
        r.comments[43].append((f"<!-- merge-check-rerun run={r.checks[2]['id']} attempt=1 head=head43 base=main00 -->"
                               "\ncheck failed. What failed:\n\n```\nFAIL e2e/x.spec.ts\n```", stamp(30)))
        r.pr_merge(41)
        self.assertEqual(r.dispatches, [self.BATCH])
        flakes = [t for n, t in r.notes if n == board.FLAKE_TICKET]
        self.assertEqual(len(flakes), 1)
        self.assertIn("Flake on PR #43", flakes[0])
        self.assertIn("FAIL e2e/x.spec.ts", flakes[0])

    def test_something_else_not_overlapping_landing_meanwhile_still_merges(self):
        r = BatchRepo(self)
        self.batched(r)
        r.finish("success")
        r.main_hist.append(("other1", ["packages/kit/src/button.css"]))
        r.pr_merge(43)
        self.assertEqual(r.merged, [41, 42, 43])

    def test_a_red_batch_sends_back_only_the_pr_it_shows_and_the_others_go_back_to_their_own_check(self):
        r = BatchRepo(self, log="noise\n#42 conflicts with main at main01 plus #41: merge origin/main into the branch\n")
        self.batched(r)
        r.finish("failure")
        out = r.pr_merge(41)
        self.assertIn("BATCH_RED: the batch with #42, #43 was red (#42 conflicted)", out)
        self.assertEqual(r.dispatches[-1], {"pr": "41", "head": "head41", "base": "main01"})  # by itself, no batch
        out = r.pr_merge(42)
        self.assertIn("SENT_BACK: #42 conflicts in the batch with #41, #43", out)
        sent = [t for n, t in r.notes if "<!-- sent-back -->" in t]
        self.assertEqual(len(sent), 1)
        self.assertIn("<!-- conflict -->", sent[0])  # a conflict never counts toward needs-human
        self.assertTrue(any(n == 142 and "sent back" in t for n, t in r.notes))
        out = r.pr_merge(43)
        self.assertIn("BATCH_RED", out)
        self.assertEqual(r.dispatches[-1], {"pr": "43", "head": "head43", "base": "main01"})
        self.assertEqual(len(r.dispatches), 3)
        self.assertEqual(r.merged, [])
        self.assertFalse(any(n in (41, 43, 141, 143) and "<!-- sent-back -->" in t for n, t in r.notes))
        self.assertEqual(r.reruns, [])  # a red batch is never rerun (#675's rerun is for a PR's own run)

    def test_a_red_batch_that_shows_no_one_sends_back_no_one(self):
        r = BatchRepo(self, log="noise\nFAIL packages/core/test/x.test.ts\n")
        self.batched(r)
        r.finish("failure")
        for n in (41, 42, 43):
            out = r.pr_merge(n)
            self.assertIn("the log does not show which PR broke it", out)
        self.assertFalse(any("<!-- sent-back -->" in t for _, t in r.notes))
        self.assertEqual([d.get("batch") for d in r.dispatches[1:]], [None, None, None])  # each alone now
        self.assertEqual(r.reruns, [])
        # Each one's own run then decides: 42's is red, and that red is its own, so only 42 is sent back.
        runs = {d["pr"]: c for d, c in zip(r.dispatches[1:], r.checks[-3:])}
        runs["41"].update(status="completed", conclusion="success")
        runs["42"].update(status="completed", conclusion="failure")
        runs["43"].update(status="completed", conclusion="success")
        out = r.pr_merge(42)  # #675: its own red is rerun once first, never on a red batch
        self.assertIn("rerunning its failed jobs once", out)
        self.assertEqual(r.reruns, [runs["42"]["id"]])
        self.assertFalse(any("<!-- sent-back -->" in t for _, t in r.notes))
        runs["42"].update(status="completed", conclusion="failure")  # red again on the rerun
        r.pr_merge(42)
        self.assertEqual(r.reruns, [runs["42"]["id"]])
        self.assertEqual(sum("<!-- sent-back -->" in t for _, t in r.notes), 1)
        r.pr_merge(41)
        r.pr_merge(43)
        self.assertEqual(r.merged, [41, 43])

    def test_after_a_red_batch_a_pr_never_merges_on_the_budget_without_a_run_of_its_own(self):
        r = BatchRepo(self)
        self.batched(r)  # the batch is each member's second run: MAX_CHECKS used
        r.finish("failure")
        out = r.pr_merge(41)
        self.assertNotIn("budget used", out)
        self.assertEqual(r.dispatches[-1], {"pr": "41", "head": "head41", "base": "main01"})
        r.finish("success")
        r.main_hist.append(("other1", ["packages/core/src/edit/f41.ts"]))
        out = r.pr_merge(41)
        self.assertIn("check budget used", out)  # now its own runs are spent, and today's rule applies
        self.assertEqual(r.merged, [41])

    def test_a_batch_has_at_most_max_batch_members(self):
        r = BatchRepo(self, members=tuple(range(41, 41 + board.MAX_BATCH + 2)))
        r.pr_merge(41)
        self.assertEqual(r.dispatches[0]["batch_prs"], ",".join(str(n) for n in range(41, 41 + board.MAX_BATCH)))


    # #655, the rest of #801's checklist: a stopped green batch still lands its later members that overlap neither
    # what stopped nor main's new commits, batch_mates sees a batch the way merge_batch will, and one pr-merge at a
    # time chooses a batch (a lock comment on the status issue, post-then-check-earliest).
    def test_a_later_member_overlapping_neither_the_stopped_one_nor_new_commits_still_lands(self):
        r = BatchRepo(self)
        r.prs[42]["files"] = ["packages/kit/src/button.css"]  # a mixed-package batch: 41 and 43 in core, 42 in kit
        r.main_hist[1] = ("main01", ["packages/core/src/agent/leases.ts", "packages/kit/src/theme.css"])
        self.batched(r)
        r.finish("success")
        r.main_hist.append(("other1", ["packages/core/src/edit/f41.ts"]))  # overlaps 41 (and 43), not 42
        out = r.pr_merge(41)
        self.assertEqual(r.merged, [42])
        self.assertIn("BATCH_STOPPED: #41: main moved 1 commit besides its batch", out)
        self.assertIn("BATCH_STOPPED: #43: #41, checked before it in its batch, did not land, and overlaps it", out)
        path = [t for m, t in r.notes if m == 42 and "<!-- merge-path -->" in t][0]
        self.assertIn("Checked in batch with #41, #43", path)
        self.assertIn("#41 did not land with it, and it overlaps none of it", path)
        # 41 and 43 are checked again together on the new main (merge42 on top of other1), not one by one.
        self.assertEqual(r.dispatches[-1], {"pr": "41", "head": "head41", "base": "merge42",
                                            "batch": "41:head41 43:head43", "batch_prs": "41,43"})

    def test_a_member_that_overlaps_only_an_earlier_member_that_cant_land_joins_the_new_batch(self):
        r = BatchRepo(self)
        self.batched(r)
        r.finish("success")
        r.prs[41]["head"] = "head41b"  # pushed after the batch ran
        r.main_hist.append(("other1", ["packages/kit/src/button.css"]))  # overlaps none of them
        with mock.patch.object(board, "MAX_CHECKS", 3):
            out = r.pr_merge(42)
        self.assertEqual(r.merged, [])
        self.assertIn("BATCH_STOPPED: #42: #41, checked before it in its batch, did not land", out)
        # 43 does not overlap other1, but its own pr-merge would stop at 41 too: one run for 42 and 43, not two.
        # 41's new head has no check of its own yet and main moved under it (#1642): it joins as its first check.
        self.assertEqual(r.dispatches[-1], {"pr": "41", "head": "head41b", "base": "other1",
                                            "batch": "41:head41b 42:head42 43:head43", "batch_prs": "41,42,43"})
        self.assertEqual(len(r.dispatches), 2)

    def test_a_member_its_own_pr_merge_will_land_from_the_batch_is_not_a_mate(self):
        r = BatchRepo(self, members=(41, 42, 43, 44))
        r.comments[44] = []  # 44 has no check of its own yet and main01 does not overlap it: not in the batch
        r.prs[44]["files"] = ["packages/kit/src/f44.ts"]
        r.pr_merge(41)
        self.assertEqual(r.dispatches[-1]["batch_prs"], "41,42,43")
        r.finish("success")
        r.main_hist.append(("other1", ["packages/kit/src/button.css"]))
        with mock.patch.object(board, "gh", r.gh), mock.patch.object(board, "workspace_graph", lambda root=None: GRAPH), \
                mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}):
            mates = board.batch_mates(44, "main", "other1")
        self.assertEqual(mates, [])  # all three land from their green batch: none needs a new run

    def test_a_batch_dispatch_holds_the_lock_from_choosing_mates_until_their_markers_are_posted(self):
        r = BatchRepo(self)
        self.batched(r)
        self.assertEqual(r.lock_log, [("take", 1001), ("dispatch", (1001,)), ("marker", 41, (1001,)),
                                      ("marker", 42, (1001,)), ("marker", 43, (1001,)), ("release", 1001)])
        self.assertEqual(r.locks, [])

    def test_a_pr_merge_behind_an_older_live_lock_waits_then_runs_alone(self):
        r = BatchRepo(self)
        r.locks.append({"id": 900, "body": "<!-- dispatch-lock base=main agent=other -->", "created_at": stamp()})
        out = r.pr_merge(41)
        self.assertIn("DISPATCH_LOCK_BUSY", out)
        self.assertEqual(r.dispatches, [{"pr": "41", "head": "head41", "base": "main01"}])
        self.assertEqual([c["id"] for c in r.locks], [900])  # its own lock comment is taken back

    def test_a_lock_on_another_branch_or_older_than_the_ttl_does_not_hold_anyone(self):
        r = BatchRepo(self)
        r.locks += [{"id": 900, "body": "<!-- dispatch-lock base=main agent=dead -->", "created_at": stamp(5)},
                    {"id": 901, "body": "<!-- dispatch-lock base=release agent=other -->", "created_at": stamp()}]
        self.batched(r)

    def test_a_later_lock_comment_does_not_hold_the_earlier_one(self):
        r = BatchRepo(self)
        real = board.comments

        def racing(n, since=None):  # a parallel pr-merge posts its lock comment right after ours
            if n == 1 and not any(c["id"] == 5000 for c in r.locks):
                r.locks.append({"id": 5000, "body": "<!-- dispatch-lock base=main agent=late -->", "created_at": stamp()})
            return real(n, since)

        with mock.patch.object(board, "comments", racing):
            self.batched(r)

    def test_a_pr_another_pr_merge_put_in_a_batch_before_it_got_the_lock_is_not_dispatched_again(self):
        r = BatchRepo(self, members=(41, 42, 43, 44))
        take = board.take_dispatch_lock

        def after_other(base):  # the holder before us batched 41 (with 44) on this main and released the lock
            r.checks.append(r.run(board.check_title(41, "head41", "main01", [(41, "head41"), (44, "head44")])))
            return take(base)

        with mock.patch.object(board, "take_dispatch_lock", after_other):
            out = r.pr_merge(41)
        self.assertIn("PENDING: #41 is in a merge-check another pr-merge dispatched on main main01 meanwhile", out)
        self.assertEqual(r.dispatches, [])
        self.assertEqual(r.locks, [])

    def test_a_pr_with_no_mates_that_a_batch_holder_took_first_is_not_dispatched_again(self):
        # The #735 pattern: #41 has no mates (#42 has no check of its own), so before #655's last part it dispatched
        # without the lock, while a holder put it in a batch on the same main. Now it waits for the lock and sees that.
        r = BatchRepo(self, members=(41, 42))
        r.comments[42] = []
        take = board.take_dispatch_lock

        def after_other(base):  # the holder before us batched 41 with 44 on main01: markers posted, run not shown yet
            r.comments[41].append(("<!-- merge-check head=head41 base=main01 batch=41:head41,44:head44 -->\n...",
                                   stamp()))
            return take(base)

        with mock.patch.object(board, "take_dispatch_lock", after_other):
            out = r.pr_merge(41)
        self.assertIn("PENDING: #41 is in a merge-check another pr-merge dispatched on main main01 meanwhile", out)
        self.assertEqual(r.dispatches, [])
        self.assertEqual(r.locks, [])

    def test_a_holder_does_not_take_a_pr_that_dispatched_alone_while_it_chose_mates(self):
        # #41 dispatches alone under the lock; #42's batch_mates read #41 before #41's marker, but #42's still_free,
        # under the lock after #41 released it, sees the marker on main01 and leaves #41 out.
        r = BatchRepo(self, members=(41, 42))
        with mock.patch.object(board, "batch_mates", lambda n, base, tip: []):
            r.pr_merge(41)
        self.assertEqual(r.dispatches, [{"pr": "41", "head": "head41", "base": "main01"}])
        r.checks.pop()  # its run has not shown up yet
        with mock.patch.object(board, "batch_mates", lambda n, base, tip: [(41, "head41")]):
            r.pr_merge(42)
        self.assertEqual(r.dispatches[-1], {"pr": "42", "head": "head42", "base": "main01"})
        self.assertEqual([k for k in r.lock_log if k[0] == "take"], [("take", 1001), ("take", 1002)])
        self.assertEqual(r.locks, [])

    def test_a_red_batch_head_running_alone_takes_no_lock(self):
        r = BatchRepo(self)
        with mock.patch.object(board, "gh", r.gh), mock.patch.object(board, "comment", r.comment), \
                mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), contextlib.redirect_stdout(io.StringIO()):
            board.dispatch_check(41, "head41", "main", "its batch went red", alone=True)
        self.assertEqual(r.dispatches, [{"pr": "41", "head": "head41", "base": "main01"}])
        self.assertEqual([k for k in r.lock_log if k[0] in ("take", "release")], [])


class PrMergeStaleBatches(unittest.TestCase):
    """#1871: merge-check runs one batch at a time on the current main. pr-merge folds the waiting run's PRs into the
    batch it dispatches and cancels waiting runs on an old main, so stale batches never hold a runner."""

    def setUp(self):
        patcher = mock.patch.object(board, "MAX_CHECKS", 1)
        patcher.start()
        self.addCleanup(patcher.stop)

    def move_main(self, r, sha):  # something else lands on main, overlapping every PR here (packages/core)
        r.main_hist.append((sha, ["packages/core/src/agent/leases.ts"]))

    def test_pr_merges_across_three_mains_leave_one_batch_on_the_newest_main(self):
        # The acceptance demo: 41 and 42 green on main01, 43 green once main02 landed, 44 once main03 landed; every
        # PR's pr-merge is called each time, and no runner is free the whole while (every run waits).
        r = BatchRepo(self, members=(41, 42), fresh=True, concurrency=True)
        for n in (41, 42):
            r.pr_merge(n)
        self.assertEqual([d.get("batch_prs") for d in r.dispatches], ["41,42"])
        self.move_main(r, "main02")
        r.add_pr(43)
        out = r.pr_merge(43)
        self.assertIn("CANCELLED_STALE: merge-check run 500 on main main01", out)
        for n in (41, 42):
            self.assertIn("PENDING", r.pr_merge(n))
        self.move_main(r, "main03")
        r.add_pr(44)
        for n in (41, 42, 43, 44):
            r.pr_merge(n)
        self.assertEqual([(d["base"], d.get("batch_prs")) for d in r.dispatches],
                         [("main01", "41,42"), ("main02", "41,42,43"), ("main03", "41,42,43,44")])
        self.assertEqual(sorted(r.cancels), [500, 501])  # the batches on main01 and main02, before any runner
        live = r.live()
        self.assertEqual([c["display_title"] for c in live], [board.check_title(
            41, "head41", "main03", [(41, "head41"), (42, "head42"), (43, "head43"), (44, "head44")])])
        for n in (41, 42, 43, 44):  # every member's next pr-merge waits on that one run
            self.assertIn("PENDING: check on main main03 plus head", r.pr_merge(n))
        self.assertEqual(len(r.dispatches), 3)
        live[0].update(status="completed", conclusion="success")
        r.pr_merge(42)
        self.assertEqual(r.merged, [41, 42, 43, 44])
        self.assertEqual(len(r.dispatches), 3)
        # The dropped runs never ran, and say so, so they never use up a head's one check (MAX_CHECKS = 1).
        marks = "".join(t for t, _ in r.comments[41])
        self.assertIn("<!-- merge-check-dropped head=head41 base=main01 -->", marks)
        self.assertIn("<!-- merge-check-dropped head=head41 base=main02 -->", marks)
        self.assertIn("never started and this batch on main `main03` replaces it (#1871)",
                      "".join(t for t, _ in r.comments[43]))

    def test_a_waiting_run_on_the_current_main_is_folded_and_cancelled(self):
        r = BatchRepo(self, members=(41,), fresh=True, concurrency=True)
        r.pr_merge(41)  # 41 alone on main01, waiting
        r.add_pr(42)
        r.pr_merge(42)  # GitHub replaces 41's waiting run: 41 joins 42's batch on the same main
        self.assertEqual([(d["base"], d.get("batch_prs")) for d in r.dispatches], [("main01", None),
                                                                                    ("main01", "41,42")])
        self.assertEqual(r.cancels, [500])  # GitHub never replaces its group's holder: pr-merge cancels it
        self.assertEqual([c["display_title"] for c in r.live()],
                         [board.check_title(41, "head41", "main01", [(41, "head41"), (42, "head42")])])

    def test_a_running_batch_on_an_old_main_is_left_to_finish(self):
        r = BatchRepo(self, members=(41, 42), fresh=True, concurrency=True)
        r.pr_merge(41)
        r.checks[-1]["status"] = "in_progress"  # a runner took it
        self.move_main(r, "main02")
        r.add_pr(43)
        r.pr_merge(43)
        self.assertEqual(r.cancels, [])
        self.assertEqual([(d["base"], d.get("batch_prs")) for d in r.dispatches], [("main01", "41,42"),
                                                                                    ("main02", None)])

    def test_a_prs_own_waiting_run_on_an_old_main_is_replaced_by_its_next_pr_merge(self):
        r = BatchRepo(self, members=(41, 42), fresh=True, concurrency=True)
        r.pr_merge(41)
        self.move_main(r, "main02")
        out = r.pr_merge(42)
        self.assertIn("was still waiting for a runner and main has moved to main02", out)
        self.assertEqual([(d["base"], d.get("batch_prs")) for d in r.dispatches], [("main01", "41,42"),
                                                                                    ("main02", "41,42")])
        self.assertEqual(r.cancels, [500])

    def test_a_waiting_run_main_moved_past_where_it_does_not_overlap_keeps_its_place(self):
        r = BatchRepo(self, members=(41, 42), fresh=True, concurrency=True)
        r.pr_merge(41)
        r.main_hist.append(("main02", ["docs/notes.md"]))  # #2010: nothing either PR touches or depends on
        out = r.pr_merge(42)
        self.assertNotIn("was still waiting for a runner", out)
        self.assertIn("PENDING: check on main main01 plus head42", out)
        self.assertEqual((len(r.dispatches), r.cancels), (1, []))  # no cancelled run, no second run
        r.live()[0].update(status="completed", conclusion="success")
        r.pr_merge(41)
        self.assertEqual(r.merged, [41, 42])  # its green on main01 still merges both onto main02

    def test_a_pr_found_conflicting_while_its_own_run_waits_is_sent_back_and_that_run_cancelled(self):
        r = BatchRepo(self, members=(41,), fresh=True, concurrency=True)
        r.pr_merge(41)  # 41 alone on main01, waiting for a runner
        self.move_main(r, "main02")
        with mock.patch.object(board, "merge_conflicts", lambda base, tip, heads: ({41}, set())):
            out = r.pr_merge(41)  # #2010: its run is stale; main02 conflicts with it
        self.assertIn("CANCELLED_CONFLICT: merge-check run 500", out)
        self.assertIn("CONFLICT: #41's head head41 conflicts with main main02", out)
        self.assertEqual((len(r.dispatches), r.cancels), (1, [500]))  # no second run; the waiting one given back
        self.assertEqual(r.live(), [])

    def test_used_checks_takes_off_one_marker_per_dropped_run(self):
        def hist(marks, dropped):
            return {"checks": [{"head": "h", "base": b} for b in marks], "main_red": set(), "dropped": dropped}
        self.assertEqual(board.used_checks(hist(["m1", "m2"], [("h", "m1")]), "h"), 1)  # stale run on m1 dropped
        self.assertEqual(board.used_checks(hist(["m1", "m1"], [("h", "m1")]), "h"), 1)  # replaced on the same main
        self.assertEqual(board.used_checks(hist(["m1", "m2"], []), "h"), 2)

    def test_a_dropped_run_does_not_use_up_the_heads_one_check(self):
        r = BatchRepo(self, members=(41, 42), fresh=True, concurrency=True)
        r.pr_merge(41)
        self.move_main(r, "main02")
        r.pr_merge(42)  # main01's batch dropped, main02's dispatched
        r.live()[0].update(status="completed", conclusion="success")
        self.move_main(r, "main03")  # main outran the green batch: it runs once more on main03, not merged unchecked
        out = r.pr_merge(41)
        self.assertNotIn("check budget used", out)
        self.assertEqual(r.merged, [])
        self.assertEqual(r.dispatches[-1]["base"], "main03")


class PrMergeFirstCheckBatch(unittest.TestCase):
    """#1642: with one merge-check per head (MAX_CHECKS = 1, #1135), green PRs that each need their FIRST check on the
    same main share one batch run (#655) instead of one run each; a red batch sends them to runs of their own."""

    def setUp(self):
        patcher = mock.patch.object(board, "MAX_CHECKS", 1)  # the default since #1135: the cap is not raised
        patcher.start()
        self.addCleanup(patcher.stop)

    BATCH = {"pr": "41", "head": "head41", "base": "main01", "batch": "41:head41 42:head42 43:head43",
             "batch_prs": "41,42,43"}

    def test_three_green_prs_needing_a_first_check_make_one_batch_dispatch_and_merge_with_it(self):
        r = BatchRepo(self, fresh=True)
        out = r.pr_merge(41)
        self.assertEqual(r.dispatches, [self.BATCH])
        self.assertIn("PENDING: check runs on main main01 plus #41, #42, #43 in one batch", out)
        for n in (41, 42, 43):
            self.assertIn("<!-- merge-check head=head%d base=main01 batch=41:head41,42:head42,43:head43 -->" % n,
                          r.comments[n][-1][0])
        for n in (42, 43):  # the mates' own pr-merge joins the batch: no run of their own
            self.assertIn("PENDING: check on main main01 plus head", r.pr_merge(n))
        self.assertEqual(len(r.dispatches), 1)
        r.finish("success")
        out = r.pr_merge(43)
        self.assertEqual(r.merged, [41, 42, 43])
        self.assertEqual(len(r.dispatches), 1)  # one merge-check run landed three PRs
        for n in (41, 42, 43):
            self.assertIn(f"MERGED #{n}", out)

    def test_a_red_batch_of_first_checks_sends_no_one_back_and_each_gets_its_own_run(self):
        r = BatchRepo(self, fresh=True, log="noise\nFAIL packages/core/test/x.test.ts\n")
        r.pr_merge(41)
        r.finish("failure")
        for n in (41, 42, 43):
            out = r.pr_merge(n)
            self.assertIn("BATCH_RED", out)
            self.assertNotIn("budget used", out)  # the batch was its one run, yet the fallback run is never blocked
            self.assertEqual(r.dispatches[-1], {"pr": str(n), "head": f"head{n}", "base": "main01"})
        self.assertEqual(len(r.dispatches), 4)
        self.assertFalse(any("<!-- sent-back -->" in t for _, t in r.notes))
        self.assertEqual(r.merged, [])
        for c in r.checks[-3:]:
            c.update(status="completed", conclusion="success")
        for n in (41, 42, 43):
            r.pr_merge(n)
        self.assertEqual(r.merged, [41, 42, 43])
        self.assertEqual(len(r.dispatches), 4)

    def test_a_red_batch_mate_is_not_taken_into_a_new_batch(self):
        r = BatchRepo(self, fresh=True, log="noise\nFAIL packages/core/test/x.test.ts\n")
        r.pr_merge(41)
        r.finish("failure")
        r.pr_merge(42)  # 42 saw the red batch: it runs alone
        self.assertEqual(r.dispatches[-1], {"pr": "42", "head": "head42", "base": "main01"})
        r.pr_merge(41)  # 41 too, and 42's red-batch head is never its mate
        self.assertEqual(r.dispatches[-1], {"pr": "41", "head": "head41", "base": "main01"})

    def test_a_single_green_pr_needing_a_check_gets_its_own_run_as_today(self):
        r = BatchRepo(self, members=(41,), fresh=True)
        out = r.pr_merge(41)
        self.assertEqual(r.dispatches, [{"pr": "41", "head": "head41", "base": "main01"}])
        self.assertIn("PENDING: check runs on main main01 plus head41 (merge-check.yml)", out)
        r.finish("success")
        r.pr_merge(41)
        self.assertEqual(r.merged, [41])

    def test_a_pr_whose_own_ci_is_not_green_is_not_a_mate(self):
        r = BatchRepo(self, fresh=True)
        gh = r.gh

        def red_43(method, path, body=None, ok404=False):
            if method == "GET" and "/commits/head43/check-runs" in path:
                return {"check_runs": with_run(all_green_runs(), "check", "completed", "failure")}
            return gh(method, path, body, ok404)
        r.gh = red_43
        r.pr_merge(41)
        self.assertEqual(r.dispatches, [{"pr": "41", "head": "head41", "base": "main01", "batch": "41:head41 42:head42",
                                         "batch_prs": "41,42"}])

    def test_a_pr_that_is_draft_or_changes_requested_is_not_a_mate(self):
        r = BatchRepo(self, fresh=True)
        pull = r.pull

        def pull_(n):
            out = pull(n)
            if n == 42:
                out["draft"] = True
            if n == 43:
                out["labels"] = [{"name": "changes-requested"}]
            return out
        r.pull = pull_
        r.pr_merge(41)
        self.assertEqual(r.dispatches, [{"pr": "41", "head": "head41", "base": "main01"}])

    def test_a_pr_that_conflicts_with_main_is_not_a_mate(self):
        r = BatchRepo(self, fresh=True)
        pull = r.pull
        r.pull = lambda n: {**pull(n), "mergeable": False} if n == 43 else pull(n)
        r.pr_merge(41)
        self.assertEqual(r.dispatches[-1]["batch_prs"], "41,42")


class CiLog(unittest.TestCase):
    def test_ci_log_main_skips_merge_check_runs(self):
        runs = [{"id": 1, "name": "main-e2e", "path": ".github/workflows/main-e2e.yml", "status": "completed",
                 "conclusion": "failure", "html_url": "u1"},
                {"id": 2, "name": "merge-check", "path": ".github/workflows/merge-check.yml", "status": "completed",
                 "conclusion": "failure", "html_url": "u2"}]

        def gh(method, path, body=None, ok404=False):
            if path.endswith("commits/main"):
                return {"sha": "main01"}
            if "actions/runs?head_sha=main01" in path:
                return {"workflow_runs": runs}
            if re.search(r"actions/runs/\d+/jobs", path):
                return {"jobs": []}
            raise AssertionError(path)
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), mock.patch.object(board, "gh", gh), \
                contextlib.redirect_stdout(out):
            board.cmd_ci_log(argparse.Namespace(target="main", lines=10))
        self.assertIn("run 1 main-e2e", out.getvalue())
        self.assertNotIn("merge-check", out.getvalue())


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
        # #1605 part 2: the status issue (drain), the open numbers and the todo tickets all come from that one read.
        reads = [p for m, p in calls if m == "GET" and "issues?" in p]
        self.assertEqual(reads, ["repos/o/r/issues?state=open&per_page=100&page=1",
                                 "repos/o/r/issues?state=open&per_page=100&page=2"])

    def test_lane_claim_sees_drain_in_its_one_read(self):
        status = issue(1, labels=("company-status", "drain"))
        gh, calls = self.board_with([[status, issue(200)]], todo=[issue(200)])
        out, tried = self.claim(gh, lane="platform")
        self.assertIn("DRAINING", out)
        self.assertEqual(tried, [])
        self.assertEqual([p for m, p in calls if "issues?" in p], ["repos/o/r/issues?state=open&per_page=100&page=1"])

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
        self.open_prs, self.state = [], "open"  # #787: the repo's open PRs, the issue's state

    def stamp(self):
        self.t += 1
        return f"2026-11-29T04:{self.t // 60:02d}:{self.t % 60:02d}Z"

    def gh(self, method, path, body=None, ok404=False):
        base = f"repos/o/r/issues/{self.n}"
        if method == "POST" and path == f"{base}/comments":
            c = {"id": 5000 + len(self.comments), "body": body["body"], "created_at": self.stamp(), "user": {"login": "x"}}
            self.comments.append(c)
            return dict(c)
        if method == "PATCH" and path.startswith("repos/o/r/issues/comments/"):  # a lost claim rewritten (#1239)
            cid = int(path.rsplit("/", 1)[1])
            next(c for c in self.comments if c.get("id") == cid)["body"] = body["body"]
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
        if method == "GET" and path == base:
            return {"number": self.n, "state": self.state, "labels": [{"name": l} for l in sorted(self.labels)]}
        if method == "GET" and path == "repos/o/r/pulls?state=open&per_page=100":
            return list(self.open_prs)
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
        t.move("todo", agent="old", note="PR closed")  # #1459: only the holder (or its orchestrator) moves it back
        self.assertIn("todo", t.labels)
        self.assertTrue(any(c["body"].startswith("<!-- release agent=old -->") and "PR closed" in c["body"]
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


class OneWinner(unittest.TestCase):
    """#1239: a claim hands a ticket to one engineer, and losers leave no live claim behind."""

    def todo(self):
        return FakeTicket(n=1239, labels=("todo", "lane:editor"))

    @staticmethod
    def claims(t):
        return [board.CLAIM.search(c["body"]).group(1) for c in t.comments if board.CLAIM.search(c["body"])]

    def race(self, t, first, second):
        """`first` posts its claim; during its 3 s sleep `second` runs a whole claim; then `first` reads."""
        won = {}

        def first_sleeps(_):
            if second not in won:
                with mock.patch.dict(os.environ, {"AGENT_ID": second}), \
                        mock.patch.object(board.time, "sleep", lambda s: None):
                    won[second] = board.try_claim({"number": t.n})

        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r", "AGENT_ID": first}), \
                mock.patch.object(board, "gh", t.gh), mock.patch.object(board.time, "sleep", first_sleeps), \
                contextlib.redirect_stdout(io.StringIO()):
            won[first] = board.try_claim({"number": t.n})
        return won

    def test_two_concurrent_claimers_get_one_winner_and_the_loser_leaves_no_claim(self):
        t = self.todo()
        won = self.race(t, "eng-1", "eng-2")
        self.assertEqual(won, {"eng-1": True, "eng-2": False})
        self.assertEqual(self.claims(t), ["eng-1"])  # eng-2's claim was rewritten
        self.assertTrue(any(c["body"].startswith("<!-- lost agent=eng-2 -->") and "`eng-1` claimed it first"
                            in c["body"] for c in t.comments))
        self.assertEqual(t.labels, {"in-progress", "lane:editor"})
        self.assertEqual(board.holder_of(t.comments), "eng-1")

    def test_a_lost_marker_is_neither_a_claim_a_reset_nor_reap_s_claim(self):
        lost = "<!-- lost agent=eng-2 -->\n`eng-2` tried to claim this but `eng-1` claimed it first."
        self.assertIsNone(board.CLAIM.search(lost))
        self.assertIsNone(board.RESET.search(lost))
        self.assertNotIn("<!-- claim", lost)

    def test_six_engineers_down_one_list_each_take_a_different_ticket(self):
        # The 11 Dec editor run: six engineers, one sorted candidate list, read once.
        tickets = {n: FakeTicket(n=n, labels=("todo", "lane:editor")) for n in (610, 880, 1089, 1134, 1139, 1147)}
        listing = [{"number": n} for n in tickets]

        def gh(method, path, body=None, ok404=False):
            n = int(path.split("issues/")[1].split("/")[0].split("?")[0])
            return tickets[n].gh(method, path, body, ok404)

        got = {}
        for k in range(6):
            me = f"eng-{k}"
            with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r", "AGENT_ID": me}), \
                    mock.patch.object(board, "gh", gh), mock.patch.object(board.time, "sleep", lambda s: None), \
                    contextlib.redirect_stdout(io.StringIO()):
                got[me] = next(i["number"] for i in listing if board.try_claim(i))
        self.assertEqual(sorted(got.values()), sorted(tickets))
        for n, t in tickets.items():
            self.assertEqual(len(self.claims(t)), 1, f"#{n} has one claim")
            self.assertFalse([c for c in t.comments if "<!-- lost" in c["body"]], f"#{n}: nobody posted on a taken one")

    def test_an_in_progress_ticket_is_not_claimed_and_gets_no_comment(self):
        t = FakeTicket(n=1239, labels=("in-progress", "lane:editor"))
        for held in ({"in-progress"}, {"todo", "blocked"}, {"in-review"}):
            with self.subTest(sorted(held)):
                t.labels = held | {"lane:editor"}
                self.assertFalse(t.claim("late"))
                self.assertEqual(t.comments, [])

    def test_a_claim_the_first_read_missed_still_wins_on_the_confirm_read(self):
        # Comment-list lag: `early` posted first, but my first read doesn't list it yet.
        t = self.todo()
        t.comments.append({"id": 1, "body": "<!-- claim agent=early -->\nClaimed by `early`.", "created_at": t.stamp(),
                           "user": {}})
        real, reads = t.gh, []

        def lagging(method, path, body=None, ok404=False):
            got = real(method, path, body, ok404)
            if method == "GET" and "/comments?" in path:
                reads.append(path)
                if len(reads) == 1:
                    return [c for c in got if "agent=early" not in c["body"]]
            return got

        t.gh = lagging
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertFalse(t.claim("me"))
        self.assertEqual(len(reads), 2)
        self.assertEqual(board.holder_of(t.comments), "early")
        self.assertEqual(self.claims(t), ["early", "me"])  # mine stays, so reap can still free the ticket

    def test_agent_id_warnings(self):
        cases = {None: "unset", "editor-s2-20261211T0106": "orchestrator", "editor-s2-20261211T0106-eng-2": None,
                 "editor-s1-20261211T0106-fix-1228": None, "ops-20261211T0100": None}
        for aid, want in cases.items():
            with self.subTest(aid):
                env = {k: v for k, v in os.environ.items() if k != "AGENT_ID"}
                if aid:
                    env["AGENT_ID"] = aid
                with mock.patch.dict(os.environ, env, clear=True):
                    warn = board.agent_id_warning()
                if want is None:
                    self.assertIsNone(warn)
                else:
                    self.assertIn(want, warn)

    def test_claim_warns_on_stderr_when_agent_id_is_unset(self):
        env = {k: v for k, v in os.environ.items() if k != "AGENT_ID"}
        err = io.StringIO()
        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(board, "draining", lambda e=None: True), \
                mock.patch.object(board, "issues", lambda **k: []), \
                contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
            board.cmd_claim(argparse.Namespace(number=None, lane="editor"))
        self.assertIn("AGENT_ID is unset", err.getvalue())


class SlotSpread(unittest.TestCase):
    """#1734: running slots of one lane start on different tickets, and a claim that loses its race takes the next."""

    RUN = "editor-s{}-20261212T0006"

    def tickets(self, n=8):
        return {1000 + k: FakeTicket(n=1000 + k, labels=("todo", "lane:editor")) for k in range(n)}

    def simultaneous(self, tickets, slots, running):
        """Every slot's engineer reads the same listing, then each posts its claim before any of them reads back: the
        first claimer's 3 s sleep runs the second claimer's whole claim, whose sleep runs the third's, and so on."""
        listing = [{"number": n, "labels": [{"name": "todo"}]} for n in tickets]
        ids = [self.RUN.format(s) + "-eng-1" for s in slots]
        got, started = {}, []

        def gh(method, path, body=None, ok404=False):
            if path.startswith("repos/o/r/issues/comments/"):  # a lost claim rewritten: the ticket holding my claim
                cid, me = int(path.rsplit("/", 1)[1]), os.environ["AGENT_ID"]
                n = next(n for n, t in tickets.items()
                         if any(c.get("id") == cid and f"agent={me} " in c["body"] for c in t.comments))
            else:
                n = int(path.split("issues/")[1].split("/")[0].split("?")[0])
            return tickets[n].gh(method, path, body, ok404)

        def claim(me):
            started.append(me)
            with mock.patch.dict(os.environ, {"AGENT_ID": me}):
                board.cmd_claim(argparse.Namespace(number=None, lane="editor"))

        def sleep(_):
            nxt = next((me for me in ids if me not in started), None)
            if nxt:
                claim(nxt)

        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), mock.patch.object(board, "gh", gh), \
                mock.patch.object(board.time, "sleep", sleep), mock.patch.object(board, "draining", lambda e=None: False), \
                mock.patch.object(board, "issues", lambda **k: []), mock.patch.object(board, "lane_prs", lambda lane: []), \
                mock.patch.object(board, "claimable", lambda lane, e=None: list(listing)), \
                mock.patch.object(board, "running_slots", lambda lane, mine, e=None: list(running)), \
                mock.patch.object(board, "show_ticket", lambda i: got.setdefault(os.environ["AGENT_ID"], i["number"])), \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            if running is None:  # no slot known: the plain priority order, as before #1734
                with mock.patch.object(board, "slot_of", lambda given=None: None):
                    claim(ids[0])
            else:
                claim(ids[0])
        return got

    @staticmethod
    def lost(tickets):
        return [n for n, t in tickets.items() for c in t.comments if "<!-- lost" in c["body"]]

    def test_four_simultaneous_slots_over_eight_tickets_take_four_tickets_with_no_lost_claim(self):
        tickets = self.tickets()
        got = self.simultaneous(tickets, slots=[1, 2, 3, 4], running=[1, 2, 3, 4])
        self.assertEqual(len(got), 4, got)
        self.assertEqual(sorted(got.values()), [1000, 1001, 1002, 1003])  # the top four, one each
        self.assertEqual(self.lost(tickets), [])
        for n in got.values():
            self.assertEqual(OneWinner.claims(tickets[n]), [next(me for me, m in got.items() if m == n)])

    def test_without_spreading_the_same_four_lose_claims_and_still_end_up_distinct(self):
        # The 12 Dec 00:06 editor case, as the board had it: one list, top-down. The walk-on (#1239) still hands out
        # four tickets, at the cost of lost claims; the test above is what #1734 removes.
        tickets = self.tickets()
        got = self.simultaneous(tickets, slots=[1, 2, 3, 4], running=None)
        self.assertEqual(len(set(got.values())), 4, got)
        self.assertTrue(self.lost(tickets))

    def test_two_running_slots_split_the_queue_and_skip_absent_ones(self):
        # 12 Dec 22:08: platform s1 and s3 at once. s3 is the second slot running, not the third.
        tickets = self.tickets(6)
        got = self.simultaneous(tickets, slots=[1, 3], running=[1, 3])
        self.assertEqual(got, {self.RUN.format(1) + "-eng-1": 1000, self.RUN.format(3) + "-eng-1": 1001})
        self.assertEqual(self.lost(tickets), [])

    def test_spread_order(self):
        cands = [{"number": n} for n in range(8)]
        order = lambda r, k, c=cands: [i["number"] for i in board.spread(c, r, k)]  # noqa: E731
        self.assertEqual(order(0, 1), list(range(8)))
        self.assertEqual(order(0, 4), [0, 4, 1, 2, 3, 5, 6, 7])
        self.assertEqual(order(2, 4), [2, 6, 0, 1, 3, 4, 5, 7])
        self.assertEqual(order(3, 4), [3, 7, 0, 1, 2, 4, 5, 6])
        three = cands[:3]
        self.assertEqual(order(3, 4, three), [0, 1, 2])  # more slots than tickets: wrap round
        self.assertEqual(order(2, 4, three), [2, 0, 1])
        self.assertEqual(board.spread([], 1, 4), [])

    def test_spread_keeps_p1_before_p2_for_every_slot(self):
        # 12 Dec 22:25, platform with slots 1-3 running: two P1s, then P2s. Slot 3 must not take a P2 over a P1.
        p1 = [issue(n, labels=("todo", "P1")) for n in (1749, 1777)]
        p2 = [issue(n, labels=("todo", "P2")) for n in (1479, 1525, 1648, 1670, 1674)]
        order = lambda r: [i["number"] for i in board.spread(p1 + p2, r, 3)]  # noqa: E731
        self.assertEqual(order(0), [1749, 1777, 1479, 1670, 1525, 1648, 1674])
        self.assertEqual(order(1), [1777, 1749, 1525, 1674, 1479, 1648, 1670])
        self.assertEqual(order(2), [1749, 1777, 1648, 1479, 1525, 1670, 1674])  # 2 P1s, 3 slots: wraps to the first

    def test_slot_comes_from_the_flag_else_the_agent_id(self):
        cases = {"platform-s3-20261212T2208-eng-6": 3, "editor-s2-20261211T0106": 2,
                 "editor-s1-20261211T0106-fix-1228": 1, "ops-20261211T0100": None, "agent-123": None, "": None}
        for aid, want in cases.items():
            with self.subTest(aid), mock.patch.dict(os.environ, {"AGENT_ID": aid}):
                self.assertEqual(board.slot_of(), want)
                self.assertEqual(board.slot_of(2), 2)

    def test_running_slots_reads_the_lane_locks(self):
        t0 = dt.datetime(2026, 12, 12, 22, 30, tzinfo=dt.timezone.utc)
        at = lambda m: (t0 - dt.timedelta(minutes=m)).strftime("%Y-%m-%dT%H:%M:%SZ")  # noqa: E731
        cs = [{"body": "<!-- lock lane=editor slot=1 agent=editor-s1-x -->", "created_at": at(20)},
              {"body": "<!-- lock lane=editor slot=2 agent=editor-s2-x -->", "created_at": at(50)},
              {"body": "<!-- unlock lane=editor slot=2 -->\nRun finished", "created_at": at(10)},
              {"body": "<!-- lock lane=editor slot=4 agent=editor-s4-x -->", "created_at": at(5)},
              {"body": "<!-- lock lane=editor slot=12 agent=editor-s12-x -->", "created_at": at(5)},
              {"body": "<!-- lock lane=engine slot=3 agent=engine-s3-x -->", "created_at": at(5)},
              {"body": "<!-- lock lane=editor slot=5 agent=editor-s5-x -->", "created_at": at(90)}]
        with mock.patch.object(board, "status_issue", lambda e=None: {"number": 1}), \
                mock.patch.object(board, "comments", lambda n, since=None: list(cs)), \
                mock.patch.object(board, "now", lambda: t0):
            self.assertEqual(board.running_slots("editor", 3), [1, 3, 4, 12])

        def broken(n, since=None):
            raise RuntimeError("gh api GET: HTTP 502")
        with mock.patch.object(board, "status_issue", lambda e=None: {"number": 1}), \
                mock.patch.object(board, "comments", broken), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(board.running_slots("editor", 6), [1, 2, 3, 4, 6])

    def by_number(self, number, lane, lost=(197,)):
        tried, out = [], io.StringIO()
        ticket, other = issue(197), issue(198)
        gh = lambda method, path, body=None, ok404=False: {197: ticket, 198: other}[int(path.rsplit("/", 1)[1])]  # noqa: E731
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r", "AGENT_ID": "platform-s3-20261212T2208-eng-1"}), \
                mock.patch.object(board, "gh", gh), mock.patch.object(board, "draining", lambda e=None: False), \
                mock.patch.object(board, "lane_prs", lambda lane: []), \
                mock.patch.object(board, "claimable", lambda lane, e=None: [ticket, other]), \
                mock.patch.object(board, "running_slots", lambda lane, mine, e=None: [mine]), \
                mock.patch.object(board, "try_claim", lambda i: tried.append(i["number"]) or i["number"] not in lost), \
                mock.patch.object(board, "show_ticket", lambda i: print(f"#{i['number']}")), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            board.cmd_claim(argparse.Namespace(number=number, lane=lane))
        return out.getvalue().strip(), tried

    def test_claim_by_number_with_a_lane_takes_the_lane_s_next_ticket_when_it_loses(self):
        out, tried = self.by_number(197, "platform")
        self.assertEqual((out, tried), ("#198", [197, 198]))  # #197 isn't tried twice

    def test_claim_by_number_alone_never_takes_another_ticket(self):
        out, tried = self.by_number(197, None)
        self.assertEqual((out, tried), ("NOTHING_TO_CLAIM", [197]))

    def test_claim_by_number_that_wins_takes_only_that_one(self):
        out, tried = self.by_number(197, "platform", lost=())
        self.assertEqual((out, tried), ("#197", [197]))


class HeldPartArea(unittest.TestCase):
    """#1239: an area that went back to todo after a part PR and was claimed again stays with its new holder."""

    def held(self):
        # A opened part PR #40 (todo again), then B claimed the area.
        t = FakeTicket(n=128, labels=("todo", "lane:editor"))
        t.comments.append({"body": "<!-- claim agent=A -->", "created_at": t.stamp(), "user": {}})
        t.comments.append({"body": "<!-- pr-open pr=40 -->\nPR #40 opened", "created_at": t.stamp(), "user": {}})
        t.open_prs = [part_pr(40, 128)]
        self.assertTrue(t.claim("B"))
        self.assertEqual(t.labels, {"in-progress", "lane:editor"})
        return t

    def test_a_fixer_moving_the_part_to_in_review_leaves_it_with_its_holder(self):
        t = self.held()
        before = len(t.comments)
        t.move("in-review", agent="fixer", note="fixed the conflict on #40")
        self.assertEqual(t.labels, {"in-progress", "lane:editor"})
        self.assertEqual([c["body"] for c in t.comments[before:]], ["fixed the conflict on #40"])
        self.assertFalse(t.claim("C"))
        self.assertEqual(board.holder_of(t.comments), "B")

    def test_the_holder_moving_its_own_part_still_puts_it_back_in_todo(self):
        t = self.held()
        t.move("in-review", agent="B")
        self.assertEqual(t.labels, {"todo", "lane:editor"})
        self.assertTrue(t.claim("C"))

    def pr_open(self, t, agent):
        branch = mock.Mock(returncode=0, stdout="agent/128-x\n", stderr="")
        real = t.gh

        def gh(method, path, body=None, ok404=False):
            if method == "GET" and path.startswith("repos/o/r/pulls?state=open&head="):
                return [{"number": 40, "html_url": "https://example.test/pull/40"}]
            if method == "POST" and path == "repos/o/r/issues/40/labels":
                return {}
            return real(method, path, body, ok404)

        args = argparse.Namespace(number=t.n, title="t", body="b", part=True, skip_format_check=True)
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r", "AGENT_ID": agent}), \
                mock.patch.object(board.subprocess, "run", lambda *a, **k: branch), mock.patch.object(board, "gh", gh), \
                mock.patch.object(board.time, "sleep", lambda s: None), contextlib.redirect_stdout(out):
            board.cmd_pr_open(args)
        return out.getvalue()

    def test_a_non_holder_part_pr_open_neither_resets_the_claims_nor_moves_to_todo(self):
        t = self.held()
        out = self.pr_open(t, "A")  # A re-runs pr-open --part on its PR while B holds the area
        self.assertIn("stays in-progress: `B` holds it", out)
        self.assertEqual(t.labels, {"in-progress", "lane:editor"})
        self.assertTrue(t.comments[-1]["body"].startswith("<!-- part-pr pr=40 agent=A -->"))
        self.assertIsNone(board.RESET.search(t.comments[-1]["body"]))
        self.assertEqual(board.holder_of(t.comments), "B")
        self.assertFalse(t.claim("C"))

    def test_the_holder_s_part_pr_open_hands_the_area_on(self):
        t = self.held()
        self.pr_open(t, "B")
        self.assertEqual(t.labels, {"todo", "lane:editor"})
        self.assertTrue(t.comments[-1]["body"].startswith("<!-- pr-open pr=40 -->"))
        self.assertTrue(t.claim("C"))

def part_pr(n=40, t=128, closes=False, title="x"):
    body = f"Ticket #{t}" + (f"\n\nCloses #{t}" if closes else " (one slice)")
    return {**fake_pr(n), "title": title, "body": body}


class PartMerged(unittest.TestCase):
    """#787: a part PR's merge leaves its ticket open; one left in in-review goes back to todo and is claimable."""

    def left_in_review(self):
        # The #609 case: the part PR was sent back, a fixer claimed the ticket and ran `move in-review`.
        t = FakeTicket(n=128, labels=("in-progress", "lane:editor"))
        t.comments.append({"body": "<!-- claim agent=fixer -->\nClaimed by `fixer`.", "created_at": t.stamp(), "user": {}})
        t.move("in-review", agent="fixer", note="fixed the conflict")
        self.assertEqual(t.labels, {"in-review", "lane:editor"})
        return t

    def merged(self, t, pr):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            t.run(lambda: board.part_merged(pr), "merger")
        return out.getvalue()

    def test_a_merged_part_puts_its_in_review_ticket_back_in_todo_and_the_next_claim_wins(self):
        t = self.left_in_review()
        self.merged(t, part_pr())
        self.assertEqual(t.labels, {"todo", "lane:editor"})
        self.assertTrue(t.comments[-1]["body"].startswith("<!-- release agent=merger -->"))
        self.assertIn("part PR #40 merged", t.comments[-1]["body"])
        self.assertTrue(t.claim("next"))  # the fixer's claim is before the release marker: it no longer wins
        self.assertEqual(t.labels, {"in-progress", "lane:editor"})

    def test_a_pr_that_closes_the_ticket_reads_and_changes_nothing(self):
        for body in ("Ticket #128\n\nCloses #128", "Ticket #128\n\nfixes: #128", "Ticket #128\nResolved #128"):
            with mock.patch.object(board, "gh", mock.Mock(side_effect=AssertionError("no call expected"))):
                board.part_merged({**fake_pr(), "body": body})
        self.assertFalse(board.closes_ticket({"body": "Ticket #128\n\nCloses #1280"}, 128))

    def test_only_in_review_moves(self):
        for labels in (("in-progress", "lane:editor"), ("todo", "lane:editor"), ("in-review", "needs-human")):
            t = FakeTicket(n=128, labels=labels)
            self.merged(t, part_pr())
            self.assertEqual(t.labels, set(labels))
            self.assertEqual(t.comments, [])
        t = self.left_in_review()
        t.state = "closed"
        self.merged(t, part_pr())
        self.assertIn("in-review", t.labels)

    def test_another_open_pr_that_closes_it_keeps_it_in_review(self):
        t = self.left_in_review()
        t.open_prs = [part_pr(n=41, closes=True)]
        self.merged(t, part_pr())
        self.assertIn("in-review", t.labels)
        t.open_prs = [part_pr(n=41)]  # another part: the area goes back to todo, as pr-open --part leaves it
        self.merged(t, part_pr())
        self.assertEqual(t.labels, {"todo", "lane:editor"})

    def test_an_unreadable_ticket_never_raises(self):
        def gh(*a, **k):
            raise RuntimeError("gh api GET issues/128: HTTP 502")
        out = io.StringIO()
        with mock.patch.object(board, "gh", gh), mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), \
                contextlib.redirect_stdout(out):
            board.part_merged(part_pr())
        self.assertIn("reap releases it later", out.getvalue())

    def test_move_in_review_with_only_a_part_pr_open_goes_to_todo(self):
        t = FakeTicket(n=128, labels=("in-progress", "lane:editor"))
        t.comments.append({"body": "<!-- claim agent=fixer -->\nClaimed by `fixer`.", "created_at": t.stamp(), "user": {}})
        t.open_prs = [part_pr(), {"number": 9, "title": "other", "body": "Ticket #12\n\nCloses #12"}]
        t.move("in-review", agent="fixer", note="fixed the conflict")
        self.assertEqual(t.labels, {"todo", "lane:editor"})
        self.assertTrue(any(c["body"].startswith("<!-- release agent=fixer -->") and "fixed the conflict" in c["body"]
                            for c in t.comments))
        self.assertTrue(t.claim("next"))
        t = FakeTicket(n=128, labels=("in-progress", "lane:editor"))
        t.open_prs = [part_pr(closes=True)]  # a whole-feature PR: in-review as asked
        t.move("in-review", note="fixed")
        self.assertEqual(t.labels, {"in-review", "lane:editor"})

    def test_pr_merge_of_a_part_sends_the_ticket_to_todo(self):
        labels, posted = {"in-review", "lane:editor"}, []

        def gh(method, path, body=None, ok404=False):
            if method == "GET" and path.endswith("/pulls/40"):
                return part_pr()
            if method == "GET" and path.endswith("/issues/128"):
                return {"number": 128, "state": "open", "labels": [{"name": l} for l in labels]}
            if method == "GET" and path.endswith("/pulls?state=open&per_page=100"):
                return []
            if method == "GET" and "/rules/branches/main" in path:
                return []
            if method == "PUT" and path.endswith("/pulls/40/merge"):
                return {"merged": True}
            if method == "GET" and "/compare/" in path:
                return {"ahead_by": 0, "files": []}
            if method == "GET" and ("/actions/variables/" in path or "/comments" in path):
                return None
            raise AssertionError(f"unexpected gh {method} {path}")

        out = io.StringIO()
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), mock.patch.object(board, "gh", gh), \
                mock.patch.object(board, "wait_head", lambda n, m, sha=None: ("abc123", dict(GREEN))), \
                mock.patch.object(board, "comment", lambda n, text: posted.append((n, text))), \
                mock.patch.object(board, "set_labels",
                                  lambda n, add=(), remove=(): (labels.difference_update(remove), labels.update(add))), \
                contextlib.redirect_stdout(out):
            board.cmd_pr_merge(argparse.Namespace(number=40, minutes=1))
        self.assertIn("MERGED #40", out.getvalue())
        self.assertEqual(labels, {"todo", "lane:editor"})
        self.assertIn((128, "PR #40 merged."), posted)
        self.assertTrue(posted[-1][1].startswith("<!-- release agent="))

    @mock.patch.object(board, "MAX_CHECKS", 2)  # batches need a cap above one run per head (#1135)
    def test_a_green_batch_sends_its_parts_tickets_to_todo(self):
        r = BatchRepo(self)
        r.parts = {42}
        r.tickets = {141: {"in-review"}, 142: {"in-review"}, 143: {"in-progress"}}
        out = r.pr_merge(41)
        self.assertIn("PENDING", out)
        r.finish("success")
        out = r.pr_merge(41)
        self.assertEqual(r.merged, [41, 42, 43])
        self.assertEqual(r.tickets, {141: {"in-review"}, 142: {"todo"}, 143: {"in-progress"}})
        self.assertIn("#142 -> todo (part PR #42 merged)", out)


class ReleaseHolder(unittest.TestCase):
    """#1425: only the ticket's holder (or that holder's orchestrator) releases it; a release resets every claim."""

    def release(self, t, agent, env=None):
        args = argparse.Namespace(number=t.n, note="out of time")
        environ = {"INSPA_REPO": "o/r", "AGENT_ID": agent} if env is None else env
        err = io.StringIO()
        with mock.patch.dict(os.environ, environ, clear=env is not None), \
                mock.patch.object(board, "gh", t.gh), contextlib.redirect_stdout(io.StringIO()), \
                contextlib.redirect_stderr(err):
            try:
                board.cmd_release(args)
            except SystemExit as e:
                return str(e.code)
        return None

    def held(self, holder="winner"):
        t = FakeTicket(n=1308, labels=("todo", "lane:engine"))
        self.assertTrue(t.claim(holder))
        return t

    def assert_refused(self, t, agent, holder, env=None):
        before = (set(t.labels), [c["body"] for c in t.comments])
        refusal = self.release(t, agent, env)
        self.assertIsNotNone(refusal)
        self.assertTrue(refusal.startswith("NOT_HOLDER"), refusal)
        self.assertEqual((t.labels, [c["body"] for c in t.comments]), before)
        self.assertEqual(board.holder_of(t.comments), holder)
        return refusal

    def test_the_loser_of_a_claim_race_can_t_release_the_winner_s_ticket(self):
        # The #1308 case: engine-...-fix-1380 lost the claim to the winner, then ran release anyway.
        t = self.held()
        self.assertFalse(t.claim("loser"))
        labels, bodies = set(t.labels), [c["body"] for c in t.comments]
        refusal = self.release(t, "loser")
        self.assertTrue(refusal and refusal.startswith("NOT_HOLDER: #1308 is held by `winner`"), refusal)
        self.assertEqual(t.labels, labels)
        self.assertEqual(t.labels, {"in-progress", "lane:engine"})
        self.assertEqual([c["body"] for c in t.comments], bodies)
        self.assertEqual(board.holder_of(t.comments), "winner")
        self.assertFalse(t.claim("third"))

    def test_the_holder_releases_and_the_next_claim_wins(self):
        t = self.held()
        self.assertIsNone(self.release(t, "winner"))
        self.assertEqual(t.labels, {"todo", "lane:engine"})
        self.assertTrue(t.comments[-1]["body"].startswith("<!-- release agent=winner -->"))
        self.assertTrue(t.claim("next"))

    def test_a_reaped_ticket_releases_for_anyone(self):
        t = self.held()
        t.comments.append({"body": "<!-- release agent=reaper -->\nReaped: claimed over 2 h ago with no PR.",
                           "created_at": t.stamp(), "user": {}})
        t.gh("DELETE", "repos/o/r/issues/1308/labels/in-progress")
        t.gh("POST", "repos/o/r/issues/1308/labels", {"labels": ["todo"]})
        self.assertIsNone(self.release(t, "late"))
        self.assertEqual(t.labels, {"todo", "lane:engine"})

    def test_the_orchestrator_releases_its_own_engineer_s_ticket(self):
        t = self.held("engine-s1-20261211T1505-eng-1")
        self.assertIsNone(self.release(t, "engine-s1-20261211T1505"))
        self.assertEqual(t.labels, {"todo", "lane:engine"})

    def test_another_run_or_a_sibling_engineer_is_refused(self):
        t = self.held("engine-s1-20261211T1505-eng-1")
        for other in ("engine-s2-20261211T1505", "engine-s1-20261211T1505-eng-2", "engine-s1-20261211T1505-eng-10",
                      "engine-s1-20261211T1505-eng"):
            self.assert_refused(t, other, "engine-s1-20261211T1505-eng-1")
        t10 = self.held("engine-s1-20261211T1505-eng-10")
        self.assert_refused(t10, "engine-s1-20261211T1505-eng-1", "engine-s1-20261211T1505-eng-10")

    def test_without_agent_id_a_held_ticket_is_refused(self):
        t = self.held()
        refusal = self.assert_refused(t, "", "winner", env={"INSPA_REPO": "o/r"})
        self.assertIn("AGENT_ID is unset", refusal)

    def test_an_unreadable_claim_list_changes_nothing(self):
        t = self.held()
        real = t.gh

        def gh(method, path, body=None, ok404=False):
            if method == "GET" and path.endswith("/comments?per_page=100"):
                raise RuntimeError("gh api GET comments: HTTP 502")
            return real(method, path, body, ok404)

        t.gh = gh
        refusal = self.assert_refused(t, "winner", "winner")
        self.assertIn("can't read who holds #1308", refusal)


class MoveTodoHolder(unittest.TestCase):
    """#1459: `move <N> todo` posts a release marker, so it refuses a non-holder on release's terms (#1425)."""

    def move(self, t, agent, status="todo", env=None):
        args = argparse.Namespace(number=t.n, status=status, note="PR closed")
        environ = {"INSPA_REPO": "o/r", "AGENT_ID": agent} if env is None else env
        with mock.patch.dict(os.environ, environ, clear=env is not None), \
                mock.patch.object(board, "gh", t.gh), contextlib.redirect_stdout(io.StringIO()), \
                contextlib.redirect_stderr(io.StringIO()):
            try:
                board.cmd_move(args)
            except SystemExit as e:
                return str(e.code)
        return None

    def held(self, holder="winner"):
        t = FakeTicket(n=1459, labels=("todo", "lane:platform"))
        self.assertTrue(t.claim(holder))
        return t

    def assert_refused(self, t, agent, holder, env=None):
        before = (set(t.labels), [c["body"] for c in t.comments])
        refusal = self.move(t, agent, env=env)
        self.assertTrue(refusal and refusal.startswith(f"NOT_HOLDER: #1459 is held by `{holder}`"), refusal)
        self.assertEqual((t.labels, [c["body"] for c in t.comments]), before)
        self.assertEqual(board.holder_of(t.comments), holder)
        return refusal

    def test_a_non_holder_move_todo_leaves_labels_and_claim_unchanged(self):
        t = self.held()
        self.assert_refused(t, "other", "winner")
        self.assertEqual(t.labels, {"in-progress", "lane:platform"})
        self.assertFalse(t.claim("third"))  # still not handed out again

    def test_another_run_a_sibling_engineer_or_no_agent_id_is_refused(self):
        t = self.held("platform-s1-20261211T1607-eng-1")
        for other in ("platform-s2-20261211T1607", "platform-s1-20261211T1607-eng-2"):
            self.assert_refused(t, other, "platform-s1-20261211T1607-eng-1")
        refusal = self.assert_refused(t, "", "platform-s1-20261211T1607-eng-1", env={"INSPA_REPO": "o/r"})
        self.assertIn("AGENT_ID is unset", refusal)

    def test_the_holder_moves_it_back_and_the_next_claim_wins(self):
        t = self.held()
        self.assertIsNone(self.move(t, "winner"))
        self.assertEqual(t.labels, {"todo", "lane:platform"})
        self.assertTrue(t.comments[-1]["body"].startswith("<!-- release agent=winner -->"))
        self.assertTrue(t.claim("next"))

    def test_the_holder_s_orchestrator_moves_it_back(self):
        t = self.held("platform-s1-20261211T1607-eng-1")
        self.assertIsNone(self.move(t, "platform-s1-20261211T1607"))
        self.assertEqual(t.labels, {"todo", "lane:platform"})

    def test_after_pr_open_anyone_moves_it_back(self):
        # chief-of-staff: a ticket in in-review whose PR closed. The pr-open marker ended the claim.
        t = self.held()
        t.comments.append({"body": "<!-- pr-open pr=1460 -->\nPR #1460 opened on `b`.", "created_at": t.stamp(),
                           "user": {}})
        t.gh("DELETE", "repos/o/r/issues/1459/labels/in-progress")
        t.gh("POST", "repos/o/r/issues/1459/labels", {"labels": ["in-review"]})
        self.assertIsNone(self.move(t, "ops"))
        self.assertEqual(t.labels, {"todo", "lane:platform"})
        self.assertTrue(t.claim("next"))

    def test_moves_to_other_statuses_are_not_checked(self):
        t = self.held()
        self.assertIsNone(self.move(t, "other", status="in-progress"))
        self.assertEqual(t.labels, {"in-progress", "lane:platform"})
        self.assertEqual(board.holder_of(t.comments), "winner")

    def test_an_unreadable_claim_list_changes_nothing(self):
        t = self.held()
        real = t.gh

        def gh(method, path, body=None, ok404=False):
            if method == "GET" and path.endswith("/comments?per_page=100"):
                raise RuntimeError("gh api GET comments: HTTP 502")
            return real(method, path, body, ok404)

        t.gh = gh
        before = (set(t.labels), [c["body"] for c in t.comments])
        refusal = self.move(t, "winner")
        self.assertTrue(refusal and "can't read who holds #1459" in refusal, refusal)
        self.assertEqual((t.labels, [c["body"] for c in t.comments]), before)


class ReapInReview(unittest.TestCase):
    """#787: reap releases a ticket in in-review with no open PR for over an hour; claim only hands out todo."""

    NOW = dt.datetime(2026, 11, 29, 20, 0, tzinfo=dt.timezone.utc)

    def reap(self, tickets, open_prs=(), lane=None, review_hours=1, labelled=None):
        """tickets: {n: (labels, hours since the in-review label)}. Returns the tickets reaped."""
        posted, moved = [], []
        def issues(state="open", labels=""):
            return [{"number": n, "labels": [{"name": l} for l in ls], "updated_at": "2026-11-29T19:59:00Z"}
                    for n, (ls, _) in tickets.items() if labels in ls]
        def since(n, label="todo"):
            self.assertEqual(label, "in-review")
            h = tickets[n][1]
            return None if h is None else self.NOW - dt.timedelta(hours=h)
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r", "AGENT_ID": "reaper"}), \
                mock.patch.object(board, "prs", lambda state="open": list(open_prs)), \
                mock.patch.object(board, "issues", issues), mock.patch.object(board, "now", lambda: self.NOW), \
                mock.patch.object(board, "last_todo_label_time", since), \
                mock.patch.object(board, "comments", lambda n, since=None: []), \
                mock.patch.object(board, "comment", lambda n, text: posted.append((n, text))), \
                mock.patch.object(board, "set_labels", lambda n, add=(), remove=(): moved.append((n, add, remove))), \
                contextlib.redirect_stdout(io.StringIO()):
            board.cmd_reap(argparse.Namespace(hours=2, lane=lane, review_hours=review_hours))
        for n, text in posted:
            self.assertTrue(text.startswith(f"<!-- release agent=reaper -->\nReaped: in in-review over {review_hours:g} h"))
        self.assertEqual([n for n, _, _ in moved], [n for n, _ in posted])
        for _, add, remove in moved:
            self.assertEqual(list(add), ["todo"])
            self.assertIn("in-review", remove)
        return [n for n, _ in posted]

    def test_an_hour_in_review_with_no_open_pr_is_released(self):
        self.assertEqual(self.reap({609: (["in-review", "lane:editor"], 3), 610: (["in-review"], 0.5)}), [609])

    def test_an_open_pr_for_it_keeps_it_by_ticket_line_or_mention(self):
        tickets = {609: (["in-review"], 3), 547: (["in-review"], 3), 78: (["in-review"], 3)}
        prs = [{"number": 1, "title": "composer", "body": "Ticket #609\n\nCloses #609"},
               {"number": 2, "title": "inspector props (#547, part)", "body": "by hand"},
               {"number": 3, "title": "reap", "body": "see #787 and #7800"}]
        self.assertEqual(self.reap(tickets, prs), [78])

    def test_lane_and_holds(self):
        tickets = {1: (["in-review", "lane:editor"], 3), 2: (["in-review", "lane:kit"], 3),
                   3: (["in-review", "lane:editor", "needs-human"], 3), 4: (["in-review", "lane:editor", "parked"], 3)}
        self.assertEqual(self.reap(tickets, lane="editor"), [1])

    def test_unreadable_label_events_fall_back_to_the_last_update(self):
        self.assertEqual(self.reap({5: (["in-review"], None)}), [])  # updated a minute ago
        self.assertEqual(self.reap({5: (["in-review"], None)}, review_hours=0), [5])

    def test_cli_default_is_one_hour(self):
        with mock.patch.object(sys, "argv", ["board.py", "reap", "--lane", "editor"]), \
                mock.patch.object(board, "cmd_reap", lambda a: self.assertEqual((a.hours, a.review_hours), (2, 1))):
            board.main()


class PrOpenFormatPreflight(unittest.TestCase):
    """#1135: pr-open runs CI's format check (scripts/format-changed.mjs --check) before it opens the PR, so a Biome
    miss costs a local fix, not a red `check` and a whole new queue wait. Fail-open when it can't run here."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.top = pathlib.Path(self.tmp.name)
        (self.top / "scripts").mkdir()
        (self.top / "scripts" / "format-changed.mjs").write_text("// stub\n")
        (self.top / "node_modules" / "@biomejs" / "biome").mkdir(parents=True)
        self.calls = []

    def run_preflight(self, check=None, merge_base=(0, "base123\n"), raises=None, committed=""):
        """board.format_preflight with git and node faked: `check` is the node call's (returncode, stdout, stderr)."""
        def run(args, **kw):
            self.calls.append(args)
            if args[:2] == ["git", "rev-parse"]:
                return mock.Mock(returncode=0, stdout=f"{self.top}\n", stderr="")
            if args[:2] == ["git", "merge-base"]:
                return mock.Mock(returncode=merge_base[0], stdout=merge_base[1], stderr="")
            if args[:2] == ["git", "diff"]:
                self.assertEqual(args[-2:], ["base123", "HEAD"])
                return mock.Mock(returncode=0, stdout=committed, stderr="")
            if args[0] == "node":
                if raises:
                    raise raises
                code, out, err = check
                return mock.Mock(returncode=code, stdout=out, stderr=err)
            raise AssertionError(f"unexpected subprocess {args}")

        err = io.StringIO()
        with mock.patch.object(board.subprocess, "run", run), contextlib.redirect_stderr(err):
            got = board.format_preflight()
        return got, err.getvalue()

    def node_calls(self):
        return [c for c in self.calls if c[0] == "node"]

    def test_formatted_branch_passes_against_the_merge_base(self):
        got, err = self.run_preflight(check=(0, "format-changed: 3 changed file(s) checked, all formatted\n", ""))
        self.assertIsNone(got)
        self.assertEqual(err, "")
        self.assertEqual(self.node_calls(), [["node", str(self.top / "scripts" / "format-changed.mjs"), "--check",
                                              "--base", "base123"]])
        self.assertIn(["git", "merge-base", "origin/main", "HEAD"], self.calls)

    def test_unformatted_files_refuse_with_the_list_and_the_fix(self):
        msg = "format-changed: 1 file this branch changes is not formatted (Biome, biome.json):\n  tools/x.mjs\n"
        got, _ = self.run_preflight(check=(1, "", msg), committed="tools/x.mjs\ntools/board.py\n")
        self.assertIn("tools/x.mjs", got)
        self.assertIn("npm run format", got)
        self.assertIn("--skip-format-check", got)

    def test_only_uncommitted_or_untracked_misses_warn_but_open(self):
        # e.g. flaky.json, which an e2e run leaves in the worktree and .gitignore doesn't cover: CI never sees it.
        msg = "format-changed: 1 file this branch changes is not formatted (Biome, biome.json):\n  flaky.json\n"
        got, err = self.run_preflight(check=(1, "", msg), committed="tools/board.py\n")
        self.assertIsNone(got)
        self.assertIn("flaky.json", err)
        self.assertIn("CI won't see them", err)

    def test_a_committed_file_biome_cannot_parse_refuses(self):
        got, _ = self.run_preflight(check=(1, "", "format-changed: tools/y.mjs: Expected an expression\n"),
                                    committed="tools/y.mjs\n")
        self.assertIn("  tools/y.mjs", got)

    def test_mixed_names_only_the_committed_file(self):
        msg = "format-changed: 2 files this branch changes are not formatted (Biome, biome.json):\n  flaky.json\n  tools/x.mjs\n"
        got, _ = self.run_preflight(check=(1, "", msg), committed="tools/x.mjs\n")
        self.assertIn("branch's commits:\n  tools/x.mjs\n", got)

    def test_missing_node_modules_warns_and_lets_it_open(self):
        (self.top / "node_modules" / "@biomejs" / "biome").rmdir()
        got, err = self.run_preflight()
        self.assertIsNone(got)
        self.assertIn("format check skipped", err)
        self.assertEqual(self.node_calls(), [])

    def test_no_merge_base_warns_and_lets_it_open(self):
        got, err = self.run_preflight(merge_base=(1, ""))
        self.assertIsNone(got)
        self.assertIn("git fetch origin", err)
        self.assertEqual(self.node_calls(), [])

    def test_a_script_error_is_not_a_verdict(self):
        got, err = self.run_preflight(check=(2, "", "format-changed: base is not a commit here\n"))
        self.assertIsNone(got)
        self.assertIn("exited 2", err)

    def test_no_node_or_a_timeout_lets_it_open(self):
        for exc in (FileNotFoundError("node"), board.subprocess.TimeoutExpired("node", 180)):
            got, err = self.run_preflight(raises=exc)
            self.assertIsNone(got)
            self.assertIn("format check skipped", err)

    def test_pr_open_stops_before_any_github_call_on_a_miss(self):
        def gh(*a, **k):
            raise AssertionError("no GitHub call before the format check passes")

        branch = mock.Mock(returncode=0, stdout="agent/1135-x\n", stderr="")
        args = argparse.Namespace(number=1135, title="t", body="b", part=True, skip_format_check=False)
        with mock.patch.object(board.subprocess, "run", lambda *a, **k: branch), mock.patch.object(board, "gh", gh), \
                mock.patch.object(board, "format_preflight", lambda: "pr-open: CI's `check` would fail"):
            with self.assertRaises(SystemExit) as e:
                board.cmd_pr_open(args)
        self.assertIn("would fail", str(e.exception.code))

    def test_skip_flag_opens_without_the_check(self):
        branch = mock.Mock(returncode=0, stdout="agent/1135-x\n", stderr="")
        opened = []

        def gh(method, path, body=None, ok404=False):
            if method == "GET" and path.endswith("/issues/1135"):
                return {"number": 1135, "labels": [{"name": "lane:platform"}]}
            if method == "GET" and "/pulls?" in path:
                return []
            if method == "POST" and path.endswith("/pulls"):
                opened.append(body)
                return {"number": 9, "html_url": "https://example.test/pull/9"}
            return None

        def preflight():
            raise AssertionError("--skip-format-check must not run the check")

        args = argparse.Namespace(number=1135, title="t", body="b", part=True, skip_format_check=True)
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), \
                mock.patch.object(board.subprocess, "run", lambda *a, **k: branch), mock.patch.object(board, "gh", gh), \
                mock.patch.object(board, "format_preflight", preflight), \
                mock.patch.object(board, "comment", lambda n, text: None), \
                mock.patch.object(board, "set_labels", lambda *a, **k: None), contextlib.redirect_stdout(io.StringIO()):
            board.cmd_pr_open(args)
        self.assertEqual(len(opened), 1)

    def test_parser_has_the_skip_flag(self):
        with mock.patch.object(sys, "argv", ["board.py", "pr-open", "5", "--title", "t", "--body", "b",
                                             "--skip-format-check"]), \
                mock.patch.object(board, "cmd_pr_open", lambda a: self.calls.append(a.skip_format_check)):
            board.main()
        self.assertEqual(self.calls, [True])


class PrOpenLocalGate(unittest.TestCase):
    """#1802: pr-open runs CI's fast gate (format, lint, build) and pushes only when it is green; a red gate exits
    non-zero before any push or GitHub call. --skip-local-gate REASON pushes anyway and writes the reason on the PR."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.top = pathlib.Path(self.tmp.name)
        (self.top / "node_modules").mkdir()
        self.calls, self.opened = [], []

    def fake_run(self, red=None, dirty=""):
        """subprocess.run with git and npm faked: `red` names the gate step ("lint", "build") that fails."""
        def run(args, **kw):
            self.calls.append(args)
            if args[:2] == ["git", "rev-parse"]:
                out = "agent/1802-x\n" if "--abbrev-ref" in args else f"{self.top}\n"
                return mock.Mock(returncode=0, stdout=out, stderr="")
            if args[:2] == ["git", "status"]:
                return mock.Mock(returncode=0, stdout=dirty, stderr="")
            if args[:2] == ["git", "push"]:
                return mock.Mock(returncode=0, stdout="", stderr="")
            if args[:2] == ["npm", "run"]:
                if args[2] == red:
                    return mock.Mock(returncode=1, stdout="", stderr=f"x.ts\n  1:1  error  {red} is red\n")
                return mock.Mock(returncode=0, stdout="ok", stderr="")
            raise AssertionError(f"unexpected subprocess {args}")
        return run

    def gh(self, method, path, body=None, ok404=False):
        if not any(c[:2] == ["git", "push"] for c in self.calls):
            raise AssertionError("no GitHub call before the push")
        if method == "GET" and path.endswith("/issues/1802"):
            return {"number": 1802, "labels": [{"name": "lane:platform"}]}
        if method == "GET" and "/pulls?" in path:
            return []
        if method == "POST" and path.endswith("/pulls"):
            self.opened.append(body)
            return {"number": 9, "html_url": "https://example.test/pull/9"}
        return None

    def pr_open(self, red=None, skip=None, dirty=""):
        args = argparse.Namespace(number=1802, title="t", body="b", part=False, skip_format_check=False,
                                  skip_local_gate=skip)
        err = io.StringIO()
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), \
                mock.patch.object(board.subprocess, "run", self.fake_run(red, dirty)), \
                mock.patch.object(board, "gh", self.gh), mock.patch.object(board, "format_preflight", lambda: None), \
                mock.patch.object(board, "comment", lambda n, text: None), \
                mock.patch.object(board, "set_labels", lambda *a, **k: None), \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(err):
            board.cmd_pr_open(args)
        return err.getvalue()

    def pushes(self):
        return [c for c in self.calls if c[:2] == ["git", "push"]]

    def npm_steps(self):
        return [c[2] for c in self.calls if c[:2] == ["npm", "run"]]

    def test_gate_red_on_lint_refuses_with_its_output_and_pushes_nothing(self):
        with self.assertRaises(SystemExit) as e:
            self.pr_open(red="lint")
        msg = str(e.exception.code)
        self.assertIn("`npm run lint` failed", msg)
        self.assertIn("lint is red", msg)
        self.assertIn("--skip-local-gate", msg)
        self.assertEqual(self.pushes(), [])
        self.assertEqual(self.opened, [])
        self.assertEqual(self.npm_steps(), ["lint"])  # stops at the first red: no build

    def test_gate_red_on_build_pushes_nothing_and_names_uncommitted_changes(self):
        with self.assertRaises(SystemExit) as e:
            self.pr_open(red="build", dirty=" M packages/core/src/x.ts\n")
        self.assertIn("`npm run build` failed", str(e.exception.code))
        self.assertIn("uncommitted changes", str(e.exception.code))
        self.assertEqual(self.pushes(), [])

    def test_a_format_miss_stops_before_lint(self):
        args = argparse.Namespace(number=1802, title="t", body="b", part=False, skip_format_check=False,
                                  skip_local_gate=None)
        with mock.patch.object(board.subprocess, "run", self.fake_run()), \
                mock.patch.object(board, "format_preflight", lambda: "pr-open: CI's `check` would fail its format"):
            with self.assertRaises(SystemExit):
                board.cmd_pr_open(args)
        self.assertEqual(self.npm_steps(), [])
        self.assertEqual(self.pushes(), [])

    def test_gate_green_runs_lint_then_build_then_pushes_then_opens(self):
        self.pr_open()
        self.assertEqual(self.npm_steps(), ["lint", "build"])
        self.assertEqual(self.pushes(), [["git", "push", "-u", "origin", "HEAD"]])
        self.assertEqual(len(self.opened), 1)
        self.assertNotIn("Local gate skipped", self.opened[0]["body"])

    def test_skip_local_gate_pushes_without_the_gate_and_writes_the_reason_on_the_pr(self):
        self.pr_open(red="lint", skip="main is red on lint, fixed in #1800")
        self.assertEqual(self.npm_steps(), [])
        self.assertEqual(len(self.pushes()), 1)
        self.assertIn("**Local gate skipped** (`pr-open --skip-local-gate`): main is red on lint, fixed in #1800",
                      self.opened[0]["body"])

    def test_skip_local_gate_on_an_open_pr_comments_the_reason_on_it(self):
        comments = []
        gh = self.gh

        def gh_existing(method, path, body=None, ok404=False):
            if method == "GET" and "/pulls?" in path:
                return [{"number": 9, "html_url": "https://example.test/pull/9"}]
            return gh(method, path, body, ok404)

        args = argparse.Namespace(number=1802, title="t", body="b", part=False, skip_format_check=False,
                                  skip_local_gate="flaky build cache")
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), \
                mock.patch.object(board.subprocess, "run", self.fake_run()), mock.patch.object(board, "gh", gh_existing), \
                mock.patch.object(board, "comment", lambda n, text: comments.append((n, text))), \
                mock.patch.object(board, "set_labels", lambda *a, **k: None), contextlib.redirect_stdout(io.StringIO()):
            board.cmd_pr_open(args)
        self.assertEqual(self.opened, [])
        self.assertIn((9, "**Local gate skipped** (`pr-open --skip-local-gate`) for this push: flaky build cache"),
                      comments)

    def test_skip_local_gate_needs_a_reason(self):
        with self.assertRaises(SystemExit) as e:
            self.pr_open(skip="  ")
        self.assertIn("needs a reason", str(e.exception.code))
        self.assertEqual(self.pushes(), [])
        with mock.patch.object(sys, "argv", ["board.py", "pr-open", "5", "--title", "t", "--body", "b",
                                             "--skip-local-gate"]), contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit):
                board.main()

    def test_a_failed_push_opens_no_pr(self):
        run = self.fake_run()

        def failing_push(args, **kw):
            if args[:2] == ["git", "push"]:
                self.calls.append(args)
                return mock.Mock(returncode=1, stdout="", stderr="rejected (non-fast-forward)")
            return run(args, **kw)

        args = argparse.Namespace(number=1802, title="t", body="b", part=False, skip_format_check=False,
                                  skip_local_gate=None)
        with mock.patch.object(board.subprocess, "run", failing_push), \
                mock.patch.object(board, "format_preflight", lambda: None), \
                mock.patch.object(board, "gh", self.gh), contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as e:
                board.cmd_pr_open(args)
        self.assertIn("non-fast-forward", str(e.exception.code))
        self.assertEqual(self.opened, [])

    def test_no_node_modules_warns_and_still_pushes(self):
        (self.top / "node_modules").rmdir()
        err = self.pr_open()
        self.assertIn("lint and build skipped", err)
        self.assertEqual(len(self.pushes()), 1)

    def test_the_gate_is_ci_check_s_own_steps_in_fail_fast_order(self):
        """FAST_GATE's commands are check's `run:` lines, and check runs format, then lint, before the build."""
        ci = (pathlib.Path(board.__file__).resolve().parent.parent / ".github" / "workflows" / "ci.yml").read_text()
        check = ci.split("\n  check:\n", 1)[1].split("\n  plan:\n", 1)[0]
        runs = [line.strip()[len("- run: "):] for line in check.splitlines() if line.strip().startswith("- run: ")]
        for _, cmd, _ in board.FAST_GATE:
            self.assertIn(" ".join(cmd), runs)
        fmt = check.index("npm run format:check")
        lint, build = check.index("- run: npm run lint"), check.index("- run: npm run build")
        self.assertLess(fmt, lint)
        self.assertLess(lint, build)
        self.assertEqual([n for n, _, _ in board.FAST_GATE], ["lint", "build"])


def gh_out(status: int, body: str = "", etag: str | None = None, remaining: int = 4000, reset: int = 2_000_000_000) -> str:
    """What `gh api -i` prints: a status line, CRLF headers, a blank line, the body."""
    head = [f"HTTP/1.1 {status} {'OK' if status == 200 else 'Not Modified'}", f"X-Ratelimit-Remaining: {remaining}\r",
            f"X-Ratelimit-Reset: {reset}\r"] + ([f"Etag: {etag}\r"] if etag else [])
    return "\n".join(head) + "\n\r\n" + body


class RestQuota(unittest.TestCase):
    """#1605: ETag reuse, the call log, polling backoff and the low-quota refusal, with the gh CLI stubbed."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        env = mock.patch.dict(os.environ, {"INSPA_REPO": "o/r", "INSPA_BOARD_CACHE": self.tmp.name, "AGENT_ID": "t-1"})
        env.start()
        self.addCleanup(env.stop)
        quota = mock.patch.dict(board.QUOTA, {"remaining": None, "reset": None, "warned": False})
        quota.start()
        self.addCleanup(quota.stop)
        buckets = mock.patch.dict(board.TOKENS, clear=True)
        buckets.start()
        self.addCleanup(buckets.stop)
        self.calls, self.replies, self.sleeps = [], [], []

    def run_stub(self, args, input=None, capture_output=True, text=True):
        self.calls.append(args)
        rc, out, err = self.replies.pop(0)
        return mock.Mock(returncode=rc, stdout=out, stderr=err)

    def call(self, *a, **k):
        with mock.patch.object(board.subprocess, "run", self.run_stub), \
                mock.patch.object(board.time, "sleep", self.sleeps.append), \
                contextlib.redirect_stderr(io.StringIO()) as err:
            out = board.gh(*a, **k)
        self.err = err.getvalue()
        return out

    def test_second_get_sends_the_etag_and_a_304_returns_the_cached_body(self):
        self.replies = [(0, gh_out(200, '{"n": 1}', etag='W/"abc"'), ""), (1, gh_out(304, etag='"abc"'), "gh: HTTP 304")]
        self.assertEqual(self.call("GET", "repos/o/r/issues/1"), {"n": 1})
        self.assertNotIn("If-None-Match", " ".join(self.calls[0]))
        self.assertEqual(self.call("GET", "repos/o/r/issues/1"), {"n": 1})
        self.assertIn('If-None-Match: W/"abc"', self.calls[1])
        log = [json.loads(line) for line in pathlib.Path(self.tmp.name, "calls.jsonl").read_text().splitlines()]
        self.assertEqual([(r["endpoint"], r["status"], r["agent"]) for r in log],
                         [("issues/{n}", 200, "t-1"), ("issues/{n}", 304, "t-1")])

    def test_writes_send_no_etag_and_other_paths_have_their_own(self):
        self.replies = [(0, gh_out(200, "[]", etag='"one"'), ""), (0, gh_out(201, '{"id": 3}'), ""),
                        (0, gh_out(200, "[]", etag='"two"'), "")]
        self.call("GET", "repos/o/r/issues/1/comments")
        self.assertEqual(self.call("POST", "repos/o/r/issues/1/comments", {"body": "x"}), {"id": 3})
        self.call("GET", "repos/o/r/issues/2/comments")
        self.assertFalse(any("If-None-Match" in a for a in self.calls[1] + self.calls[2]))

    def test_errors_keep_their_message_and_404_still_reads_as_none(self):
        self.replies = [(1, gh_out(404, '{"message": "Not Found"}'), "gh: Not Found (HTTP 404)")]
        self.assertIsNone(self.call("GET", "repos/o/r/issues/9", ok404=True))
        self.replies = [(1, gh_out(422, '{"message": "bad"}'), "gh: Validation Failed (HTTP 422)")]
        with self.assertRaisesRegex(RuntimeError, "Validation Failed"):
            self.call("POST", "repos/o/r/issues", {"title": "x"})

    def test_under_100_waits_for_the_reset_before_the_next_call(self):
        reset = int(board.time.time()) + 120
        self.replies = [(0, gh_out(200, "{}", remaining=50, reset=reset), ""), (0, gh_out(200, "{}"), "")]
        self.call("GET", "repos/o/r/issues/1")
        self.assertEqual(self.sleeps, [])
        self.call("GET", "repos/o/r/issues/2")
        self.assertEqual(len(self.sleeps), 1)
        self.assertTrue(115 <= self.sleeps[0] <= 122, self.sleeps)
        self.assertIn("waiting", self.err)

    def test_rate_limited_403_waits_for_the_reset_and_retries(self):
        reset = int(board.time.time()) + 60
        self.replies = [(1, gh_out(403, '{"message": "API rate limit exceeded"}', remaining=0, reset=reset),
                         "gh: API rate limit exceeded (HTTP 403)"), (0, gh_out(200, '{"ok": 1}'), "")]
        self.assertEqual(self.call("GET", "repos/o/r/issues/1"), {"ok": 1})
        self.assertEqual(len(self.sleeps), 1)

    def test_under_500_polling_commands_refuse_and_single_reads_go_on(self):
        rl = json.dumps({"resources": {"core": {"remaining": 450, "reset": 2_000_000_000}}})
        self.replies = [(0, gh_out(200, rl, remaining=450), "")]
        ran = []
        with mock.patch.object(sys, "argv", ["board.py", "pr-wait", "40"]), \
                mock.patch.object(board, "cmd_pr_wait", ran.append), \
                mock.patch.object(board.subprocess, "run", self.run_stub), self.assertRaises(SystemExit) as e:
            board.main()
        self.assertIn("450", str(e.exception))
        self.assertIn("refuses", str(e.exception))
        self.assertEqual(ran, [])
        self.replies = [(0, gh_out(200, '{"n": 1}', remaining=440), "")]
        self.assertEqual(self.call("GET", "repos/o/r/issues/1"), {"n": 1})  # a single read is not refused

    def test_above_500_polling_commands_run(self):
        rl = json.dumps({"resources": {"core": {"remaining": 900, "reset": 2_000_000_000}}})
        self.replies = [(0, gh_out(200, rl), "")]
        ran = []
        with mock.patch.object(sys, "argv", ["board.py", "pr-merge", "40"]), \
                mock.patch.object(board, "cmd_pr_merge", ran.append), \
                mock.patch.object(board.subprocess, "run", self.run_stub):
            board.main()
        self.assertEqual(len(ran), 1)

    def wait(self, pending_polls, minutes=60, quota_after=None):
        clock = [1000.0]
        states = iter([{"check": "in_progress"}] * pending_polls + [{**{k: "success" for k in board.REQUIRED_CHECKS}, "e2e (1)": "success"}])

        def checks(sha):
            if quota_after is not None and len(self.sleeps) >= quota_after:
                board.QUOTA["remaining"] = 300
            return next(states)

        def sleep(s):
            self.sleeps.append(s)
            clock[0] += s
        with mock.patch.object(board, "checks_of", checks), mock.patch.object(board.time, "time", lambda: clock[0]), \
                mock.patch.object(board.time, "sleep", sleep), contextlib.redirect_stderr(io.StringIO()) as err:
            out = board.wait_head(40, minutes, sha="abc")
        self.err = err.getvalue()
        return out

    def test_polling_backs_off_30s_2min_5min(self):
        self.assertEqual(board.verdict(self.wait(8)[1])[0], "GREEN")
        self.assertEqual(self.sleeps, [30, 30, 120, 120, 120, 300, 300, 300])

    def test_polling_stops_at_the_time_limit(self):
        head, c = self.wait(100, minutes=10)
        self.assertEqual(board.verdict(c)[0], "PENDING")
        self.assertEqual(sum(self.sleeps), 600)
        self.assertEqual(self.sleeps[-1], 600 - 30 - 30 - 120 - 120 - 120)

    def test_polling_stops_when_the_quota_drops_under_500(self):
        head, c = self.wait(100, quota_after=2)
        self.assertEqual(board.verdict(c)[0], "PENDING")
        self.assertEqual(self.sleeps, [30, 30])
        self.assertIn("stopped polling", self.err)

    def test_api_calls_names_the_top_callers(self):
        log = pathlib.Path(self.tmp.name, "calls.jsonl")
        ts = board.now().strftime("%Y-%m-%dT%H:%M:%SZ")
        rows = [("pr-wait", "commits/{sha}/check-runs", 200)] * 3 + [("list", "issues", 304)]
        log.write_text("".join(json.dumps({"ts": ts, "cmd": c, "method": "GET", "endpoint": e, "status": s}) + "\n"
                               for c, e, s in rows))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            board.cmd_api_calls(argparse.Namespace(hours=1, top=5))
        self.assertIn("4 REST calls", out.getvalue())
        self.assertIn("304s (free): 1", out.getvalue())
        self.assertRegex(out.getvalue(), r"3  pr-wait")
        self.assertRegex(out.getvalue(), r"3  GET commits/\{sha\}/check-runs")

    # ---- part 2
    def test_a_low_token_does_not_hold_up_calls_while_another_has_room(self):
        # 12 Dec 22:15-22:18, measured: the proxy answered the same endpoints from two tokens (200 and 2000 used).
        r1, r2 = int(board.time.time()) + 120, int(board.time.time()) + 600
        self.replies = [(0, gh_out(200, "{}", remaining=4800, reset=r2), ""),
                        (0, gh_out(200, "{}", remaining=50, reset=r1), ""),
                        (0, gh_out(200, "{}", remaining=60, reset=r2 + 1), ""),  # the second token, 1 s apart
                        (0, gh_out(200, "{}"), "")]
        self.call("GET", "repos/o/r/issues/1")
        self.call("GET", "repos/o/r/commits/" + "a" * 40 + "/check-runs")
        self.call("GET", "repos/o/r/issues/2")  # the last call said 50, but the other token had 4800: no wait
        self.assertEqual(self.sleeps, [])
        self.assertEqual(len(board.read_tokens()), 2)
        self.call("GET", "repos/o/r/issues/3")  # every token seen is under 100: wait for the earliest reset
        self.assertEqual(len(self.sleeps), 1)
        self.assertTrue(115 <= self.sleeps[0] <= 122, self.sleeps)

    def test_a_rate_limited_403_retries_at_once_when_another_token_has_room(self):
        reset = int(board.time.time()) + 600
        pathlib.Path(self.tmp.name, "quota.json").write_text(
            json.dumps({str(reset + 900): {"remaining": 3000, "reset": reset + 900}}))
        self.replies = [(1, gh_out(403, '{"message": "API rate limit exceeded"}', remaining=0, reset=reset),
                         "gh: API rate limit exceeded (HTTP 403)"), (0, gh_out(200, '{"ok": 1}', reset=reset + 900), "")]
        self.assertEqual(self.call("GET", "repos/o/r/issues/1"), {"ok": 1})
        self.assertEqual(self.sleeps, [])

    def test_a_second_rate_limited_403_waits_for_that_replys_reset(self):
        reset = int(board.time.time()) + 600
        pathlib.Path(self.tmp.name, "quota.json").write_text(
            json.dumps({str(reset + 900): {"remaining": 3000, "reset": reset + 900}}))
        limited = (1, gh_out(403, '{"message": "API rate limit exceeded"}', remaining=0, reset=reset),
                   "gh: API rate limit exceeded (HTTP 403)")
        self.replies = [limited, limited, (0, gh_out(200, '{"ok": 1}', reset=reset + 900), "")]
        self.assertEqual(self.call("GET", "repos/o/r/issues/1"), {"ok": 1})
        self.assertEqual(len(self.sleeps), 1)
        self.assertTrue(595 <= self.sleeps[0] <= 602, self.sleeps)
        self.assertIn("waiting", self.err)
        self.assertEqual(len(self.calls), 3)

    def test_the_next_run_knows_the_quota_before_its_first_call(self):
        reset = int(board.time.time()) + 120
        self.replies = [(0, gh_out(200, "{}", remaining=60, reset=reset), "")]
        self.call("GET", "repos/o/r/issues/1")
        saved = json.loads(pathlib.Path(self.tmp.name, "quota.json").read_text())
        self.assertEqual(saved, {str(reset): {"remaining": 60, "reset": reset}})
        board.TOKENS.clear()  # a new board.py process
        board.QUOTA.update(remaining=None, reset=None)
        self.replies = [(0, gh_out(200, "{}"), "")]
        self.call("GET", "repos/o/r/issues/2")
        self.assertEqual(len(self.sleeps), 1)  # waited before its first call, from quota.json
        self.assertIn("waiting", self.err)

    def test_an_expired_window_in_quota_json_is_ignored(self):
        old = int(board.time.time()) - 5
        pathlib.Path(self.tmp.name, "quota.json").write_text(json.dumps({str(old): {"remaining": 10, "reset": old}}))
        self.replies = [(0, gh_out(200, "{}"), "")]
        self.call("GET", "repos/o/r/issues/2")
        self.assertEqual(self.sleeps, [])

    def test_polling_refuses_only_when_every_token_seen_is_under_500(self):
        def run(saved_remaining):
            board.TOKENS.clear()
            board.QUOTA.update(remaining=None, reset=None)
            pathlib.Path(self.tmp.name, "quota.json").write_text(
                json.dumps({"1999999000": {"remaining": saved_remaining, "reset": 1_999_999_000}}))
            rl = json.dumps({"resources": {"core": {"remaining": 450, "reset": 2_000_000_000}}})
            self.replies = [(0, gh_out(200, rl, remaining=450), "")]
            ran = []
            with mock.patch.object(sys, "argv", ["board.py", "pr-wait", "40"]), \
                    mock.patch.object(board, "cmd_pr_wait", ran.append), \
                    mock.patch.object(board.subprocess, "run", self.run_stub):
                try:
                    board.main()
                except SystemExit as e:
                    return ran, str(e)
            return ran, ""
        ran, why = run(300)  # /rate_limit's token at 450, the other one an earlier run saw at 300
        self.assertEqual(ran, [])
        self.assertIn("450", why)
        self.assertIn("every token seen", why)
        ran, why = run(3000)  # the other token has room: polling goes on
        self.assertEqual((len(ran), why), (1, ""))

    def test_raw_gh_calls_are_logged_and_guarded(self):
        self.replies = [(0, '{"data": {}}', ""), (0, "diff --git a b", ""), (0, "log line", "")]
        with mock.patch.object(board.subprocess, "run", self.run_stub), contextlib.redirect_stdout(io.StringIO()):
            board.graphql("query { viewer { login } }")
            board.cmd_pr_diff(argparse.Namespace(number=40))
            self.assertEqual(board.job_log(7), "log line")
        log = [json.loads(line) for line in pathlib.Path(self.tmp.name, "calls.jsonl").read_text().splitlines()]
        self.assertEqual([(r["method"], r["endpoint"]) for r in log],
                         [("POST", "graphql"), ("GET", "pulls/{n}"), ("GET", "actions/jobs/{n}/logs")])

    def test_api_calls_reports_the_peak_use_per_token(self):
        log = pathlib.Path(self.tmp.name, "calls.jsonl")
        ts = board.now().strftime("%Y-%m-%dT%H:%M:%SZ")
        # The 12 Dec 22:15 readings: one token resets at 22:54:02/03, the other at 22:53:01.
        rows = [(1797116043, 1987), (1797116042, 2020), (1797115981, 206), (1797115981, None)]
        log.write_text("".join(json.dumps({"ts": ts, "cmd": "pr-wait", "method": "GET", "endpoint": "x", "status": 200,
                                           "reset": str(r), "used": u, "limit": "5000"}) + "\n" for r, u in rows))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            board.cmd_api_calls(argparse.Namespace(hours=1, top=5))
        self.assertRegex(out.getvalue(), r"reset 22:54:03Z\s+2020/5000 \(40%\)")
        self.assertRegex(out.getvalue(), r"reset 22:53:01Z\s+206/5000 \(4%\)")
        self.assertLess(out.getvalue().index("22:54:03Z"), out.getvalue().index("22:53:01Z"))

    def test_status_lane_leaves_the_runs_rest_numbers_in_a_hidden_line(self):
        log = pathlib.Path(self.tmp.name, "calls.jsonl")
        ts = board.now().strftime("%Y-%m-%dT%H:%M:%SZ")
        rows = [("pr-merge", 200, "2020", "1797116042")] * 2 + [("list", 304, "206", "1797115981"),
                                                                ("claim", 200, "210", "1797115981")]
        log.write_text("".join(json.dumps({"ts": ts, "cmd": c, "method": "GET", "endpoint": "x", "status": st,
                                           "used": u, "limit": "5000", "reset": r}) + "\n" for c, st, u, r in rows))
        status = {"number": 1, "body": "top\n\n<!-- lane:platform -->\nold\n<!-- /lane:platform -->\n", "labels": []}
        sent = []
        with mock.patch.object(board, "status_issue", lambda: status), \
                mock.patch.object(board, "gh", lambda m, p, body=None, **k: sent.append(body)), \
                contextlib.redirect_stdout(io.StringIO()):
            board.cmd_status_lane(argparse.Namespace(lane="platform", text="All green."))
        body = sent[0]["body"]
        self.assertIn("All green.\n<!-- rest-calls (#1605) last 1 h on this machine: 3 counted, 1 free 304s; "
                      "top: pr-merge 2, claim 1; peak used per token: reset 22:54:02Z 2020/5000, reset 22:53:01Z 210/5000 -->\n"
                      "<!-- /lane:platform -->", body)
        self.assertNotIn("old", body)

    def test_status_lane_with_no_log_adds_nothing(self):
        status = {"number": 1, "body": "", "labels": []}
        sent = []
        with mock.patch.object(board, "status_issue", lambda: status), \
                mock.patch.object(board, "gh", lambda m, p, body=None, **k: sent.append(body)), \
                contextlib.redirect_stdout(io.StringIO()):
            board.cmd_status_lane(argparse.Namespace(lane="kit", text="Paused."))
        self.assertIn("Paused.\n<!-- /lane:kit -->", sent[0]["body"])
        self.assertNotIn("rest-calls", sent[0]["body"])

    def test_endpoint_shapes(self):
        self.assertEqual(board.endpoint_of("repos/o/r/commits/" + "a" * 40 + "/check-runs?per_page=100"),
                         "commits/{sha}/check-runs")
        self.assertEqual(board.endpoint_of("repos/o/r/issues/12/comments"), "issues/{n}/comments")


if __name__ == "__main__":
    unittest.main()


# #1737: ci.yml merge_group runs as the actions API listed them on 12 Dec 02:2x UTC (trimmed to the fields the sweep
# reads), and the queue refs that existed then: 23 runs queued or running, only 5 for live groups.
_RECORDED_RUNS = """
48918114808 queued pr-1562-1221ebb0eb23b88080ff5f130f8db1d061598219
48918110678 queued pr-1550-e326b53bf2e11dcbc9b65fe21145e3b134dc7232
48918108793 queued pr-1625-3f48999c30a644e8a1902a1ee3ab88fcde85cf31
48918106924 queued pr-1568-ea50e390cab6038613d1b701ffcf060771188045
48917805228 queued pr-1566-ffbdb26cad50a08003a881db7e20b6025154946e
48917801632 queued pr-1625-a61b2669ac7a987027c61b5cbea643b2d36ba79d
48917799680 queued pr-1568-38aa8c2f433717ee546bd28dd7272d2f6b06edba
48918112791 in_progress pr-1566-584548bf1d362ca883263a843a1995f143c3b569
48917803670 in_progress pr-1550-77489f6067fd5f97a9e0bcb6767d0f2bf646d32d
48917798021 in_progress pr-1626-ea50e390cab6038613d1b701ffcf060771188045
48917685097 in_progress pr-1566-bb246f27651dafdc85be9a129f01bc8f4e63b3f1
48917465492 in_progress pr-1550-eb2f5e61c254f8526d60275e56fb3efa1d38fdd4
48917463671 in_progress pr-1625-fa5208b037190d38f77d1823de8e834cf1f72bf9
48917461997 in_progress pr-1568-7ffb2645531cda97e121827a275554cece031f8c
48917460124 in_progress pr-1626-ea044920ca2a29051d30b96df0a360631bcb0cbe
48917458705 in_progress pr-1633-ea50e390cab6038613d1b701ffcf060771188045
48917417129 in_progress pr-1614-7cd824471f902131820deee79ba1a8e7d8633f03
48917358660 in_progress pr-1562-a93147873919076db588731c68f455d0a342cb70
48917356829 in_progress pr-1566-ed3b8a1f756f8ad5b5d4d8f7eb5ce38c31d139c5
48916968623 in_progress pr-1550-1e8323a511a9eccc3196e954f4ce25ac5a4e4c7d
48916725261 in_progress pr-1568-f59268e5e4efb907a01aab82a2ac902c5d1ceded
48916721587 in_progress pr-1633-8bdd32f326fb27233b9b67a6de7cbb3dbfe0bd93
48916593883 in_progress pr-1625-6d0c65a5f480aff47df4e32bf0a281b74223b42c
"""
RECORDED_RUNS = [{"id": int(i), "status": st, "conclusion": None, "event": "merge_group",
                  "head_branch": f"gh-readonly-queue/main/{b}"} for i, st, b in
                 (line.split() for line in _RECORDED_RUNS.strip().splitlines())]
RECORDED_LIVE = [{"ref": f"refs/heads/gh-readonly-queue/main/{b}"} for b in (
    "pr-1550-e326b53bf2e11dcbc9b65fe21145e3b134dc7232", "pr-1562-1221ebb0eb23b88080ff5f130f8db1d061598219",
    "pr-1566-584548bf1d362ca883263a843a1995f143c3b569", "pr-1568-ea50e390cab6038613d1b701ffcf060771188045",
    "pr-1625-3f48999c30a644e8a1902a1ee3ab88fcde85cf31")]
LIVE_IDS = {48918110678, 48918114808, 48918112791, 48918106924, 48918108793}


class StaleGroupSweep(unittest.TestCase):
    """#1737: board.py cancels merge-group runs whose group is gone, leaves live groups alone, within the REST quota."""

    def sweep(self, runs=None, refs=None, left=4000, cancel_error=None, **kw):
        calls = []
        runs = RECORDED_RUNS if runs is None else runs
        refs = RECORDED_LIVE if refs is None else refs

        def gh(method, path, body=None, ok404=False):
            calls.append((method, path))
            if path == "rate_limit":
                if isinstance(left, Exception):
                    raise left
                return {"resources": {"core": {"remaining": left}}}
            if method == "GET" and "/actions/workflows/ci.yml/runs?event=merge_group" in path:
                return {"workflow_runs": runs}
            if method == "GET" and path.endswith("/git/matching-refs/heads/gh-readonly-queue?per_page=100"):
                if isinstance(refs, Exception):
                    raise refs
                return refs
            if method == "POST" and path.endswith("/cancel"):
                if cancel_error and cancel_error in path:
                    raise RuntimeError("gh api POST: HTTP 409 Cannot cancel a workflow run that is completed.")
                return None
            raise AssertionError(f"unexpected gh {method} {path}")

        out = io.StringIO()
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), mock.patch.object(board, "gh", gh), \
                contextlib.redirect_stdout(out):
            done = board.sweep_stale_groups(**kw)
        cancelled = [int(p.split("/")[-2]) for m, p in calls if m == "POST"]
        return done, cancelled, calls, out.getvalue()

    def test_recorded_queue_cancels_the_18_gone_groups_and_no_live_one(self):
        done, cancelled, calls, out = self.sweep()
        self.assertEqual(len(cancelled), 18)
        self.assertEqual(set(cancelled), {r["id"] for r in RECORDED_RUNS} - LIVE_IDS)
        self.assertFalse(set(cancelled) & LIVE_IDS)
        self.assertEqual(sorted(done), sorted(cancelled))
        # REST budget: one runs list and one refs call, then one cancel per stale run; rate_limit is free.
        reads = [(m, p) for m, p in calls if m == "GET" and p != "rate_limit"]
        self.assertEqual(len(reads), 2)
        self.assertLess(calls.index(reads[0]), calls.index(reads[1]))  # runs first, then refs
        self.assertIn("/actions/workflows/ci.yml/runs?", reads[0][1])
        self.assertIn("cancelled 18 for gone groups", out)

    def test_dry_run_cancels_nothing(self):
        done, cancelled, _, out = self.sweep(dry_run=True)
        self.assertEqual(cancelled, [])
        self.assertEqual(len(done), 18)
        self.assertIn("would cancel 18", out)

    def test_completed_runs_and_other_events_are_left_alone(self):
        runs = [dict(RECORDED_RUNS[4], status="completed", conclusion="failure"),
                dict(RECORDED_RUNS[5], event="pull_request"),
                dict(RECORDED_RUNS[6], head_branch="agent/40-x"),
                RECORDED_RUNS[7]]  # in_progress, live
        _, cancelled, _, _ = self.sweep(runs=runs)
        self.assertEqual(cancelled, [])

    def test_refs_unreadable_or_cut_cancels_nothing(self):
        for refs in (RuntimeError("gh api GET: HTTP 502"), {"message": "odd"},
                     [{"ref": f"refs/heads/gh-readonly-queue/main/pr-{i}-x"} for i in range(100)]):
            _, cancelled, _, out = self.sweep(refs=refs)
            self.assertEqual(cancelled, [], out)
            self.assertIn("nothing cancelled", out)

    def test_low_quota_skips_the_sweep_before_any_counted_call(self):
        done, cancelled, calls, out = self.sweep(left=120)
        self.assertEqual((done, cancelled), ([], []))
        self.assertEqual(calls, [("GET", "rate_limit")])
        self.assertIn("skipped, 120 REST calls left", out)

    def test_cap_bounds_the_cancels(self):
        _, cancelled, _, _ = self.sweep(cap=5)
        self.assertEqual(len(cancelled), 5)

    def test_a_run_that_finished_meanwhile_does_not_stop_the_rest(self):
        done, cancelled, _, out = self.sweep(cancel_error="48917805228")
        self.assertEqual(len(cancelled), 18)
        self.assertNotIn(48917805228, done)
        self.assertEqual(len(done), 17)
        self.assertIn("run 48917805228 not cancelled", out)

    def test_never_raises(self):
        def boom(*a, **k):
            raise ValueError("bad json")
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), mock.patch.object(board, "gh", boom), \
                contextlib.redirect_stdout(out):
            self.assertEqual(board.sweep_stale_groups(), [])
        self.assertIn("ci-sweep: failed", out.getvalue())

    def test_pr_merge_sweeps_on_the_queue_path(self):
        swept = []
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), \
                mock.patch.object(board, "gh", lambda m, p, body=None, ok404=False: fake_pr() if p.endswith("/pulls/40") else None), \
                mock.patch.object(board, "wait_head", lambda n, m, sha=None: ("abc123", dict(GREEN))), \
                mock.patch.object(board, "merge_queue_required", lambda b: True), \
                mock.patch.object(board, "sweep_stale_groups", lambda **k: swept.append(1) or []), \
                mock.patch.object(board, "enqueue", lambda pr: "auto-merge, REST ccr route"), \
                mock.patch.object(board, "comment", lambda n, t: None), contextlib.redirect_stdout(io.StringIO()):
            board.cmd_pr_merge(argparse.Namespace(number=40, minutes=1))
        self.assertEqual(swept, [1])

    def test_reap_sweeps(self):
        swept = []
        with mock.patch.object(board, "prs", lambda: []), mock.patch.object(board, "issues", lambda **k: []), \
                mock.patch.object(board, "sweep_stale_groups", lambda **k: swept.append(1) or []):
            board.cmd_reap(argparse.Namespace(lane=None, hours=2, review_hours=1))
        self.assertEqual(swept, [1])


class JobLog(unittest.TestCase):
    """#1527: the runner's newer gh refuses a colored job log unless passed --allow-escape-sequences; an older gh
    doesn't know the flag. job_log asks again with it only when gh asks for it, and says why a log stayed unread."""

    def run_with(self, answers):
        calls = []

        def run(args, **kw):
            calls.append(args)
            code, out, err = answers[len(calls) - 1]
            return mock.Mock(returncode=code, stdout=out, stderr=err)

        err = io.StringIO()
        with mock.patch.object(board, "repo", lambda: "o/r"), mock.patch.object(board.subprocess, "run", run), \
                contextlib.redirect_stderr(err):
            return board.job_log(7), calls, err.getvalue()

    def test_an_old_gh_reads_it_in_one_call(self):
        log, calls, err = self.run_with([(0, "\x1b[31m  1 failed\x1b[0m", "")])
        self.assertEqual((log, len(calls), err), ("\x1b[31m  1 failed\x1b[0m", 1, ""))

    def test_a_new_gh_is_asked_again_with_the_flag(self):
        refusal = "the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway"
        log, calls, err = self.run_with([(1, "", refusal), (0, "\x1b[31m  1 failed", "")])
        self.assertEqual(log, "\x1b[31m  1 failed")
        self.assertEqual(calls[1], ["gh", "api", "repos/o/r/actions/jobs/7/logs", "--allow-escape-sequences"])
        self.assertEqual(err, "")

    def test_an_unread_log_is_empty_and_says_why(self):
        log, calls, err = self.run_with([(1, "", "HTTP 404: Not Found")])
        self.assertEqual((log, len(calls)), ("", 1))
        self.assertIn("job 7 log unread: HTTP 404", err)
