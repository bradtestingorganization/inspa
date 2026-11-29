#!/usr/bin/env python3
"""Flake ledger (#749): one comment on the flaky-tests ticket (#322, board.FLAKE_TICKET) with one row per test that
passed only on its retry, kept up to date in place (marker `<!-- flake-ledger -->`), never a ticket per flake.

The rows come from the `flaky.json` files e2e/flaky-reporter.mjs writes on every CI shard (artifacts `flaky-*` of
ci.yml and main-e2e.yml). The same test seen again bumps its row's count; a run is counted once per test however
often it is merged. A test whose count reaches FIX_NEXT is flagged "fix next". It only reports: nothing is skipped,
quarantined or retried.

Two more sources feed the same rows (part 2): the list reporter's "N flaky" block in a job log, for runs from before
the reporter (the 24 h seed) or without its artifact; and the vitest tests that failed on a merge-check's first
attempt when board.py's automatic rerun (#675) turned it green (vitest has no retry, so that rerun is its retry).

  python3 tools/flake_ledger.py post --run-url URL --run-id ID [--at ISO] flaky.json...   # merge one run's files
  python3 tools/flake_ledger.py gather [--hours 24] [--logs main-e2e.yml]                 # merge the recent runs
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
EMPTY_ZIP = 160  # bytes: a flaky-* artifact holding `{"flaky": []}` zips to 154; one entry makes it 342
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
    lines += ["", f"<!-- flake-ledger-data {json.dumps(rows, sort_keys=True, separators=(',', ':'))} -->"]
    return "\n".join(lines) + "\n"


def parse(body: str) -> dict:
    m = DATA.search(body or "")
    return json.loads(m.group(1)) if m else {}


STAMP = re.compile(r"^\d{4}-\d\d-\d\dT[\d:.]+Z ?")
ANSI = re.compile(chr(27) + r"\[[0-9;]*m")
PW_COUNT = re.compile(r"^\s+\d+ flaky\s*$")
PW_TEST = re.compile(r"^\s+(\d+\) )?\[([^\]]*)\] › (.+?):(\d+):\d+ › (.+?)\s*$")
VT_FAIL = re.compile(r"^\s*FAIL\s+(?:(\S+)\s+)?(\S+\.(?:test|spec)\.[cm]?[jt]sx?)\s+>\s+(.+?)\s*$")
ERROR = re.compile(r"^\s*(\w*Error\b.*|expect\(.*)$")


def plain_lines(log: str) -> list[str]:
    """A job log's lines without the Actions timestamp and the ANSI colours."""
    return [ANSI.sub("", STAMP.sub("", line)) for line in (log or "").splitlines()]


def first_error(lines: list[str], start: int) -> str:
    for line in lines[start:start + 25]:
        if ERROR.match(line):
            return line.strip()[:200]
    return ""


def log_flaky(log: str) -> list[dict]:
    """The flaky tests in a Playwright list reporter's log: the lines under its `N flaky` count, each with the first
    error of its `N) [project] › file:line:col › title` failure block. The same shape as flaky.json's entries."""
    lines = plain_lines(log)
    errors = {}
    for i, line in enumerate(lines):
        m = PW_TEST.match(line)
        if m and m.group(1):
            errors.setdefault((m.group(3), m.group(5)), first_error(lines, i + 1))
    out = []
    for i, line in enumerate(lines):
        if not PW_COUNT.match(line):
            continue
        for nxt in lines[i + 1:]:
            m = PW_TEST.match(nxt)
            if not m or m.group(1):
                break
            _, project, file, ln, title = m.groups()
            err = errors.get((file, title), "")
            out.append({"file": file, "line": int(ln), "title": title, "project": project, "errors": [err] if err else []})
    return out


def log_vitest_failed(log: str) -> list[dict]:
    """The tests vitest reports as failed in a job log (` FAIL  project  file > describe > title`), each with the
    error line under it. A file that failed to load (no ` > title`) is left out: it names no test."""
    lines = plain_lines(log)
    out, seen = [], set()
    for i, line in enumerate(lines):
        m = VT_FAIL.match(line)
        if not m or (m.group(2), m.group(3)) in seen:
            continue
        seen.add((m.group(2), m.group(3)))
        err = first_error(lines, i + 1)
        out.append({"file": m.group(2), "line": None, "title": m.group(3), "project": m.group(1) or "",
                    "errors": [err] if err else []})
    return out


def ledger_comment(n: int) -> dict | None:
    for c in board.comments(n):
        if MARK in (c.get("body") or ""):
            return c
    return None


