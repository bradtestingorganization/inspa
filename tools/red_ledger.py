#!/usr/bin/env python3
"""Red-test ledger (#1527, CS-2): the daily list of tests that turned CI red, each filed to its lane.

Once a day (.github/workflows/red-ledger.yml) it runs ci_metrics' `--reds` over the last day: every Playwright test
that failed (after its retry) in a ci.yml PR run's e2e shard or in a main-e2e run on main, with the branches it failed
on, its fails on main, first and last seen, and its owning lane (docs/ownership.md; a feature spec by e2e/affected.mjs,
the flake ledger's rules). Then:

- the ledger: a Markdown table of those tests (`--ledger PATH`, also the job summary);
- filing (`--file`): a test red on ci_metrics.MAIN_RED_BRANCHES or more branches, or on main, gets a ticket in its
  lane, or a comment on the open ticket that already covers it (one carrying its marker, else one whose title or body
  names the test). Never a second ticket for the same test, and at most one comment per ticket per test a day. A test
  whose covering ticket closed as done after its newest red run was created is shown `fixed: #N` and not filed again
  (a run created before the fix, a long-queued shard or a rerun that keeps its merge ref, can go red after it lands);
  red in a run made after the close, it gets a new ticket that names the closed one;
- the summary (`--post`): five lines on CI's ticket (#1135): first-pass green rate and its trend, push to green, the
  e2e reds main caused, the top five tests and what was filed.

It only reports and files: nothing is skipped, quarantined or retried.

  python3 tools/red_ledger.py [--days 1] [--ledger red-ledger.md] [--file] [--post] [--dry-run]
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import board  # noqa: E402
import ci_metrics as cm  # noqa: E402

CI_TICKET = 1135  # CI speed and green rate (docs/company.md "CI targets")
SUMMARY_MARK = re.compile(r"<!-- red-ledger-summary rate=([\d.]+|none) -->")
KEY_MARK = "<!-- red-ledger test={} -->"
ROW_MARK = "<!-- red-ledger-row test={} day={} -->"
FILE_MARK = "<!-- red-ledger file={} -->"
TRIAGE_LANE = "platform"  # a test no lane owns (a spec affected.mjs can't place) goes to platform for triage
# Tickets that name many tests but own none of them: CI's, the flaky-tests ledger's, this one's, and #1362 (whether PR
# shards may skip main-red tests: the founder's call, never a home for a red test).
NOT_A_HOME = {CI_TICKET, board.FLAKE_TICKET, 1527, 1362}
FLAKY_TITLE = re.compile(r"flak|\bred\b|\bfail(?:s|ing|ed)?\b|main-e2e|\be2e\b", re.I)
MIN_TITLE = 12  # a test title shorter than this is too generic to match an existing ticket by


def key(test: str) -> str:
    return hashlib.sha1(test.encode()).hexdigest()[:12]


def title_of(test: str) -> str:
    """The test's title without its file: "describe › title"."""
    return test.split(" › ", 1)[1] if " › " in test else test


def ticket_lane(t: dict) -> str:
    return t.get("lane") if t.get("lane") in board.LANES else TRIAGE_LANE


def shown_lane(t: dict) -> str:
    """The lane the ledger names: the lane of the ticket that covers the test (file_reds sets it), else its owning
    lane, else platform's triage (a spec neither docs/ownership.md nor e2e/affected.mjs places, never `feature`)."""
    if t.get("home_lane"):
        return t["home_lane"]
    return t["lane"] if t.get("lane") in board.LANES else f"{TRIAGE_LANE} (triage)"


def cell(s) -> str:
    return str(s).replace("|", "\\|").replace("\n", " ")


def render_ledger(reds: dict, window: str, filed: dict[str, str] | None = None) -> str:
    filed = filed or {}
    lines = [f"## Red-test ledger, {window}", "",
             f"Every e2e test that failed after its retry: in a PR run's shard or in main-e2e on main (#1527). "
             f"**File** marks a test red on {cm.MAIN_RED_BRANCHES}+ branches or on main: it gets a lane ticket. "
             "Nothing is skipped, quarantined or retried.", ""]
    if reds.get("unparsed_jobs"):
        lines += [f"**{reds['unparsed_jobs']} red e2e job log(s) had no failed test to read** (log unread, or no "
                  "Playwright summary: a crash, timeout or setup failure). The job log says why.", ""]
    if not reds["tests"]:
        return "\n".join(lines + ["No red e2e test in the window."]) + "\n"
    lines += ["| Test | Lane | Branches | Fails on main | Jobs | First seen | Last seen | Ticket |",
              "| --- | --- | --- | --- | --- | --- | --- | --- |"]
    for t in reds["tests"]:
        names = ", ".join(t["branch_names"][:5]) + (" …" if len(t["branch_names"]) > 5 else "")
        mark = " **file**" if t["to_file"] else ""
        lines.append(f"| `{cell(t['test'])}`{mark} | {cell(shown_lane(t))} | {t['branches']} ({cell(names)}) | "
                     f"{t['main_fails']} | {t['jobs']} | {t['first'][:16]} | {t['last'][:16]} | "
                     f"{filed.get(t['test'], '')} |")
    return "\n".join(lines) + "\n"


