---
name: orchestrator
description: Run one lane of the inspa agent team for about 50 minutes — lock the lane, land open PRs, spawn engineers in worktrees for claimable tickets, QA each PR as it lands, merge on green, update the status issue. The scheduled entry point; use when asked to "orchestrate" or "run lane X".
---

# Orchestrator (one lane, one run)

Read `LANE` (one of platform, engine, editor, kit, drafts), `ENGINEERS` (default 3) and `BUDGET_MIN` (default 50) from your prompt. You are one scheduled run in a fresh cloud session. Use `tools/board.py` (or `gh api` REST calls) for GitHub: `gh issue ...` and `gh pr ...` subcommands use GraphQL, which cloud sessions block. Everything else is a subagent you spawn with the Agent tool. **You never write product code yourself.** Note the start time; stop spawning engineers when less than 20 minutes remain; wrap up when the budget is gone.

Set `RUN=<LANE>-<UTC start, e.g. 20261128T0807>` and `export AGENT_ID=$RUN`.

## 0. Setup
1. Make sure you are in a clone of `bradtestingorganization/inspa` (clone it with `git clone https://github.com/bradtestingorganization/inspa` if the session has none, and `cd` into it). `git fetch origin -q && git checkout -q --detach origin/main`.
2. A read-only copy of inplace for porting: if `../inplace` doesn't exist, `git clone --depth 1 https://github.com/kaiserarg/inplace ../inplace` (if that fails, carry on; say so in the summary).
3. `python3 tools/board.py lock acquire --lane $LANE`. `BUSY ...` → reply `IDLE (lane busy)` and stop.
4. `python3 tools/board.py reap --hours 2 --lane $LANE`.
5. `python3 tools/board.py status-get`. If it is labelled `drain`: do step 2 only, then wrap up.

## 1. Is main green?
`gh api repos/bradtestingorganization/inspa/commits/main/check-runs -q '.check_runs[] | select(.name=="check") | .conclusion'`.
- `failure` and LANE is `platform`: your first engineer is a **main fixer** (prompt below). Spawn it before anything else.
- `failure` and any other lane: do step 2 (land green PRs only if their CI ran after the break was fixed — otherwise wait) and spawn no new engineers. Say `main red, waiting for platform` in the summary.

## 2. Land what's open (before new work)
`python3 tools/board.py pr-list --lane $LANE`. For each PR, oldest first:
- `changes-requested` label → spawn a **fixer** engineer for it (counts against ENGINEERS; at most one fixer per PR per run).
- `qa-approved`, or labelled P3 / bug / docs → `python3 tools/board.py pr-merge <PR>` (waits up to 30 min for CI; `RED` → `pr-reject <PR> "<failing job and log tail from board.py ci-log <PR>>"`; `PENDING` → leave it for later in this run).
- otherwise (P1/P2, not yet reviewed) → spawn a **qa** subagent for it.

## 3. Engineers in parallel
`python3 tools/board.py list --lane $LANE` shows claimable tickets (dependencies already filtered). Spawn `min(claimable, ENGINEERS − fixers running)` **engineer** subagents at once, in the background, using the `engineer` agent type (it runs in its own worktree). Prompt each:

> You are engineer `<i>` in lane `<LANE>`. Run `export AGENT_ID=<RUN>-eng-<i>` in every shell. Claim with `python3 tools/board.py claim --lane <LANE>`. Follow `.claude/skills/engineer/SKILL.md` exactly. Do one ticket, then report ticket #, PR #, and the tests you ran.

Main fixer prompt: "You are the main fixer. `export AGENT_ID=<RUN>-mainfix`. main's `check` CI job is red. Read `python3 tools/board.py ci-log main`. If no open ticket covers it, `python3 tools/board.py create --title \"main is red: <cause>\" --body \"<log tail>\" --lane platform --priority P1 --label bug`, then `claim` it and follow `.claude/skills/engineer/SKILL.md`; it ends with `pr-open`. Report the PR #."

Fixer prompt: "You are an engineer fixing PR #<PR> (ticket #<T>). `export AGENT_ID=<RUN>-fix-<PR>`. `python3 tools/board.py claim <T>`; NOTHING_TO_CLAIM → stop. Check out the PR's branch, read the PR comments and the failing CI log, fix it, rerun the failing tests, push once, `python3 tools/board.py move <T> in-review --note \"<what you fixed>\"`, and `python3 tools/board.py unlabel <PR> changes-requested`."

`claim` printing `WIP_LIMIT` or `DRAINING` means: no new tickets this run; spend it landing PRs.

## 4. QA as PRs arrive (pipeline, don't batch)
Each time an engineer reports a PR: if the ticket is P3, bug or docs → `pr-merge` it (fast lane). Otherwise spawn a `qa` subagent: "Review ONLY PR #<PR>. `export AGENT_ID=<RUN>-qa-<PR>`. Follow `.claude/skills/qa/SKILL.md`." When an engineer slot frees up and time remains, `git fetch origin` and spawn the next engineer (fixers first).

If a subagent's report smells wrong (tests "passed" but no PR, or a PR with no tests), check the PR yourself before merging anything.

## 5. Wrap up (always, even after errors)
1. Wait for subagents; give stragglers 5 minutes, then `python3 tools/board.py release <ticket> "budget reached, partial work on <branch>"` for whatever they still hold. Never leave a claim behind.
2. `git worktree prune`. Stop any servers you started.
3. Follow `.claude/skills/status-report/SKILL.md` to update your lane's section of the status issue.
4. `python3 tools/board.py lock release --lane $LANE --note "merged #.., opened #.., sent back #.."`.
5. Reply with a 2–4 line summary (merged, opened, sent back, blockers, the ENGINEERS count you'd use next time). If nothing happened, the last line is `IDLE`.
