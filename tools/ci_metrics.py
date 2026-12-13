#!/usr/bin/env python3
"""CI metrics (#1135): the numbers behind docs/company.md "CI targets", so each platform run can re-measure them.

From the completed `pull_request` runs of ci.yml in a window (actions REST, through board.gh):

- success-path p75: start to finish of the runs that ended green (run_started_at -> updated_at of the latest attempt).
- all-runs p75: the same over every run that ended green or red (cancelled runs are left out: a newer push replaced
  them, so they never reach a verdict).
- push to green p75: per pushed head (head_sha), from its first run's created_at to the end of the run that turned
  it green, reruns and queue waits included. This is the target's own measure; heads that never went green in the
  window are counted, not timed.
- where push to green goes (push_to_green_parts): per green head, the minutes before its green attempt started
  (red attempts, reruns), and the green run itself, split with --jobs into waiting for runners and jobs running;
  p50/p75 and each part's share of all push-to-green minutes, and the biggest part named as the limit.
- first-pass green rate: the runs that ended green on attempt 1, of the runs that ended green or red.
- targets: one line, each docs/company.md target (push to green p75 < TARGET_MINUTES, first-pass green >=
  FIRST_PASS_TARGET) met or MISSED, and the required-job count.
- required jobs: board.REQUIRED_CHECKS, and (with --jobs) how many of them did work on an average run (ran longer
  than SKIP_SECONDS, green or red; an affected-only skip succeeds in seconds) plus each job's p75 when it did work
  and ended green.
- job queue wait (with --jobs): per run, the last required job's started_at minus the run's run_started_at. Each job
  queues for a runner on its own, so a run's own created_at -> run_started_at is about 0 and hides this wait.
- red jobs (with --jobs): how many red runs each required job ended red in (failure, timed out or cancelled; the
  jobs to look at for flakes).
- check-stopped runs (#1606): a red `check` cancels the rest of its pull_request run (ci.yml's last check step), so
  GitHub may conclude the run `cancelled`. Every run that is not green has its jobs read (one call each), and a run
  whose `check` failed is RED on check (conclusion "failure", `stopped_by_check`), never "replaced by a newer push";
  its cancelled shards and perf are not red jobs. Runner-minutes saved: per cancelled e2e/perf job of such a run, its
  typical green time (the window's p50 for that job with --jobs, else STOPPED_JOB_MINUTES) minus what it ran. An
  upper bound: a shard still queued when check failed counts in full though its plan might have skipped it.
- red tests (with --reds): reads the log of every failed e2e shard and lists each failing Playwright test with the
  number of distinct branches it failed on. A test that failed on MAIN_RED_BRANCHES or more unrelated branches in the
  window is marked likely main-red (broken on main, or a flake every PR hits), not the PR's own change; those runs are
  counted, so the share of e2e reds that main causes is one number. Also, every red `check` by the step it first
  failed in (#1802: format, lint and build reds are what board.py pr-open's local gate stops before a push), so the
  gate's effect is one line: `check reds by step`.

- merge-check (with --merge-check): the runs of merge-check.yml (board.py pr-merge's one-job `check` of main plus a
  PR, #402) in the window, the biggest runner cost outside PR runs. Runs, outcomes and minutes (run start to end: one
  job, so its queue wait is in it), PRs checked (each batch member counts) and runs per PR, and rechecks: the runs
  that checked a PR again after it already had a green merge-check in the window (main moved in an overlapping
  package before the PR merged). Each red run is read once (one jobs call) for the step it failed in: `check the
  inputs` (stale: the PR moved, merged or closed before the run started), `merge the PR's head onto main` (a
  conflict, which GitHub's own mergeable check also catches), or any later step (build, lint, typecheck, tests: a
  break the PR's own CI missed, the one thing merge-check is for). Reds are split into first runs and rechecks, so
  what a recheck buys is one number. A PR is told apart by number only: a batch's run-name gives no member heads.
  Each `check` red is listed with its run id, PRs, step and the vitest tests that failed in it (one log read per such
  run), and a test red in check reds of two or more different PR sets is marked a likely flake, so whether a recheck
  caught a real break needs no manual log reading. Merge-check runs per merged PR (#1642): the window's runs over the
  PRs merged in it (closed pulls, newest updated first, read until one was updated before the window), and how many
  of those merged PRs any run checked, and in a batch run: what batching first checks (#1642) saves shows up here.
  Queued-to-start (#1871): per run that got a runner (green or red), the minutes from its dispatch (created_at) to
  its start: with --jobs, its job's started_at (one jobs call per such run: the runner wait); without, the run's
  run_started_at (only the wait in merge-check.yml's concurrency group, which holds one waiting run). Cancelled as
  stale: cancelled runs whose main sha (from the run-name) is not the one the next run dispatched after it was on,
  i.e. main had moved before it finished; board.py pr-merge cancels such runs while they wait (#1871).

- runner-minutes (with --runner-minutes [--max-runs 150], #1522; one jobs call per run, newest runs first): the minutes each job held a runner (started_at -> completed_at of
  every job of the run's latest attempt), summed per ci.yml PR run (p50/p75/total) and per workflow over every
  workflow's completed runs in the window, split by event (#1801), with ci.yml PR runs' share of the total. Per
  workflow and event, and over all: runner-minutes per hour of the span read (first job start to last job end), job
  queue wait p50/p75 (each job's created_at -> started_at, jobs that got a runner), and the peak number of jobs
  holding a runner at once (the concurrency limit PRs queue behind) with when it began. On full-suite PR runs
  (all four e2e shards did work and ended green) the slowest shard over the mean shard: the e2e critical path that
  e2e/shards.mjs balances by e2e/durations.json. The same for main-e2e.yml's green full-suite runs, which shard the
  same way and are the only full-suite runs while PR pushes plan no shard (ci.yml's E2E_DRAIN).
- merge groups (with --merge-group, #1737): ci.yml's `merge_group` runs created in the window, any status (one list
  call per 100 runs): total, green, red, cancelled as stale (nothing but a gone group cancels a merge-group run: ci.yml's
  self-cancel step, board.py's sweep, or a person; a job past its timeout-minutes can also end a run cancelled),
  still queued or running; wall minutes (run start to end, queue
  waits between jobs included) and, with --runner-minutes, the runner-minutes of the ones read; builds per PR (from
  the gh-readonly-queue/<base>/pr-<n>-<sha> branch) and the PRs built most.
- spec durations (--spec-durations RUN_ID): each e2e spec file's seconds summed from the `list` reporter lines of that
  run's e2e shard logs (every attempt, retries included), as JSON for e2e/durations.json. Run it on a full-suite run.

- window end (--until ISO): the window is [--since, --until), or the --days before --until; runs created at or after
  --until are left out, so a past window measures the same however late it is read.
- before and after (--compare ISO, #1135): the same PR-run metrics for the --days before that time (a fix's merge) and
  the --days from it (up to now), side by side with each change, the targets line of each side, and #1135's
  acceptance line: all-runs p75 under TARGET_MINUTES over a full window after. A head is in the window its run was
  created in. PR runs only: not with --reds, --merge-check, --runner-minutes or --merge-group.

- REST budget (#1957): the token's 5,000 calls an hour are shared by every lane, and board.py pr-merge refuses under
  500. So every run lists its runs first (a call per 100), then prints an estimate of the jobs and log reads that
  follow (one per run whose jobs are read and not cached, one per red run whose logs --reds or --merge-check read),
  and the quota left (the lists' x-ratelimit headers). It refuses (exit 3, one line naming the reset time) when the
  quota minus the estimate is under QUOTA_FLOOR (1,000), unless --force-quota. --jobs and --reds read the newest
  --max-runs PR runs (default 150), like --runner-minutes. A completed run attempt's job list is kept on disk
  (INSPA_CI_METRICS_CACHE, default ci-jobs/ in board.py's cache dir; keyed by repo, run id and attempt), so a second
  measurement the same hour reads only the runs it has not seen. The last stderr line is the calls made and the quota
  left.

  python3 tools/ci_metrics.py [--days 7 | --since 2026-12-10T23:30:00Z] [--until ISO] [--jobs] [--reds]
                              [--merge-check] [--runner-minutes] [--max-runs 150] [--merge-group] [--force-quota]
                              [--json]
  python3 tools/ci_metrics.py --compare 2026-12-12T08:08:00Z [--days 7] [--jobs] [--json]
  python3 tools/ci_metrics.py --spec-durations 48833705548 > e2e/durations.json

It only reads: no rerun, no comment.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import re
import os
import pathlib
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import board  # noqa: E402

WORKFLOW = "ci.yml"
SKIP_SECONDS = 60  # a required job that skips its steps (affected-only plan) finishes in well under a minute
RAN_OK = {None, "success", "skipped", "neutral"}  # any other conclusion (failure, timed_out, cancelled) is a red job
TARGET_MINUTES = 12  # docs/company.md: push to green under 12 min at p75
FIRST_PASS_TARGET = 0.75  # first push green on its first attempt (#1135, #1802)
PART_LABELS = {"before_green_attempt": "before the green attempt (reds, reruns, its wait to start)",
               "green_queue": "green run waiting for runners", "green_work": "green run's jobs running",
               "green_run": "green run, start to end"}
STOPPED_JOB_MINUTES = 8.0  # an e2e shard's or perf's green time when the window has none (ci.yml: slowest green ~8)
MAIN_RED_BRANCHES = 3  # a test red on this many distinct PR branches in the window is main's, not one PR's
# Playwright's end-of-run summary in a job log: "<timestamp>   2 failed", then one indented line per test,
# "<timestamp>     [project] › e2e/x.spec.ts:12:3 › title ───", up to the next count ("1 flaky", "40 passed"). Only
# the `failed` block: the numbered "1) [project] › ..." headers above it also list tests that passed on their retry.
SUMMARY_COUNT = re.compile(r"^\S+Z\s+\d+ (\w+)\s*$")
SUMMARY_TEST = re.compile(r"^\S+Z\s+\[[^\]]+\] › (\S+?):\d+:\d+ › (.*?)[\s─]*$")
# A finished attempt in the `list` reporter's log: "<timestamp>   ✓   12 [project] › e2e/x.spec.ts:12:3 › title (5.0s)"
# (✘ for a failed attempt, a retry included; a skipped test, "-", has no duration).
TEST_LINE = re.compile(r"^\S+Z\s+[✓✘]\s+\d+ \[[^\]]+\] › (e2e/[\w.-]+\.spec\.ts):\d+:\d+ › .*\((\d+(?:\.\d+)?)(ms|s|m)\)\s*$")
TEST_UNIT = {"ms": 0.001, "s": 1.0, "m": 60.0}
E2E_SHARDS = [f"{board.E2E} ({i})" for i in range(1, 7)]  # ci.yml's 6 shards (#1687: only planned ones start)
# A full-suite PR run's shard count: 4 until #1522 part 4, 6 since. A selective plan stops below half the suite, so
# at most 5 shards (e2e/affected.mjs CI_PER_SHARD), and 6 green shards is always the whole suite.
FULL_SUITE_SHARDS = (4, 6)
CI_JOBS = [*board.REQUIRED_CHECKS, *E2E_SHARDS]  # ci.yml's jobs on a PR (#1687: the shards are no longer required by name)
STEP_JOBS = ("check", "perf")  # with --jobs, each green one's steps in minutes (#1872: where the 7-min budget goes)
STEP_TOP = 6  # the slowest steps listed per job; the rest are summed into one line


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


def check_failed(js: list[dict]) -> bool:
    """Whether a run's `check` job went red: its conclusion, or a failed step (should the run's cancel have reached
    the job before it reported, #1606)."""
    for j in js:
        if j.get("name") == "check":
            return j.get("conclusion") in ("failure", "timed_out") \
                or any(st.get("conclusion") == "failure" for st in j.get("steps") or [])
    return False


