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

    def test_fit_drops_single_sightings_until_the_comment_fits(self):
        rows = {}
        for i in range(400):
            rows = fl.merge(rows, [dict(TONE, title=f"test {i} " + "x" * 150)], dict(RUN1, id=i), TABLE)
        rows = fl.merge(rows, [TONE], RUN1, TABLE)
        rows = fl.merge(rows, [TONE], RUN2, TABLE)
        self.assertGreater(len(fl.render(rows)), fl.MAX_BODY)
        kept = fl.fit(rows)
        self.assertLessEqual(len(fl.render(kept)), fl.MAX_BODY)
        self.assertIn(fl.key_of(TONE), kept)  # the repeat outlives the one-offs
        self.assertEqual(fl.fit({fl.key_of(TONE): rows[fl.key_of(TONE)]}), {fl.key_of(TONE): rows[fl.key_of(TONE)]})

    def test_posts_the_first_ledger_on_the_flake_ticket(self):
        calls = []
        with mock.patch.object(fl.board, "comments", return_value=[]), \
             mock.patch.object(fl.board, "gh", side_effect=lambda *a, **k: calls.append(a) or {"html_url": "new"}), \
             mock.patch.object(fl.board, "repo", return_value="o/r"):
            url = fl.upsert(lambda rows: fl.merge(rows, [TONE], RUN1, TABLE))
        self.assertEqual(url, "new")
        self.assertEqual(calls[0][:2], ("POST", f"repos/o/r/issues/{fl.board.FLAKE_TICKET}/comments"))


ESC = chr(27)
STAMPED = "2026-11-29T13:00:31.1986350Z "
# A list reporter's end of a green shard (one flaky test) as Actions logs it, cut from run 46263060815.
PW_LOG = "\n".join(STAMPED + line for line in [
    "  ✘  40 [e2e] › e2e/canvas-tone.spec.ts:94:1 › Settings > Theme: Dark holds (11.2s)",
    "  ✓  43 [e2e] › e2e/canvas-tone.spec.ts:94:1 › Settings > Theme: Dark holds (retry #1) (2.4s)",
    "  1) [e2e] › e2e/canvas-tone.spec.ts:94:1 › Settings > Theme: Dark holds ",
    "",
    f"    {ESC}[31mError: expect(locator).toHaveAttribute(expected) failed{ESC}[39m",
    "",
    "  1 flaky",
    "    [e2e] › e2e/canvas-tone.spec.ts:94:1 › Settings > Theme: Dark holds ",
    "  97 passed (5.1m)",
])
# vitest's summary of a red merge-check attempt, colours and project badge included (run 46295907809).
VT_LOG = "\n".join(STAMPED + line for line in [
    f"{ESC}[41m{ESC}[1m FAIL {ESC}[22m{ESC}[49m {ESC}[30m{ESC}[45m packages {ESC}[49m{ESC}[39m "
    f"packages/core/src/decisions.test.ts{ESC}[2m > {ESC}[22mlistDecisions (#657){ESC}[2m > {ESC}[22mbuilds 200 picks",
    "AssertionError: expected 111.86 to be less than 100",
    " FAIL   packages  packages/core/src/broken.test.ts [ packages/core/src/broken.test.ts ]",
    " Test Files  1 failed | 919 passed (920)",
])
RERUN = {"id": 46295907809, "html_url": "https://github.com/o/r/actions/runs/46295907809", "run_attempt": 2,
         "conclusion": "success", "created_at": "2026-11-29T18:33:25Z"}


class Logs(unittest.TestCase):
    def test_the_list_reporters_flaky_block(self):
        self.assertEqual(fl.log_flaky(PW_LOG), [{
            "file": "e2e/canvas-tone.spec.ts", "line": 94, "title": "Settings > Theme: Dark holds", "project": "e2e",
            "errors": ["Error: expect(locator).toHaveAttribute(expected) failed"]}])

    def test_a_log_without_a_flaky_block_has_none(self):
        self.assertEqual(fl.log_flaky(PW_LOG.replace("1 flaky", "1 failed")), [])

    def test_vitest_failures_name_file_and_title_not_a_file_that_failed_to_load(self):
        self.assertEqual(fl.log_vitest_failed(VT_LOG), [{
            "file": "packages/core/src/decisions.test.ts", "line": None, "project": "packages",
            "title": "listDecisions (#657) > builds 200 picks", "errors": ["AssertionError: expected 111.86 to be less than 100"]}])


