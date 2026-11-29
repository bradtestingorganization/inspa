"""Tests for tools/flake_ledger.py (#749). Stdlib only, GitHub mocked: python3 -m unittest discover -s tools -p 'test_*.py'"""
from __future__ import annotations

import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import flake_ledger as fl  # noqa: E402

OWNERSHIP = """| Lane | Owns |
| --- | --- |
| **platform** | `package.json`, `tools/`, `e2e/` helpers and fixtures (feature specs belong to the feature's lane) |
| **engine** | `packages/core/`, `packages/cli/` |
"""
TABLE = fl.ownership_table(OWNERSHIP)
TONE = {"file": "e2e/canvas-tone.spec.ts", "line": 94, "project": "dev", "errors": ["Error: expected dark"],
        "title": "Settings > Theme: Dark holds from the first frame after a reload, System follows the OS again"}
RUN1 = {"id": 46263060815, "url": "https://github.com/o/r/actions/runs/46263060815", "at": "2026-11-29T09:00:00Z"}
RUN2 = {"id": 46291932186, "url": "https://github.com/o/r/actions/runs/46291932186", "at": "2026-11-29T15:00:00Z"}


class Merge(unittest.TestCase):
    def test_a_new_test_gets_a_row(self):
        rows = fl.merge({}, [TONE], RUN1, TABLE)
        self.assertEqual(len(rows), 1)
        row = rows[fl.key_of(TONE)]
        self.assertEqual((row["count"], row["first"], row["last"]), (1, RUN1["at"], RUN1["at"]))
        self.assertEqual(row["runs"][0]["url"], RUN1["url"])
        self.assertEqual(row["error"], "Error: expected dark")

    def test_a_repeat_bumps_the_row_not_a_new_one(self):
        rows = fl.merge(fl.merge({}, [TONE], RUN1, TABLE), [dict(TONE, line=96)], RUN2, TABLE)
        self.assertEqual(len(rows), 1)
        row = rows[fl.key_of(TONE)]
        self.assertEqual((row["count"], row["first"], row["last"], row["line"]), (2, RUN1["at"], RUN2["at"], 96))
        self.assertEqual([r["url"] for r in row["runs"]], [RUN1["url"], RUN2["url"]])

    def test_the_same_run_counts_once(self):
        rows = fl.merge({}, [TONE, dict(TONE, project="prod")], RUN1, TABLE)
        rows = fl.merge(rows, [TONE], RUN1, TABLE)
        self.assertEqual(rows[fl.key_of(TONE)]["count"], 1)

    def test_lane_lookup(self):
        self.assertEqual(fl.lane_for("tools/board.py", TABLE), "platform")
        self.assertEqual(fl.lane_for("packages/core/src/x.test.ts", TABLE), "engine")
        self.assertEqual(fl.lane_for("e2e/canvas-tone.spec.ts", TABLE), "feature")
        self.assertEqual(fl.lane_for("nowhere/x.ts", TABLE), "?")
        self.assertEqual(fl.merge({}, [dict(TONE, file="packages/cli/test/a.test.ts")], RUN1, TABLE)
                         ["packages/cli/test/a.test.ts › " + TONE["title"]]["lane"], "engine")

    def test_the_real_ownership_doc_parses(self):
        self.assertEqual(fl.lane_for("tools/board.py", fl.table()), "platform")

    def test_three_is_fix_next_and_render_round_trips(self):
        rows = {}
        for i in range(3):
            rows = fl.merge(rows, [TONE], dict(RUN1, id=i, at=f"2026-11-29T0{i}:00:00Z"), TABLE)
        body = fl.render(rows)
        self.assertIn(fl.MARK, body)
        self.assertIn("3 **fix next**", body)
        self.assertIn("`e2e/canvas-tone.spec.ts:94`", body)
        self.assertEqual(fl.parse(body), rows)
        self.assertNotIn("fix next**", fl.render(fl.merge({}, [TONE], RUN1, TABLE)).split("| --- |")[-1])


class Upsert(unittest.TestCase):
    def test_edits_the_marker_comment_in_place(self):
        old = fl.render(fl.merge({}, [TONE], RUN1, TABLE))
        calls = []
        with mock.patch.object(fl.board, "comments", return_value=[{"id": 1, "body": "other"},
                                                                     {"id": 7, "body": old, "html_url": "u7"}]), \
             mock.patch.object(fl.board, "gh", side_effect=lambda *a, **k: calls.append(a)), \
             mock.patch.object(fl.board, "repo", return_value="o/r"):
            url = fl.upsert(lambda rows: fl.merge(rows, [TONE], RUN2, TABLE))
        self.assertEqual(url, "u7")
        self.assertEqual(len(calls), 1)
        method, path, body = calls[0]
        self.assertEqual((method, path), ("PATCH", "repos/o/r/issues/comments/7"))
        self.assertEqual(fl.parse(body["body"])[fl.key_of(TONE)]["count"], 2)

    def test_posts_the_first_ledger_on_the_flake_ticket(self):
        calls = []
        with mock.patch.object(fl.board, "comments", return_value=[]), \
             mock.patch.object(fl.board, "gh", side_effect=lambda *a, **k: calls.append(a) or {"html_url": "new"}), \
             mock.patch.object(fl.board, "repo", return_value="o/r"):
            url = fl.upsert(lambda rows: fl.merge(rows, [TONE], RUN1, TABLE))
        self.assertEqual(url, "new")
        self.assertEqual(calls[0][:2], ("POST", f"repos/o/r/issues/{fl.board.FLAKE_TICKET}/comments"))


if __name__ == "__main__":
    unittest.main()