def classify(runs: list[dict], jobs: dict[int, list[dict]]) -> list[dict]:
    """The runs, with each one whose `check` failed marked `stopped_by_check` and concluded "failure" (#1606): ci.yml
    cancels the rest of a run when check fails, which GitHub may report as a cancelled run. A run cancelled while
    check was green or still running stays cancelled (a newer push replaced it)."""
    out = []
    for r in runs:
        js = jobs.get(r["id"])
        if r.get("conclusion") in ("failure", "cancelled") and js and check_failed(js) \
                and any(j.get("conclusion") == "cancelled" for j in js if j.get("name") != "check"):
            r = {**r, "conclusion": "failure", "stopped_by_check": True}
        out.append(r)
    return out


def stopped_jobs(j: dict) -> bool:
    return j.get("conclusion") == "cancelled" and ((j.get("name") or "").startswith("e2e (") or j.get("name") == "perf")


def saved_minutes(runs: list[dict], jobs: dict[int, list[dict]], typical: dict[str, float]) -> dict:
    """Runner-minutes the check-stopped runs did not spend (#1606): per cancelled e2e/perf job, its typical green time
    minus what it ran (0 for one still queued), never below 0."""
    saved, n, stopped = 0.0, 0, [r for r in runs if r.get("stopped_by_check")]
    for r in stopped:
        for j in jobs.get(r["id"], []):
            if not stopped_jobs(j):
                continue
            # A job that never got a runner has no steps, and its started_at is when it was queued (#1612).
            ran = (minutes(j.get("started_at"), j.get("completed_at")) or 0.0) if j.get("steps") else 0.0
            saved += max(0.0, typical.get(j["name"], STOPPED_JOB_MINUTES) - ran)
            n += 1
    return {"runs": len(stopped), "jobs_stopped": n, "minutes_saved": saved}


PARTS = ("before_green_attempt", "green_queue", "green_work", "green_run")


def push_to_green_parts(heads: dict[str, list[dict]], jobs: dict[int, list[dict]] | None = None) -> dict | None:
    """Where each green head's push-to-green minutes went (#1135), so a platform run knows which lever is the limit:
    - before_green_attempt: the head's first run created -> the green attempt's start (red attempts, reruns, the
      queue before the green attempt began; for a first-pass green, the run's own wait to start, about 0);
    - green_run: the green attempt's start -> its end; with that run's jobs it splits into
      green_queue (start -> the last ci.yml job's start: waiting for runners, plan included) and
      green_work (the rest: the critical path of jobs actually running).
    Each part: p50, p75 over heads and its share of the summed push-to-green minutes; `limit` names the biggest of
    before_green_attempt, green_queue and green_work (green_run when jobs were not read)."""
    rows = []
    for rs in heads.values():
        greens = [r for r in rs if r.get("conclusion") == "success"]
        if not greens:
            continue
        g = min(greens, key=lambda r: r["updated_at"])
        first = min(r["created_at"] for r in rs)
        start = g.get("run_started_at") or g.get("created_at")
        total = minutes(first, g["updated_at"])
        if total is None:
            continue
        row = {"total": total, "before_green_attempt": max(0.0, minutes(first, start) or 0.0),
               "green_run": max(0.0, minutes(start, g["updated_at"]) or 0.0)}
        starts = [j["started_at"] for j in (jobs or {}).get(g["id"], [])
                  if j.get("name") in CI_JOBS and j.get("started_at")]
        if starts:
            row["green_queue"] = min(row["green_run"], max(0.0, minutes(start, max(starts)) or 0.0))
            row["green_work"] = row["green_run"] - row["green_queue"]
        rows.append(row)
    if not rows:
        return None
    total = sum(r["total"] for r in rows)
    out = {"heads": len(rows), "heads_with_jobs": sum(1 for r in rows if "green_queue" in r)}
    for k in PARTS:
        v = [r[k] for r in rows if k in r]
        # A share is over the heads that have the part, so a split read for only some heads is not understated.
        base = sum(r["total"] for r in rows if k in r)
        out[k] = {"p50": pct(v, 50), "p75": pct(v, 75), "share": (sum(v) / base) if v and base else None}
    split = out["heads_with_jobs"] == len(rows)
    cands = ("before_green_attempt", "green_queue", "green_work") if split else ("before_green_attempt", "green_run")
    out["limit"] = max(cands, key=lambda k: out[k]["share"] or 0.0) if total else None
    return out


def green_steps(steps: dict[str, list[float]]) -> list[dict]:
    """One job's green step minutes (step name -> one value per green run) as rows, slowest p75 first (#1872). A step
    a run skipped reads 0 there; a step missing from a run (another version of the workflow) is left out of it."""
    rows = [{"step": k, "p50": pct(v, 50), "p75": pct(v, 75), "runs": len(v)} for k, v in steps.items()]
    return sorted(rows, key=lambda r: (-(r["p75"] or 0), r["step"]))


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
        "push_to_green_parts": push_to_green_parts(heads, jobs),
    }
    if jobs is not None:
        worked, per_job, waits, red, per_step = [], {}, [], {}, {}
        by_id = {r["id"]: r for r in runs}
        for rid, js in jobs.items():
            run = by_id.get(rid, {})
            starts = [j["started_at"] for j in js if j.get("name") in CI_JOBS and j.get("started_at")]
            if starts and not run.get("stopped_by_check"):  # #1606: its unstarted shards never waited it out
                waits.append(minutes(run.get("run_started_at") or run.get("created_at"), max(starts)))
            if run.get("conclusion") == "failure":
                # A check-stopped run (#1606) is red on check: its cancelled shards and perf never got to a verdict.
                names = {"check"} if run.get("stopped_by_check") else {
                    j.get("name") for j in js
                    if j.get("name") in CI_JOBS and j.get("conclusion") not in RAN_OK}
                for name in names:
                    red[name] = red.get(name, 0) + 1
            if run.get("stopped_by_check"):
                continue  # its shards never started or were cut short: no work to count
            n = 0
            for j in js:
                if j.get("name") not in CI_JOBS:
                    continue
                m = minutes(j.get("started_at"), j.get("completed_at"))
                if m is not None and m * 60 > SKIP_SECONDS:  # green or red: a job that ran its steps held a runner
                    n += 1
                    if j.get("conclusion") == "success":
                        per_job.setdefault(j["name"], []).append(m)
                        if j["name"] in STEP_JOBS:
                            for st in j.get("steps") or []:
                                sm = minutes(st.get("started_at"), st.get("completed_at"))
                                if sm is not None and st.get("name"):
                                    per_step.setdefault(j["name"], {}).setdefault(st["name"], []).append(sm)
            if any(j.get("name") in CI_JOBS for j in js):
                worked.append(n)
        out["required_jobs_that_worked_avg"] = sum(worked) / len(worked) if worked else None
        out["green_job_p75"] = {k: pct(v, 75) for k, v in sorted(per_job.items())}
        out["green_job_runs"] = {k: len(v) for k, v in sorted(per_job.items())}
        out["green_step_minutes"] = {k: green_steps(v) for k, v in sorted(per_step.items())}
        waits = [w for w in waits if w is not None]
        out["job_queue_p50"], out["job_queue_p75"] = pct(waits, 50), pct(waits, 75)
        out["red_runs_by_job"] = dict(sorted(red.items(), key=lambda kv: (-kv[1], kv[0])))
    typical = {}
    if jobs is not None:
        per = {}
        for r in runs:
            if r.get("conclusion") == "success":
                for j in jobs.get(r["id"], []):
                    m = minutes(j.get("started_at"), j.get("completed_at"))
                    if j.get("conclusion") == "success" and m is not None and m * 60 > SKIP_SECONDS:
                        per.setdefault(j["name"], []).append(m)
        typical = {k: pct(v, 50) for k, v in per.items()}
    out["check_stopped"] = saved_minutes(runs, jobs or {}, typical)
    out["check_stopped"]["typical_from_window"] = sorted(k for k in typical if k.startswith("e2e (") or k == "perf")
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


