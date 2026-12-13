#!/usr/bin/env python3
"""Ticket board for the agents that build inspa. GitHub is the only shared state.

Stdlib plus the `gh` CLI, REST only (GraphQL is not available in cloud sessions).
Tickets are GitHub issues with labels:
  status    todo -> in-progress -> in-review -> closed
  priority  P1 / P2 / P3
  lane      lane:platform | lane:engine | lane:editor | lane:kit | lane:drafts
  holds     blocked, needs-human, parked (never claimed)
The pinned issue labelled `company-status` holds the plan and one section per lane.
Label it `drain` to stop new claims: open PRs still land.

  python3 tools/board.py list --lane engine           # in this slot's claim order (see claim)
  python3 tools/board.py claim --lane engine          # or: claim 12; claim 12 --lane engine falls back to the lane
                                                      # if #12 is gone (#1734). --slot <n> (default: read from
                                                      # AGENT_ID `<lane>-s<n>-...`) spreads the lane's running
                                                      # slots over the queue: of k slots holding a lane lock, the
                                                      # r-th tries each priority's items r, r+k, r+2k, ... first,
                                                      # then its rest (P1 before P2 always); a lost race moves on
  python3 tools/board.py comment 12 "took items 1-2"
  python3 tools/board.py pr-open 12 --title "..." --body "..." --part  # runs CI's format, lint, build, then pushes (#1135, #1802)
  python3 tools/board.py pr-list --lane engine
  python3 tools/board.py pr-wait 40                   # waits for every check run on the PR's head: GREEN, RED or PENDING
  python3 tools/board.py pr-approve 40                # optional: label qa-approved, then merge when green
  python3 tools/board.py pr-merge 40                  # merge if every check run is green (enqueue when main needs a merge queue);
                                                      # if main moved in a package the PR touches or depends on, dispatch
                                                      # merge-check.yml (one `check` job on main plus the PR's head) and
                                                      # return PENDING; a later pr-merge merges that head when the run is
                                                      # green (#402). INSPA_MERGE_OVERLAP=off (env var or repo Actions
                                                      # variable) turns that check off. With a merge queue it prints
                                                      # QUEUED only once GitHub shows the entry (auto-merge on, a queue
                                                      # event or a merge group of its own), else STUCK or DROPPED with
                                                      # the evidence, and MAIN_RED_FIX for a bug PR while main is red
  python3 tools/board.py pr-reject 40 "why"
  python3 tools/board.py release 12 "what's done, branch"   # its holder (or the holder's orchestrator) only, else NOT_HOLDER
  python3 tools/board.py move 12 todo --note "why"   # same terms as release (#1459); also: move 12 in-review
  python3 tools/board.py lock acquire --lane engine   # one orchestrator per lane
  python3 tools/board.py reap --hours 2 --lane engine   # also in-review tickets with no open PR (--review-hours 1)
  python3 tools/board.py status-get
  python3 tools/board.py status-lane engine --text "..."
  python3 tools/board.py create --title "..." --body "..." --lane engine --priority P2
  python3 tools/board.py show 12 | pr-diff 40 | unlabel 40 changes-requested | merged --lane kit | held | ci-log 40 | ci-log main

  python3 tools/board.py api-calls --hours 24          # top REST callers (by subcommand, by endpoint) from the call log

Use these instead of `gh issue ...` / `gh pr ...`: those subcommands use GraphQL, which cloud sessions block.

REST quota (#1605): the token is shared by every session (5000 calls/h). Every GET stores its ETag and sends it back
as If-None-Match; a 304 Not Modified costs no quota and returns the cached body. Cache and call log live in
INSPA_BOARD_CACHE (default $TMPDIR/inspa-board-<uid>); the log file is INSPA_BOARD_LOG (default calls.jsonl there).
pr-wait / pr-merge poll a pending head every 30 s twice, then every 2 min three times, then every 5 min, up to
--minutes. Under 500 calls remaining pr-wait and pr-merge refuse with one line (single reads still work); under 100
every command waits for the quota's reset instead of failing mid-way.
The quota is per token: the session's proxy spreads calls over more than one token (12 Dec 22:15-22:18: the same
endpoints answered from a token at 200 used and one at 2000 used, each with its own reset). A token is told apart by
its X-RateLimit-Reset; the last numbers seen per token are kept in quota.json in the cache, where the next run reads
them before its first call. The floors apply to the token with the most left: a call waits only when every token seen
is under 100, polling refuses only when every token seen is under 500; a rate-limited 403 retries once at once (the
proxy may answer from another token), then waits for that reply's own reset. GraphQL, pr-diff and job logs are guarded and
logged too. `claim --lane` reads the open issues once and takes the status issue (drain, lane locks), the dependencies and the
todo tickets from that one read. api-calls also prints, per token, the highest X-RateLimit-Used seen: what every
session on that token spent in its window, the number to post on #1605 (target: under 60% at peak).
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import time

LANES = ["platform", "engine", "editor", "kit", "drafts"]
# Company roles that are not lanes (docs/company.md): they take a run lock but own no tickets.
ROLES = ["product", "audit", "tech-lead", "security", "research", "ops"]
HOLDS = {"blocked", "needs-human", "parked", "epic"}
PRIO = {"P1": 1, "P2": 2, "P3": 3}
# Open PRs per lane before `claim --lane` stops. Lanes run up to four slots of five engineers, so the default is 20;
# INSPA_WIP_LIMIT overrides it. `claim <N>` (focus slots) never checks it.
WIP_LIMIT = int(os.environ.get("INSPA_WIP_LIMIT") or 20)
# The CI verdict (#265) covers every check run on the head, not only these: any run that concluded red makes it RED,
# any still queued or running makes it PENDING. These must also be there and succeed, so a head whose ci workflow has
# not started yet is PENDING rather than GREEN. `desktop` (skipped on merge groups) and any other run count when
# present. `perf` (#4): the speed budgets, required since its ubuntu-latest reference was recorded
# (e2e/perf-budgets.json). Since #1687 ci.yml's `plan` job decides which e2e shards and whether perf start: a job with
# nothing to run is skipped at job level and takes no runner, so `perf` may conclude `skipped` (SKIP_OK; the ruleset
# counts a skipped job as passing too), and the shards are `e2e (N)` for the planned ones only, or one skipped `e2e`
# (a skipped matrix job keeps its unexpanded name) when none runs. GitHub creates them all when `plan` finishes, so
# at least one run named E2E or `E2E (N)` must be there (else PENDING) and every one that is there must pass.
REQUIRED_CHECKS = ["check", "plan", "perf"]
SKIP_OK = {"perf"}
E2E = "e2e"
WAITING = {None, "missing", "queued", "in_progress", "pending", "requested", "waiting"}
PASSED = {"success", "skipped", "neutral"}  # a run that is not required passes when skipped or neutral too
FAST = {"P3", "bug", "docs"}  # kept for older callers; since 29 Nov every PR merges on green CI, no QA review
LOCK_MINUTES = 75
ROOT = pathlib.Path(__file__).resolve().parent.parent
# pr-merge runs merge-check.yml on main plus a PR's head at most this many times per head since the PR's last send-back
# (#402). Per head (#516): a push is a new head that no earlier run checked. One since #1135 (it was two). The second
# run, a recheck after main outran a green one, closed the window where two PRs green on the same main merge one after
# the other untested together. But from 10 Dec 22:15 to 11 Dec 13:09 (`python3 tools/ci_metrics.py --days 2
# --merge-check`) 81 rechecks (38% of merge-check runs, 635 min with the queue) caught no real break: their one check
# red was the decisions.test.ts timing flake #1316 fixed. That window is open again. What slips through it shows up in
# main-e2e (every 2 h: e2e, unit, perf) and in the next overlapping PR's merge-check on main plus that PR, which is
# held, not sent back, while base_red says main is red. With one run per head, a green PR that main outran has no
# budget left, so it is never a batch mate (#655). Since #1642 a head's FIRST check is the batch instead: a green PR
# that needs a check and has none yet is a batch mate, so two or more such PRs on the same main share one run (up to
# MAX_BATCH) without raising this cap. A red batch sends its members back to a run of their own (red_last below),
# which the budget never blocks. Raise this back to 2 if `--merge-check` shows a red on main that a recheck would have
# caught.
MAX_CHECKS = 1
COMPARE_FILE_CAP = 300  # GitHub's compare reply lists at most this many files; a full list may be cut, so it overlaps
LOCKFILES = {"package-lock.json", "pnpm-lock.yaml"}


def agent_id() -> str:
    return os.environ.get("AGENT_ID") or f"agent-{os.getpid()}"


# An orchestrator's own id is its bare RUN (`<lane>-s<slot>-<UTC start>`, orchestrator skill); the agents it spawns
# add a suffix (`-eng-2`, `-fix-1228`, `-plan`, `-mainfix`).
ORCHESTRATOR_ID = re.compile(rf"^(?:{'|'.join(LANES)})-s\d+-\d{{8}}T\d{{4}}$")


def agent_id_warning() -> str | None:
    """#1239: why this AGENT_ID is a poor claimer, or None. Unset, every process gets its own `agent-<pid>` id, so a
    later release or pr-open from another shell isn't recognised as the claimer's; an orchestrator's bare RUN id is
    shared with whatever else runs under it. A warning, not a refusal: an orchestrator does claim by number itself."""
    aid = os.environ.get("AGENT_ID")
    if not aid:
        return (f"board: AGENT_ID is unset, so this claim goes out as `{agent_id()}`, an id no other shell shares. "
                "Run `export AGENT_ID=<RUN>-eng-<i>` (orchestrator skill) in every shell before you claim.")
    if ORCHESTRATOR_ID.match(aid):
        return (f"board: AGENT_ID `{aid}` is an orchestrator's bare RUN id; an engineer claims as `{aid}-eng-<i>` "
                f"and a fixer as `{aid}-fix-<pr>`, so two agents never claim under one id.")
    return None


def repo() -> str:
    if os.environ.get("INSPA_REPO"):
        return os.environ["INSPA_REPO"]
    url = subprocess.run(["git", "config", "--get", "remote.origin.url"], capture_output=True, text=True).stdout.strip()
    m = re.search(r"[:/]([\w.-]+)/([\w.-]+?)(?:\.git)?/?$", url)
    if not m:
        sys.exit("board: can't tell the repo; set INSPA_REPO=owner/name")
    return f"{m.group(1)}/{m.group(2)}"


# #1605: board.py stays inside the shared token's REST quota (5000/h). Every GET keeps its ETag and sends it back as
# If-None-Match: a 304 does not count against the primary rate limit and returns the cached body. Every call is logged
# (one JSONL line: when, who, which subcommand, endpoint, status, remaining) so `api-calls` can name the top callers.
# Under QUOTA_POLL_FLOOR remaining, polling commands (pr-wait, pr-merge) refuse to start and a running poll stops;
# under QUOTA_WAIT_FLOOR every command waits for the reset instead of failing mid-way.
QUOTA_POLL_FLOOR = 500
QUOTA_WAIT_FLOOR = 100
POLLING_COMMANDS = {"pr-wait", "pr-merge"}
QUOTA = {"remaining": None, "reset": None, "warned": False}
TOKENS: dict = {}  # token key (its reset, as text) -> {"remaining", "reset"}; quota.json in the cache keeps it
SAME_TOKEN_S = 5  # two resets this close are one token's window (one token answered 1797116042 and ...043)
COMMAND = {"name": None}
HEAD_SPLIT = re.compile(r"\r?\n\r?\n")


def cache_dir() -> pathlib.Path:
    d = os.environ.get("INSPA_BOARD_CACHE") or os.path.join(tempfile.gettempdir(), f"inspa-board-{os.getuid()}")
    p = pathlib.Path(d)
    p.mkdir(parents=True, exist_ok=True)
    return p


def call_log() -> pathlib.Path:
    return pathlib.Path(os.environ.get("INSPA_BOARD_LOG") or cache_dir() / "calls.jsonl")


def split_response(raw: str) -> tuple[int | None, dict, str]:
    """`gh api -i` output: status line, headers, blank line, body. Returns (status, {lowercased header: value}, body).
    Output without a status line (a stub, an old gh) is all body."""
    if not raw.startswith("HTTP/"):
        return None, {}, raw
    m = HEAD_SPLIT.search(raw)
    head, body = (raw[:m.start()], raw[m.end():]) if m else (raw, "")
    lines = head.splitlines()
    try:
        status = int(lines[0].split()[1])
    except (IndexError, ValueError):
        status = None
    headers = {}
    for line in lines[1:]:
        k, sep, v = line.partition(":")
        if sep:
            headers[k.strip().lower()] = v.strip()
    return status, headers, body


def etag_file(path: str) -> pathlib.Path:
    return cache_dir() / (hashlib.sha1(f"{repo_key()}|{path}".encode()).hexdigest() + ".json")


def repo_key() -> str:
    return os.environ.get("INSPA_REPO") or ""


def read_etag(path: str) -> dict | None:
    try:
        return json.loads(etag_file(path).read_text())
    except (OSError, ValueError):
        return None


def write_etag(path: str, etag: str, body: str) -> None:
    f = etag_file(path)
    tmp = f.with_name(f"{f.name}.{os.getpid()}.tmp")
    try:
        tmp.write_text(json.dumps({"etag": etag, "body": body}))
        os.replace(tmp, f)
    except OSError:
        pass


def log_call(method: str, path: str, status: int | None, headers: dict) -> None:
    rec = {"ts": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "agent": agent_id(),
           "cmd": COMMAND["name"], "method": method, "endpoint": endpoint_of(path), "status": status,
           "remaining": headers.get("x-ratelimit-remaining"), "used": headers.get("x-ratelimit-used"),
           "limit": headers.get("x-ratelimit-limit"), "reset": headers.get("x-ratelimit-reset")}
    try:
        with open(call_log(), "a") as f:
            f.write(json.dumps(rec) + "\n")
    except OSError:
        pass


def endpoint_of(path: str) -> str:
    """The endpoint shape of a path, for counting: numbers and shas become placeholders, the query is dropped."""
    p = re.sub(r"^repos/[^/]+/[^/]+/", "", path.split("?")[0])
    p = re.sub(r"/[0-9a-f]{40}(?=/|$)", "/{sha}", p)
    return re.sub(r"/\d+(?=/|$)", "/{n}", p)


def quota_file() -> pathlib.Path:
    return cache_dir() / "quota.json"


def token_key(reset: int, known: dict) -> str:
    """The key of the token whose window ends at `reset`: a known one within SAME_TOKEN_S, else a new one."""
    for k, v in known.items():
        if abs(int(v.get("reset") or 0) - reset) <= SAME_TOKEN_S:
            return k
    return str(reset)


def read_tokens() -> dict:
    """#1605 part 2: the last quota seen per token, from this process or an earlier board.py on this machine (quota.json),
    windows not yet reset only."""
    if TOKENS.get("_loaded") is None:
        TOKENS["_loaded"] = True
        try:
            for k, v in json.loads(quota_file().read_text()).items():
                TOKENS.setdefault(k, v)
        except (OSError, ValueError, AttributeError):
            pass
    t = int(time.time())
    return {k: v for k, v in TOKENS.items() if k != "_loaded" and isinstance(v, dict) and int(v.get("reset") or 0) > t}


def note_quota(headers: dict) -> None:
    try:
        left, reset = int(headers["x-ratelimit-remaining"]), int(headers["x-ratelimit-reset"])
    except (KeyError, ValueError):
        return
    QUOTA["remaining"], QUOTA["reset"] = left, reset
    live = read_tokens()
    live[token_key(reset, live)] = {"remaining": left, "reset": reset}
    TOKENS.clear()
    TOKENS.update(live, _loaded=True)
    f = quota_file()
    tmp = f.with_name(f"{f.name}.{os.getpid()}.tmp")
    try:
        tmp.write_text(json.dumps(live))
        os.replace(tmp, f)
    except OSError:
        pass


def pool() -> tuple[int | None, int | None]:
    """(calls left on the token with the most left, the earliest reset among the tokens seen), over every token seen
    whose window is still open; on the last call's numbers when none is known. The proxy may send the next call on any
    of them, so only when every one is low is the session out of quota."""
    live = read_tokens()
    if not live:
        return QUOTA["remaining"], QUOTA["reset"]
    return max(int(v["remaining"]) for v in live.values()), min(int(v["reset"]) for v in live.values())


def guard_quota() -> None:
    """Before a call: when every token seen is under QUOTA_WAIT_FLOOR, wait for the earliest reset (with one line
    saying so); under QUOTA_POLL_FLOOR say once that polling is off. Knows the tokens an earlier board.py on this
    machine saw (quota.json), so even a run's first call is guarded."""
    left, reset = pool()
    if left is None:
        return
    if left < QUOTA_WAIT_FLOOR and reset:
        wait = max(0, reset - int(time.time())) + 1
        print(f"board: GitHub REST quota at {left} (< {QUOTA_WAIT_FLOOR}); waiting {wait}s for the reset at "
              f"{dt.datetime.fromtimestamp(reset, dt.timezone.utc):%H:%M:%S} UTC (#1605)", file=sys.stderr)
        time.sleep(wait)
        QUOTA["remaining"] = None
        for k in [k for k, v in TOKENS.items() if k != "_loaded" and int(v.get("reset") or 0) <= reset]:
            TOKENS.pop(k)
        return
    if left < QUOTA_POLL_FLOOR and not QUOTA["warned"]:
        QUOTA["warned"] = True
        print(f"board: GitHub REST quota at {left} (< {QUOTA_POLL_FLOOR}); polling commands refuse until the reset "
              f"(#1605)", file=sys.stderr)


def wait_for_reset(headers: dict) -> None:
    """Sleep until a rate-limited reply's own X-RateLimit-Reset (one line saying so), then forget that token."""
    try:
        reset = int(headers["x-ratelimit-reset"])
    except (KeyError, ValueError):
        reset = int(time.time()) + 60
    wait = max(0, reset - int(time.time())) + 1
    print(f"board: GitHub REST quota at 0 on the token that answered; waiting {wait}s for its reset at "
          f"{dt.datetime.fromtimestamp(reset, dt.timezone.utc):%H:%M:%S} UTC (#1605)", file=sys.stderr)
    time.sleep(wait)
    for k in [k for k, v in TOKENS.items() if k != "_loaded" and abs(int(v.get("reset") or 0) - reset) <= SAME_TOKEN_S]:
        TOKENS.pop(k)
    QUOTA["remaining"] = None


def low_quota() -> bool:
    left = pool()[0]
    return left is not None and left < QUOTA_POLL_FLOOR


def refuse_polling(cmd: str) -> None:
    """Before pr-wait / pr-merge start: read /rate_limit (it costs no quota) and stop with one line when under
    QUOTA_POLL_FLOOR, so a polling command never starts on a token other sessions need for single reads."""
    try:
        core = (gh("GET", "rate_limit") or {}).get("resources", {}).get("core", {})
        note_quota({"x-ratelimit-remaining": core["remaining"], "x-ratelimit-reset": core["reset"]})
    except (RuntimeError, KeyError, TypeError, ValueError):
        pass
    # /rate_limit reports the token that answered it; pool() also counts the others seen (quota.json).
    if low_quota():
        left, reset = pool()
        sys.exit(f"board: GitHub REST quota at {left} (< {QUOTA_POLL_FLOOR}) on every token seen; `{cmd}` polls, so "
                 f"it refuses until the reset at {dt.datetime.fromtimestamp(reset, dt.timezone.utc):%H:%M} UTC. Single "
                 "reads (show, list, status-get) still work (#1605)")


def gh(method: str, path: str, body: dict | None = None, ok404: bool = False):
    args = ["gh", "api", "-i", "-X", method, path, "-H", "Accept: application/vnd.github+json"]
    cached = read_etag(path) if method == "GET" and body is None else None
    if cached and cached.get("etag"):
        args += ["-H", f"If-None-Match: {cached['etag']}"]
    if body is not None:
        args += ["--input", "-"]
    limited_before = False
    for attempt in range(4):
        guard_quota()
        r = subprocess.run(args, input=json.dumps(body) if body is not None else None, capture_output=True, text=True)
        status, headers, text = split_response(r.stdout)
        note_quota(headers)
        log_call(method, path, status, headers)
        if status == 304 and cached:
            text = cached["body"]
        elif r.returncode == 0 and status is not None and headers.get("etag") and method == "GET" and body is None:
            write_etag(path, headers["etag"], text)
        if r.returncode == 0 or (status == 304 and cached):
            return json.loads(text) if text.strip() else None
        if ok404 and (status == 404 or "404" in r.stderr or "Not Found" in r.stderr):
            return None
        limited = status in (403, 429) and headers.get("x-ratelimit-remaining") == "0"
        if limited and attempt < 3:
            # The first limited reply retries at once (another token may have room: guard_quota decides); a second
            # one waits for that reply's own reset, since the proxy tends to keep a session on one token for minutes.
            if limited_before:
                wait_for_reset(headers)
            limited_before = True
            continue
        if any(s in r.stderr for s in ("502", "503", "timeout", "rate limit")) and attempt < 3:
            time.sleep(2 ** attempt * 3)
            continue
        raise RuntimeError(f"gh api {method} {path}: {r.stderr.strip() or text.strip()}")


