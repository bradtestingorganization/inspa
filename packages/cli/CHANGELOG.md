# inspa

## 0.2.0

### Minor Changes

- a4dff96: `inspa login` / `inspa logout` / `inspa whoami`: sign the CLI in to Inspa Cloud by approving it in your browser. The token is stored in `~/.config/inspa/credentials.json` (mode 0600), never in your project.
- cb63e70: The frame header's design check chip now counts the off-system values on the screen and shows them where they are: while its popover is open each one is outlined on the page with a tag (`13px → space-3`); pointing at a tag previews the token, clicking writes it, **Fix all N** writes every near token as one change, and **Mark as intentional** records an exception. An exception is an inline comment (`// inspa-ignore-next-line [kinds]`, `/* inspa-ignore-line */`) that the editor, the check on each change, the handoff check and `inspa check` all honour; `inspa check` reports how many values were marked (`summary.intentional`).
- 7c75d3d: Designer scope (#737): `designerScope: { allow, deny }` in `inspa.config.json` limits which files designer edits may touch. Deterministic edits outside it are refused (403 `out-of-scope`), agent edits are told the scope and anything they change outside it is reverted and reported in the step, and session handoff PRs list the scope and confirm no out-of-scope files changed.
- 3ff5db3: First public preview (0.2.0; the 0.1.x versions of `inspa` were used in 2017 and can never be reused). Run `npx inspa` next to a React + Vite dev server to open the Inspa UI: click any element on the running page and ask an agent to change it, compare variants side by side on the canvas, check guardrails and design-system context, and hand the result off as a pull request. `@inspa/vite-plugin` stamps JSX with source locations and injects the in-page overlay, `@inspa/core` holds the agent adapters, context, variants, handoff and guardrails, and `@inspa/ui` ships the prebuilt browser UI.
- 0e5dd26: Design Check and the edit guardrail now also flag off-scale font sizes and border radii (`font-size: 15px`, `borderRadius: 6`, rem values) on added lines, with the nearest font-size / radius token as the fix. They are `warn` in `inspa check`; kinds the project has no tokens for are not checked.
- cb63e70: Harness pack (#1380): `inspa init --agent [claude|cursor|codex]` now also installs hooks and two skills for your coding agent. The hooks run `inspa hook <event>`: edits stay inside the project, package installs and dev-server restarts are refused, the edited file is formatted with the project's own Prettier or Biome, and Design Check findings on the lines just changed go back to the agent. Every change is shown as a diff and confirmed first (`--yes` to skip the question), `--agent` with no name sets up every agent found, and `--remove` takes it all out. The hook formats are not yet trialled against each agent; see docs/agents.md.

  House rules (#1380): `.inspa/rules.md` is read into every edit prompt, and the Design Check drops findings for values the rules allow (a list item like "- Allow `1px`"). `.inspa/.gitignore` no longer ignores `rules.md`, so it can be committed.

  Recipes (#1381): a recipe in `inspa.config.json` can carry `scope` (`element`, `screen`, `session`) and `checks` (`design`, `accessibility`); old recipes stay valid. Three recipes ship with Inspa: "Critique this screen", "Add the empty state" and "Make it match the system". `GET /api/recipes` lists the team's recipes followed by the built-in ones.

- cb63e70: Multi-select edits are faster and can change components. Selected elements in several files are changed by one agent run per file, all at the same time (at most 4), so three files take about as long as one; the running change lists each file with what its run is doing, and it still lands as one step with one Undo and one design check. If a file's run fails, that file is left unchanged and you choose **Keep what landed** or **Discard all**. With several elements selected the composer now shows **These instances** and **Their components (N components, M uses)**: the second changes each distinct component once, at its definition, and elements that are not component instances in place. Preview across usages works for several components, and options work for a multi-selection when all its elements are in one file.
- cb63e70: Sessions view (#1378): the session name in the breadcrumb opens every design session as a card with its name, change count, screens touched, design check and a status that is read, never typed: Draft, In review, Approved, Shipped (from the handoff the session recorded and the pull request's state through `gh`; "Handed off" without it). Cards show the PR number and "Changed since handoff", and have Open, Rename, Fork and Discard. A change can be starred with a one-line reason, and the canvas home can dim the screens the session didn't change. New: `sessionStatus()`, `recordHandoff()`, `starStep()`, `discardSession()` in core; `GET /api/session/overview`, `POST /api/session/discard` and `POST /api/session/star` in the CLI.
- acd4ba2: `inspa share --dry-run` writes what an Inspa Cloud review-packet upload would send (`manifest.json`, the screenshots, `upload.json`) to a folder (default `inspa-packet/`) so you can check it first. No network; no source or diffs.

### Patch Changes

- Updated dependencies [c490bcd]
- Updated dependencies [cb63e70]
- Updated dependencies [cb63e70]
- Updated dependencies [c10b36f]
- Updated dependencies [cb63e70]
- Updated dependencies [cb63e70]
- Updated dependencies [7c75d3d]
- Updated dependencies [3ff5db3]
- Updated dependencies [56a387b]
- Updated dependencies [0e5dd26]
- Updated dependencies [76f27e0]
- Updated dependencies [cb63e70]
- Updated dependencies [fe56e21]
- Updated dependencies [cb63e70]
- Updated dependencies [ed9fdd9]
- Updated dependencies [cb63e70]
- Updated dependencies [cb8f7c1]
  - @inspa/core@0.2.0
  - @inspa/ui@0.2.0