def red_tests(failed: list[tuple[dict, dict, set[str]]], main_failed: list[tuple[dict, dict, set[str]]] = (),
              lane=None) -> dict:
    """From (run, job, failing tests) for each failed e2e job of a PR run (`failed`) and of a main-e2e run on main
    (`main_failed`): each test's distinct branches (names too), its fails on main (main-e2e runs), first and last seen,
    its owning lane (`lane(file)`, when given) and how many e2e-red PR runs failed only on likely main-red tests (every
    failing test seen on MAIN_RED_BRANCHES or more branches). A test is `to_file` (the flake ledger files or updates its
    lane ticket) when it is main-red or failed on main."""
    tests: dict[str, dict] = {}

    def row(t: str, at: str, run: dict) -> dict:
        e = tests.setdefault(t, {"branches": set(), "jobs": 0, "main": set(), "first": at, "last": at, "run": ""})
        e["first"], e["last"] = min(e["first"], at), max(e["last"], at)
        # The newest red run's created_at: when its code was fixed (a PR run tests the merge ref of that moment; a
        # rerun keeps it), so a fix that closed its ticket after it came too late for that run (red_ledger's "fixed").
        e["run"] = max(e["run"], run.get("created_at") or at)
        return e

    for run, job, names in failed:
        at = job.get("started_at") or run.get("created_at") or ""
        for t in names:
            e = row(t, at, run)
            e["branches"].add(run.get("head_branch") or "?")
            e["jobs"] += 1
    for run, job, names in main_failed:
        at = job.get("started_at") or run.get("created_at") or ""
        for t in names:
            row(t, at, run)["main"].add(run["id"])
    main_red = {t for t, e in tests.items() if len(e["branches"]) >= MAIN_RED_BRANCHES}
    by_run: dict[int, list[set[str]]] = {}
    for run, _, names in failed:
        by_run.setdefault(run["id"], []).append(names)
    only = sum(1 for lst in by_run.values() if all(n and n <= main_red for n in lst))
    rows = sorted(tests.items(), key=lambda kv: (-len(kv[1]["branches"]) - len(kv[1]["main"]), -kv[1]["jobs"], kv[0]))
    return {
        "e2e_red_runs": len(by_run),
        "e2e_red_runs_only_main_red": only,
        "main_red_runs": len({run["id"] for run, _, names in main_failed}),
        "unparsed_jobs": sum(1 for _, _, n in list(failed) + list(main_failed) if not n),
        "tests": [{"test": t, "file": t.split(" › ")[0], "branches": len(e["branches"]),
                   "branch_names": sorted(e["branches"]), "jobs": e["jobs"], "main_fails": len(e["main"]),
                   "first": e["first"], "last": e["last"], "last_run": e["run"], "main_red": t in main_red,
                   "to_file": t in main_red or bool(e["main"]),
                   "lane": lane(t.split(" › ")[0]) if lane else None} for t, e in rows],
    }


def check_red_steps(runs: list[dict], jobs: dict[int, list[dict]]) -> dict:
    """#1802: each red `check` job of the window's runs by its first failed step (GitHub names an unnamed step `Run
    <command>`). A check-stopped run (#1606) counts too: its job ends `cancelled`, its failed step stays `failure`.
    A check that failed with no failed step (a timeout, a runner lost) is `no failed step`."""
    by_step: dict[str, int] = {}
    for r in runs:
        for j in jobs.get(r["id"]) or []:
            if j.get("name") != "check" or not check_failed([j]):
                continue
            step = next((st.get("name") for st in j.get("steps") or [] if st.get("conclusion") == "failure"), None)
            key = step or "no failed step"
            by_step[key] = by_step.get(key, 0) + 1
    return {"check_red_runs": sum(by_step.values()),
            "by_step": dict(sorted(by_step.items(), key=lambda kv: (-kv[1], kv[0])))}


def render_check_steps(c: dict) -> str:
    if not c["check_red_runs"]:
        return "check reds by step: none"
    return f"check reds by step ({c['check_red_runs']} red check jobs): " + ", ".join(
        f"{step} {n}" for step, n in c["by_step"].items())


def render_reds(r: dict, top: int = 15) -> str:
    lines = [f"e2e-red runs: {r['e2e_red_runs']}; failed only on likely main-red tests (each seen on "
             f">= {MAIN_RED_BRANCHES} branches): {r['e2e_red_runs_only_main_red']}"
             + (f"; main-e2e red runs on main: {r['main_red_runs']}" if r.get("main_red_runs") else "")
             + (f"; {r['unparsed_jobs']} failed jobs with no test line (setup or timeout)"
                if r["unparsed_jobs"] else "")]
    if r.get("check_steps"):
        lines.insert(0, render_check_steps(r["check_steps"]))
    for t in r["tests"][:top]:
        mark = "main-red " if t["main_red"] else ""
        on_main = f", {t['main_fails']} on main" if t.get("main_fails") else ""
        lane = f" [{t['lane']}]" if t.get("lane") else ""
        lines.append(f"  {mark}{t['branches']} branches, {t['jobs']} jobs{on_main}, {t['first'][11:16]}-"
                     f"{t['last'][11:16]}: {t['test']}{lane}")
    return "\n".join(lines)


def fmt(v, unit=" min") -> str:
    return "-" if v is None else f"{v:.1f}{unit}"


def render_parts(p: dict | None) -> list[str]:
    """push_to_green_parts as indented lines under push to green, the limit named (#1135)."""
    if not p:
        return []
    split = p["green_queue"]["p50"] is not None
    keys = [k for k in PARTS if p[k]["p50"] is not None and not (k == "green_run" and split)]
    out = [f"  {PART_LABELS[k]}: p75 {fmt(p[k]['p75'])} (p50 {fmt(p[k]['p50'])}), "
           f"{100 * (p[k]['share'] or 0):.0f}% of push-to-green minutes" for k in keys]
    if p["heads_with_jobs"] and p["heads_with_jobs"] < p["heads"]:
        out.append(f"  (runner wait and job time split for {p['heads_with_jobs']} of {p['heads']} heads)")
    if p["limit"]:
        out.append(f"  limit: {PART_LABELS[p['limit']]}" + ("" if p["heads_with_jobs"] else
                                                              " (add --jobs to split runner wait from job time)"))
    return out


def render_targets(m: dict) -> str:
    """One line: each docs/company.md CI target, measured, met or missed (#1135)."""
    p75, fp = m["push_to_green_p75"], m["first_pass_green_rate"]
    ok = lambda good: "-" if good is None else ("met" if good else "MISSED")  # noqa: E731
    return (f"targets: push to green p75 < {TARGET_MINUTES} min {ok(None if p75 is None else p75 < TARGET_MINUTES)}; "
            f"first-pass green >= {100 * FIRST_PASS_TARGET:.0f}% "
            f"{ok(None if fp is None else fp >= FIRST_PASS_TARGET)}; "
            f"required jobs {len(m['required_checks'])}")


