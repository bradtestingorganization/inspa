---
name: orchestrator
description: Run one lane of the inspa agent team for about 50 minutes — lock the lane, read the master doc, land open PRs, keep the lane's feature tickets stocked from the master doc, spawn engineers in worktrees (each builds a whole feature and verifies it), merge on green, update the status issue. The scheduled entry point; use when asked to "orchestrate" or "run lane X".
---

# Orchestrator (one lane, one run)

Read `LANE` (one of platform, engine, editor, kit, drafts), `SLOT` (default 1; a lane may run a second slot each hour), `ENGINEERS` (default 3), `BUDGET_MIN` (default 50) and the master doc's link (`MASTER_DOC`, a claude.ai artifact URL) from your prompt. You are one scheduled run in a fresh cloud session. Use `tools/board.py` (or `gh api` REST calls) for GitHub: `gh issue ...` and `gh pr ...` subcommands use GraphQL, which cloud sessions block. Everything else is a subagent you spawn with the Agent tool. **You never write product code yourself.** Note the start time; stop spawning engineers when less than 20 minutes remain; wrap up when the budget is gone.

Set `RUN=<LANE>-s<SLOT>-<UTC start, e.g. 20261128T0807>` and `export AGENT_ID=$RUN`.

**The master doc is the backlog.** It is the founder's design canvas: every feature on its pages is in scope, and Now, Next and Later only set the order. `docs/architecture.md` and `docs/polish.md` mirror parts of it; when they disagree, the master doc wins (say so on the ticket). Agents read it and never write it. Pass `MASTER_DOC` to every subagent you spawn.

## 0. Setup
1. Make sure you are in a clone of `bradtestingorganization/inspa` (clone it with `git clone https://github.com/bradtestingorganization/inspa` if the session has none, and `cd` into it). `git fetch origin -q && git checkout -q --detach origin/main`.
2. A read-only copy of inplace for porting: if `../inplace` doesn't exist, `git clone --depth 1 https://github.com/kaiserarg/inplace ../inplace` (if that fails, carry on; say so in the summary).
3. `python3 tools/board.py lock acquire --lane $LANE --slot $SLOT`. `BUSY ...` → reply `IDLE (lane busy)` and stop.
4. `python3 tools/board.py reap --hours 2 --lane $LANE`.
5. `python3 tools/board.py status-get`. If it is labelled `drain`: do step 2 only, then wrap up.
6. **Read the master doc** with the Artifact tool (`action: "read"`, `url: MASTER_DOC`, `paths: [...]`): `project/BLD-Overnight.dc.html` (the Autonomous build page: how runs work), `project/Decisions.dc.html` and `project/Terms.dc.html` (every lane: what is decided and what words mean), `project/E02-Inventory.dc.html` and `project/E14-System.dc.html` (component IDs, rules, SY-7 build order), then your lane's boards below. They are HTML; read the text. If the tool or the read fails, carry on with the `docs/` mirrors and say so in the summary.

| Lane | Boards (`project/<name>.dc.html`) |
| --- | --- |
| platform | E14 (SY-6 budgets), E03, ARCH-Today, ARCH-Target, BLD-Overnight |
| engine | E15, E04, E05, E11, E13, ARCH-Target, AG-Runtime, PF-Integrations, PF-Explore |
| editor | E01, E03 to E13, E15; the v2 screens C03a, C04, C05, C08, C02, C10 (C01, C06, C07, C09 are still the E00 layout: never acceptance) |
| kit | E03 to E13 (their v- parts), `project/editor2.css`, `project/inspa.css`, DS-Foundations, DS-Components, DS-Canvas, DS-Dark, ColourType, POL-Motion, POL-Feel |
| drafts | PF-Explore, E15, E14 (SY-3: draft files and repo files), MODE-Drafts, C02 |

Cloud boards (CF-*, W0*) are built in Inspa Cloud's own repo, never here.

## 1. Is main green?
`gh api repos/bradtestingorganization/inspa/commits/main/check-runs -q '.check_runs[] | select(.name=="check") | .conclusion'`.
- `failure` and LANE is `platform`: your first engineer is a **main fixer** (prompt below). Spawn it before anything else.
- `failure` and any other lane: do step 2 (land green PRs only if their CI ran after the break was fixed — otherwise wait) and spawn no new engineers. Say `main red, waiting for platform` in the summary.

## 2. Land what's open (before new work)
There is no QA review (founder, 29 Nov): the engineer who builds a feature verifies it (engineer skill, step 5), CI is the gate, and a green PR merges. `python3 tools/board.py pr-list --lane $LANE`. For each PR, oldest first:
- `changes-requested` label → spawn a **fixer** engineer for it (counts against ENGINEERS; at most one fixer per PR per run).
- otherwise → `python3 tools/board.py pr-merge <PR>` (waits up to 30 min for CI; `RED` → `pr-reject <PR> "<failing job and log tail from board.py ci-log <PR>>"`; `CONFLICT` → a fixer merges main in; `PENDING` → leave it for later in this run). Before merging a PR whose engineer report you didn't see, skim it: a UI PR needs polish evidence on it, every PR needs tests; missing → `pr-reject` saying exactly what is missing.