def fake_gh(routes):
    """board.gh mocked by path suffix; an unknown path fails the test."""
    def gh(method, path, body=None, ok404=False):
        for suffix, reply in routes.items():
            if path.split("?")[0].endswith(suffix):
                return reply
        raise AssertionError(f"unexpected {method} {path}")
    return gh


class Reruns(unittest.TestCase):
    def test_a_green_rerun_records_the_first_attempts_vitest_names(self):
        jobs = {"jobs": [{"id": 5, "name": "check", "conclusion": "failure"}]}
        with mock.patch.object(fl.board, "gh", side_effect=fake_gh({"/attempts/1/jobs": jobs})), \
             mock.patch.object(fl.board, "job_log", return_value=VT_LOG), \
             mock.patch.object(fl.board, "repo", return_value="o/r"):
            found = fl.rerun_found(RERUN)
        (run, entries), = found
        self.assertEqual(run, {"id": "46295907809.1", "url": RERUN["html_url"] + "/attempts/1", "at": RERUN["created_at"]})
        self.assertEqual([e["file"] for e in entries], ["packages/core/src/decisions.test.ts"])
        rows = fl.merge(fl.merge({}, entries, run, TABLE), entries, run, TABLE)
        self.assertEqual(rows["packages/core/src/decisions.test.ts › listDecisions (#657) > builds 200 picks"]["count"], 1)

    def test_a_first_attempt_green_or_a_red_last_attempt_reads_nothing(self):
        with mock.patch.object(fl.board, "gh", side_effect=AssertionError("no call")):
            self.assertEqual(fl.rerun_found(dict(RERUN, run_attempt=1)), [])
            self.assertEqual(fl.rerun_found(dict(RERUN, conclusion="failure")), [])

    def test_record_rerun_writes_nothing_without_a_name(self):
        with mock.patch.object(fl, "rerun_found", return_value=[({"id": "1.1"}, [])]), \
             mock.patch.object(fl, "upsert", side_effect=AssertionError("no write")):
            self.assertEqual(fl.record_rerun(RERUN), "")

    def test_board_note_flake_feeds_the_ledger_and_survives_its_failure(self):
        b = fl.board
        mark = f"<!-- merge-check-rerun run={RERUN['id']} attempt=1 head=abc base=def -->\nWhat failed:\n```\nx\n```"
        for effect in (None, RuntimeError("api down")):
            with mock.patch.object(b, "comments", return_value=[{"body": mark}]), \
                 mock.patch.object(b, "comment"), \
                 mock.patch.object(fl, "record_rerun", side_effect=effect) as rec:
                b.note_flake(7, RERUN)
            rec.assert_called_once_with(RERUN)


