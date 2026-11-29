"""Tests for tools/progress_board.py. Stdlib only, GitHub mocked: python3 -m unittest discover -s tools -p 'test_*.py'"""
from __future__ import annotations

import contextlib
import datetime as dt
import io
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import progress_board as pb  # noqa: E402

NOW = dt.datetime(2026, 11, 29, 3, 0, tzinfo=dt.timezone.utc)

GROUPS = [("SH", "Shell", 17), ("FR", "Frames and flow", 16), ("OV", "Overlay", 14), ("PN", "Rail and panels", 9),
          ("IN", "Inspector", 15), ("CM", "Composer", 11), ("RN", "Runs", 10), ("SF", "Surfaces", 10),
          ("PP", "People", 10), ("SY", "System rules", 7)]


def inventory_html(groups=GROUPS) -> str:
    """E02's inventory markup, as the master doc writes it."""
    out = []
    for key, name, n in groups:
        out.append(f'<div class="d-card"><div class="s-h"><span class="s-id">{key}</span><b style="font-size: 13px">{name}</b>'
                   f'<span class="d-num">E03</span></div><ul>')
        out.extend(f"<li><span>{key}-{i}</span>Part {i} of {name} &amp; co</li>" for i in range(1, n + 1))
        out.append("</ul></div>")
    return "".join(out)


def panel_html(tiers=((0, 8), (1, 7), (2, 8))) -> str:
    rows = []
    for t, n in tiers:
        rows.extend(f'<span class="m">P{t}-{i}</span><span><b>Item {t}.{i}.</b> More words.</span><span>S</span>' for i in range(1, n + 1))
    gates = ('<b>1</b><b>No local backend</b><span>A designer opens a preview</span><span>P0-1, 6</span>'
             '<b>6</b><b>Figma both ways</b><span>80% of layers map</span><span>P1-1</span>'
             '<b>11</b><b>Nothing</b><span>no items</span><span>-</span>')
    return '<div class="at">' + "".join(rows) + '</div><div class="gt">' + gates + "</div>"


def issue(n, title, state="open", labels=(), reason=None):
    return {"number": n, "title": title, "state": state, "state_reason": reason, "labels": [{"name": x} for x in labels]}


def pr(n, title, state="open", merged_at=None, labels=()):
    d = issue(n, title, state, labels)
    d["pull_request"] = {"merged_at": merged_at}
    return d


class Parsing(unittest.TestCase):
    def test_inventory_groups_ids_and_labels(self):
        inv = pb.parse_inventory(inventory_html())
        self.assertEqual([g["key"] for g in inv], [k for k, _, _ in GROUPS])
        self.assertEqual(sum(len(g["items"]) for g in inv), 119)
        self.assertEqual(inv[0]["name"], "Shell")
        self.assertEqual(inv[0]["items"][0], {"id": "SH-1", "label": "Part 1 of Shell & co"})

    def test_short_inventory_is_an_error(self):
        with self.assertRaises(pb.BoardError):
            pb.parse_inventory(inventory_html([("SH", "Shell", 17)]))

    def test_panel_items_and_gates(self):
        panel = pb.parse_panel(panel_html())
        self.assertEqual(len(panel["items"]), 23)
        self.assertEqual(panel["items"][0], {"id": "P0-1", "tier": "P0", "label": "Item 0.1"})
        self.assertEqual(panel["gates"][0], {"n": 1, "name": "No local backend", "items": ["P0-1", "P0-6"]})
        self.assertEqual(panel["gates"][1]["items"], ["P1-1"])
        self.assertEqual(panel["gates"][2]["items"], [])

    def test_tier_comes_from_the_section_and_ids_reach_two_digits(self):
        rows = ['<span class="g">P0 · Now</span>']
        rows += [f'<span class="m">P0-{i}</span><span><b>Item {i}.</b></span>' for i in range(1, 13)]
        rows += ['<span class="m">P1-3</span><span><b>Critics, moved up.</b></span>', '<span class="g">P1 · Next</span>']
        rows += [f'<span class="m">P1-{i}</span><span><b>Next {i}.</b></span>' for i in (1, 2, 4)]
        rows += ['<span class="g">P2 · Later</span>', '<span class="m">P1-6</span><span><b>Crit deck, moved down.</b></span>']
        gates = '<b>11</b><b>Reliable runs</b><span>90% on-system</span><span>P0-9, 11</span>'
        panel = pb.parse_panel("".join(rows) + gates)
        tiers = {i["id"]: i["tier"] for i in panel["items"]}
        self.assertEqual(tiers["P0-12"], "P0")
        self.assertEqual(tiers["P1-3"], "P0")
        self.assertEqual(tiers["P1-6"], "P2")
        self.assertEqual(tiers["P1-4"], "P1")
        self.assertEqual(panel["gates"][0], {"n": 11, "name": "Reliable runs", "items": ["P0-9", "P0-11"]})
        self.assertEqual(pb.pitems_in_title("Check loop (P0-9) and share links (P0-10)"), {"P0-9", "P0-10"})

    def test_short_panel_is_an_error(self):
        with self.assertRaises(pb.BoardError):
            pb.parse_panel(panel_html(((0, 3),)))


