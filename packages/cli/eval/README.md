# inspa eval

`inspa eval` scores an agent's edits through inspa on a fixed task set (#1504, QH-2): the 50 gate 11 prompts
(`scripts/gate11/prompts.json`) on the Ledgerly demo (`examples/ledgerly`). Each task is one edit through
`runEdit`, check pass on, on a fresh git copy of the app, aimed at one element.

Each task records: whether a step landed, whether it changed the element it was aimed at, the check pass's verdict
(clean, retried, marked), the on-system score, contrast findings, files touched besides the element's own, time
and tokens (and cost when the provider reports it). A task **passes** when its step landed on the element, is not
marked, and touched no other file. The score is passed / tasks.

## Run it

From the repo root, after `npm run build`:

```
node packages/cli/bin/inspa.js eval --agent fake              # the whole set, the fake agent
node packages/cli/bin/inspa.js eval --agent fake --fake-mode bad   # a deliberately bad fake agent
node packages/cli/bin/inspa.js eval --only colour-title-danger,radius-help
```

It writes `report.json` and `report.md` to `--out` (default `.inspa/eval`), prints the table, and compares with
`packages/cli/eval/baseline.json`: every task that got better or worse, and the headline numbers that moved. The
exit code is 1 when a task that passed in the baseline fails now.

`--fake-mode` makes the fake agent bad on purpose, to prove the eval notices: `wrong-element` edits another place in
the file, `off-token` ignores the check's findings so off-token values land marked, `bad` does both.

The baseline is the fake agent's run (timings zeroed). After a change that is meant to move it, rerun with
`--update-baseline`, run `npm run format` (Biome lays the JSON out) and commit `baseline.json`, so the change shows
as a diff in the pull request.

Each task set has its own committed baseline: the gate 11 set compares with `baseline.json`, the platform's set
(`--tasks scripts/eval/tasks.json`) with `baseline-platform.json`. Another task set has none: pass
`--baseline <file>` to compare or to write one (`--update-baseline` never writes one set's run over another's).

## With a real agent (the founder's run for #613)

A real agent costs a key and money, so it is never run by CI or tests: `inspa eval` refuses any agent but `fake`
when `CI` is set, and nothing in the workflows calls it. To post the real rate on #613:

1. `npm ci && npm run build` on a clean checkout of `main`.
2. Sign the agent in as you normally would: `claude` (Claude Code) logged in or `ANTHROPIC_API_KEY` in your shell;
   `codex` signed in for `openai`; `cursor-agent` signed in for `cursor`.
3. Run `node packages/cli/bin/inspa.js eval --agent claude --model <model> --out eval-claude`. Each task runs one
   real agent edit; expect a few minutes and the per-task token counts in the table.
4. Post `eval-claude/report.md` on #613 as a comment (the score, the on-system rate and the failing tasks are at the
   top). Keep `report.json` if you want to compare a later run with `--baseline eval-claude/report.json`.

Don't commit a real agent's report as `baseline.json`: the committed baseline is the fake agent's, so PRs compare
like with like.

## The task set

`tasks.json` lists sets: a gate 11 prompts file and the app its tasks run on, both relative to `tasks.json`. Add a
set to score another app (`--tasks <file>` runs a different list). A prompt's gate 11 `agent` field
(`fake:stubborn`) is ignored here: every agent gets the same prompt, and bad behaviour comes only from `--fake-mode`.

### The platform's task set (`scripts/eval/tasks.json`, #1528)

`--tasks scripts/eval/tasks.json` runs the platform's canonical set instead: 24 tasks across seven categories on
Ledgerly and two real-world apps. Each task's run directory is named after its own id, so
`node scripts/eval/check.mjs <out>/runs` scores the run (check.mjs also checks content and the DOM, so its verdict
is stricter than this table's). How its fields are read:

- `target: null` (nothing-selected, new-screen) runs as an open run, anchored and told about the app's screens the
  way the prompt bar does it with nothing selected (core's `openRunContext`); such a step is always on target.
- `expect.landed: false` (should-refuse) passes when nothing lands and fails with "landed: should have refused".
- `expect.allow` replaces "the target's own file" as the scope, and a file matching `expect.forbid` fails the task.
- `checkPass` in result.json is `skipped` when a step landed with no check result, `null` when nothing landed.
- A real-world app (`realWorld`, pinned by `repo`, `dir` and `sha`) is read from `INSPA_EVAL_APPS/<realWorld>`,
  the folder check.mjs reads it from too. Check the app's `dir` out at its `sha` into that folder by name first
  (`git clone <repo> && git -C <clone> checkout <sha>`, then copy `<dir>` to `$INSPA_EVAL_APPS/<realWorld>` and
  `npm install` in it). Without it, that app's tasks are skipped and the run says so on stderr.

```
INSPA_EVAL_APPS=~/inspa-eval-apps node packages/cli/bin/inspa.js eval --tasks scripts/eval/tasks.json --agent claude --out eval-claude --no-baseline
node scripts/eval/check.mjs eval-claude/runs
```

`baseline-platform.json` is the fake agent on the tasks that run without fetched apps (Ledgerly's 16): 11 pass. The
fake agent can't refuse, write copy or add a screen, so the should-refuse, new-screen and one nothing-selected task
fail there by design; what matters is that a change shows as a diff.

#### DOM snapshots

For a task with `dom` checks, after the run its copy of the app is served by its dev server and each route a check
names is rendered in headless Chromium into `<runs>/<task id>/dom/<route>.html` (`/` is `index.html`, `/billing/new`
is `billing__new.html`), the snapshot check.mjs's `dom` checks read. An app with an `astro.config` is served by Astro's
own `dev()` (Astro), one with a `vite.config` by Vite (Ledgerly, TanStack Start). It needs the app's own install (Vite
or Astro is found from the app folder up: the repo's for Ledgerly, the app's `node_modules` for a fetched one, so run
`npm install` in each fetched app) and Playwright's Chromium (`npx playwright install chromium` once). The copy gets a
`node_modules` folder of links to the install's packages, never a link to the whole folder: Nitro (TanStack Start)
writes its dev worker into `node_modules/.nitro/`. A route that answers an error status (a route the run never made),
or an app with neither config, gets no snapshot, and the run says why on stderr for each task; check.mjs then fails
those checks as "no DOM snapshot". `--no-dom` skips rendering.