class Collect(unittest.TestCase):
    def test_runs_without_an_artifact_are_read_from_their_logs(self):
        runs = {"workflow_runs": [{"id": 46263060815, "html_url": RUN1["url"], "created_at": RUN1["at"],
                                   "run_attempt": 1, "conclusion": "success"}]}
        jobs = {"jobs": [{"id": 1, "name": "e2e (4)", "conclusion": "success"},
                         {"id": 2, "name": "gate", "conclusion": "success"}]}
        routes = {"/runs": runs, "/artifacts": {"artifacts": []}, "/jobs": jobs}
        logs = []
        with mock.patch.object(fl.board, "gh", side_effect=fake_gh(routes)), \
             mock.patch.object(fl.board, "job_log", side_effect=lambda j: logs.append(j) or PW_LOG), \
             mock.patch.object(fl.board, "repo", return_value="o/r"):
            self.assertEqual(fl.collect(24), [])
            found = fl.collect(24, logs=("main-e2e.yml",))
        self.assertEqual(logs, [1])  # only the test jobs' logs, and only main-e2e's run (the mock answers ci.yml too)
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0][0], {"id": 46263060815, "url": RUN1["url"], "at": RUN1["at"]})
        self.assertEqual(found[0][1][0]["file"], "e2e/canvas-tone.spec.ts")

    def test_only_non_empty_flaky_artifacts_are_downloaded(self):
        import io
        import json
        import zipfile
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("flaky.json", json.dumps({"flaky": [TONE]}))
        arts = {"artifacts": [{"id": 1, "name": "flaky-e2e-1", "size_in_bytes": 154},
                              {"id": 2, "name": "flaky-e2e-2", "size_in_bytes": 342},
                              {"id": 3, "name": "e2e-results-2", "size_in_bytes": 9999}]}
        got = []
        with mock.patch.object(fl.board, "gh", side_effect=fake_gh({"/artifacts": arts})), \
             mock.patch.object(fl.board, "repo", return_value="o/r"), \
             mock.patch.object(fl.subprocess, "run", side_effect=lambda args, **k: got.append(args[-1]) or
                               mock.Mock(returncode=0, stdout=buf.getvalue())):
            self.assertEqual(fl.run_entries({"id": 9}), [TONE])
        self.assertEqual(got, ["repos/o/r/actions/artifacts/2/zip"])  # not the empty one, not e2e-results
        with mock.patch.object(fl.board, "gh", side_effect=fake_gh({"/artifacts": {"artifacts": arts["artifacts"][2:]}})), \
             mock.patch.object(fl.board, "repo", return_value="o/r"):
            self.assertIsNone(fl.run_entries({"id": 9}))

    def test_recent_artifacts_are_one_listing_per_name_grouped_by_run(self):
        import datetime as dt
        arts = {"artifacts": [{"id": 1, "name": "flaky-e2e-2", "created_at": "2026-11-29T18:39:00Z", "workflow_run": {"id": 9}},
                              {"id": 2, "name": "flaky-e2e-2", "created_at": "2026-11-27T00:00:00Z", "workflow_run": {"id": 8}}]}
        calls = []
        with mock.patch.object(fl.board, "gh", side_effect=lambda m, p, *a, **k: calls.append(p) or arts), \
             mock.patch.object(fl.board, "repo", return_value="o/r"):
            got = fl.recent_artifacts(dt.datetime(2026, 11, 28, tzinfo=dt.timezone.utc))
        self.assertEqual(len(calls), len(fl.FLAKY_NAMES))  # one page each: the listing is shorter than 100
        self.assertEqual({k: [a["id"] for a in v] for k, v in got.items()}, {9: [1] * len(fl.FLAKY_NAMES)})

    def test_gather_posts_no_empty_ledger(self):
        with mock.patch.object(fl, "collect", return_value=[]), \
             mock.patch.object(fl, "ledger_comment", return_value=None), \
             mock.patch.object(fl, "upsert", side_effect=AssertionError("no write")):
            self.assertIn("no ledger posted", fl.gather(24))


