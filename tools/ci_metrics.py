#!/usr/bin/env python3
"""CI metrics (#1135): the numbers behind docs/company.md "CI targets", so each platform run can re-measure them.

From the completed `pull_request` runs of ci.yml in a window (actions REST, through board.gh):

- success-path p75: start to finish of the runs that ended green (run_started_at -> updated_at of the latest attempt).
- all-runs p75: the same over every run that ended green or red (cancelled runs are left out: a newer push replaced
  them, so they never reach a verdict).
- push to green p75: per pushed head (head_sha), from its first run's created_at to the end of the run that turned
  it green, reruns and queue waits included. This is the target's own measure; heads that never went green in the
  window are counted, not timed.
- first-pass green rate: the runs that ended green on attempt 1, of the runs that ended green or red.
- required jobs: board.REQUIRED_CHECKS, and (with --jobs) how many of them did work on an average run (ran longer
  than SKIP_SECONDS, green or red; an affected-only skip succeeds in seconds) plus each job's p75 when it did work
  and ended green.
- job queue wait (with --jobs): per run, the last required job's started_at minus the run's run_started_at. Each job
  queues for a runner on its own, so a run's own created_at -> run_started_at is about 0 and hides this wait.
- red jobs (with --jobs): how many red runs each required job ended red in (failure, timed out or cancelled; the
  jobs to look at for flakes).
- red tests (with --reds): reads the log of every failed e2e shard and lists each failing Playwright test with the
  number of distinct branches it failed on. A test that failed on MAIN_RED_BRANCHES or more unrelated branches in the
  window is marked likely main-red (broken on main, or a flake every PR hits), not the PR's own change; those runs are
  counted, so the share of e2e reds that main causes is one number.

  python3 tools/ci_metrics.py [--days 7 | --since 2026-12-10T23:30:00Z] [--jobs] [--reds] [--json]

It only reads: no rerun, no comment.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import re
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import board  # noqa: E402

WORKFLOW = "ci.yml"
SKIP_SECONDS = 60  # a required job that skips its steps (affected-only plan) finishes in well under a minute
RAN_OK = {None, "success", "skipped", "neutral"}  # any other conclusion (failure, timed_out, cancelled) is a red job
TARGET_MINUTES = 12  # docs/company.md: push to green under 12 min at p75
MAIN_RED_BRANCHES = 3  # a test red on this many distinct PR branches in the window is main's, not one PR's
# Playwright's end-of-run summary in a job log: "<timestamp>   2 failed", then one indented line per test,
# "<timestamp>     [project] › e2e/x.spec.ts:12:3 › title ───", up to the next count ("1 flaky", "40 passed"). Only
# the `failed` block: the numbered "1) [project] › ..." headers above it also list tests that passed on their retry.
SUMMARY_COUNT = re.compile(r"^\S+Z\s+\d+ (\w+)\s*$")
SUMMARY_TEST = re.compile(r"^\S+Z\s+\[[^\]]+\] › (\S+?):\d+:\d+ › (.*?)[\s─]*$")


def ts(s: str | None) -> dt.datetime | None:
    return dt.datetime.fromisoformat(s.replace("Z", "+00:00")) if s else None


def minutes(a: str | None, b: str | None) -> float | None:
    s, e = ts(a), ts(b)
    return (e - s).total_seconds() / 60 if s and e else None


def pct(values: list[float], p: float) -> float | None:
    """Nearest-rank percentile (p in 0..100); None for no values."""
    if not values:
        return None
    v = sorted(values)
    return v[max(0, math.ceil(p / 100 * len(v)) - 1)]


def summarize(runs: list[dict], jobs: dict[int, list[dict]] | None = None) -> dict:
    """The metrics for `runs` (workflow-run records, latest attempt each) and optional `jobs` (run id -> job records
    of that run's latest attempt)."""
    decided = [r for r in runs if r.get("conclusion") in ("success", "failure")]
    green = [r for r in decided if r["conclusion"] == "success"]
    dur = lambda r: minutes(r.get("run_started_at") or r.get("created_at"), r.get("updated_at"))  # noqa: E731
    green_d = [d for d in map(dur, green) if d is not None]
    all_d = [d for d in map(dur, decided) if d is not None]

    heads: dict[str, list[dict]] = {}
    for r in runs:
        heads.setdefault(r.get("head_sha") or str(r["id"]), []).append(r)
    to_green, never = [], 0
    for rs in heads.values():
        first = min(r["created_at"] for r in rs)
        done = [r["updated_at"] for r in rs if r.get("conclusion") == "success"]
        if done:
            to_green.append(minutes(first, min(done)))
        elif any(r.get("conclusion") == "failure" for r in rs):
            never += 1
    first_pass = [r for r in green if (r.get("run_attempt") or 1) == 1]

    out = {
        "runs": len(runs),
        "outcomes": {k: sum(1 for r in runs if r.get("conclusion") == k) for k in ("success", "failure", "cancelled")},
        "success_p50": pct(green_d, 50), "success_p75": pct(green_d, 75), "success_max": max(green_d, default=None),
        "all_p50": pct(all_d, 50), "all_p75": pct(all_d, 75), "all_p90": pct(all_d, 90),
        "push_to_green_p50": pct(to_green, 50), "push_to_green_p75": pct(to_green, 75),
        "heads_green": len(to_green), "heads_never_green": never,
        "first_pass_green_rate": len(first_pass) / len(decided) if decided else None,
        "required_checks": list(board.REQUIRED_CHECKS),
    }
    if jobs is not None:
        worked, per_job, waits, red = [], {}, [], {}
        by_id = {r["id"]: r for r in runs}
        for rid, js in jobs.items():
            run = by_id.get(rid, {})
            starts = [j["started_at"] for j in js if j.get("name") in board.REQUIRED_CHECKS and j.get("started_at")]
            if starts:
                waits.append(minutes(run.get("run_started_at") or run.get("created_at"), max(starts)))
            if run.get("conclusion") == "failure":
                for name in {j.get("name") for j in js
                             if j.get("name") in board.REQUIRED_CHECKS and j.get("conclusion") not in RAN_OK}:
                    red[name] = red.get(name, 0) + 1
            n = 0
            for j in js:
                if j.get("name") not in board.REQUIRED_CHECKS:
                    continue
                m = minutes(j.get("started_at"), j.get("completed_at"))
                if m is not None and m * 60 > SKIP_SECONDS:  # green or red: a job that ran its steps held a runner
                    n += 1
                    if j.get("conclusion") == "success":
                        per_job.setdefault(j["name"], []).append(m)
            if any(j.get("name") in board.REQUIRED_CHECKS for j in js):
                worked.append(n)
        out["required_jobs_that_worked_avg"] = sum(worked) / len(worked) if worked else None
        out["green_job_p75"] = {k: pct(v, 75) for k, v in sorted(per_job.items())}
        out["green_job_runs"] = {k: len(v) for k, v in sorted(per_job.items())}
        waits = [w for w in waits if w is not None]
        out["job_queue_p50"], out["job_queue_p75"] = pct(waits, 50), pct(waits, 75)
        out["red_runs_by_job"] = dict(sorted(red.items(), key=lambda kv: (-kv[1], kv[0])))
    return out


def failed_tests(log: str) -> set[str]:
    """The tests that failed (after their retry) in one Playwright job log, from its summary's `failed` block, as
    "file › title" (project and line left out, so the same test in the whole-suite project `e2e` and in its own
    selected project counts once). Flaky tests (red, then green on the retry) are not in it."""
    out, in_failed = set(), False
    for line in log.splitlines():
        c = SUMMARY_COUNT.match(line)
        if c:
            in_failed = c.group(1) == "failed"
            continue
        m = SUMMARY_TEST.match(line) if in_failed else None
        if m:
            out.add(f"{m.group(1)} › {m.group(2)}")
    return out


def red_tests(failed: list[tuple[dict, dict, set[str]]]) -> dict:
    """From (run, job, failing tests) for each failed e2e job: each test's distinct branches, first and last seen, and
    how many e2e-red runs failed only on likely main-red tests (every failing test seen on MAIN_RED_BRANCHES or more
    branches)."""
    tests: dict[str, dict] = {}
    for run, job, names in failed:
        at = job.get("started_at") or run.get("created_at") or ""
        for t in names:
            e = tests.setdefault(t, {"branches": set(), "jobs": 0, "first": at, "last": at})
            e["branches"].add(run.get("head_branch") or "?")
            e["jobs"] += 1
            e["first"], e["last"] = min(e["first"], at), max(e["last"], at)
    main_red = {t for t, e in tests.items() if len(e["branches"]) >= MAIN_RED_BRANCHES}
    by_run: dict[int, list[set[str]]] = {}
    for run, _, names in failed:
        by_run.setdefault(run["id"], []).append(names)
    only = sum(1 for lst in by_run.values() if all(n and n <= main_red for n in lst))
    rows = sorted(tests.items(), key=lambda kv: (-len(kv[1]["branches"]), -kv[1]["jobs"], kv[0]))
    return {
        "e2e_red_runs": len(by_run),
        "e2e_red_runs_only_main_red": only,
        "unparsed_jobs": sum(1 for _, _, n in failed if not n),
        "tests": [{"test": t, "branches": len(e["branches"]), "jobs": e["jobs"], "first": e["first"],
                   "last": e["last"], "main_red": t in main_red} for t, e in rows],
    }


def render_reds(r: dict, top: int = 15) -> str:
    lines = [f"e2e-red runs: {r['e2e_red_runs']}; failed only on likely main-red tests (each seen on "
             f">= {MAIN_RED_BRANCHES} branches): {r['e2e_red_runs_only_main_red']}"
             + (f"; {r['unparsed_jobs']} failed jobs with no test line (setup or timeout)"
                if r["unparsed_jobs"] else "")]
    for t in r["tests"][:top]:
        mark = "main-red " if t["main_red"] else ""
        lines.append(f"  {mark}{t['branches']} branches, {t['jobs']} jobs, {t['first'][11:16]}-{t['last'][11:16]}: "
                     f"{t['test']}")
    return "\n".join(lines)


def fmt(v, unit=" min") -> str:
    return "-" if v is None else f"{v:.1f}{unit}"


def render(m: dict, window: str) -> str:
    o = m["outcomes"]
    lines = [
        f"ci.yml pull_request runs, {window}: {m['runs']} completed "
        f"({o['success']} success, {o['failure']} failure, {o['cancelled']} cancelled)",
        f"push to green p75: {fmt(m['push_to_green_p75'])} (p50 {fmt(m['push_to_green_p50'])}; "
        f"{m['heads_green']} heads went green, {m['heads_never_green']} only red; target < {TARGET_MINUTES} min)",
        f"success-path p75: {fmt(m['success_p75'])} (p50 {fmt(m['success_p50'])}, max {fmt(m['success_max'])})",
        f"all-runs p75: {fmt(m['all_p75'])} (p50 {fmt(m['all_p50'])}, p90 {fmt(m['all_p90'])}; green or red)",
        "first-pass green rate: " + ("-" if m["first_pass_green_rate"] is None
                                     else f"{100 * m['first_pass_green_rate']:.0f}%"),
        f"required jobs: {len(m['required_checks'])} ({', '.join(m['required_checks'])})",
    ]
    if "required_jobs_that_worked_avg" in m:
        lines.append(f"required jobs that did work (> {SKIP_SECONDS} s), average per run: "
                     f"{fmt(m['required_jobs_that_worked_avg'], '')}")
        for k, v in m["green_job_p75"].items():
            lines.append(f"  {k}: green p75 {fmt(v)} over {m['green_job_runs'][k]} runs")
        lines.append(f"job queue wait p75: {fmt(m['job_queue_p75'])} (p50 {fmt(m['job_queue_p50'])}; "
                     "run start to the last required job's start)")
        lines.append("red runs by failing required job: "
                     + (", ".join(f"{k} {v}" for k, v in m["red_runs_by_job"].items()) or "-"))
    return "\n".join(lines)


def fetch_runs(since: str, pages: int = 10) -> list[dict]:
    out = []
    for page in range(1, pages + 1):
        got = board.gh("GET", board.R(f"actions/workflows/{WORKFLOW}/runs?event=pull_request&status=completed"
                                      f"&per_page=100&page={page}&created=>={since}")) or {}
        rs = got.get("workflow_runs", [])
        out += rs
        if len(rs) < 100:
            break
    return out


def fetch_jobs(run_id: int) -> list[dict]:
    got = board.gh("GET", board.R(f"actions/runs/{run_id}/jobs?per_page=100")) or {}
    return got.get("jobs", [])


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--days", type=int, default=7)
    ap.add_argument("--since", help="ISO time to start the window at (overrides --days), e.g. a fix's merge time")
    ap.add_argument("--jobs", action="store_true", help="also read each green or red run's jobs (one call per run)")
    ap.add_argument("--reds", action="store_true",
                    help="also read each failed e2e shard's log, rank its failing tests by branches (implies --jobs)")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    if a.since:
        since = ts(a.since).astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        window = f"since {since}"
    else:
        since = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=a.days)).strftime("%Y-%m-%dT%H:%M:%SZ")
        window = f"last {a.days} days (since {since})"
    runs = fetch_runs(since)
    jobs = None
    if a.jobs or a.reds:
        jobs = {r["id"]: fetch_jobs(r["id"]) for r in runs if r.get("conclusion") in ("success", "failure")}
    m = summarize(runs, jobs)
    text = render(m, window)
    if a.reds:
        by_id = {r["id"]: r for r in runs}
        failed = [(by_id[rid], j, failed_tests(board.job_log(j["id"])))
                  for rid, js in jobs.items() for j in js
                  if (j.get("name") or "").startswith("e2e (") and j.get("conclusion") not in RAN_OK]
        m["reds"] = red_tests(failed)
        text += "\n" + render_reds(m["reds"])
    print(json.dumps(m, indent=2) if a.json else text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
