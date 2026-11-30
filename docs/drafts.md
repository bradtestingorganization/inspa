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
  fixtures/<name>.json   recorded API fixtures (engine, #242): `{ version: 1, name, fixtures }`, credentials redacted
  context/               the project's context for agent runs (#595, below): links, transcripts, docs, files
  drafts/
    <name>/              one draft: real code
      A.tsx  B.tsx ...   the takes; import the app's own tokens and components
      intent.md          how it came to be (below)
      arrangement.json   a blank draft's free arrangement, readable JSON; its A.tsx is derived from it (below)
      A.module.css       a blank draft's layout styles (A.css without CSS Modules); none with Tailwind
      shots/             a screenshot per take, for reviewers and agents
      context/           the draft's own context until Make it real moves it to inspa/context/ (#595)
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
  - Its callers (#392). **On write**, `checkDraftImports(root, { draft })` keeps one draft's findings: its own files' imports and app files whose import resolves into its folder. `draftImportWarning(root, draft)` (`packages/cli/src/prototypes.ts`) turns them into a step warning, `{ findings, lines, sentence }`: Pro shows `lines` (`file:line specifier (rule: why)`), Simple shows `sentence`, one plain sentence with no path ("This draft uses something the app doesn't have."). A clean draft gives no warning and no extra step text. Three write paths call it today: Make component's create and rename (`proposals-api.ts`), New screen's run (`prototypeImportWarning(root, slug, status)` from `edit-api.ts`'s `runJob` once the run is done, or `draftImportWarning` for an edit inside a draft folder; #361), and a blank draft's arrangement (`PUT` in `prototypes.ts`). Each answers it as `draftImports` (New screen also on the streamed `done` event) and ends the step's summary with the sentence. ×3 takes keep their losers on a ref, not in `inspa/drafts/`, so they have no on-write call yet (engine, #258). In the editor, `draftImportNotice(reply.draftImports, depth)` (`packages/ui/src/modes/draftImports.ts`) picks what a step shows: the sentence at both depths, and the lines only where `depthFlags(depth).filePaths` (Pro); `draftImportText` gives the same as summary text without repeating a sentence the summary already ends with. The list, `GET /api/proposals`, carries the same `draftImports` on each proposal whose draft crosses the boundary now (`proposalsWithImports`: one whole-project check, then one per proposal only when it found something), and the proposal's Design panel shows it (`DraftImportsNote` in `packages/ui/src/CanvasProposals.tsx`: the sentence, plus the lines where file paths are shown), so the warning stays visible whenever the proposal is selected. The editor's step for create and rename still has to pass the reply's field through (editor, #312). This only reports: Simple's one automatic fix (FR-8) and Pro's Fix it may take it later. **For lint**, `node packages/core/dist/draft-imports-cli.js <root>` prints one finding per line and exits 1 when there are any, 0 when there are none, 2 for a root that is missing or not a folder. CI's `check` job runs it on every project in the repo with an `inspa/` folder through `scripts/draft-imports-all.mjs` (platform, #515), also `npm run lint:drafts`; it sits outside `npm run lint` because a clean clone has no `dist/` yet. `inspa check` failing on findings is engine's (#819).
- An off-system value in a draft is a proposed token, shown in the design check as a proposal, not an error. `proposedTokens(root, name)` (`packages/core/src/draft-tokens.ts`, #137) finds and names them; `isDraftFile(root, file)` tells the design check which files' findings are proposals (wiring it in is engine's). Both only read.
  - A proposal is `{ take, file, line, property, value, suggestedName }`: each literal colour, length (spacing, font size), radius or shadow in the draft's `.ts`, `.tsx` and `.css` files (not `shots/`) that the design check's matcher (`checkDiff`) flags and that no token of its family has (`discoverTokens`). `take` is the file name without its extension. A `box-shadow` / `text-shadow` declaration is one `shadow` proposal, its colour and offsets included; other values on its line are proposals of their own. A CSS shadow (`box-shadow: …`) ends at `;`, a brace or a quote, so a multi-shadow with commas is one proposal; a JS shadow (`boxShadow: …`) is an expression that ends at a top-level `,`, `;` or closing bracket, and each string literal in it is a shadow (`on ? "0 1px 3px #000" : "none"`). An unquoted expression with no string literal (`theme.shadow.md`, `sh`) is no proposal. A unitless JSX length (`borderRadius: 6`) is proposed in px (`6px`).
  - One value in several takes is one proposal, from the first file (the draft folder's own files by name, then its subfolders) and line. Colours compare by RGB, lengths by px.
  - `suggestedName` follows the project's naming: past a t-shirt scale's largest step the next one up (`20px` beside `--radius-lg: 16px` is `--radius-xl`), below its smallest the next one down, past a numbered scale's last step the next number (`--space-5` after `--space-4`); otherwise the family's prefix, or `--<property>-`, and the first free number (`--color-1`). A name is never one the project or an earlier proposal has.
  - The matcher only checks font sizes and radii against a scale the project has, so the check passes it probe tokens (`--inspa-probe-*`, value `-1px`): a project with no tokens still gets radius and font-size proposals. They also make a raw fallback (`var(--brand, #ff0000)`) count in a project with no tokens, as it does once a project has any token.
- Hand-offs leave unpromoted drafts out. A promoted draft's folder is marked handed-off, not deleted.
  - Drafts are committed with the project, so a hand-off branch keeps the base's `inspa/drafts/` exactly as it was: only the session's own draft changes (new, edited or deleted drafts) are left out, and a session that only changed drafts has nothing to hand off (`promotePrototypesInTree` in `packages/core/src/prototypes.ts`).
  - The PR body carries each promoted draft's intent record (`handoffIntentSection(root, names)`: what was asked, by whom, the pick and why, the other takes and their verdicts, what the pick was judged on, references, proposed tokens; designer text made safe and clipped), and once the hand-off is delivered the draft's `intent.md` says `status: handed-off` (`recordDraftsHandedOff(root, names)`); the folder stays. Both are in `prototypes.ts`; the session hand-off calling them is engine's (#854).
- Teams that don't want the folder on `main` keep it on a side branch (`inspa/workspace`) or on this computer only (a Settings choice). Below.

## Folders (#595)

Home's folders (master doc › C02 Home, Terms › Folder) are a person's own grouping of designs and drafts, from one project or several. They are per-computer Home metadata, `<configDir>/home-folders.json` beside the launcher's `recents.json`, and never in any repo: filing or moving an item never changes code or git state. `packages/cli/src/home-folders.ts`: `createFolder`, `renameFolder`, `deleteFolder` (its items go back to Unfiled), `fileItem(file, item, folderId | null)` (one folder per item; `null` is Unfiled) and `listFolders(file, known?)` (folders with counts, their items, and which of `known` is Unfiled). An item is `{ kind: "design", project, design }` or `{ kind: "draft", project, draft }` (`project`: the folder holding the draft, since draft names are per project). Written atomically, 0600 in a 0700 folder; a file that is not a folders file is moved aside to `home-folders.json.corrupt-<time>` and the list starts empty. A folder holds no context: the record is `{ id, name, createdAt }`, and the routes refuse a `context` field (422 `context-on-folder`).

## Context (#595)

Context (master doc › Decisions › Context, Terms › Context) is what an agent run should know: briefs, links, meeting transcripts, docs, images. A project's is `inspa/context/`; a draft's own is `inspa/drafts/<name>/context/`, so it lives wherever the draft lives (with the project, on the side branch, or on this computer only). `packages/cli/src/context-store.ts`:

- `addContext(root, { kind, name, content | url })`, `listContext(root)`, `removeContext(root, name)`; `addDraftContext` / `listDraftContext` / `removeDraftContext(root, draft, ...)` for a draft.
- Stored by kind: a link as `<slug>.link.md` (`# <title>` and `<url>`), a transcript as `<slug>.transcript.md`, a doc as `<slug>.md`, a file as `<slug>.<ext>` with its bytes (at most 10 MB). Names are slugged, so `../` cannot leave the folder; a taken name gets `-2`. Text (and text uploads, and link URLs) pass core's credential scan (`redactString`); a hit is refused with a plain sentence and nothing is written.
- `moveDraftContextToProject(from, draft, toRoot)`: Make it real moves the draft's context into `toRoot`'s `inspa/context/` and it is gone from the draft. A blank draft's Make it real calls it (below).

### Make it real for a blank draft (#722, FR-19)

Make it real links a draft to a repo (Decisions › Words, Wireframe kit; Terms › Make it real: "link it to a repo and choose where it lands"). It never converts or moves the canvas. `packages/cli/src/prototypes.ts`:

- `linkDraftToRepo({ from, draft, toRoot, placements })`: the draft's context moves into `toRoot`'s `inspa/context/`, and each placed wireframe kit part with a match in the repo's library becomes that component (`swapKitPlacements`: same position and size, its text as `children`; one with no match stays a kit part).
- `makeDraftReal({ from, draft, toRoot })`: the written form. It reads the blank draft's arrangement in `from`, links it, and writes it into `toRoot/inspa/drafts/<draft>/` with the swapped arrangement (`writeBlankDraft`), with its `intent.md`. The copy in `from` stays as it was apart from the moved context: nothing is deleted. A repo that already has a draft by that name is a 409, and nothing moves. Linking a draft to the project that holds it rewrites it in place.
- `draftLinkTargets(root)`: the repos a draft may be linked to, which are this project and the projects this computer has opened (the launcher's `recents.json`, still there), by real path.
- Routes: `GET /api/drafts/<name>/link` gives the repo picker's list, `{ name, targets: [{ path, name, here }] }`. `POST /api/drafts/<name>/link { to? }` makes it real, as one session step; `to` is a path from that list, or this project when left out. A path not on the list is a 403 `unknown-project`, and nothing is written. Still to do: the protocol command (engine) and the editor's repo picker behind the people island's "Make it real" in a draft (editor, #312).
- `contextForRun(root, draft?)`: `[{ path, kind, title, size, from }]`, the list a run reads and can name as the context it used. Wiring it into the agent prompt is engine's (#314).

Routes (`packages/cli/src/home-api.ts`, protocol `commands/home.ts`): `GET/POST/PATCH/DELETE /api/home/folders` and `GET/POST/DELETE /api/context` (`?draft=` for a draft's own; an upload is `contentBase64`). Registering `handleHomeApi` in the project server is one line in engine's route table (#314).

## Explore projects from the starter kit (#448)

From the master doc's Explore without Figma page (PF-Explore, P0-12): an explore project starts from the repo's design system before any route exists, or from the inspa starter kit when the repo has no component library. In the starter case each explore draft carries its own copy of the kit (`packages/cli/src/prototypes.ts`):

- `exploreStarterKitFiles()`: `kit/tokens.css`, `kit/Button.tsx` and `kit/Card.tsx`, relative to the draft's folder. They are the launcher's `kit` starter (`packages/cli/src/launcher/starter.ts`, `starterFiles`), so there is one copy of the kit's source.
- `EXPLORE_STARTER_LIBRARY`: the kit's Button and Card as a sketch library, imported as `./kit/Button` and `./kit/Card`; a box's label is their `children`.
- `exploreStarterSketchDraft(root, marks, { name?, takes?, styling? })`: "make this" (`sketchDraft`, below) with the kit as the library. It returns the takes, the sketch, the intent, and `files`: every file of the explore draft (`A.tsx`, `A.module.css` or `A.css`, the kit), which is what an explore draft stores (#446). Each take starts with `import "./kit/tokens.css";` so the kit's `var(--space-*)` resolve, and every gap is a kit spacing token. Styling follows the repo (`blankDraftStyling`), except that a Tailwind repo gets CSS Modules, because the kit's spaces are `--space-*` and not Tailwind's scale.
- It writes nothing to the repo. The layout is worked out in a scratch folder that is removed before it returns, with the kit inside the draft's own folder there, so the imports always point at the draft's `kit/`, even when the repo has a `kit/` folder of its own.
- Made real as a draft (`inspa/drafts/<name>/`), the kit comes along in `kit/`, and `checkDraftImports` finds nothing, because a draft may import its own files. Made real onto a route, a take would need the kit in the app's source first. #446's Make it real refuses a route for a draft that holds more than its takes, so a starter draft is made real as a draft for now.

## Where drafts live (#393)

`packages/core/src/draft-location.ts`, public from `@inspa/core`. Settings labels (`DRAFT_LOCATION_LABELS`): "With the project", "On a side branch", "On this computer only".

| Choice | Saved in | What git sees |
| --- | --- | --- |
| `project` (default) | nothing (the default is never written) | `inspa/drafts/` committed with the project, as above |
| `side-branch` | committed `inspa/settings.json`: `{ "drafts": "side-branch" }` (a team choice; other keys are kept) | drafts committed to `refs/heads/inspa/workspace`; `inspa/drafts/` kept out of the session branch through `.git/info/exclude` |
| `local` | git-ignored `.inspa/drafts-location.json`: `{ "drafts": "local" }` (this machine only) | `inspa/drafts/` in `.git/info/exclude` (never the committed `.gitignore`): on disk, rendered, never in git status, steps or hand-offs |

- `draftsLocation(root)` reads the choice; the local one wins on that machine. Unknown or broken files read as `project`.
- `setDraftsLocation(root, where)` saves it and makes git match. `local` touches no committed file; `project` and `side-branch` clear this machine's `local`. `applyDraftsLocation(root)` makes git match the saved choice (call it on open): the exclude line, and for `side-branch` a restore.
- The exclude line is `/<prefix>inspa/drafts/` (anchored at the repository's top, so a project below a monorepo's top works), under a marker comment; switching back removes only inspa's own lines. The file is found with `git rev-parse --git-path info/exclude`, so worktrees share it.
- `syncDraftsToSideBranch(root)` commits the drafts on disk to `inspa/workspace` on a temporary index (`read-tree` of the branch tip, `add -f --ignore-removal`, `write-tree`, `commit-tree`, compare-and-swap `update-ref`): never checks the branch out, never moves HEAD or the real index. No commit when the tree is unchanged; the first commit has no parent. A sync only adds and updates: a draft missing on disk (a fresh clone that hasn't restored yet) stays on the branch.
- `restoreDraftsFromSideBranch(root)` writes back every draft file on the branch that is missing on disk (binary-safe, keeps the executable bit) and never overwrites one.
- Switching never deletes, converts or loses a draft: files on disk are left alone, switching to `side-branch` syncs at once, and leaving it restores the branch's drafts first.
- Not done here: drafts the session branch already tracks stay tracked under `local` / `side-branch` (`info/exclude` only hides untracked files, and inspa doesn't `git rm --cached` on the session branch); deleting a draft from the side branch belongs to the delete-draft flow; calling `applyDraftsLocation` on open and `syncDraftsToSideBranch` after draft writes is the engine's session wiring; the Settings row is the editor's.

### Where prototypes and proposals go (#28)

From the master doc's drafts folder (`welcome/A.tsx B.tsx C.tsx`, `stat-card-dense/StatCardDense.tsx`). Names in code: `DRAFTS_PATH`, `DRAFT_FIRST_TAKE`, `screenDraftFile`, `proposalDraftName`, `proposalDraftFiles` (`packages/core/src/design-workspace.ts`). Paths are root-relative with `/`, as git and the dev routes name them.

| inplace | inspa |
| --- | --- |
| `.inspa/prototypes/<slug>.tsx` (+ New screen) | `inspa/drafts/<slug>/A.tsx`: a one-take draft; the hidden route stays `/__inspa/proto/<slug>` |
| `.inspa/proposals/<Name>.tsx` (Make component) | `inspa/drafts/<kebab>/<Name>.tsx`, the folder in kebab case (`StatCardDense` → `stat-card-dense`) |
| `.inspa/proposals/<Name>.json` (where it came from) | `inspa/drafts/<kebab>/<Name>.json`, beside the component |

- A proposal name whose kebab folder is not a draft name (over 64 characters) has no draft folder and is refused. `HtmlBox` and `HTMLBox` share `html-box`; the sidecar names the component, so the second one is refused while the first exists.
- A screen draft and a proposal cannot share a folder: a proposal whose folder any other draft has is refused, and + New screen skips a slug whose folder exists (`invoice-list` → `invoice-list-2`).
- A one-letter proposal name (`A`, `B`, …) is refused: it is a take's file name, so `A` would be `inspa/drafts/a/A.tsx`, screen draft `a`'s first take.
- A draft folder is a screen when it has an `A.tsx` and no `<Name>.json` sidecar (`screenDraftSlugs` in `packages/core/src/prototypes.ts`, `listPrototypes` in the Vite plugin), and a proposal's when it has its `<Name>.json`.
- Discard, rename and Promote remove a proposal's folder once it is empty; a folder that still holds other files (an `intent.md`, `shots/`) stays.
- A hand-off leaves every file under `inspa/drafts/` out of the branch; a ticked screen goes in as its page file. A promoted page can't be put in `inspa/drafts/`.
- The app's component list and Promote's "other spots" search don't count drafts as the app's components or markup.
- Because `inspa/` is committed, session steps no longer force-add these files past `.gitignore`.
- Sketches sent with + New screen stay in git-ignored `.inspa/sketches/` for now: they are references, not drafts (`intent.md` `references:` takes them over in #29).
- The sidecar `<Name>.json` (source file, line, column, markup, tag, Promote's target) is not on the master doc's board, which shows only `intent.md` as a draft's record. It stays beside the component as plain machine data (decided in #29): `intent.md` is for people and the agent that builds the real thing, and Promote needs exact source positions that a hand-edited file could break. The proposal's draft gets an `intent.md` like any other draft.

Where this stands: prototypes and proposals are written to, listed from and served from `inspa/drafts/` (#28 with the engine half, #45, in one landing). Nothing reads `.inspa/prototypes/` or `.inspa/proposals/` any more; files a project still has there from inplace are not moved for it.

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
- Updaters with no I/O, each returning a new record: `withTake(record, take)` (adds, or replaces the take with that letter where it stands; refuses a summary with a lone `#`, which would read back as the note), `withPick(record, letter, why)` (status `picked <letter>`, that take's note `picked, <why>`, an earlier pick's note removed), `withReference(record, ref)` (once), `withOffSystem(record, item)` (adds, or replaces the token where it stands; a run of spaces in the value becomes one, since two start the note), `withStatus(record, status)`, `withTakeShot(record, letter, shot)` (links a take's shot, `shots/A.png`, or drops the link when `shot` is undefined; never adds a take; `withTake` keeps a take's link unless given another).
- `readIntent(root, name)` (undefined when the draft has none) and `writeIntent(root, name, record)` (calls `ensureDesignWorkspace`, creates the draft folder, refuses a bad name or a record for another draft, writes through a temp file, returns the record as written). `isIntentStatus` and `pickedTake` read the status.

The rules the reader follows:

- Front matter: `draft`, `status` (`sketch`, `draft`, `proposal`, `handed-off`, `picked <A-Z>`, or `picked mix` when sections of several takes were mixed; any other value is kept in the file but left out of the record), `by`, `references` (`[a, b]`, or one `- item` per line), `criteria` (a list like `references`: what the pick was judged on, RN-13, #657) `picked-at` (the pick's ISO time, #657), `picked-step` (the History step the pick made, a whole number; any other value is kept in the file but left out of the record) and `picked-session` (the design, a session id, that step is in; #657). A `#` after a space starts a comment (`status: picked B   # sketch | ...`), kept when the value changes. Values that would not read back plain are written in double quotes.
- `## Asked`: the prompt, in double quotes; lines after the first are set in one space.
- `## Takes`: one line per take, `<letter>  <summary>`, then `[shot](shots/<letter>.png)` when the take has a shot (#305), then `# <verdict note>` when there is one. New and changed notes share one column: the column of the notes already there when they fit it, else a wider one two spaces past the longest new or changed line (a shot link makes a line longer). Untouched lines keep their spacing, so after a link widens the column they keep the old one until they change too; a fresh section lines every note up past its longest line. The first line for a letter wins.
- `## Votes` (#657, E15 › RN-13 "A vote"): one line per vote, in order, `<letter>  <who>  # <reason>` (`B  Maya  # scans fastest`); who and the reason are optional. One person may vote twice, so a line is never merged with another. Written between `## Takes` and `## Off-system`; `withVote`, `withCriteria` and `withPickedAt` are the updaters.
- `## Off-system`: one line per proposed token, `<token>: <value>`, then two or more spaces and a note.
- Headings match without case (`## off system` is Off-system). Anything else, other `##` sections and text before the first one included, is the team's and is kept where it is.

#### Kept up to date (#29)

Nobody writes `intent.md` by hand to get one: inspa records what happens to a draft through `packages/core/src/draft-record.ts` (public from `@inspa/core`). Each call reads the record, changes it with the updaters above and writes it back, synchronously; a call that changes nothing leaves the file alone, and every part a call does not change (hand edits included) comes back byte for byte.

| When | Call | What changes |
| --- | --- | --- |
| A prompt makes a draft, or more takes of it (+ New screen, Make component, ×3 on a draft) | `recordDraftAsked(root, name, { prompt, by?, references?, takes? })` | `## Asked` is the prompt (a later ask replaces it); `by` only when there is none; `references` gains the ones given and every `http(s)://` address in the prompt; each new take gets a line, its summary `takeSummary(prompt)` unless one is given, and a take already listed keeps its line; `status: draft` unless the draft is further along. |
| Takes are added or re-described | `recordDraftTakes(root, name, takes)` | Each take's line is added or its summary replaced; its verdict note stays unless a new one is given. |
| A take is picked | `recordDraftPick(root, name, letter, { why?, rejected?, criteria?, votes?, at? })` | `status: picked <letter>`, that take's note `picked, <why>`. The other takes stay (drafts are kept): one with a reason in `rejected` gets `rejected: <reason>`, one with no note gets `rejected`, a note written by hand is kept. `criteria` replaces the record's, each vote is added to `## Votes` (a vote for a letter with no take is left out), `at` is written as `picked-at`, `step: { n, session? }` as `picked-step` and `picked-session` (#657). |
| Promote moves it into the app / a hand-off carries it | `recordDraftStage(root, name, "proposal" \| "handed-off")` | The status, never moved back down the ladder (sketch, draft, picked, proposal, handed-off). A draft with no `intent.md` gets one. |
| Proposed tokens are found in the takes (#137) | `recordOffSystem(root, name, items, { replace? })` | `## Off-system` lines added or replaced; with `replace`, tokens no longer proposed are dropped. |

Helpers the callers use: `draftBy({ person, agent })` (`Maya, with Claude Code`), `gitUserName(root)` (git's `user.name`), `takeSummary(text)` (one line, at most 48 characters, cut at a word, no lone `#`), `promptReferences(prompt)`.

The calls throw on bad input (a bad draft name or take letter). A caller recording beside real work catches and logs, so a broken `intent.md` never fails + New screen or Promote.

Who calls it (#564):

| Action | Caller | Records |
| --- | --- | --- |
| + New screen | `recordPrototypeAsk(root, slug, { prompt, agent?, sketch?, by? })` in `packages/cli/src/prototypes.ts`, also run by `afterPrototypeRun(..., ask)` when the draft folder exists. `POST /api/prototypes` (`handleNewPrototype` in engine's `edit-api.ts`, #361) calls it inside the run, so the record is part of the new screen's step (`e2e/new-screen.spec.ts` checks it). | `recordDraftAsked`: `## Asked` = the typed description, `by` = git's `user.name` with the agent, take A, the kept sketch (`.inspa/sketches/<slug>.png`) in `references`. |
| Make component | `recordProposalAsk(root, name, src)` in `packages/cli/src/proposals-api.ts`, after `createProposal` on `POST /api/proposals` | `recordDraftAsked`: `## Asked` = `Make component <Name> from <src>`, `by`. No take: a proposal has no `A.tsx`. |
| Rename a proposal | `renameProposal` (`packages/core/src/proposals.ts`) | The record moves to the new folder with `draft:` renamed. |
| Discard a proposal | `discardProposal` | The record is removed with the draft, so the folder (and the name) is free again. |
| Promote a component | `promoteProposal` | `recordDraftStage(..., "proposal")` when the draft has a record; the proposal's files go and the folder stays, holding only `intent.md` (marked, not deleted). |
| Promote a screen in a hand-off | `promotePrototypesInTree` (`packages/core/src/prototypes.ts`) | `recordDraftStage(..., "proposal")` in the working tree for each screen it promoted. |
| Takes and a pick | `pickTake` and friends (`draft-takes.ts`, #138) | `recordDraftTakes`, `recordDraftPick`. |
| A hand-off carries it | `recordDraftsHandedOff(root, names)` in `packages/core/src/prototypes.ts`, called by engine's `handoffSession` (`session/handoff.ts`) after the hand-off is delivered (#854) | `recordDraftStage(..., "handed-off")` for each promoted screen; never throws. `handoffIntentSection` puts the record in the PR body. |

Every caller catches and logs (`inspa: could not write …/intent.md`): the action's files and answer are the same when the record can't be written.

### Takes (#138)

One take model for every drafts caller (screen takes, flow-level options, the canvas): `packages/core/src/draft-takes.ts`, public from `@inspa/core`. A take's letter is one capital letter, A to Z (`TAKE_LETTERS`, `isTakeLetter`). Draft `<name>` has take `L` when any of these holds:

- `inspa/drafts/<name>/L.tsx` is a file: a screen take (+ New screen writes `A.tsx`; more takes, ×3 on a screen draft, write `B.tsx`, `C.tsx` beside it; `takeFile(name, L)`);
- `inspa/drafts/<name>/L/` is a folder: a flow take, the files a ×3 option changed (below);
- `intent.md` has a `## Takes` line for `L`, so a take whose files were deleted by hand keeps its letter while the record names it.

`draftTakes(root, name)` lists them. A new take gets the **first free letter**, one no take has by any of the three rules (`nextTakeLetter`, `nextTakeLetters(root, name, n)`, and `freeTakeLetters(taken, n)` for a caller that already holds the set). A letter is reused only once nothing names it: A.tsx and C.tsx with no B anywhere give B; the same with `B` still in `intent.md` gives D. When fewer than `n` letters are free they throw `DraftTakeError` (`full`) before anything is written.

`pickTake(root, name, L, { why?, rejected? })` picks a take that is on disk (`L.tsx` or `L/`; otherwise `DraftTakeError` `no-take`, nothing written): every take on disk with no `## Takes` line gets one, then `recordDraftPick` (above) writes the pick, so `status: picked L` and the others `rejected`, as on the MODE-Drafts board. No take's files are touched. `draftPick(root, name)` reads the picked letter back for the canvas.

On a screen draft (`packages/cli/src/prototypes.ts`): an ask writes **one take** by default, `A.tsx` (master doc › Decisions › Defaults). ×3, or "more takes", writes the next `MORE_TAKES` (2) letters beside it from the same ask (`moreTakeLetters`: B and C on a one-take draft, then D and E), each its own file (`prototypeTakeFile`) with take A's rules plus "a real alternative" (`prototypeTakePrompt`), served at `/__inspa/proto/<slug>?take=<L>` (`prototypeTakeRoute`; A keeps the plain route). Past Z it refuses with `TAKES_FULL_MESSAGE` before anything is written. Picking is `POST /api/prototypes/pick { slug, take, why?, rejected? }` (served from `proposals-api.ts`), one session step over `pickTake`. The Vite plugin serves `?take=<L>` from `L.tsx` (404 for a take that isn't there), and `queuePrototypeShot` shoots each take from its own page. Draft shots (`staleShots`) read the takes from `draftTakes`; only a take with an `L.tsx` has something to shoot.

`GET /api/prototypes` lists each screen draft with its `takes` (`["A", "B", "C"]` after ×3) and `picked` (absent until a pick), so the canvas can show `DraftTakes` (`CanvasProposals.tsx`: Take A, B, C side by side with Pick) from that one list. Mounting it on the canvas screen is the editor's job (Home.tsx/Canvas.tsx). A more-takes run uses the same library as take A: the wireframe kit in a draft with no repo (`draftPromptLibrary`), and the app's own components otherwise. A sketch sent with a more-takes ask is kept as `.inspa/sketches/<slug>.<L>.<ext>` beside take A's `<slug>.<ext>`, so it never overwrites it.

### Flow-level options (#232, #594)

From the master doc's P1-2 (Designer panel › PANEL-Actions; gate test 7), P0-11 (Decision memory) and the 29 Nov decision "Losing options": options that lose a pick stay as **explore drafts** on `refs/inspa/explore/<session>` (see "Explore drafts"), Rejected, with their metrics and the reasons from the vote. They never enter the working tree, the session branch or a hand-off; Make it real brings one back. The pick's intent record still lists every take and why it lost. (#232 kept them as committed takes in `inspa/drafts/<name>/<letter>/`, which put rejected code in every designer's PR; #594 replaced that.)

Engine runs the options and merges the winner (`variants.ts`, `combineVariants`); it then calls one function, `keepRejectedOptions` (`packages/core/src/draft-options.ts`, public from `@inspa/core`). The session id is an **input field** (`session`), not read from the session, so the function needs no `Session` object and engine passes the one it already has:

```ts
await keepRejectedOptions(root, {
  session: s.id,                            // losers go on refs/inspa/explore/<session>
  name: "onboarding",                       // the pick's name: its intent record, and each loser's rejected.pick
  prompt: "Make onboarding calmer",         // ## Asked
  options: [                                // one per option, as engine has them after the run
    { letter: "a", direction: { name: "Stat-first", changes: ["two cards"] }, baseCommit, branch: "inspa/onboarding-a",
      reasons: ["too busy"], votes: 1, metrics: { onSystem: 0.82, contrastIssues: 2, bundleDeltaKb: 3.5, lcpDeltaMs: 40 } },
    { letter: "b", direction: "Big preview", baseCommit, branch: "inspa/onboarding-b" },
    { letter: "c", direction: "Split layout", baseCommit, branch: "inspa/onboarding-c", why: "weak on phone" },
  ],
  picked: "b",                              // or { mixed: [{ letter: "a", section: "header" }, { letter: "b", section: "table" }] }
  why: "3 votes to 1",                      // optional
  criteria: ["calm", "works on phone"],     // optional (RN-13), kept on each loser
  parent: { route: "/onboarding" },         // optional: the screen, each loser's parent
  by: "Maya, with Claude Code",             // optional
}); // -> { ref, takes: [{ option, letter, verdict, explore?, files }], intent }
```

```
refs/inspa/explore/<session>        (a ref: nothing in the working tree, git status stays clean)
  onboarding-a/explore.json         the loser's record, with its rejected block
  onboarding-a/src/flow/Welcome.tsx ...   the files option A changed, at their repo paths
  onboarding-c/...
  _picks/onboarding/intent.md       the pick's intent record
```

- A single pick keeps every other option; a mix keeps each option none of whose sections were used. The picked options' files are not copied (they are in the session).
- A loser is the files its option changed (`git diff --name-only --relative base..branch`, deletions and anything under `inspa/` or `.inspa/` left out), read from the branch with `git show`, kept through `createExploreDraft` as one explore draft with id `<name>-<letter>` (`-2`, `-3` ... when the session has one), fidelity `real` (they are the app's real code), the prompt as its ask. Paths are relative to `root`, which may sit below the repository's top. Branches and worktrees are left alone: cleanup stays engine's. An option that changed no file to keep gets no explore draft; its take says `rejected · no changes to keep`.
- Relative imports are re-pointed as if the draft lived in `inspa/drafts/<id>/` (as every explore draft's files are), so they resolve once Make it real moves it there, except an import of another file the same option holds, which keeps pointing at the option's copy (Welcome's `./Plan` is the rejected Plan, not the app's). Made real, the files pass `checkDraftImports`.
- The loser's record (`ExploreDraftRecord` in `@inspa/protocol`) carries an optional `rejected` block. Records without it (every explore draft that is not a loser, and older ones) still parse.

  ```ts
  rejected?: {
    pick: string;          // the pick it lost: the run's name ("onboarding")
    option?: string;       // its letter in that run ("A")
    won?: string;          // what won: "B", or "header from A, table from B"
    reasons: string[];     // the vote's reasons it lost (an option's `reasons`, else its `why`)
    votes?: number;        // a non-negative integer
    criteria?: string[];   // what the pick was judged on
    metrics?: { onSystem?: number; contrastIssues?: number; bundleDeltaKb?: number; lcpDeltaMs?: number };
  }
  ```

  Metrics are supplied by the caller (E15: the check pass computes them, never the agent); drafts stores them and computes nothing.
- Listing: `listExploreDrafts` returns the losers with their block (the canvas shows them with a Rejected chip, editor's #560); `rejectedOf(root, session, pick)` lists one pick's losers, so PN-10 can search their reasons.
- The pick's intent record, through `draft-intent.ts`, is kept on the same ref at `_picks/<name>/intent.md` (`readPickIntent(root, session, name)`, `writePickIntent`). The master doc says the pick's intent record lists every take but not where it lives; it can't be a file in the working tree (the losers must leave `git status` clean), so it sits beside them. `_` can't start a draft id, so the folder never meets an explore draft's, and listing skips it. `## Asked` is the prompt (the latest run's); one `## Takes` line per option, its direction as the summary and, for a loser, `rejected` or `rejected: <reasons>` then ` · explore/<id>` (`A  Stat-first, two cards  # rejected: too busy · explore/onboarding-a`); for the pick `picked, <why>`, or `picked: header from A, table from B` (then `, <why>`) on each take a mix used. `status:` is `picked <letter>` or `picked mix`; an earlier run's pick loses its note.
- Running it again for the same pick adds takes and never drops earlier ones: an option whose letter the pick's record already has gets the first free letter, so a second ×3 lands as D, E, F (explore drafts `onboarding-d`, `onboarding-e`).
- Every git read happens before anything is written: a missing branch writes nothing. The losers and the record are separate ref updates (each a compare-and-swap); a failure part way leaves the losers kept so far.
- Make it real (`makeExploreDraftReal(s, "onboarding-c")`) on a loser moves it into `inspa/drafts/<id>/` like any explore draft: its intent is a plain draft (status `draft`, no Rejected), and its take's note says the pick it lost to: `C  Calmer welcome  # lost to onboarding (B won): weak on phone; made real`. A loser holds the app's files at their paths and no `A.tsx` take, so Make it real onto a route refuses it ("has no take A"); make it real as a draft instead. The pick's record keeps its line for C as it was (the history of the vote).
- Hand-offs leave the losers out because they are refs, not files: the session hand-off pushes only the session branch, and never `refs/inspa/explore/` (`explore-drafts.test.ts` proves it for a ×3 pick).

### `shots/`

A screenshot per take, so reviewers and agents can see a draft without running it. The master doc does not name the files; #305 does (`packages/core/src/draft-shots.ts`):

- Take `A` (`A.tsx`) is shot to `shots/A.png`, take `B` to `shots/B.png`, and so on, at desktop width (1280 by 800, the whole page). A phone frame, when a draft has one, goes to `shots/A@phone.png`. `draftShotPath(name, letter, size?)` gives the root-relative path (named so beside the session's `shotPath`).
- A shot is stale when it is missing or older than its take's file (`staleShots(root, name)`). Only stale takes are shot.
- Shots are taken through the shared screenshotter (the screenshot browser), from the take's hidden route, one at a time in the background (`DraftShotQueue`), after a take is written or picked; a prototype screen queues its shot with `queuePrototypeShot` (`packages/cli/src/prototypes.ts`), `POST /api/prototypes` queues each new take's shot once its run is over (`edit-api.ts`, #361), only for a run that finished (`done`) on a server that takes screenshots (`afterPrototypeRun(root, slug, status, shots)` is the same rule for a caller outside the edit API), and an edit to a take's file (`POST /api/edit` on `inspa/drafts/<slug>/<L>.tsx`) queues that take's shot again. The + New screen e2e (`e2e/new-screen.spec.ts`) checks that `shots/A.png` is a PNG after a new screen. A job that fails, even in its `takeUrl`, never stops the jobs queued after it. Without a screenshot browser they are skipped quietly and stay stale: the draft is still written and the designer sees no error.
- `shots/` is part of the draft, so a hand-off leaves it out with the rest of an unpromoted draft (the same e2e checks the hand-off branch has no `inspa/drafts/`). The shot lands after the run's step is recorded, so the session's next checkpoint counts it as an edit made outside Inspa; keeping it out of the undo steps is asked of engine (#802).
- `intent.md`'s `## Takes` lines link their shot: `A  stat-first, two cards  [shot](shots/A.png)  # rejected` (relative to the draft folder, so it opens from the file on GitHub). `linkDraftShots(root, name)` adds the link for each take line whose `shots/<letter>.png` exists and drops a link to one that is gone (a link pointed elsewhere by hand stays); `writeDraftShots` calls it after every run, quietly. A shot never adds a take line, and a draft with no `intent.md` gets none.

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

Part 2 (#222) writes the tree as the draft's code (`packages/core/src/draft-blank.ts`, public from `@inspa/core`):

- `createBlankDraft(root, name)`: a new draft folder with `A.tsx` rendering an empty layout, an empty `arrangement.json`, and `intent.md` (`status: sketch`, `## Asked` "blank canvas"). Refuses a bad name and a folder that already has files.
- `writeBlankDraft(root, name, placements)`: stores the placements as `arrangement.json` (`{ "placements": [...] }`, the `DraftPlacement`s as given) and rewrites `A.tsx` from them through `inferDraftLayout` and `blankDraftSource`. Everything is worked out first, so a component whose module can't be found writes nothing; then the stylesheet, `A.tsx` and `arrangement.json` are each written atomically. `readBlankArrangement(root, name)` reads the arrangement back, so a later edit re-derives the code from it.
- `blankDraftSource(root, tree, { name?, styling? })` → `{ styling, code, cssFile?, css? }`: one default-exported component (`welcome` → `WelcomeDraft`), one import line per module sorted by path, each component imported from its real module relative to the draft file: the nearest components `index.*` that exports it, else its own file. `importPath` is resolved as the app would (a tsconfig alias, a path from the root); a package is kept as written. Props become JSX attributes (`children` text goes between the tags). Two components with one name get `Card as Card2`.
- Styling (`blankDraftStyling(root)`): `tailwind` when the project uses Tailwind (`flex flex-col gap-6 p-6 items-start`, `grid grid-cols-3 gap-4`; the layout snaps to the Tailwind spacing scale, so every space is a class); else `css-modules` (Vite, Next.js, Create React App, or a `*.module.css` in the project) with a co-located `A.module.css`; else plain `A.css` with `inspa-draft-<name>__*` classes. Stylesheets use `var(--space-*)` only. No inline styles, no px, no colours.
- The result passes `checkDraftImports` with no findings and the design check (`checkDiff`) with 0 off-token values (`draft-blank.test.ts`, a Tailwind and a CSS-variables fixture).
- The wireframe kit (#649, master doc › Decisions › Wireframe kit): a placement from `@inspa/kit/wireframe` (`WIREFRAME_KIT_IMPORT`, a WF-* part) makes the take import `@inspa/kit/wireframe.css` once (`WIREFRAME_KIT_CSS`), after the component imports and before the draft's own stylesheet. When the project has no spacing token at all, `blankDraftTokens(root, styling, placements)` adds the kit's scale (`WIREFRAME_KIT_SPACING`, `--wf-space-1` … `--wf-space-8`, 4 to 64 px, the same scale `wireframe.css` declares on `:root`), so a draft in an empty folder still has 0 off-token values. A project's own spacing scale (or Tailwind's) always wins. A project with its own library places kit parts only with `"wireframeKit": true` in `inspa.config.json` (`InspaConfig.wireframeKit`).

### Sketch to lo-fi draft (#449)

"Make this" on selected sketch marks and notes (`sketchDraft(root, marks, library, { name?, takes? })` in `draft-sketch.ts`) gives lo-fi takes built only from the library you pass, plus an intent record. Nothing is written; saving the takes as an explore draft (#446) is the caller's step.

- Each box is one component. A note inside a box labels it (the smallest box wins); other notes are notes on the whole sketch.
- The component is the library entry named by a word of the label (`Continue button` → `Button`), else the best fit for the box's shape: short and narrow → button, short and wide → input, a thin wide band → heading, else card. A label goes into the entry's `textProp` when it has one; otherwise no props are made up, and the label is kept as a note on the sketch (`notes`, in reading order with the loose notes) so the designer's words are never dropped. Take A decides.
- Arrows between two boxes are kept as a flow (`Card → Button`); freehand strokes as a count. Neither becomes code.
- One take by default; ×3 when asked (at most 3). Take N uses each box's N-th best component.
- The layout goes through `inferDraftLayout` and `blankDraftSource`, so every gap is a spacing token: 0 off-token values and no findings from `checkDraftImports`.
- The intent's status is `sketch`, `asked` is `make this: 4 boxes, 2 arrows (Card → Button, Card → Button), notes: "…"`, and each take line says what it's made of. The marks themselves stay in the canvas document next to the draft.

The library is `sketchLibrary(root)`: the project's shared components (`inspa.config.json` `components`, default `src/components`), or every component the app declares when there are none. Each is imported from its own file (`src/components/Button.tsx`; the draft imports it through the nearest components index). Left out: anything under `inspa/`, default-only exports, and components with a required prop other than the label's. The label goes into the first of `children`, `label`, `title`, `text`, `heading`, `placeholder`, `name`, `value` that takes a plain string. When none is listed, the element attributes the props extend decide (ledgerly's `Button extends ButtonHTMLAttributes` with `...rest`, `Card(props: HTMLAttributes<HTMLElement>)`): `children` for `*HTMLAttributes<...>`, `ComponentProps<"tag">` / `ComponentPropsWithoutRef<"tag">`, `PropsWithChildren<...>` and `DOMAttributes<...>`; `placeholder` for a text field (`InputHTMLAttributes`, `TextareaHTMLAttributes`, `"input"`, `"textarea"`); none for elements that can't hold text (`img`, `select` and the other void elements) and for a type it can't read (`ComponentProps<typeof X>`, `Omit<...>`, a project's own imported type). Most used first. `sketchTakeFiles(draft)` gives the takes' files relative to the draft folder (`A.tsx`, `A.module.css`), what an explore draft stores.

The daemon serves it (`packages/cli/src/sketch-drafts-api.ts`):

- `GET /api/sketch-drafts/library` → `{ components }`.
- `POST /api/sketch-drafts { marks, name?, takes? }` → `{ ok, name, takes: [{ letter, summary, components, code, cssFile?, css? }], files, intent, sketch, library, explore }`.
- Both are described as commands in `@inspa/protocol` (`packages/protocol/src/commands/sketch-drafts.ts`: `canvas.sketchLibrary`, `canvas.makeSketchDraft`). A selection with no box answers 422 `nothing-to-make` with a plain sentence.
- The result is kept (#656, OV-12 / FR-16): each take becomes one lo-fi explore draft on the session's explore ref, so one take (the default, Decisions › "Defaults") gives one explore draft named `name`, and ×3 gives three beside each other, `name-a`, `name-b`, `name-c`. Each is a one-take screen draft: its take is saved as `A.tsx` (take B's `B.module.css` becomes `A.module.css`, re-imported), so once made real it is listed and served like any draft and `{ to: "route" }` takes it by default; the take it was stays in its `intent.asked` (`... (take B)`), which a pick reads for its letters. Their records are `explore`. Nothing reaches the working tree or the session. With no design session open nothing is kept and `explore` is empty.
- A project with no component library (P0-12) builds from the inspa starter kit (`exploreStarterSketchDraft`, below) instead of refusing: `library` is `starter` (else `repo`), and each explore draft carries the kit in `kit/`.

## Explore drafts (#446)

From the master doc's Explore without Figma page (PF-Explore) and E15 (FR-19): loose work beside a screen that commits no code. `packages/core/src/explore-drafts.ts`, public from `@inspa/core`; the record is `@inspa/protocol`'s `ExploreDraftRecord` (`packages/protocol/src/explore.ts`).

| Kind | Lives in | Reaches a PR |
| --- | --- | --- |
| Explore draft | `refs/inspa/explore/<session>`, outside the working tree | never, until Make it real |
| Draft | `inspa/drafts/<name>/`, committed (above) | as a draft |
| Screen | a route in the app | as a code change |

- Kept on `refs/inspa/explore/<session>` (`exploreRef(sessionId)`), one commit per change, written through plumbing on a temporary index (`read-tree` of the tip, `hash-object`, `update-index --cacheinfo`, `write-tree`, `commit-tree`, compare-and-swap `update-ref`, redone from the new tip when another writer moved it). The working tree, HEAD, the real index and the session's ref are never touched, so `git status` stays clean, no session step holds an explore draft, and no hand-off includes one. Hand-offs push only their branch (and the screenshots ref), never `refs/inspa/explore/`.
- The ref's tree has one folder per draft: `<id>/explore.json` (the record) and the draft's own files (`<id>/A.tsx`, ...), relative to the draft and written as if it lived in `inspa/drafts/<id>/`, so relative imports still resolve once it is made real.
- The record: `id` (a draft name, from the name or the ask: `exploreDraftId`, then `-2`, `-3` ... within the session), `parent` (the screen it sits beside, `{ route, file? }`, or null in an explore project with no route yet), `intent` (`asked`, `by?`, `references`), `fidelity` (`lo-fi` by default, `mid`, `real`: the FR-18 dial's settings, `FIDELITIES`), `createdAt`, `files`.
- `createExploreDraft(root, sessionId, { name?, parent?, intent, fidelity?, files })`, `listExploreDrafts(root, sessionId)` (oldest first; none without git), `readExploreDraft(root, sessionId, id)` (the record and its files). Unlimited: there is no cap.
- `deleteExploreDraft(root, sessionId, id)` throws one away in one call; `restoreExploreDraft(root, sessionId, id)` undoes it, bringing the folder back from the newest change that still had it (up to `EXPLORE_UNDO_DEPTH` changes back).
- `makeExploreDraftReal(session, id, target?)` is Make it real, one session step (`manual`, a direct write, its summary `Make it real: <name>` and the ask as its prompt):
  - `{ to: "draft", name? }` (the default) writes the files into `inspa/drafts/<name>/` and its `intent.md` (`## Asked`, `by`, `references`, a `## Takes` line per `A.tsx`, `B.tsx` ...; status `draft`). With no name, the draft's id or the next free one; a name whose folder has files is refused and nothing is written. Under `side-branch` the drafts are synced to `inspa/workspace` as usual.
  - `{ to: "route", take?, file?, route? }` writes one take as a page (`promotionTarget` picks the file; relative imports re-pointed by `promotePrototypeSource`). The take's own stylesheet (`A.module.css` or `A.css`) goes beside the page under the page's name (`src/pages/Plans.module.css`). Refused when the page file or that stylesheet exists, or when the draft holds anything other than its takes, their stylesheets and a `kit/` folder (make it real as a draft instead).
  - **A starter draft's kit on a route (P0-12, #656).** The choice: the kit is written **once into the app's source**, at `src/components/kit/` (`components/kit/` when the app has no `src/`; `starterKitHome(root)`), in the same step as the page, and the page's `./kit/...` imports are re-pointed there. A kit file the app already has is kept as it is, never overwritten, so a second starter page reuses the first one's kit (and any change the team made to it). Why: the page is app code now, so the kit must be importable by the app (a draft folder never is), and one shared copy keeps every later starter page on the same components instead of a copy per page. Undo of that step takes the kit back out with the page when the step wrote it.
  - The step lands first, then the draft is cleared from the explore ref (`cleared: false` when that fails; it is still listed) and a note of the step goes on the ref at `_made/<id>.json` (`{ id, step: <the step's at>, createdAt }`). The session's other explore drafts stay. Files written for a step that fails are removed again.
- **Undoing Make it real (FR-19, #656).** `reconcileMadeReal(session)` keeps the ref in step with History: an explore draft whose Make it real step is no longer in the session's past (undone, or dropped) is put back on the ref with `restoreExploreDraft`; a redone step clears it again. A step that is gone for good (dropped, or replaced by a new step after an undo) leaves the draft on the ref, and its note goes. Steps are matched by their `at`, which dropping other steps doesn't change; a later explore draft that took the same id (another `createdAt`) is never touched. It is lazy: the explore routes call it before they answer, because session moves have no listener in core (only `onStepAdded`), and the session's undo is engine's. Returns `{ restored, cleared }`.
- Errors are `ExploreDraftError` (`no-history`, `bad-input`, `not-found`, `taken`, `busy`), in the designer's words, with no git words (SY-3: Simple says "Make it real").
- `pickExploreDraft(root, sessionId, { name, winner, losers, why?, reasons?, by? })` picks one with a reason (#656): each loser's record gets `rejected: { pick: name, option, won, reasons }` (its take letter, the winner's letter, its reasons) and stays on the ref with its files; the pick's intent record (every take; `picked B, <why>` and `rejected: <reasons>` notes; status `picked B`) goes to `_picks/<name>/intent.md` on the same ref (`writePickIntent`, #594's model). The winner is unchanged, ready for Make it real; nothing in the working tree or the session changes.

The daemon serves them (`packages/cli/src/explore-drafts-api.ts`, #656; commands in `packages/protocol/src/commands/explore-drafts.ts`), always on the current design session's ref:

- `GET /api/explore-drafts` → `{ drafts }`; `POST /api/explore-drafts { name?, parent?, intent, fidelity?, files }` → `{ ok, draft }`.
- `GET /api/explore-drafts/<id>` → `{ draft, files }`; `DELETE /api/explore-drafts/<id>` → `{ ok, id }`; `POST /api/explore-drafts/<id>/restore` → `{ ok, draft }`.
- `POST /api/explore-drafts/<id>/pick { losers, why?, reasons?, name? }` → `{ ok, winner, rejected, intent }`; the pick's name defaults to the winner's without its take (`plans-b` → `plans`).
- `POST /api/explore-drafts/<id>/make-real { to?, name? } | { to: "route", take?, file?, route? }` → `{ ok, made: { id, to, name?, page?, files, step, cleared } }`. History's Undo takes the step's files back out, and the next explore route call puts the draft back on the ref (`reconcileMadeReal`); Redo clears it again.
- Refusals are plain sentences: 400 `invalid-request`, 404 `not-found`, 409 `taken`/`busy`, 422 `no-history` (no design open), 500 `explore-failed`. An `ExploreDraftError` message is passed on only when it has no git words; any other error (a raw `git ... failed`) becomes "Couldn't change the explore drafts. Try again."

- Not done here (#656 continues): agent-made explore drafts (a prompt that writes into an explore draft instead of the working tree), rendering an explore draft on the canvas (its files served from a git-ignored `.inspa/` copy or straight from the ref), clearing a session's explore ref when the session is deleted (engine's `deleteSession`), and the canvas side (the Explore badge, filter and frame menu, editor #312).

## Decision memory (#657)

From the master doc's E15 (RN-13 Option criteria, PN-10 Decisions), PANEL-Actions P0-11 and gate 7, Decisions › "Losing options" and Terms › Decision: no pick is ever lost. `packages/core/src/decisions.ts`, public from `@inspa/core`; the shape is `@inspa/protocol`'s `Decision` (`packages/protocol/src/decisions.ts`).

- `listDecisions(root, { session? })` gathers every pick, newest first, from:
  - drafts' picks: `inspa/drafts/*/intent.md` with `status: picked <letter>` or `picked mix`. The losers are the draft's other takes, each with the reasons from its `rejected: …` note, living in `{ kind: "draft", draft, letter }`. A draft with a `<Name>.json` sidecar is about that component; any other is about the screen draft (`about.screen` = its name);
  - flow-level picks (×3 over a screen, #232/#594): `_picks/<name>/intent.md` on each `refs/inspa/explore/<session>` (one `for-each-ref`, one `ls-tree` and one `cat-file --batch` per session). The losers are the explore drafts there whose `rejected.pick` is the name, with their reasons and metrics, living in `{ kind: "explore-draft", id, session }`; one made real since is `{ kind: "draft" }`. `about.screen` is the losers' parent route; criteria fall back to the losers' `rejected.criteria`, `when` to their newest `createdAt`.
  - `session` narrows the flow-level picks to one session.
- Each `Decision`: `id` (`draft:<name>`, `pick:<session>:<name>`), `kind`, `name`, `when` (`picked-at`, else the file's time), `who` (`by`, split into person and agent at ", with "), `about`, `asked`, `chosen` (`{ letter | "mix", summary, why? }`, plus `mixed`), `losers`, `criteria`, `votes`, `links` (`draft`, and `step` with `session` when the record has `picked-step`: the History step the pick made and the design it is in; a flow-level pick's design is its ref's session). A step number goes stale if an earlier step is removed later (History rebuilds the steps after it).
- Read only: nothing is written and no ref moves, so `git status` is the same before and after. Incremental: a draft's record is re-read only when its `intent.md` size or time changed, a session's ref only when its tip moved. 200 picks build in well under 100 ms.
- `searchDecisions(index, { q?, screen?, component? })`: every word of `q` (a prefix counts: "scan" finds "scannability") must be in what was asked, the takes, the reasons, the votes' reasons and who cast them, or the criteria, without case or accents (`foldText`: "Café" is "cafe"); newest first. `screen` and `component` match `about` exactly, without case.
- No git words: losers live in a "draft" or an "explore draft", never a ref, and the ` · explore/<id>` tail of a take's note is not a reason. `decisions-words.test.ts` (cli) runs the shell's `gitWordsIn` over every string of the index.
- The route: `GET /api/decisions?q=&screen=&component=` (`packages/cli/src/decisions-api.ts`, registered in `EDIT_ROUTES`) answers `{ decisions }`, described as `canvas.decisions` in `@inspa/protocol`.
- Writing them: `POST /api/prototypes/pick` takes `criteria` (at most 12) and `votes` (`[{ letter, who?, reason? }]`, at most 100) beside `why` and `rejected`. It stamps `picked-at` on every pick (file times reset on a checkout or a clone), and, with a design open, `picked-step` and `picked-session`: the step the pick's own checkpoint becomes (the current step plus one, counted after any outside edits are recorded), never a number from the request. `keepRejectedOptions` takes `votes` (by option letter), `at` and `step` (the session's step the pick made; engine passes it from `continueWithVariant`, #686), and writes `criteria` to the pick's record too.
- Not done here: the Decisions panel body on ⌘6 (editor), the hand-off's Decisions section (engine, P1-12), engine passing `criteria`, `votes` and `at` to `keepRejectedOptions` from the composer and the Cloud vote, and a link from a pick to its History step.

## The ladder

Sketch (marks and notes in the canvas document) → draft (`inspa/drafts/`) → proposal (promoted into the app on the session branch) → hand-off (a pull request; the intent record goes into its summary).
