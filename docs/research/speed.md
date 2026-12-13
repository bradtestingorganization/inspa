# Speed: from a canvas edit to a visible change, on big apps

**Question.** How long does it take from a canvas edit to a visible change, on the HMR paths for Vite and Next? How do we stay under the 100 ms budget on big apps?

**Short answer.** inspa already meets its two direct-edit budgets (ARCH-Target › Budgets), but only on the 20-file demo and only on paths that leave HMR out.

- `editVisible` (≤ 100 ms, median 32.9 ms) times the optimistic style preview. Nothing is written.
- `written` (≤ 300 ms, median 28.2 ms) stops when the file holds the new value.

The part the user actually waits for is not measured, on any app: **write → the dev server's hot update → the frame paints the real code.** The inspa costs that grow with the size of the app sit **before** the file write, so they delay HMR directly:

- a `git add -A` over the whole working tree;
- token and Tailwind walks of the whole tree;
- reading every source file to find a CSS rule.

On top of that, the editor drops its preview after a fixed 600 ms whether or not HMR has landed. A slow hot update then shows the old value again for a moment.

**Recommendation, in order:**
1. **Measure** the real path on real big apps.
2. **Write first, record after.** Move every O(repo) step off the path before the write.
3. **Hold every optimistic preview until its hot update lands.**
4. **Give Next the same "landed" signal Vite has.**

With those in place, the 100 ms "visible" budget holds whatever the app's size, because what the user sees is the preview, held until the real code takes over. The "written" budget becomes independent of repo size too.

---

## 1. What exists today

### 1.1 The budgets and what they measure

ARCH-Target › Budgets (checked in CI by `e2e/perf.spec.ts`, budgets in `e2e/perf-budgets.json`):

| Budget | Row | What it times | Baseline (from `perf-budgets.json` comments) |
|---|---|---|---|
| Direct edit visible (optimistic) ≤ 100 ms | `editVisible` | ↑/↓ on the Inspector's spacing field → the frame paints the preview (`inspa:style-preview`). **No write.** | 31.3–34.1 ms |
| Direct edit written ≤ 300 ms | `written` | Props menu change → the file holds the new value (polled every 2 ms). **No HMR.** | 13.8–171.8 ms, median 28.2 |
| Hover ≤ 16 ms, first agent sign ≤ 1 s, … | `hoverV2`, `agentSign`, … | — | all green |

POL-Feel adds two rules:
- "**Optimistic, honestly.** Direct edits apply at once; a failure rolls back visibly and says why."
- "**Acknowledge in 100 ms.**"

Its "Speed you can feel" list also asks for "parse caches in .inspa/".

**What the budgets miss:**
- No row times a write through the dev server to the painted frame, on Vite or on Next.
- The only fixture is `examples/ledgerly` (20 `.tsx` files).
- `scripts/compat/real-world.json` already fetches and runs big real apps (excalidraw, shadcn-admin, TanStack router, next-app-router-playground, epic-stack, …), but it measures selection and accuracy, not edit latency (`scripts/compat/budgets.json`).

### 1.2 The path, step by step

**UI → daemon.** Each direct edit is a plain `fetch` POST:

| Edit | Client | Route |
|---|---|---|
| Prop | `packages/ui/src/api/props.ts:124` | `/api/prop-edit` |
| Text | `api/text.ts:140` | `/api/text-edit` |
| Style | `api/styles.ts:90` | `/api/style-edit` |
| Tailwind | `api/tailwind.ts:52` | `/api/tailwind-edit` |
| Move | `api/structure.ts:154` | `/api/move` |

Two things slow this down:
- Writes for a multi-selection go out one request at a time (`await` in a loop, `Design.tsx:252`).
- Prop, text and move share one `busy` flag (`edit-routes/shared.ts:191-200`).

**Optimistic previews** (what the user sees first):

