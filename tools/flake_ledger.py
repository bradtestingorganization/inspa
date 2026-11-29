#!/usr/bin/env python3
"""Flake ledger (#749): one comment on the flaky-tests ticket (#322, board.FLAKE_TICKET) with one row per test that
passed only on its retry, kept up to date in place (marker `<!-- flake-ledger -->`), never a ticket per flake.

The rows come from the `flaky.json` files e2e/flaky-reporter.mjs writes on every CI shard (artifacts `flaky-*` of
ci.yml and main-e2e.yml). The same test seen again bumps its row's count; a run is counted once per test however
often it is merged. A test whose count reaches FIX_NEXT is flagged "fix next". It only reports: nothing is skipped,
quarantined or retried.

  python3 tools/flake_ledger.py post --run-url URL --run-id ID [--at ISO] flaky.json...   # merge one run's files
  python3 tools/flake_ledger.py gather [--hours 24]                                       # merge the recent runs' artifacts
"""
from __future__ import annotations

import argparse
import datetime as dt
import io
import json
import os
import re
import subprocess
import sys
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import board  # noqa: E402

MARK = "<!-- flake-ledger -->"
DATA = re.compile(r"<!-- flake-ledger-data (.*?) -->", re.S)
FIX_NEXT = 3
KEEP_RUNS = 5  # run links kept per row (the newest)
KEEP_IDS = 30  # run ids kept per row to count a run once; few, so the comment stays under GitHub's 65,536 characters
WORKFLOWS = ("ci.yml", "main-e2e.yml")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def ownership_table(text: str) -> list[tuple[str, str]]:
    """(path prefix, lane) pairs from docs/ownership.md's table, longest prefix first."""
    out = []
    for line in text.splitlines():
        m = re.match(r"\|\s*\*\*([\w-]+)\*\*\s*\|(.*)\|\s*$", line)
        if not m:
            continue
        for path in re.findall(r"`([^`]+)`", m.group(2)):
            out.append((path.rstrip("*"), m.group(1)))
    return sorted(out, key=lambda p: -len(p[0]))


def lane_for(path: str, table: list[tuple[str, str]]) -> str:
    """The lane that owns `path` by docs/ownership.md. A feature spec (`e2e/*.spec.ts`) belongs to its feature's lane,
    which the table does not name, so it is `feature` until someone fills it in on the row."""
    if re.fullmatch(r"e2e/[^/]+\.spec\.[mc]?[jt]s", path):
        return "feature"
    for prefix, lane in table:
        if path == prefix or (prefix.endswith("/") and path.startswith(prefix)):
            return lane
    return "?"


def key_of(entry: dict) -> str:
    # File and title, not the line: a test keeps its row when lines above it move.
    return f"{entry['file']} › {entry['title']}"


def merge(rows: dict, entries: list[dict], run: dict, table: list[tuple[str, str]]) -> dict:
    """Merge one run's flaky entries into the ledger rows (keyed by key_of). `run` has id, url and at (ISO time).
    A test seen again bumps its count, once per run id; a new test gets a row."""
    rows = {k: dict(v) for k, v in rows.items()}
    seen: set[str] = set()
    for e in entries:
        k = key_of(e)
        if k in seen:
            continue  # the same test in two projects of one run counts once
        seen.add(k)
        row = rows.get(k)
        if row is None:
            row = {"file": e["file"], "line": e.get("line"), "title": e["title"], "lane": lane_for(e["file"], table),
                   "count": 0, "first": run["at"], "last": run["at"], "runs": [], "error": ""}
        if str(run["id"]) in row.get("ids", []):
            continue  # this run is already counted for this test
        row["count"] += 1
        row["first"] = min(row["first"], run["at"])
        row["last"] = max(row["last"], run["at"])
        row["line"] = e.get("line", row.get("line"))
        row["error"] = (e.get("errors") or [row.get("error", "")])[0]
        row["ids"] = (row.get("ids", []) + [str(run["id"])])[-KEEP_IDS:]
        row["runs"] = sorted(row["runs"] + [{"id": str(run["id"]), "url": run["url"], "at": run["at"]}],
                             key=lambda r: r["at"])[-KEEP_RUNS:]
        rows[k] = row
    return rows


