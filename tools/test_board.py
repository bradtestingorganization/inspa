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
            "base": {"ref": "main"}, "head": {"sha": "abc123", "ref": "agent/40-x"}, "labels": [{"name": "qa-approved"}]}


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
            if method == "GET" and "/compare/" in path:
                return {"ahead_by": 0, "files": []}  # main has not moved since the PR's base
            if method == "GET" and ("/actions/variables/" in path or "/comments" in path):
                return None  # no kill switch set, no earlier update onto main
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
                mock.patch.object(board, "wait_head", lambda n, m, sha=None: ("abc123", dict(GREEN))), \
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
        self.assertEqual(len(notes), 2)
        self.assertEqual(notes[0][0], 40)
        self.assertIn("Merged as is", notes[0][1])
        self.assertEqual(notes[1], (128, "PR #40 merged."))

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
        for root in ("package.json", "package-lock.json", "tsconfig.base.json", "scripts/lint-raw-hex.mjs",
                     ".github/workflows/ci.yml", "e2e/helpers.ts", "e2e/fixtures/app.ts"):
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


class FakeRepo:
    """A PR (#40, ticket #128) and main, kept across pr-merge calls: heads, check runs, PR comments, update-branch."""

    def __init__(self, test, pr_files, main_files, behind=1, compare_files=None, update_error=None, variable=None):
        self.test, self.pr_files, self.update_error, self.variable = test, pr_files, update_error, variable
        self.head = "abc123"
        self.next_head = {"abc123": "def456", "def456": "ghi789"}
        self.runs = {"abc123": all_green_runs(), "def456": all_green_runs(), "ghi789": all_green_runs()}
        self.compare = {"abc123": (behind, compare_files if compare_files is not None
                                   else [{"filename": f} for f in main_files])}
        self.main_e2e = [main_e2e_run("success", "main99")]
        self.pr_comments, self.notes, self.calls, self.merged, self.updates, self.sleeps = [], [], [], [], [], []

    def gh(self, method, path, body=None, ok404=False):
        self.calls.append((method, path))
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
        m = re.search(r"/commits/(\w+)/check-runs", path)
        if method == "GET" and m:
            return {"check_runs": self.runs[m.group(1)]}
        m = re.search(r"/compare/(\w+)\.\.\.main", path)
        if method == "GET" and m:
            behind, files = self.compare.get(m.group(1), (0, []))
            return {"ahead_by": behind, "files": files}
        if method == "GET" and "/pulls/40/files?" in path:
            return [{"filename": f} for f in self.pr_files] if path.endswith("page=1") else []
        if method == "PUT" and path.endswith("/pulls/40/update-branch"):
            self.test.assertEqual(body, {"expected_head_sha": self.head})
            if self.update_error:
                raise RuntimeError(self.update_error)
            self.updates.append(self.head)
            self.head = self.next_head[self.head]
            return {"message": "Updating pull request branch."}
        if method == "PUT" and path.endswith("/pulls/40/merge"):
            self.merged.append(body)
            return {"merged": True}
        m = re.search(r"actions/runs\?head_sha=(\w+)", path)
        if method == "GET" and m:
            return {"workflow_runs": [{"id": 7, "name": "ci", "status": "completed", "conclusion": "failure",
                                       "html_url": "https://example.test/run/7"}]}
        if method == "GET" and "actions/runs/7/jobs" in path:
            return {"jobs": [{"id": 70, "name": "check", "conclusion": "failure"}]}
        if method == "DELETE" or (method == "POST" and path.endswith("/labels")):
            return None
        if method == "GET" and path.endswith("/issues/40/comments?per_page=100"):
            return [{"body": b} for b in self.pr_comments]
        raise AssertionError(f"unexpected gh {method} {path}")

    def comment(self, n, text):
        self.notes.append((n, text))
        if n == 40:
            self.pr_comments.append(text)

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
                mock.patch.object(board.time, "sleep", self.sleeps.append), contextlib.redirect_stdout(out):
            board.cmd_pr_merge(argparse.Namespace(number=40, minutes=30))
        return out.getvalue()


