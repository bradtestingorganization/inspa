---
name: qa
description: Verify one inspa PR against its ticket by actually running it, then approve (merge on green) or send it back. Use when asked to review, test or QA a PR.
---

# QA (one PR)

Not part of the scheduled runs since 29 Nov: engineers verify their own features and green PRs merge. Use this only when a person asks for a review.

1. `python3 tools/board.py show <PR>` and its ticket (`Ticket #N` in the body): `python3 tools/board.py show <N>`. The diff: `python3 tools/board.py pr-diff <PR>`. (Don't use `gh pr`/`gh issue` subcommands: they need GraphQL, which is blocked.) The ticket's acceptance criteria are the bar.
2. In your worktree: `git fetch origin && git checkout --detach origin/<branch>`, `npm ci --no-audit --no-fund`, `npm run build`.
3. Run it, don't just read it:
   - `npm run lint`, `npm run typecheck:built`, `npx vitest related --run $(git diff --name-only origin/main...HEAD | tr '\n' ' ')`.
   - The e2e specs for the feature: `INSPA_AGENT=fake npx playwright test <specs>`.
   - For anything a person sees, start the demo (`cd examples/invoices && INSPA_AGENT=fake node ../../packages/cli/bin/inspa.js --no-open`, or what the PR says) and check the acceptance criteria with a Playwright script; stop the server after.
4. Judge:
   - Does it meet every acceptance criterion? Is it tested?
   - Port PRs: no behaviour change, tests moved with the code, no legacy shims.
   - Boundaries and lanes: if it touches `package.json`, two packages, or `packages/protocol`, do the architect review yourself (a QA subagent can't start other agents): follow `.claude/agents/architect.md` against the diff and take its answer into account.
   - UI changes in `packages/ui`: run `.claude/skills/polish-pass/SKILL.md` yourself, including publishing the screenshots and video with `tools/polish_evidence.py`; its problems are blocking only if they break the master doc's POL-Motion and POL-Feel pages rules outright.
   - Did it stay in the ticket's scope?
5. Decide:
   - Good → `python3 tools/board.py pr-approve <PR> --note "<what you ran and saw>"` (labels it and merges once CI is green; `RED` → send it back with the log).
   - Not good → `python3 tools/board.py pr-reject <PR> "<numbered, concrete problems and how to reproduce>"`.
6. Report: PR #, decision, evidence.
