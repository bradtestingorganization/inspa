# The inspa/ design workspace

> Format of the committed `inspa/` folder, from the "Simple and Pro" pages of the inspa master doc (mirrored in `docs/architecture.md`, "Simple and Pro, and drafts"). The master doc wins. Owned by the drafts lane (`docs/ownership.md`).

Every project inspa opens has two folders at its root:

| Folder | In git | Holds |
| --- | --- | --- |
| `inspa/` | committed | what the team shares: the canvas, house rules, drafts |
| `.inspa/` | ignored (its own `.gitignore` of `*`) | caches: worktrees, screenshots, parse caches, the lock |

Nothing in `inspa/` is built into the app, and the app never imports from it.

## Layout

```
inspa/
  README.md              what this folder is; written once on first use, never overwritten
  canvas.json            the canvas layout, readable JSON
  rules.md               house rules, plain Markdown
  drafts/
    <name>/              one draft: real code
      A.tsx  B.tsx ...   the takes; import the app's own tokens and components
      intent.md          how it came to be (below)
      shots/             a screenshot per take, for reviewers and agents
```

Names, in code (`packages/core/src/design-workspace.ts`): `DESIGN_DIR`, `DESIGN_README_FILE`, `DESIGN_CANVAS_FILE`, `DESIGN_RULES_FILE`, `DESIGN_DRAFTS_DIR`, `DRAFT_INTENT_FILE`, `DRAFT_SHOTS_DIR`.

## Finding and creating it

- `findDesignWorkspace(root)`: `<root>/inspa` when it is a folder, else `undefined`. Never writes.
- `ensureDesignWorkspace(root)`: creates `inspa/` and `inspa/drafts/` when missing and writes `inspa/README.md` when there is none (an existing README is kept as it is). Throws when `inspa` exists and is not a folder. Call it only when inspa is about to write into the workspace, so opening a project never adds a folder to it.
- `draftDir(root, name)`: `inspa/drafts/<name>`. A draft name is a lower-case slug (`isDraftName`: letters, digits and hyphens, not first or last, at most 64 characters), the same rule as prototype slugs, so a name can never leave the folder.

## `rules.md`

House rules the team writes ("Buttons are always `<Button>`"). Every agent edit reads them, and a list item that starts with "Allow" and names values in backticks (`` - Allow `2px` for optical nudges ``) tells the design check not to flag those values (`packages/core/src/rules.ts`).

- Read from `inspa/rules.md`. When that file does not exist, `.inspa/rules.md` (where projects kept them before the workspace) is read instead.
- An `inspa/rules.md` that exists but is empty means "no house rules"; the old file is not read.
- Saving from the House rules dialog writes the file that is read (`houseRulesFile(root)`), so a save is never hidden by the other file. A project with neither file still gets `.inspa/rules.md` for now; switching new saves to `inspa/rules.md` is a follow-up on #27 (it changes the dialog's copy, the CLI's messages and their tests).

## `canvas.json`

The canvas document (frames, layout, sections, notes, sketch marks, comment anchors, the run queue, the drafts index) as readable JSON. Live, it is a Yjs document synced through Cloud (`docs/architecture.md`, "Where state lives"). Today the layout is still kept in git-ignored `.inspa/workspace.json` (`packages/core/src/workspace.ts`); moving it here is not part of #27.

## Drafts

A draft is real code in `inspa/drafts/<name>/`, rendered by inspa's harness with no route. Everything inplace kept in `.inspa/prototypes/` and `.inspa/proposals/` moves here (#28).