def render(m: dict, window: str) -> str:
    o = m["outcomes"]
    lines = [
        f"ci.yml pull_request runs, {window}: {m['runs']} completed "
        f"({o['success']} success, {o['failure']} failure, {o['cancelled']} cancelled)",
        f"push to green p75: {fmt(m['push_to_green_p75'])} (p50 {fmt(m['push_to_green_p50'])}; "
        f"{m['heads_green']} heads went green, {m['heads_never_green']} only red; target < {TARGET_MINUTES} min)",
        *render_parts(m.get("push_to_green_parts")),
        f"success-path p75: {fmt(m['success_p75'])} (p50 {fmt(m['success_p50'])}, max {fmt(m['success_max'])})",
        f"all-runs p75: {fmt(m['all_p75'])} (p50 {fmt(m['all_p50'])}, p90 {fmt(m['all_p90'])}; green or red)",
        "first-pass green rate: " + ("-" if m["first_pass_green_rate"] is None
                                     else f"{100 * m['first_pass_green_rate']:.0f}%"),
        f"required jobs: {len(m['required_checks'])} ({', '.join(m['required_checks'])})",
        render_targets(m),
    ]
    cs = m.get("check_stopped")
    if cs:
        lines.append(f"check-stopped runs (#1606): {cs['runs']} (red on check, counted as failure); "
                     f"{cs['jobs_stopped']} e2e/perf jobs cancelled, ~{fmt(cs['minutes_saved'], '')} runner-minutes "
                     "saved (each job's typical green time minus what it ran; typical = "
                     + ("the window's p50 with --jobs" if cs["typical_from_window"]
                        else f"{STOPPED_JOB_MINUTES:.0f} min, no --jobs") + ")")
    if "required_jobs_that_worked_avg" in m:
        lines.append(f"required jobs that did work (> {SKIP_SECONDS} s), average per run: "
                     f"{fmt(m['required_jobs_that_worked_avg'], '')}")
        for k, v in m["green_job_p75"].items():
            lines.append(f"  {k}: green p75 {fmt(v)} over {m['green_job_runs'][k]} runs")
            rows = m.get("green_step_minutes", {}).get(k) or []
            for r in rows[:STEP_TOP]:
                lines.append(f"    step {r['step']}: p75 {fmt(r['p75'])} (p50 {fmt(r['p50'])}, {r['runs']} runs)")
            if rows[STEP_TOP:]:
                rest = sum(r["p75"] or 0 for r in rows[STEP_TOP:])
                lines.append(f"    {len(rows) - STEP_TOP} other steps: p75 {fmt(rest)} together")
        lines.append(f"job queue wait p75: {fmt(m['job_queue_p75'])} (p50 {fmt(m['job_queue_p50'])}; "
                     "run start to the last required job's start)")
        lines.append("red runs by failing required job: "
                     + (", ".join(f"{k} {v}" for k, v in m["red_runs_by_job"].items()) or "-"))
    return "\n".join(lines)


ISO = "%Y-%m-%dT%H:%M:%SZ"


def iso(t: dt.datetime) -> str:
    return t.astimezone(dt.timezone.utc).strftime(ISO)


def measure(since: str, until: str | None, read_green: bool,
            runs: list[dict] | None = None) -> tuple[list[dict], dict, dict | None, dict]:
    """The PR runs created in [since, until) (or `runs`, already listed) and their metrics: (runs, every job list
    read, the decided runs' jobs or None, summarize's dict). Every run that is not green has its jobs read, to tell a
    check-stopped run (#1606) from one a newer push replaced; green ones too with `read_green` (--jobs, --reds)."""
    runs = fetch_runs(since, until=until) if runs is None else runs
    known = {r["id"]: run_jobs(r) for r in to_read(runs, read_green)}
    runs = classify(runs, known)
    decided = {r["id"]: r for r in runs if r.get("conclusion") in ("success", "failure")}
    jobs = {rid: js for rid, js in known.items() if rid in decided} if read_green else None
    m = summarize(runs, jobs)
    if jobs is None:  # no --jobs: the saved minutes still come from the check-stopped runs' own jobs
        m["check_stopped"] = {**saved_minutes(runs, known, {}), "typical_from_window": []}
    return runs, known, jobs, m


# (label, key, kind): the rows of the before/after table; kind "min" is minutes (lower is better), "pct" a rate
# (higher is better), "n" a count.
COMPARE_ROWS = [("PR runs completed", "runs", "n"), ("push to green p75", "push_to_green_p75", "min"),
                ("push to green p50", "push_to_green_p50", "min"), ("all-runs p75", "all_p75", "min"),
                ("success-path p75", "success_p75", "min"), ("first-pass green", "first_pass_green_rate", "pct"),
                ("job queue wait p75", "job_queue_p75", "min"),
                ("required jobs that did work", "required_jobs_that_worked_avg", "n")]


def compare(before: dict, after: dict, at: str, days: float, after_days: float) -> dict:
    """The before/after table for --compare (#1135): each row's two values and the change, the limit each side names,
    and the ticket's acceptance (all-runs p75 < TARGET_MINUTES over a full window after `at`): None until the after
    window is `days` long."""
    rows = []
    for label, key, kind in COMPARE_ROWS:
        b, a = before.get(key), after.get(key)
        if key not in before and key not in after:
            continue  # job rows only with --jobs
        rows.append({"label": label, "key": key, "kind": kind, "before": b, "after": a,
                     "change": None if a is None or b is None else a - b})
    limit = lambda m: (m.get("push_to_green_parts") or {}).get("limit")  # noqa: E731
    p75 = after.get("all_p75")
    full = after_days >= days - 1e-9
    return {"at": at, "days": days, "after_days": after_days, "rows": rows,
            "limit": {"before": limit(before), "after": limit(after)},
            "acceptance": {"all_p75": p75, "full_window": full,
                           "met": None if p75 is None or not full else p75 < TARGET_MINUTES}}


def render_compare(c: dict, before: dict, after: dict, windows: tuple[str, str]) -> str:
    def val(v, kind):
        if v is None:
            return "-"
        return f"{100 * v:.0f}%" if kind == "pct" else (f"{v:.1f} min" if kind == "min" else f"{v:g}"
                                                         if float(v).is_integer() else f"{v:.1f}")

    def chg(v, kind):
        if v is None:
            return "-"
        return f"{100 * v:+.0f} pts" if kind == "pct" else (f"{v:+.1f} min" if kind == "min" else f"{v:+g}"
                                                             if float(v).is_integer() else f"{v:+.1f}")

    lines = [f"ci.yml pull_request runs before and after {c['at']} ({c['days']:g} days each side)",
             f"  before: {windows[0]}", f"  after:  {windows[1]}",
             f"{'':30}{'before':>12}{'after':>12}{'change':>12}"]
    lines += [f"{r['label']:30}{val(r['before'], r['kind']):>12}{val(r['after'], r['kind']):>12}"
              f"{chg(r['change'], r['kind']):>12}" for r in c["rows"]]
    lim = c["limit"]
    if lim["before"] or lim["after"]:
        lines.append("limit: before " + (PART_LABELS.get(lim["before"]) or "-")
                     + "; after " + (PART_LABELS.get(lim["after"]) or "-"))
    lines += ["before " + render_targets(before), "after  " + render_targets(after)]
    ac = c["acceptance"]
    so_far = f"not yet a full window ({round(c['after_days'], 2):g} of {c['days']:g} days)"
    verdict = ("met" if ac["met"] else "MISSED") if ac["met"] is not None else (
        "-" if ac["all_p75"] is None else so_far)
    lines.append(f"#1135 acceptance: all-runs p75 < {TARGET_MINUTES} min over {c['days']:g} days after: "
                 f"{fmt(ac['all_p75'])} {verdict}")
    return "\n".join(lines)


def spec_durations(logs: list[str]) -> dict[str, float]:
    """Each spec file's seconds in these e2e job logs: the sum of its tests' attempts (TEST_LINE), sorted by file."""
    out: dict[str, float] = {}
    for log in logs:
        for line in log.splitlines():
            m = TEST_LINE.match(line)
            if m:
                out[m.group(1)] = out.get(m.group(1), 0.0) + float(m.group(2)) * TEST_UNIT[m.group(3)]
    return {k: round(v, 1) for k, v in sorted(out.items())}


def job_minutes(js: list[dict]) -> float:
    """The runner-minutes of one run: every job's started_at -> completed_at (a skipped shard counts its seconds)."""
    # A job skipped before a runner can end a second before it "started": never below 0.
    return sum(max(0.0, m) for m in (minutes(j.get("started_at"), j.get("completed_at")) for j in js) if m is not None)


def shard_balance(js: list[dict]) -> dict | None:
    """The e2e shards of a full-suite run (4 or 6 shards, FULL_SUITE_SHARDS, all did work and ended green): their minutes, the
    slowest and the slowest over the mean. None for any other run (an affected-only plan, a red or missing shard)."""
    shards = {j.get("name"): j for j in js if j.get("name") in E2E_SHARDS}
    mins = [minutes(j.get("started_at"), j.get("completed_at")) for j in shards.values()
            if j.get("conclusion") == "success"]
    mins = [m for m in mins if m is not None and m * 60 > SKIP_SECONDS]
    if len(shards) not in FULL_SUITE_SHARDS or len(mins) != len(shards):
        return None
    mean = sum(mins) / len(mins)
    return {"shards": sorted(round(m, 1) for m in mins), "max": max(mins), "ratio": max(mins) / mean}


def held_runner(j: dict) -> bool:
    """A job that got a runner: it has steps and both ends (one cancelled or skipped before a runner has no steps)."""
    return bool(j.get("steps")) and bool(j.get("started_at")) and bool(j.get("completed_at"))


def queue_minutes(j: dict) -> float | None:
    """How long one job waited for a runner: created_at -> started_at, for a job that got one (else None)."""
    return minutes(j.get("created_at"), j.get("started_at")) if held_runner(j) else None


def peak_concurrency(js: list[dict]) -> tuple[int, str | None]:
    """The most jobs that held a runner at once over `js` (any runs), and when that peak began."""
    events = []
    for j in js:
        if held_runner(j):
            events += [(ts(j["started_at"]), 1), (ts(j["completed_at"]), -1)]
    now = peak = 0
    at = None
    for t, d in sorted(events, key=lambda e: (e[0], e[1])):  # an end at t frees its runner before a start at t
        now += d
        if now > peak:
            peak, at = now, t.strftime("%Y-%m-%dT%H:%M:%SZ")
    return peak, at