def render(rows: dict) -> str:
    cell = lambda s: str(s).replace("|", "\\|").replace("\n", " ")  # noqa: E731
    lines = [MARK, "## Flake ledger", "",
             "Every test that failed and then passed on its retry in CI, green runs included (#749, "
             "`tools/flake_ledger.py`). One row per test, edited in place; a count of "
             f"{FIX_NEXT} or more is **fix next**. It only reports: nothing is skipped, quarantined or retried.", ""]
    if not rows:
        lines.append("No flaky test seen yet.")
    else:
        lines += ["| Test | Lane | Count | First seen | Last seen | Runs | Last error |",
                  "| --- | --- | --- | --- | --- | --- | --- |"]
        for r in sorted(rows.values(), key=lambda r: (-r["count"], r["file"], r["title"])):
            flag = " **fix next**" if r["count"] >= FIX_NEXT else ""
            links = " ".join(f"[{i + 1}]({x['url']})" for i, x in enumerate(r["runs"]))
            lines.append(f"| `{cell(r['file'])}:{r.get('line') or ''}` › {cell(r['title'])} | {cell(r['lane'])} | "
                         f"{r['count']}{flag} | {r['first'][:16]} | {r['last'][:16]} | {links} | {cell(r['error'])[:120]} |")
    lines += ["", f"<!-- flake-ledger-data {json.dumps(rows, sort_keys=True)} -->"]
    return "\n".join(lines) + "\n"


def parse(body: str) -> dict:
    m = DATA.search(body or "")
    return json.loads(m.group(1)) if m else {}


def ledger_comment(n: int) -> dict | None:
    for c in board.comments(n):
        if MARK in (c.get("body") or ""):
            return c
    return None


def upsert(rows_fn) -> str:
    """Read the ledger comment, apply rows_fn(rows) -> rows, write it back in place (or post it the first time)."""
    n = board.FLAKE_TICKET
    c = ledger_comment(n)
    rows = rows_fn(parse(c["body"]) if c else {})
    body = render(rows)
    if c:
        board.gh("PATCH", board.R(f"issues/comments/{c['id']}"), {"body": body})
        return c.get("html_url", "")
    made = board.gh("POST", board.R(f"issues/{n}/comments"), {"body": body}) or {}
    return made.get("html_url", "")


def load_entries(paths: list[str]) -> list[dict]:
    out = []
    for p in paths:
        try:
            with open(p) as f:
                out += json.load(f).get("flaky", [])
        except (OSError, ValueError) as e:
            print(f"flake-ledger: skipped {p}: {e}", file=sys.stderr)
    return out


def table() -> list[tuple[str, str]]:
    with open(os.path.join(ROOT, "docs", "ownership.md")) as f:
        return ownership_table(f.read())


def run_entries(run: dict) -> list[dict]:
    """The flaky entries in one workflow run's `flaky-*` artifacts."""
    arts = board.gh("GET", board.R(f"actions/runs/{run['id']}/artifacts?per_page=100")) or {}
    out = []
    for a in arts.get("artifacts", []):
        if not a["name"].startswith("flaky-") or a.get("expired"):
            continue
        r = subprocess.run(["gh", "api", board.R(f"actions/artifacts/{a['id']}/zip")], capture_output=True)
        if r.returncode != 0:
            print(f"flake-ledger: artifact {a['name']} of run {run['id']}: {r.stderr.decode()[:200]}", file=sys.stderr)
            continue
        with zipfile.ZipFile(io.BytesIO(r.stdout)) as z:
            for name in z.namelist():
                if name.endswith(".json"):
                    out += json.loads(z.read(name)).get("flaky", [])
    return out


def gather(hours: int) -> str:
    since = dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=hours)
    runs = []
    for wf in WORKFLOWS:
        got = board.gh("GET", board.R(f"actions/workflows/{wf}/runs?status=completed&per_page=100"
                                      f"&created=>={since.strftime('%Y-%m-%dT%H:%M:%SZ')}")) or {}
        runs += got.get("workflow_runs", [])
    found = [(r, run_entries(r)) for r in runs]
    tbl = table()

    def apply(rows):
        for r, entries in found:
            rows = merge(rows, entries, {"id": r["id"], "url": r["html_url"], "at": r["created_at"]}, tbl)
        return rows

    return upsert(apply)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("post", help="merge one run's flaky.json files into the ledger")
    p.add_argument("--run-url", required=True)
    p.add_argument("--run-id", required=True)
    p.add_argument("--at", default=dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
    p.add_argument("files", nargs="+")
    g = sub.add_parser("gather", help="merge the flaky-* artifacts of the recent ci.yml and main-e2e runs")
    g.add_argument("--hours", type=int, default=24)
    a = ap.parse_args(argv)
    if a.cmd == "post":
        entries = load_entries(a.files)
        tbl = table()
        url = upsert(lambda rows: merge(rows, entries, {"id": a.run_id, "url": a.run_url, "at": a.at}, tbl))
    else:
        url = gather(a.hours)
    print(f"flake ledger: {url}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
