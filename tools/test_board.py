"""Tests for tools/board.py. Stdlib only, GitHub mocked: python3 -m unittest discover -s tools -p 'test_*.py'"""
from __future__ import annotations

import argparse
import contextlib
import io
import os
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


if __name__ == "__main__":
    unittest.main()