def row_text(t: dict) -> str:
    return (f"`{t['test']}` failed on {t['branches']} branches ({', '.join(t['branch_names'][:8]) or '-'}) and "
            f"{t['main_fails']} times on main in {t['jobs']} PR shards; first seen {t['first'][:16]}, last "
            f"{t['last'][:16]}; lane {shown_lane(t)}.")


# A test's ID from the master doc's boards, as specs name them: T-CV-06, SF-8, RN-4, MO-HI-9, T-PAR-03, V3-10.
TEST_ID = re.compile(r"\b(?:[A-Z]{1,3}-)?[A-Z][A-Z0-9]{0,3}-\d{1,3}\b")


def ids_of(test: str) -> list[str]:
    return TEST_ID.findall(title_of(test))


def homes(open_issues: list[dict]) -> list[dict]:
    return [i for i in open_issues if i.get("number") not in NOT_A_HOME and "company-status" not in board.labels_of(i)]


# A spec family a ticket claims, as the CS-3 tickets write them: "e2e/v3-*.spec.ts", "launcher-*", "made-real*".
SPEC_GLOB = re.compile(r"(?<![\w*/-])(?:e2e/)?([a-z0-9][a-z0-9-]*-[a-z0-9-]*\*)(?!\*)")


def covers(i: dict, file: str) -> bool:
    """Whether e2e ticket `i` (its title says e2e, flake, red or fails) claims spec `file` by a family glob in its
    body, or by the spec's own name (#1701 lists `check-pass, blast-radius, first-change` beside its globs). Only a
    glob or a name with a hyphen counts, so Markdown bold (`**editor**`) or a word like `prod` never reads as one."""
    if not FLAKY_TITLE.search(i.get("title") or ""):
        return False
    base, body = os.path.basename(file), i.get("body") or ""
    if any(base.startswith(g[:-1]) for g in SPEC_GLOB.findall(body)):
        return True
    stem = base.removesuffix(".spec.ts")
    return "-" in stem and re.search(
        rf"(?:^|[\s(,`:]|e2e/){re.escape(stem)}(?:\.spec\.ts)?(?=$|[\s),.`;:])", body) is not None


def find_ticket(t: dict, open_issues: list[dict]) -> dict | None:
    """The open ticket that already covers test `t`: one carrying its marker; else one whose title or body names the
    test's title (long enough not to be generic) or one of its IDs (T-CV-06); else the ledger's ticket for its spec
    file; else a lane's e2e ticket that claims the spec's family (`e2e/v3-*.spec.ts`). The test's lane first, then
    the oldest."""
    mark = KEY_MARK.format(key(t["test"]))
    for i in open_issues:
        if mark in (i.get("body") or ""):
            return i
    title, ids = title_of(t["test"]), ids_of(t["test"])

    def names(i: dict) -> bool:
        text = (i.get("title") or "") + "\n" + (i.get("body") or "")
        if len(title) >= MIN_TITLE and title in text:
            return True
        # An ID alone is named by feature tickets too (SF-8 is a board component): only a flake or red ticket counts.
        return bool(FLAKY_TITLE.search(i.get("title") or "")) and any(
            re.search(rf"\b{re.escape(x)}\b", text) for x in ids)

    hits = [i for i in homes(open_issues) if names(i)]
    if not hits:
        fmark = FILE_MARK.format(t["file"])
        hits = [i for i in open_issues if fmark in (i.get("body") or "")]
    if not hits:
        # A lane's "every v3-* spec 20/20" ticket (CS-3: #1699, #1700, #1701, #1603) owns its spec family.
        hits = [i for i in homes(open_issues) if covers(i, t["file"])]
    hits.sort(key=lambda i: (board.lane_of(i) != ticket_lane(t), i["number"]))
    return hits[0] if hits else None


def closed_since(since: str, pages: int = 5) -> list[dict]:
    """Issues closed and touched since `since` (the window's start): the tickets a fix may have just closed. REST
    `since` filters on updated_at, which a close sets, so a few pages cover a day; PRs are left out."""
    out: list[dict] = []
    for page in range(1, pages + 1):
        got = board.gh("GET", board.R(f"issues?state=closed&since={since}&per_page=100&page={page}")) or []
        out += [i for i in got if "pull_request" not in i]
        if len(got) < 100:
            break
    return out


