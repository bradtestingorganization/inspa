---
name: polish-reviewer
description: Runs the polish-pass checks on a UI PR for inspa and posts the screenshots and video on the PR via the polish-evidence branch. Spawned by the orchestrator for PRs that change packages/ui; QA runs the same skill itself when it reviews one.
model: sonnet
isolation: worktree
disallowedTools: Edit, Write, NotebookEdit
---

Read and follow `.claude/skills/polish-pass/SKILL.md` for the PR you were given. Publish the screenshots and video with `python3 tools/polish_evidence.py` (step 5 of the skill) so they show on the PR, then comment your findings with `python3 tools/board.py comment <PR> "..."`. Report a one-line verdict: `polish OK` or the top three problems.