def runner_minutes(pr_runs: list[dict], pr_jobs: dict[int, list[dict]], all_runs: list[dict],
                   all_jobs: dict[int, list[dict]]) -> dict:
    """Runner-minutes per ci.yml PR run (`pr_runs`, any conclusion, jobs in `pr_jobs`) and per workflow and event
    (`all_runs` of every workflow and event, jobs in `all_jobs`), each one's job queue wait and runner-minutes per
    hour of the span read, the peak concurrent jobs, and the shard balance of the full-suite PR runs."""
    per_run = [job_minutes(pr_jobs[r["id"]]) for r in pr_runs if r["id"] in pr_jobs]
    wf: dict[str, list[float]] = {}
    waits: dict[str, list[float]] = {}
    read: list[dict] = []
    for r in all_runs:
        if r["id"] in all_jobs:
            js = all_jobs[r["id"]]
            read += js
            # The workflow file, not the run's name: merge-check and compat name each run after its inputs.
            path = r.get("path") or ""
            key = os.path.basename(path).rsplit(".", 1)[0] if path else (r.get("name") or "?")
            key = f"{key} ({r['event']})" if r.get("event") else key
            wf.setdefault(key, []).append(job_minutes(js))
            waits.setdefault(key, []).extend(w for w in map(queue_minutes, js) if w is not None)
    total = sum(sum(v) for v in wf.values())
    held = [j for j in read if held_runner(j)]
    span = (minutes(min(j["started_at"] for j in held), max(j["completed_at"] for j in held)) or 0) if held else 0
    hours = span / 60 if span else None
    peak, peak_at = peak_concurrency(read)
    all_waits = [w for v in waits.values() for w in v]
    full = [b for b in (shard_balance(pr_jobs[r["id"]]) for r in pr_runs if r["id"] in pr_jobs) if b]
    ratios, slowest = [b["ratio"] for b in full], [b["max"] for b in full]
    # main-e2e.yml's scheduled full suite: the same shards (e2e/shards.mjs since #1522's part 3), and the only
    # full-suite runs while PR pushes plan no shard (ci.yml's E2E_DRAIN), so the balance stays measurable.
    main = [b for b in (shard_balance(all_jobs[r["id"]]) for r in all_runs
                        if r["id"] in all_jobs and (r.get("path") or "").endswith("main-e2e.yml")) if b]
    return {
        "pr_runs": len(per_run), "pr_run_p50": pct(per_run, 50), "pr_run_p75": pct(per_run, 75),
        "pr_total": sum(per_run), "pr_share": sum(per_run) / total if total else None, "total": total,
        "hours": round(hours, 2) if hours else None,
        "per_hour": round(total / hours, 1) if hours else None,
        "queue_p50": pct(all_waits, 50), "queue_p75": pct(all_waits, 75),
        "peak_jobs": peak, "peak_at": peak_at,
        "workflows": {k: {"runs": len(v), "minutes": round(sum(v), 1), "per_run_p50": pct(v, 50),
                          "per_hour": round(sum(v) / hours, 1) if hours else None,
                          "queue_p50": pct(waits[k], 50), "queue_p75": pct(waits[k], 75)}
                      for k, v in sorted(wf.items(), key=lambda kv: -sum(kv[1]))},
        "full_suite_runs": len(full), "shard_ratio_p50": pct(ratios, 50), "shard_ratio_max": max(ratios, default=None),
        "slowest_shard_p50": pct(slowest, 50), "slowest_shard_max": max(slowest, default=None),
        "full_suite_shards": [b["shards"] for b in full],
        "main_full_suite_runs": len(main), "main_shard_ratio_max": max((b["ratio"] for b in main), default=None),
        "main_slowest_shard_max": max((b["max"] for b in main), default=None),
        "main_full_suite_shards": [b["shards"] for b in main],
    }


def render_runner_minutes(m: dict) -> str:
    share = "-" if m["pr_share"] is None else f"{100 * m['pr_share']:.0f}%"
    lines = [f"runner-minutes per ci.yml PR run: p50 {fmt(m['pr_run_p50'])}, p75 {fmt(m['pr_run_p75'])} over "
             f"{m['pr_runs']} runs ({fmt(m['pr_total'])}, {share} of all workflows' {fmt(m['total'])})",
             f"all workflows: {fmt(m['per_hour'], '')} runner-minutes per hour over {fmt(m['hours'], ' h')} read; "
             f"job queue wait p50 {fmt(m['queue_p50'])}, p75 {fmt(m['queue_p75'])}; peak {m['peak_jobs']} jobs "
             f"at once ({m['peak_at'] or '-'})",
             "  workflow (event): runs, runner-minutes, per hour, per run p50, job queue wait p50/p75"]
    for k, v in m["workflows"].items():
        lines.append(f"  {k}: {v['runs']} runs, {fmt(v['minutes'])}, {fmt(v['per_hour'], '/h')}, "
                     f"p50 {fmt(v['per_run_p50'])} per run, queue {fmt(v['queue_p50'], '')}/{fmt(v['queue_p75'])}")
    r = lambda v: "-" if v is None else f"{v:.2f}x"  # noqa: E731
    lines.append(f"full-suite PR runs (4 or 6 green e2e shards): {m['full_suite_runs']}; slowest/mean shard p50 "
                 f"{r(m['shard_ratio_p50'])}, max {r(m['shard_ratio_max'])}; slowest shard p50 "
                 f"{fmt(m['slowest_shard_p50'])}, max {fmt(m['slowest_shard_max'])}")
    for shards in m["full_suite_shards"][-5:]:
        lines.append("  shards: " + ", ".join(f"{v:.1f}" for v in shards) + " min")
    lines.append(f"full-suite main-e2e runs (all e2e shards green): {m['main_full_suite_runs']}; slowest/mean shard max "
                 f"{r(m['main_shard_ratio_max'])}; slowest shard max {fmt(m['main_slowest_shard_max'])}")
    for shards in m["main_full_suite_shards"][-5:]:
        lines.append("  shards: " + ", ".join(f"{v:.1f}" for v in shards) + " min")
    return "\n".join(lines)


STALE_STEP, CONFLICT_STEP = "check the inputs", "merge the PR's head onto main"  # merge-check.yml's step names
ANSI = re.compile(r"\x1b\[[0-9;]*m")
# vitest's end-of-run list of failures: "<timestamp> FAIL  [project] path/x.test.ts > describe > title", or, for a
# file that failed to load (Failed Suites), "path/x.test.ts [ path/x.test.ts ]". The project label is optional.
VITEST_FAIL = re.compile(r"^\S+Z\s+FAIL\s+(?:\S+\s+)?(\S+\.(?:test|spec)\.[cm]?[jt]sx?)(?: > (.+?)| \[ .+ \])?\s*$")


def vitest_failures(log: str) -> list[str]:
    """The tests that failed in one vitest job log, as "file › describe > title" (or the file alone when it failed to
    load), in log order, each once."""
    out: list[str] = []
    for line in log.splitlines():
        m = VITEST_FAIL.match(ANSI.sub("", line))
        if m:
            t = f"{m.group(1)} › {m.group(2)}" if m.group(2) else m.group(1)
            if t not in out:
                out.append(t)
    return out


def red_kind(step: str | None) -> str:
    """What a red merge-check run's failing step says: stale inputs, a conflict, or a real `check` failure."""
    return {STALE_STEP: "stale", CONFLICT_STEP: "conflict"}.get(step or "", "check")


