#!/usr/bin/env python3
"""Write the master doc's progress board (a `.dc.html` artboard) from GitHub, and optionally the Cloud board.

Stdlib plus the `gh` CLI, REST only. A scheduled agent saves two boards from the master doc,
runs this, and publishes each file it writes when that board's data changed:

  python3 tools/progress_board.py --inventory E02-Inventory.dc.html --panel PANEL-Actions.dc.html \\
      --out PROG-Progress.dc.html [--current <the published copy>] \\
      [--cloud-out PROG-Cloud.dc.html [--cloud-current <the published copy>] [--cloud-repo OWNER/NAME]]

Cloud (founder, 30 Nov): paid Cloud features are built in a separate private repo. E02 marks a Cloud
component `<li class="cloud">`; GitHub tickets and PRs for Cloud work carry the label `cloud`.

What the main board counts (nothing is guessed):
  - Editor overhaul v2 components (the local IDs in E02's inventory; Cloud ones are left out, and the
    summary says how many moved to the Cloud board): shipped when a merged PR's title names the ID and
    that PR is not a kit-lane PR (lane:kit builds the parts; a component ships when another lane wires
    it into the editor); in review when an open PR's title names it; parts built when only merged kit
    PRs name it. "SH-1 to SH-6" in a title names all six.
  - Designer panel items (P0-1 ... P2-8 in PANEL-Actions): every ticket and PR whose title names one.
    Done when there is at least one and all are closed (tickets as completed, PRs merged); in progress
    while any is open; not started when none names it.
  - Tickets by lane: issues with a lane:<name> label, by status label. Closed as not planned is left
    out, and so is anything labelled `cloud` (from the squares, the open-bug and the merged-24h bars).

What the Cloud board (--cloud-out) counts:
  - Cloud components (E02's `class="cloud"` items), by the same PR-title rules, from this repo's PRs
    and, with --cloud-repo, that repo's PRs too.
  - Cloud tickets: this repo's issues labelled `cloud`, plus every issue in --cloud-repo (the whole repo
    is Cloud work, so no label is needed there).
  - Cloud work merged in 24 hours, per repo: this repo's PRs labelled `cloud` or naming a Cloud ID, and
    every PR merged in --cloud-repo.
  If --cloud-repo can't be read, the Cloud board says so in a note and counts this repo only; the run
  still succeeds.

Without --cloud-out the last line is `RESULT: wrote <path>` or `RESULT: unchanged` (the data hash
matches --current). With --cloud-out there is one line per file, main board first:
`RESULT: wrote <path>` or `RESULT: unchanged <path>`. Any error prints `ERROR: ...` and exits 1 without
writing either file: a short parse or a failed GitHub page of the main repo never publishes an empty board.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import html
import json
import math
import re
import subprocess
import sys
import urllib.error
import urllib.request
from typing import Callable, Iterable

REPO = "bradtestingorganization/inspa"
LANE_ORDER = ["platform", "engine", "editor", "kit", "drafts"]
MIN_INVENTORY = 100  # E02 lists 119; far fewer means the board's markup changed and the parse broke
MIN_PANEL_ITEMS = 15  # PANEL-Actions lists 23

BOARD_W = 1600
PAD = 40
INNER_W = BOARD_W - 2 * PAD
BOARD_H = 2340

# status -> (legend word per section kind is chosen by the section); colours are DS-Dark's tokens
STATUSES = ("done", "review", "progress", "todo", "blocked")
WORDS = {
    "overhaul": {"done": "Shipped", "review": "In review", "progress": "Parts built (kit)", "todo": "Not started"},
    "panel": {"done": "Done", "progress": "In progress", "todo": "Not started"},
    "tickets": {"done": "Closed", "review": "In review", "progress": "In progress", "todo": "To do", "blocked": "Blocked"},
}


class BoardError(Exception):
    pass


# ---------------------------------------------------------------- parsing the master doc

_GROUP_RE = re.compile(r'<span class="s-id">([A-Z]{2})</span><b[^>]*>([^<]+)</b>')
_ITEM_RE = re.compile(r'<li( class="cloud")?><span>([A-Z]{2})-(\d{1,2})</span>([^<]+)</li>')


def parse_inventory(text: str) -> list[dict]:
    """E02's inventory: [{key, name, items: [{id, label, cloud}]}] in the board's order.

    `<li class="cloud">` marks a Cloud component (built in the private Cloud repo): cloud is True.
    """
    names: dict[str, str] = {}
    for key, name in _GROUP_RE.findall(text):
        names.setdefault(key, html.unescape(name).strip())
    groups: dict[str, dict] = {}
    for cloud, key, num, label in _ITEM_RE.findall(text):
        g = groups.setdefault(key, {"key": key, "name": names.get(key, key), "items": []})
        cid = f"{key}-{int(num)}"
        if all(it["id"] != cid for it in g["items"]):
            g["items"].append({"id": cid, "label": html.unescape(label).strip(), "cloud": bool(cloud)})
    out = list(groups.values())
    total = sum(len(g["items"]) for g in out)
    if total < MIN_INVENTORY:
        raise BoardError(f"the inventory parsed to {total} components (expected about 119): has E02's markup changed?")
    return out


_PANEL_TOKEN_RE = re.compile(
    r'<span class="g">([^<]*)</span>'
    r'|<span class="m">(P([0-2])-(\d{1,2}))</span><span><b>([^<]+)</b>')
_GATE_RE = re.compile(r"<b>(\d{1,2})</b><b>([^<]+)</b><span>[^<]*</span><span>([^<]+)</span>")


def parse_panel(text: str) -> dict:
    """PANEL-Actions: {"items": [{id, tier, label}], "gates": [{n, name, items: [ids]}]}.

    An item's tier is the section it sits in (a "P0 · Now" row), not its ID: IDs stay stable when an
    item moves between tiers. Items before any P section fall back to their ID's tier.
    """
    items, section = [], None
    for m in _PANEL_TOKEN_RE.finditer(text):
        if m.group(1) is not None:
            head = html.unescape(m.group(1)).strip()
            sm = re.match(r"P([0-2])\b", head)
            section = f"P{sm.group(1)}" if sm else None
            continue
        pid, id_tier, label = m.group(2), m.group(3), m.group(5)
        if all(i["id"] != pid for i in items):
            items.append({"id": pid, "tier": section or f"P{id_tier}", "label": html.unescape(label).strip().rstrip(".")})
    if len(items) < MIN_PANEL_ITEMS:
        raise BoardError(f"the designer panel parsed to {len(items)} items (expected 23 or more): has PANEL-Actions' markup changed?")
    gates = []
    for n, name, refs in _GATE_RE.findall(text):
        ids, tier = [], None
        for part in re.split(r"\s*,\s*", html.unescape(refs).strip()):
            m = re.fullmatch(r"P([0-2])-(\d{1,2})", part)
            if m:
                tier = m.group(1)
                ids.append(part)
            elif re.fullmatch(r"\d{1,2}", part) and tier is not None:
                ids.append(f"P{tier}-{part}")  # "P0-1, 6" is P0-1 and P0-6
        gates.append({"n": int(n), "name": html.unescape(name).strip(), "items": ids})
    return {"items": items, "gates": gates}


# ---------------------------------------------------------------- reading titles

def ids_in_title(title: str, prefixes: Iterable[str]) -> set[str]:
    """Component IDs a title names, ranges included: "SH-1 to SH-6", "FR-2–7"."""
    pre = "|".join(sorted(set(prefixes)))
    if not pre:
        return set()
    found: set[str] = set()
    rng = re.compile(rf"\b({pre})-(\d{{1,2}})\s*(?:to|through|–|—|\.\.)\s*(?:\1-)?(\d{{1,2}})\b")
    for key, a, b in rng.findall(title):
        lo, hi = sorted((int(a), int(b)))
        if hi - lo <= 20:
            found.update(f"{key}-{n}" for n in range(lo, hi + 1))
    for key, n in re.findall(rf"\b({pre})-(\d{{1,2}})\b", title):
        found.add(f"{key}-{int(n)}")
    return found


def pitems_in_title(title: str) -> set[str]:
    return {f"P{a}-{b}" for a, b in re.findall(r"\bP([0-2])-(\d{1,2})\b", title)}


# ---------------------------------------------------------------- GitHub

def _gh_page(repo: str, page: int, run: Callable) -> list | None:
    """One page through the gh CLI; None when gh is refused (a session without access to the repo)."""
    res = run(["gh", "api", f"repos/{repo}/issues?state=all&per_page=100&page={page}"], capture_output=True, text=True)
    if res.returncode != 0:
        return None
    try:
        return json.loads(res.stdout)
    except json.JSONDecodeError as err:
        raise BoardError(f"GitHub page {page} was not JSON: {err}") from err


def _public_page(repo: str, page: int, opener: Callable) -> list:
    """One page from the public REST API, no token: the repo is public."""
    url = f"https://api.github.com/repos/{repo}/issues?state=all&per_page=100&page={page}"
    req = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json", "User-Agent": "inspa-progress-board"})
    try:
        with opener(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, OSError, json.JSONDecodeError) as err:
        raise BoardError(f"GitHub page {page} failed through gh and the public API: {err}") from err


def gh_issues(repo: str = REPO, run: Callable = subprocess.run, opener: Callable | None = None) -> list[dict]:
    """Every issue and PR (the issues endpoint lists both), all pages. Raises on any failed page.

    Uses the gh CLI; if gh is refused on the first page (a scheduled session with no access to the
    repo), reads the public REST API instead for every page.
    """
    opener = opener or urllib.request.urlopen
    out: list[dict] = []
    use_gh = True
    page = 1
    while True:
        batch = _gh_page(repo, page, run) if use_gh else None
        if batch is None:
            if use_gh and page > 1:
                raise BoardError(f"GitHub page {page} failed through gh")
            use_gh = False
            batch = _public_page(repo, page, opener)
        if not isinstance(batch, list):
            raise BoardError(f"GitHub page {page} was not a list")
        out.extend(batch)
        if len(batch) < 100:
            return out
        page += 1
        if page > 100:
            raise BoardError("more than 100 pages of issues: stopping")


def _labels(issue: dict) -> set[str]:
    return {lb["name"] if isinstance(lb, dict) else str(lb) for lb in issue.get("labels") or []}


def _lane(issue: dict) -> str | None:
    for name in _labels(issue):
        if name.startswith("lane:"):
            return name[5:]
    return None


def _is_pr(issue: dict) -> bool:
    return "pull_request" in issue


def _merged(issue: dict) -> bool:
    return bool((issue.get("pull_request") or {}).get("merged_at"))


def _counts_for_items(issue: dict) -> bool:
    """Left out: tickets closed as not planned, PRs closed without merging, the status issue."""
    if "company-status" in _labels(issue):
        return False
    if issue.get("state") == "closed":
        return _merged(issue) if _is_pr(issue) else issue.get("state_reason") != "not_planned"
    return True


# ---------------------------------------------------------------- the data

def _ref_key(ref: int | str) -> tuple[str, int]:
    """Sort key for refs: ints (this repo, main board) or "#12" / "inspa-cloud#3" strings (Cloud board)."""
    if isinstance(ref, int):
        return "", ref
    repo, _, n = ref.rpartition("#")
    return repo, int(n)


def _component_groups(groups: list[dict], sources: list[tuple[list[dict], Callable[[dict], int | str]]],
                      prefixes: Iterable[str]) -> list[dict]:
    """Component squares from PR titles: shipped when a merged non-kit PR names the ID, in review while an
    open PR names it, parts built when only merged kit PRs do. `sources` is [(issues, ref-of-issue)]."""
    shipped: dict[str, list] = {}
    review: dict[str, list] = {}
    parts: dict[str, list] = {}
    for issues, ref in sources:
        for it in issues:
            if not _is_pr(it):
                continue
            ids = ids_in_title(it.get("title") or "", prefixes)
            if not ids:
                continue
            if _merged(it):
                into = parts if _lane(it) == "kit" else shipped
                for i in ids:
                    into.setdefault(i, []).append(ref(it))
            elif it.get("state") == "open":
                for i in ids:
                    review.setdefault(i, []).append(ref(it))

    out = []
    for g in groups:
        cells = []
        for item in g["items"]:
            if item["id"] in shipped:
                st, refs = "done", shipped[item["id"]]
            elif item["id"] in review:
                st, refs = "review", review[item["id"]] + parts.get(item["id"], [])
            elif item["id"] in parts:
                st, refs = "progress", parts[item["id"]]
            else:
                st, refs = "todo", []
            cells.append({"id": item["id"], "label": item["label"], "status": st, "refs": sorted(refs, key=_ref_key)})
        out.append({"key": g["key"], "name": g["name"], "cells": cells})
    return out


def _only(inventory: list[dict], cloud: bool) -> list[dict]:
    """The inventory's local (cloud=False) or Cloud (cloud=True) items; groups left empty are dropped."""
    out = []
    for g in inventory:
        items = [it for it in g["items"] if bool(it.get("cloud")) == cloud]
        if items:
            out.append({**g, "items": items})
    return out