class Part3(unittest.TestCase):
    def test_a_workspace_projects_path_is_rooted_by_its_badge(self):
        log = STAMPED + " FAIL   ui  src/App.test.tsx > submit > shows the error\nError: boom"
        exists = lambda d: d in ("packages/ui/", "examples/ledgerly/")  # noqa: E731
        (e,) = fl.log_vitest_failed(log, exists)
        self.assertEqual((e["file"], e["project"]), ("packages/ui/src/App.test.tsx", "ui"))
        self.assertEqual(fl.rooted("src/x.test.tsx", "ledgerly", exists), "examples/ledgerly/src/x.test.tsx")
        self.assertEqual(fl.rooted("packages/core/src/a.test.ts", "packages", exists), "packages/core/src/a.test.ts")
        self.assertEqual(fl.rooted("src/x.test.ts", "nowhere", exists), "src/x.test.ts")
        self.assertEqual(fl.lane_for(e["file"], fl.table()), "editor")

    def test_spec_lanes_from_the_affected_map_then_the_name(self):
        tbl = fl.ownership_table(OWNERSHIP + "| **editor** | `packages/ui/src/` |\n| **kit** | `packages/kit/` |\n")
        projects = {"canvas-tone": ["e2e/canvas-tone.spec.ts", "packages/ui/src/appearance/Tone.tsx"],
                    "kit-drag": ["e2e/kit-drag.spec.ts"], "launcher-x": ["e2e/launcher-x.spec.ts"],
                    "perf": ["packages/ui/**", "e2e/perf-stats.mjs", "e2e/canvas-screens.mjs"]}
        specs = fl.infer_spec_lanes(projects, tbl)
        self.assertEqual(specs, {"canvas-tone": "editor", "kit-drag": "kit", "perf": "platform"})
        self.assertEqual(fl.lane_for("e2e/canvas-tone.spec.ts", tbl, specs), "editor")
        self.assertEqual(fl.lane_for("e2e/launcher-x.spec.ts", tbl, specs), "feature")

    def test_the_real_spec_lanes(self):
        specs = fl.spec_lanes()
        # canvas-tone and editor-shell went with the classic editor (#885); two specs that remain.
        self.assertEqual(specs.get("editor-overlay"), "editor")
        self.assertEqual(specs.get("editor-connectors"), "editor")

    def test_normalize_rekeys_old_rows_and_unions_their_runs(self):
        tbl = fl.ownership_table(OWNERSHIP + "| **editor** | `packages/ui/src/` |\n")
        old = fl.merge({}, [dict(TONE, file="src/App.test.tsx", title="t ───────")], RUN1, tbl)
        new = fl.merge({}, [dict(TONE, file="packages/ui/src/App.test.tsx", title="t")], RUN1, tbl)
        new = fl.merge(new, [dict(TONE, file="packages/ui/src/App.test.tsx", title="t")], RUN2, tbl)
        resolve = lambda f: "packages/ui/" + f if f.startswith("src/") else f  # noqa: E731
        rows = fl.normalize({**old, **new}, tbl, {}, resolve)
        (row,) = rows.values()
        self.assertEqual((row["file"], row["title"], row["lane"], row["count"]),
                         ("packages/ui/src/App.test.tsx", "t", "editor", 2))  # RUN1 in both counts once
        spec = fl.normalize(fl.merge({}, [TONE], RUN1, tbl, {"canvas-tone": "editor"}), tbl, {})
        self.assertEqual(spec[fl.key_of(TONE)]["lane"], "editor")  # a writer without spec lanes keeps the row's
        isfile = lambda p: p in ("packages/ui/src/App.test.tsx", "examples/ledgerly/src/App.test.tsx")  # noqa: E731
        with mock.patch.object(fl.os, "listdir", side_effect=lambda d: {"packages": ["ui"], "examples": ["ledgerly"]}
                               .get(os.path.basename(d), [])):
            self.assertEqual(fl.resolve_unrooted("src/App.test.tsx", tbl, isfile), "packages/ui/src/App.test.tsx")

    def test_the_log_parse_drops_the_title_rule(self):
        log = PW_LOG.replace("Dark holds \n" + STAMPED + "  97", "Dark holds ──────────\n" + STAMPED + "  97")
        self.assertEqual(fl.log_flaky(log)[0]["title"], "Settings > Theme: Dark holds")

    def test_an_e2e_shard_green_only_on_an_actions_rerun(self):
        failed = PW_LOG.replace("1 flaky", "1 failed")
        jobs = {"jobs": [{"id": 5, "name": "e2e (2)", "conclusion": "failure"},
                         {"id": 6, "name": "e2e (3)", "conclusion": "success"}]}
        logs = []
        with mock.patch.object(fl.board, "gh", side_effect=fake_gh({"/attempts/1/jobs": jobs})), \
             mock.patch.object(fl.board, "job_log", side_effect=lambda j: logs.append(j) or failed), \
             mock.patch.object(fl.board, "repo", return_value="o/r"):
            (run, entries), = fl.rerun_found(RERUN)
        self.assertEqual(logs, [5])
        self.assertEqual([(e["file"], e["title"]) for e in entries],
                         [("e2e/canvas-tone.spec.ts", "Settings > Theme: Dark holds")])
        with mock.patch.object(fl.board, "gh", side_effect=fake_gh({"/attempts/1/jobs": jobs})), \
             mock.patch.object(fl.board, "job_log", return_value=PW_LOG), \
             mock.patch.object(fl.board, "repo", return_value="o/r"):
            self.assertEqual(fl.rerun_found(RERUN)[0][1], [])  # that attempt's flaky block is not a rerun flake

    def test_an_attempt_with_too_many_failures_is_left_out(self):
        many = [dict(TONE, title=f"t{i}") for i in range(fl.MAX_ATTEMPT_FAILS + 1)]
        with mock.patch.object(fl, "rerun_entries", return_value=many):
            self.assertEqual(fl.rerun_found(RERUN), [(fl.attempt_run(RERUN, 1), [])])
        with mock.patch.object(fl, "rerun_entries", return_value=many[:-1]):
            self.assertEqual(len(fl.rerun_found(RERUN)[0][1]), fl.MAX_ATTEMPT_FAILS)

    def test_broken_attempts_already_in_the_ledger_are_taken_back(self):
        broken = dict(RUN1, id="46197290926.1")
        rows = {}
        for i in range(fl.MAX_ATTEMPT_FAILS + 1):
            rows = fl.merge(rows, [dict(TONE, title=f"t{i}")], broken, TABLE)
        rows = fl.merge(rows, [dict(TONE, title="t0")], RUN2, TABLE)
        rows = fl.merge(rows, [TONE], dict(RUN1, id="1.1"), TABLE)
        kept = fl.drop_broken_attempts(rows)
        self.assertEqual(set(kept), {fl.key_of(dict(TONE, title="t0")), fl.key_of(TONE)})
        row = kept[fl.key_of(dict(TONE, title="t0"))]
        self.assertEqual((row["count"], row["ids"], row["first"]), (1, [str(RUN2["id"])], RUN2["at"]))
        self.assertEqual(fl.drop_broken_attempts(kept), kept)