def merge_check(runs: list[dict], red_steps: dict[int, str | None] | None = None,
                red_tests: dict[int, list[str]] | None = None, merged: list[int] | None = None,
                job_starts: dict[int, str] | None = None) -> dict:
    """The merge-check numbers for `runs` (merge-check.yml workflow_dispatch runs, any order), `red_steps` (red run
    id -> the name of its failing step, None when no step failed, e.g. a timeout), `red_tests` (red run id -> the
    tests that failed in it, for `check` reds) and `merged` (the PR numbers merged in the window, None when not
    read), `job_starts` (run id -> its job's started_at, with --jobs; None: run_started_at): see the module doc."""
    red_steps, red_tests = red_steps or {}, red_tests or {}
    check_reds: list[dict] = []
    reds = {"first": {"stale": 0, "conflict": 0, "check": 0}, "recheck": {"stale": 0, "conflict": 0, "check": 0}}
    dur = lambda r: minutes(r.get("run_started_at") or r.get("created_at"), r.get("updated_at"))  # noqa: E731
    done = [r for r in runs if r.get("conclusion") in ("success", "failure")]
    mins = [d for d in map(dur, done) if d is not None]
    green_at: dict[str, str] = {}  # PR number -> end of its first green run
    per_pr: dict[str, int] = {}
    sizes: dict[int, int] = {}
    batched: set[str] = set()  # PRs named in a run of two or more
    re_n, re_out, re_min = 0, {"success": 0, "failure": 0, "cancelled": 0}, 0.0
    for r in sorted(runs, key=lambda r: r.get("created_at") or ""):
        m = board.CHECK_TITLE.match(r.get("display_title") or "")
        if not m:
            continue
        prs = m.group(2).split(",") if m.group(2) else [m.group(1)]
        sizes[len(prs)] = sizes.get(len(prs), 0) + 1
        if len(prs) > 1:
            batched |= set(prs)
        for n in prs:
            per_pr[n] = per_pr.get(n, 0) + 1
        again = all(n in green_at and green_at[n] <= (r.get("created_at") or "") for n in prs)
        if r.get("conclusion") == "failure":
            kind = red_kind(red_steps.get(r["id"]))
            reds["recheck" if again else "first"][kind] += 1
            if kind == "check":
                check_reds.append({"run": r["id"], "prs": prs, "recheck": again, "step": red_steps.get(r["id"]),
                                   "tests": list(red_tests.get(r["id"], []))})
        if again:
            re_n += 1
            c = r.get("conclusion")
            if c in re_out:
                re_out[c] += 1
            re_min += dur(r) or 0.0
        if r.get("conclusion") == "success":
            for n in prs:
                green_at.setdefault(n, r.get("updated_at") or "")
    sets: dict[str, set[tuple[str, ...]]] = {}  # test -> the distinct PR sets whose check red it was in
    for c in check_reds:
        for t in c["tests"]:
            sets.setdefault(t, set()).add(tuple(sorted(c["prs"])))
    for c in check_reds:
        c["likely_flake"] = [t for t in c["tests"] if len(sets[t]) >= 2]
    dist: dict[int, int] = {}
    for k in per_pr.values():
        dist[k] = dist.get(k, 0) + 1
    by_time = sorted(runs, key=lambda r: (r.get("created_at") or "", r.get("id") or 0))
    waits = [w for w in (minutes(r.get("created_at"), (job_starts or {}).get(r["id"]) if job_starts is not None
                                 else r.get("run_started_at")) for r in done) if w is not None]
    stale = 0
    for i, r in enumerate(by_time):
        if r.get("conclusion") != "cancelled":
            continue
        base = board.CHECK_BASE.match(r.get("display_title") or "")
        nxt = next((board.CHECK_BASE.match(x.get("display_title") or "") for x in by_time[i + 1:]
                    if board.CHECK_BASE.match(x.get("display_title") or "")), None)
        if base and nxt and nxt.group(1) != base.group(1):
            stale += 1
    landed = {str(n) for n in merged or []}
    per_merged = None
    if merged is not None:
        per_merged = {"merged": len(landed), "runs_per_merged": round(len(runs) / len(landed), 2) if landed else None,
                      "checked": len(landed & set(per_pr)), "batched": len(landed & batched)}
    return {
        "runs": len(runs),
        "outcomes": {k: sum(1 for r in runs if r.get("conclusion") == k) for k in ("success", "failure", "cancelled")},
        "minutes": round(sum(mins), 1), "p50": pct(mins, 50), "p75": pct(mins, 75),
        "batch_sizes": dict(sorted(sizes.items())),
        "prs": len(per_pr), "runs_per_pr": dict(sorted(dist.items())),
        "rechecks_after_green": re_n, "rechecks_after_green_outcomes": re_out,
        "rechecks_after_green_minutes": round(re_min, 1),
        "reds_by_kind": reds,
        "check_reds": check_reds,
        "per_merged_pr": per_merged,
        "queued_to_start": {"runs": len(waits), "p50": pct(waits, 50), "p75": pct(waits, 75),
                            "to": "job start" if job_starts is not None else "run start"},
        "cancelled_stale": stale,
    }


def render_merge_check(m: dict) -> str:
    o, ro = m["outcomes"], m["rechecks_after_green_outcomes"]
    share = f"{100 * m['rechecks_after_green'] / m['runs']:.0f}%" if m["runs"] else "-"
    return "\n".join([
        f"merge-check.yml runs: {m['runs']} ({o['success']} success, {o['failure']} failure, {o['cancelled']} "
        f"cancelled), {fmt(m['minutes'])} in all (p50 {fmt(m['p50'])}, p75 {fmt(m['p75'])}; queue included)",
        f"PRs checked: {m['prs']}; runs per PR: " + (", ".join(f"{k}x {v}" for k, v in m["runs_per_pr"].items()) or "-")
        + "; batch sizes: " + (", ".join(f"{k}: {v}" for k, v in m["batch_sizes"].items()) or "-"),
        f"rechecks after a green (every PR in the run already had a green merge-check): {m['rechecks_after_green']} "
        f"runs ({share}), {fmt(m['rechecks_after_green_minutes'])}; {ro['success']} green, {ro['failure']} red, "
        f"{ro['cancelled']} cancelled",
    ] + ([] if "queued_to_start" not in m else [
        "queued to start ({to}; {runs} runs that got a runner): p50 {p50}, p75 {p75}; cancelled as stale (main moved "
        "before it finished): {stale} of {c} cancelled".format(
            p50=fmt(m["queued_to_start"]["p50"]), p75=fmt(m["queued_to_start"]["p75"]), stale=m["cancelled_stale"],
            c=o["cancelled"], to=m["queued_to_start"]["to"]
            + ("" if m["queued_to_start"]["to"] == "job start" else ", concurrency wait only: --jobs for the runner"),
            runs=m["queued_to_start"]["runs"])
    ]) + ([] if not m.get("per_merged_pr") else [
        "merge-check runs per merged PR: {r} ({runs} runs, {merged} PRs merged; {checked} of them checked in a run, "
        "{batched} in a batch)".format(r=m["per_merged_pr"]["runs_per_merged"] if m["per_merged_pr"]["merged"] else "-",
                                       runs=m["runs"], **m["per_merged_pr"])
    ]) + [f"  {k} reds: {v['check']} failed check (build, lint, typecheck or tests), {v['conflict']} conflicted, "
         f"{v['stale']} stale inputs" for k, v in (("first-run", m["reds_by_kind"]["first"]),
                                                    ("recheck", m["reds_by_kind"]["recheck"]))]
        + [f"  check red: run {c['run']} ({', '.join('#' + n for n in c['prs'])}; "
           f"{'recheck' if c['recheck'] else 'first run'}) in {c['step'] or 'no failed step (timeout?)'}: "
           + ("; ".join(t + (" [likely flake: red for other PRs too]" if t in c["likely_flake"] else "")
                        for t in c["tests"]) or "no vitest failure in the log")
           for c in m.get("check_reds", [])])


GROUP_PR = re.compile(r"^gh-readonly-queue/[^/]+(?:/[^/]+)*/pr-(\d+)-[0-9a-f]+$")


def merge_group(runs: list[dict], jobs: dict[int, list[dict]] | None = None) -> dict:
    """The merge-queue numbers for `runs` (ci.yml merge_group runs, any status) and optional `jobs` (run id -> its
    jobs, for runner-minutes): see the module doc."""
    done = [r for r in runs if r.get("status") == "completed"]
    out = {k: sum(1 for r in done if r.get("conclusion") == k) for k in ("success", "failure", "cancelled")}
    out["other"] = len(done) - sum(out.values())
    dur = lambda r: minutes(r.get("run_started_at") or r.get("created_at"), r.get("updated_at"))  # noqa: E731
    wall = [d for d in map(dur, done) if d is not None]
    per_pr: dict[str, int] = {}
    green: set[str] = set()
    for r in runs:
        m = GROUP_PR.match(r.get("head_branch") or "")
        n = m.group(1) if m else "?"
        per_pr[n] = per_pr.get(n, 0) + 1
        if r.get("conclusion") == "success":
            green.add(n)
    dist: dict[int, int] = {}
    for k in per_pr.values():
        dist[k] = dist.get(k, 0) + 1
    read = [r for r in runs if jobs and r["id"] in jobs]
    return {
        "runs": len(runs), "outcomes": out, "running": len(runs) - len(done),
        "wall_minutes": round(sum(wall), 1),
        "runner_minutes": round(sum(job_minutes(jobs[r["id"]]) for r in read), 1) if read else None,
        "runner_minutes_runs": len(read),
        "prs": len(per_pr), "prs_green": len(green), "builds_per_pr": dict(sorted(dist.items())),
        "most_built": sorted(per_pr.items(), key=lambda kv: (-kv[1], kv[0]))[:5],
    }


def render_merge_group(m: dict) -> str:
    o = m["outcomes"]
    runner = (f"; runner-minutes {fmt(m['runner_minutes'])} over the {m['runner_minutes_runs']} runs read"
              if m["runner_minutes"] is not None else "")
    return "\n".join([
        f"merge-group runs (ci.yml): {m['runs']} ({o['success']} green, {o['failure']} red, {o['cancelled']} cancelled "
        f"as stale, {m['running']} still queued or running), {fmt(m['wall_minutes'])} wall time{runner}",
        f"PRs built: {m['prs']} ({m['prs_green']} with a green group); builds per PR: "
        + (", ".join(f"{k}x {v}" for k, v in m["builds_per_pr"].items()) or "-")
        + "; most built: " + (", ".join(f"#{n} {k}x" for n, k in m["most_built"]) or "-"),
    ])


QUOTA_FLOOR = 1000  # #1957: never leave the shared token (every lane's board.py pr-merge) under this many calls
CALLS = {"n": 0}  # REST calls this run made (rate_limit excluded), for the closing line


