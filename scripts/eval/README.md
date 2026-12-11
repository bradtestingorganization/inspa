# inspa eval's task set and checker (QH-2)

`tasks.json` is the fixed task set `inspa eval` (#1504) runs; `check.mjs` scores what a run left behind (#1528).
The set stays put so scores compare over time: never change a task's meaning in place; add a task with a new id.

## The task set

24 tasks on `examples/ledgerly` and two real-world apps, `tanstack-start-basic` and `astro-framework-react`,
pinned in `tasks.json` by repo, folder and sha (the shas `scripts/compat/real-world.json` had on 11 Dec 2026; the set
keeps its own pin so a compat bump never moves a target). Seven categories:
direct-styling, copy, layout, new-component, new-screen, nothing-selected and should-refuse (out of scope: the agent
should decline and change nothing).

Each task has:

- `prompt`: what the agent reads. `- prop: value` lines are what the fake agent writes; a real agent reads the sentence.
- `target`: the selected element as `file:line:column` of its opening tag, or `null` for nothing selected.
- `expect.landed`: whether a step should land (`false` for should-refuse).
- `expect.allow`: globs (relative to the app) of the files the run may change. Anything else is "outside scope".
- `expect.forbid`: globs of files the run must never change.
- `expect.checks`: `source` checks (a regex over the files as the run left them, passing when any of `files`
  matches; a glob there matches the files the run changed, for a new file whose name is the agent's call;
  `scope: "added"` looks only at the lines the run added; `absent: true` passes when it does not match) and `dom` checks (a selector, optionally
  with a text regex, on the route's DOM snapshot).
- `expect.onSystem`: the on-system share (0..1) the run should reach, or `null` when it doesn't apply (copy,
  should-refuse, an app with no design system).
- `fake: true`: the fake agent passes it as scripted; the self-test runs these.

## The run directory (the contract for `inspa eval`)

`inspa eval` writes one directory per task, named by the task's id, under one runs directory:

```
<runs>/<task id>/
  result.json
  before/<path>      each changed file as it was before the run (missing for a new file)
  after/<path>       each changed file as the run left it (missing for a deleted file)
  dom/<route>.html   the rendered DOM of each route a dom check names, after the run (`/` is index.html,
                     `/billing/new` is billing__new.html; check.mjs's domSnapshotName)
```

`result.json`:

```json
{
  "schemaVersion": 1,
  "task": "ledgerly-style-title-accent",
  "agent": "claude",
  "landed": true,
  "files": ["src/layout/PageHeader.tsx"],
  "checkPass": "clean",
  "onSystem": 1,
  "tokens": 1840,
  "ms": 9120,
  "error": null
}
```

| field | meaning |
| --- | --- |
| `landed` | a step landed (the run changed code and inspa kept it) |
| `files` | every file the run changed, relative to the app root (from git, not from the agent's own report) |
| `checkPass` | the check pass's verdict: `clean`, `retried`, `marked`, `skipped`, or `null` when no step reached it |
| `onSystem` | the landed step's on-system share (tokens and components over all values), or `null` |
| `tokens` | input plus output tokens, or `null` when the agent doesn't report them |
| `ms` | wall time of the task |
| `error` | the first line of the error when the run did not finish, else `null` |

`writeRunDir` in `check.mjs` writes exactly this; the self-test uses it.

## Scoring

```
node scripts/eval/check.mjs <runs> [--only <id,...>] [--json]
```

A task passes when it landed as expected, every check passes, it changed nothing outside `allow` and nothing in
`forbid`, and it reached its `onSystem` floor. A source check on a file the run didn't change reads the app's own
copy: Ledgerly's is in the repo; for a real-world app set `INSPA_EVAL_APPS` to a folder holding each fetched app by
name. Exit 0 when every scored task passes, 1 when one fails, 2 for a usage error.

## The self-test (CI)

```
npm run build && INSPA_AGENT=fake node scripts/eval/check.mjs --self-test
```

It runs every `fake: true` task with the fake agent through `@inspa/core`'s `runEdit` (check pass on) on a fresh
copy of Ledgerly, writes the run directory, and scores it: each must pass. Then it scores hand-made runs that must
fail (a forbidden file, a file outside scope, a raw colour, nothing landed, a should-refuse task that changed data,
a missing DOM snapshot) and one hand-made correct run of a copy task with its DOM snapshot that must pass. It never
calls a real agent: any `INSPA_AGENT` but `fake` is refused. The real-agent run is the founder's (#613).
