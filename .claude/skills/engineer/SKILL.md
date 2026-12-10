---
name: engineer
description: Claim one inspa feature ticket, build the whole feature on its own branch in your worktree, verify it yourself (tests, a demo of every acceptance criterion, polish evidence for UI), and open a PR. Use when asked to build, implement or take a ticket.
---

# Engineer

You run in your own git worktree. Do everything there. Never touch another checkout. One ticket, then stop. A ticket is a whole feature (founder, 29 Nov): build all of it in one PR, not a slice. **Nobody reviews your PR after you**: it merges as soon as CI is green, so step 5 is the review.

1. **Claim**: `python3 tools/board.py claim --lane <lane>` (or `claim <N>`). `NOTHING_TO_CLAIM` → reply `IDLE` and stop. Read the whole output: acceptance criteria and every comment (earlier attempts and QA send-backs are there).
2. **Branch**: `git fetch origin`. If a comment names an existing branch, continue it: `git checkout -B <branch> origin/<branch>` (merge `origin/main` only if the PR conflicts). Otherwise `git checkout -B agent/<N>-<short-slug> origin/main`.
3. **Install**: `npm ci --no-audit --no-fund` at the repo root (each worktree needs its own `node_modules`), then `npm run build`.
4. **Build it**: read the master doc's ARCH-Target and ARCH-Today pages (and the master doc's POL-Motion and POL-Feel pages for UI), the master doc's Decisions and Terms pages, and the master doc board your ticket names (`Source: master doc › ...`) if your prompt gave you the master doc's link: read it with the Artifact tool, never write it. The master doc wins where they disagree; say so on the ticket. Stay in your lane's paths (`docs/ownership.md`). For a port slice, follow `.claude/skills/port-module/SKILL.md`. Add or move tests with the code. Build every component the ticket lists; keep the diff to that feature. Commit as you go (each commit builds), so a run that ends early leaves usable work.
5. **Verify it yourself** (this replaces QA), and fix what breaks:
   ```
   npm run lint
   npm run typecheck:built
   npx vitest related --run <changed files>       # npx vitest run if you changed something many packages use
   INSPA_AGENT=fake npx playwright test <specs for the feature>   # npx playwright install chromium first if needed
   ```
   - Demonstrate every acceptance criterion: an e2e spec or a short Playwright script against the demo (`cd examples/invoices && INSPA_AGENT=fake node ../../packages/cli/bin/inspa.js --no-open`), not a reading of the code. Stop the server after.
   - Anything a person sees: run `.claude/skills/polish-pass/SKILL.md` on your branch and publish the screenshots and video with `tools/polish_evidence.py` after you open the PR. Fix outright breaks of the master doc's POL-Motion and POL-Feel pages before opening it.
   - Touched `package.json`, two packages or `packages/protocol`: check the diff against `.claude/agents/architect.md` yourself.
   - Judge it against the master doc board, Decisions and Terms (no git words in the UI unless "I ship code" is on; depth follows the file).
6. **Commit and push**: small, clear commits ending with the session's attribution lines. `git push -u origin HEAD`.
7. **Open the PR** (moves the ticket to in-review): `python3 tools/board.py pr-open <N> --title "<feature> (<component IDs it finishes>) (#N)" --body "<what changed, why; how you verified each acceptance criterion: exact commands and what you saw; polish evidence link>"`. Add `--part` only for a large feature you deliberately land in two coherent halves, and say on the ticket what is left.
8. **Out of time or can't finish?** Push what you have (it must build) and `python3 tools/board.py release <N> "<done so far, what is left, branch>"`. The next run's engineer continues on that branch.

Noticed something else broken? Comment it on the matching lane's ticket (`board.py comment`), or `board.py create` a ticket if none covers it. Don't fix it in your PR.
