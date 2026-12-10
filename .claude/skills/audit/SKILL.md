---
name: audit
description: Audit inspa's shipped features against the master doc by running the real app on main, scoring a rotating slice of boards Built / Partial / Missing / Broken with screenshots, and filing bugs. Read-only on code and on the master doc (product folds the results in). Use when asked to "audit", "bug bash" or "check what's really built".
---

# Audit (one run)

Read `MASTER_DOC` and `BUDGET_MIN` (default 50) from your prompt. Read `docs/company.md`. You never write product code and never write the master doc: you report, and product decides. `export AGENT_ID=audit-<UTC start>`.

## 0. Setup
1. Clone or fetch `bradtestingorganization/inspa`, `git checkout -q --detach origin/main`, `npm ci --no-audit --no-fund`, `npm run build`.
2. `python3 tools/board.py lock acquire --lane audit` → `BUSY`: reply `IDLE (audit busy)` and stop.

## 1. Pick this run's slice
List the master doc's boards (`project/canvas.json`; skip CF-* and W0*, which are Cloud). Read `project/PM-Audit.dc.html` if it exists and pick the **3 boards audited longest ago** (never audited first; the V3 boards and E03–E16 before the rest). Read those boards, plus `Decisions` and `Terms`.

## 2. Run the real thing
Start the demo on main with the fake agent, on a free port: `cd examples/invoices && INSPA_AGENT=fake node ../../packages/cli/bin/inspa.js --no-open` (read its output for the URL). Drive it with a Playwright script in your scratchpad (Chromium is pre-installed; `require('playwright')` works). For each component ID on the slice's boards:
- Find it in the UI and do what the board says it does (click, type, drag, keyboard, both themes).
- Screenshot it at deviceScaleFactor 2. Compare with the board's drawing and words.
- Verdict: **Built** (matches), **Partial** (exists, missing states or behaviour, say which), **Missing** (not in the UI), **Broken** (errors, wrong result, console errors, jank you can see).
- Also note what a first-time user would trip over even if the board doesn't mention it: confusing words, dead ends, slow steps, layout breaks.
Stop the server when done. No servers left running.

## 3. Report
1. Publish screenshots: `python3 tools/polish_evidence.py` publishes to the polish-evidence branch (read its `-h`); link them.
2. One issue for the run, outside the claim queue (no `todo` label): write the body to a file, then `gh api repos/bradtestingorganization/inspa/issues -f title="Audit <date>: <boards>" -F body=@<file> -f "labels[]=audit" -f "labels[]=lane:<lane that owns most of the slice>"`. Body: a table per board (ID | verdict | evidence link | note), then "First-time user" notes. Product reads it and closes it.
3. For each **Broken** item, a `bug` ticket in the owning lane (`docs/ownership.md`): exact steps, expected (board quote), actual, screenshot, P1 if it breaks a core flow (open project, pick screen, select, edit, run agent, see result, ship), else P2. Search open tickets first; comment there instead of duplicating.
4. Missing and Partial are product's call: list them in the audit issue only.

## 4. Wrap up
`python3 tools/board.py lock release --lane audit --note "<boards, counts per verdict, bugs filed>"`. Reply with 2–4 lines: boards audited, counts per verdict, bugs filed.