def fixed_by(t: dict, closed: list[dict]) -> tuple[dict | None, bool]:
    """The closed ticket that covered test `t` (find_ticket's rules over closed tickets), and whether it closed after
    the test's newest red run was created: the fix landed after every red, so the reds are history, not a new
    ticket. A red run created after the close means the test is red again."""
    # Closed as not planned or as a duplicate is no fix: only a completed close counts.
    done = [i for i in closed if i.get("closed_at") and i.get("state_reason", "completed") == "completed"]
    home = find_ticket(t, done)
    if not home:
        return None, False
    return home, home["closed_at"] >= (t.get("last_run") or t.get("last") or "")


def why(t: dict) -> str:
    return "on main" if t["main_fails"] else f"on {t['branches']} branches"


def file_reds(reds: dict, open_issues: list[dict], day: str, dry_run: bool = False,
              closed: list[dict] = ()) -> dict[str, str]:
    """Each test to file goes to the open ticket that covers it (one comment per ticket a day, a row per test it has
    not had today), else to a new ticket in its lane: one per spec file, listing its tests, so a file's tests (one
    cause, usually) never make several tickets. A test whose closed ticket (`closed`) closed after its newest red run
    is fixed: no ticket; one red again after its ticket closed gets a new ticket that names the closed one.
    Returns test -> "#N (new|commented|already today)" or "fixed: #N"."""
    out: dict[str, str] = {}
    since = dt.datetime.fromisoformat(day + "T00:00:00+00:00")
    found: dict[int, list[dict]] = {}
    fresh: dict[str, list[dict]] = {}
    for t in reds["tests"]:
        home = find_ticket(t, open_issues)
        if home:
            t["home_lane"] = board.lane_of(home)
        if not t["to_file"]:
            continue
        if home:
            found.setdefault(home["number"], []).append(t)
            continue
        done, fixed = fixed_by(t, list(closed))
        if fixed:
            t["home_lane"] = board.lane_of(done)
            out[t["test"]] = f"fixed: #{done['number']}"
            continue
        if done:
            t["again_after"] = done["number"]
        fresh.setdefault(t["file"], []).append(t)
    for n, ts in found.items():
        seen = "\n".join(c.get("body") or "" for c in ([] if dry_run else board.comments(n, since=since)))
        new = [t for t in ts if ROW_MARK.format(key(t["test"]), day) not in seen]
        for t in ts:
            out[t["test"]] = f"#{n} (" + ("commented" if t in new else "already today") + ")"
        if new and not dry_run:
            board.comment(n, "\n".join(ROW_MARK.format(key(t["test"]), day) for t in new)
                          + f"\nRed-test ledger ({day}, #1527): red in CI over the last day, not one PR's fault.\n\n"
                          + "\n".join(f"- red {why(t)}: {row_text(t)}" for t in new)
                          + "\n\nFix it at the source; never skip, retry-to-green or quarantine it.")
    for file, ts in fresh.items():
        lane = ticket_lane(ts[0])
        if dry_run:
            for t in ts:
                out[t["test"]] = f"new in {lane} (dry run)"
            continue
        body = ("\n".join([FILE_MARK.format(file)] + [KEY_MARK.format(key(t["test"])) for t in ts])
                + f"\nThe red-test ledger (#1527) found {len(ts)} test(s) in `{file}` red on several branches or on "
                  "main over the last day, so they are not one PR's fault: every lane pays a rerun.\n\n"
                + "\n".join(f"- red {why(t)}: {row_text(t)}"
                            + (f" (red again after #{t['again_after']} closed)" if t.get("again_after") else "")
                            for t in ts) + "\n\n"
                + ("" if ts[0].get("lane") in board.LANES else
                   f"No lane owns `{file}` by docs/ownership.md or e2e/affected.mjs; platform triages it.\n\n")
                + "Acceptance criteria\n- The cause is fixed at the source (the test, its fixture or the feature)\n"
                  "- Each test passes 20/20 locally under `INSPA_AGENT=fake`\n"
                  "- Nothing skipped, retried-to-green or quarantined\n\n"
                  "Source: master doc › PM-Specs-CS (CS-2, CS-3).")
        made = board.gh("POST", board.R("issues"), {
            "title": f"Red e2e: {os.path.basename(file)}: {title_of(ts[0]['test'])[:70]}"
                     + (f" (+{len(ts) - 1} more)" if len(ts) > 1 else ""),
            "body": body, "labels": ["todo", "P2", f"lane:{lane}"]}) or {}
        open_issues.append(made)
        for t in ts:
            out[t["test"]] = f"#{made.get('number')} (new)"
    return out


