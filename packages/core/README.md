# @inspa/core

Copyright (c) 2026 Bradley Huang.
All rights reserved.
Proprietary and confidential.
Use is governed by the licence in [LICENSE](LICENSE).

Shared Inspa logic.
Today: source locations, the **context builder**, the **agent adapter** layer, and **snapshot + undo**.

```sh
npm test -w packages/core      # from product/
```

## Adding a module (`src/index.ts`)

`src/index.ts` is a pure barrel:
one `export * from "./<module>.js";` per line, sorted by path, and no other code (source-location helpers live in `src/source.ts`).
Insert new lines in sorted position.
Git merges this file with the `union` driver (`product/.gitattributes`), so two branches that each add an export line merge without a conflict (two inserts at the same spot may land in either order; that's fine).
Union merges never report a conflict, so **`src/barrel.test.ts` is the only guard against a mangled file**:
it fails if the file gains anything else, or ends up with a duplicate line after a union merge, or if a public name disappears (`export *` silently drops a name two modules both export).
When that happens (typically: merging `main` into a branch that still adds old-style named exports), run `npm run fix-barrel -w packages/core` from `product/`:
it rewrites index.ts as one sorted `export *` line per module the file mentions, then re-run the tests.

## Context builder

`src/context.ts`: what the agent is told about the element the designer selected.

```ts
import { buildContext, renderPrompt } from "@inspa/core";

const ctx = buildContext({
  root: "/abs/path/to/app",                 // all file access is confined to this directory
  src: "src/billing/InvoiceTable.tsx:42:5", // from data-inspa-src
  component: "InvoiceTable",                // from data-inspa-component (optional)
  props: { invoices: "…" },                 // optional, serialisable
});
const instructions = renderPrompt(ctx, "Make the overdue pill more prominent");
```

`buildContext` returns `{ file, line, column, component, props, surroundingSource, componentSource, tokens, designSystem: { components } }`:

- **surroundingSource**: ±15 numbered lines around the selected line (marked with `>`).
- **componentSource**: the enclosing component declaration (`function X` / `const X =`), preferring one named `component`.
- **tokens**: `{ files, tokens: [{ name: "--color-accent", value, file }] }`.
- **designSystem.components**: capitalised exports of `.tsx`/`.jsx` files in the shared component folders, so the agent reuses them.

`toEditContext(ctx)` converts it to the agent adapters' `EditContext` (verbatim source, flat token list) for an `EditTask`.

Paths that escape `root` (`..`, absolute paths elsewhere, symlinks pointing out) throw `PathOutsideRootError`.

### Token discovery

Without config, every `tokens.css`, `*.tokens.css`, `theme.css` and `tokens.json` under the root is read (skipping `node_modules`, `dist`, `build`, dot-folders).
CSS files come first because that's what the app actually runs on; duplicates keep the first value.
CSS files contribute their `--custom-properties`;
`tokens.json` can be flat (`{"color-accent": "#2b59ff"}`) or nested (`{"color": {"accent": {"$value": "#2b59ff"}}}`), and names become `--color-accent`.

### `inspa.config.json` (optional, at the app root)

```json
{
  "tokens": ["src/styles/tokens.css"],
  "components": ["src/components", "src/ui"],
  "contextLines": 15,
  "recipes": [
    { "name": "8px spacing", "prompt": "Tighten the spacing to the 8px scale (--space-* tokens)" },
    { "name": "Empty state", "prompt": "Make this match the empty-state pattern in src/components/EmptyState.tsx" }
  ]
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `tokens` | discovery (above) | Exactly these token files (`.css` or `.json`) |
| `components` | `["src/components"]` | Folders holding shared components |
| `contextLines` | `15` | Lines of source on each side of the selection |
| `recipes` | none | Saved prompts (`{ "name", "prompt" }`, both non-empty strings) shown as chips under the Prompt panel's input and as "Recipe: <name>" in the command palette (#295). "Save as recipe" in the UI appends one here (same name = replaced), keeping the other keys, as 2-space JSON. Commit the file and the whole team gets them. A recipe may also carry `"scope"` (`"element"`, `"screen"` or `"session"`) and `"checks"` (`"design"`, `"accessibility"`) (#1381); `listRecipes()` adds the built-in recipes (`src/recipes.ts`) |
| `designerScope` | none | `{ "allow": [globs], "deny": [globs] }` (#737): the files designer edits may change, relative to the root. Deterministic edits outside it throw `OutOfScopeError`; agent edits get `scopeInstructions()` and `revertOutOfScope()` puts back what they changed outside it; session handoffs add a "Designer scope" section. See `src/designer-scope.ts` |
| `wireframeKit` | `false` | `true` lets a project with its own component library place the wireframe kit's WF-* parts (`@inspa/kit/wireframe`) in blank drafts too; a draft with no library of its own always has them (#639, #649) |

The prompt text is snapshot-tested in `src/__snapshots__/context.test.ts.snap`;
update it deliberately with `npx vitest run packages/core -u`.

## Guardrail: off-system values (`src/guardrails/offSystem.ts`)

`checkDiff({ before, after, tokens }) → Finding[]` checks what an agent wrote against the design system.
Pure function (no fs/git): `before`/`after` map file path → contents (a file missing from `before` is new; missing from `after` is ignored).
`tokens` is the context builder's `DesignToken[]` or a plain `{ name: value }` map like `examples/ledgerly/src/tokens.json`.

- Only **added lines** of `.ts`/`.tsx`/`.css` files are checked (LCS line diff; LF and CRLF both fine).
- `kind: 'color'`: hex (`#abc`, `#aabbcc`, with alpha), `rgb()/rgba()`, `hsl()/hsla()`.
  Suggests the token with the closest RGB value (alpha ignored).
- `kind: 'spacing'`:
  px values of margin/padding/gap/inset/top/right/bottom/left (CSS or JS style objects, including unitless React numbers like `marginTop: 8`), plus px values with no recognisable property.
  Suggests a spacing token (name contains `space`/`spacing`) with exactly that value; never font-size or radius tokens.
  `0` is never flagged; px on other properties (font-size, radius) is not spacing.
- Not flagged: anything inside `var(...)` (fallbacks included) and custom-property definitions (`--space-9: 40px`).
- `Finding = { file, line, kind, value, suggestion? }`, `line` is 1-based in the after-file.
  Sorted by file, then line.

## Agent adapters

Every agent implements one small interface (`src/agent/types.ts`):

```ts
interface AgentAdapter {
  readonly name: string;
  run(task: EditTask, opts: { cwd: string; signal?: AbortSignal; onEvent?: (e: AgentEvent) => void }): Promise<EditResult>;
}
```

- `EditTask` = the designer's `prompt` + `context` (target `file`/`line`/`column`/`component`, `props`, `surroundingSource`, design `tokens`; filled by the context builder) + optional `variant` index / `variantCount`.
- `AgentEvent` streams progress for the UI: `status`, `text`, `tool`, `file-changed`.
- `EditResult` = `changedFiles` (relative to `cwd`, forward slashes, sorted) + `summary`, plus an optional `headline` (#334):
  one plain-language line (≤ 90 characters, no file names or CSS) the UI shows first, with the summary behind "View more".
  The Claude adapter asks for a `Headline: …` first line and splits it off (`splitHeadline`);
  without one the headline is the reply's first sentence, truncated (`headlineFrom`).
- Aborting `signal` rejects the run with an error named `AbortError`.
- Adapters never touch files outside `cwd`.

`getAgent(name?, { model? })` picks the adapter from `INSPA_AGENT`: `claude` (default), `openai` or `fake`.
Unknown values throw.

## FakeAgent (`INSPA_AGENT=fake`) — exact behaviour

Deterministic, no AI, real file edits.
**The E2E test depends on this; change code, tests and this section together.**

For a task targeting `file:line[:column]` with variant index `N` (default `0`):

1. Reads `file` (relative to `cwd`; outside `cwd` → error).
2. Finds the element like a real agent does (#1592): by the source it was shown, not by the line number alone.
   When the task's context has the source around the element (`surroundingSource`),
   it looks for the line of the file that reads exactly like the element's line there and has the most of the shown lines around it (ties: the nearest to `line`),
   so it follows an element that lines added or removed above have moved (`locateShown`).
   When no line of the file reads like it, or the context has no source, it uses `line` as given.
   The other ways of finding it are agents that get it wrong, for tests that prove Inspa refuses their result when the file changed under them (`edit/landing.ts`):
   `new FakeAgent({ locate: "line" })` uses `line` as given, whatever is there now;
   `locate: "child"` edits the first element inside the selected one;
   `locate: "elsewhere"` leaves the element alone and adds the line `FAKE_ELSEWHERE_LINE` at the end of its file.
   `stale: true` reads the files when the run starts (before the delay and the hold) and later writes each whole file from that text, so a save made in between is wiped out.
   `silent: true` never calls `RunOptions.beforeWrite`, like an adapter that reports a write only after it happened.
   In a prompt, `fake:by-line`, `fake:child`, `fake:elsewhere`, `fake:stale` and `fake:silent` do the same for that one run (`fakeConduct`);
   with `getAgent()`, `INSPA_FAKE_LOCATE=line|child|elsewhere` sets `locate` for every run.
   On that line it finds the first JSX opening tag `<Name` (at or after `column`, if given).
   No tag on that line → error `No JSX opening tag found on line <line>`.
3. Letter `L` = `variantLetter(N)`: `0→a, 1→b, 2→c, … 25→z, 26→aa`.
   Colour `C` = `FAKE_PALETTE[N % 5]` = `#fde68a`, `#bfdbfe`, `#bbf7d0`, `#fecaca`, `#e9d5ff`.
4. Sets `data-inspa-edit="L"`: inserted right after the tag name, or replaces an existing one.
5. Sets `backgroundColor: "var(--inspa-fake-L, C)"` (a token-style CSS variable with a visible fallback):
   - no `style` prop → inserts ` style={{ backgroundColor: "var(--inspa-fake-L, C)" }}` right after the tag name (after the marker);
   - existing `style={expr}` → replaced in place with `style={{ ...(expr), backgroundColor: "…" }}`;
   - a style the FakeAgent wrote earlier is unwrapped first, so re-running replaces the edit instead of stacking.
6. Writes the file and returns `changedFiles: [file]` and a summary like `FakeAgent set data-inspa-edit="b" and backgroundColor var(--inspa-fake-b, #bfdbfe) on <h1> at src/App.tsx:6`.

Example, variant 1 on `<h1>Invoices</h1>`:

```tsx
<h1 data-inspa-edit="b" style={{ backgroundColor: "var(--inspa-fake-b, #bfdbfe)" }}>Invoices</h1>
```

**Design-canvas style lines (#190).**
If the prompt has lines shaped like the design canvas writes them,
`- <css-prop>: <value>` with optional trailing `(token …)` / `(off-system)` notes (e.g. `- padding-left: var(--space-5) (token --space-5)`),
step 5 sets those entries instead of the background colour, camel-cased:
`style={{ paddingLeft: "var(--space-5)", width: "181px" }}`.
A re-run merges into the entries of the earlier fake edit (a shorthand like `padding` drops `paddingLeft`…); `- move …` lines are ignored.
The summary then reads `FakeAgent set data-inspa-edit="a" and style paddingLeft var(--space-5) on <Button> at …`.

**State lines (#265).**
Lines `- :<state> <css-prop>: <value>` (e.g. `- :hover background-color: var(--color-success) (token --color-success)`) go into the CSS rule named by that state's `- :<state> rule: <selector> in <file>` line,
not the JSX:
an existing declaration of the property is replaced (`background-color` replaces a `background` shorthand), anything else is appended,
and a missing rule is added right after the last rule for its resting selector or one of its states (`.btn--secondary:disabled` after `.btn--secondary` / `.btn--secondary:hover`),
else at the end of the file (`applyStateRule` in `state-rules.ts`, #453).
No `rule:` line with a file → the edit fails with `FakeAgent: no CSS rule given for :<state>`.
With only state lines the JSX is left alone and the summary reads `FakeAgent set background-color var(--color-success) in .btn--primary:hover (src/components/Button.css)`.

**Breakpoint lines (#395).**
Lines `- @media (max-width: <n>px) <css-prop>: <value>` go inside a matching `@media (max-width: <n>px) { <selector> { … } }` block of the stylesheet named by `- @media (max-width: <n>px) rule: <selector> in <file>` (`applyMediaRule` in `breakpoints.ts`):
an existing block for that query is reused (its rule updated or added), else a new block is appended; values stay `var(--token)`.
No `rule:` line → the edit fails with `FakeAgent: no CSS rule given for @media <query>`.
With only breakpoint lines the JSX is left alone and the headline is `Restyled the selected element at (max-width: <n>px)`.
`discoverBreakpoints(root)` / `findElementRule(root, src)` back `GET /api/breakpoints`.

**Add variant lines (#455).**
A prompt with `- add-variant component|file|prop|value|from: …` lines (what `addVariantPrompt` in `add-variant.ts` writes) is an Add variant edit and nothing else happens:
`"<value>"` is appended to the prop's string union in `file` (its own annotation, else the local `type` alias it names; `addUnionMember`),
and every rule of the first `- add-variant stylesheet:` file whose selector names the `from` value (`.btn--secondary`, `.btn--secondary:hover`) is copied with the new value in its place,
appended under a `/* <value>: added by Add variant, from <from> */` comment (`copyVariantRules`).
No union → the edit fails with `FakeAgent: no string union for <prop> in <file>`.
The summary reads `FakeAgent added variant="ghost" to <Button> in src/components/Button.tsx and copied the secondary styles in src/components/Button.css` and the headline `New ghost variant of Button`.

**Check pass retry (#444).**
When `runEdit` runs with `checkPass` and the step fails the check, the FakeAgent is called once more with `task.check` (the blocking findings; the prompt also gets them as numbered prose lines).
That retry writes the same style entries (or the background colour) with every value a finding names replaced by `var(<suggestion>)`, the token the finding suggests (`fakeCheckFix`); a finding with no suggestion is left as it is.
With `fake:stubborn` in the prompt it ignores the findings and writes the same values again, so the step lands marked.
The summary adds ` (after the check, N findings)` (`, ignored` with `fake:stubborn`).

**Open runs (#1133, `agent/fake-open.ts`).**
A prompt with nothing selected (`task.openRun`) is planned first by `planOpen`, then edited. The plan:
a request about every screen ("every screen", "all pages", "everywhere", "whole app") plans the first shell file (`openRun.shell`; with no router, the entry's first imported component) for `*`;
otherwise the screen whose route or name the prompt names (singular or plural), else the screen in focus, else the first on the canvas, else the first with a page file;
with no router, the entry's file the prompt names by its base name, else the first component the entry imports, else the entry. No file at all → no plan line, and the run fails with nothing changed.
The edit appends `// FakeAgent open run: <prompt>` to each planned file (never its stylesheets) and the summary reads `FakeAgent open run changed <files> for <screens> (plan: …)`.
With `fake:wider` in the prompt the scoped attempt asks for a wider search, so the open retry makes the edit (`widened`).

Notes: apart from those style lines the prompt text is ignored.
Attributes go right after the tag name, so a later `{...spread}` containing `style` wins over the fake style.
`new FakeAgent({ delayMs })` adds an artificial delay for demos; with `getAgent()`, set `INSPA_FAKE_DELAY_MS=<ms>` (#256).
The delay ends early when the edit is cancelled.
`new FakeAgent({ holdFile })` (with `getAgent()`: `INSPA_FAKE_HOLD_FILE=<path>`, made absolute) holds every run before editing,
after the `FakeAgent: editing …` status, until that file exists (checked every 50 ms), so a test decides when the edit goes on;
delete the file to hold the next run again.
A cancel ends the hold at once, like the delay.
Still held after `holdTimeoutMs` (default `FAKE_HOLD_TIMEOUT_MS`, 120 s),
the run fails with `FakeAgent: still held after 120 s: the hold file <path> was never created (INSPA_FAKE_HOLD_FILE; create the file to let the edit go on)`.
The e2e specs use it through `e2e/fake-hold.ts` (the [Testing and CI](https://inspa.app/docs/testing.html) docs page, "Holding the fake agent").
Right before every file it writes it calls `RunOptions.beforeWrite(file)`, as an adapter that can tell does (#1592), so Inspa knows what the file held when the agent wrote over it.
When the task carries a planned `direction` (#188), the summary is prefixed with `<direction name>: `.
Its `headline` (#334) is always `New background colour on the selected element` (`Restyled the selected element` with style lines; `New <state> style` with only state lines),
prefixed `<direction name>: ` (lower-casing the first letter) for an option and suffixed ` (+N more)` for a multi-select (`fakeHeadline`).
When the task carries `history` (chain editing, #207), the FakeAgent ignores it but appends ` (with N earlier step[s])` to the summary, so tests can see the history arrived.
When the task carries reference `images` (#269),
the FakeAgent ignores their content but emits the status `FakeAgent: received N image[s]` (right after `FakeAgent: editing …`) and appends ` (with N reference image[s])` to the summary (after any history note),
so tests can assert the images arrived.
When the task carries an `asset` (#296, asset drop), the FakeAgent also sets `data-inspa-asset="<path>"` on the target element and appends ` and data-inspa-asset="<path>"` to the summary.
`assets.ts` holds folder detection, naming, the 2 MB cap and the SVG check;
`runEdit({ asset })` writes the file after the "before" snapshot, so it is part of the edit's changed files.

**Modes (#1370).**
Like the real adapters, the FakeAgent's result says how the task ran:
`mode: "scoped"` when all its elements are in one file (see `scopedFiles` in `src/agent/mode.ts`), else `mode: "open"`.
It does not limit its own writes.
With `fake:wider` anywhere in the prompt (`FAKE_WIDER_HINT`), its scoped run changes nothing and answers `NEEDS_WIDER_SEARCH: …`, so the edit is made by the open retry:
the result has `mode: "open"`, `widened: true`, a summary ending in "Needed a wider search: …" and the usage of both runs added up;
the status `Needs a wider search (…); running again on the whole project` is emitted between them.

**A behaviour change (#239).**
With `fake:sort` in the prompt (`FAKE_SORT_HINT`), the FakeAgent makes its usual edit and also appends `fakeSortLine(file)` to the selected element's file once:
`const fakeOverdueFirst = (rows: Array<{ overdue?: boolean }>) => [...rows].sort(…);` (untyped in a `.js`/`.jsx` file), never called, so the app still renders.
Its summary ends ` and sorted overdue rows first in <file>`.
The Visual only check (`src/guardrails/visual-only.ts`) reads that line as `sorting/logic`, so the step carries `behaviourChange` and the session hand-off PR marks it "**Behaviour change**".
With Visual only on (the default), such a step is held for approval (reason `behaviour`), and so is a `fake:sort` option picked with `POST /api/variants/continue` or a `fake:sort` component preview kept: their answer carries `needsApproval` and no step until `POST /api/runs/approve`.
Its usual edit (`style` plus `data-inspa-edit`) is visual: `data-inspa-*` are Inspa's own markers.

**Several files at once (#1367).**
`runEdit` splits a multi-selection whose elements are in several files into one `agent.run` per file, at the same time (`src/edit/groups.ts`; each task carries `part: { index, of, otherFiles }`).
The FakeAgent runs each part like any scoped edit, so with `INSPA_FAKE_DELAY_MS` three files take about one delay, not three.
`fake:stuck:<file>` in the prompt (`FAKE_STUCK_HINT`) makes its scoped run on an element of that file answer `NEEDS_WIDER_SEARCH: …`:
as a single edit that widens (like `fake:wider`);
as one part of a parallel multi-select it fails only that file (`PartIncomplete`), and the others land.

**Guest runs (#240).**
A task with `sandbox: "guest"` is a guest's run: edit tools only, no shell, network or env, no secret files (`src/agent/guest-sandbox.ts`).
`fake:try:<Tool>[:<path>]` in the prompt (`FAKE_TRY_HINT`) makes the FakeAgent try that tool call before it edits, decided by the same guard as a Claude run (`checkToolUse` with the task's `sandbox`):
each try is a `tool` event (`Read .env: refused. A guest's run can't read or change .env: …` when refused), an allowed Read really reads the file,
and the summary gains ` (tools: refused Read .env, …)`. In a guest's run its own writes pass the same check, so it never writes a secret file.
Paths are checked as given and as the file they really open (symlinks, Windows short names, trailing dots and spaces, `:` streams).
Codex and Cursor refuse a guest's run before it starts (`SandboxUnavailable`): they report a shell or file call only once it has run.

**Multi-select (#257).**
When the context carries `also` (more selected elements),
the FakeAgent makes the same edit (same letter, same style lines) on every one of them, each at its own `file:line[:col]`,
reading and writing each file once (bottom-up, so earlier targets' columns don't move).
`changedFiles` lists every file, the primary's first, and the summary gains ` and N more (file:line, …)` after the primary's location.
When the prompt has one block per target (`<Tag> at <file>:<line>…:` followed by its `- prop: value` lines, as the page audit's Snap all writes them, #403),
each target gets its own block's lines instead of all of them (`parseFakeBlocks`).

**Show edits (#272).**
The FakeAgent's edit is on the target element's opening tag, so the option's diff changes that tag's line (or, for a multi-line tag, the line(s) where it wrote the `style` prop).
The variant compare view turns the diff into those new-side lines and the option's overlay outlines the element stamped there (or the nearest stamped element opened above the change), so tests can rely on:
badge `1` on the selected element (all of its instances, if it is rendered in a loop), with `background-color: <before> → var(--inspa-fake-<letter>)`'s computed colour on hover.
Multi-select edits (`also`) are outlined the same way, one badge per element.

**Plan (#188).**
`FakeAgent.plan({ n })` answers `Here is the plan:` followed by the JSON `{"directions": fakePlanFor(n)}`.
Direction `N` is named `FAKE_DIRECTION_NAMES[N % 5]` = `Warm`, `Cool`, `Fresh`, `Alert`, `Soft` (with ` 2`, ` 3`, … appended on later cycles) and lists the two changes its edit really makes:
`background var(--inspa-fake-L, C)` and `mark the element data-inspa-edit="L"`.

**Plan first (#736).**
`FakeAgent.planEdit({ prompt, context })` answers a sentence followed by the JSON `fakeEditPlanFor(req)`:
two steps (the background and the `data-inspa-edit="a"` mark its edit really makes),
`files` = the target's file (plus any multi-selected files), `components` = the target's component, `tokens` = `["--inspa-fake-a"]`,
and one question, `FAKE_PLAN_QUESTION`.
A run with an approved `task.plan` appends ` (following a N-step plan[ with K answer(s)])` to its summary.

## ClaudeAgent (`INSPA_AGENT=claude`, default)

Uses the [Claude Agent SDK for TypeScript](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk) on your existing Claude Code login.
No API key is stored in this repo.
The SDK is a regular **dependency** of `@inspa/core` (#184), so `npm ci` always installs it;
it is still `import()`ed lazily on first use, so tests and the FakeAgent never load it.
It is published by Anthropic under its own terms (not an open-source licence; see the package's `LICENSE.md`):
Inspa only declares it as an npm dependency, it does not vendor or redistribute it.

Restrictions: runs with `cwd` = the project;
only `Read`, `Edit`, `MultiEdit`, `Write`, `Glob`, `Grep`, `LS` are allowed, and every path they touch must be inside `cwd` (`checkToolUse`);
`Bash`, web and sub-agent tools are disabled.
Not exercised by tests (they use a stubbed `query`).

Try it by hand: see **Try Claude by hand** below.

Optional: `new ClaudeAgent({ model, maxTurns })`.

## OpenAIAgent (`INSPA_AGENT=openai`, #530)

Uses the [Codex SDK for TypeScript](https://www.npmjs.com/package/@openai/codex-sdk) (`@openai/codex-sdk`, Apache-2.0, maintained by OpenAI in `openai/codex`),
which drives the Codex CLI that it installs (`@openai/codex`, Apache-2.0, a native binary per platform, like the Claude SDK).
A regular dependency of `@inspa/core`, loaded lazily.
Sign in once with `npx codex login` (ChatGPT) or set `OPENAI_API_KEY`/`CODEX_API_KEY`;
`inspa doctor` checks for the key or Codex's `auth.json` (`$CODEX_HOME`, default `~/.codex`).
`codex exec` itself reads only `CODEX_API_KEY`, so `OPENAI_API_KEY` is passed to the SDK as its `apiKey` (`codexClientOptions`; `CODEX_API_KEY` wins if both are set).
Top-level Codex `error` events (e.g. "Reconnecting...
2/5" while it retries) are shown as status;
only `turn.failed`, or a stream that ends without `turn.completed` after an error, fails the run.

Parity with ClaudeAgent:
the same prompt (`buildClaudePrompt`), the same `EditResult` and headline, `maxTurns` (default 30; counts commands, file changes and tool calls), and `plan()` returns the same JSON directions answer.
Reference images are written to a temp folder outside the project for the run and passed as `local_image` inputs.

Restrictions: Codex has no per-tool permission hook, so it runs in its own OS sandbox:
`workspace-write` with the working directory = `cwd`, `/tmp` and `$TMPDIR` not writable, no network, no web search, never asks for approval;
planning runs `read-only`.
Every file change Codex reports is also checked against `cwd` and fails the run if it is outside.
Unlike Claude here, Codex can run shell commands inside the sandbox (the prompt tells it not to);
`changedFiles` lists the files Codex's patches changed, so a write made by a command would be missing from it (single edits still see it: `runEdit` diffs a snapshot of the tree; options commit the whole worktree).

Model: `new OpenAIAgent({ model })`, else `INSPA_MODEL` via `getAgent`; `default` (or unset) = your Codex default.
`OPENAI_MODELS` is the static list for the Settings picker (#524), from the catalog bundled with Codex 0.167.0.
Tests inject a `codex` stub (`new OpenAIAgent({ codex })`) and never call the real API.

By hand (needs your Codex login): `cd examples/ledgerly && INSPA_AGENT=openai node ../../packages/cli/bin/inspa.js`, then prompt an element.

## Snapshot + undo (`src/snapshot.ts`)

Undo one agent edit without touching anything else in the designer's working tree:

```ts
import { snapshot, recordEdit, restore, UndoConflictError } from "@inspa/core";

const snap = await snapshot(root);   // before the agent runs
await agent.run(task, { cwd: root });
const edit = await recordEdit(snap); // right after it finishes (JSON-serialisable)
await restore(edit);                 // → { restored: [...], removed: [...] }
```

- Requires `root` to be inside a git repo.
  Every non-ignored regular file (tracked + untracked) is hashed byte-for-byte with `git hash-object --no-filters`;
  the pre-edit blobs go into `.git/objects` (unreferenced, cleaned by `git gc`).
  The index, HEAD, refs, stashes and the user's uncommitted changes are never touched.
- `restore` reverts only the files that differ between `before` and `after`:
  modified files get their exact old bytes back (CRLF preserved), files the agent created are deleted (plus empty directories it created), files it deleted are recreated.
- If any of those files changed again after `recordEdit`, `restore` throws `UndoConflictError` (`.files` lists them) and changes nothing.
- Without `recordEdit`, `restore(snap)` treats every change since the snapshot as the agent's.
- `changedSince(snap)` lists the files an undo would revert.
  Gitignored files, symlinks and submodules aren't tracked.

## Sessions: checkpoints, undo/redo, drop a step (`src/session/session.ts`)

A session is a designer's chain of edits as numbered checkpoints (#204), the base for chain editing and multi-edit PRs.

```ts
const s = await createSession(root, { name: "Invoice polish" }); // checkpoint 0 = current tree
await checkpoint(s, { kind: "prompt", prompt, src: "src/App.tsx:12" }); // 1, 2, ...
await undo(s); await redo(s); await goTo(s, 0);
await stepDiff(s, 2);            // FileDiff[] for step 2 (diff(s, from, to) for any range)
await dropStep(s, 1);            // later checkpoints rebuilt without step 1
const again = await loadSession(root, s.id); // or listSessions(root)
```

- Each checkpoint is a commit of the working tree under `root` (untracked included, ignored files excluded), built with a temporary `GIT_INDEX_FILE` + `git commit-tree`.
  Checkpoint 0's parent is HEAD at session start.
  The private ref `refs/inspa/sessions/<id>` points at the newest checkpoint.
  HEAD, the index, branches and stashes are never touched.
  Metadata: `<root>/.inspa/sessions/<id>.json`.
- `goTo`/`undo`/`redo` rewrite only the files that differ, and throw `SessionConflictError` (`files`) if any of them was hand-edited since the current checkpoint.
  A checkpoint after an undo drops the redo tail.
- `dropStep(n)` reverse-applies step n to each later checkpoint (`git apply -R --3way --cached` on a temp index).
  On conflict it throws `SessionConflictError` and leaves the session, ref and working tree unchanged.

## Try Claude by hand

`try-agent` runs one agent edit on a **throwaway copy** of the demo (`examples/ledgerly`):
it copies the demo to a temp dir, commits it to a fresh git repo, runs the adapter on one element, prints the streamed events and the resulting `git diff`, and deletes the copy.
The real demo is never edited.
From `product/`:

```sh
claude                                                   # once: sign in, then quit
npm run try-agent -w packages/core -- --prompt "make the table denser"
```

Options:
`--file <path>` (default `src/billing/InvoiceTable.tsx`),
`--line <n>` (default: the first line that starts with a JSX tag, i.e. the `<table>`), `--keep` (keep the temp copy and print its path),
`--agent claude|fake` (default `$INSPA_AGENT`, then `claude`).
The script compiles `packages/core` first (`tsc`), then runs `dist/try-agent-cli.js`.
The agent gets the context builder's output (`buildContext` → `toEditContext`):
target, enclosing component, surrounding source and the project's tokens.

Offline (no AI), as CI does: `INSPA_AGENT=fake npm run try-agent -w packages/core -- --prompt "make it denser"`.

Expected output (the fake agent's; with Claude the `[text]`/`[tool]` lines and the diff are Claude's own):

```text
Copied …/product/examples/ledgerly → /tmp/inspa-try-BRpi96
Agent: fake
Target: <InvoiceTable> src/billing/InvoiceTable.tsx:11
Prompt: make it denser

[status] FakeAgent: editing src/billing/InvoiceTable.tsx:11
[file-changed] Edited src/billing/InvoiceTable.tsx
[status] FakeAgent set data-inspa-edit="a" and backgroundColor var(--inspa-fake-a, #fde68a) on <table> at src/billing/InvoiceTable.tsx:11

Summary: FakeAgent set data-inspa-edit="a" and backgroundColor var(--inspa-fake-a, #fde68a) on <table> at src/billing/InvoiceTable.tsx:11
Changed files: src/billing/InvoiceTable.tsx

diff --git a/src/billing/InvoiceTable.tsx b/src/billing/InvoiceTable.tsx
@@ -8,7 +8,7 @@ export interface InvoiceTableProps {
-    <table className="invoice-table">
+    <table data-inspa-edit="a" style={{ backgroundColor: "var(--inspa-fake-a, #fde68a)" }} className="invoice-table">

Deleted the temp copy (pass --keep to inspect it).
```

If you're not signed in (or the SDK failed to load), it exits with code 1 and says how to fix it:

```text
Claude run failed: …

To fix:
  1. Sign in to Claude Code (once):    run `claude` and sign in (or set ANTHROPIC_API_KEY)
  2. If the SDK failed to load:        npm ci   (from product/; it ships with Inspa)
  Or try offline with the fake agent:  INSPA_AGENT=fake npm run try-agent -w packages/core -- --prompt "..."
```

`src/try-agent.test.ts` runs it with the fake agent and with a stubbed missing SDK, so it stays covered in CI.

## Edit jobs: `runEdit`

`runEdit` runs one point-and-prompt edit: selection + prompt → context → agent → files changed.
It starts immediately and returns a job you can iterate for typed events (types in `src/edit/events.ts`):

```ts
import { runEdit, getAgent } from "@inspa/core";

const job = runEdit({
  root: "/path/to/app",                          // must be inside a git work tree
  selection: { src: "src/App.tsx:7:7", component: "App" }, // the overlay's data-inspa-* values
  prompt: "make this more prominent",
  agent: getAgent("fake"),
  // buildContext?, timeoutMs? (default 5 min, 0 = none), signal?, cancelGraceMs? (default 2s)
});
for await (const event of job) console.log(event.type);
// started → context → agent-output* → files-changed → done
// or … → error { reason: busy | timeout | cancelled | invalid-request | context-failed | agent-failed | git-failed }
```

- `runEdit` never throws; every failure is an `error` event (also `await job.result` for the last event).
- One job per `root`: a second call while one runs gets a single `error` with reason `busy`.
  `isEditRunning(root)` tells you up front.
  The root is free again by the time `done`/`error` is delivered.
- `timeoutMs` is timed from the agent's start.
  Timeout, `signal`, and `job.cancel()` abort the agent's `AbortSignal`, wait up to `cancelGraceMs` for it to stop, then emit `error` (with `files` it had already changed, if any).
- `files` are paths relative to `root`, from `git status --porcelain` plus content hashes before vs after, so local edits that were already there are not reported, but a further edit to an already-dirty file is.
- `buildContext` defaults to `projectContext` (the context builder: `buildContext` + `toEditContext`, with tokens);
  pass `minimalContext` (target, props, ±15 lines, no tokens) or your own function to change it.

## Variants (`createVariants`, `cleanupVariants`)

"Give me 3 options": `createVariants({ root, n, slug, task, agent })`

1. creates `n` git worktrees under `<root>/.inspa/worktrees/<slug>-a|b|c` on new branches `inspa/<slug>-a|b|c` from the current `HEAD` (if any of those branches exist, `-2`, `-3`, … is appended to the slug);
   `.inspa/` is added to `.git/info/exclude`, so `git status` stays clean;
2. runs the agent in every worktree **in parallel** (`task.variant` = 0, 1, 2 so each option differs) and commits the result on the variant's branch (`inspa: <prompt> (variant a)`);
3. starts a dev server per worktree on a free port:
   by default `npm run dev -- --port <p> --strictPort` (Vite's flags), resolved once the port answers HTTP.
   The worktree has no `node_modules` of its own; Node and npm find the app's by walking up the directory tree.
   Override with `startDevServer` (tests pass a mock).

It returns `Variant[]` (`{ id, letter, branch, url, worktree, appDir, baseRef, changedFiles, summary }`).
A variant whose agent fails is removed and reported through `onEvent`; if all fail, everything is cleaned up and it throws.

`cleanupVariants({ root, variants, keep })` stops every dev server, removes every worktree, and deletes every branch except `keep` (the picked one, which handoff pushes).
`cleanupVariantsOnSignal()` does that for all live variants on Ctrl+C / SIGTERM, then exits with code 130.
The CLI exposes this as `POST /api/variants` and `POST /api/handoff` (see `packages/cli/src/api.ts`).

**Retry / More like this (#444).**
`regenerateVariant({ root, variants, id, task, agent })` re-runs one option with its same direction (`task.attempt` = 2, 3, …) from the same base commit on a new branch `inspa/<slug>-retry-<letter>`,
and only then removes the old option's worktree, branch and dev server (on failure it throws and the old one stays).
`moreLikeVariant({ … })` keeps option `id` and replaces every other option, keeping their letters,
with a run on `inspa/<slug>-like-<letter>-<x>` that starts from the base option's diff (applied uncommitted, so the new option's diff still runs from the original base and Pick applies all of it) with `task.basedOn` set.
Both return `{ variants, replaced, failures }` in board order.
The FakeAgent's attempt `k > 1` writes `var(--inspa-fake-L-k, FAKE_PALETTE[(N + k - 1) % 5])` and appends ` (attempt k)` to the summary;
with `basedOn` it appends ` (like option X)`.
The CLI exposes both as `POST /api/variants/regenerate { id, mode: "retry" | "more" }`.

Try it by hand on the demo (from `product/`, after `npm run build`):

```sh
node -e '
import("@inspa/core").then(async ({ createVariants, cleanupVariants, FakeAgent }) => {
  const root = "examples/ledgerly";
  const vs = await createVariants({ root, n: 2, slug: "try", agent: new FakeAgent(),
    task: { prompt: "try", context: { target: { file: "src/billing/InvoiceTable.tsx", line: 11 } } } });
  console.log(vs.map((v) => `${v.branch} ${v.url}`));
  await new Promise((r) => setTimeout(r, 30000));   // open the URLs
  await cleanupVariants({ root, variants: vs });
});'
```