def _ticket_status(it: dict) -> str | None:
    """A ticket's square, from its labels; None for a ticket closed as not planned."""
    if it.get("state") == "closed" and it.get("state_reason") == "not_planned":
        return None
    labels = _labels(it)
    if it.get("state") == "closed":
        return "done"
    if labels & {"blocked", "needs-human", "parked"}:
        return "blocked"
    if "in-review" in labels:
        return "review"
    if "in-progress" in labels:
        return "progress"
    return "todo"


def _merged_since(it: dict, since: dt.datetime) -> bool:
    merged_at = (it.get("pull_request") or {}).get("merged_at")
    return bool(merged_at) and _parse_time(merged_at) >= since


def build_data(inventory: list[dict], panel: dict, issues: list[dict], now: dt.datetime) -> dict:
    """The main board: local components only; tickets and PRs labelled `cloud` are left out."""
    prefixes = [g["key"] for g in inventory]
    overhaul = _component_groups(_only(inventory, False), [(issues, lambda it: it["number"])], prefixes)

    named: dict[str, list[dict]] = {}
    for it in issues:
        if not _counts_for_items(it):
            continue
        for pid in pitems_in_title(it.get("title") or ""):
            named.setdefault(pid, []).append(it)
    item_status: dict[str, dict] = {}
    for item in panel["items"]:
        its = named.get(item["id"], [])
        if not its:
            st = "todo"
        elif all(i.get("state") == "closed" for i in its):
            st = "done"
        else:
            st = "progress"
        item_status[item["id"]] = {"id": item["id"], "label": item["label"], "status": st, "refs": sorted(i["number"] for i in its)}
    tiers = []
    for tier, name in (("P0", "P0 · Now"), ("P1", "P1 · Next"), ("P2", "P2 · Later")):
        cells = [item_status[i["id"]] for i in panel["items"] if i["tier"] == tier]
        if cells:
            tiers.append({"key": tier, "name": name, "cells": cells})
    gates = [{"n": g["n"], "name": g["name"], "cells": [item_status[i] for i in g["items"] if i in item_status]} for g in panel["gates"]]

    lanes: dict[str, list[dict]] = {}
    bugs: dict[str, int] = {}
    merged24: dict[str, int] = {}
    since = now - dt.timedelta(hours=24)
    for it in issues:
        lane = _lane(it)
        labels = _labels(it)
        if lane is None or labels & {"company-status", "cloud"}:
            continue
        if _is_pr(it):
            if _merged_since(it, since):
                merged24[lane] = merged24.get(lane, 0) + 1
            continue
        st = _ticket_status(it)
        if st is None:
            continue
        if it.get("state") == "open" and "bug" in labels:
            bugs[lane] = bugs.get(lane, 0) + 1
        lanes.setdefault(lane, []).append({"id": f"#{it['number']}", "label": it.get("title") or "", "status": st, "refs": [it["number"]]})
    lane_names = [ln for ln in LANE_ORDER if ln in lanes] + sorted(ln for ln in lanes if ln not in LANE_ORDER)
    tickets = [{"key": ln, "name": ln, "cells": sorted(lanes[ln], key=lambda c: c["refs"][0])} for ln in lane_names]
    bar_lanes = list(LANE_ORDER) + sorted((set(bugs) | set(merged24)) - set(LANE_ORDER))

    data = {
        "overhaul": overhaul,
        "panel": tiers,
        "gates": gates,
        "tickets": tickets,
        "bugs": [{"lane": ln, "n": bugs.get(ln, 0)} for ln in bar_lanes],
        "merged24": [{"lane": ln, "n": merged24.get(ln, 0)} for ln in bar_lanes],
    }
    n_cloud = sum(len(g["items"]) for g in _only(inventory, True))
    if n_cloud:  # only then, so a board with no Cloud components keeps its old data hash
        data["cloud_components"] = n_cloud
    return data