class Titles(unittest.TestCase):
    P = ["SH", "FR", "OV"]

    def test_singles_and_ranges(self):
        self.assertEqual(pb.ids_in_title("editor: camera and navigator (SH-2, SH-4) (#312)", self.P), {"SH-2", "SH-4"})
        self.assertEqual(pb.ids_in_title("frames FR-2 to FR-5", self.P), {"FR-2", "FR-3", "FR-4", "FR-5"})
        self.assertEqual(pb.ids_in_title("frames FR-2–4", self.P), {"FR-2", "FR-3", "FR-4"})

    def test_unknown_prefixes_and_lookalikes_ignored(self):
        self.assertEqual(pb.ids_in_title("XX-1 and SHX-2 and SH-123", self.P), set())

    def test_panel_items(self):
        self.assertEqual(pb.pitems_in_title("States from fixtures (P0-2 engine, part 1) and P1-6"), {"P0-2", "P1-6"})


class Data(unittest.TestCase):
    def build(self, issues):
        return pb.build_data(pb.parse_inventory(inventory_html()), pb.parse_panel(panel_html()), issues, NOW)

    def status(self, groups, cid):
        return next(c["status"] for g in groups for c in g["cells"] if c["id"] == cid)

    def test_overhaul_counts_pr_titles_only(self):
        data = self.build([
            pr(1, "camera (SH-2)", "closed", "2026-11-29T01:00:00Z"),
            pr(2, "navigator (SH-4)"),
            pr(3, "abandoned (SH-5)", "closed", None),
            issue(4, "Editor overhaul v2: SH-1 to SH-17"),
        ])
        self.assertEqual(self.status(data["overhaul"], "SH-2"), "done")
        self.assertEqual(self.status(data["overhaul"], "SH-4"), "review")
        self.assertEqual(self.status(data["overhaul"], "SH-5"), "todo")
        self.assertEqual(self.status(data["overhaul"], "SH-1"), "todo")

    def test_kit_prs_build_parts_and_other_lanes_ship(self):
        kit = ("lane:kit",)
        data = self.build([
            pr(1, "kit: islands (SH-7 to SH-9)", "closed", "2026-11-29T01:00:00Z", labels=kit),
            pr(2, "editor: islands to E07 (SH-8)", "closed", "2026-11-29T02:00:00Z", labels=("lane:editor",)),
            pr(3, "editor: project popover (SH-9)"),
            pr(4, "kit: open, unmerged (SH-10)", labels=kit),
        ])
        self.assertEqual(self.status(data["overhaul"], "SH-7"), "progress")
        self.assertEqual(self.status(data["overhaul"], "SH-8"), "done")
        self.assertEqual(self.status(data["overhaul"], "SH-9"), "review")
        self.assertEqual(self.status(data["overhaul"], "SH-10"), "review")
        sh9 = next(c for g in data["overhaul"] for c in g["cells"] if c["id"] == "SH-9")
        self.assertEqual(sh9["refs"], [1, 3])

    def test_panel_item_rules(self):
        data = self.build([
            issue(10, "Blank drafts (P0-7)", "closed", reason="completed"),
            pr(11, "drafts part 2 (P0-7)", "closed", "2026-11-28T10:00:00Z"),
            issue(12, "States (P0-2 engine)", "closed", reason="completed"),
            issue(13, "States (P0-2 editor)"),
            issue(14, "Dropped (P1-3)", "closed", reason="not_planned"),
        ])
        self.assertEqual(self.status(data["panel"], "P0-7"), "done")
        self.assertEqual(self.status(data["panel"], "P0-2"), "progress")
        self.assertEqual(self.status(data["panel"], "P1-3"), "todo")
        self.assertEqual(self.status(data["panel"], "P0-1"), "todo")
        gate = data["gates"][0]
        self.assertEqual([c["id"] for c in gate["cells"]], ["P0-1", "P0-6"])

    def test_tickets_by_lane_and_bars(self):
        data = self.build([
            issue(1, "plan", labels=("company-status",)),
            issue(20, "a", "closed", ("lane:kit",), "completed"),
            issue(21, "b", labels=("lane:kit", "in-review")),
            issue(22, "c", labels=("lane:kit", "in-progress")),
            issue(23, "d", labels=("lane:kit", "needs-human")),
            issue(24, "e", labels=("lane:kit", "bug", "todo")),
            issue(25, "f", "closed", ("lane:kit",), "not_planned"),
            issue(26, "g", labels=("lane:billing",)),
            pr(30, "kit thing", "closed", "2026-11-29T02:00:00Z", ("lane:kit",)),
            pr(31, "old", "closed", "2026-11-27T02:00:00Z", ("lane:kit",)),
        ])
        kit = next(g for g in data["tickets"] if g["key"] == "kit")
        self.assertEqual([c["status"] for c in kit["cells"]], ["done", "review", "progress", "blocked", "todo"])
        self.assertEqual([g["key"] for g in data["tickets"]], ["kit", "billing"])
        self.assertEqual(next(r["n"] for r in data["bugs"] if r["lane"] == "kit"), 1)
        self.assertEqual(next(r["n"] for r in data["merged24"] if r["lane"] == "kit"), 1)
        lanes = [r["lane"] for r in data["bugs"]]
        self.assertEqual(len(lanes), len(set(lanes)))
        self.assertEqual(lanes[:5], pb.LANE_ORDER)


