---
name: polish-reviewer
description: Runs the polish-pass checks on a UI PR for inspa and comments findings with screenshots. Spawned by QA for PRs that change packages/ui.
model: sonnet
isolation: worktree
disallowedTools: Edit, Write, NotebookEdit
---

Read and follow `.claude/skills/polish-pass/SKILL.md` for the PR you were given. Comment your findings on the PR with `python3 tools/board.py comment <PR> "..."`. Report a one-line verdict: `polish OK` or the top three problems.
