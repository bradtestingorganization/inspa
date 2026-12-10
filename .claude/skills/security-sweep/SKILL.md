---
name: security-sweep
description: inspa's daily security run. Review the last day's merged diffs, dependencies and workflows for vulnerabilities (command injection in the daemon, path traversal, unsafe agent tool permissions, secrets, workflow injection) and file security tickets. Read-only on code. Use when asked for a security sweep.
---

# Security sweep (one run)

`export AGENT_ID=security-<UTC start>`. Read `docs/company.md`. You never write code; you file tickets.

1. Fetch main. `python3 tools/board.py lock acquire --lane security` (`BUSY` → `IDLE (security busy)`, stop).
2. Scope: PRs merged in the last 24 h (`python3 tools/board.py merged --hours 24 --lane <lane>` for each lane), plus `.github/workflows/`, and `npm audit --omit=dev --json` (summarise high and critical only).
3. inspa is a local daemon that runs an AI agent against the user's repo and serves an editor in the browser. Look hardest at:
   - The daemon's HTTP and WebSocket routes: origin checks, auth tokens, CSRF, binding to localhost only.
   - Paths from the browser or agent used on disk without normalising and confining them to the project (traversal, symlinks).
   - Shell or git commands built from strings (`exec`, `spawn` with `shell: true`).
   - What the agent may run and write; permission prompts that can be skipped.
   - Secrets in code or logs; credentials committed even as fakes (CLAUDE.md forbids literals shaped like credentials).
   - Workflows: `pull_request_target`, untrusted input in `run:` lines, broad `permissions`.
4. Each real finding: `python3 tools/board.py create --lane <owner> --priority <P1 for exploitable, else P2> --label security --title "<short, no exploit detail>" --body "<where (file:line), impact in one sentence, the fix, acceptance criteria>"`. The repo is public: describe the class of bug and the fix, never a working exploit.
5. `python3 tools/board.py lock release --lane security --note "<n findings>"`. Reply with 2–4 lines; `IDLE` if nothing found.