def _short(repo: str) -> str:
    return repo.rsplit("/", 1)[-1]


def build_cloud_data(inventory: list[dict], issues: list[dict], now: dt.datetime, repo: str = REPO,
                     cloud_issues: list[dict] | None = None, cloud_repo: str | None = None, note: str | None = None) -> dict:
    """The Cloud board: the inventory's Cloud components, Cloud tickets and Cloud PRs merged in 24 hours.

    This repo counts through PR titles (components) and the `cloud` label (tickets, merged PRs). Everything
    in --cloud-repo is Cloud work, so its issues and PRs count without a label. Refs are "#12" for this
    repo and "<cloud repo name>#3" for the Cloud repo, so equal numbers from the two never collide.
    """
    prefixes = [g["key"] for g in inventory]
    cloud_groups = _only(inventory, True)
    cloud_ids = {it["id"] for g in cloud_groups for it in g["items"]}
    here, there = _short(repo), _short(cloud_repo or "")
    sources = [(issues, lambda it: f"#{it['number']}")]
    if cloud_issues:
        sources.append((cloud_issues, lambda it: f"{there}#{it['number']}"))
    components = _component_groups(cloud_groups, sources, prefixes)

    since = now - dt.timedelta(hours=24)
    groups: list[tuple[str, list[dict], str, bool]] = [(here, issues, "#", True)]
    if cloud_issues is not None:
        groups.append((there, cloud_issues, f"{there}#", False))
    tickets, merged24 = [], []
    for name, its, pre, needs_label in groups:
        cells, merged = [], 0
        for it in its:
            labels = _labels(it)
            if "company-status" in labels:
                continue
            is_cloud = not needs_label or "cloud" in labels
            if _is_pr(it):
                names_cloud = bool(ids_in_title(it.get("title") or "", prefixes) & cloud_ids)
                if (is_cloud or names_cloud) and _merged_since(it, since):
                    merged += 1
                continue
            if not is_cloud:
                continue
            st = _ticket_status(it)
            if st is not None:
                ref = f"{pre}{it['number']}"
                cells.append({"id": ref, "label": it.get("title") or "", "status": st, "refs": [ref]})
        if cells:
            tickets.append({"key": name, "name": name, "cells": sorted(cells, key=lambda c: _ref_key(c["refs"][0]))})
        merged24.append({"lane": name, "n": merged})

    data = {"components": components, "tickets": tickets, "merged24": merged24, "repos": [here] + ([there] if cloud_repo else [])}
    if note:
        data["note"] = note
    return data


