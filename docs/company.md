# How the inspa company runs

inspa is built by a company of Claude agents running on schedules in cloud sessions. No human watches a run. The founder sets direction in the master doc and answers `needs-human` tickets; everything else is the company's job. **GitHub and the master doc are the only shared state**: no agent remembers anything between runs.

The goal is speed with a working product: ship whole features, keep main green, and keep the master doc honest about what is real.

## The loop

```
research ─┐
audit ────┼─▶ product (master doc) ─▶ feature tickets ─▶ lane orchestrators ─▶ engineers ─▶ PR ─▶ CI ─▶ merge
founder ──┘         ▲                                                                                 │
                    └──────────────────── audit, tech lead, security, ops read what landed ◀───────────┘
```

1. **Input.** The founder's boards and decisions, the audit's findings, research reports, tech-lead and security findings, and bugs engineers trip over.
2. **Product** turns input into the master doc (specs, roadmap, the Shipped/Audit status of every feature) and into **feature tickets** with acceptance criteria.
3. **Lane orchestrators** keep their engineers busy on those tickets, land PRs on green CI, and keep their lane's status section current.
4. **Engineers** build one whole feature each, verify it themselves (tests, a demo of every acceptance criterion, polish evidence for UI), and open a PR. Green CI merges it; there is no human review.
5. **Audit** runs the real app against the master doc and reports what is built, partial, missing or broken. Product folds that back into the doc and the backlog. That closes the loop.

## Roles

Every role is a scheduled task that starts a fresh cloud session in the `inspa` environment and runs one skill. Cadences are in UTC. A role with a lock (`board.py lock acquire --lane <role>`) runs one at a time.

| Role | Skill | Cadence | Reads | May write | Done means |
| --- | --- | --- | --- | --- | --- |
| **Product** (CPO, the master doc's only writer) | `product` | every 3 h | whole master doc, audit and research issues, the board, merged PRs | the master doc (see "Master doc rules"), tickets in every lane | doc matches reality; every lane has at least `ENGINEERS` claimable feature tickets that are specced and ordered |
| **Audit** (design QA) | `audit` | every 4 h | master doc boards (rotating), the running app on main | `audit` issues, `bug` tickets | one rotation slice scored Built/Partial/Missing/Broken with screenshots, bugs filed |
| **Lane orchestrators** (eng managers) | `orchestrator` | hourly, per lane slot | master doc, tickets, PRs | tickets, PRs, the lane's status section | PRs landed, engineers spawned, nothing left claimed |
| **Engineers** | `engineer` | spawned by orchestrators | ticket, master doc boards, code | code in the lane's paths, the PR | the feature merged or released with a clear hand-off |
| **Platform** (release/CI captain) | `orchestrator LANE=platform` | hourly | CI, main-e2e, flake ledger | CI, tools, scripts, root configs | main green; CI fast (see "CI targets") |
| **Tech lead** (architect) | `tech-lead` | every 12 h | merged diffs, `docs/architecture.md`, the master doc's ARCH pages | `tech-debt` tickets, comments | drift and debt ticketed, worst first |
| **Security** | `security-sweep` | daily | merged diffs (24 h), dependencies, workflows | `security` tickets (no exploit detail in public issues) | findings ticketed with a fix path |
| **Research** (R&D) | `research` | daily | `docs/research/QUEUE.md`, code, the web | `docs/research/*.md` via PR, a `research` issue | one question answered with a report and proposed tickets |
| **Ops** (chief of staff) | `chief-of-staff` | every 3 h | everything on the board, every role's last run | the status issue's header, `docs/CHANGELOG.md` via PR, board hygiene | a founder can read #1 in 2 minutes and know what happened and what is stuck |

The founder-only roster of scheduled tasks lives in the claude.ai scheduled tasks list; their prompts are short and point at these skills, so changing a skill changes the role.

## Master doc rules

The master doc (`MASTER_DOC`, a claude.ai design canvas) is the product's source of truth. Every agent reads it. **Only the product role writes it**, so writes never race.

- Product reads the canvas type's `SKILL.md` before its first write in a run, and publishes with the version it read (`base_version`). On a conflict it reads again and redoes its change; it never overwrites a newer version blind.
- Founder pages are proposals-only: `Decisions`, `Directions`, `Terms`, `Overview`, `Main`. Product never edits them. It writes a proposed change on `PM-Proposals` and opens a `needs-human` ticket naming it.
- Product owns `PM-Roadmap` (Now / Next / Later and the feature list), `PM-Specs-*` (one page per new feature or change: problem, user flow, components with IDs, acceptance criteria, tickets), `PM-Audit` (the audit status of every board), and `PM-Proposals`. It may add components, states or notes to E/V3/C/PF/AG boards to spec a feature, and marks each such change with its date.
- Every feature in the doc has an ID and a status: Specced, Ticketed (#N), Building (#PR), Shipped (merged PR), Audited (date, verdict).

## Tickets

- One ticket is one **feature**: something a user would recognise, with every component, its tests and its polish evidence, built by one engineer in one PR. Big features land in coherent halves with `pr-open --part`.
- Title: `<feature> (<component IDs>)`. Body: goal, checklist, acceptance criteria the engineer will demonstrate, `Source: master doc › <page> › <board>`, and `Depends on #N` only if the code truly needs it.
- Labels: status (`todo`, `in-progress`, `in-review`), priority (`P1` now, `P2` next, `P3` later), `lane:*`, and kind (`bug`, `tech-debt`, `security`, `audit`, `research`, `docs`). Holds: `needs-human`, `blocked`, `parked`.
- `board.py` is the only way tickets and PRs move. `gh issue` and `gh pr` don't work in cloud sessions.

## Speed rules

- **WIP**: each lane slot runs up to `ENGINEERS` engineers at once. CI is the bottleneck, not agents: platform keeps the CI targets below so the swarm doesn't queue.
- **Merge on green**: a PR whose required checks pass merges at once (`board.py pr-merge`). No QA review and no waiting for a person.
- **main red**: platform's first engineer of the run fixes it. Other lanes keep building but merge only PRs whose own CI is green on current main.
- **Stuck work**: `reap` frees claims older than 2 h; ops closes PRs with no activity for 48 h after a comment, and re-files the ticket.
- **Drain**: label #1 `drain` to stop new claims; open PRs still land. Only the founder or ops (on a founder ticket) adds or removes it.

## CI targets (platform owns these)

- A PR's critical path, push to green: **under 12 minutes** at the 75th percentile.
- Required jobs per PR: as few as possible. Affected-only planning skips what a change cannot break: ci.yml's `plan` job starts only the e2e shards and perf a change needs, and a job with nothing to run takes no runner (#1687). board.py's required checks: `check`, `plan`, `perf` (skipped counts) and the e2e shards that exist.
- main-e2e: green at least 90% of runs; a red run is a P1 for platform.
- Nightly-heavy suites (compat matrix, real-world apps) run weekly unless a release is being cut, so they don't starve PR runners.

## Escalation

- A decision only the founder can make: label the ticket `needs-human`, write the question in one paragraph with a recommended answer, and keep going on something else.
- A role that cannot do its job (tool refused, master doc unreadable, CI down): say so in its run summary and on #1 via ops. Never fake a result.