## 2b. Refill from the master doc (never idle)
`python3 tools/board.py list --lane $LANE`. If fewer tickets are claimable than ENGINEERS (and the status issue isn't `drain`), spawn one **planner** subagent (`general-purpose`) before the engineers, and wait for it:

> You are the planner for lane `<LANE>`. `export AGENT_ID=<RUN>-plan`. The master doc (`<MASTER_DOC>`) is the backlog: read its Autonomous build page, Decisions, Terms, E02 and E14, and these boards with the Artifact tool: `<the lane's boards>`. List the lane's tickets, open and closed: `gh api "repos/bradtestingorganization/inspa/issues?state=all&labels=lane:<LANE>&per_page=100"` (page through all). Read `docs/ownership.md` and `docs/architecture.md`. **Tickets are features, not slices (founder, 29 Nov).** A ticket is one whole feature: a board section or component group the user would recognise (e.g. "Frames: header, state chip and menu, size and theme chips, stack, Spread, status (FR-1 to FR-8)", or "Composer: input, menus, voice, permission mode (CM-1 to CM-11)"), with every component it names, its tests and its polish evidence, built by one engineer in one PR. First tighten the board: if two or more open `todo` tickets in this lane are parts of one feature, create the feature ticket with their checklists merged, then close each part with `gh api -X PATCH repos/bradtestingorganization/inspa/issues/<N> -f state=closed -f state_reason=not_planned` after a `board.py comment <N> "Folded into #<feature>"`. Never touch a ticket that is `in-progress` or `in-review`. Then, only if fewer feature tickets are claimable than ENGINEERS, file at most 2 new feature tickets for what the master doc describes and no ticket covers, in SY-7 order: `python3 tools/board.py create --lane <LANE> --priority <P1 for Now, P2 for Next, P3 for Later> --title "<feature> (<component IDs>)" --body "<goal; a checklist, one line per component; acceptance criteria the engineer will demonstrate; Source: master doc › <page> › <board>; Depends on #N only if the code truly needs #N first>"`. Inside the lane's paths. Never duplicate. Never mark anything out of scope or blocked because it is Next or Later. Report what you folded and filed.

## 3. Engineers in parallel
`python3 tools/board.py list --lane $LANE` shows claimable tickets (dependencies already filtered). Spawn `min(claimable, ENGINEERS − fixers running)` **engineer** subagents at once, in the background, using the `engineer` agent type (it runs in its own worktree). Prompt each:

> You are engineer `<i>` in lane `<LANE>`. Run `export AGENT_ID=<RUN>-eng-<i>` in every shell. Claim with `python3 tools/board.py claim --lane <LANE>`. Follow `.claude/skills/engineer/SKILL.md` exactly: you build the whole feature and verify it yourself; nobody reviews it after you. The master doc is `<MASTER_DOC>`: read the boards your ticket names, plus Decisions and Terms, with the Artifact tool before you build (read-only). You have until <RUN start + BUDGET_MIN − 8 min, UTC>: if the feature isn't done by then, push and release as step 8 says. Report ticket #, PR # (or branch), what you verified and how.

Main fixer prompt: "You are the main fixer. `export AGENT_ID=<RUN>-mainfix`. main's `check` CI job is red. Read `python3 tools/board.py ci-log main`. If no open ticket covers it, `python3 tools/board.py create --title \"main is red: <cause>\" --body \"<log tail>\" --lane platform --priority P1 --label bug`, then `claim` it and follow `.claude/skills/engineer/SKILL.md`; it ends with `pr-open`. Report the PR #."

Fixer prompt: "You are an engineer fixing PR #<PR> (ticket #<T>). `export AGENT_ID=<RUN>-fix-<PR>`. `python3 tools/board.py claim <T>`; NOTHING_TO_CLAIM → stop. Check out the PR's branch, read the PR comments and the failing CI log, fix it, rerun the failing tests, push once, `python3 tools/board.py move <T> in-review --note \"<what you fixed>\"`, and `python3 tools/board.py unlabel <PR> changes-requested`."

`claim` printing `WIP_LIMIT` or `DRAINING` means: no new tickets this run; spend it landing PRs.

## 4. Merge as PRs arrive (pipeline, don't batch)
Each time an engineer reports a PR: check its report names what it verified (acceptance criteria run, tests, polish evidence for UI), then `python3 tools/board.py pr-merge <PR>`. No QA subagent. When an engineer slot frees up and at least 25 minutes remain, `git fetch origin` and spawn the next engineer (fixers first); with less, spawn only fixers.

If a subagent's report smells wrong (tests "passed" but no PR, or a PR with no tests), check the PR yourself before merging anything.

## 5. Wrap up (always, even after errors)
1. Wait for subagents; give stragglers 5 minutes, then `python3 tools/board.py release <ticket> "budget reached, partial work on <branch>"` for whatever they still hold. Never leave a claim behind.
2. `git worktree prune`. Stop any servers you started.
3. Follow `.claude/skills/status-report/SKILL.md` to update your lane's section of the status issue (start **Notes** with `slot <SLOT>:`; the section covers the whole lane, so the last run to finish writes it).
4. `python3 tools/board.py lock release --lane $LANE --slot $SLOT --note "merged #.., opened #.., sent back #.."`.
5. Reply with a 2–4 line summary (merged, opened, tickets filed from the master doc, sent back, blockers, the ENGINEERS count you'd use next time). If nothing happened, the last line is `IDLE`.