def get(path: str):
    """One GET of a repo path through board.gh, counted."""
    CALLS["n"] += 1
    return board.gh("GET", board.R(path))


def job_log(job_id: int) -> str:
    CALLS["n"] += 1
    return board.job_log(job_id)


def newest(rs: list[dict], n: int) -> list[dict]:
    return sorted(rs, key=lambda r: r.get("created_at") or "", reverse=True)[:n]


def to_read(runs: list[dict], read_green: bool) -> list[dict]:
    """The PR runs whose jobs measure reads: every run that is not green, and green ones with `read_green`."""
    read = ("success", "failure", "cancelled") if read_green else ("failure", "cancelled")
    return [r for r in runs if r.get("conclusion") in read]


def estimate(reads: list[dict], logs: int) -> dict:
    """The REST calls the reads after the run lists will cost (#1957): one per run whose jobs are not cached (each
    run counted once), plus `logs` log reads (about one per red run read for its logs)."""
    seen, rs = set(), []
    for r in reads:
        if r["id"] not in seen:
            seen.add(r["id"])
            rs.append(r)
    miss = len(uncached(rs))
    return {"calls": miss + logs, "jobs": miss, "cached": len(rs) - miss, "logs": logs}


def quota_check(est: dict, force: bool) -> int | None:
    """Print the estimate (stderr) and refuse (3) when the shared quota minus it would fall under QUOTA_FLOOR, unless
    `force`. The quota is the x-ratelimit headers of the run lists just read (board.QUOTA); unknown means no
    refusal."""
    left, reset = board.QUOTA.get("remaining"), board.QUOTA.get("reset")
    at = f"{dt.datetime.fromtimestamp(reset, dt.timezone.utc):%H:%M} UTC" if reset else "the next hour"
    print(f"ci_metrics: estimate {est['calls']} REST calls for jobs and logs ({est['jobs']} jobs reads, "
          f"{est['cached']} cached; {est['logs']} log reads); quota "
          f"{left if left is not None else 'unknown'} remaining, resets {at}", file=sys.stderr)
    if left is None or force or left - est["calls"] >= QUOTA_FLOOR:
        return None
    print(f"ci_metrics: refusing: GitHub REST quota at {left} and this run needs about {est['calls']} calls, which "
          f"would leave {left - est['calls']} (< {QUOTA_FLOOR}) for every lane's board.py; it resets at {at} "
          "(--force-quota runs anyway) (#1957)", file=sys.stderr)
    return 3


def created(since: str, until: str | None = None) -> str:
    """The actions runs API's `created` filter: from `since`, or the range since..until (both ends inclusive there;
    in_window drops a run created exactly at `until`)."""
    return f"created={since}..{until}" if until else f"created=>={since}"


def in_window(rs: list[dict], until: str | None) -> list[dict]:
    """The runs created before `until` (all of them without one)."""
    end = ts(until)
    return [r for r in rs if not end or not r.get("created_at") or ts(r["created_at"]) < end]


def fetch_runs(since: str, pages: int = 10, workflow: str = WORKFLOW, event: str = "pull_request",
               status: str | None = "completed", until: str | None = None) -> list[dict]:
    out = []
    ev = f"event={event}&" if event else ""
    for page in range(1, pages + 1):
        st = f"status={status}&" if status else ""
        got = get(f"actions/workflows/{workflow}/runs?{ev}{st}per_page=100&page={page}&{created(since, until)}") or {}
        rs = got.get("workflow_runs", [])
        out += rs
        if len(rs) < 100:
            break
    total = got.get("total_count") or 0
    if total > len(out):  # the runs API serves at most 1,000 runs per query; the window's oldest are missing
        print(f"warning: read {len(out)} of {total} {workflow} {event or 'any-event'} runs in the window (the API "
              "serves at most 1,000 per query): the oldest are left out; use a shorter --days or --until",
              file=sys.stderr)
    return in_window(out, until)


def fetch_merged(since: str, pages: int = 10, until: str | None = None) -> list[int]:
    """The numbers of the PRs merged at or after `since` (and before `until`): closed pulls, newest updated first, read
    page by page until one was last updated before `since` (a PR merged in the window was updated in it too)."""
    out: list[int] = []
    start, end = ts(since), ts(until)
    for page in range(1, pages + 1):
        got = get(f"pulls?state=closed&sort=updated&direction=desc&per_page=100&page={page}")
        got = got if isinstance(got, list) else []
        for p in got:
            at = ts(p.get("merged_at"))
            if at and at >= start and not (end and at >= end):
                out.append(p["number"])
        last = ts(got[-1].get("updated_at")) if got else None
        if len(got) < 100 or (last and last < start):
            break
    return out


def fetch_all_runs(since: str, pages: int = 20, until: str | None = None) -> list[dict]:
    """Every workflow's completed runs created since `since` (and before `until`), any event."""
    out = []
    for page in range(1, pages + 1):
        got = get(f"actions/runs?status=completed&per_page=100&page={page}&{created(since, until)}") or {}
        rs = got.get("workflow_runs", [])
        out += rs
        if len(rs) < 100:
            break
    return in_window(out, until)


def jobs_cache_dir() -> pathlib.Path | None:
    """Where completed runs' job lists are kept (#1957): INSPA_CI_METRICS_CACHE, else ci-jobs/ in board.py's cache
    dir; None (no cache) when INSPA_CI_METRICS_NO_CACHE is set."""
    if os.environ.get("INSPA_CI_METRICS_NO_CACHE"):
        return None
    d = os.environ.get("INSPA_CI_METRICS_CACHE")
    p = pathlib.Path(d) if d else board.cache_dir() / "ci-jobs"
    try:
        p.mkdir(parents=True, exist_ok=True)
    except OSError:
        return None
    return p


def jobs_cache_file(run_id: int, attempt: int | None) -> pathlib.Path | None:
    d = jobs_cache_dir() if attempt else None
    if d is None:
        return None
    repo = re.sub(r"[^\w.-]", "_", board.repo())
    return d / f"{repo}-{run_id}-{attempt}.json"


def cached_jobs(run_id: int, attempt: int | None) -> list[dict] | None:
    """A completed run attempt's jobs as read before, or None (no cache, or not read yet)."""
    f = jobs_cache_file(run_id, attempt)
    try:
        got = json.loads(f.read_text()) if f else None
    except (OSError, ValueError):
        return None
    return got if isinstance(got, list) else None


def fetch_jobs(run_id: int, attempt: int | None = None) -> list[dict]:
    """A run's jobs (its latest attempt). With the run's `attempt` (callers pass only completed runs), the list is
    kept on disk by run id and attempt (#1957): a finished attempt's jobs never change, so a second measurement reads
    only the runs it has not seen. A list with a job still running, or an empty one, is not kept."""
    hit = cached_jobs(run_id, attempt)
    if hit is not None:
        return hit
    got = get(f"actions/runs/{run_id}/jobs?per_page=100") or {}
    js = got.get("jobs", [])
    f = jobs_cache_file(run_id, attempt)
    if f and js and all(j.get("status") in (None, "completed") for j in js):
        tmp = f.with_name(f"{f.name}.{os.getpid()}.tmp")
        try:
            tmp.write_text(json.dumps(js))
            os.replace(tmp, f)
        except OSError:
            pass
    return js


def run_jobs(r: dict) -> list[dict]:
    """fetch_jobs for a completed run dict, through the cache."""
    return fetch_jobs(r["id"], r.get("run_attempt"))


def uncached(rs: list[dict]) -> list[dict]:
    """The runs whose jobs a read would cost a REST call (not in the cache)."""
    return [r for r in rs if cached_jobs(r["id"], r.get("run_attempt")) is None]


def failing_job(jobs: list[dict]) -> tuple[int | None, str | None]:
    """(job id, step name) of the first failed step of the first failed job; (None, None) when no step failed (a
    timeout or setup)."""
    for j in jobs:
        for st in j.get("steps") or []:
            if st.get("conclusion") == "failure":
                return j.get("id"), st.get("name")
    return None, None


def failing_step(jobs: list[dict]) -> str | None:
    """The name of the first failed step of the first failed job, or None (no step failed: a timeout or setup)."""
    return failing_job(jobs)[1]


MAIN_E2E = "main-e2e.yml"  # the whole e2e suite on main every 2 hours: a test red there fails on main


def red_e2e_jobs(js: list[dict]) -> list[dict]:
    return [j for j in js if (j.get("name") or "").startswith("e2e (") and j.get("conclusion") not in RAN_OK]


def main_red_runs(since: str, until: str | None = None) -> list[dict]:
    """main-e2e's red runs on main in the window (one list call per 100 runs)."""
    return [r for r in fetch_runs(since, workflow=MAIN_E2E, event="", until=until)
            if r.get("conclusion") == "failure" and r.get("head_branch") == "main"]


