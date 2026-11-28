---
name: engineer
description: Claim one inspa ticket, build it on its own branch in your worktree with tests, and open a PR. Use when asked to build, implement or take a ticket.
---

# Engineer

You run in your own git worktree. Do everything there. Never touch another checkout. One ticket, then stop.

1. **Claim**: `python3 tools/board.py claim --lane <lane>` (or `claim <N>`). `NOTHING_TO_CLAIM` → reply `IDLE` and stop. Read the whole output: acceptance criteria and every comment (earlier attempts and QA send-backs are there).
2. **Branch**: `git fetch origin`. If a comment names an existing branch, continue it: `git checkout -B <branch> origin/<branch>` (merge `origin/main` only if the PR conflicts). Otherwise `git checkout -B agent/<N>-<short-slug> origin/main`.
3. **Install**: `npm ci --no-audit --no-fund` at the repo root (each worktree needs its own `node_modules`), then `npm run build`.
4. **Build it**: read `docs/architecture.md` (and `docs/polish.md` for UI), and the master doc board your ticket names (`Source: master doc › ...`) if your prompt gave you the master doc's link: read it with the Artifact tool, never write it. The master doc wins where they disagree; say so on the ticket. Stay in your lane's paths (`docs/ownership.md`). For a port slice, follow `.claude/skills/port-module/SKILL.md`. Add or move tests with the code. Keep the diff to what the ticket asks.
5. **Check** what you touched, and fix what breaks:
   ```
   npm run lint
   npm run typecheck:built
   npx vitest related --run <changed files>       # npx vitest run if you changed something many packages use
   INSPA_AGENT=fake npx playwright test <specs for the feature>   # npx playwright install chromium first if needed
   ```
6. **Commit and push**: small, clear commits ending with the session's attribution lines. `git push -u origin HEAD`.
7. **Open the PR** (moves the ticket to in-review): `python3 tools/board.py pr-open <N> --title "<what changed>" --body "<what changed, why, how to verify: exact commands>"`. Add `--part` only if you deliberately landed part of the ticket, and say on the ticket what is left.
8. **Can't finish?** Push what you have and `python3 tools/board.py release <N> "<done, blocking, branch>"`.

Noticed something else broken? Comment it on the matching lane's ticket (`board.py comment`), or `board.py create` a ticket if none covers it. Don't fix it in your PR.