def gh_raw(args: list, method: str, path: str):
    """#1605 part 2: a `gh` call whose output gh() can't take (a diff, a job log, GraphQL), still guarded by the
    quota and written to the call log (status 0 = ok, 1 = failed; these replies carry no rate-limit headers here)."""
    guard_quota()
    r = subprocess.run(args, capture_output=True, text=True)
    log_call(method, path, 0 if r.returncode == 0 else 1, {})
    return r


def R(path: str) -> str:
    return f"repos/{repo()}/{path}"


def labels_of(item) -> set[str]:
    return {l["name"] for l in item.get("labels", [])}


def lane_of(item) -> str:
    for l in labels_of(item):
        if l.startswith("lane:"):
            return l[5:]
    return "platform"


def prio_of(item) -> int:
    for l in labels_of(item):
        if l in PRIO:
            return PRIO[l]
    return 9


def issues(state="open", labels="") -> list:
    # Every page (#308): the endpoint mixes in PRs, so stop on the raw page length, not the filtered one.
    out = []
    q = f"issues?state={state}&per_page=100" + (f"&labels={labels}" if labels else "")
    for page in range(1, 51):
        got = gh("GET", R(f"{q}&page={page}")) or []
        out += [i for i in got if "pull_request" not in i]
        if len(got) < 100:
            break
    return out


def prs(state="open") -> list:
    return gh("GET", R(f"pulls?state={state}&per_page=100"))


def comments(n: int, since: dt.datetime | None = None) -> list:
    """Every comment on issue or PR `n`, oldest first (#470: one page of 100 hid locks and claims past it).
    `since` keeps it cheap on a long issue: only comments updated after then (GitHub's `since`), still oldest first."""
    q = f"issues/{n}/comments?per_page=100"
    if since is not None:
        q += "&since=" + since.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    out = []
    for page in range(1, 201):
        got = gh("GET", R(q if page == 1 else f"{q}&page={page}")) or []
        out += got
        if len(got) < 100:
            break
    return out


def comment(n: int, text: str):
    """Post a comment; returns what the API returned (the new comment, with its `id`)."""
    return gh("POST", R(f"issues/{n}/comments"), {"body": text})


def set_labels(n: int, add=(), remove=()) -> None:
    for l in remove:
        gh("DELETE", R(f"issues/{n}/labels/{l}"), ok404=True)
    if add:
        gh("POST", R(f"issues/{n}/labels"), {"labels": list(add)})


def status_issue(everything: list | None = None):
    """The pinned status issue; out of `everything` (a read of all open issues this run already made) when given."""
    found = [i for i in everything if "company-status" in labels_of(i)] if everything is not None \
        else issues(labels="company-status")
    return found[0] if found else None


def draining(everything: list | None = None) -> bool:
    s = status_issue(everything) if everything is not None else status_issue()
    return bool(s and "drain" in labels_of(s))


def parse_time(s: str) -> dt.datetime:
    return dt.datetime.fromisoformat(s.replace("Z", "+00:00"))


def now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def deps_of(body: str | None) -> list[int]:
    """Numbers named by `Depends on #A`, `Depends on #A, #B and #C` (#308); a later `see PR #307` is not one."""
    out = []
    for run in re.findall(r"depends on\s+(#\d+(?:\s*(?:,|&|\band\b)\s*#\d+)*)", body or "", re.IGNORECASE):
        out += [int(n) for n in re.findall(r"#(\d+)", run) if int(n) not in out]
    return out


def deps_open(i, open_numbers: set[int]) -> list[int]:
    return [n for n in deps_of(i.get("body")) if n in open_numbers]


def is_open_issue(n: int) -> bool:
    i = gh("GET", R(f"issues/{n}"), ok404=True)
    return bool(i and i.get("state") == "open" and "pull_request" not in i)


def claimable(lane: str | None, everything: list | None = None) -> list:
    """#1605 part 2: one paged read of the open issues (or `everything`, the caller's) gives both the open numbers for
    the dependency check and the todo tickets; it used to be two paged reads."""
    out = []
    everything = issues() if everything is None else everything
    open_numbers = {i["number"] for i in everything}
    for i in everything:
        if "todo" not in labels_of(i) or labels_of(i) & HOLDS:
            continue
        if lane and lane_of(i) != lane:
            continue
        if deps_open(i, open_numbers):
            continue
        out.append(i)
    return sorted(out, key=lambda i: (prio_of(i), i["number"]))


def lane_prs(lane: str | None) -> list:
    return [p for p in prs() if not lane or lane_of(p) == lane]


def ticket_of_pr(pr) -> int | None:
    m = re.search(r"Ticket #(\d+)", pr.get("body") or "")
    return int(m.group(1)) if m else None


def closes_ticket(pr, t: int) -> bool:
    """Whether merging the PR closes ticket t: a closing keyword names it in the body. A part PR (`pr-open --part`)
    has none, so its ticket stays open after it merges (#787)."""
    return bool(re.search(rf"\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+#{t}(?!\d)", pr.get("body") or "",
                          re.IGNORECASE))


def mentions_ticket(pr, t: int) -> bool:
    """The PR is for ticket t: `Ticket #t` in its body, or `#t` anywhere in its title or body (#787)."""
    if ticket_of_pr(pr) == t:
        return True
    return bool(re.search(rf"#{t}(?!\d)", f"{pr.get('title') or ''}\n{pr.get('body') or ''}"))


def part_merged(pr) -> None:
    """After PR `pr` merged (#787): a part leaves its ticket open. If that ticket sits in in-review (a fixer's
    `move in-review`, a hand edit) and no other open PR would close it, put it back in todo, release marker first so
    the next claim wins over the stale one. Never raises: the merge already happened, and reap is the backstop."""
    t = ticket_of_pr(pr)
    if not t or closes_ticket(pr, t):
        return
    try:
        i = gh("GET", R(f"issues/{t}"), ok404=True)
        if not i or i.get("state") != "open" or "pull_request" in i:
            return
        ls = labels_of(i)
        if "in-review" not in ls or ls & HOLDS:
            return
        if any(p["number"] != pr["number"] and ticket_of_pr(p) == t and closes_ticket(p, t) for p in prs()):
            return
        comment(t, f"<!-- release agent={agent_id()} -->\nBack to todo: part PR #{pr['number']} merged and the area "
                   "is still open, with no other open PR that closes it.")
        set_labels(t, add=["todo"], remove=["in-review", "in-progress"])
        print(f"#{t} -> todo (part PR #{pr['number']} merged)")
    except RuntimeError as e:
        print(f"part-merged: #{t} left as it is, couldn't check it ({str(e)[:200]}); reap releases it later")


def show_ticket(i) -> None:
    print(f"#{i['number']} [{', '.join(sorted(labels_of(i)))}] {i['title']}\n")
    print(i.get("body") or "")
    cs = comments(i["number"])
    if cs:
        print("\n--- comments (latest 20) ---")
        for c in cs[-20:]:
            print(f"\n[{c['created_at']}] {c['user']['login']}:\n{c['body']}")


# ---------------------------------------------------------------- commands
def cmd_list(a):
    # #1734: in this slot's claim order, so an orchestrator that hands out `claim <N>` from the top of the list
    # picks other tickets than a sibling slot does.
    for i in lane_order(a.lane, slot_of(getattr(a, "slot", None))):
        print(f"#{i['number']} P{prio_of(i)} lane:{lane_of(i)} {i['title']}")


def last_todo_label_time(n: int, label: str = "todo") -> dt.datetime | None:
    """When the ticket was last labelled `label` (issue events, every page), or None if unknown."""
    latest = None
    try:
        for page in range(1, 51):
            got = gh("GET", R(f"issues/{n}/events?per_page=100&page={page}")) or []
            for e in got:
                if e.get("event") == "labeled" and (e.get("label") or {}).get("name") == label:
                    t = parse_time(e["created_at"])
                    latest = t if latest is None or t > latest else latest
            if len(got) < 100:
                break
    except RuntimeError as e:
        print(f"board: can't read #{n}'s `{label}` label events, going by what else is known: {str(e)[:200]}")
        return None
    return latest


CLAIM = re.compile(r"<!-- claim agent=(\S+) -->")
RESET = re.compile(r"<!-- (release|pr-open) ")


def holder_of(cs: list, since: dt.datetime | None = None) -> str | None:
    """Who holds the ticket by its comments: the first claim after the last release or pr-open marker. #464: a ticket
    put back in todo without a marker (a hand-edited label) keeps its stale claim first, so claims from before
    `since` (the latest `todo` label) don't count either."""
    last_reset = 0
    for idx, c in enumerate(cs):
        if RESET.search(c["body"]):
            last_reset = idx + 1
    for c in cs[last_reset:]:
        m = CLAIM.search(c["body"])
        if m and (since is None or parse_time(c["created_at"]) >= since):
            return m.group(1)
    return None


def current_holder(n: int) -> str | None:
    return holder_of(comments(n), last_todo_label_time(n))


def drop_claim(n: int, posted, winner: str | None) -> None:
    """#1239: a lost claim stays on the ticket as `Claimed by X` and reads as a live claim (six editor engineers left
    4-6 on each of #610, #880 and #1089 on 11 Dec). Rewrite it into a marker that is neither a claim nor a reset, and
    that reap's `<!-- claim` match skips. Removing a claim that isn't first can't change who is first, so it's safe
    against a concurrent claimer. Best effort: a claim left as it was is only noise."""
    cid = (posted or {}).get("id") if isinstance(posted, dict) else None
    if not cid:
        return
    me = agent_id()
    try:
        gh("PATCH", R(f"issues/comments/{cid}"),
           {"body": f"<!-- lost agent={me} -->\n`{me}` tried to claim this but "
                    + (f"`{winner}` claimed it first" if winner else "no claim was visible yet")
                    + f"; `{me}` holds nothing here."})
    except RuntimeError as e:
        print(f"board: couldn't mark the lost claim on #{n} ({str(e)[:200]})", file=sys.stderr)


def try_claim(i) -> bool:
    me = agent_id()
    n = i["number"]
    # #1239: candidates come from one listing; by the time a loser walks down to this one another engineer may hold
    # it. Read it again, and post nothing on a ticket that is no longer todo.
    fresh = gh("GET", R(f"issues/{n}"), ok404=True)
    if not fresh or fresh.get("state", "open") != "open" or "todo" not in labels_of(fresh) or labels_of(fresh) & HOLDS:
        return False
    posted = comment(n, f"<!-- claim agent={me} -->\nClaimed by `{me}`.")
    time.sleep(3)
    since = last_todo_label_time(n)
    winner = holder_of(comments(n), since)
    if winner != me:
        drop_claim(n, posted, winner)
        return False
    set_labels(n, add=["in-progress"], remove=["todo"])
    # #1239: one more read after the labels (a second or two later): a claim posted before mine that the first read
    # missed (comment-list lag) wins. Labels stay: that claimer sets the same ones. My claim stays too: if that
    # claimer's own reads lagged and it gave up, an in-progress ticket with no claim left is one reap never frees.
    winner = holder_of(comments(n), since)
    if winner != me:
        print(f"board: #{n}: `{winner}` claimed it before me after all; leaving it to them", file=sys.stderr)
        return False
    return True


# #1734: an orchestrator's RUN is `<lane>-s<slot>-<UTC start>` and its engineers claim as `<RUN>-eng-<i>`, so the id
# names the slot. Slots of one lane start within a minute of each other; going down one sorted list they all race for
# its top (12 Dec 00:06, editor s1-s4: 4 of s3's first 5 spawns lost their claims).
SLOT_OF_ID = re.compile(rf"^(?:{'|'.join(LANES)})-s(\d+)-\d{{8}}T\d{{4}}(?:-|$)")
# Slots assumed running when the lane locks can't be read ("up to four slots of five engineers", WIP_LIMIT).
LANE_SLOTS = 4


def slot_of(given: int | None = None) -> int | None:
    """The slot this claim runs in: --slot, else the one AGENT_ID names, else None (no spreading)."""
    if given:
        return given
    m = SLOT_OF_ID.match(os.environ.get("AGENT_ID") or "")
    return int(m.group(1)) if m else None


def running_slots(lane: str, mine: int, everything: list | None = None) -> list[int]:
    """#1734: the slots of `lane` running now, by their run locks (`lock acquire` markers on the status issue that
    no unlock followed, younger than LOCK_MINUTES), `mine` always among them. Unreadable: slots 1..LANE_SLOTS."""
    slots = {mine}
    try:
        s = status_issue(everything)
        recent = comments(s["number"], since=now() - dt.timedelta(minutes=LOCK_MINUTES + 5)) if s else []
    except (RuntimeError, KeyError, TypeError) as e:
        print(f"board: couldn't read the lane locks ({str(e)[:200]}); spreading over {LANE_SLOTS} slots",
              file=sys.stderr)
        return sorted(slots | set(range(1, LANE_SLOTS + 1)))
    last: dict[int, tuple[str, str]] = {}
    for c in sorted(recent, key=lambda c: c["created_at"]):
        m = re.search(rf"<!-- (lock|unlock) lane={re.escape(lane)} slot=(\d+)\b", c.get("body") or "")
        if m:
            last[int(m.group(2))] = (m.group(1), c["created_at"])
    for slot, (kind, at) in last.items():
        if kind == "lock" and (now() - parse_time(at)).total_seconds() < LOCK_MINUTES * 60:
            slots.add(slot)
    return sorted(slots)


def spread(cands: list, rank: int, k: int) -> list:
    """#1734: the claim order for the `rank`-th (from 0) of `k` simultaneous slots. Within each priority, its own picks
    (the priority's items rank, rank+k, ...) come first, then that priority's rest; P1 always before P2, so a slot
    never skips a P1 for a P2 that is its pick. Four slots over eight tickets of one priority start on four different
    ones; one slot (k=1) keeps the plain order. A priority with fewer tickets than slots wraps round."""
    if k <= 1 or not cands:
        return list(cands)
    out, groups = [], {}
    for i in cands:  # claimable() sorts by priority, then number; keep that order inside each priority
        groups.setdefault(prio_of(i), []).append(i)
    for prio in sorted(groups):
        group = groups[prio]
        off = rank % k
        if off >= len(group):
            off %= len(group)
        mine = group[off::k]
        taken = {i["number"] for i in mine}
        out += mine + [i for i in group if i["number"] not in taken]
    return out


def lane_order(lane: str | None, slot: int | None, everything: list | None = None) -> list:
    """The lane's claimable tickets in the order this slot tries them (plain priority order without a slot).
    `everything`: the caller's read of all open issues (#1605), so the tickets and the status issue cost no read."""
    cands = claimable(lane, everything)
    if not lane or not slot or len(cands) < 2:
        return cands
    slots = running_slots(lane, slot, everything)
    return spread(cands, slots.index(slot), len(slots))


def cmd_claim(a):
    warn = agent_id_warning()
    if warn:
        print(warn, file=sys.stderr)
    everything = None if a.number else issues()  # #1605: drain, claimable tickets and the lane locks share this read
    if draining(everything):
        print("DRAINING (the status issue is labelled drain)\nNOTHING_TO_CLAIM")
        return
    slot = slot_of(getattr(a, "slot", None))
    if a.number:
        i = gh("GET", R(f"issues/{a.number}"))
        if i and "todo" in labels_of(i) and not labels_of(i) & HOLDS:
            blocking = [n for n in deps_of(i.get("body")) if is_open_issue(n)]
            if blocking:  # checked before try_claim, which posts a claim comment
                print(f"BLOCKED: #{i['number']} depends on {', '.join(f'#{n}' for n in blocking)} (open)\n"
                      "NOTHING_TO_CLAIM")
                return
            if try_claim(i):
                show_ticket(gh("GET", R(f"issues/{i['number']}")))
                return
        # #1734: `claim <N> --lane <lane>` takes the lane's next ticket when another slot got #N first (12 Dec 22:08:
        # platform s3's engineers lost #1519 and #1679 to s1's). A bare `claim <N>` (a fixer's) never takes another.
        if not a.lane:
            print("NOTHING_TO_CLAIM")
            return
        print(f"board: #{a.number} is taken or not claimable; taking lane {a.lane}'s next ticket", file=sys.stderr)
    if a.lane and len(lane_prs(a.lane)) >= WIP_LIMIT:
        print(f"WIP_LIMIT ({WIP_LIMIT} open PRs in lane {a.lane})\nNOTHING_TO_CLAIM")
        return
    # #1239: a lost race moves on to the next candidate; try_claim re-reads each one and posts nothing on a taken one.
    for i in lane_order(a.lane, slot, everything):
        if i["number"] != a.number and try_claim(i):
            show_ticket(gh("GET", R(f"issues/{i['number']}")))
            return
    print("NOTHING_TO_CLAIM")


def release_refusal(n: int) -> str | None:
    """#1425: why this AGENT_ID may not release ticket n, or None. The release marker resets every claim, so a
    non-holder's release (on #1308, the loser of a claim race) put a ticket back in todo while its holder was still
    at work, and the next `claim --lane` handed it out again. Allowed: no live claim (reaped, after pr-open, never
    claimed), the holder itself, or the orchestrator whose engineer holds it (`<RUN>` releasing `<RUN>-eng-<i>`,
    orchestrator skill wind-down). Unlike held_by_other this checks whatever the labels say and without AGENT_ID
    too, and refuses when it can't read the claims: a missed release is only late (reap frees it), a wrong one
    hands the ticket out twice."""
    me = agent_id()
    try:
        holder = current_holder(n)
    except RuntimeError as e:
        return f"NOT_HOLDER: can't read who holds #{n} ({str(e)[:200]}); nothing changed, try again"
    if holder is None or holder == me or (ORCHESTRATOR_ID.match(me) and holder.startswith(me + "-")):
        return None
    hint = "" if os.environ.get("AGENT_ID") else " (AGENT_ID is unset: export the id you claimed with)"
    return (f"NOT_HOLDER: #{n} is held by `{holder}`, not `{me}`{hint}; nothing changed. Only its holder (or that "
            "holder's orchestrator) releases it; a stale claim is freed by reap.")


def cmd_release(a):
    refusal = release_refusal(a.number)
    if refusal:
        sys.exit(refusal)
    comment(a.number, f"<!-- release agent={agent_id()} -->\nReleased: {a.note}")
    set_labels(a.number, add=["todo"], remove=["in-progress", "in-review"])
    print(f"released #{a.number}")


def cmd_comment(a):
    comment(a.number, a.text)
    print("ok")


def held_by_other(n: int, ticket=None) -> str | None:
    """#1239: the agent that holds in-progress ticket n by its claim, when that isn't this AGENT_ID; else None. A
    non-holder's part pr-open or `move in-review` used to put the area back in todo (a reset marker first) while its
    holder was still at work, and the next `claim --lane` handed it out again. Without AGENT_ID this shell can't tell
    whose claim is whose, so it says None and things go as before."""
    if not os.environ.get("AGENT_ID"):
        return None
    try:
        t = ticket or gh("GET", R(f"issues/{n}"))
        if "in-progress" not in labels_of(t):
            return None
        holder = current_holder(n)
    except RuntimeError as e:
        print(f"board: can't read who holds #{n}, going ahead as asked: {str(e)[:200]}", file=sys.stderr)
        return None
    return holder if holder and holder != agent_id() else None


def cmd_move(a):
    status = a.status
    # #1459: `move <N> todo` posts the same release marker as release, so it resets every claim and the next
    # `claim --lane` hands a held ticket out again (#1308 by another route). Same terms as release: checked before
    # anything is written, so a refusal leaves labels and claims as they were.
    if status == "todo":
        refusal = release_refusal(a.number)
        if refusal:
            sys.exit(refusal)
    # #787: a fixer runs `move <T> in-review` after fixing a part PR; a part leaves its area open, so in-review would
    # outlive the merge and claim never hands the area out again. Its open PRs all parts: todo, as pr-open --part does.
    if status == "in-review":
        try:
            mine = [p for p in prs() if ticket_of_pr(p) == a.number]
        except RuntimeError as e:
            mine = []
            print(f"move: can't list open PRs, moving as asked: {str(e)[:200]}")
        if mine and not any(closes_ticket(p, a.number) for p in mine):
            names = ", ".join("#" + str(p["number"]) for p in mine)
            other = held_by_other(a.number)
            if other:
                # #1239: another engineer took the area after the part PR; back to todo would hand it out again.
                print(f"#{a.number}: its open PR {names} is a part and `{other}` holds the area (in-progress), "
                      "so it stays with them")
                if a.note:
                    comment(a.number, a.note)
                return
            status = "todo"
            print(f"#{a.number}: its open PR {names} is a part, so the area "
                  "stays in todo (as pr-open --part leaves it), not in-review")
    # #464: moving back to todo posts a release marker (before the label, so no claim lands ahead of it); without it
    # the old claim stays first and every later claim loses.
    if status == "todo":
        comment(a.number, f"<!-- release agent={agent_id()} -->\nMoved back to todo" + (f": {a.note}" if a.note else "."))
    set_labels(a.number, add=[status], remove=[s for s in ("todo", "in-progress", "in-review") if s != status])
    if a.note and status != "todo":
        comment(a.number, a.note)
    print(f"#{a.number} -> {status}")