| Edit | Preview | Released when |
|---|---|---|
| Style, spacing, resize | `inspa:style-preview`: an injected `!important` rule (`packages/overlay/src/features/style-preview.ts:53-67`) | **a fixed `SETTLE_MS = 600` after the write's response** (`packages/editor/src/inspector/designModel.ts:247, 306-313`). It does not wait for HMR. |
| Text | in-place contenteditable; on commit the new text is written into React's own text nodes "until hot reload brings the real change" (`packages/overlay/src/text-edit.ts:137-138`) | the re-render |
| Move / reorder | `inspa:reorder-room` transforms, held "until the page re-renders", at most about 2 s (`packages/protocol/src/overlay/styles.ts:140-146`) | the re-render, or the timeout |
| **Prop (variant, boolean, …)** | **none** (`inspector/Props.tsx`, `propsCommands.ts`) | — the change appears only after HMR |

**Daemon, before the write.** These steps delay HMR. They run in series in every route (`text-edit.ts:106-221`, `prop-edit.ts:52-137`, `insert-move.ts`, `style-edit-api.ts:68-119`, `tailwind-api.ts:68-98`):

1. **The hand-edit check** `handEditedFiles(session)` (`prop-edit.ts:82`). It goes through `worktreeTree` (`packages/core/src/session/session.ts:344-365`), which:
   - creates a temporary index;
   - copies a cached index, or runs `read-tree`;
   - runs **`git add -A -- .` over the whole working tree**, then `write-tree`.
   
   When the check finds hand edits, a whole extra checkpoint runs before the edit.
2. **Style edits** call `readTokens(root)` (`style-edit-api.ts:79`). That runs `discoverTokens`, a full tree walk with no file cap (`core/src/context.ts:366-390, 498-563`). Token *parses* are cached by mtime; the walk is not. Then `detectTailwind` walks again (`core/src/tailwind/theme.ts:184-187`). Then `editStyleRule` → `tokenSourceFiles(root)` reads **every** source and style file synchronously, up to 512 KB each (`core/src/token-refs.ts:57-69`).
3. **Tailwind edits** call `detectTailwind(root)` (`tailwind-api.ts:61`), another walk.
4. **Text edits traced through an expression** scan up to 3,000 files (`core/src/edit/text-trace.ts:82-130`).
5. The edit itself: a TypeScript compiler API parse of one file, then `commitSource` (`core/src/source-resolve.ts:425-461`), which does a stale check, a temp write and a rename. These are cheap and synchronous.

**Daemon, after the write.** These steps delay only the HTTP 200 and the History step:
- `buildFileDiff`, which spawns `git diff --no-index` (`core/src/edit/diff.ts:120-148`);
- `checkpoint()`, which runs a second `git add -A`, `commit-tree`, `update-ref`, a `git config user.name` spawn on every step (`session.ts:541-548`) and a rewrite of the whole session JSON (`session.ts:696-708`).

**Daemon → app.** inspa pushes nothing:
- **Vite.** The watcher picks the file up. Chokidar's throttle can drop a second change inside 50 ms; `watchTrailingChanges` re-emits it after `TRAILING_CHECK_MS = 75` (`packages/vite-plugin/src/trailing-change.ts:14, 38-55`).
- **Next.** webpack or Turbopack picks the file up.

On each HMR of the edited module, the stamp transform `stampJsx` runs as an `enforce: "pre"` Vite transform, or as a Next loader:
- a full `@babel/parser` parse, on top of the React plugin's own;
- a `hires` source map (`packages/vite-plugin/src/transform.ts:113-210`);
- `pluginRevStatement`, which is lines × stamps per module (`packages/overlay/src/runtime-source/plugin-revs.ts:35-50`, `hash.ts:39-50`).

*Read from code, not measured.*

**App → "landed".**
- **Vite.** The client module turns `vite:afterUpdate` into `inspa:hot-update`, both on the window and posted to the editor (`packages/vite-plugin/src/index.ts:233-238`). The UI debounces that by 60 ms and then POSTs `/api/timing/reloaded` (`packages/ui/src/reload-seen.ts:14, 24-55`), so the recorded `reloadMs` overstates the real time by at least 60 ms plus a round trip.
- **Next.** `@inspa/next` wraps `$RefreshHelpers$.scheduleUpdate` and fires only a window event (`packages/next/src/fast-refresh.ts:34-55`). It never posts to the editor, so **Next edits record no `reloadMs`**, and nothing in the editor could wait on Next's HMR.
- **Proxy mode.** The proxy tap reads each dev server's HMR socket, for Vite, Next webpack, Turbopack and webpack-dev-server (`packages/cli/src/proxy/hot-update-tap.ts`), and emits `hmr.applied` with `ms`. Only frame snapshots read it; the editor does not.
- **Timing coverage.** Only text and prop edits record timing at all (`checkpointDirect`). Style, Tailwind, move and link call plain `checkpoint` and record none.