MAX_BODY = 60000  # GitHub refuses a comment over 65,536 characters; the 24 h seed alone came to 61,303


def fit(rows: dict) -> dict:
    """The rows, less the least telling ones until the rendered comment fits MAX_BODY: lowest count first, then the
    longest unseen. A dropped test starts a new row if it flakes again."""
    rows = dict(rows)
    order = sorted(rows, key=lambda k: (rows[k]["count"], rows[k]["last"]))
    while order and len(render(rows)) > MAX_BODY:
        drop = order[:max(1, len(order) // 20)]
        order = order[len(drop):]
        for k in drop:
            rows.pop(k)
    return rows


def upsert(rows_fn) -> str:
    """Read the ledger comment, apply rows_fn(rows) -> rows, write it back in place (or post it the first time)."""
    n = board.FLAKE_TICKET
    c = ledger_comment(n)
    body = render(fit(rows_fn(parse(c["body"]) if c else {})))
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


FLAKY_NAMES = ("flaky-e2e-1", "flaky-e2e-2", "flaky-e2e-3", "flaky-e2e-4", "flaky-perf")  # ci.yml's and main-e2e's


def recent_artifacts(since: dt.datetime, pages: int = 10) -> dict[int, list[dict]]:
    """The repo's flaky-* artifacts made since `since`, by workflow run id: one listing per artifact name (newest
    first), not one call per run, so a day's sweep costs a few calls instead of hundreds."""
    out: dict[int, list[dict]] = {}
    stamp = since.strftime("%Y-%m-%dT%H:%M:%SZ")
    for name in FLAKY_NAMES:
        for page in range(1, pages + 1):
            got = board.gh("GET", board.R(f"actions/artifacts?name={name}&per_page=100&page={page}")) or {}
            arts = got.get("artifacts", [])
            for a in arts:
                if (a.get("created_at") or "") >= stamp:
                    out.setdefault((a.get("workflow_run") or {}).get("id"), []).append(a)
            if len(arts) < 100 or (arts[-1].get("created_at") or "") < stamp:
                break
    return out


def run_entries(run: dict, arts: list[dict] | None = None) -> list[dict] | None:
    """The flaky entries in one workflow run's `flaky-*` artifacts (`arts`, else listed for the run), or None when
    the run has none (it ran before the reporter, or no shard got as far as the upload)."""
    if arts is None:
        arts = (board.gh("GET", board.R(f"actions/runs/{run['id']}/artifacts?per_page=100")) or {}).get("artifacts", [])
    flaky = [a for a in arts if a["name"].startswith("flaky-") and not a.get("expired")]
    if not flaky:
        return None
    out = []
    for a in flaky:
        if a.get("size_in_bytes", EMPTY_ZIP + 1) <= EMPTY_ZIP:
            continue  # `{"flaky": []}`: nothing to download (most shards; it keeps a sweep inside the API budget)
        r = subprocess.run(["gh", "api", board.R(f"actions/artifacts/{a['id']}/zip")], capture_output=True)
        if r.returncode != 0:
            print(f"flake-ledger: artifact {a['name']} of run {run['id']}: {r.stderr.decode()[:200]}", file=sys.stderr)
            continue
        with zipfile.ZipFile(io.BytesIO(r.stdout)) as z:
            for name in z.namelist():
                if name.endswith(".json"):
                    out += json.loads(z.read(name)).get("flaky", [])
    return out


def is_test_job(job: dict) -> bool:
    return job.get("name", "").startswith("e2e") or job.get("name") == "perf"


def log_entries(run: dict) -> list[dict]:
    """The flaky tests in the list reporter's output of one run's finished e2e and perf jobs (no artifact needed)."""
    jobs = board.gh("GET", board.R(f"actions/runs/{run['id']}/jobs?per_page=100")) or {}
    out = []
    for j in jobs.get("jobs", []):
        if is_test_job(j) and j.get("conclusion") in ("success", "failure"):
            out += log_flaky(board.job_log(j["id"]))
    return out


def rerun_entries(run: dict, attempt: int) -> list[dict]:
    """The vitest tests that failed on `attempt` of a run (its failed jobs' logs). Called for the attempts before a
    green one: vitest has no retry, so a red attempt that a rerun turned green is its flaky outcome (#675)."""
    jobs = board.gh("GET", board.R(f"actions/runs/{run['id']}/attempts/{attempt}/jobs?per_page=100")) or {}
    out = []
    for j in jobs.get("jobs", []):
        if j.get("conclusion") == "failure" and not is_test_job(j):
            out += log_vitest_failed(board.job_log(j["id"]))
    return out


def attempt_run(run: dict, attempt: int) -> dict:
    """The ledger's run record for one earlier attempt: counted once per (run, attempt), linked to that attempt."""
    return {"id": f"{run['id']}.{attempt}", "url": f"{run['html_url']}/attempts/{attempt}", "at": run["created_at"]}


def rerun_found(run: dict) -> list[tuple[dict, list[dict]]]:
    """(attempt record, vitest entries) for every red attempt before a run's green last attempt."""
    if run.get("conclusion") != "success" or int(run.get("run_attempt") or 1) < 2:
        return []
    return [(attempt_run(run, a), rerun_entries(run, a)) for a in range(1, int(run["run_attempt"]))]


def record_rerun(run: dict) -> str:
    """Merge the vitest tests from a green run's earlier red attempts into the ledger (board.note_flake calls it for
    the merge-check rerun pr-merge started). Writes nothing when no test name could be read."""
    found = [(r, e) for r, e in rerun_found(run) if e]
    if not found:
        return ""
    tbl = table()

    def apply(rows):
        for r, entries in found:
            rows = merge(rows, entries, r, tbl)
        return rows

    return upsert(apply)


def recent_runs(wf: str, since: dt.datetime, pages: int = 10) -> list[dict]:
    out = []
    for page in range(1, pages + 1):
        got = board.gh("GET", board.R(f"actions/workflows/{wf}/runs?status=completed&per_page=100&page={page}"
                                      f"&created=>={since.strftime('%Y-%m-%dT%H:%M:%SZ')}")) or {}
        runs = got.get("workflow_runs", [])
        out += runs
        if len(runs) < 100:
            break
    return out


def collect(hours: int, logs: tuple[str, ...] = ()) -> list[tuple[dict, list[dict]]]:
    """(run record, entries) for the completed runs of the last `hours`: each ci.yml and main-e2e run's flaky-*
    artifacts (for a workflow in `logs`, its job logs when it has none), and the vitest failures of any run's red
    attempts before a green rerun (ci.yml, main-e2e and merge-check)."""
    since = dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=hours)
    found = []
    arts = recent_artifacts(since)
    for wf in WORKFLOWS + (board.MERGE_CHECK,):
        for r in recent_runs(wf, since):
            if wf in WORKFLOWS:
                entries = run_entries(r, arts.get(r["id"], []))
                if entries is None and wf in logs:
                    entries = log_entries(r)
                if entries:
                    found.append(({"id": r["id"], "url": r["html_url"], "at": r["created_at"]}, entries))
            found += [(a, e) for a, e in rerun_found(r) if e]
    return found


def gather(hours: int, logs: tuple[str, ...] = (), dry_run: bool = False) -> str:
    found = sorted(collect(hours, logs), key=lambda f: f[0]["at"])  # oldest first: a row keeps its newest line
    tbl = table()

    def apply(rows):
        for r, entries in found:
            rows = merge(rows, entries, r, tbl)
        return rows

    if dry_run:
        c = ledger_comment(board.FLAKE_TICKET)
        print(render(apply(parse(c["body"]) if c else {})))
        return "(dry run, nothing posted)"
    if not found and not ledger_comment(board.FLAKE_TICKET):
        return "(no flaky test found; no ledger posted yet)"
    return upsert(apply)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("post", help="merge one run's flaky.json files into the ledger")
    p.add_argument("--run-url", required=True)
    p.add_argument("--run-id", required=True)
    p.add_argument("--at", default=dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
    p.add_argument("files", nargs="+")
    g = sub.add_parser("gather", help="merge the flaky-* artifacts of the recent ci.yml and main-e2e runs, and the "
                                      "vitest failures of red attempts a rerun turned green")
    g.add_argument("--hours", type=int, default=24)
    g.add_argument("--logs", action="append", default=[], choices=WORKFLOWS, metavar="WORKFLOW",
                   help="for this workflow's runs without a flaky-* artifact, read their e2e and perf job logs (the "
                        "seed). main-e2e.yml is a dozen runs a day; ci.yml is hundreds, so it is left to the artifacts")
    g.add_argument("--dry-run", action="store_true", help="print the ledger instead of posting it")
    a = ap.parse_args(argv)
    if a.cmd == "post":
        entries = load_entries(a.files)
        tbl = table()
        url = upsert(lambda rows: merge(rows, entries, {"id": a.run_id, "url": a.run_url, "at": a.at}, tbl))
    else:
        url = gather(a.hours, tuple(a.logs), a.dry_run)
    print(f"flake ledger: {url}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