def pct_text(v: float | None) -> str:
    return "-" if v is None else f"{100 * v:.0f}%"


def previous_rate(cs: list[dict]) -> float | None:
    """The 24 h first-pass rate the last summary on #1135 posted."""
    for c in reversed(cs):
        m = SUMMARY_MARK.search(c.get("body") or "")
        if m:
            return None if m.group(1) == "none" else float(m.group(1))
    return None


def summary(day_m: dict, week_m: dict, reds: dict, filed: dict[str, str], prev: float | None, url: str = "") -> str:
    """Five lines for #1135, with the marker the next summary reads its trend from."""
    rate = day_m["first_pass_green_rate"]
    trend = "-" if rate is None or prev is None else f"{100 * (rate - prev):+.0f} pts"
    decided = day_m["outcomes"]["success"] + day_m["outcomes"]["failure"]
    top = "; ".join(f"`{t['test']}` ({t['branches']} br, {t['main_fails']} main, {shown_lane(t)})"
                    for t in reds["tests"][:5]) or "none"
    acted = ", ".join(sorted({v.split(' ')[0] for v in filed.values() if v.startswith('#')})) or "none"
    fixed = ", ".join(sorted({v.split(' ')[1] for v in filed.values() if v.startswith('fixed: ')}))
    rate_mark = "none" if rate is None else f"{rate:.3f}"
    return "\n".join([
        f"<!-- red-ledger-summary rate={rate_mark} -->",
        f"1. First-pass green, last 24 h: **{pct_text(rate)}** of {decided} runs "
        f"(7 days {pct_text(week_m['first_pass_green_rate'])}; vs the last summary {trend}; target 75%).",
        f"2. Push to green p75, 24 h: {cm.fmt(day_m['push_to_green_p75'])} (target < {cm.TARGET_MINUTES} min).",
        f"3. e2e-red PR runs: {reds['e2e_red_runs']}, {reds['e2e_red_runs_only_main_red']} only on main-red tests; "
        f"main-e2e red on main: {reds.get('main_red_runs', 0)}"
        + (f"; {reds['unparsed_jobs']} red job logs with no test read" if reds.get("unparsed_jobs") else "") + ".",
        f"4. Top tests: {top}.",
        f"5. Filed or updated: {acted}" + (f"; fixed since (ticket closed after the last red): {fixed}" if fixed
                                           else "") + (f"; ledger: {url}" if url else "") + ".",
    ]) + "\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--days", type=int, default=1)
    ap.add_argument("--ledger", help="write the ledger table (Markdown) to this file")
    ap.add_argument("--file", action="store_true", help="file or update a lane ticket for each test to file")
    ap.add_argument("--post", action="store_true", help=f"post the five-line summary to #{CI_TICKET}")
    ap.add_argument("--url", default="", help="the ledger's link for the summary (the workflow run)")
    ap.add_argument("--dry-run", action="store_true", help="print what would be filed and posted; write nothing")
    a = ap.parse_args(argv)
    now = dt.datetime.now(dt.timezone.utc)
    stamp = lambda d: (now - dt.timedelta(days=d)).strftime("%Y-%m-%dT%H:%M:%SZ")  # noqa: E731
    since = stamp(a.days)
    runs = cm.fetch_runs(since)
    jobs = {r["id"]: cm.fetch_jobs(r["id"]) for r in runs if r.get("conclusion") == "failure"}
    day_m = cm.summarize(runs)
    week_m = cm.summarize(cm.fetch_runs(stamp(7))) if a.days < 7 else day_m
    reds = cm.reds(since, runs, jobs, lane=cm.test_lane())
    filed: dict[str, str] = {}
    if a.file or a.dry_run:
        filed = file_reds(reds, board.issues(), now.strftime("%Y-%m-%d"), dry_run=a.dry_run or not a.file,
                          closed=closed_since(since) if any(t["to_file"] for t in reds["tests"]) else [])
    window = f"last {a.days * 24} h (since {since})"
    ledger = render_ledger(reds, window, filed)
    if a.ledger:
        with open(a.ledger, "w") as f:
            f.write(ledger)
    print(ledger)
    if a.post or a.dry_run:
        cs = board.comments(CI_TICKET, since=now - dt.timedelta(days=8))
        text = summary(day_m, week_m, reds, filed, previous_rate(cs), a.url)
        print(text)
        if a.post and not a.dry_run:
            board.comment(CI_TICKET, text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