class Layout(unittest.TestCase):
    def groups(self, sizes):
        return [{"key": f"g{i}", "name": f"Group {i}", "cells": [{"id": str(j), "label": "", "status": "todo", "refs": []} for j in range(n)]}
                for i, n in enumerate(sizes)]

    def check(self, groups, w, h, pmax):
        lay = pb.pack(groups, w, h, pmax=pmax)
        self.assertLessEqual(lay["height"], h)
        blocks = lay["blocks"]
        for b in blocks:
            self.assertGreaterEqual(b["x"], 0)
            self.assertLessEqual(b["x"] + b["w"], w)
            self.assertLessEqual(b["y"] + b["h"], h)
        for i, a in enumerate(blocks):
            for b in blocks[i + 1:]:
                overlap = a["x"] < b["x"] + b["w"] and b["x"] < a["x"] + a["w"] and a["y"] < b["y"] + b["h"] and b["y"] < a["y"] + a["h"]
                self.assertFalse(overlap, (a, b))
        cells = pb.cell_positions(lay)
        self.assertEqual(len(cells), sum(len(g["cells"]) for g in groups))
        by_block = {id(b["group"]): b for b in blocks}
        for g in groups:
            b = by_block[id(g)]
            for x, y, s, c in [t for t in cells if any(t[3] is cc for cc in g["cells"])]:
                self.assertGreaterEqual(x, b["x"])
                self.assertGreaterEqual(y, b["y"])
                self.assertLessEqual(x + s, b["x"] + b["w"])
                self.assertLessEqual(y + s, b["y"] + b["h"])
        return lay

    def test_overhaul_fits_at_a_large_size(self):
        lay = self.check(self.groups([n for _, _, n in GROUPS]), pb.INNER_W, 330, 30)
        self.assertGreaterEqual(lay["cell"], 20)

    def test_many_tickets_shrink_to_fit(self):
        lay = self.check(self.groups([400, 300, 350, 250, 150]), pb.INNER_W, 620, 24)
        self.assertLess(lay["pitch"], 24)

    def test_too_many_is_an_error(self):
        with self.assertRaises(pb.BoardError):
            pb.pack(self.groups([20000]), 300, 100)


