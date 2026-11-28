---
name: status-report
description: Rewrite one lane's section of the pinned inspa status issue so whoever wakes up sees where things are. The last step of every orchestrator run; also run it on request.
---

# Status report (one lane)

Gather, for your lane:
- PRs merged in the last 24 h: `python3 tools/board.py merged --lane <lane>`.
- Open PRs and their CI: `python3 tools/board.py pr-list --lane <lane>`.
- Next claimable tickets: `python3 tools/board.py list --lane <lane>` (first 3).
- Tickets labelled `needs-human` in your lane: `python3 tools/board.py held --lane <lane>`.
- main's `check` status: `gh api repos/bradtestingorganization/inspa/commits/main/check-runs -q '.check_runs[] | select(.name=="check") | .conclusion'`.

Write it with `python3 tools/board.py status-lane <lane> --text "..."`, at most 12 lines:
```
**Merged (24 h):** #12 Protocol package with overlay schemas, #14 ...
**Open:** #18 (CI green, waiting QA), #19 (sent back: lint)
**Next:** #21 Event socket, #22 ...
**Needs you:** #23: which domain for review links? (one line each, or "nothing")
**Notes:** anything surprising from this run, in one or two sentences.
```