def cmd_create(a):
    labels = ["todo", a.priority, f"lane:{a.lane}"] + (a.label or [])
    i = gh("POST", R("issues"), {"title": a.title, "body": a.body, "labels": labels})
    print(f"#{i['number']} {i['html_url']}")


def format_preflight() -> str | None:
    """#1135: CI's `format check (touched files)` step, run here before the PR opens. A Biome miss fails `check` in
    seconds (4 of the 44 red PR runs, 4-11 Dec), and each costs the author a push and a whole new queue wait (p75 13 to
    16 min). Runs `scripts/format-changed.mjs --check` against the merge base of origin/main and HEAD, as CI compares
    with the merge commit's first parent. Returns the refusal text when the check ran and found an unformatted file (or
    one Biome can't parse, which CI fails too) among the branch's commits; None when it passed. Fail-open: when it can't run here (no
    node_modules, no origin/main, no node, a timeout) it warns on stderr and returns None, so pr-open never blocks on
    tooling. Later pushes to an open PR don't come through here."""
    top = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()
    script = pathlib.Path(top, "scripts", "format-changed.mjs") if top else None
    if not script or not script.is_file() or not pathlib.Path(top, "node_modules", "@biomejs", "biome").is_dir():
        print("pr-open: format check skipped (no scripts/format-changed.mjs or no node_modules; "
              "run `npm ci` to check before CI does)", file=sys.stderr)
        return None
    mb = subprocess.run(["git", "merge-base", "origin/main", "HEAD"], capture_output=True, text=True, cwd=top)
    if mb.returncode != 0 or not mb.stdout.strip():
        print("pr-open: format check skipped (no merge base with origin/main; run `git fetch origin`)", file=sys.stderr)
        return None
    try:
        r = subprocess.run(["node", str(script), "--check", "--base", mb.stdout.strip()], capture_output=True,
                           text=True, cwd=top, timeout=180)
    except (OSError, subprocess.TimeoutExpired) as e:
        print(f"pr-open: format check skipped ({e})", file=sys.stderr)
        return None
    if r.returncode == 0:
        return None
    out = (r.stdout + r.stderr).strip()
    if r.returncode != 1:  # 2: the script itself failed (a bad base, git missing): not a verdict on the files
        print(f"pr-open: format check skipped (format-changed exited {r.returncode}):\n{out}", file=sys.stderr)
        return None
    # The script also checks uncommitted and untracked files (flaky.json from an e2e run is not git-ignored); CI sees
    # only the commits. Refuse only for a committed file, and only name those, so nobody commits a test run's leftovers.
    diff = subprocess.run(["git", "diff", "--name-only", "--diff-filter=ACMR", mb.stdout.strip(), "HEAD"],
                          capture_output=True, text=True, cwd=top)
    committed = set(diff.stdout.split()) if diff.returncode == 0 else set()
    named = {line.strip() for line in out.splitlines() if line.startswith("  ")}
    named |= {m.group(1) for m in re.finditer(r"^format-changed: ([^\s:]+): ", out, re.M)}
    bad = sorted(named & committed)
    if not bad:
        print(f"pr-open: format check: only files outside this branch's commits fail it (CI won't see them):\n{out}",
              file=sys.stderr)
        return None
    files = "\n".join(f"  {f}" for f in bad)
    return (f"pr-open: CI's `check` would fail its format step on this branch's commits:\n{files}\n\n{out}\n\n"
            "Run `npm run format` (or `npx biome format --write <file>` for just these), commit them, push, then "
            "pr-open again (--skip-format-check opens it anyway).")


# #1802: the fast gate pr-open runs before it pushes, in ci.yml check's order: the format check (format_preflight),
# then these, each the exact `run:` line of a check step (tools/test_board.py fails if ci.yml drops or reorders one).
# 33 of 36 sampled red check runs (12 Dec) failed on format, lint or build: each cost a push and a whole queue wait.
FAST_GATE = (("lint", ["npm", "run", "lint"], 600), ("build", ["npm", "run", "build"], 1200))


def local_gate(format_check: bool = True) -> str | None:
    """#1802: CI's fast steps on this worktree before pr-open pushes: format (format_preflight), lint, build, stopping
    at the first red. Returns the refusal (the failing step and its output's tail) or None when green. Fail-open like
    #1135 when it can't run here (no node_modules, no npm, a timeout): a warning, not a verdict. Lint and build see the
    working tree, so a red with uncommitted tracked changes says they may be the cause."""
    refusal = format_preflight() if format_check else None
    if refusal:
        return refusal
    top = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()
    if not top or not pathlib.Path(top, "node_modules").is_dir():
        print("pr-open: lint and build skipped (no node_modules; run `npm ci` to check before CI does)", file=sys.stderr)
        return None
    for name, cmd, timeout in FAST_GATE:
        print(f"pr-open: {' '.join(cmd)} (CI's check runs it too)...", file=sys.stderr)
        try:
            r = subprocess.run(cmd, capture_output=True, text=True, cwd=top, timeout=timeout)
        except (OSError, subprocess.TimeoutExpired) as e:
            print(f"pr-open: {name} skipped ({e})", file=sys.stderr)
            continue
        if r.returncode == 0:
            continue
        tail = "\n".join((r.stdout + r.stderr).strip().splitlines()[-60:])
        dirty = subprocess.run(["git", "status", "--porcelain", "--untracked-files=no"], capture_output=True,
                               text=True, cwd=top).stdout.strip()
        note = ("\nNote: the worktree has uncommitted changes, which lint and build saw but CI won't; commit or "
                "drop them and run pr-open again.\n" if dirty else "")
        return (f"pr-open: `{' '.join(cmd)}` failed (exit {r.returncode}), so CI's `check` would go red. Nothing "
                f"was pushed and no PR opened.\n\n{tail}\n{note}\nFix it, commit, then pr-open again "
                "(--skip-local-gate \"<reason>\" pushes and opens anyway, with the reason on the PR).")
    return None


def cmd_pr_open(a):
    branch = subprocess.run(["git", "rev-parse", "--abbrev-ref", "HEAD"], capture_output=True, text=True).stdout.strip()
    if branch in ("", "HEAD", "main"):
        sys.exit("pr-open: check out your agent/<n>-<slug> branch first and push it")
    skip = (getattr(a, "skip_local_gate", None) or "").strip()
    if getattr(a, "skip_local_gate", None) is not None and not skip:
        sys.exit("pr-open: --skip-local-gate needs a reason; it is written on the PR")
    if not skip:
        refusal = local_gate(format_check=not getattr(a, "skip_format_check", False))
        if refusal:
            sys.exit(refusal)
    # #1802: pr-open pushes the branch itself, after the gate, so a red branch never reaches a PR (ci.yml runs only on
    # pull_request and merge_group). Running pr-open again on an open PR pushes through the gate the same way.
    push = subprocess.run(["git", "push", "-u", "origin", "HEAD"], capture_output=True, text=True)
    if push.returncode != 0:
        sys.exit(f"pr-open: git push failed (exit {push.returncode}):\n{(push.stdout + push.stderr).strip()}")
    t = gh("GET", R(f"issues/{a.number}"))
    closes = "" if a.part else f"\n\nCloses #{a.number}"
    skipped = f"\n\n**Local gate skipped** (`pr-open --skip-local-gate`): {skip}" if skip else ""
    body = f"Ticket #{a.number}{' (one slice)' if a.part else ''}\n\n{a.body}{skipped}{closes}\n\nAgent: `{agent_id()}`\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)"
    owner = repo().split("/")[0]
    existing = gh("GET", R(f"pulls?state=open&head={owner}:{branch}"))
    pr = existing[0] if existing else gh("POST", R("pulls"), {"title": a.title, "head": branch, "base": "main", "body": body})
    if skip and existing:  # #1802: the body is already written; the skip goes on the PR as a comment instead
        comment(pr["number"], f"**Local gate skipped** (`pr-open --skip-local-gate`) for this push: {skip}")
    keep = [l for l in labels_of(t) if l.startswith("lane:") or l in PRIO or l in ("bug", "docs")]
    if keep:
        gh("POST", R(f"issues/{pr['number']}/labels"), {"labels": keep})
    other = held_by_other(a.number, t) if a.part else None
    if other:
        # #1239: a pr-open marker resets the claims, and --part moves the area to todo: both would hand out an area
        # `other` is still working on. Note the PR without either.
        comment(a.number, f"<!-- part-pr pr={pr['number']} agent={agent_id()} -->\nPR #{pr['number']} opened on "
                          f"`{branch}` for one slice; `{other}` holds the area (in-progress), so it stays with them.")
        print(f"PR #{pr['number']} {pr['html_url']}\n#{a.number} stays in-progress: `{other}` holds it")
        return
    comment(a.number, f"<!-- pr-open pr={pr['number']} -->\nPR #{pr['number']} opened on `{branch}`{' for one slice; the area stays open for the next' if a.part else ''}.")
    if a.part:
        set_labels(a.number, add=["todo"], remove=["in-progress"])
    else:
        set_labels(a.number, add=["in-review"], remove=["in-progress", "todo"])
    print(f"PR #{pr['number']} {pr['html_url']}")


def checks_of(sha: str) -> dict:
    runs = gh("GET", R(f"commits/{sha}/check-runs?per_page=100")).get("check_runs", [])
    out = {}
    for r in runs:
        name = r["name"]
        state = r["conclusion"] or r["status"]
        prev = out.get(name)
        if prev is None or r["id"] > prev[1]:
            out[name] = (state, r["id"])
    return {k: v[0] for k, v in out.items()}


def verdict(c: dict) -> tuple[str, dict]:
    """GREEN, RED or PENDING for a head's check runs ({name: state}, from checks_of), with the runs that are not green.
    RED as soon as any run concluded red (failure, cancelled, timed_out, ...), even while others are still queued:
    that head cannot go green without a rerun or a new push. Else PENDING while any run is queued or running, or a
    required one is missing. GREEN only when every run passed and every required one succeeded."""
    bad = {}
    for k in sorted(set(c) | set(REQUIRED_CHECKS)):
        v = c.get(k) or "missing"
        if v != "success" and (k in REQUIRED_CHECKS or v not in PASSED) and not (k in SKIP_OK and v == "skipped"):
            bad[k] = v
    if not any(k == E2E or k.startswith(f"{E2E} (") for k in c):
        bad[E2E] = "missing"
    if any(v not in WAITING for v in bad.values()):
        return "RED", bad
    return ("PENDING" if bad else "GREEN"), bad


RED_JOB = {"failure", "timed_out", "action_required", "startup_failure", "stale"}


def check_failed_step(sha: str) -> str | None:
    """The failed step of `sha`'s newest `check` job, or None. A red check cancels its own run (#1606), and GitHub then
    reports the check job `cancelled` as well; its failed step still says failure. An Actions job's id is its check
    run's id. Two calls, made only when check reads cancelled on a RED head."""
    runs = [r for r in gh("GET", R(f"commits/{sha}/check-runs?per_page=100")).get("check_runs", [])
            if r["name"] == "check"]
    if not runs:
        return None
    job = gh("GET", R(f"actions/jobs/{max(runs, key=lambda r: r['id'])['id']}"), ok404=True) or {}
    return next((st.get("name") for st in job.get("steps") or [] if st.get("conclusion") == "failure"), None)


def red_reason(bad: dict, sha: str | None = None) -> str:
    """Which jobs made a RED verdict red, from verdict's `bad`. A red `check` cancels the rest of its pull_request run
    (#1606: ci.yml's last check step), so its shards and perf read `cancelled` (and check itself may too: then, with
    `sha`, its failed step tells): that is check's red, never a newer push (a newer push makes a new head with its
    own runs) and never PENDING."""
    if sha and bad.get("check") == "cancelled":
        step = check_failed_step(sha)
        if step:
            bad = {**bad, "check": "failure"}
            return red_reason(bad).replace("failing job: check;", f"failing job: check (step `{step}` failed);", 1)
    failing = [k for k, v in bad.items() if v in RED_JOB]
    stopped = [k for k, v in bad.items() if v == "cancelled"]
    if bad.get("check") in RED_JOB and stopped:
        return (f"failing job: {', '.join(failing)}; check failed: shards stopped to free runners "
                f"({', '.join(stopped)} cancelled)")
    other = [k for k, v in bad.items() if v not in WAITING and k not in failing]
    return f"failing job: {', '.join(failing + other)}"


def summarize(pr) -> str:
    state, bad = verdict(checks_of(pr["head"]["sha"]))
    tags = sorted(labels_of(pr))
    why = f" ({', '.join(f'{k}={v}' for k, v in bad.items())})" if bad else ""
    if state == "RED":
        why += f" [{red_reason(bad, pr['head']['sha'])}]"
    return f"#{pr['number']} lane:{lane_of(pr)} [{', '.join(tags)}] ci={state}{why} :: {pr['title']} ({pr['head']['ref']})"


def cmd_pr_list(a):
    for p in lane_prs(a.lane):
        print(summarize(p))


def wait_head(n: int, minutes: int, sha: str | None = None) -> tuple[str, dict]:
    """Wait until a head has a verdict (or the time is up); returns (that head's sha, its check runs). With `sha` it
    judges that commit only, never whatever the PR's head is by then (#402: a branch just updated onto main)."""
    deadline = time.time() + minutes * 60
    polls = 0
    while True:
        head = sha or gh("GET", R(f"pulls/{n}"))["head"]["sha"]
        c = checks_of(head)
        left = deadline - time.time()
        if verdict(c)[0] != "PENDING" or left <= 0:
            return head, c
        if low_quota():
            print(f"board: GitHub REST quota at {QUOTA['remaining']} (< {QUOTA_POLL_FLOOR}); stopped polling #{n}, "
                  "still PENDING (#1605)", file=sys.stderr)
            return head, c
        time.sleep(min(poll_delay(polls), left))
        polls += 1


def poll_delay(polls: int) -> int:
    """#1605: seconds before the next poll of a head that is still PENDING: 30 s twice, then 2 min three times, then
    every 5 min. CI takes 15-40 min, so a 30 s loop mostly read the same pending runs (with ETags, as cheap 304s)."""
    return 30 if polls < 2 else 120 if polls < 5 else 300


def wait_checks(n: int, minutes: int) -> dict:
    return wait_head(n, minutes)[1]


def cmd_pr_wait(a):
    sha, c = wait_head(a.number, a.minutes)
    for k in sorted(set(c) | set(REQUIRED_CHECKS)):
        print(f"{k}: {c.get(k) or 'missing'}")
    state, bad = verdict(c)
    if state == "RED":
        print(red_reason(bad, sha))
    print(state)


def cmd_pr_approve(a):
    gh("POST", R(f"issues/{a.number}/labels"), {"labels": ["qa-approved"]})
    gh("DELETE", R(f"issues/{a.number}/labels/changes-requested"), ok404=True)
    comment(a.number, f"QA approved by `{agent_id()}`.\n\n{a.note or ''}")
    a.minutes = 30
    cmd_pr_merge(a)


def cmd_pr_merge(a):
    pr = gh("GET", R(f"pulls/{a.number}"))
    if pr["state"] != "open":
        print(f"#{a.number} is {pr['state']}")
        return
    if "changes-requested" in labels_of(pr):
        # #1777: a sent-back PR is never merged or queued (#1723 merged red), and leaves the queue in this run if the
        # send-back could not take it out (#1762). Its fixer runs `unlabel <PR> changes-requested` after the fix.
        leave_queue(pr)
        print(f"CHANGES_REQUESTED: #{a.number} is labelled changes-requested; not merged or queued until its fixer "
              "removes the label")
        return
    if pr.get("mergeable") is False:
        reject(a.number, CONFLICT)
        print("CONFLICT")
        return
    base = pr["base"]["ref"]
    sha, c = wait_head(a.number, getattr(a, "minutes", 30))
    state, bad = verdict(c)
    if state != "GREEN":
        print(f"{state}: {bad}" + (f" ({red_reason(bad, sha)})" if state == "RED" else ""))
        return
    if merge_queue_required(base):
        sweep_stale_groups()  # #1737: runs of dropped groups give their runners back before this PR's group queues
        if queue_merge(a, pr, base):
            return
    # #402: with no queue, the PR's checks ran on the branch alone. If main moved since the PR's base in a package the
    # PR touches or depends on (or the other way round), run `check` once more on main plus the PR: the one job of
    # merge-check.yml, not the PR's whole CI, on the PR's head as it is (no update-branch, so no new push and no second
    # 7-job run). pr-merge dispatches it and returns at once; a later pr-merge judges that run and merges the same head
    # when it is green and nothing overlapping has landed on main since the main it ran on. At most MAX_CHECKS such
    # runs per head since the PR's last send-back; once a head has used them, it merges green anyway and the comment
    # says so. Runs of an earlier head never count for this one (#516): that head is not what merges.
    off = overlap_check_off()
    if off:
        path, note = "merged as is", f"Merged as is: the overlap check (#402) is off ({off})."
    else:
        hist = check_history(a.number)
        # A red batch is not this PR's verdict (#655): skip it, and judge the run before it, as today's per-PR path.
        mine = latest_check(hist, sha)
        run = merge_check_run(a.number, mine, base) if mine else None
        if mine and mine.get("batch") and run and run.get("status") == "completed" \
                and run.get("conclusion") not in PASSED and run.get("conclusion") != "cancelled":
            if not red_batch(a.number, sha, mine, run, hist):
                return
            mine = latest_check(hist, sha)
            run = merge_check_run(a.number, mine, base) if mine else None
        if mine and judge_check_run(a.number, sha, base, mine, run, hist) != "GREEN":
            return
        stopped = merge_batch(a.number, base, mine, run) if mine and mine.get("batch") else None
        if mine and mine.get("batch") and not stopped:
            return  # merged with its batch
        if stopped:  # the batch could not land in full up to this PR: judged afresh, like any other overlap
            hits, why = stopped
        else:
            # After a green run, only what landed on main since the main it ran on can still overlap.
            behind, hits = overlap_with_base(a.number, mine["base"] if mine else sha, base)
            since = f"the {base} that check ran on" if mine else "this PR's base"
            why = (f"{base} moved {behind} commit{'s' * (behind != 1)} since {since}, overlapping it in "
                   f"{', '.join(sorted(hits))}")
        used = used_checks(hist, sha)
        # #655: a batch run counts once per member. A head whose newest run is a red batch never merges on the budget,
        # though: that red may be its own, so it runs once more by itself first.
        last = next((k for k in reversed(hist["checks"]) if k["head"] == sha), None)
        red_last = bool(last and last.get("batch") and (last["head"], last["base"]) in hist["batch_red"])
        # A green batch that main outran (stopped) gets one run more than MAX_CHECKS (#655): the remaining members
        # are checked again together on the new main, not each merged unchecked on the budget.
        if hits and (used < MAX_CHECKS + bool(stopped) or red_last):
            dispatch_check(a.number, sha, base, why, alone=sha in hist["batch_red_heads"])
            return
        if hits:
            path = "check budget used, merged without another run"
            note = (f"check ran on {base} plus `{sha[:7]}` {used} time{'s' * (used != 1)} already (at most "
                    f"{MAX_CHECKS} per head), so merged without another run although {why}. Those commits were not "
                    "checked with it.")
        elif mine:
            path = f"checked on {base} plus this PR"
            note = (f"Checked on {base} plus this PR: check on `{mine['base'][:7]}` ({base}) merged with `{sha[:7]}` "
                    f"was green ({run.get('html_url')}), and nothing on {base} since overlaps it, so it merged.")
        else:
            path = "merged as is"
            note = (f"Merged as is: {base} had no commit since this PR's base in a package this PR touches or depends "
                    "on, so check was not re-run.")
    print(f"path: direct merge on {base} ({path})")
    try:
        gh("PUT", R(f"pulls/{a.number}/merge"), {"merge_method": "squash", "sha": sha})
    except RuntimeError as e:
        print(f"MERGE_REFUSED: {e}")
        return
    comment(a.number, f"<!-- merge-path -->\n{note}")
    t = ticket_of_pr(pr)
    if t:
        comment(t, f"PR #{a.number} merged.")
    print(f"MERGED #{a.number}")
    part_merged(pr)