- A draft may import the app's tokens and components and nothing the app couldn't. The app never imports a draft. Lint enforces both directions, through one check: `checkDraftImports(root)` (`packages/core/src/draft-imports.ts`, #135), which returns `{ file, line, specifier, rule }` findings and only reads.
  - `app-imports-draft`: a source file outside `inspa/` whose import (a relative path, or a tsconfig/jsconfig `paths` or `baseUrl` alias) resolves into `inspa/`.
  - `draft-imports-outside`: a file under `inspa/drafts/` that imports a bare package not in the root `package.json` `dependencies` or `devDependencies`, a path through a `.inspa/` folder, or a path that leaves the project root.
  - Allowed from a draft: the app's own files (`src/` and anything else in the project outside `.inspa/`), the draft's other files, **other drafts** (a take can reuse a proposal's component before it is promoted), Node built-ins, and the app's declared packages.
  - Files read: git's tracked and untracked files that are not ignored, or a walk when the project has no git; `node_modules/`, `dist/` and `.inspa/` are always skipped. A project with no `inspa/` folder has no findings.
- An off-system value in a draft is a proposed token, shown in the design check as a proposal, not an error.
- Hand-offs leave unpromoted drafts out. A promoted draft's folder is marked handed-off, not deleted.
- Teams that don't want the folder on `main` keep it on a side branch (`inspa/workspace`) or on this computer only (a Settings choice).

### Where prototypes and proposals go (#28)

From the master doc's drafts folder (`welcome/A.tsx B.tsx C.tsx`, `stat-card-dense/StatCardDense.tsx`). Names in code: `DRAFTS_PATH`, `DRAFT_FIRST_TAKE`, `screenDraftFile`, `proposalDraftName`, `proposalDraftFiles` (`packages/core/src/design-workspace.ts`). Paths are root-relative with `/`, as git and the dev routes name them.

| inplace | inspa |
| --- | --- |
| `.inspa/prototypes/<slug>.tsx` (+ New screen) | `inspa/drafts/<slug>/A.tsx`: a one-take draft; the hidden route stays `/__inspa/proto/<slug>` |
| `.inspa/proposals/<Name>.tsx` (Make component) | `inspa/drafts/<kebab>/<Name>.tsx`, the folder in kebab case (`StatCardDense` → `stat-card-dense`) |
| `.inspa/proposals/<Name>.json` (where it came from) | `inspa/drafts/<kebab>/<Name>.json`, beside the component |

- A proposal name whose kebab folder is not a draft name (over 64 characters) has no draft folder and is refused. `HtmlBox` and `HTMLBox` share `html-box`; the sidecar names the component, so the second one is refused while the first exists.
- A screen draft and a proposal cannot share a folder: a proposal whose folder a screen has is refused, and + New screen skips a slug a proposal's folder has (`invoice-list` → `invoice-list-2`).
- Because `inspa/` is committed, session steps no longer force-add these files past `.gitignore`.
- Sketches sent with + New screen stay in git-ignored `.inspa/sketches/` for now: they are references, not drafts (`intent.md` `references:` takes them over in #29).
- The sidecar `<Name>.json` (source file, line, column, markup, tag, Promote's target) is not on the master doc's board, which shows only `intent.md` as a draft's record. It stays beside the component as plain machine data; whether its fields move into `intent.md` front matter is decided with `intent.md` in #29.

Where this stands: the name and folder rules above hold today (`checkFreeName` in `packages/core/src/proposals.ts`, `freePrototypeSlug` in `packages/cli/src/prototypes.ts`), so nothing made now is stuck when the files move. The files themselves are still written to `.inspa/prototypes/` and `.inspa/proposals/`: the move needs the engine half (#45: the dev routes, session tracking and hand-off) in the same landing.

### `intent.md`

One per draft (#29): Markdown with a front-matter block, read first by the agent that later builds the real screen and shown on the hand-off.

```
---
draft: welcome
status: picked B          # sketch | draft | proposal | handed-off
by: Maya, with Claude Code
references: [onboarding-ref.png, linear.app/welcome]
---
## Asked
"First screen after sign-up. Calm, one action, show the
 dashboard is already full of their data."
## Takes
A  stat-first, two cards      # rejected: "too busy"
B  big preview, one button    # picked, 3 votes to 1
C  split layout               # rejected: weak on phone
## Off-system
--radius-xl: 20px  proposed token, not in tokens.css
```

Read and written only by `packages/core/src/draft-intent.ts` (public from `@inspa/core`):

- `parseIntent(text)` → `IntentRecord` (`draft`, `status`, `by`, `references`, `asked`, `takes`, `offSystem`, and `source`, the text it came from). Never throws; a missing key or section is empty.
- `formatIntent(record)` → the text. For a parsed record it rewrites only what the record changed: keys and sections it does not know, comments, blank lines and the spacing of untouched lines come back byte for byte, so a hand-edited file survives.
- Updaters with no I/O, each returning a new record: `withTake(record, take)` (adds, or replaces the take with that letter where it stands), `withPick(record, letter, why)` (status `picked <letter>`, that take's note `picked, <why>`, an earlier pick's note removed), `withReference(record, ref)` (once), `withStatus(record, status)`.
- `readIntent(root, name)` (undefined when the draft has none) and `writeIntent(root, name, record)` (calls `ensureDesignWorkspace`, creates the draft folder, refuses a bad name or a record for another draft, writes through a temp file, returns the record as written). `isIntentStatus` and `pickedTake` read the status.

The rules the reader follows:

- Front matter: `draft`, `status` (`sketch`, `draft`, `proposal`, `handed-off`, or `picked <A-Z>`; any other value is kept in the file but left out of the record), `by`, `references` (`[a, b]`, or one `- item` per line). A `#` after a space starts a comment (`status: picked B   # sketch | ...`), kept when the value changes. Values that would not read back plain are written in double quotes.
- `## Asked`: the prompt, in double quotes; lines after the first are set in one space.
- `## Takes`: one line per take, `<letter>  <summary>`, then `# <verdict note>` when there is one. A new or changed note lines up with the notes already there. The first line for a letter wins.
- `## Off-system`: one line per proposed token, `<token>: <value>`, then two or more spaces and a note.
- Headings match without case (`## off system` is Off-system). Anything else, other `##` sections and text before the first one included, is the team's and is kept where it is.

### `shots/`

A screenshot per take, so reviewers and agents can see a draft without running it. The master doc does not name the files yet; whoever first writes them (#28, #29) records the naming here.

### Blank drafts (#217)

From the master doc's PANEL-Actions board (P0-7, gate test 5: six library components dragged into an empty draft become on-system flex/grid code with 0 off-token values). A designer drops components anywhere in an empty draft; `inferDraftLayout(placements, spacingTokens)` (`packages/core/src/draft-layout.ts`, public from `@inspa/core`) turns that free arrangement into a layout tree. It is pure; writing the draft's code from the tree is part 2.

- A `DraftPlacement` is `{ id, component, importPath, props?, x, y, width, height }`, in px from the draft's top-left corner. The tree's nodes are `flex` (`direction` row or column, `gap`, `padding?`, `align`, `justify`, `children`), `grid` (`columns`, `gap`, `padding?`, `children` row-major) and `item` (`placement`).
- Placements split recursively: into bands stacked top to bottom (a column) where their vertical extents don't overlap, else into bands side by side (a row) where their horizontal extents don't overlap.
- Equal-sized items (within 2px or 5%) in 2+ rows and 2+ columns become a `grid`, at any depth: a heading above 2×3 tiles is a column of [heading, grid], and a sidebar beside 2×2 tiles is a row of [sidebar, grid].
- Boxes that overlap so that neither split separates them are stacked in reading order (top-left first, ties by id) in a column with no gap. Nothing is dropped.
- A gap is the median space between neighbours; the root's padding is the content's inset from the draft's corner (the smaller of left and top). Each snaps to the nearest spacing token through `nearestSpaceToken` (`--space-*`, `--spacing-*`, …; the same reader Wrap uses), so the tree holds token names (`--space-4`), never px. For a Tailwind project, pass its scale as tokens (`tailwindTokens(theme)`, `--spacing-4: 16px`).
- A space with no token to snap to is left out of the tree and listed in `offToken` (`{ path, property, px }`, `path` being child indexes from the root). It is empty whenever the project has any spacing scale. Spaces of 0.5px or less are no gap at all.
- `align` is the cross-axis edge the children share (start, then centre, then end; start otherwise). `justify` is always `start`: the gaps carry the spacing.
- Deterministic: the same placements, in any order, give the same tree.

## The ladder

Sketch (marks and notes in the canvas document) → draft (`inspa/drafts/`) → proposal (promoted into the app on the session branch) → hand-off (a pull request; the intent record goes into its summary).