def _parse_time(s: str) -> dt.datetime:
    return dt.datetime.fromisoformat(s.replace("Z", "+00:00"))


def data_hash(data: dict) -> str:
    return hashlib.sha256(json.dumps(data, sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:20]


def tally(groups: list[dict]) -> tuple[int, int]:
    cells = [c for g in groups for c in g["cells"]]
    return sum(1 for c in cells if c["status"] == "done"), len(cells)


# ---------------------------------------------------------------- layout

def pack(groups: list[dict], width: int, height: int, pmax: int = 28, pmin: int = 8, gap: int = 2,
         head: int = 22, pad: int = 6, bgap: int = 10, min_block: int = 150, aspect: float = 2.4) -> dict:
    """Shelf-pack one block per group, every cell the same size, into width x height.

    Tries the biggest cell pitch first and returns the first that fits:
    {"pitch", "cell", "height", "blocks": [{x, y, w, h, cols, group}]}.
    """
    for p in range(pmax, pmin - 1, -1):
        blocks, x, y, shelf = [], 0, 0, 0
        maxcols = max(1, (width - 2 * pad + gap) // p)
        fits = True
        for g in groups:
            n = max(1, len(g["cells"]))
            cols = max(1, math.ceil(math.sqrt(n * aspect)), math.ceil((min_block - 2 * pad + gap) / p))
            cols = min(cols, maxcols, max(n, math.ceil((min_block - 2 * pad + gap) / p)))
            rows = math.ceil(n / cols)
            bw = cols * p - gap + 2 * pad
            bh = head + rows * p - gap + pad
            if x > 0 and x + bw > width:
                x, y, shelf = 0, y + shelf + bgap, 0
            if bw > width:
                fits = False
                break
            blocks.append({"x": x, "y": y, "w": bw, "h": bh, "cols": cols, "group": g})
            x += bw + bgap
            shelf = max(shelf, bh)
        total = y + shelf
        if fits and total <= height:
            return {"pitch": p, "cell": p - gap, "height": total, "blocks": blocks, "pad": pad, "head": head, "gap": gap}
    raise BoardError(f"{sum(len(g['cells']) for g in groups)} cells don't fit in {width}x{height} even at {pmin}px")


def cell_positions(layout: dict) -> list[tuple[int, int, int, dict]]:
    """(x, y, size, cell) for every cell, in board-section coordinates."""
    out = []
    p, s, pad, head = layout["pitch"], layout["cell"], layout["pad"], layout["head"]
    for b in layout["blocks"]:
        for i, c in enumerate(b["group"]["cells"]):
            r, col = divmod(i, b["cols"])
            out.append((b["x"] + pad + col * p, b["y"] + head + r * p, s, c))
    return out


# ---------------------------------------------------------------- markup

def e(s: object) -> str:
    return html.escape(str(s), quote=True)


def _refs(refs: list[int | str]) -> str:
    """" (#1, #2)" for a tooltip; string refs ("#3", "inspa-cloud#4") are already formatted."""
    shown = [f"#{n}" if isinstance(n, int) else n for n in refs[:6]]
    return (" (" + ", ".join(shown) + (" …" if len(refs) > 6 else "") + ")") if refs else ""


def render_section(kind: str, groups: list[dict], width: int, height: int, pmax: int) -> str:
    layout = pack(groups, width, height, pmax=pmax)
    words = WORDS[kind]
    parts = [f'<div style="position: relative; width: {width}px; height: {height}px">']
    for b in layout["blocks"]:
        g = b["group"]
        done = sum(1 for c in g["cells"] if c["status"] == "done")
        parts.append(
            f'<div class="pg-blk" style="left: {b["x"]}px; top: {b["y"]}px; width: {b["w"]}px; height: {b["h"]}px">'
            f'<span class="pg-bh"><b>{e(g["name"])}</b><span>{done}/{len(g["cells"])}</span></span></div>')
    for x, y, s, c in cell_positions(layout):
        tip = f'{c["id"]} {c["label"]}: {words.get(c["status"], c["status"])}{_refs(c["refs"])}' if kind != "tickets" else \
            f'{c["id"]} {c["label"]}: {words.get(c["status"], c["status"])}'
        parts.append(f'<span class="pg-c pg-{c["status"]}" role="img" aria-label="{e(tip)}" title="{e(tip)}" '
                     f'style="left: {x}px; top: {y}px; width: {s}px; height: {s}px"></span>')
    parts.append("</div>")
    return "".join(parts)


def legend(kind: str) -> str:
    return '<div class="pg-leg">' + "".join(
        f'<span><i class="pg-k pg-{st}"></i>{e(w)}</span>' for st, w in WORDS[kind].items()) + "</div>"


def pct(done: int, total: int) -> str:
    return f"{(100.0 * done / total):.1f}%" if total else "0%"


def bars(rows: list[dict], kind: str) -> str:
    top = max([r["n"] for r in rows] + [1])
    out = ['<div class="pg-bars">']
    for r in rows:
        w = round(100 * r["n"] / top, 2)
        out.append(f'<span class="pg-bl">{e(r["lane"])}</span><span class="pg-bt"><i class="pg-{kind}" style="width: {w}%"></i></span>'
                   f'<span class="pg-bn">{r["n"]}</span>')
    out.append("</div>")
    return "".join(out)


CSS = """body{margin:0}
a{color:#93a8ff}a:hover{color:#f2f0ea}
.pg{--paper:#211f1c;--raised:#292724;--canvas:#141311;--line:#36342f;--line-strong:#4a4740;--fill-on:#403d37;--ink:#f2f0ea;--ink-2:#cdc9be;--muted:#a29d90;--ok:#5fcf8f;--warn:#e8a93f;--danger:#ff8a80;box-sizing:border-box;background:var(--paper);color:var(--ink);font-family:'Instrument Sans',system-ui,sans-serif;display:flex;flex-direction:column;gap:22px}
.pg h1{margin:0;font-size:44px;line-height:50px;font-weight:600;letter-spacing:-0.02em}
.pg h1 em{font-family:'Instrument Serif',serif;font-weight:400;font-style:italic}
.pg h2{margin:0;font-size:19px;line-height:24px;font-weight:600}
.pg h2 .n{font-family:'IBM Plex Mono',monospace;font-weight:500;color:var(--ink-2)}
.pg-kick{font-size:12px;line-height:16px;letter-spacing:0.06em;text-transform:uppercase;color:var(--muted)}
.pg-lede{margin:0;max-width:72ch;font-size:15px;line-height:22px;color:var(--ink-2)}
.pg-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px}
.pg-stat{display:flex;flex-direction:column;gap:4px;padding:16px 18px;border-radius:10px;background:var(--raised);box-shadow:inset 0 0 0 1px var(--line)}
.pg-stat b{font-size:34px;line-height:38px;font-weight:600;letter-spacing:-0.02em}
.pg-stat span{font-size:13px;line-height:18px;color:var(--ink-2)}
.pg-sec{display:flex;flex-direction:column;gap:10px}
.pg-sh{display:flex;align-items:baseline;gap:16px;flex-wrap:wrap}
.pg-leg{display:flex;gap:14px;margin-left:auto;font-size:12px;color:var(--ink-2)}
.pg-leg span{display:inline-flex;align-items:center;gap:6px}
.pg-k{display:inline-block;width:12px;height:12px;border-radius:2px;box-sizing:border-box}
.pg-blk{position:absolute;box-sizing:border-box;border-radius:6px;background:var(--canvas);box-shadow:inset 0 0 0 1px var(--line)}
.pg-bh{position:absolute;left:6px;right:6px;top:4px;display:flex;gap:6px;font-size:11.5px;line-height:15px;white-space:nowrap;overflow:hidden}
.pg-bh b{font-weight:600;overflow:hidden;text-overflow:ellipsis}
.pg-bh span{margin-left:auto;font-family:'IBM Plex Mono',monospace;font-size:10.5px;color:var(--muted)}
.pg-c{position:absolute;box-sizing:border-box;border-radius:2px}
.pg-done{background:var(--ok)}
.pg-review{background:repeating-linear-gradient(135deg,var(--ok) 0 3px,var(--canvas) 3px 5px);box-shadow:inset 0 0 0 1px var(--ok)}
.pg-progress{background:var(--warn)}
.pg-todo{background:var(--fill-on)}
.pg-blocked{background:transparent;box-shadow:inset 0 0 0 2px var(--danger)}
.pg-row{display:grid;gap:24px}
.pg-gates{display:grid;grid-template-columns:24px minmax(0,1fr) auto;column-gap:10px;row-gap:0;font-size:12.5px;line-height:18px}
.pg-gates > *{padding:6px 0;border-top:1px solid var(--line);display:flex;align-items:center;gap:4px;min-width:0}
.pg-gates b{font-weight:600}
.pg-gates .m{font-family:'IBM Plex Mono',monospace;font-size:11px;color:var(--ink-2)}
.pg-chip{display:inline-flex;align-items:center;gap:5px;padding:0 6px;height:20px;border-radius:4px;background:var(--canvas);font-family:'IBM Plex Mono',monospace;font-size:10.5px;color:var(--ink-2)}
.pg-chip i{display:inline-block;width:9px;height:9px;border-radius:2px;box-sizing:border-box}
.pg-bars{display:grid;grid-template-columns:70px minmax(0,1fr) 34px;column-gap:10px;row-gap:8px;align-items:center;font-size:12.5px}
.pg-bl{color:var(--ink-2)}
.pg-bt{height:12px;border-radius:3px;background:var(--canvas);overflow:hidden;display:block}
.pg-bt i{display:block;height:12px;border-radius:0 3px 3px 0}
.pg-bt .pg-bug{background:var(--warn)}
.pg-bt .pg-mrg{background:var(--ok)}
.pg-bn{font-family:'IBM Plex Mono',monospace;font-size:12px;text-align:right}
.pg-todo-list{display:grid;grid-template-columns:34px minmax(0,1fr);column-gap:12px;row-gap:6px;font-family:'IBM Plex Mono',monospace;font-size:11px;line-height:16px;color:var(--ink-2)}
.pg-todo-list b{color:var(--ink);font-weight:500}
.pg-foot{margin:0;font-size:12px;line-height:18px;color:var(--muted)}"""


def render(data: dict, now: dt.datetime, digest: str) -> str:
    ov_done, ov_total = tally(data["overhaul"])
    pn_done, pn_total = tally(data["panel"])
    tk_done, tk_total = tally(data["tickets"])
    merged = sum(r["n"] for r in data["merged24"])
    stamp = now.strftime("%d %b %Y, %H:%M UTC").lstrip("0")

    gate_rows = []
    for g in data["gates"]:
        chips = "".join(f'<span class="pg-chip"><i class="pg-{c["status"]}"></i>{e(c["id"])}</span>' for c in g["cells"]) or '<span class="m">-</span>'
        gate_rows.append(f'<span class="m">{g["n"]}</span><span><b>{e(g["name"])}</b></span><span>{chips}</span>')

    still = []
    for g in data["overhaul"]:
        left = [c["id"] for c in g["cells"] if c["status"] != "done"]
        if left:
            still.append(f'<b>{e(g["key"])}</b><span>{e(", ".join(left))}</span>')
    still_n = sum(1 for g in data["overhaul"] for c in g["cells"] if c["status"] != "done")

    ov_text = f"of the editor overhaul's {ov_total} components shipped ({ov_done})."
    n_cloud = data.get("cloud_components", 0)
    if n_cloud:
        ov_text = (f"of the editor overhaul's {ov_total} local components shipped ({ov_done}). "
                   + (f"{n_cloud} Cloud components are" if n_cloud != 1 else "1 Cloud component is")
                   + " tracked on the Cloud board.")
    stats = [
        (pct(ov_done, ov_total), ov_text),
        (f"{pn_done} of {pn_total}", "designer panel items done: P0, P1 and P2."),
        (pct(tk_done, tk_total), f"of {tk_total} tickets closed, across every lane ({tk_done})."),
        (str(merged), "PRs merged in the last 24 hours."),
    ]

    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="progress-data" content="{digest}">
<title>inspa build progress</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@400;500;600;700&amp;family=Instrument+Serif:ital@0;1&amp;family=IBM+Plex+Mono:wght@400;500&amp;display=swap">
<style>
{CSS}
</style>
</helmet>
<div class="pg" style="width: {BOARD_W}px; height: {BOARD_H}px; padding: {PAD}px">
<header style="display: flex; flex-direction: column; gap: 10px">
<span class="pg-kick">start here · progress · counted from GitHub, {e(stamp)}</span>
<h1>Where the build <em>is</em></h1>
<p class="pg-lede">Every square is one thing this doc asks for. Green is shipped, hatched green is in review, amber is under way, grey hasn't started, a red ring is blocked. Hover a square for its name and the tickets or PRs behind it.</p>
</header>
<div class="pg-stats">{"".join(f'<div class="pg-stat"><b>{e(a)}</b><span>{e(b)}</span></div>' for a, b in stats)}</div>
<section class="pg-sec" aria-label="Editor overhaul components">
<div class="pg-sh"><h2>Editor overhaul v2, components shipped: <span class="n">{pct(ov_done, ov_total)} ({ov_done}/{ov_total})</span></h2>{legend("overhaul")}</div>
{render_section("overhaul", data["overhaul"], INNER_W, 300, 40)}
</section>
<div class="pg-row" style="grid-template-columns: 700px minmax(0, 1fr)">
<section class="pg-sec" aria-label="Designer panel items">
<div class="pg-sh"><h2>Designer panel items: <span class="n">{pct(pn_done, pn_total)} ({pn_done}/{pn_total})</span></h2>{legend("panel")}</div>
{render_section("panel", data["panel"], 700, 150, 34)}
</section>
<section class="pg-sec" aria-label="Ditch-Figma gate">
<div class="pg-sh"><h2>The ditch-Figma gate: <span class="n">the items behind each test</span></h2></div>
<div class="pg-gates">{"".join(gate_rows)}</div>
</section>
</div>
<section class="pg-sec" aria-label="Tickets by lane">
<div class="pg-sh"><h2>Tickets by lane, closed: <span class="n">{pct(tk_done, tk_total)} ({tk_done}/{tk_total})</span></h2>{legend("tickets")}</div>
{render_section("tickets", data["tickets"], INNER_W, 600, 38)}
</section>
<div class="pg-row" style="grid-template-columns: 340px 340px minmax(0, 1fr)">
<section class="pg-sec" aria-label="Open bugs by lane"><h2>Open bugs by lane</h2>{bars(data["bugs"], "bug")}</section>
<section class="pg-sec" aria-label="Merged in the last 24 hours"><h2>Merged, last 24 hours</h2>{bars(data["merged24"], "mrg")}</section>
<section class="pg-sec" aria-label="Overhaul components still to build"><h2>Overhaul components still to build <span class="n">({still_n})</span></h2><div class="pg-todo-list">{"".join(still) or "<b>-</b><span>none</span>"}</div></section>
</div>
<p class="pg-foot">Counted from GitHub, not from using the app. An overhaul component counts as shipped when a merged PR's title names its ID (IDs began 29 Nov 2026, so earlier work isn't counted). A panel item is done when every ticket and PR naming it is closed. Tickets are counted by their labels. The progress agent rewrites this board every hour, so edits made here are replaced.</p>
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{{"$preview":{{"width":{BOARD_W},"height":{BOARD_H}}}}}'>
class Component extends DCLogic {{
renderVals() {{
return {{}};
}}
}}
</script>
</body>
</html>
"""


CLOUD_W = BOARD_W
CLOUD_H = 1400
CLOUD_CSS = """.pg-note{margin:0;padding:10px 14px;border-radius:8px;background:var(--raised);box-shadow:inset 0 0 0 1px var(--warn);font-size:13px;line-height:19px;color:var(--ink)}
.pg-cloud .pg-bars{grid-template-columns:120px minmax(0,1fr) 34px}"""


def render_cloud(data: dict, now: dt.datetime, digest: str) -> str:
    """The Cloud board: same markup conventions as render(), its own size and data hash."""
    cp_done, cp_total = tally(data["components"])
    cp_review = sum(1 for g in data["components"] for c in g["cells"] if c["status"] == "review")
    tk_done, tk_total = tally(data["tickets"])
    merged = sum(r["n"] for r in data["merged24"])
    stamp = now.strftime("%d %b %Y, %H:%M UTC").lstrip("0")
    repos = " and ".join(data["repos"])

    still = []
    for g in data["components"]:
        left = [c["id"] for c in g["cells"] if c["status"] != "done"]
        if left:
            still.append(f'<b>{e(g["key"])}</b><span>{e(", ".join(left))}</span>')
    still_n = sum(1 for g in data["components"] for c in g["cells"] if c["status"] != "done")

    stats = [
        (pct(cp_done, cp_total), f"of the {cp_total} Cloud components shipped ({cp_done})."),
        (str(cp_review), "Cloud components in review."),
        (pct(tk_done, tk_total), f"of {tk_total} Cloud tickets closed ({tk_done})."),
        (str(merged), "Cloud PRs merged in the last 24 hours."),
    ]
    note = f'<p class="pg-note">{e(data["note"])}</p>' if data.get("note") else ""

    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="progress-data" content="{digest}">
<title>inspa Cloud progress</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@400;500;600;700&amp;family=Instrument+Serif:ital@0;1&amp;family=IBM+Plex+Mono:wght@400;500&amp;display=swap">
<style>
{CSS}
{CLOUD_CSS}
</style>
</helmet>
<div class="pg pg-cloud" style="width: {CLOUD_W}px; height: {CLOUD_H}px; padding: {PAD}px">
<header style="display: flex; flex-direction: column; gap: 10px">
<span class="pg-kick">progress · inspa Cloud · counted from GitHub ({e(repos)}), {e(stamp)}</span>
<h1>Where <em>Cloud</em> is</h1>
<p class="pg-lede">The paid Cloud features, built in the private Cloud repo. Every square is one Cloud component or ticket. Green is shipped, hatched green is in review, amber is under way, grey hasn't started, a red ring is blocked. Hover a square for its name and the tickets or PRs behind it.</p>
</header>
{note}<div class="pg-stats">{"".join(f'<div class="pg-stat"><b>{e(a)}</b><span>{e(b)}</span></div>' for a, b in stats)}</div>
<section class="pg-sec" aria-label="Cloud components">
<div class="pg-sh"><h2>Cloud components shipped: <span class="n">{pct(cp_done, cp_total)} ({cp_done}/{cp_total})</span></h2>{legend("overhaul")}</div>
{render_section("overhaul", data["components"], INNER_W, 200, 40)}
</section>
<section class="pg-sec" aria-label="Cloud tickets">
<div class="pg-sh"><h2>Cloud tickets, closed: <span class="n">{pct(tk_done, tk_total)} ({tk_done}/{tk_total})</span></h2>{legend("tickets")}</div>
{render_section("tickets", data["tickets"], INNER_W, 400, 38)}
</section>
<div class="pg-row" style="grid-template-columns: 520px minmax(0, 1fr)">
<section class="pg-sec" aria-label="Cloud work merged in the last 24 hours"><h2>Cloud work merged, last 24 hours</h2>{bars(data["merged24"], "mrg")}</section>
<section class="pg-sec" aria-label="Cloud components still to build"><h2>Cloud components still to build <span class="n">({still_n})</span></h2><div class="pg-todo-list">{"".join(still) or "<b>-</b><span>none</span>"}</div></section>
</div>
<p class="pg-foot">Counted from GitHub, not from using the app. A Cloud component is one the master doc's inventory marks as Cloud; it counts as shipped when a merged PR's title (in either repo) names its ID. Cloud tickets are this repo's issues labelled cloud plus every issue in the Cloud repo. The progress agent rewrites this board every hour, so edits made here are replaced.</p>
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{{"$preview":{{"width":{CLOUD_W},"height":{CLOUD_H}}}}}'>
class Component extends DCLogic {{
renderVals() {{
return {{}};
}}
}}
</script>
</body>
</html>
"""


_HASH_RE = re.compile(r'<meta name="progress-data" content="([0-9a-f]+)">')


def current_hash(path: str | None) -> str | None:
    if not path:
        return None
    try:
        with open(path, encoding="utf-8") as f:
            m = _HASH_RE.search(f.read())
    except FileNotFoundError:
        return None
    return m.group(1) if m else None


def main(argv: list[str] | None = None, fetch: Callable[[str], list[dict]] = gh_issues, now: dt.datetime | None = None) -> int:
    ap = argparse.ArgumentParser(description="Write the master doc's progress board (and optionally the Cloud board) from GitHub.")
    ap.add_argument("--inventory", required=True, help="E02-Inventory.dc.html, saved from the master doc")
    ap.add_argument("--panel", required=True, help="PANEL-Actions.dc.html, saved from the master doc")
    ap.add_argument("--out", required=True, help="where to write PROG-Progress.dc.html")
    ap.add_argument("--current", help="the published PROG-Progress.dc.html, if any: an equal data hash means unchanged")
    ap.add_argument("--repo", default=REPO)
    ap.add_argument("--cloud-out", help="also write the Cloud board here")
    ap.add_argument("--cloud-current", help="the published Cloud board, if any: an equal data hash means unchanged")
    ap.add_argument("--cloud-repo", help="OWNER/NAME of the private Cloud repo: its PRs and issues count on the Cloud board")
    a = ap.parse_args(argv)
    now = now or dt.datetime.now(dt.timezone.utc)
    try:
        with open(a.inventory, encoding="utf-8") as f:
            inventory = parse_inventory(f.read())
        with open(a.panel, encoding="utf-8") as f:
            panel = parse_panel(f.read())
        issues = fetch(a.repo)
        data = build_data(inventory, panel, issues, now)
        digest = data_hash(data)
        page = render(data, now, digest)  # renders (and packs) even when unchanged, so layout errors surface
        cloud = None
        if a.cloud_out:
            cloud_issues, note = None, None
            if a.cloud_repo:
                try:
                    cloud_issues = fetch(a.cloud_repo)
                except BoardError as err:  # the Cloud repo is private: say so on the board, don't fail the run
                    note = f"Couldn't read {a.cloud_repo}, so this board counts only {a.repo}: {err}"
            cdata = build_cloud_data(inventory, issues, now, a.repo, cloud_issues, a.cloud_repo, note)
            cdigest = data_hash(cdata)
            cloud = (cdata, cdigest, render_cloud(cdata, now, cdigest))
    except (BoardError, OSError) as err:
        print(f"ERROR: {err}")
        return 1
    ov, pn, tk = tally(data["overhaul"]), tally(data["panel"]), tally(data["tickets"])
    print(f"overhaul {ov[0]}/{ov[1]} · panel {pn[0]}/{pn[1]} · tickets {tk[0]}/{tk[1]} · data {digest}")
    if cloud is None:
        if current_hash(a.current) == digest:
            print("RESULT: unchanged")
            return 0
        with open(a.out, "w", encoding="utf-8") as f:
            f.write(page)
        print(f"RESULT: wrote {a.out}")
        return 0
    cdata, cdigest, cpage = cloud
    cp, ct = tally(cdata["components"]), tally(cdata["tickets"])
    print(f"cloud components {cp[0]}/{cp[1]} · cloud tickets {ct[0]}/{ct[1]} · merged 24h {sum(r['n'] for r in cdata['merged24'])}"
          f" · data {cdigest}" + (" · note: Cloud repo unreadable" if cdata.get("note") else ""))
    results = []
    for path, current, dg, body in ((a.out, a.current, digest, page), (a.cloud_out, a.cloud_current, cdigest, cpage)):
        if current_hash(current) == dg:
            results.append(f"RESULT: unchanged {path}")
            continue
        with open(path, "w", encoding="utf-8") as f:
            f.write(body)
        results.append(f"RESULT: wrote {path}")
    print("\n".join(results))
    return 0


if __name__ == "__main__":
    sys.exit(main())
