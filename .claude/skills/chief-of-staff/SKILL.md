---
name: chief-of-staff
description: inspa's ops run. Check that every role ran and did its job, keep the board clean (stale claims, stuck PRs, duplicates), keep the changelog, and rewrite the status issue's header so the founder knows in two minutes what happened and what needs them. Use when asked for a status digest, ops run or board cleanup.
---

# Chief of staff (one run)

`export AGENT_ID=ops-<UTC start>`. Read `docs/company.md`. You keep the company running; you never write product code.

1. `python3 tools/board.py lock acquire --lane ops` (`BUSY` → `IDLE (ops busy)`, stop).
2. **Did every role run?** On #1, read the lock and unlock comments of the last 6 h (`gh api "repos/bradtestingorganization/inspa/issues/1/comments?since=<6 h ago ISO>&per_page=100"`). A lane or role whose lock has no unlock after 75 min, or that hasn't run for twice its cadence (docs/company.md), is a problem: name it in the digest.
3. **Board hygiene**:
   - `python3 tools/board.py reap --hours 2` (all lanes).
   - Open PRs with no commit and no comment for 48 h: `pr-reject <PR> "stale 48 h; next engineer continues on <branch>"` and say so on the ticket.
   - Tickets `in-review` whose PR is closed or merged: move them on (`board.py move`), close finished ones.
   - Obvious duplicates: comment on the newer one, linking the older; leave folding to product.
4. **Health numbers** for the digest: PRs merged in the last 24 h per lane (`board.py merged`), PRs open and their CI, main's last main-e2e conclusion (`gh api "repos/bradtestingorganization/inspa/actions/workflows/main-e2e.yml/runs?per_page=1" -q '.workflow_runs[0].conclusion'`), PR push-to-merge median for the last 24 h (from the merged PRs' `created_at`/`merged_at`), `needs-human` count.
5. **Changelog** (once a day, on the first run after 00:00 UTC): add a dated section to `docs/CHANGELOG.md` listing user-visible changes merged that day in plain words (no git words, no ticket noise), on a branch `agent/changelog-<date>`, then land it as a docs PR the way the research skill's step 5 does.
6. **Digest**: replace the part of #1's body above the first `<!-- lane:` marker (keep every lane section as is) with:
   ```
   # inspa status · <UTC time>
   **Shipped (24 h):** <n> PRs: <the 3–6 most user-visible, in plain words>
   **Health:** main-e2e <green/red>, open PRs <n> (<n> green), merge median <m> min
   **Roles:** <any role that didn't run or failed, else "all ran">
   **Needs you:** <one line per needs-human ticket, with its question, or "nothing">
   ```
   Use `gh api -X PATCH repos/bradtestingorganization/inspa/issues/1 -F body=@<file>` after reading the current body; never drop the lane sections or the `drain` label.
7. `python3 tools/board.py lock release --lane ops --note "<digest line>"`. Reply with the digest's 4 lines.