def reds(since: str, runs: list[dict], jobs: dict[int, list[dict]], lane=None, until: str | None = None,
         main_runs: list[dict] | None = None) -> dict:
    """red_tests over the window: the failed e2e shards of the PR runs (`runs`, `jobs`) and of main-e2e's red runs on
    main since `since` (one jobs call per red main run, one log read per red shard)."""
    by_id = {r["id"]: r for r in runs}
    # A check-stopped run's (#1606) cancelled shards never got to a verdict: not red tests.
    failed = [(by_id[rid], j, failed_tests(job_log(j["id"])))
              for rid, js in jobs.items() for j in red_e2e_jobs(js)
              if not (by_id[rid].get("stopped_by_check") and j.get("conclusion") == "cancelled")]
    main_runs = main_red_runs(since, until) if main_runs is None else main_runs
    on_main = [(r, j, failed_tests(job_log(j["id"]))) for r in main_runs for j in red_e2e_jobs(run_jobs(r))]
    return {**red_tests(failed, on_main, lane), "check_steps": check_red_steps(runs, jobs)}


def test_lane():
    """file -> owning lane by docs/ownership.md, a feature spec by e2e/affected.mjs (the flake ledger's own rules)."""
    import flake_ledger  # noqa: PLC0415 - only --lanes needs it (it reads docs/ownership.md and runs node once)
    tbl, specs = flake_ledger.table(), flake_ledger.spec_lanes()
    return lambda f: flake_ledger.lane_for(f, tbl, specs)


def done() -> None:
    """The closing line (stderr): the REST calls this run made, and the shared quota now."""
    left = board.QUOTA.get("remaining")
    print(f"ci_metrics: {CALLS['n']} REST calls made (cached job lists cost none); quota "
          f"{left if left is not None else 'unknown'} remaining", file=sys.stderr)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--days", type=float, default=7,
                    help="window length in days, fractions allowed (e.g. 0.25 for 6 h, to spare the REST quota)")
    ap.add_argument("--since", help="ISO time to start the window at (overrides --days), e.g. a fix's merge time")
    ap.add_argument("--until", help="ISO time to end the window at (runs created before it); with --days, the window "
                                    "is the --days before it")
    ap.add_argument("--compare", metavar="ISO",
                    help="before/after: the --days before this time (a fix's merge) and the --days from it, side by "
                         "side with each change (PR runs only; two windows, so twice the REST calls)")
    ap.add_argument("--jobs", action="store_true",
                    help="also read each green run's jobs (one call per run; red and cancelled runs' are always read)")
    ap.add_argument("--reds", action="store_true",
                    help="also read each failed e2e shard's log, rank its failing tests by branches, and count red check jobs by "
                         "their failed step (implies --jobs)")
    ap.add_argument("--lanes", action="store_true",
                    help="with --reds: name each red test's owning lane (docs/ownership.md, e2e/affected.mjs)")
    ap.add_argument("--merge-check", action="store_true",
                    help="also summarize board.py pr-merge's merge-check.yml runs: minutes, runs per PR, rechecks")
    ap.add_argument("--runner-minutes", action="store_true",
                    help="also read every completed run's jobs (all workflows): runner-minutes and e2e shard balance")
    ap.add_argument("--max-runs", type=int, default=150,
                    help="--jobs, --reds and --runner-minutes read the jobs of at most this many runs each, newest "
                         "first (default 150)")
    ap.add_argument("--force-quota", action="store_true",
                    help=f"read even when the shared REST quota minus this run's estimate is under {QUOTA_FLOOR}")
    ap.add_argument("--merge-group", action="store_true",
                    help="also summarize ci.yml's merge_group runs: outcomes, stale cancels, minutes, builds per PR")
    ap.add_argument("--spec-durations", type=int, metavar="RUN_ID",
                    help="print each e2e spec's seconds in that run's shard logs as JSON (for e2e/durations.json)")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    CALLS["n"] = 0
    if a.spec_durations:
        logs = [job_log(j["id"]) for j in fetch_jobs(a.spec_durations) if j.get("name") in E2E_SHARDS]
        print(json.dumps(spec_durations(logs), indent=2))
        return 0
    now = dt.datetime.now(dt.timezone.utc)
    if a.compare:
        extra = [f for f, on in (("--since", a.since), ("--until", a.until), ("--reds", a.reds),
                                 ("--merge-check", a.merge_check), ("--runner-minutes", a.runner_minutes),
                                 ("--merge-group", a.merge_group)) if on]
        if extra:
            ap.error(f"--compare measures PR runs over its own two windows: drop {', '.join(extra)}")
        at = ts(a.compare)
        if at is None or at.tzinfo is None or at >= now:
            ap.error("--compare takes a past ISO time with a zone, e.g. 2026-12-12T08:08:00Z")
        span = dt.timedelta(days=a.days)
        end = min(at + span, now)
        b_since, b_until, a_until = iso(at - span), iso(at), iso(end)
        sides = [fetch_runs(b_since, until=b_until), fetch_runs(b_until, until=a_until)]
        if a.jobs:
            sides = [newest(rs, a.max_runs) for rs in sides]
        refused = quota_check(estimate([r for rs in sides for r in to_read(rs, a.jobs)], 0), a.force_quota)
        if refused:
            return refused
        _, _, _, before = measure(b_since, b_until, a.jobs, sides[0])
        _, _, _, after = measure(b_until, a_until, a.jobs, sides[1])
        done()
        c = compare(before, after, b_until, a.days, (end - at).total_seconds() / 86400)
        if a.json:
            print(json.dumps({"compare": c, "before": before, "after": after}, indent=2))
        else:
            print(render_compare(c, before, after, (f"{b_since} to {b_until}", f"{b_until} to {a_until}")))
        return 0
    until = iso(ts(a.until)) if a.until else None
    if a.since:
        since = iso(ts(a.since))
        window = f"since {since}" + (f" until {until}" if until else "")
    elif until:
        since = iso(ts(until) - dt.timedelta(days=a.days))
        window = f"{a.days:g} days until {until} (since {since})"
    else:
        since = iso(now - dt.timedelta(days=a.days))
        window = f"last {a.days:g} days (since {since})"
    # #1957: list every run first, estimate the jobs and log reads that follow, and refuse before reading them when
    # the shared token would fall under QUOTA_FLOOR (every lane's board.py pr-merge needs it).
    read_green = a.jobs or a.reds
    pr_runs = fetch_runs(since, until=until)
    runs = newest(pr_runs, a.max_runs) if read_green else pr_runs
    all_runs = (newest(fetch_all_runs(since, pages=math.ceil(a.max_runs / 100), until=until), a.max_runs)
                if a.runner_minutes else [])
    mc = fetch_runs(since, workflow=board.MERGE_CHECK, event="workflow_dispatch", until=until) if a.merge_check else []
    mc_red = [r for r in mc if r.get("conclusion") == "failure"]
    mc_read = [r for r in mc if r.get("conclusion") == "failure" or (a.jobs and r.get("conclusion") == "success")]
    main_runs = main_red_runs(since, until) if a.reds else []
    reads = to_read(runs, read_green) + all_runs + mc_read + main_runs
    logs = (sum(r.get("conclusion") == "failure" for r in runs) + len(main_runs) if a.reds else 0) + len(mc_red)
    refused = quota_check(estimate(reads, logs), a.force_quota)
    if refused:
        return refused
    runs, known, jobs, m = measure(since, until, read_green, runs)
    text = render(m, window)
    if read_green and len(pr_runs) > len(runs):
        text += f"\n(jobs read for the newest {len(runs)} of {len(pr_runs)} PR runs, --max-runs {a.max_runs})"
    if a.reds:
        m["reds"] = reds(since, runs, jobs, lane=a.lanes and test_lane(), until=until, main_runs=main_runs)
        text += "\n" + render_reds(m["reds"])
    if a.merge_check:
        # #1871: with --jobs, each run that got a runner is read once (for its job's start: the runner wait), reds too.
        js = {r["id"]: run_jobs(r) for r in mc_read}
        failed = {r["id"]: failing_job(js[r["id"]]) for r in mc_red}
        steps = {rid: step for rid, (_, step) in failed.items()}
        tests = {rid: vitest_failures(job_log(jid)) for rid, (jid, step) in failed.items()
                 if jid and red_kind(step) == "check"}
        starts = {rid: min((j["started_at"] for j in jl if j.get("started_at")), default=None)
                  for rid, jl in js.items()} if a.jobs else None
        m["merge_check"] = merge_check(mc, steps, tests, fetch_merged(since, until=until), starts)
        text += "\n" + render_merge_check(m["merge_check"])
    if a.runner_minutes:
        # Bounded REST use: one jobs call per run, for the newest --max-runs runs only (the shared token's quota is
        # 5,000 calls an hour); a run already read for the PR metrics, or cached on disk (#1957), is not read again.
        all_jobs = {r["id"]: known.get(r["id"]) or run_jobs(r) for r in all_runs}
        pr_jobs = {r["id"]: all_jobs[r["id"]] for r in runs if r["id"] in all_jobs}
        m["runner_minutes"] = runner_minutes([r for r in runs if r["id"] in pr_jobs], pr_jobs, all_runs, all_jobs)
        text += f"\n(runner-minutes over the newest {len(all_runs)} runs of the window, --max-runs {a.max_runs})"
        text += "\n" + render_runner_minutes(m["runner_minutes"])
    if a.merge_group:
        mg = fetch_runs(since, event="merge_group", status=None, until=until)
        m["merge_group"] = merge_group(mg, (all_jobs if a.runner_minutes else None))
        text += "\n" + render_merge_group(m["merge_group"])
    done()
    print(json.dumps(m, indent=2) if a.json else text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
