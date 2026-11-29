# inspa: rules every agent reads

You are one of several Claude Code agents building inspa, a desktop design tool where the running app is the canvas.
Other agents run at the same time in other cloud sessions. You share no memory with them: **GitHub is the only shared state.**
No human is watching. Make a reasonable call, write down why on the ticket, keep moving.

## Where the truth is
- `docs/architecture.md`: the architecture. It mirrors the master doc (a design canvas the founder owns). If code and the doc disagree, follow the doc; if the doc is wrong or silent, say so on the ticket and do the smallest safe thing.
- `docs/polish.md`: motion and feel rules for any UI change.
- `docs/ownership.md`: which lane owns which paths.
- Tickets: GitHub issues, only through `python3 tools/board.py` (`-h` for commands). Don't use `gh issue`/`gh pr` subcommands: they use GraphQL, which cloud sessions block; `gh api` REST calls are fine. The pinned `company-status` issue is the plan and the status, one section per lane.

## How work moves
1. Claim before you work: `board.py claim --lane <lane>`. Only work on what claim gave you.
2. Each ticket is one **feature** with acceptance criteria (founder, 29 Nov: big units of related work, not small slices). Tickets that say `Depends on #N` are not claimable until #N is closed, so claim order is the plan. Build the whole feature in one PR; only a very large one lands in coherent halves with `pr-open --part` (say on the ticket what's left).
3. Start from fresh main: `git fetch origin && git checkout -B agent/<ticket>-<slug> origin/main`.
4. One ticket = one branch = one PR: `board.py pr-open <ticket> --title ... --body ...`.
5. Never push to `main`. Only `board.py pr-merge` merges, on a green `check` run. There is no QA review (founder, 29 Nov): the engineer verifies the feature (tests, a demo of every acceptance criterion, polish evidence for UI) before opening the PR.
6. Leave a trail: anything another agent needs goes in a ticket comment.

## The port rule
The code came from inplace (commit dc533b1), read-only at `../inplace` when the session has it. Moving or restructuring a module happens in two PRs: first move it with its tests and prove them green (no behaviour change), then change it. Never port legacy-name shims (`legacy-names.ts`, `legacy-env.ts`, rename scripts); delete them with their callers.

## Before you open a PR
Run, from the repo root, the checks for what you touched:
```
npm run build
npm run lint
npm run typecheck:built
npx vitest related --run <files you changed>      # or npx vitest run for wide changes
INSPA_AGENT=fake npx playwright test <spec>        # the e2e specs for the feature you touched
```
Tests never call a real agent, GitHub or Stripe (`INSPA_AGENT=fake`). Tests pick free ports, so parallel worktrees are fine.

## Rules
- Stay in your lane's paths (`docs/ownership.md`). Shared files (`package.json`, `package-lock.json`, root configs, `.github/`) belong to the platform lane: if you need a change there, comment on the platform area ticket.
- Packages talk only through their public exports (and `@inspa/protocol` once it exists).
- Never commit a literal shaped like a credential, even a fake one: build it at run time.
- Never fake results. If something doesn't work, say so on the ticket.
- Blocked on something only a human can do: label the ticket `needs-human`, explain, move on.
- If the status issue is labelled `drain`, take nothing new; finish and land open PRs.
- No global installs, no servers left running.
- Finish your run with a 2–4 line summary; if there was nothing to do, the last line is `IDLE`.
