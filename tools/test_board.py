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


class PrMergeOverlap(unittest.TestCase):
    """#402: pr-merge updates a PR that is behind main and overlaps it, and merges only on a green re-run."""

    def run_merge(self, pr_files, main_files, behind=1, after_update="green", update_error=None, compare_files=None):
        state = {"head": "abc123"}
        calls, merged, notes = [], [], []
        runs_by_sha = {"abc123": all_green_runs(),
                       "def456": {"green": all_green_runs(),
                                  "red": with_run(all_green_runs(), "check", "completed", "failure"),
                                  "pending": with_run(all_green_runs(), "check", "in_progress")}[after_update]}

        def gh(method, path, body=None, ok404=False):
            calls.append((method, path))
            if method == "GET" and path.endswith("/pulls/40"):
                return {**fake_pr(), "head": {"sha": state["head"], "ref": "agent/40-x"}}
            if method == "GET" and "/rules/branches/" in path:
                return []
            m = re.search(r"/commits/(\w+)/check-runs", path)
            if method == "GET" and m:
                return {"check_runs": runs_by_sha[m.group(1)]}
            if method == "GET" and "/compare/abc123...main" in path:
                files = compare_files if compare_files is not None else [{"filename": f} for f in main_files]
                return {"ahead_by": behind, "files": files}
            if method == "GET" and "/compare/def456...main" in path:
                return {"ahead_by": 0, "files": []}
            if method == "GET" and "/pulls/40/files?" in path:
                return [{"filename": f} for f in pr_files] if path.endswith("page=1") else []
            if method == "PUT" and path.endswith("/pulls/40/update-branch"):
                self.assertEqual(body, {"expected_head_sha": "abc123"})
                if update_error:
                    raise RuntimeError(update_error)
                state["head"] = "def456"
                return {"message": "Updating pull request branch."}
            if method == "PUT" and path.endswith("/pulls/40/merge"):
                merged.append(body)
                return {"merged": True}
            if method == "GET" and "actions/runs?head_sha=def456" in path:
                return {"workflow_runs": [{"id": 7, "name": "ci", "status": "completed", "conclusion": "failure",
                                           "html_url": "https://example.test/run/7"}]}
            if method == "GET" and "actions/runs/7/jobs" in path:
                return {"jobs": [{"id": 70, "name": "check", "conclusion": "failure"}]}
            if method == "DELETE" or (method == "POST" and path.endswith("/labels")):
                return None
            if method == "GET" and path.endswith("/issues/40/comments?per_page=100"):
                return []
            raise AssertionError(f"unexpected gh {method} {path}")

        log = "src/edit/run-events.ts(3,10): error TS2305: Module has no exported member 'RunRecordSchema'."
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"INSPA_REPO": "o/r"}), mock.patch.object(board, "gh", gh), \
                mock.patch.object(board, "workspace_graph", lambda root=None: GRAPH), \
                mock.patch.object(board, "job_log", lambda job_id: f"noise\n{log}\n"), \
                mock.patch.object(board, "comment", lambda n, text: notes.append((n, text))), \
                mock.patch.object(board.time, "sleep", lambda s: None), contextlib.redirect_stdout(out):
            board.cmd_pr_merge(argparse.Namespace(number=40, minutes=0))
        return out.getvalue(), calls, merged, notes

    def test_replaying_350_then_340_updates_the_second_and_does_not_merge_it_on_red(self):
        out, calls, merged, notes = self.run_merge(PR_340, PR_350, after_update="red")
        self.assertIn(("PUT", "repos/o/r/pulls/40/update-branch"), calls)
        self.assertIn(("GET", "repos/o/r/commits/def456/check-runs?per_page=100"), calls)
        self.assertEqual(merged, [])
        self.assertIn("RED after update: {'check': 'failure'}", out)
        sent_back = [t for n, t in notes if n == 40 and "<!-- sent-back -->" in t]
        self.assertEqual(len(sent_back), 1)
        self.assertIn("check re-ran on `def456`: RED (check=failure)", sent_back[0])
        self.assertIn("--- job check: failure", sent_back[0])
        self.assertIn("error TS2305", sent_back[0])
        self.assertTrue(any(n == 128 and "sent back" in t for n, t in notes))  # the ticket goes back to todo

    def test_overlap_and_green_after_update_merges_the_updated_head_and_says_so(self):
        no_locks = [p for p in PR_340 if "lock" not in p]
        out, calls, merged, notes = self.run_merge(no_locks, PR_350, behind=2)
        self.assertIn("main moved 2 commits since this PR's base, overlapping it in packages/core, packages/protocol", out)
        self.assertIn("path: direct merge on main (updated onto main, check re-run)", out)
        self.assertEqual(merged, [{"merge_method": "squash", "sha": "def456"}])
        self.assertIn("MERGED #40", out)
        self.assertIn("Updated onto main, check re-run", notes[0][1])
        self.assertIn("`def456`", notes[0][1])
        self.assertEqual(notes[1], (128, "PR #40 merged."))

    def test_still_pending_after_update_neither_merges_nor_sends_back(self):
        out, calls, merged, notes = self.run_merge(PR_340, PR_350, after_update="pending")
        self.assertEqual(merged, [])
        self.assertIn("PENDING after update: {'check': 'in_progress'}", out)
        self.assertEqual(notes, [])

    def test_main_moved_elsewhere_merges_as_is_without_another_run(self):
        out, calls, merged, notes = self.run_merge(["packages/kit/src/button.css"], ["packages/next/src/index.ts"], 5)
        self.assertNotIn(("PUT", "repos/o/r/pulls/40/update-branch"), calls)
        self.assertEqual(merged, [{"merge_method": "squash", "sha": "abc123"}])
        self.assertIn("path: direct merge on main (merged as is)", out)
        self.assertEqual(notes[0][0], 40)
        self.assertIn("Merged as is", notes[0][1])

    def test_main_not_moved_never_lists_the_pr_files(self):
        out, calls, merged, _ = self.run_merge(PR_340, PR_350, behind=0)
        self.assertEqual(merged, [{"merge_method": "squash", "sha": "abc123"}])
        self.assertFalse(any("/pulls/40/files" in p for _, p in calls))

    def test_a_cut_compare_list_counts_as_overlap(self):
        files = [{"filename": f"docs/n{k}.md"} for k in range(board.COMPARE_FILE_CAP)]
        out, calls, merged, _ = self.run_merge(["packages/kit/a.css"], [], compare_files=files)
        self.assertIn(("PUT", "repos/o/r/pulls/40/update-branch"), calls)
        self.assertEqual(merged, [{"merge_method": "squash", "sha": "def456"}])

    def test_a_conflict_on_update_is_sent_back_and_not_merged(self):
        out, calls, merged, notes = self.run_merge(PR_340, PR_350, update_error="gh api PUT: HTTP 422 merge conflict")
        self.assertEqual(merged, [])
        self.assertIn("CONFLICT on update-branch", out)
        self.assertTrue(any(n == 40 and "conflicts with main" in t for n, t in notes))

    def test_a_push_during_the_update_stops_without_sending_back(self):
        out, calls, merged, notes = self.run_merge(
            PR_340, PR_350, update_error="HTTP 422: expected head sha didn't match current head ref.")
        self.assertEqual(merged, [])
        self.assertIn("HEAD_MOVED", out)
        self.assertEqual(notes, [])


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