CONFLICT = "The PR conflicts with main. Merge origin/main into the branch, keep both sides' intent, rerun the tests."
OVERLAP_SWITCH = "INSPA_MERGE_OVERLAP"  # env var, else repo variable: off / 0 / false / no turns the #402 check off
SWITCH_OFF = {"off", "0", "false", "no"}
MERGE_CHECK = "merge-check.yml"  # the one-job `check` of main plus a PR's head (#402)
CHECK_MARK = re.compile(r"<!-- merge-check head=(\w+) base=(\w+)(?: batch=([\w:,]+))? -->")
MAIN_RED_MARK = re.compile(r"<!-- merge-main-red head=(\w+) base=(\w+) -->")
BATCH_RED_MARK = re.compile(r"<!-- merge-batch-red head=(\w+) base=(\w+) -->")
# #1871: a run that never started because pr-merge folded its PRs into a newer batch (and cancelled it, or GitHub's
# concurrency replaced it). It checked nothing, so it never uses up the head's MAX_CHECKS.
DROPPED_MARK = re.compile(r"<!-- merge-check-dropped head=(\w+) base=(\w+) -->")
NOT_STARTED = {"queued", "pending", "waiting", "requested"}  # a run's REST status before a runner took it
CHECK_BASE = re.compile(r"^merge-check #\d+ \w+ onto (\w+)")  # the main sha in a merge-check run-name
CONFLICT_LINE = re.compile(r"#(\d+) conflicts with main at ")
MAX_BATCH = 4  # PRs in one batch run (#655): more members, more PRs a red run sends back to the per-PR path
LOST_MINUTES = 20  # a dispatched merge-check that has no run after this long is dispatched again


def overlap_check_off() -> str | None:
    """Why pr-merge's overlap check (#402) is off, or None when it is on. The env var wins; else the repo variable,
    which the founder can set without a PR (Settings > Secrets and variables > Actions > Variables). A variable this
    token cannot read counts as unset, so the check stays on."""
    env = os.environ.get(OVERLAP_SWITCH, "").strip()
    if env:
        return f"{OVERLAP_SWITCH}={env}" if env.lower() in SWITCH_OFF else None
    try:
        var = gh("GET", R(f"actions/variables/{OVERLAP_SWITCH}"), ok404=True) or {}
    except RuntimeError:
        return None
    v = str(var.get("value", "")).strip()
    return f"repo variable {OVERLAP_SWITCH}={v}" if v.lower() in SWITCH_OFF else None


def check_history(n: int) -> dict:
    """The merge-check runs pr-merge dispatched for PR n since its last send-back ({head, base, at}, oldest first: the
    PR's head, the main sha it was merged onto, when), and the (head, base) pairs whose red was main's own failure
    (those do not use up the PR's runs)."""
    def fresh():
        return {"checks": [], "main_red": set(), "batch_red": set(), "batch_red_heads": set(), "dropped": []}
    out = fresh()
    for c in comments(n) or []:
        body = c.get("body") or ""
        if "<!-- sent-back -->" in body:
            out = fresh()
        out["checks"] += [{"head": h, "base": b, "at": c.get("created_at"), "batch": parse_batch(m)}
                          for h, b, m in CHECK_MARK.findall(body)]
        out["main_red"] |= set(MAIN_RED_MARK.findall(body))
        out["batch_red"] |= set(BATCH_RED_MARK.findall(body))
        out["dropped"] += DROPPED_MARK.findall(body)
    out["batch_red_heads"] = {h for h, _ in out["batch_red"]}
    return out


def used_checks(hist: dict, head: str) -> int:
    """How many of its MAX_CHECKS head has used: its markers, less the ones whose red was main's own, less one per
    run that never started because a newer batch replaced it (#1871: a dropped marker names that run's (head, base),
    which can be the same main as the batch that replaced it, so it takes off one marker, not every one)."""
    marks = [(k["head"], k["base"]) for k in hist["checks"] if k["head"] == head]
    marks = [m for m in marks if m not in hist["main_red"]]
    for d in hist["dropped"]:
        if d in marks:
            marks.remove(d)
    return len(marks)


def parse_batch(text: str) -> list[tuple[int, str]] | None:
    """A batch marker's members, [(pr, head), ...] in merge order (#655), or None for a run of one PR."""
    pairs = [x.split(":", 1) for x in (text or "").split(",") if ":" in x]
    return [(int(n), h) for n, h in pairs if n.isdigit()] or None


def latest_check(hist: dict, sha: str) -> dict | None:
    """The newest merge-check pr-merge dispatched for head `sha`, leaving out batches that went red (#655): a red
    batch is not this PR's verdict, so the PR goes back to the run it had before, on today's per-PR path."""
    return next((k for k in reversed(hist["checks"])
                 if k["head"] == sha and not (k.get("batch") and (k["head"], k["base"]) in hist["batch_red"])), None)


def check_title(n: int, head: str, base: str, batch: list[tuple[int, str]] | None = None) -> str:
    """merge-check.yml's run-name for these inputs, which is how pr-merge finds the run it dispatched. A batch's
    run-name is its first member's, plus every member's number (#655)."""
    return f"merge-check #{n} {head} onto {base}" + (f" batch {','.join(str(m) for m, _ in batch)}" if batch else "")


def git_here(*args: str, timeout: int = 60) -> subprocess.CompletedProcess:
    """git in this checkout (the one board.py runs from), with an identity for commit-tree."""
    env = {**os.environ, "GIT_AUTHOR_NAME": "board", "GIT_AUTHOR_EMAIL": "board@localhost",
           "GIT_COMMITTER_NAME": "board", "GIT_COMMITTER_EMAIL": "board@localhost", "GIT_TERMINAL_PROMPT": "0"}
    return subprocess.run(["git", "-C", str(ROOT), *args], capture_output=True, text=True, timeout=timeout, env=env)


def merge_conflicts(base: str, tip: str, heads: list[tuple[int, str]]) -> tuple[set[int], set[int]] | None:
    """Which of `heads` ([(pr, head)], in merge order) conflict, found with `git merge-tree` in this checkout (#2010):
    a git fetch, no runner and no REST call. (with `base` at `tip` alone, with `tip` plus the clean members before it
    in the order merge-check.yml merges a batch). None when it can't tell (origin is not this repo, a fetch or merge
    failed, an object is missing): then the caller dispatches as before. A clean merge says nothing about the tests."""
    try:
        url = git_here("config", "--get", "remote.origin.url").stdout.strip()
        m = re.search(r"[:/]([\w.-]+)/([\w.-]+?)(?:\.git)?/?$", url)
        if not m or f"{m.group(1)}/{m.group(2)}".lower() != repo().lower():
            return None
        refs = [f"+refs/heads/{base}:refs/remotes/origin/{base}"] + [f"refs/pull/{n}/head" for n, _ in heads]
        if git_here("fetch", "--quiet", "--no-tags", "origin", *refs).returncode:
            return None
        alone, chain, top = set(), set(), tip
        for sha in [tip] + [h for _, h in heads]:
            if git_here("cat-file", "-e", f"{sha}^{{commit}}").returncode:
                return None
        for n, h in heads:
            r = git_here("merge-tree", "--write-tree", "--no-messages", tip, h)
            if r.returncode == 1:
                alone.add(n)
                continue
            if r.returncode == 0 and top != tip:
                r = git_here("merge-tree", "--write-tree", "--no-messages", top, h)
                if r.returncode == 1:
                    chain.add(n)
                    continue
            if r.returncode:
                return None
            c = git_here("commit-tree", r.stdout.split()[0], "-p", top, "-p", h, "-m", f"merge #{n}")
            if c.returncode:
                return None
            top = c.stdout.strip()
        return alone, chain
    except (OSError, subprocess.SubprocessError, IndexError):
        return None


def dispatch_check(n: int, sha: str, base: str, why: str, alone: bool = False) -> None:
    """Start merge-check.yml on `base`'s tip merged with the PR's head `sha`, and return (#402): one job, no push to the
    PR. A later pr-merge judges that run. A dispatch that fails (no permission, no such workflow on `base`) prints
    DISPATCH_FAILED and stops: no send-back, no marker.

    #655: when other green PRs are waiting on a check too (batch_mates), it is one run for all of them: `base`'s tip
    plus every member's head, merged in PR order. Each member gets the batch's marker, so its own pr-merge joins that
    run instead of dispatching one of its own. `alone` (a head whose batch went red) runs by itself."""
    print(f"path: {why}; running check on {base} plus this PR")
    lock, folded, cancel = None, {}, []
    try:
        tip = gh("GET", R(f"commits/{base}"))["sha"]
        mates = [] if alone else batch_mates(n, base, tip)
        if not alone:
            # #655: only one pr-merge chooses and dispatches at a time, so two never share a mate. A dispatch with no
            # mates holds the lock too: otherwise a batch holder could take this PR as a mate in the second before its
            # own run shows up, and it would be in two runs. `alone` (a red batch's head) is never a mate: no lock.
            lock = take_dispatch_lock(base)
            if lock is None:
                if mates:
                    print(f"#{n} runs alone: no batch without the lock")
                mates = []
            else:
                # #1871: one merge-check runs and one waits (merge-check.yml's concurrency). The PRs of every run that
                # no runner has taken yet join this batch on today's main, and those runs are cancelled: a stale batch
                # never takes a runner, and no PR is in two runs.
                waiting = waiting_runs(base)
                stale = frozenset(r["id"] for r in waiting if check_base(r) != tip)
                if taken(n, sha, base, tip, stale):
                    release_dispatch_lock(lock)
                    print(f"PENDING: #{n} is in a merge-check another pr-merge dispatched on {base} {tip[:7]} "
                          "meanwhile; run pr-merge again once it is done")
                    return
                folded, cancel, full = fold_waiting(n, base, tip, waiting)
                if full:
                    release_dispatch_lock(lock)
                    print(f"PENDING: a full batch ({MAX_BATCH} PRs) waits for a runner on {base} {tip[:7]}; #{n} "
                          "joins the next one: run pr-merge again once that one has started")
                    return
                mates = [(m, h) for m, (h, _) in folded.items()] \
                    + [m for m in still_free(mates, base, tip) if m[0] not in folded]
                mates = mates[:MAX_BATCH - 1]
        # #2010: a conflict is found here, by a local `git merge-tree` (git fetch, no runner, no REST call), not by a
        # run: 10 of 14 merge-check reds in a 6 h window were conflicts. A clean merge proves nothing about the tests,
        # so it never turns a dispatch into a merge; it only keeps a conflicting PR out of the run.
        bad = merge_conflicts(base, tip, sorted([(n, sha)] + mates))
        if bad and n in bad[0]:
            for r in cancel:  # n's own waiting run (on an old main) would go red on the same conflict: give it back
                if run_members(r) == [n]:
                    try:
                        gh("POST", R(f"actions/runs/{r['id']}/cancel"))
                        print(f"CANCELLED_CONFLICT: merge-check run {r['id']} ({r.get('display_title')})")
                    except RuntimeError as e:
                        print(f"CANCEL_FAILED: merge-check run {r['id']}: {str(e)[:200]}")
            release_dispatch_lock(lock)
            lock = None
            reject(n, CONFLICT)
            print(f"CONFLICT: #{n}'s head {sha[:7]} conflicts with {base} {tip[:7]} (a local merge test, no "
                  f"{MERGE_CHECK} run); sent back")
            return
        if bad and (bad[0] | bad[1]):
            drop = bad[0] | bad[1]
            if n in drop:  # n conflicts only with a mate merged before it: n runs alone, the mates wait for theirs
                drop = {m for m, _ in mates}
            print(f"CONFLICT_SKIPPED: {', '.join(f'#{m}' for m in sorted(drop))} left out of this batch: a local "
                  f"merge test conflicts on {base} {tip[:7]}{' plus the batch' if bad[1] else ''}; their own "
                  "pr-merge judges them")
            mates = [m for m in mates if m[0] not in drop]
        for r in cancel:  # before the dispatch: once it lands, GitHub may have replaced a pending one itself
            try:  # 202, and the run still lists as queued for a while; one that started meanwhile: 409
                gh("POST", R(f"actions/runs/{r['id']}/cancel"))
                kind = "STALE" if check_base(r) != tip else "FOLDED"
                print(f"CANCELLED_{kind}: merge-check run {r['id']} on {base} {(check_base(r) or '')[:7]} "
                      f"({r.get('display_title')})")
            except RuntimeError as e:
                print(f"CANCEL_FAILED: merge-check run {r['id']}: {str(e)[:200]}")
        batch = sorted([(n, sha)] + mates) if mates else None
        inputs = {"pr": str(n), "head": sha, "base": tip}
        if batch:
            inputs = {"pr": str(batch[0][0]), "head": batch[0][1], "base": tip,
                      "batch": " ".join(f"{m}:{h}" for m, h in batch), "batch_prs": ",".join(str(m) for m, _ in batch)}
        gh("POST", R(f"actions/workflows/{MERGE_CHECK}/dispatches"), {"ref": base, "inputs": inputs})
    except (RuntimeError, KeyError, TypeError) as e:
        release_dispatch_lock(lock)
        print(f"DISPATCH_FAILED: #{n} was not checked or sent back: {str(e)[:300]}")
        return
    in_batch = {m for m, _ in batch or [(n, sha)]}
    dropped = {m: old for m, (_, old) in folded.items() if m in in_batch}
    own = next((check_base(r) for r in cancel if n in run_members(r)), None)
    if own:  # this PR's own waiting run, cancelled: it checked nothing either
        dropped[n] = own
    try:
        post_check_markers(n, sha, base, tip, why, batch, dropped)
    finally:
        release_dispatch_lock(lock)  # after the markers: the next holder's still_free reads them


def post_check_markers(n: int, sha: str, base: str, tip: str, why: str, batch: list[tuple[int, str]] | None,
                       dropped: dict[int, str] | None = None) -> None:
    """`dropped` (#1871): member -> the main sha of the waiting run it was folded out of, which never ran."""
    dropped = dropped or {}
    if not batch:
        drop = f"<!-- merge-check-dropped head={sha} base={dropped[n]} -->\n" if n in dropped else ""
        comment(n, f"{drop}<!-- merge-check head={sha} base={tip} -->\nRunning check on {base} plus this PR because "
                   f"{why}: "
                   f"{MERGE_CHECK} merges `{sha[:7]}` onto {base} `{tip[:7]}` and runs ci.yml's `check` steps, one job "
                   f"and no push to this branch. A later pr-merge merges `{sha[:7]}` when that run is green and nothing "
                   f"overlapping has landed on {base} since (#402).")
        print(f"PENDING: check runs on {base} {tip[:7]} plus {sha[:7]} ({MERGE_CHECK}); run pr-merge again once it is "
              "done")
        return
    mark = ",".join(f"{m}:{h}" for m, h in batch)
    names = ", ".join(f"#{m}" for m, _ in batch)
    for m, h in batch:
        others = ", ".join(f"#{o}" for o, _ in batch if o != m)
        because = why if m == n else f"it waits on a check too, and #{n} needed one ({why})"
        if m in dropped:
            because = (f"its waiting run on {base} `{dropped[m][:7]}` never started and this batch on {base} "
                       f"`{tip[:7]}` replaces it (#1871)")
        drop = f"<!-- merge-check-dropped head={h} base={dropped[m]} -->\n" if m in dropped else ""
        comment(m, f"{drop}<!-- merge-check head={h} base={tip} batch={mark} -->\nRunning check on {base} plus this "
                   "PR in a "
                   f"batch with {others} because {because}: {MERGE_CHECK} merges {names} onto {base} `{tip[:7]}` in "
                   f"that order and runs ci.yml's `check` steps once (#655). When it is green, pr-merge merges them all "
                   f"in order, each pinned to its head; when it is red, each goes back to its own check.")
    print(f"PENDING: check runs on {base} {tip[:7]} plus {names} in one batch ({MERGE_CHECK}); run pr-merge again "
          "once it is done")


CHECK_TITLE = re.compile(r"^merge-check #(\d+) \w+ onto \w+(?: batch ([\d,]+))?$")


def check_base(run: dict) -> str | None:
    """The main sha a merge-check run was dispatched onto, from its run-name (#1871)."""
    m = CHECK_BASE.match(run.get("display_title") or "")
    return m.group(1) if m else None


def run_members(run: dict) -> list[int]:
    """The PR numbers a merge-check run checks, from its run-name: the batch's, or its one PR's."""
    m = CHECK_TITLE.match(run.get("display_title") or "")
    if not m:
        return []
    return [int(x) for x in m.group(2).split(",") if x] if m.group(2) else [int(m.group(1))]


def waiting_runs(base: str) -> list[dict]:
    """The merge-check runs dispatched on `base` that no runner has taken yet (#1871), oldest first."""
    try:
        runs = gh("GET", R(f"actions/workflows/{MERGE_CHECK}/runs?event=workflow_dispatch&per_page=100")) or {}
    except RuntimeError:
        return []
    out = [r for r in runs.get("workflow_runs") or [] if r.get("head_branch") == base
           and r.get("status") in NOT_STARTED and run_members(r)]
    return sorted(out, key=lambda r: (r.get("created_at") or "", r.get("id") or 0))


def fold_waiting(n: int, base: str, tip: str,
                 waiting: list[dict]) -> tuple[dict[int, tuple[str, str]], list[dict], bool]:
    """What this dispatch takes over from the waiting runs (#1871): ({pr: (head, the main its waiting run was on)},
    the runs to cancel, full).
    A member joins when its run is still its current check: open, same head, and its latest marker names that run
    (a member whose head moved has no check to carry over). At most MAX_BATCH - 1 join, oldest run first. Every
    waiting run is cancelled: one on an old main is stale, and one on `tip` is checked again, by this batch, with
    every member still current (GitHub's concurrency replaces only the run waiting behind the group's holder, never
    the holder itself, even before a runner takes it, so a folded holder left alone would check its PRs twice).
    `full` when a run on `tip` has a current member that does not fit beside this PR: the caller waits instead of
    dropping it."""
    try:
        open_prs = {p["number"]: p for p in prs()}
    except RuntimeError:
        return {}, [], False
    folded: dict[int, tuple[str, str]] = {}
    for r in waiting:
        for m in run_members(r):
            if m == n or m in folded or m not in open_prs or "changes-requested" in labels_of(open_prs[m]):
                continue
            head = (open_prs[m].get("head") or {}).get("sha")
            try:
                k = latest_check(check_history(m), head) if head else None
            except RuntimeError:
                continue
            if not k:
                continue
            b = k.get("batch")
            want = check_title(b[0][0], b[0][1], k["base"], b) if b else check_title(m, k["head"], k["base"])
            if want == r.get("display_title"):
                folded[m] = (head, k["base"])
    room = dict(list(folded.items())[:MAX_BATCH - 1])
    full = any(check_base(r) == tip and any(m != n and m in folded and m not in room for m in run_members(r))
               for r in waiting)
    return room, list(waiting), full


def in_flight(runs: dict, base: str, skip: frozenset = frozenset()) -> set[int]:
    """The PRs named in a merge-check run on `base` that has not finished (#655): a PR in one is not a batch mate, so
    parallel pr-merge calls do not each put it in a batch of their own. Runs whose ids are in `skip` (waiting runs on an
    old main that this dispatch cancels, #1871) do not count."""
    out = set()
    for r in runs.get("workflow_runs") or []:
        m = CHECK_TITLE.match(r.get("display_title") or "")
        if m and r.get("head_branch") == base and r.get("status") != "completed" and r.get("id") not in skip:
            out |= {int(m.group(1))} | {int(x) for x in (m.group(2) or "").split(",") if x}
    return out


def still_free(mates: list[tuple[int, str]], base: str, tip: str) -> list[tuple[int, str]]:
    """The mates that no other pr-merge took while batch_mates looked (#655), read again just before the dispatch:
    batch_mates reads many PRs, and a parallel pr-merge may have dispatched a run naming one of them meanwhile."""
    if not mates:
        return []
    try:
        busy = in_flight(gh("GET", R(f"actions/workflows/{MERGE_CHECK}/runs?event=workflow_dispatch&per_page=100"))
                         or {}, base)
    except RuntimeError:
        return []
    out = []
    for m, head in mates:
        if m in busy:
            continue
        try:
            k = latest_check(check_history(m), head)
        except RuntimeError:
            continue
        if not k or k["base"] != tip:  # #1642: a mate with no check yet is free until a marker names it
            out.append((m, head))
    return out


DISPATCH_LOCK = re.compile(r"<!-- dispatch-lock base=(\S+) agent=(\S+) -->")
DISPATCH_LOCK_TTL = 120  # seconds: a lock comment older than this is a pr-merge that died holding it
DISPATCH_LOCK_WAIT = 90  # seconds a pr-merge waits for the lock before it dispatches its PR alone
DISPATCH_LOCK_POLL = 3