### 1.3 How big the pre-write cost gets (measured)

I measured the pre-write git step on its own in this container (Linux, ext4, a fresh repo of one-line `.tsx` files). Each run copies a cached index into a temp index, runs `git add -A -- .`, `write-tree` and `git config user.name`, which is what `worktreeTree` and the step's spawns do. Five runs each:

| Tracked files | Time |
|---|---|
| 2,000 | 30–41 ms |
| 30,000 | 237–349 ms |

This runs **once before every direct-edit write**, and again in the checkpoint after it. At 30k files that single pre-write step uses up the whole 300 ms "written" budget before any edit work starts. On macOS and APFS, with real file sizes and an editor indexing in the background, expect it to be slower. *That part is an expectation, not a measurement.* The other O(repo) costs above (the token and Tailwind walks, `tokenSourceFiles`, the stamp transform) were **not measured**.

## 2. What the bundlers give us

- **Vite.** HMR only invalidates "the chain between the edited module and its closest HMR boundary", but Vite's own guide says HMR speed "deteriorates significantly as the size of the application grows". The causes it names:
  - slow transforms that make import waterfalls;
  - barrel files;
  - circular dependencies, which force a full reload.
  
  Its debugging tools are `vite --debug hmr` and `--profile`. The client events give us a clean "landed" signal: `vite:beforeUpdate` and `vite:afterUpdate`, `vite:beforeFullReload` and `vite:error`.
- **Next / webpack.** Vercel reports that "at around 30,000 modules, code changes consistently have at least 1 second of overhead to process an update, regardless of whether the change is small". *Vendor-reported.* That is far past our 600 ms preview window.
- **Next / Turbopack.** Vercel reports "up to 96.3% faster code updates with Fast Refresh" on vercel.com, and says update time "scales with the size of your changes" rather than the app's. *Vendor-reported, one large app.*
- **Fast Refresh full reloads.** Next's own docs list what turns a hot update into a full page reload: a file that exports non-components, a file imported by modules outside the React tree, components that aren't named in PascalCase. A full reload loses the preview and the scroll position, so "landed" must cover reloads too.
- **Next has no public "update applied" event.** inspa's `scheduleUpdate` wrap fires *before* React re-renders. The "landed" moment is the commit after it, so we need a post-commit signal, for example a `requestAnimationFrame` after the refresh, or the overlay seeing the element's new `data-inspa-src` mark.

**How others hide the wait.**
- **Lovable** keeps the AST in the browser. Edits are "previewed exactly as they'll appear post-save", with no "network roundtrips during iteration". On save, "an HMR event is immediately triggered back to the user's session". That is optimistic first, code later, which is the same split as ours.
- **Onlook** applies changes "through a CSS stylesheet or DOM manipulation", then parses the source into an AST, injects the styles and writes the file back. Source: a mirror of Onlook's architecture docs, which may describe an older version.

Neither publishes latency numbers. inspa's advantage is that the preview is the user's real running app, which is also why it must never fall back to the old value.

## 3. Options