class PrMergeOverlap(unittest.TestCase):
    """#402: pr-merge updates a PR that is behind main and overlaps it, returns at once, and a later pr-merge merges the
    updated head only when its check is green."""

    def repo(self, pr_files=PR_340, main_files=PR_350, **kw):
        return FakeRepo(self, pr_files, main_files, **kw)

    def updated(self, r):
        out = r.pr_merge()
        self.assertEqual(r.updates, ["abc123"])
        self.assertEqual(r.merged, [])
        self.assertIn("PENDING: updated onto main, check re-runs on def456", out)
        self.assertIn("<!-- merge-update from=abc123 to=def456 -->", r.pr_comments[-1])
        self.assertEqual(r.sleeps, [])  # returned at once: no wait for the re-run
        return out

    def test_replaying_350_then_340_updates_the_second_and_does_not_merge_it_on_red(self):
        r = self.repo()
        out = self.updated(r)
        self.assertIn("main moved 1 commit since this PR's base, overlapping it in packages/core, packages/protocol", out)
        r.runs["def456"] = with_run(all_green_runs(), "check", "completed", "failure")
        out = r.pr_merge()
        self.assertEqual(r.merged, [])
        self.assertEqual(r.sleeps, [])
        self.assertIn("SENT_BACK: red after update onto main: {'check': 'failure'}", out)
        self.assertFalse(out.startswith("RED"))  # the orchestrator sends back on RED; this one already is
        sent_back = [t for n, t in r.notes if n == 40 and "<!-- sent-back -->" in t]
        self.assertEqual(len(sent_back), 1)
        self.assertIn("`abc123` to `def456`), and check re-ran: RED (check=failure)", sent_back[0])
        self.assertIn("--- job check: failure", sent_back[0])
        self.assertIn("error TS2305", sent_back[0])
        self.assertTrue(any(n == 128 and "sent back" in t for n, t in r.notes))  # the ticket goes back to todo

    def test_green_after_update_merges_the_updated_head_and_says_so(self):
        r = self.repo([p for p in PR_340 if "lock" not in p], behind=2)
        out = self.updated(r)
        self.assertIn("main moved 2 commits since this PR's base", out)
        out = r.pr_merge()
        self.assertIn("path: direct merge on main (updated onto main, check re-run)", out)
        self.assertEqual(r.merged, [{"merge_method": "squash", "sha": "def456"}])
        self.assertEqual(r.updates, ["abc123"])
        self.assertIn("MERGED #40", out)
        path = [t for n, t in r.notes if n == 40 and "<!-- merge-path -->" in t]
        self.assertIn("Updated onto main, check re-run", path[0])
        self.assertIn("`def456`", path[0])
        self.assertEqual(r.notes[-1], (128, "PR #40 merged."))

    def test_still_pending_after_update_returns_at_once_without_merging_or_sending_back(self):
        r = self.repo()
        self.updated(r)
        notes = len(r.notes)
        r.runs["def456"] = with_run(all_green_runs(), "check", "in_progress")
        out = r.pr_merge()
        self.assertEqual(r.merged, [])
        self.assertEqual(r.sleeps, [])  # pr-approve's 30 minutes do not apply to an updated head
        self.assertIn("PENDING after update onto main: {'check': 'in_progress'}", out)
        self.assertEqual(len(r.notes), notes)

    def test_overlap_again_after_the_update_merges_the_green_head_without_a_second_run(self):
        r = self.repo()
        self.updated(r)
        r.compare["def456"] = (3, [{"filename": "packages/protocol/src/run.ts"}])
        out = r.pr_merge()
        self.assertEqual(r.updates, ["abc123"])  # no second update-branch
        self.assertEqual(r.merged, [{"merge_method": "squash", "sha": "def456"}])
        self.assertIn("update budget used", out)
        path = [t for n, t in r.notes if n == 40 and "<!-- merge-path -->" in t][0]
        self.assertIn("main moved 3 commits since this PR's last update onto it", path)
        self.assertIn("not checked with it", path)

    def test_a_send_back_resets_the_update_budget(self):
        r = self.repo()
        r.pr_comments += ["<!-- merge-update from=old111 to=old222 -->\nUpdated...", "<!-- sent-back -->\nSent back"]
        self.updated(r)

    def test_main_red_is_not_sent_back_and_updates_again_once_main_is_green(self):
        r = self.repo()
        self.updated(r)
        r.runs["def456"] = with_run(all_green_runs(), "e2e (2)", "completed", "failure")
        # main's newest runs were cancelled by newer pushes (its head is still running); the last finished one failed.
        r.main_e2e = [main_e2e_run("cancelled", "main99"), main_e2e_run("failure", "main88")]
        for _ in range(2):
            out = r.pr_merge()
            self.assertIn("MAIN_RED: main is red (main-e2e on `main88` (failure", out)
            self.assertIn("#40 (red in e2e (2)) is not sent back", out)
        self.assertFalse(any("<!-- sent-back -->" in t for _, t in r.notes))
        self.assertEqual(sum("<!-- merge-main-red sha=def456 -->" in t for t in r.pr_comments), 1)
        self.assertEqual(r.merged, [])
        r.main_e2e = [main_e2e_run("success", "main99"), main_e2e_run("failure", "main88")]
        out = r.pr_merge()
        self.assertEqual(r.updates, ["abc123", "def456"])  # updated again; that one does not use up the budget
        self.assertIn("PENDING: updated onto main, check re-runs on ghi789", out)
        out = r.pr_merge()
        self.assertEqual(r.merged, [{"merge_method": "squash", "sha": "ghi789"}])

    def test_main_red_holds_a_check_failure_too_which_main_e2e_cannot_show(self):
        r = self.repo()
        self.updated(r)
        r.runs["def456"] = with_run(all_green_runs(), "check", "completed", "failure")
        r.main_e2e = [main_e2e_run("failure", "main88")]
        out = r.pr_merge()
        self.assertIn("MAIN_RED", out)
        self.assertFalse(any("<!-- sent-back -->" in t for _, t in r.notes))
        # main goes green: updated again, and if this PR's own change is what is red, the next re-run sends it back.
        r.main_e2e = [main_e2e_run("success", "main99")]
        r.pr_merge()
        r.runs["ghi789"] = with_run(all_green_runs(), "check", "completed", "failure")
        out = r.pr_merge()
        self.assertIn("SENT_BACK", out)
        self.assertEqual(r.merged, [])

    def test_red_while_main_is_green_or_unreadable_is_sent_back(self):
        for main_e2e in ([main_e2e_run("success", "main99"), main_e2e_run("failure", "main88")], [],
                         RuntimeError("gh: Not Found (HTTP 404)")):
            r = self.repo()
            self.updated(r)
            r.runs["def456"] = with_run(all_green_runs(), "check", "completed", "failure")
            r.main_e2e = main_e2e
            out = r.pr_merge()
            self.assertIn("SENT_BACK", out, main_e2e)
            self.assertEqual(r.merged, [])

    def test_main_moved_elsewhere_merges_as_is_without_another_run(self):
        r = self.repo(["packages/kit/src/button.css"], ["packages/next/src/index.ts"], behind=5)
        out = r.pr_merge()
        self.assertEqual(r.updates, [])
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
        self.updated(self.repo(["packages/kit/a.css"], [], compare_files=files))

    def test_only_a_merge_conflict_on_update_is_sent_back(self):
        r = self.repo(update_error="gh: merge conflict between base and head (HTTP 422)")
        out = r.pr_merge()
        self.assertEqual(r.merged, [])
        self.assertIn("CONFLICT on update-branch", out)
        self.assertTrue(any(n == 40 and "conflicts with main" in t for n, t in r.notes))
        for err in ("gh: Resource not accessible by integration (HTTP 403)", "gh: Not Found (HTTP 404)",
                    "gh: Server Error (HTTP 502)", "gh: Validation Failed (HTTP 422)"):
            r = self.repo(update_error=err)
            out = r.pr_merge()
            self.assertIn("UPDATE_FAILED", out, err)
            self.assertEqual((r.merged, r.notes), ([], []), err)

    def test_a_push_during_the_update_stops_without_sending_back(self):
        r = self.repo(update_error="HTTP 422: expected head sha didn't match current head ref.")
        out = r.pr_merge()
        self.assertEqual(r.merged, [])
        self.assertIn("HEAD_MOVED", out)
        self.assertEqual(r.notes, [])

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
            self.assertEqual(r.updates, ["abc123"], (env, variable))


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


if __name__ == "__main__":
    unittest.main()