class Main(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.inv = os.path.join(self.dir, "E02.html")
        self.panel = os.path.join(self.dir, "PANEL.html")
        self.out = os.path.join(self.dir, "PROG.dc.html")
        with open(self.inv, "w") as f:
            f.write(inventory_html())
        with open(self.panel, "w") as f:
            f.write(panel_html())
        self.issues = [pr(1, "camera (SH-2)", "closed", "2026-11-29T01:00:00Z", ("lane:editor",)),
                       issue(2, "x", labels=("lane:editor",))]

    def run_main(self, *extra, fetch=None):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = pb.main(["--inventory", self.inv, "--panel", self.panel, "--out", self.out, *extra],
                           fetch=fetch or (lambda repo: self.issues), now=NOW)
        return code, buf.getvalue()

    def test_writes_a_board_then_reports_unchanged(self):
        code, out = self.run_main()
        self.assertEqual(code, 0)
        self.assertIn("RESULT: wrote", out)
        with open(self.out) as f:
            page = f.read()
        self.assertIn('<script src="./support.js"></script>', page)
        self.assertIn("class Component extends DCLogic", page)
        self.assertEqual(page.count('class="pg-c '), 119 + 23 + 1)
        self.assertIn('title="SH-2 Part 2 of Shell &amp; co: Shipped (#1)"', page)
        self.assertNotIn("claude.ai", page)
        code, out = self.run_main("--current", self.out)
        self.assertEqual(code, 0)
        self.assertTrue(out.strip().endswith("RESULT: unchanged"))

    def test_changed_data_rewrites(self):
        self.run_main()
        self.issues.append(pr(3, "navigator (SH-4)"))
        code, out = self.run_main("--current", self.out)
        self.assertIn("RESULT: wrote", out)

    def test_a_failed_github_page_writes_nothing(self):
        def boom(repo):
            raise pb.BoardError("GitHub page 2 failed: HTTP 502")
        code, out = self.run_main(fetch=boom)
        self.assertEqual(code, 1)
        self.assertIn("ERROR: GitHub page 2 failed", out)
        self.assertFalse(os.path.exists(self.out))

    def test_gh_issues_pages_until_a_short_page(self):
        calls = []

        class R:
            def __init__(self, out, code=0):
                self.stdout, self.returncode, self.stderr = out, code, ""

        def run(cmd, **kw):
            calls.append(cmd[-1])
            page = int(cmd[-1].rsplit("=", 1)[1])
            return R("[" + ",".join(["{}"] * (100 if page == 1 else 3)) + "]")
        self.assertEqual(len(pb.gh_issues("o/r", run=run)), 103)
        self.assertEqual(len(calls), 2)

        def refused(cmd, **kw):
            return R("", 1)

        class Resp(io.BytesIO):
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

        urls = []

        def opener(req, timeout=None):
            urls.append(req.full_url)
            page = int(req.full_url.rsplit("=", 1)[1])
            return Resp(("[" + ",".join(["{}"] * (100 if page == 1 else 5)) + "]").encode())
        self.assertEqual(len(pb.gh_issues("o/r", run=refused, opener=opener)), 105)
        self.assertEqual(len(urls), 2)
        self.assertTrue(urls[0].startswith("https://api.github.com/repos/o/r/issues?"))

        def down(req, timeout=None):
            raise pb.urllib.error.URLError("proxy refused")
        with self.assertRaises(pb.BoardError):
            pb.gh_issues("o/r", run=refused, opener=down)

if __name__ == "__main__":
    unittest.main()
