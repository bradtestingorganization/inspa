# Test triage notes (branch agent/test-triage, from 49f50d5e; baseline = e023501f in .claude/worktrees/baseline-main)

All runs on Windows, INSPA_AGENT=fake, one spec at a time, `--workers=1`. The worktrees' ledgerly is the committed one,
so the uncommitted ledgerly edits in the main checkout do not reach the e2e demo copies (they copy from the worktree).
A full `vitest run` of both trees did not finish (machine load, killed); only the targeted files below were run.

## E2E

| spec / test | baseline-main | branch (before) | branch (after) | class | action |
|---|---|---|---|---|---|
| editor-composer-core: two selected screens (`2 screens`) | pass | fail (one composer-target chip per screen) | pass | regression-ours (intended chips) | spec now expects ["Dashboard","Invoices"] |
| editor-composer-core: focused composer vs navigator/minimap (light, dark) | pass | fail (right edge 107px off) | pass | regression-ours (placeComposer now centres at 1440) | spec asserts right <= nav.x-12 |
| editor-composer-core: `@` mention | pass | pass | pass | not reproduced | none |
| editor-history: one change opened (hover outline) | pass | fail | pass | regression-ours (product) | HistorySheet hover is now state + effect, so an entry hovered before frames/steps arrive is outlined once they do (unconfirmed that arrival order is the cause; the re-hover passed, the fix makes the spec pass) |
| editor-panels: ⌘1-⌘6 shortcuts row | pass | fail (spec said 7) | pass | regression-ours (Decisions panel removed) | spec expects ⌘6 |
| editor-panels: SF-3 Library card menu Enter | pass | fail | pass | regression-ours (product) | CanvasDraw capture keydown now ignores keys while a `[role=menu]` is open (typing "props" hit R = Rectangle tool and blurred the menu) |
| editor-frame-menu: ⋯ hidden until header hover | pass | fail (opacity .35) | pass | regression-ours (CSS) | frame-parts.css dim rule excludes `.ed-fmenu-chip`; ⇧F tests were already gone (7 tests now) |
| editor-connectors: :129 file path | fail | fail | pass | pre-existing (Windows `C:/` path) | spec handles drive-letter paths |
| editor-connectors: canvas notes (:801) | pass | fail | pass | regression-ours (N is now the Draw Note tool; the old N handler never runs) | spec creates the note with the menu's Add a note (product conflict: menu still labels it N; needs a decision) |
| editor-composer: CM-2 Comment (2 tests) | pass | fail | pass | regression-ours (Comment is a tool) | specs use the tool flow (click element, type, Enter); product fix in InlineComment: refocus the field after the press's mousedown (setTimeout 0) |
| editor-overlay: OV-3 live region `1280 × 800` vs `1280 px` | pass | fail | RUN PENDING at pause | regression-ours (size chip text) | spec derives "1280 px" from `W × H` chip; unconfirmed until the run ends |
| editor-overlay: OV-2, OV-5 | fail | pass | pass | baseline-only failures | none |
| editor-overlay: OV-8, OV-9 (text edit), OV-7 | fail | fail | fail | pre-existing | not fixed: after ⌘Z the source is back but the frame still shows "Bills" / old order (HMR of the frame on Windows?) unconfirmed |
| editor-runs: RN-4 + RN-9 (ctrl-click selects tr, not th) | fail | fail | fail | pre-existing | not fixed; 12 later serial tests did not run on either tree, so RN-5 onwards is unmeasured. Waiting 1.5 s did not help; the selected `tr` box is 101 css px tall vs the th's 27, cause unknown |

## Unit

Failing on BOTH trees (22 tests in 12 files, identical lists): pre-existing.

| test | baseline | branch before | branch after | action |
|---|---|---|---|---|
| overlay-kit: kit-css.ts up to date | fail | fail | pass | kit-css.mjs reads sources with LF; src/kit-css.ts REGENERATED with the repo script (canvas.css kit had changed: .k-sel border 2.5, handles 10px; real drift) |
| EmptyState.test (states.css), theme-force.test | fail | fail | pass | CRLF checkout: tests normalise CRLF |
| core agent.test (2), barrel.test | fail | fail | pass | CRLF normalised in the tests |
| core vite-env.test | fail | fail | pass | expects forward slashes |
| core replay.test codex | fail | fail | pass | `__CWD__` substituted with forward slashes (backslashes broke the JSON) |
| core replay.test cursor | fail | fail | fail | unresolved (event shape mismatch after the path fix) |
| core cursor.test (4), scheduler-lanes (2), guest-sandbox (4, symlink EPERM), cli attach/failure (missing env file), cli server.test (2) | fail | fail | fail | pre-existing, not fixed (Windows: symlink privilege, worktree/CRLF, process output) |

## Not yet run

Playwright specs not run on either tree: every spec other than the ones above (editor-checks, editor-client, editor-draft-share, editor-draw, editor-explore-*, editor-export-menu, editor-flow-record, editor-frame-*, editor-inspector-props, editor-lod, editor-make-it-real, editor-rejected-options, editor-selection-bar, editor-sheets, editor-surfaces, editor-token-picker, ...). Unit: full vitest for editor/ui/protocol/core/cli/data/overlay/kit (not completed), per-package eslint, typecheck:built. The editor-composer-core / editor-panels / editor-history changes were built (`npm run build`) but typecheck:built and lint were not run on the touched editor files.

## Files changed

e2e: editor-composer-core, editor-composer, editor-connectors, editor-panels, editor-overlay (live-region line only; the test still fails further on). Product: packages/editor/src/history/HistorySheet.tsx, scene/CanvasDraw.tsx, people/InlineComment.tsx, frames/frame-parts.css. Generated/scripts: packages/overlay/src/kit-css.ts, packages/overlay/scripts/kit-css.mjs. Tests: ui EmptyState/theme-force, core agent/barrel/vite-env/replay.