| Option | Effect on "visible" | Effect on "written" / HMR | Cost | Verdict |
|---|---|---|---|---|
| A. Measure the real path on real apps | none by itself | finds what is slow on big apps | small: reuses the compat harness and perf-fitness | **Do first** |
| B. Write first, record after (hand-edit check from a watcher's dirty set, checkpoint after the write) | none | removes O(repo) git from the pre-write path | medium: ordering rules for the "manual" step | **Do** |
| C. Cache token, Tailwind and rule-file discovery, invalidated by the watcher | none | removes the walks and reads from style edits | medium | **Do** |
| D. Hold previews until "landed" (Vite `afterUpdate`, Next post-commit, full reload, error), with a timeout | stops the old value flashing back on slow HMR | none | small (editor) | **Do** |
| E. Next "landed" parity (post to the editor, record `reloadMs`) | needed for D on Next | measurable | small (engine) | **Do** |
| F. Optimistic prop previews (variant, boolean) | brings prop edits under 100 ms | none | **unknown**: needs the component re-rendered with new props, via a React fiber prop override in dev (as React DevTools does) or via a rendered variant thumbnail | **Spike first** |
| G. Push the update ourselves (write through Vite's `server.watcher.emit` or a custom `hotUpdate`), not waiting on chokidar | about −50 to −75 ms in the trailing-change case | removes watcher latency | small, Vite only | Fold into A's findings; do it if A shows watcher delay |
| H. Faster stamping (stamp in the React plugin's own parse, or oxc; no `hires` maps in dev) | none | cheaper HMR per module | medium, touches every fixture | Only if A shows the transform matters |
| I. Swap the edit parser | none | the parse is one file and cheap | big | **No** (ARCH-Target keeps the TS compiler API) |

Option B in more detail. The hand-edit check exists so that a file the user saved in their own editor lands as a separate "Edits made outside Inspa" step *before* inspa's step (undo-history.md §1.1). That ordering can stay with the write moved first:
- keep a watcher-fed set of files changed since the last step, which also ignores inspa's own writes (`markInspaWrite` already stamps them);
- before the write, do only the cheap stale check on the target file, as `commitSource` already does;
- after the write, record the "manual" step from the dirty set excluding the edit's own file, then the edit's step.

If the target file itself has hand edits, keep today's path: checkpoint first, then edit. That case is rare and correct. The full `git add -A` stays only as a safety net, for example at session start or when the watcher overflows.

## 4. Recommendation

1. **A, then B, C, D and E together.**
   - A gives each of the others its own before/after number.
   - B, C, D and E are independent and each one is feature-sized.
   - D needs E on Next.
2. **Add a new budget row, `landed`:** edit sent → the frame paints the real code, and the preview has been released. Measure it on Ledgerly for Vite and for Next, and on at least one big app per bundler from `real-world.json`, e.g. excalidraw (Vite) and next-app-router-playground (Next). It starts reported only (`enforce: false`), like every row before it.

   I'd suggest a budget of 1 s on Ledgerly, since the user sees the preview meanwhile. Product decides the number; I don't propose changing ARCH-Target's existing budgets.
3. **Treat a missing prop preview as a POL-Feel gap.** Product may want a spec line for it in V3-07. F is a spike, not a feature, until we know whether a dev-only fiber prop override is safe across React 18 and 19.

## 5. Risks

- **Holding a preview too long hides a failed hot update.** A build error means the file is right and the screen is wrong. D must release on `vite:error` or a Next build error, and show the frame-error state (FR-8). It must not keep a preview that says the edit worked.
- **A watcher-fed dirty set can miss events** (overflow, network drives, WSL). Fall back to the full `git add -A` when the watcher reports an error, and at every session start.
- **The perf machine is noisy.** Big-app rows will be noisier still. Use the existing fitness gate and medians of rounds (`e2e/perf-fitness.ts`), and keep the big-app rows in main-e2e's perf job, not the PR tier, because fetching and installing them takes minutes.
- **Vendor numbers** (Turbopack's 96.3%, webpack's 1 s at 30k modules) come from one company's apps. Our own A row replaces them.

## 6. Proposed tickets

Lanes are from `docs/ownership.md`. Perf spec rows and fixtures under `e2e/` are platform's helpers; a feature's spec belongs to its lane.

**SP-1 · Measure edit → landed on Vite, Next and big apps** (platform, with engine for the signal). *Depends on SP-5 for the Next rows.*
- [ ] `e2e/perf.spec.ts` gains `landed`: from the Inspector change (epoch time) to the animation frame after the live frame's element shows the new value **from the code** (preview released), on Ledgerly with the Vite plugin.
- [ ] The same row on a Next fixture. If SP-5 hasn't landed yet, the Next row is skipped and says why.
- [ ] A main-e2e-only job runs `landed` and `written` on excalidraw (Vite) and next-app-router-playground (Next) from `scripts/compat/real-world.json`, with its table in the job summary.
- [ ] Each row's report splits the time into pre-write, write → dev-server update (`hmr.applied` `ms`) and update → paint.
- [ ] All new rows are `enforce: false`, with the reason in `perf-budgets.json`.

**SP-2 · Write first, record after** (engine).
- [ ] A watcher-fed dirty-file set per session, which ignores inspa's own writes (`markInspaWrite`).
- [ ] Prop, text, style, Tailwind and move edits no longer run `git add -A` before the write. A hand edit to another file still lands as its own "Edits made outside Inspa" step *before* the edit's step. A hand edit to the target file keeps today's checkpoint-first path. Unit tests cover all three cases.
- [ ] The full-tree check remains at session start and on a watcher error.
- [ ] `git config user.name` is read once per session, not once per step.
- [ ] A test on a generated 30k-file repo shows that the pre-write time of a prop edit doesn't grow with the file count, with numbers in the PR.

**SP-3 · No tree walks on the style and Tailwind request path** (engine).
- [ ] `discoverTokens`, `detectTailwind` and `tokenSourceFiles` results are cached per root and invalidated by the same watcher (SP-2's, or their own if SP-2 hasn't landed).
- [ ] After warm-up, a style edit and a Tailwind edit do no directory walk and read no file other than the ones they edit and the token files that changed. A spy test proves it.
- [ ] `editOverheadToken` (#1599/#1969) is re-measured, and the result goes on #1969.

**SP-4 · Hold previews until the code lands** (editor). *Depends on SP-5 for Next.*
- [ ] Style, spacing and resize previews are released on the frame's "landed" signal for the edited file (Vite `afterUpdate`, Next post-commit, full reload), not after `SETTLE_MS`. A 5 s timeout stays as a fallback.
- [ ] On a hot-update error, the preview is dropped and the frame shows its error state. The old value never flashes back while the build is fine.
- [ ] An e2e test with an artificially delayed HMR (e.g. a Vite plugin in the fixture that delays the update by 1.5 s) shows no frame painting the old value between the preview and the landed code.
- [ ] Multi-select style writes go out as one request (or in parallel), not one at a time.

**SP-5 · Next "landed" parity** (engine).
- [ ] `@inspa/next` posts `inspa:hot-update` to the editor after React has committed the refreshed tree, not at `scheduleUpdate`. Same for Turbopack.
- [ ] Next edits record `reloadMs`, and `ChangeTiming` shows it.
- [ ] Style, Tailwind, move and link edits record timing (`checkpointDirect`) like text and prop edits.
- [ ] `reloadMs` no longer includes the UI's 60 ms debounce: the overlay's own timestamp is used, with the clock skew taken out as `written` already does.

**SP-6 · Spike: optimistic prop previews** (editor + engine, spike only).
- [ ] A short report in the ticket: can a dev-only override re-render one instance with new props on React 18 and 19, both through the plugin and in proxy mode? Cover what breaks (memo, server components) and a recommended path, or "not feasible", with evidence.
- [ ] No product code merged. If it is feasible, product writes the feature ticket.

## Sources

- Vite, Performance guide: https://vite.dev/guide/performance
- Vite, HMR API (client events): https://vite.dev/guide/api-hmr
- Vite, Troubleshooting (circular deps → full reload): https://vite.dev/guide/troubleshooting
- Next.js, "Turbopack Dev is Now Stable" (30k modules ≥ 1 s on webpack; 96.3% faster Fast Refresh): https://nextjs.org/blog/turbopack-for-development-stable
- Next.js, Fast Refresh full-reload causes: https://nextjs.org/docs/messages/fast-refresh-reload and https://nextjs.org/docs/architecture/fast-refresh
- Lovable, Visual edits: https://lovable.dev/blog/visual-edits
- Onlook architecture (mirror): https://onlook.nodejs.cn/developers/architecture
- Master doc: ARCH-Target › Budgets; ARCH-Today › rule 4; POL-Feel › Feedback and states, Speed you can feel.