def take_dispatch_lock(base: str) -> tuple[int, int] | None:
    """The batch-dispatch mutex (#655): (status issue, lock comment id) once this pr-merge holds it, else None.
    Post-then-check: post a lock comment on the status issue, then hold the lock when no live lock comment for `base`
    is older than ours (lowest comment id wins; GitHub numbers comments in order, so two posts in the same second
    still order). Ages are on GitHub's clock (our own comment's created_at plus the time waited), not this machine's.
    A lock older than DISPATCH_LOCK_TTL belongs to a pr-merge that died, and is ignored. Waits up to
    DISPATCH_LOCK_WAIT; on time out, or when nothing can be read or posted, it takes back its own comment and returns
    None, and the caller dispatches its PR alone (no mates), which can never put a mate in two runs."""
    try:
        s = status_issue()
        if not s:
            print("DISPATCH_LOCK_UNAVAILABLE: no open issue labelled company-status to hold the batch lock")
            return None
        mine = gh("POST", R(f"issues/{s['number']}/comments"),
                  {"body": f"<!-- dispatch-lock base={base} agent={agent_id()} -->\npr-merge is choosing a merge-check "
                           "batch (#655). It deletes this comment when it has dispatched."}) or {}
        at = parse_time(mine["created_at"])
    except (RuntimeError, KeyError, TypeError, ValueError) as e:
        print(f"DISPATCH_LOCK_UNAVAILABLE: the batch lock comment could not be posted ({str(e)[:200]})")
        return None
    lock = (s["number"], mine["id"])
    started = time.monotonic()
    for _ in range(DISPATCH_LOCK_WAIT // DISPATCH_LOCK_POLL + 1):
        try:
            cs = comments(s["number"], since=now() - dt.timedelta(seconds=DISPATCH_LOCK_TTL + 600))
        except RuntimeError:
            cs = None
        if cs is not None:
            gh_now = at + dt.timedelta(seconds=time.monotonic() - started)
            older = [c for c in cs if c.get("id", 0) < mine["id"]
                     and (m := DISPATCH_LOCK.search(c.get("body") or "")) and m.group(1) == base
                     and (gh_now - parse_time(c["created_at"])).total_seconds() < DISPATCH_LOCK_TTL]
            if not older:
                return lock
        time.sleep(DISPATCH_LOCK_POLL)
    release_dispatch_lock(lock)
    print(f"DISPATCH_LOCK_BUSY: another pr-merge held the batch lock on {base} for {DISPATCH_LOCK_WAIT} s")
    return None


def release_dispatch_lock(lock: tuple[int, int] | None) -> None:
    """Delete our lock comment. One that cannot be deleted expires after DISPATCH_LOCK_TTL."""
    if not lock:
        return
    try:
        gh("DELETE", R(f"issues/comments/{lock[1]}"), ok404=True)
    except RuntimeError:
        print(f"DISPATCH_LOCK_LEFT: lock comment {lock[1]} could not be deleted; it expires in {DISPATCH_LOCK_TTL} s")


def taken(n: int, sha: str, base: str, tip: str, skip: frozenset = frozenset()) -> bool:
    """PR n is already in a merge-check on `tip` that another pr-merge dispatched (#655): it is named in a run that
    has not finished, or its head has a marker on `tip` (a batch's, or its own run's from a parallel pr-merge of the
    same PR) whose run has not shown up yet (young, not lost)."""
    try:
        runs = gh("GET", R(f"actions/workflows/{MERGE_CHECK}/runs?event=workflow_dispatch&per_page=100")) or {}
        if n in in_flight(runs, base, skip):
            return True
        k = latest_check(check_history(n), sha)
    except RuntimeError:
        return False
    if not k or k["base"] != tip:
        return False
    try:
        age = (now() - parse_time(k["at"])).total_seconds() / 60
    except (KeyError, TypeError, ValueError):
        age = 0
    b = k.get("batch")
    want = check_title(b[0][0], b[0][1], k["base"], b) if b else check_title(n, k["head"], k["base"])
    shown = any(r.get("display_title") == want and r.get("head_branch") == base for r in runs.get("workflow_runs") or [])
    return not shown and age < LOST_MINUTES


def batch_mates(n: int, base: str, tip: str) -> list[tuple[int, str]]:
    """The other open PRs that wait on a check now (#655), [(pr, head)], at most MAX_BATCH - 1, lowest numbers first:
    green on their own CI, no red batch for that head, and either (#1642) no merge-check for that head yet while
    `base` moved since its base in a package it touches or depends on (its first pr-merge would dispatch a run of its
    own), or its head's latest merge-check green but on an older main than `tip`, something overlapping has landed
    since, and budget left. Those would each dispatch a run of their own on their next pr-merge; one batch run covers
    them all. Anything unreadable leaves that PR out."""
    out = []
    try:
        open_prs = sorted(prs(), key=lambda p: p["number"])
        runs = (gh("GET", R(f"actions/workflows/{MERGE_CHECK}/runs?event=workflow_dispatch&per_page=100")) or {})
    except RuntimeError:
        return []
    busy = in_flight(runs, base)
    for p in open_prs:
        if len(out) >= MAX_BATCH - 1:
            break
        m, head = p["number"], (p.get("head") or {}).get("sha")
        if m == n or m in busy or not head or p.get("draft") or (p.get("base") or {}).get("ref") != base \
                or "changes-requested" in labels_of(p) \
                or ((p.get("head") or {}).get("repo") or {}).get("full_name", repo()) != repo():
            continue
        try:
            hist = check_history(m)
            k = latest_check(hist, head)
            if head in hist["batch_red_heads"]:
                continue
            if not k:
                # #1642: no check of its own yet. It is a mate when it is green and its first pr-merge would dispatch
                # a run (main moved since its base where it overlaps): the batch is that first run, so the one-run
                # budget (MAX_CHECKS) is not raised. Only a red batch hides a run from latest_check: left out above.
                if verdict(checks_of(head))[0] != "GREEN" or not overlap_with_base(m, head, base)[1] \
                        or gh("GET", R(f"pulls/{m}")).get("mergeable") is False:  # its own pr-merge sends it back
                    continue
                out.append((m, head))
                continue
            if k["base"] == tip:
                continue
            if used_checks(hist, head) >= MAX_CHECKS + bool(k.get("batch")):  # a green batch main outran: one run more (#655)
                continue
            want = check_title(m, k["head"], k["base"], k.get("batch")) if not k.get("batch") else \
                check_title(k["batch"][0][0], k["batch"][0][1], k["base"], k["batch"])
            run = next((r for r in runs.get("workflow_runs") or []
                        if r.get("display_title") == want and r.get("head_branch") == base), None)
            if not run or run.get("status") != "completed" or run.get("conclusion") not in PASSED:
                continue
            note_flake(m, run)  # #675: a green rerun joining a batch before its own pr-merge judged it is still noted
            if verdict(checks_of(head))[0] != "GREEN":
                continue
            # A batch's own members' merges were checked with it: only other commits can overlap it.
            # A batch member: what its own pr-merge's merge_batch would find, so one that will land there is left
            # out, and one that will not (it overlaps new commits, or an earlier member that can't land) joins.
            hits = (batch_plan(k, base, m) or (set(), ""))[0] if k.get("batch") \
                else overlap_with_base(m, k["base"], base)[1]
            if not hits:
                continue  # its own pr-merge merges it as is: no run needed
        except RuntimeError:
            continue
        out.append((m, head))
    return out


def merge_check_run(n: int, k: dict, base: str = "main") -> dict | None:
    """The newest merge-check run for PR n's head and main sha in `k`, found by its run-name on `base` (the branch
    pr-merge dispatched it on; a run of the same name dispatched on another branch is not it, #516), or None."""
    b = k.get("batch")
    want = check_title(b[0][0], b[0][1], k["base"], b) if b else check_title(n, k["head"], k["base"])
    try:
        runs = gh("GET", R(f"actions/workflows/{MERGE_CHECK}/runs?event=workflow_dispatch&per_page=100")) or {}
    except RuntimeError:
        return None
    return next((r for r in runs.get("workflow_runs") or []
                 if r.get("display_title") == want and r.get("head_branch") == base), None)


def judge_check_run(n: int, sha: str, base: str, k: dict, run: dict | None, hist: dict) -> str:
    """GREEN when the merge-check run of `k` passed. Otherwise it says what happens next (PENDING, dispatched again,
    held for a red main, sent back) and returns another word. Never waits for the run."""
    label = f"check on {base} {k['base'][:7]} plus {sha[:7]}"
    if run is None:
        try:
            age = (now() - parse_time(k["at"])).total_seconds() / 60 if k.get("at") else 0
        except (TypeError, ValueError):
            age = 0
        if age > LOST_MINUTES:
            dispatch_check(n, sha, base, f"the {MERGE_CHECK} run dispatched {int(age)} minutes ago never showed up")
            return "LOST"
        print(f"PENDING: {label} has not started yet; run pr-merge again once it is done")
        return "PENDING"
    if run.get("status") in NOT_STARTED:
        # #1871: a run still waiting for a runner on a main that has moved since checks a main nobody will merge onto.
        # Replace it with one on today's main (dispatch_check cancels it and folds its other PRs in).
        try:
            tip = gh("GET", R(f"commits/{base}"))["sha"]
        except (RuntimeError, KeyError, TypeError):
            tip = k["base"]
        if tip != k["base"] and queued_stale(n, k, base):
            dispatch_check(n, sha, base, f"{label} was still waiting for a runner and {base} has moved to {tip[:7]}")
            return "STALE"
    if run.get("status") != "completed":
        print(f"PENDING: {label} is {run.get('status')} ({run.get('html_url')}); run pr-merge again once it is done")
        return "PENDING"
    if run.get("conclusion") in PASSED:
        note_flake(n, run)
        return "GREEN"
    if run.get("conclusion") == "cancelled":  # a person, or a runner gone: it says nothing about the PR
        dispatch_check(n, sha, base, f"{label} was cancelled ({run.get('html_url')})")
        return "CANCELLED"
    if red_after_check(n, sha, base, k, run, hist):
        dispatch_check(n, sha, base, f"{base} was red when {label} failed, and is not any more")
    return "FAILED"


def queued_stale(n: int, k: dict, base: str) -> bool:
    """A waiting run of `k` on a main that has moved is stale only when what landed since overlaps one of its PRs
    (#2010): otherwise its green still merges them (pr-merge compares from the main it ran on), so replacing it would
    cost a cancelled run and a new one for nothing. Unreadable counts as stale, as before."""
    try:
        return any(overlap_with_base(m, k["base"], base)[1] for m, _ in (k.get("batch") or [(n, k["head"])]))
    except (RuntimeError, KeyError, TypeError):
        return True


def base_red(base: str) -> str | None:
    """Which run says `base` itself is red, or None. Pushes to main run only main-e2e (ci.yml runs on PRs), and a
    newer push cancels the older run, so this is main-e2e's latest run that finished without being cancelled: main's
    head is nearly always still running. Unreadable counts as not red."""
    try:
        runs = gh("GET", R(f"actions/workflows/main-e2e.yml/runs?branch={base}&status=completed&per_page=20")) or {}
    except RuntimeError:
        return None
    for r in runs.get("workflow_runs") or []:
        if r.get("conclusion") in ("cancelled", "skipped"):
            continue
        if r.get("conclusion") in PASSED:
            return None
        return f"main-e2e on `{(r.get('head_sha') or '')[:7]}` ({r.get('conclusion')}, {r.get('html_url')})"
    return None


def red_after_check(n: int, sha: str, base: str, k: dict, run: dict, hist: dict) -> bool:
    """The merge-check run of `k` failed. Send the PR back with the failing job and its log tail, unless `base` itself
    is red (base_red): then the red may be main's, so say so (once) and keep it. True when main was red for this run
    earlier and is not now: the caller then runs check again on the new main (not counted against MAX_CHECKS), so a PR
    whose own change is what fails is sent back after that run."""
    pair = (k["head"], k["base"])
    why = base_red(base)
    if why:
        print(f"MAIN_RED: {base} is red ({why}), so #{n} ({MERGE_CHECK} {run.get('conclusion')}) is not sent back; "
              "run pr-merge again once main is green")
        if pair not in hist["main_red"]:
            comment(n, f"<!-- merge-main-red head={k['head']} base={k['base']} -->\ncheck on {base} `{k['base'][:7]}` "
                       f"plus `{sha[:7]}` failed ({run.get('html_url')}), but {base} is red too ({why}), so this PR "
                       f"is not sent back. Once {base} is green, pr-merge runs check again.")
        return False
    if pair in hist["main_red"]:
        return True
    logs = run_failed_logs(run, 40)[-20000:]  # a comment holds 65536 characters
    first = rerun_once(n, sha, base, k, run, logs)
    if first is None:
        return False
    reject(n, f"check on {base} plus this PR failed: {MERGE_CHECK} merged `{sha[:7]}` onto {base} "
              f"`{k['base'][:7]}` and ran check ({run.get('conclusion')}; {first}). The PR is green on its own and "
              f"breaks together with {base}: merge origin/main into the branch, fix what {base} plus this PR breaks, push."
              f"\n\n```\n{logs or 'no failed job log found'}\n```")
    print(f"SENT_BACK: check on {base} plus this PR failed ({run.get('conclusion')})")
    return False


def red_batch(n: int, sha: str, k: dict, run: dict, hist: dict) -> bool:
    """The batch run of `k` went red (#655). If its log shows this PR's own failure (the batch's merge of this PR's
    head conflicted), send this PR back and return False. Otherwise the red is not shown to be this PR's: mark the
    batch red for this head (the head then runs alone; the batch run still counted against MAX_CHECKS) and return
    True, so pr-merge carries on with the run before it, on the per-PR path."""
    logs = run_failed_logs(run, 40)
    shown = {int(m) for m in CONFLICT_LINE.findall(logs)}
    others = ", ".join(f"#{m}" for m, _ in k["batch"] if m != n)
    if n in shown:
        reject(n, f"check on main plus a batch ({others} and this PR) found that this PR conflicts with main "
                  f"`{k['base'][:7]}` plus the batch's PRs before it ({run.get('html_url')}): merge origin/main into "
                  f"the branch, keep both sides' intent, rerun the tests.\n\n```\n{logs[-4000:]}\n```")
        print(f"SENT_BACK: #{n} conflicts in the batch with {others}")
        return False
    culprit = f"#{min(shown)} conflicted" if shown else "the log does not show which PR broke it"
    comment(n, f"<!-- merge-batch-red head={sha} base={k['base']} -->\nThe batch run with {others} was red "
               f"({run.get('conclusion')}, {run.get('html_url')}) and {culprit}, so this PR is not sent back: it goes "
               f"back to its own check (#655). That batch run still counts against its check budget ({MAX_CHECKS} per "
               "head).")
    hist["batch_red"].add((sha, k["base"]))
    hist["batch_red_heads"].add(sha)
    print(f"BATCH_RED: the batch with {others} was red ({culprit}); #{n} goes back to its own check")
    return True


def merged_shas(batch: list[tuple[int, str]]) -> dict[int, str]:
    """{pr: its merge commit on main} for the batch members that merged with the head the batch checked. One that
    merged with another head (pushed and checked again on its own) was not checked with the batch: its merge is
    judged like any other commit, and it counts as a member that did not land."""
    out = {}
    for m, head in batch:
        p = gh("GET", R(f"pulls/{m}"))
        if (p.get("merged_at") or p.get("merged")) and (p.get("head") or {}).get("sha", head) == head:
            out[m] = p.get("merge_commit_sha") or ""
    return out


BATCH_COMMIT_CAP = 20  # other commits on main since a green batch looked at one by one; more counts as overlap


def batch_overlap(m: int, k: dict, base: str, mates: dict[int, str]) -> tuple[int, set[str]]:
    """(commits on `base` since the main a green batch ran on, other than batch-mates' merges, where those overlap
    PR m) (#655). The batch-mates' merge commits were checked with m, so they never overlap it; anything else that
    landed meanwhile is judged by the normal rule, from its own files."""
    cmp = gh("GET", R(f"compare/{k['base']}...{base}")) or {}
    shas = {s for s in mates.values() if s}
    other = [c.get("sha") for c in cmp.get("commits") or [] if c.get("sha") not in shas]
    if not other:
        return 0, set()
    if len(other) > BATCH_COMMIT_CAP or len(cmp.get("commits") or []) < cmp.get("ahead_by", 0):
        return len(other), {f"{len(other)}+ commits (too many to look at one by one)"}
    files = [f for c in other for f in (gh("GET", R(f"commits/{c}")) or {}).get("files") or []]
    if len(files) >= COMPARE_FILE_CAP:
        return len(other), {f"{len(files)}+ files (the commit list may be cut)"}
    return len(other), overlap(pr_paths(m), changed_paths(files), workspace_graph())


def batch_block(m: int, head: str, k: dict, base: str, done: dict[int, str],
                stopped: dict[int, tuple[set[str], str]]) -> tuple[set[str], str] | None:
    """Why batch member m can't land as the green batch `k` checked it (#655), as (where, why), or None when it can:
    it is open on `head` with green CI, overlaps no earlier member that did not land (`stopped`: the batch checked m
    on top of those, so without them m was checked only if they meet nowhere), and nothing else that landed on `base`
    since the batch's main overlaps it."""
    pr = gh("GET", R(f"pulls/{m}"))
    if "changes-requested" in labels_of(pr):  # #1777: sent back since the batch ran
        return {f"#{m}"}, f"#{m}, checked in a batch, has been sent back (changes-requested) since"
    if pr.get("state") != "open" or pr["head"]["sha"] != head or verdict(checks_of(head))[0] != "GREEN":
        return {f"#{m}"}, f"#{m}, checked in a batch, is not open on `{head[:7]}` with green CI any more"
    if stopped:
        mine, graph = pr_paths(m), workspace_graph()
        for s, _ in sorted(stopped.items()):
            hits = overlap(mine, pr_paths(s), graph)
            if hits:
                return hits, (f"#{s}, checked before it in its batch, did not land, and overlaps it in "
                              f"{', '.join(sorted(hits))}")
    behind, hits = batch_overlap(m, k, base, done)
    if hits:
        return hits, (f"{base} moved {behind} commit{'s' * (behind != 1)} besides its batch since the {base} its "
                      f"batch ran on, overlapping it in {', '.join(sorted(hits))}")
    return None


def batch_plan(k: dict, base: str, upto: int) -> tuple[set[str], str] | None:
    """What merge_batch would decide for member `upto` now, without merging anything (#655): batch_mates uses it so a
    member that its own pr-merge will land from the batch is not put in a new run, and one it won't land is."""
    done = merged_shas(k["batch"])
    stopped: dict[int, tuple[set[str], str]] = {}
    for m, head in k["batch"]:
        if m in done:
            if m == upto:
                return None
            continue
        block = batch_block(m, head, k, base, done, stopped)
        if m == upto:
            return block
        if block:
            stopped[m] = block
    return None


def merge_batch(n: int, base: str, k: dict, run: dict) -> tuple[set[str], str] | None:
    """A green batch (#655): merge every member in its order, each pinned to the head the batch checked. Members that
    merged already are skipped; the batch counts as their check for the rest. A member that can't land (batch_block:
    closed, a new head, its own CI not green, main since then overlaps it, or it overlaps an earlier member that did
    not land), or whose merge GitHub refuses, is skipped and goes through its own pr-merge; every later member that
    overlaps none of those still lands. None when PR n merged (here or earlier); else (where it overlaps, why) for
    pr-merge to judge PR n afresh, as any other overlap."""
    members = [m for m, _ in k["batch"]]
    done = merged_shas(k["batch"])
    names = ", ".join(f"#{m}" for m in members)
    stopped: dict[int, tuple[set[str], str]] = {}
    for m, head in k["batch"]:
        if m in done:
            continue
        block = batch_block(m, head, k, base, done, stopped)
        if block:
            print(f"BATCH_STOPPED: #{m}: {block[1]}; it goes through its own pr-merge, and later members that overlap "
                  "neither it nor main's new commits still land")
            stopped[m] = block
            continue
        others = ", ".join(f"#{o}" for o in members if o != m)
        try:
            res = gh("PUT", R(f"pulls/{m}/merge"), {"merge_method": "squash", "sha": head}) or {}
        except RuntimeError as e:
            print(f"MERGE_REFUSED: #{m}: {e}")
            stopped[m] = ({f"#{m}"}, f"#{m}, checked in a batch, was not merged ({str(e)[:200]})")
            continue
        done[m] = res.get("sha") or ""
        pr = gh("GET", R(f"pulls/{m}"))
        print(f"path: direct merge on {base} (checked in batch with {others})")
        without = ""
        if stopped:
            left = ", ".join(f"#{s}" for s in sorted(stopped))
            without = (f" {left} did not land with it, and it overlaps none of {'them' if len(stopped) > 1 else 'it'}, "
                       "so the batch's run still checked it.")
        comment(m, f"<!-- merge-path -->\nChecked in batch with {others}: check on `{k['base'][:7]}` ({base}) plus "
                   f"{names}, merged in that order, was green ({run.get('html_url')}), and nothing else on {base} "
                   f"since overlaps it, so it merged.{without}")
        t = ticket_of_pr(pr)
        if t:
            comment(t, f"PR #{m} merged.")
        print(f"MERGED #{m}")
        part_merged(pr)
    return None if n in done else stopped.get(n)


FLAKE_TICKET = 322  # the flaky-tests area: a merge-check red that a rerun turned green is noted there (#675)
RERUN_MARK = re.compile(r"<!-- merge-check-rerun run=(\d+) attempt=(\d+) head=(\w+) base=(\w+) -->")
FLAKE_NOTED = "<!-- flake-noted run={} -->"
FAILED_LINE = re.compile(r"(FAIL|✗|×|\berror\b|AssertionError)", re.IGNORECASE)


def attempt_url(run: dict, attempt: int) -> str:
    return f"{run.get('html_url')}/attempts/{attempt}"


def rerun_once(n: int, sha: str, base: str, k: dict, run: dict, logs: str) -> str | None:
    """A red merge-check gets one automatic rerun of its failed jobs per (head, base) before a send-back (#675): a lone
    flake must not cost a feature a send-back. It does not count against MAX_CHECKS (no new dispatch). Returns None
    when the PR waits (rerun started, or the rerun has not registered yet: GitHub still shows the old attempt), else
    the runs' links for the send-back. A rerun GitHub refuses falls through to the send-back."""
    attempt = int(run.get("run_attempt") or 1)
    done = [m for c in comments(n) for m in RERUN_MARK.findall(c.get("body") or "")
            if (m[2], m[3]) == (k["head"], k["base"])]
    if done:
        if attempt <= int(done[-1][1]):
            print(f"PENDING: the rerun of {MERGE_CHECK} ({run.get('html_url')}) has not started yet; run pr-merge again")
            return None
        return f"first run {attempt_url(run, int(done[-1][1]))}, rerun {run.get('html_url')}: red twice"
    try:
        gh("POST", R(f"actions/runs/{run['id']}/rerun-failed-jobs"))
    except (RuntimeError, KeyError) as e:
        print(f"RERUN_FAILED: {str(e)[:200]}; sending back")
        return f"{attempt_url(run, attempt)}; the automatic rerun was refused: {str(e)[:200]}"
    failed = [line.strip() for line in logs.splitlines() if FAILED_LINE.search(line)][-10:]
    comment(n, f"<!-- merge-check-rerun run={run['id']} attempt={attempt} head={k['head']} base={k['base']} -->\n"
               f"check on {base} `{k['base'][:7]}` plus `{sha[:7]}` failed ({attempt_url(run, attempt)}). Rerunning "
               f"its failed jobs once before a send-back, in case it is a flake. What failed:\n\n```\n"
               f"{chr(10).join(failed) or 'no failing line found in the log'}\n```")
    print(f"PENDING: {MERGE_CHECK} failed ({run.get('html_url')}); rerunning its failed jobs once; run pr-merge again")
    return None


def note_flake(n: int, run: dict) -> None:
    """A merge-check run that went green on the rerun pr-merge started: note the flake on #322's checklist, once per
    run, naming what failed and both attempts. Only for runs past their first attempt, so a plain green costs nothing."""
    if int(run.get("run_attempt") or 1) < 2:
        return
    cs = comments(n)
    if any(FLAKE_NOTED.format(run.get("id")) in (c.get("body") or "") for c in cs):
        return
    mine = [c.get("body") or "" for c in cs if f"<!-- merge-check-rerun run={run.get('id')} " in (c.get("body") or "")]
    if not mine:
        return
    m = RERUN_MARK.search(mine[-1])
    what = mine[-1].split("```", 2)[1].strip() if mine[-1].count("```") >= 2 else "see the first run"
    comment(FLAKE_TICKET, f"Flake on PR #{n}: {MERGE_CHECK} failed on attempt {m.group(2)} "
                          f"({attempt_url(run, int(m.group(2)))}) and passed on the rerun ({run.get('html_url')}), so "
                          f"the PR went on as green. What failed:\n\n```\n{what}\n```")
    comment(n, f"{FLAKE_NOTED.format(run.get('id'))}\nThe rerun of {MERGE_CHECK} passed, so this PR goes on as green; "
               f"the flake is noted on #{FLAKE_TICKET}.")
    try:  # #749: the first attempt's failing vitest names go into the flake ledger's rows too
        import flake_ledger
        flake_ledger.record_rerun(run)
    except Exception as e:  # noqa: BLE001 - the ledger only reports; it never stops a merge
        print(f"flake ledger: not updated: {str(e)[:200]}", file=sys.stderr)


def workspace_graph(root: pathlib.Path = ROOT) -> dict[str, set[str]]:
    """{workspace dir: the workspace dirs that depend on it, transitively}, from the package.json files of `root`'s
    workspaces: the turbo package graph (dependencies, devDependencies, peerDependencies, optionalDependencies). It is
    read from this checkout, so a dependency added on main since then is missing until the checkout is fresh."""
    try:
        globs = json.loads((root / "package.json").read_text()).get("workspaces") or []
    except (OSError, ValueError):
        return {}
    if isinstance(globs, dict):
        globs = globs.get("packages") or []
    names, deps = {}, {}
    for g in globs:
        for pj in sorted(root.glob(f"{g}/package.json")):
            try:
                meta = json.loads(pj.read_text())
            except (OSError, ValueError):
                continue
            d = pj.parent.relative_to(root).as_posix()
            names[meta.get("name") or d] = d
            deps[d] = {k for f in ("dependencies", "devDependencies", "peerDependencies", "optionalDependencies")
                       for k in (meta.get(f) or {})}
    direct = {d: {o for o, ds in deps.items() if any(names.get(k) == d for k in ds)} for d in deps}
    out = {}
    for d in direct:
        seen, todo = set(), list(direct[d])
        while todo:
            x = todo.pop()
            if x not in seen:
                seen.add(x)
                todo += direct.get(x, ())
        out[d] = seen - {d}
    return out


# e2e files whose output decides which specs check runs (ci.yml's affected-only plan, #322): a change to them
# changes what check covers for every PR, so they stay `root`.
E2E_ROOT = {"e2e/affected.mjs", "e2e/affected.json", "e2e/projects.mjs", "e2e/projects.d.mts"}
# Tests named `compat-*.test.mjs` and `desktop-*.test.mjs` test scripts/compat/ and scripts/desktop/.
SCRIPT_GROUPS = ("compat", "desktop")
# The root package.json scripts check runs (postinstall, lint, typecheck, build, format, the lockfile checks, vitest).
# The ones it never runs (pack:install, theme:shots, lint:drafts, e2e:record) don't make their scripts root.
CHECK_SCRIPT_NAMES = re.compile(r"^((pre|post)?install|prepare|build|lint|typecheck(:.*)?|format(:check)?|"
                                r"lockfile:.*|test(:unit|:root)?)$")
# The workflow check itself runs (ci.yml's steps): root. Every other workflow is its script's unit, or a unit of its
# own that overlaps the units whose files name it (workflow_readers, #655): merge-check.yml and main-e2e.yml are read
# by tools/ and e2e/ tests, not by the whole tree, and warm-main.yml only by tools/ (board.py and its tests name it).
CHECK_WORKFLOWS = {"ci"}
# Scripts whose tests run over the real tree in check's vitest ("finds none under product/", "passes on this repo"),
# found by grepping scripts/*.test.mjs for tests on this repo: any PR can break them, so they stay root.
TREE_SCRIPTS = {"scripts/credential-literals.mjs", "scripts/credential-literals.test.mjs",
                "scripts/lint-raw-hex.test.mjs", "scripts/draft-imports-all.mjs", "scripts/draft-imports-all.test.mjs"}
# Root configs that import a script (eslint.config.js imports scripts/eslint-boundaries.mjs) make it root too.
ROOT_CONFIGS = ("eslint.config.js", "vitest.config.ts", "playwright.config.ts")
_PRUNE = {"node_modules", "dist", ".turbo", "target", ".next", "build", ".git", "coverage"}
_ROOT_SCRIPTS: dict[pathlib.Path, frozenset[str]] = {}


def root_scripts(root: pathlib.Path = ROOT) -> frozenset[str]:
    """The scripts/ paths a package.json script runs in check (the root's CHECK_SCRIPT_NAMES, and any workspace script
    through ../../scripts/): they run over the whole tree, so they stay `root` (#655). Read from
    this checkout, like workspace_graph, and cached per checkout."""
    if root in _ROOT_SCRIPTS:
        return _ROOT_SCRIPTS[root]
    out = set()
    for pj in [root / "package.json"] + sorted(root.glob("*/*/package.json")):
        try:
            scripts = json.loads(pj.read_text()).get("scripts") or {}
            cmds = [c for k, c in scripts.items() if pj.parent != root or CHECK_SCRIPT_NAMES.match(k)]
        except (OSError, ValueError, AttributeError):
            continue
        pat = r"(?<![\w./-])scripts/([\w./-]+)" if pj.parent == root else r"\.\./\.\./scripts/([\w./-]+)"
        out |= {"scripts/" + m.rstrip("./") for c in cmds for m in re.findall(pat, str(c))}
    for cfg in ROOT_CONFIGS:
        try:
            text = (root / cfg).read_text()
        except OSError:
            continue
        out |= {"scripts/" + m for m in re.findall(r"[\"']\./scripts/([\w./-]+)[\"']", text)}
    try:  # turbo.json's globalDependencies (tsc-cached.mjs): every task's cache key
        deps = re.search(r'"globalDependencies"\s*:\s*\[([^\]]*)\]', (root / "turbo.json").read_text())
        out |= {m for m in re.findall(r'"(scripts/[\w./-]+)"', deps.group(1) if deps else "")}
    except OSError:
        pass
    out |= TREE_SCRIPTS
    _ROOT_SCRIPTS[root] = frozenset(out)
    return _ROOT_SCRIPTS[root]


_SCRIPT_READERS: dict[pathlib.Path, dict[str, set[str]]] = {}


def script_readers(root: pathlib.Path = ROOT) -> dict[str, set[str]]:
    """{scripts/ unit: the units whose files import or read from it by a relative path}: five e2e specs and
    packages/next's tests import scripts/compat/lib/, the CLI's tests read scripts/compat/test/fixtures/. A change
    there overlaps them (#655). Scans e2e/ and the workspaces' sources (not node_modules or build output) of this
    checkout, cached per checkout."""
    if root in _SCRIPT_READERS:
        return _SCRIPT_READERS[root]
    out: dict[str, set[str]] = {}
    roots = root_scripts(root)
    tops = [root / "e2e"] + [d for g in ("packages", "apps", "examples") for d in sorted((root / g).glob("*"))
                             if d.is_dir()]
    for top in tops:
        for dirpath, dirnames, filenames in os.walk(top):
            dirnames[:] = [d for d in dirnames if d not in _PRUNE]
            for name in filenames:
                if not name.endswith((".ts", ".tsx", ".mts", ".mjs", ".js", ".cjs")):
                    continue
                f = pathlib.Path(dirpath) / name
                try:
                    text = f.read_text(errors="replace")
                except OSError:
                    continue
                if "scripts/" not in text:
                    continue
                rel = f.relative_to(root).as_posix()
                for m in set(re.findall(r"((?:\.\./)+scripts/[\w.-]+(?:/[\w.-]+)*)", text)):
                    target = os.path.normpath(os.path.join(os.path.dirname(rel), m)).replace(os.sep, "/")
                    if not target.startswith("scripts/"):
                        continue  # a workspace's own scripts/ dir
                    u, reader = script_unit(target, roots), unit_of(rel, {}, roots)
                    if u != "root" and reader and reader != u:
                        out.setdefault(u, set()).add(reader)
    _SCRIPT_READERS[root] = out
    return out


_WORKFLOW_READERS: dict[pathlib.Path, dict[str, set[str]]] = {}


def _uncomment(text: str, py: bool) -> str:
    """The text without its comments, so a workflow named only in a comment (e2e/affected.mjs's usage lines) doesn't
    count as read. Strings stay, so a path in a test's input list still counts: that errs toward overlapping."""
    if py:
        return re.sub(r"(?m)^\s*#.*$", "", text)
    return re.sub(r"(?m)(^|[^:\"'`\w])//.*$", r"\1", re.sub(r"/\*.*?\*/", "", text, flags=re.S))


def workflow_readers(root: pathlib.Path = ROOT) -> dict[str, set[str]]:
    """{.github/workflows/<name>.yml: the units of the files in tools/, scripts/, e2e/ and the workspaces that name
    `<name>.yml` outside a comment} for the workflows unit_of gives a unit of their own (#655). main moving one of
    them overlaps only those units, not every PR: merge-check.yml meets `tools` (the ci.yml step parity test),
    main-e2e.yml meets `tools` and `e2e`, warm-main.yml only `tools` (named in tools/, read by nothing check
    runs). Scanned from this checkout, cached."""
    if root in _WORKFLOW_READERS:
        return _WORKFLOW_READERS[root]
    names = {p.name: f".github/workflows/{p.name}" for p in sorted((root / ".github" / "workflows").glob("*.y*ml"))}
    out: dict[str, set[str]] = {}
    roots = root_scripts(root)
    tops = [root / "tools", root / "scripts", root / "e2e"] + [
        d for g in ("packages", "apps", "examples") for d in sorted((root / g).glob("*")) if d.is_dir()]
    for top in tops:
        for dirpath, dirnames, filenames in os.walk(top):
            dirnames[:] = [d for d in dirnames if d not in _PRUNE]
            for name in filenames:
                if not name.endswith((".py", ".ts", ".tsx", ".mts", ".mjs", ".js", ".cjs")):
                    continue
                f = pathlib.Path(dirpath) / name
                try:
                    text = f.read_text(errors="replace")
                except OSError:
                    continue
                hit = [wf for n, wf in names.items() if n in text]
                if not hit:
                    continue
                text = _uncomment(text, name.endswith(".py"))
                reader = unit_of(f.relative_to(root).as_posix(), {}, roots)
                for n, wf in names.items():
                    if wf in hit and re.search(rf"(?<![\w-]){re.escape(n)}", text) and reader:
                        out.setdefault(wf, set()).add(reader)
    _WORKFLOW_READERS[root] = out
    return out


def script_unit(path: str, roots: frozenset[str]) -> str:
    """The unit of a path under scripts/ (#655). `root` for a script a package.json runs, and for everything in a
    top-level scripts/ dir one of those lives in (kit-types/, compat/). Else `scripts/<stem>`: a test shares its
    script's stem (lint-raw-hex.test.mjs is scripts/lint-raw-hex), `compat-*`/`desktop-*` files join scripts/compat and
    scripts/desktop, and `<stem>-<more>` joins `<stem>` when that is a script too (edit-timings-ledger.mjs is
    scripts/edit-timings). An allow-list (raw-hex.allow.json) is a unit by itself: it is lowered together with the
    source file whose count fell, and that file's own unit carries the overlap; lint-raw-hex.mjs, which reads it, is
    root anyway."""
    if path in roots:
        return "root"
    rest = path[len("scripts/"):]
    top = rest.split("/")[0]
    if "/" in rest:
        return "root" if any(r.startswith(f"scripts/{top}/") for r in roots) else f"scripts/{top}"
    if top.endswith(".allow.json"):
        return path
    stem = top.split(".")[0]
    for g in SCRIPT_GROUPS:
        if stem.startswith(g + "-"):
            return script_unit(f"scripts/{g}/", roots)
    parts = stem.split("-")
    for i in range(1, len(parts)):  # the shortest `<stem>` prefix that is a script of its own
        head = "-".join(parts[:i])
        if (ROOT / "scripts" / f"{head}.mjs").exists():
            return f"scripts/{head}"
    return f"scripts/{stem}"


def unit_of(path: str, dirs, roots: frozenset[str] | None = None) -> str | None:
    """What a changed path belongs to, for the overlap rule (#402, narrowed in #655): a workspace dir; `tools` (its
    tests run in check); an e2e spec file by itself; `e2e` for the other e2e files (helpers, fixtures, their tests,
    e2e/tsconfig.json), which overlap only e2e; a scripts/ unit (script_unit); None for paths no check reads (docs/,
    .claude/, top-level *.md, LICENSE); a workflow check doesn't run, with the script it runs; else `root`
    (lockfiles, root configs and package.json, scripts a package.json runs in check, e2e's affected-only planner, the
    workflows check runs, brand/, templates/...), which overlaps with anything."""
    if path.startswith(("docs/", ".claude/")) or ("/" not in path and (path.endswith(".md") or path == "LICENSE")):
        return None
    for d in dirs:
        if path.startswith(d + "/"):
            return d
    m = re.match(r"(packages|apps|examples)/[^/]+/", path)
    if m:  # a workspace the local graph does not know yet (added on main): itself, with no known dependents
        return m.group(0).rstrip("/")
    if path.startswith("tools/"):
        return "tools"
    if path.startswith("e2e/"):
        if re.search(r"\.spec\.[cm]?[jt]sx?$", path):
            return path
        return "root" if path in E2E_ROOT else "e2e"
    if path.startswith("scripts/"):
        return script_unit(path, root_scripts() if roots is None else roots)
    m = re.fullmatch(r"\.github/workflows/([\w-]+)\.ya?ml", path)
    if m and m.group(1) not in CHECK_WORKFLOWS:
        # A workflow check doesn't run is read only by the tests of the script it runs (#655): compat*.yml by the
        # compat tests, branch-cleanup.yml by branch-cleanup.mjs, cef-watch.yml and desktop.yml by scripts/desktop.
        stem = m.group(1)
        if (ROOT / "scripts" / f"{stem}.mjs").exists() or any(stem == g or stem.startswith(g + "-") for g in
                                                               SCRIPT_GROUPS):
            return script_unit(f"scripts/{stem}.mjs", root_scripts() if roots is None else roots)
        for g in SCRIPT_GROUPS:
            if (ROOT / "scripts" / g / f"{stem}.mjs").exists():
                return script_unit(f"scripts/{g}/{stem}.mjs", root_scripts() if roots is None else roots)
        # With no script: a unit by itself, which overlaps the units that name it (workflow_readers), or root when
        # a root file names it.
        return "root" if "root" in workflow_readers().get(path, ()) else path
    return "root"


def overlap(pr_files, main_files, dependents: dict[str, set[str]], roots: frozenset[str] | None = None,
            readers: dict[str, set[str]] | None = None) -> set[str]:
    """Where main's changes and the PR's meet: a unit both touch, or a unit one side touches that depends on a unit
    the other side touched. Empty when check on the branch alone already covered main plus the PR. A lockfile change
    that comes with a workspace's package.json change is that workspace's dependency change, not a root one. `e2e`
    (the helpers) meets every e2e spec, scripts/fixtures every scripts/ unit, and a scripts/ unit the e2e files that
    import from it (`readers`: script_readers and workflow_readers by default) (#655)."""
    readers = {**script_readers(), **workflow_readers()} if readers is None else readers
    def units(paths):
        us = {u for u in (unit_of(p, dependents, roots) for p in paths if p not in LOCKFILES) if u}
        if any(p in LOCKFILES for p in paths) and not any(
                p.endswith("/package.json") and unit_of(p, dependents, roots) != "root" for p in paths):
            us.add("root")
        return us
    pr_u, main_u = units(pr_files), units(main_files)
    if not pr_u or not main_u:
        return set()
    if "root" in pr_u | main_u:
        return {"root"}

    def closure(us, other):
        out = us | {d for u in us for d in dependents.get(u, ())} | {d for u in us for d in readers.get(u, ())}
        if "e2e" in us:
            out |= {u for u in other if u.startswith("e2e/")}
        if "scripts/fixtures" in us:
            out |= {u for u in other if u.startswith("scripts/")}
        return out
    return (pr_u & closure(main_u, pr_u)) | (main_u & closure(pr_u, main_u))


def changed_paths(files) -> list[str]:
    return [p for f in files for p in (f.get("filename"), f.get("previous_filename")) if p]


def pr_paths(n: int) -> list[str]:
    out = []
    for page in range(1, 31):  # GitHub lists at most 3000 files
        got = gh("GET", R(f"pulls/{n}/files?per_page=100&page={page}")) or []
        out += changed_paths(got)
        if len(got) < 100:
            break
    return out


def overlap_with_base(n: int, sha: str, base: str) -> tuple[int, set[str]]:
    """(commits on `base` that `sha` lacks, where they overlap the PR). Compare `sha...base` diffs `base` against its
    merge base with `sha`, so with the PR's head its files are exactly what `base` changed since the PR's base, and
    with a main sha that merge-check ran on, what landed on `base` since that run's main."""
    cmp = gh("GET", R(f"compare/{sha}...{base}")) or {}
    behind = cmp.get("ahead_by", 0)
    if not behind:
        return 0, set()
    files = cmp.get("files") or []
    if len(files) >= COMPARE_FILE_CAP:
        return behind, {f"{len(files)}+ files (the compare list may be cut)"}
    return behind, overlap(pr_paths(n), changed_paths(files), workspace_graph())


def merge_queue_required(branch: str) -> bool:
    """True when the branch's active rules (rulesets, REST) include `merge_queue` (#128). An unreadable answer counts
    as off: the direct merge then runs, and GitHub itself refuses it if a queue is in fact required."""
    try:
        rules = gh("GET", R(f"rules/branches/{branch}"), ok404=True) or []
    except RuntimeError:
        return False
    return any(isinstance(r, dict) and r.get("type") == "merge_queue" for r in rules)


QUEUE_PREFIX = "gh-readonly-queue/"  # a merge group's branch: gh-readonly-queue/<base>/pr-<n>-<sha>
ACTIVE_RUN = {"queued", "in_progress", "waiting", "pending", "requested"}
SWEEP_QUOTA_FLOOR = 300  # REST calls left this hour below which the sweep does nothing (#1605: the quota is shared)
SWEEP_MAX_CANCELS = 40  # cancels in one sweep at most


def rest_left() -> int | None:
    """REST core calls left this hour, or None when unknown. GET /rate_limit does not count against the quota."""
    try:
        return int(((gh("GET", "rate_limit") or {}).get("resources") or {}).get("core", {}).get("remaining"))
    except (RuntimeError, TypeError, ValueError):
        return None


def stale_group_runs(runs: list[dict], live: set[str]) -> list[dict]:
    """The merge-group runs in `runs` still queued or running whose branch is not in `live` (live queue branch names,
    without refs/heads/): the queue dropped their group, so their result can never be used (#1737)."""
    return [r for r in runs if r.get("event") == "merge_group" and r.get("status") in ACTIVE_RUN
            and (r.get("head_branch") or "").startswith(QUEUE_PREFIX) and r["head_branch"] not in live]


def live_queue_branches() -> set[str] | None:
    """The merge-queue branches that exist now, from one matching-refs call; None when the answer can't be trusted
    (an error, or a full page that may be cut)."""
    try:
        refs = gh("GET", R("git/matching-refs/heads/" + QUEUE_PREFIX.rstrip("/") + "?per_page=100"))
    except RuntimeError as e:
        print(f"ci-sweep: queue refs unreadable, nothing cancelled: {str(e)[:200]}")
        return None
    if not isinstance(refs, list) or len(refs) >= 100:
        print("ci-sweep: queue refs answer was not a full list, nothing cancelled")
        return None
    return {r["ref"].removeprefix("refs/heads/") for r in refs if isinstance(r, dict) and r.get("ref")}


def sweep_stale_groups(dry_run: bool = False, floor: int = SWEEP_QUOTA_FLOOR, cap: int = SWEEP_MAX_CANCELS) -> list[int]:
    """#1737: cancel ci.yml merge-group runs that are queued or running for a merge group the queue already dropped
    (ci.yml keys merge groups on their own ref, so nothing else cancels them; a queued one never reaches its own
    self-cancel step). Two REST calls (the newest 100 merge-group runs, then the live queue refs, in that order, so
    a ref missing after the list really is gone) plus one cancel per stale run, at most `cap`; nothing at all when
    fewer than `floor` calls are left this hour. Never raises: pr-merge and reap call it on their way. Returns the
    run ids cancelled (or, with dry_run, that would be)."""
    try:
        left = rest_left()
        if left is not None and left < floor:
            print(f"ci-sweep: skipped, {left} REST calls left this hour (floor {floor})")
            return []
        got = gh("GET", R("actions/workflows/ci.yml/runs?event=merge_group&per_page=100")) or {}
        runs = [r for r in got.get("workflow_runs", []) if r.get("status") in ACTIVE_RUN]
        if not runs:
            return []
        live = live_queue_branches()
        if live is None:
            return []
        stale = stale_group_runs(runs, live)[:cap]
        done = []
        for r in stale:
            if dry_run:
                done.append(r["id"])
                continue
            try:
                gh("POST", R(f"actions/runs/{r['id']}/cancel"))
                done.append(r["id"])
            except RuntimeError as e:  # 409: it finished meanwhile
                print(f"ci-sweep: run {r['id']} not cancelled: {str(e)[:160]}")
        verb = "would cancel" if dry_run else "cancelled"
        print(f"ci-sweep: {len(runs)} merge-group runs queued or running, {len(live)} live groups; {verb} "
              f"{len(done)} for gone groups" + (f": {', '.join(map(str, done))}" if done else ""))
        return done
    except Exception as e:  # noqa: BLE001 (the sweep must never break the command it rides on)
        print(f"ci-sweep: failed, nothing more cancelled: {str(e)[:200]}")
        return []


def cmd_ci_sweep(a):
    sweep_stale_groups(dry_run=a.dry_run)


def graphql(query: str, **variables) -> dict:
    args = ["gh", "api", "graphql", "-f", f"query={query}"]
    for k, v in variables.items():
        args += ["-f", f"{k}={v}"]
    r = gh_raw(args, "POST", "graphql")
    if r.returncode != 0:
        raise RuntimeError(f"gh api graphql: {r.stderr.strip() or r.stdout.strip()}")
    out = json.loads(r.stdout or "{}")
    if out.get("errors"):
        raise RuntimeError(f"gh api graphql: {out['errors']}")
    return out


def enqueue(pr) -> str | None:
    """Add a PR to its base branch's merge queue; returns which route did it, or None when none works here. GitHub has
    no REST endpoint for the queue: GraphQL `enqueuePullRequest` is the API. Cloud sessions block GraphQL but offer a
    REST route that turns on auto-merge, which on a queue-required branch means "enqueue when ready". Never for a PR
    labelled changes-requested (#1777)."""
    if "changes-requested" in labels_of(pr):
        print(f"enqueue: #{pr['number']} is labelled changes-requested; not enqueued (#1777)")
        return None
    try:
        graphql("mutation($id: ID!) { enqueuePullRequest(input: {pullRequestId: $id}) { mergeQueueEntry { position } } }",
                id=pr["node_id"])
        return "GraphQL enqueuePullRequest"
    except RuntimeError as e:
        print(f"enqueue: GraphQL refused: {str(e)[:200]}")
    try:
        gh("PUT", R(f"pulls/{pr['number']}/ccr/auto_merge"), {"merge_method": "squash"})
        return "auto-merge, REST ccr route"
    except RuntimeError as e:
        print(f"enqueue: auto-merge route refused: {str(e)[:200]}")
    return None


# #1744: an enqueue call that returns OK is not proof that the queue will run the PR. #1698 was "QUEUED" three times
# while no merge group was ever built for it, and auto-merge was null. pr-merge now reads what GitHub shows (REST only:
# the PR's auto_merge, its timeline's queue events, and the merge_group workflow runs, whose branch names the PR) and
# says QUEUED only with that evidence.
QUEUE_EVENTS = {"added_to_merge_queue", "removed_from_merge_queue", "auto_merge_enabled", "auto_merge_disabled"}
QUEUE_BRANCH = re.compile(r"gh-readonly-queue/.+/pr-(\d+)-\w+$")
STUCK_MINUTES = 15  # in the queue this long with no merge group of its own: STUCK
REBUILD_MINUTES = 5  # the queue rebuilds a group within a minute when an entry ahead fails; after this it is dropped
LOOKBACK_HOURS = 3  # how far back to look for merge groups when nothing says when the PR entered
CONFIRM_MINUTES = 2  # pr-merge's default wait for GitHub to show an entry after it enqueued
RED_GROUPS = 3  # this many newest finished groups of other PRs all red reads as "main is red"
PAGES = 3  # at most this many pages of 100 per listing, to spare the shared token's quota


def iso(t: dt.datetime) -> str:
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def queue_events(n: int) -> list:
    """PR n's merge-queue and auto-merge timeline events, oldest first."""
    out = []
    for page in range(1, PAGES + 1):
        got = gh("GET", R(f"issues/{n}/timeline?per_page=100&page={page}")) or []
        out += [e for e in got if e.get("event") in QUEUE_EVENTS]
        if len(got) < 100:
            break
    return out


def group_runs(since: dt.datetime) -> list:
    """merge_group workflow runs created since `since`, newest first."""
    out = []
    for page in range(1, PAGES + 1):
        got = gh("GET", R(f"actions/runs?event=merge_group&created=>={iso(since)}&per_page=100&page={page}")) or {}
        runs = got.get("workflow_runs") or []
        out += runs
        if len(runs) < 100:
            break
    return out


def group_pr(run: dict) -> int | None:
    m = QUEUE_BRANCH.match(run.get("head_branch") or "")
    return int(m.group(1)) if m else None


def minutes_since(t: dt.datetime) -> int:
    return int((now() - t).total_seconds() // 60)


def queue_state(n: int, base: str, since: dt.datetime | None = None) -> dict:
    """What GitHub shows of PR n in `base`'s merge queue: {state, why, groups (every merge group run read)}. With
    `since` (when pr-merge just enqueued it), only evidence from then on counts as the entry. States:
    MERGED; IN_GROUP (a merge group of its own is running, or passed); WAITING (entered less than STUCK_MINUTES ago,
    or its last group failed less than REBUILD_MINUTES ago, no group yet); STUCK (entered longer ago and no group of
    its own since); DROPPED (its last group failed and none followed, or removed / auto-merge turned off); ABSENT."""
    pull = gh("GET", R(f"pulls/{n}"))
    if pull.get("merged"):
        return {"state": "MERGED", "why": "GitHub shows it merged", "groups": []}
    events = queue_events(n)
    last = {}
    for e in events:
        last[e["event"]] = e
    added, removed = last.get("added_to_merge_queue"), last.get("removed_from_merge_queue")
    am_on, am_off = last.get("auto_merge_enabled"), last.get("auto_merge_disabled")
    at = lambda e: parse_time(e["created_at"])  # noqa: E731
    who = lambda e: (e.get("actor") or {}).get("login") or "?"  # noqa: E731
    fresh = lambda e: e is not None and (since is None or at(e) >= since)  # noqa: E731
    entered, how = None, ""
    if fresh(added) and not (removed and at(removed) >= at(added)):
        entered, how = at(added), f"added_to_merge_queue at {added['created_at']} by {who(added)}"
    elif pull.get("auto_merge"):
        by = ((pull["auto_merge"] or {}).get("enabled_by") or {}).get("login") or "?"
        entered = at(am_on) if fresh(am_on) else (since or now())
        how = f"auto-merge on (enabled by {by})"
    known = [t for t in (entered, since) if t is not None]
    window = min(known) if known else now() - dt.timedelta(hours=LOOKBACK_HOURS)
    groups = group_runs(window - dt.timedelta(minutes=1))
    floor = since or entered
    mine = [r for r in groups if group_pr(r) == n and (floor is None or parse_time(r["created_at"]) >= floor
                                                        - dt.timedelta(minutes=1))]
    mine.sort(key=lambda r: r["created_at"], reverse=True)
    out = lambda state, why: {"state": state, "why": why, "groups": groups}  # noqa: E731
    live = [r for r in mine if r.get("status") != "completed"]
    if live:
        return out("IN_GROUP", f"its merge group is {live[0].get('status')}: {live[0].get('html_url')} "
                               f"(created {live[0]['created_at']})")
    if mine and mine[0].get("conclusion") in PASSED:
        return out("IN_GROUP", f"its merge group passed: {mine[0].get('html_url')}; GitHub merges it")
    am = "on" if pull.get("auto_merge") else "null"
    if mine:  # its newest group finished red and no group of its own follows it
        g = mine[0]
        age = minutes_since(parse_time(g["created_at"]))
        why = (f"its last merge group failed ({g.get('conclusion')}, {g.get('html_url')}, created {g['created_at']}, "
               f"{age} min ago) and none has run for it since; auto_merge is {am}")
        return out("WAITING" if age < REBUILD_MINUTES else "DROPPED", why)
    if entered:
        age = minutes_since(entered)
        if age < STUCK_MINUTES:
            return out("WAITING", f"in the queue: {how}, {age} min ago; no merge group yet")
        others = [r for r in groups if parse_time(r["created_at"]) >= entered and group_pr(r) not in (None, n)]
        prs = sorted({group_pr(r) for r in others})
        shown = ", ".join(f"#{p}" for p in prs[:8]) + (", ..." if len(prs) > 8 else "")
        return out("STUCK", f"{how}, {age} min ago, and no merge group has run for it since; {len(others)} merge "
                            f"group runs for {len(prs)} other PRs ran meanwhile ({shown or 'none'}); "
                            f"auto_merge is {am}")
    if fresh(removed) and added and at(removed) >= at(added):
        return out("DROPPED", f"removed_from_merge_queue at {removed['created_at']} by {who(removed)}")
    if fresh(am_off) and not pull.get("auto_merge"):
        return out("DROPPED", f"auto-merge turned off at {am_off['created_at']} by {who(am_off)}")
    return out("ABSENT", "not in the queue: auto_merge is null, no merge queue entry in its timeline"
                         + (f" since {iso(since)}" if since else "") + ", and no merge group of its own")


def main_red_fix(pr, base: str, groups: list) -> str | None:
    """#1744: when `base` is red and this PR is labelled bug, its own green checks (which ran on base plus the PR)
    say it likely fixes base, and every other PR's merge group fails until it lands. Says so, or None."""
    if "bug" not in labels_of(pr):
        return None
    why, seems = base_red(base), "is"
    if not why:
        seems, seen, red = "looks", set(), []
        for r in sorted(groups, key=lambda r: r["created_at"], reverse=True):
            p = group_pr(r)
            if p in (None, pr["number"]) or p in seen or r.get("status") != "completed" \
                    or r.get("conclusion") in ("cancelled", "skipped"):
                continue
            seen.add(p)
            red.append(r)
            if len(red) == RED_GROUPS:
                break
        if len(red) == RED_GROUPS and all(r.get("conclusion") not in PASSED for r in red):
            why = (f"the last {RED_GROUPS} finished merge groups of other PRs all failed: "
                   + ", ".join(f"#{group_pr(r)} {r.get('html_url')}" for r in red))
    if not why:
        return None
    return (f"MAIN_RED_FIX: {base} {seems} red ({why}). #{pr['number']} is labelled bug and its own checks, which ran on "
            f"{base} plus this PR, are green, so it likely fixes {base}; other PRs' merge groups fail until it lands. "
            f"Recommend: merge it directly (an admin can bypass the queue rule) or jump the queue (GraphQL "
            f"enqueuePullRequest with jump: true, or Jump the queue in the GitHub UI).")


def confirm_entry(n: int, base: str, since: dt.datetime, minutes: float) -> dict:
    """After an enqueue: wait up to `minutes` for GitHub to show the entry (MERGED, IN_GROUP or a fresh WAITING)."""
    deadline = time.time() + minutes * 60
    while True:
        q = queue_state(n, base, since)
        if q["state"] in ("MERGED", "IN_GROUP", "WAITING") or time.time() >= deadline:
            return q
        time.sleep(30)


def queue_merge(a, pr, base: str) -> bool:
    """The merge-queue path of pr-merge (#128, #1744). Prints what GitHub shows, never just that the call went
    through: QUEUED (with the evidence), MERGED, STUCK or DROPPED (with the reason). False when no enqueue route
    works here, so the caller tries a direct merge."""
    n = pr["number"]
    t = ticket_of_pr(pr)
    q = queue_state(n, base)
    if q["state"] == "MERGED":
        print(f"MERGED #{n} (by the merge queue)")
        return True
    if q["state"] in ("IN_GROUP", "WAITING"):
        print(f"path: merge queue on {base} (already in it, not enqueued again)")
        print(f"QUEUED #{n}: {q['why']}")
        fix = main_red_fix(pr, base, q["groups"])
        if fix:
            print(fix)
        return True
    if q["state"] == "STUCK":
        stuck(a, pr, base, q, t, "")
        return True
    if q["state"] == "DROPPED":
        print(f"DROPPED #{n}: {q['why']}; enqueueing it again")
    start = now()
    how = enqueue(pr)
    if not how:
        print(f"QUEUE_UNAVAILABLE: {base} requires a merge queue, and neither GraphQL enqueuePullRequest nor the "
              "auto-merge route worked here; trying a direct merge (GitHub refuses it while the rule is on)")
        return False
    print(f"path: merge queue on {base} ({how})")
    c = confirm_entry(n, base, start, getattr(a, "confirm_minutes", CONFIRM_MINUTES))
    if c["state"] == "MERGED":
        print(f"MERGED #{n} (by the merge queue)")
        return True
    if c["state"] in ("IN_GROUP", "WAITING"):
        if t:
            comment(t, f"PR #{n} is in the merge queue ({c['why']}); it merges when its merge group's checks pass.")
        print(f"QUEUED #{n}: {c['why']}")
        fix = main_red_fix(pr, base, q["groups"] + c["groups"])
        if fix:
            print(fix)
        return True
    c["groups"] = q["groups"] + c["groups"]
    stuck(a, pr, base, c, t, f"{how} returned OK, but after {getattr(a, 'confirm_minutes', CONFIRM_MINUTES)} min "
                             "GitHub shows no entry: ")
    return True


def stuck(a, pr, base: str, q: dict, t: int | None, lead: str) -> None:
    n = pr["number"]
    fix = main_red_fix(pr, base, q["groups"])
    print(f"STUCK #{n}: {lead}{q['why']}")
    if fix:
        print(fix)
    note = (f"pr-merge: PR #{n} is STUCK in the merge queue, not queued: {lead}{q['why']}. Remove it from the queue "
            "and add it again (GitHub UI), or merge it directly." + (f"\n\n{fix}" if fix else ""))
    comment(t or n, note)


SENT_BACK = "<!-- sent-back -->"
CONFLICT_MARK = "<!-- conflict -->"
HOLD_LIMIT = 3  # quality send-backs since the ticket's last cleared hold that put it on needs-human


def names_conflict(text: str) -> bool:
    """A send-back whose reason names a merge conflict (#675): "conflict" and "main", any case, in its first 400
    characters. It catches the send-backs posted before the conflict mark existed and hand-written ones such as
    "CONFLICT with main: merge origin/main in"."""
    head = (text or "")[:400]
    # "no conflicts with main" / "merges without conflict" report a clean merge, not a conflict.
    named = [m for m in re.finditer(r"conflict", head, re.IGNORECASE)
             if not re.search(r"\b(no|not|without|zero)\s+(merge\s+)?$", head[max(0, m.start() - 16):m.start()],
                              re.IGNORECASE)]
    return bool(named and re.search(r"\bmain\b", head, re.IGNORECASE))


def is_conflict_back(body: str) -> bool:
    """A send-back comment that is a conflict: marked, or its reason (after "Sent back by `x`:") names one."""
    return CONFLICT_MARK in body or names_conflict(body.split("`:", 1)[-1])


def count_backs(pr_comments: list, after: str | None = None, until: str | None = None) -> tuple[list, list]:
    """The send-backs among a PR's comments that count toward the needs-human limit, and those that do not (each with
    why). Counted: marked `sent-back`, posted after `after` (the ticket's last cleared hold) and not after `until`,
    and not a conflict (marked, or a reason that names one)."""
    counted, excluded = [], []
    for c in pr_comments:
        body = c.get("body") or ""
        if SENT_BACK not in body:
            continue
        at = c.get("created_at")
        if until and at and parse_time(at) > parse_time(until):
            continue
        if after and at and parse_time(at) <= parse_time(after):
            excluded.append((c, "before the hold was cleared"))
        elif is_conflict_back(body):
            excluded.append((c, "conflict"))
        else:
            counted.append(c)
    return counted, excluded


def last_unhold(t: int, before: str | None = None) -> str | None:
    """When ticket t's needs-human label was last removed (at or before `before`, when given), or None: a hold someone
    cleared starts the count from zero (#675)."""
    last = None
    for page in range(1, 51):
        got = gh("GET", R(f"issues/{t}/events?per_page=100&page={page}"))
        got = got if isinstance(got, list) else []
        for e in got:
            if e.get("event") == "unlabeled" and (e.get("label") or {}).get("name") == "needs-human":
                at = e.get("created_at")
                if at and (not before or parse_time(at) <= parse_time(before)):
                    if not last or parse_time(at) > parse_time(last):
                        last = at
        if len(got) < 100:
            break
    return last


def pr_dirty(n: int, pr: dict | None = None, tries: int = 5) -> bool:
    """GitHub's own answer to "does PR n conflict with main" (#675): mergeable_state `dirty`. GitHub computes it in
    the background and answers null meanwhile, so ask again a few times. Only `dirty` is a conflict (blocked, behind
    and unstable are not); still unknown counts as no conflict."""
    for i in range(tries):
        if pr is None:
            try:
                pr = gh("GET", R(f"pulls/{n}")) or {}
            except RuntimeError:
                return False
        if pr.get("mergeable") is not None:
            return pr.get("mergeable_state") == "dirty"
        pr = None
        if i < tries - 1:
            time.sleep(2)
    return False


def link(c: dict) -> str:
    return c.get("html_url") or f"comment at {c.get('created_at') or '?'}"


def reject(n: int, reason: str) -> None:
    pr = gh("GET", R(f"pulls/{n}"))
    gh("DELETE", R(f"issues/{n}/labels/qa-approved"), ok404=True)
    gh("POST", R(f"issues/{n}/labels"), {"labels": ["changes-requested"]})
    conflict = reason == CONFLICT or names_conflict(reason) or pr_dirty(n, pr)
    mark = SENT_BACK + (CONFLICT_MARK if conflict else "")
    left = leave_queue(pr)
    comment(n, f"{mark}\nSent back by `{agent_id()}`:\n\n{reason}" + (f"\n\n{left}" if left else ""))
    t = ticket_of_pr(pr)
    if t:
        # A merge conflict is not a quality problem: it never counts toward the needs-human limit. Neither does a
        # send-back from before the ticket's hold was last cleared (#675).
        counted, _ = count_backs(comments(n), after=last_unhold(t))
        if len(counted) >= HOLD_LIMIT:
            set_labels(t, add=["needs-human"], remove=["in-review", "in-progress"])
            listed = "\n".join(f"- {link(c)}" for c in counted)
            comment(t, f"<!-- hold pr={n} -->\nPR #{n} was sent back {len(counted)} times; needs a human look. The "
                       f"send-backs counted (conflicts and those before the last cleared hold are not):\n{listed}")
        else:
            comment(t, f"<!-- release -->\nPR #{n} sent back: {reason}\nContinue on branch `{pr['head']['ref']}`.")
            set_labels(t, add=["todo"], remove=["in-review", "in-progress"])


def leave_queue(pr: dict) -> str | None:
    """#1777: take a sent-back PR out of auto-merge and its base's merge queue, so a PR labelled changes-requested
    never merges red (#1723) and its fixer can push (a queued branch refuses pushes, GH006). Auto-merge off is REST
    (`ccr/auto_merge` DELETE, the route enqueue uses); a queue entry from its timeline is left with GraphQL
    `dequeuePullRequest`, which cloud sessions block. Returns a line for the send-back comment (what it did, or that
    it could not and a human must remove it in the GitHub UI), or None when the PR was in neither."""
    n = pr["number"]
    if pr.get("state") not in (None, "open") or pr.get("merged"):
        return None
    done, failed = [], []
    if pr.get("auto_merge"):
        try:
            gh("DELETE", R(f"pulls/{n}/ccr/auto_merge"), ok404=True)
            done.append("auto-merge turned off")
        except RuntimeError as e:
            failed.append(f"auto-merge could not be turned off ({str(e)[:200]})")
    def queued() -> bool:  # an added_to_merge_queue with no removed_from_merge_queue after it
        last = {}
        for e in queue_events(n):
            last[e["event"]] = e
        added, removed = last.get("added_to_merge_queue"), last.get("removed_from_merge_queue")
        return bool(added and not (removed and parse_time(removed["created_at"]) >= parse_time(added["created_at"])))
    if queued():
        try:
            graphql("mutation($id: ID!) { dequeuePullRequest(input: {id: $id}) { mergeQueueEntry { position } } }",
                    id=pr["node_id"])
            done.append("removed from the merge queue")
        except RuntimeError as e:
            # Turning auto-merge off may have taken the entry out already: read the timeline once more first.
            if not (done and not queued()):
                failed.append(f"it is still in the merge queue: GraphQL dequeuePullRequest was refused "
                              f"({str(e)[:200]})")
    if failed:
        print(f"DEQUEUE_FAILED #{n}: {'; '.join(failed)}")
        return (f"pr-merge could not take it out of the queue (#1777): {'; '.join(failed)}. Until someone removes it "
                "(Remove from queue in the GitHub UI), the queue can still merge it and a push to its branch is "
                "refused (GH006).")
    if done:
        print(f"DEQUEUED #{n}: {', '.join(done)}")
        return f"Taken out of the queue (#1777): {', '.join(done)}."
    return None


def cmd_pr_reject(a):
    reject(a.number, a.reason)
    print(f"rejected #{a.number}")


def cmd_lock(a):
    s = status_issue()
    if not s:
        sys.exit("lock: no open issue labelled company-status")
    tag = f"lane={a.lane} slot={a.slot}"
    if a.action == "release":
        comment(s["number"], f"<!-- unlock {tag} -->\nRun finished ({agent_id()}): {a.note or ''}")
        print("released")
        return
    last = None
    # Only a marker from the last LOCK_MINUTES can hold the lock, so read just those (the status issue has hundreds).
    recent = comments(s["number"], since=now() - dt.timedelta(minutes=LOCK_MINUTES + 5))
    for c in sorted(recent, key=lambda c: c["created_at"]):
        if f"<!-- lock {tag}" in c["body"] or f"<!-- unlock {tag}" in c["body"]:
            last = c
    if last and "<!-- lock " in last["body"] and (now() - parse_time(last["created_at"])).total_seconds() < LOCK_MINUTES * 60:
        holder = re.search(r"agent=(\S+)", last["body"])
        print(f"BUSY {holder.group(1) if holder else '?'}")
        return
    comment(s["number"], f"<!-- lock {tag} agent={agent_id()} -->\nRun started ({agent_id()}).")
    print("ACQUIRED")


def cmd_reap(a):
    open_prs = prs()
    open_pr_tickets = {ticket_of_pr(p) for p in open_prs}
    for i in issues(labels="in-progress"):
        if a.lane and lane_of(i) != a.lane:
            continue
        if i["number"] in open_pr_tickets:
            continue
        cs = [c for c in comments(i["number"]) if "<!-- claim" in c["body"]]
        if cs and (now() - parse_time(cs[-1]["created_at"])).total_seconds() > a.hours * 3600:
            comment(i["number"], f"<!-- release agent={agent_id()} -->\nReaped: claimed over {a.hours} h ago with no PR.")
            set_labels(i["number"], add=["todo"], remove=["in-progress"])
            print(f"reaped #{i['number']}")
    # #787: a ticket left in in-review with no open PR (its part PR merged, or its PR closed unmerged) is never
    # claimed again, since claim hands out only todo. Release it once it has sat in in-review that long.
    hours = getattr(a, "review_hours", 1)
    for i in issues(labels="in-review"):
        n = i["number"]
        if (a.lane and lane_of(i) != a.lane) or labels_of(i) & HOLDS:
            continue
        if any(mentions_ticket(p, n) for p in open_prs):
            continue
        since = last_todo_label_time(n, "in-review") or parse_time(i["updated_at"])
        if (now() - since).total_seconds() > hours * 3600:
            comment(n, f"<!-- release agent={agent_id()} -->\nReaped: in in-review over {hours:g} h with no open PR "
                       "(its PR merged as a part, or closed); back to todo.")
            set_labels(n, add=["todo"], remove=["in-review", "in-progress"])
            print(f"reaped #{n} (in-review, no open PR)")
    # #1737: every orchestrator reaps at the start of its run, so stale merge-group runs are swept at least that often.
    sweep_stale_groups()


def cmd_status_get(a):
    s = status_issue()
    print(f"#{s['number']} {s['title']} [{', '.join(sorted(labels_of(s)))}]\n\n{s['body']}" if s else "no status issue")


def cmd_status_lane(a):
    s = status_issue()
    if not s:
        sys.exit("no status issue")
    body = s["body"] or ""
    start, end = f"<!-- lane:{a.lane} -->", f"<!-- /lane:{a.lane} -->"
    stamp = now().strftime("%Y-%m-%d %H:%M UTC")
    note = calls_note()
    section = f"{start}\n### {a.lane} · updated {stamp}\n{a.text.strip()}\n{note + chr(10) if note else ''}{end}"
    if start in body and end in body:
        body = body[: body.index(start)] + section + body[body.index(end) + len(end):]
    else:
        body = body.rstrip() + "\n\n" + section + "\n"
    gh("PATCH", R(f"issues/{s['number']}"), {"body": body})
    print("ok")


def cmd_show(a):
    show_ticket(gh("GET", R(f"issues/{a.number}")))


def cmd_pr_diff(a):
    r = gh_raw(["gh", "api", R(f"pulls/{a.number}"), "-H", "Accept: application/vnd.github.v3.diff"], "GET",
               R(f"pulls/{a.number}"))
    print(r.stdout or r.stderr)


def cmd_unlabel(a):
    gh("DELETE", R(f"issues/{a.number}/labels/{a.label}"), ok404=True)
    print("ok")


def cmd_merged(a):
    since = now() - dt.timedelta(hours=a.hours)
    for p in gh("GET", R("pulls?state=closed&per_page=100&sort=updated&direction=desc")):
        if p.get("merged_at") and parse_time(p["merged_at"]) > since and (not a.lane or lane_of(p) == a.lane):
            print(f"#{p['number']} {p['merged_at']} {p['title']}")


HOLD_TEXT = re.compile(r"PR #(\d+) was sent back (\d+) times; needs a human look")


def recount_hold(t: int) -> str:
    """Whether the #675 rule would have put ticket t on needs-human, with the send-backs it counts. Read-only: GETs
    only. The hold judged is the counter's latest one ("PR #N was sent back K times"); the send-backs counted are that
    PR's up to that moment, after the ticket's last cleared hold before it."""
    holds = [(c, m) for c in comments(t) for m in [HOLD_TEXT.search(c.get("body") or "")] if m]
    if not holds:
        return f"#{t}: not placed by the send-back counter (no counter comment); left to whoever placed it"
    c, m = holds[-1]
    pr, at = int(m.group(1)), c.get("created_at")
    counted, excluded = count_backs(comments(pr), after=last_unhold(t, before=at), until=at)
    stands = len(counted) >= HOLD_LIMIT
    lines = [f"#{t} (PR #{pr}, hold {at}, old count {m.group(2)}): new rule counts {len(counted)} -> "
             f"{'STANDS' if stands else 'would NOT have been placed'}"]
    lines += [f"  counted: {link(x)}" for x in counted]
    lines += [f"  not counted ({why}): {link(x)}" for x, why in excluded]
    return "\n".join(lines)


def cmd_held(a):
    for i in issues(labels="needs-human"):
        if not a.lane or lane_of(i) == a.lane:
            print(recount_hold(i["number"]) if a.recount else f"#{i['number']} {i['title']}")


def job_log(job_id: int) -> str:
    """One job's log text; "" when it can't be read, with gh's reason on stderr. A newer gh (the Actions runner's)
    refuses a response with terminal escape sequences, which every colored job log has, unless it is passed
    --allow-escape-sequences; an older gh doesn't know that flag. So ask again with it only when gh asks for it: before
    this, every log read in a workflow came back empty and the red-test ledger found no red test (#1527). Each read
    goes through gh_raw, so it is quota-guarded and in the call log (#1605)."""
    path = R(f"actions/jobs/{job_id}/logs")
    args = ["gh", "api", path]
    r = gh_raw(args, "GET", path)
    if r.returncode != 0 and "--allow-escape-sequences" in r.stderr:
        r = gh_raw(args + ["--allow-escape-sequences"], "GET", path)
    if r.returncode != 0:
        print(f"board: job {job_id} log unread: {r.stderr.strip()[:300]}", file=sys.stderr)
    return r.stdout


def failed_logs(sha: str, lines: int) -> str:
    """Every workflow run on `sha`, and the last `lines` log lines of each failed job. merge-check runs are left out:
    they carry main's tip sha but check main plus a PR, so on main they are not main's own (#516)."""
    runs = [r for r in gh("GET", R(f"actions/runs?head_sha={sha}&per_page=20")).get("workflow_runs", [])
            if not (r.get("path") or "").endswith(MERGE_CHECK) and r.get("name") != "merge-check"]
    if not runs:
        return f"no runs for {sha}"
    return "\n".join(run_failed_logs(run, lines) for run in runs)


def run_failed_logs(run: dict, lines: int) -> str:
    """One workflow run's line, and the last `lines` log lines of each of its failed jobs."""
    out = [f"run {run['id']} {run['name']}: {run['status']} {run['conclusion']} {run['html_url']}"]
    for j in gh("GET", R(f"actions/runs/{run['id']}/jobs?per_page=50")).get("jobs", []):
        if j["conclusion"] in ("failure", "timed_out", "cancelled"):
            out.append(f"--- job {j['name']}: {j['conclusion']}")
            out += [line for line in job_log(j["id"]).splitlines() if line.strip()][-lines:]
    return "\n".join(out)


def cmd_ci_log(a):
    """Failed job logs for a PR's head (a number) or for main ("main")."""
    sha = gh("GET", R("commits/main"))["sha"] if a.target == "main" else gh("GET", R(f"pulls/{a.target}"))["head"]["sha"]
    print(failed_logs(sha, a.lines))


def load_calls(hours: float) -> list[dict]:
    """The call log's records of the last `hours`."""
    since = now() - dt.timedelta(hours=hours)
    recs = []
    try:
        for line in call_log().read_text().splitlines():
            try:
                rec = json.loads(line)
                if parse_time(rec["ts"]) >= since:
                    recs.append(rec)
            except (ValueError, KeyError, TypeError):
                continue
    except OSError:
        pass
    return recs


def token_peaks(recs: list[dict]) -> dict[str, tuple[int, int, str]]:
    """Per token window (told apart by its reset, token_key), the highest X-RateLimit-Used seen: (used, limit, when),
    keyed `reset HH:MM:SSZ`. That header counts what every session on the token spent in its window, not only this
    machine."""
    windows: dict[str, dict] = {}
    peaks: dict[str, tuple[int, int, str]] = {}
    for r in recs:
        try:
            used, limit, reset = int(r["used"]), int(r.get("limit") or 5000), int(r["reset"])
        except (KeyError, TypeError, ValueError):
            continue
        k = token_key(reset, windows)
        windows.setdefault(k, {"reset": reset})
        if k not in peaks or used > peaks[k][0]:
            peaks[k] = (used, limit, r["ts"])
    out = {f"reset {dt.datetime.fromtimestamp(int(k), dt.timezone.utc):%H:%M:%S}Z": v for k, v in peaks.items()}
    return dict(sorted(out.items(), key=lambda kv: -kv[1][0] / kv[1][1]))


def calls_note(hours: float = 1) -> str:
    """#1605 part 2: one hidden line for a lane's section of the status issue, so each lane's last run leaves its REST
    numbers where the next reader (ops, #1605) finds them, at no extra call. Empty when nothing was logged."""
    recs = load_calls(hours)
    if not recs:
        return ""
    cmds: dict[str, int] = {}
    for r in recs:
        if r.get("status") != 304:
            cmds[str(r.get("cmd"))] = cmds.get(str(r.get("cmd")), 0) + 1
    top = ", ".join(f"{k} {v}" for k, v in sorted(cmds.items(), key=lambda kv: -kv[1])[:5])
    peaks = ", ".join(f"{b} {u}/{lim}" for b, (u, lim, _) in token_peaks(recs).items())
    free = sum(1 for r in recs if r.get("status") == 304)
    return (f"<!-- rest-calls (#1605) last {hours:g} h on this machine: {len(recs) - free} counted, {free} free 304s; "
            f"top: {top or 'none'}; peak used per token: {peaks or 'unknown'} -->")


def cmd_api_calls(a):
    """#1605: count the logged REST calls of the last --hours by subcommand and by endpoint, and the peak hour."""
    recs = load_calls(a.hours)
    print(f"{len(recs)} REST calls in the last {a.hours:g} h ({call_log()}); 304s (free): "
          f"{sum(1 for r in recs if r.get('status') == 304)}")
    for key in ("cmd", "endpoint"):
        counts: dict[str, int] = {}
        for r in recs:
            k = f"{r.get('method', '')} {r.get(key)}" if key == "endpoint" else str(r.get(key))
            counts[k] = counts.get(k, 0) + 1
        print(f"top {key}s:")
        for k, v in sorted(counts.items(), key=lambda kv: -kv[1])[:a.top]:
            print(f"  {v:6d}  {k}")
    hours: dict[str, int] = {}
    for r in recs:
        if r.get("status") != 304:
            hours[r["ts"][:13]] = hours.get(r["ts"][:13], 0) + 1
    if hours:
        h, v = max(hours.items(), key=lambda kv: kv[1])
        print(f"peak hour {h}:00Z: {v} counted calls from this machine ({v / 50:.0f}% of 5000/h)")
    # Part 2: the peak use the ticket's acceptance measures (under 60% of the hourly quota), per token.
    peaks = token_peaks(recs)
    if peaks:
        print("peak use per token window, every session on that token (X-RateLimit-Used):")
        for b, (used, limit, ts) in peaks.items():
            print(f"  {b}  {used:5d}/{limit} ({100 * used / limit:.0f}%) at {ts}")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("list"); s.add_argument("--lane", choices=LANES); s.add_argument("--slot", type=int, help="list in this slot's claim order (default: from AGENT_ID; #1734)"); s.set_defaults(f=cmd_list)
    s = sub.add_parser("claim"); s.add_argument("number", nargs="?", type=int); s.add_argument("--lane", choices=LANES)
    s.add_argument("--slot", type=int, help="the orchestrator slot this claim runs in (default: from AGENT_ID); running slots of one lane start on different tickets (#1734)"); s.set_defaults(f=cmd_claim)
    s = sub.add_parser("release"); s.add_argument("number", type=int); s.add_argument("note"); s.set_defaults(f=cmd_release)
    s = sub.add_parser("comment"); s.add_argument("number", type=int); s.add_argument("text"); s.set_defaults(f=cmd_comment)
    s = sub.add_parser("move"); s.add_argument("number", type=int); s.add_argument("status", choices=["todo", "in-progress", "in-review"]); s.add_argument("--note"); s.set_defaults(f=cmd_move)
    s = sub.add_parser("create"); s.add_argument("--title", required=True); s.add_argument("--body", required=True); s.add_argument("--lane", choices=LANES, required=True); s.add_argument("--priority", choices=list(PRIO), default="P2"); s.add_argument("--label", action="append"); s.set_defaults(f=cmd_create)
    s = sub.add_parser("pr-open"); s.add_argument("number", type=int); s.add_argument("--title", required=True); s.add_argument("--body", required=True); s.add_argument("--part", action="store_true"); s.add_argument("--skip-format-check", action="store_true", help="skip only the format check of the local gate (#1135); lint and build still run"); s.add_argument("--skip-local-gate", metavar="REASON", help="push and open even when the local gate (format, lint, build) would fail; REASON is written on the PR (#1802)"); s.set_defaults(f=cmd_pr_open)
    s = sub.add_parser("pr-list"); s.add_argument("--lane", choices=LANES); s.set_defaults(f=cmd_pr_list)
    s = sub.add_parser("pr-wait"); s.add_argument("number", type=int); s.add_argument("--minutes", type=int, default=30); s.set_defaults(f=cmd_pr_wait)
    s = sub.add_parser("pr-approve"); s.add_argument("number", type=int); s.add_argument("--note"); s.set_defaults(f=cmd_pr_approve)
    s = sub.add_parser("pr-merge"); s.add_argument("number", type=int); s.add_argument("--minutes", type=int, default=30); s.add_argument("--confirm-minutes", type=float, default=CONFIRM_MINUTES, help="wait this long for GitHub to show the merge-queue entry before saying STUCK (#1744)"); s.set_defaults(f=cmd_pr_merge)
    s = sub.add_parser("pr-reject"); s.add_argument("number", type=int); s.add_argument("reason"); s.set_defaults(f=cmd_pr_reject)
    s = sub.add_parser("lock"); s.add_argument("action", choices=["acquire", "release"]); s.add_argument("--lane", choices=LANES + ROLES, required=True); s.add_argument("--slot", default="1"); s.add_argument("--note"); s.set_defaults(f=cmd_lock)
    s = sub.add_parser("reap"); s.add_argument("--hours", type=float, default=2); s.add_argument("--review-hours", type=float, default=1, help="release in-review tickets with no open PR after this long (#787)"); s.add_argument("--lane", choices=LANES); s.set_defaults(f=cmd_reap)
    s = sub.add_parser("status-get"); s.set_defaults(f=cmd_status_get)
    s = sub.add_parser("status-lane"); s.add_argument("lane", choices=LANES); s.add_argument("--text", required=True); s.set_defaults(f=cmd_status_lane)
    s = sub.add_parser("show"); s.add_argument("number", type=int); s.set_defaults(f=cmd_show)
    s = sub.add_parser("pr-diff"); s.add_argument("number", type=int); s.set_defaults(f=cmd_pr_diff)
    s = sub.add_parser("unlabel"); s.add_argument("number", type=int); s.add_argument("label"); s.set_defaults(f=cmd_unlabel)
    s = sub.add_parser("merged"); s.add_argument("--hours", type=float, default=24); s.add_argument("--lane", choices=LANES); s.set_defaults(f=cmd_merged)
    s = sub.add_parser("held"); s.add_argument("--lane", choices=LANES); s.add_argument("--recount", action="store_true", help="read-only: would the #675 rule have placed each hold"); s.set_defaults(f=cmd_held)
    s = sub.add_parser("ci-sweep", help="cancel merge-group runs whose group is gone (#1737)"); s.add_argument("--dry-run", action="store_true"); s.set_defaults(f=cmd_ci_sweep)
    s = sub.add_parser("ci-log"); s.add_argument("target", help="a PR number, or main"); s.add_argument("--lines", type=int, default=80); s.set_defaults(f=cmd_ci_log)
    s = sub.add_parser("api-calls", help="top REST callers from the call log (#1605)"); s.add_argument("--hours", type=float, default=24); s.add_argument("--top", type=int, default=5); s.set_defaults(f=cmd_api_calls)
    a = p.parse_args()
    COMMAND["name"] = a.cmd
    if a.cmd in POLLING_COMMANDS:
        refuse_polling(a.cmd)
    a.f(a)


if __name__ == "__main__":
    try:
        main()
    except BrokenPipeError:
        pass