def session_rewrite(body: str) -> str:
    """What a cloud session's outbound write did to a comment (probe on #749, read back from GitHub's body_html): each
    URL and the text after it up to the next whitespace, when that holds another URL, goes into a code span whose fence
    is one longer than the longest backtick run in the comment so far."""
    import re
    out, at = [], 0
    for m in re.finditer(r"https?://\S+", body):
        if m.group(0).count("://") < 2:
            continue
        n = max((len(r) for r in re.findall(r"`+", "".join(out) + body[at:])), default=0) + 1
        out += [body[at:m.start()], f"{'`' * n} {m.group(0)} {'`' * n}"]
        at = m.end()
    return "".join(out) + body[at:]


class Corruption(unittest.TestCase):
    """The ledger blob came back with backtick runs in titles and run urls, splitting repeat flakes into new rows."""

    def two_runs(self):
        return fl.merge(fl.merge({}, [TONE], RUN1, TABLE), [TONE], RUN2, TABLE)

    def test_the_rendered_blob_has_no_token_with_two_urls(self):
        body = fl.render(self.two_runs())
        self.assertFalse([t for t in body.split() if t.count("://") > 1])
        self.assertEqual(session_rewrite(body), body)
        self.assertEqual(fl.parse(session_rewrite(body)), self.two_runs())

    def test_a_compact_blob_the_rewrite_wrapped_heals_and_its_repeat_bumps_the_same_row(self):
        import json
        rows = self.two_runs()
        compact = fl.MARK + " `x`\n<!-- flake-ledger-data " + json.dumps(rows, sort_keys=True, separators=(",", ":")) + " -->"
        hurt = session_rewrite(compact)
        self.assertIn("`` https://", hurt)  # the old writer's damage, as seen on #322
        self.assertEqual(fl.parse(hurt), rows)
        twice = session_rewrite(fl.MARK + " `x`\n<!-- flake-ledger-data " +
                                json.dumps(json.loads(fl.DATA.search(hurt).group(1)), sort_keys=True,
                                           separators=(",", ":")) + " -->")
        self.assertIn("`` ``` https://", twice)  # nested by a second write
        self.assertEqual(fl.parse(twice), rows)
        again = fl.merge(fl.normalize(fl.parse(twice), TABLE), [TONE], dict(RUN2, id=3, at="2026-11-29T16:00:00Z"), TABLE)
        self.assertEqual(len(again), 1)
        self.assertEqual(next(iter(again.values()))["count"], 3)

    def test_a_row_as_it_was_stored_on_322(self):
        blob = ('{"e2e/wheel.spec.ts \\u203a the wheel on the canvas home and in the editor":{"count":2,"error":"",'
                '"file":"e2e/wheel.spec.ts","ids":["46241564654","46250000019"],"lane":"editor","line":60,"runs":['
                '{"at":"2026-11-29T08:13:21Z","id":"46241564654","url":"````` https://github.com/o/r/actions/runs/'
                '46241564654"},{"at":"2026-11-29T09:58:37Z","id":"46250000019","url":"https://github.com/o/r/'
                'actions/runs/46250000019"}],"title":"the ````` wheel on the canvas home and in the editor"}}')
        row = next(iter(fl.parse(f"<!-- flake-ledger-data {blob} -->").values()))
        self.assertEqual(row["title"], "the wheel on the canvas home and in the editor")
        self.assertEqual(row["runs"][0]["url"], "https://github.com/o/r/actions/runs/46241564654")

    def test_a_titles_own_code_span_is_kept(self):
        rows = fl.merge({}, [dict(TONE, title="renders `` a`b `` and ``x`` as code")], RUN1, TABLE)
        self.assertEqual(fl.parse(fl.render(rows)), rows)


if __name__ == "__main__":
    unittest.main()
