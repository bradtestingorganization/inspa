# Routed screens: each canvas screen is a route of the app, and edits stay on it

Research note, 10 Dec 2026. No code was changed. References are `path:line` at `275ba5f` (main).

**The founder's report:** "when you click on a screen it focuses on the app, not the actual screen, and edits the whole app."

**Short answer:** every screen already loads its own deep URL. The bug is in what the agent is pointed at:

- a screen-level prompt is anchored on the line that **declares** the route, which is usually `App.tsx`;
- the scoped run is then locked to that file;
- clicks on a frame tend to hit the **app shell** (layout and sidebar), which is also `App.tsx`;
- the run is never told which component the route renders.

The fix is to resolve each route to its page component file and make that file (plus the files only it uses) the screen's edit scope. Clicks on shell elements should mean "this screen", not "the app".

> `docs/architecture.md` and `docs/polish.md` are not in this checkout: `git ls-files docs` lists only `ownership.md`. Nothing here is checked against the master doc. The founder should confirm the screen and focus model below in the doc; this note is flagged as a doc gap.

---

## 1. Current behaviour

### 1.1 Screens and what each frame renders

- A canvas screen is a `Screen { id, route, viewport, x, y, w, h, label?, theme?, dataState?, states?, pinned? }`. It is stored in `.inspa/workspace.json` (`packages/ui/src/canvasModel.ts:157-182`). `route` must start with `/` (`canvasModel.ts:332`).
- `docOf` turns the layout into editor frames (`packages/ui/src/editor2/EditorHost.tsx:123-215`). Each frame's iframe `src` is `frameSrc(appUrl, screenRoute(s))` (`EditorHost.tsx:109-116`, `:146`). That is `new URL(route, appUrl)`, a **deep URL per screen**, with the data state added as a query (`canvasModel.ts:805-822`).
  - State frames, pinned frames and spread frames carry their own route or src too (`EditorHost.tsx:158-195`).
  - Drafts have `route: ""` and `src: null` (`:197-200`).
- The iframe itself is `LiveApp` in `packages/editor/src/FrameBody.tsx:169,257`.
- New screens come from three places:
  - `addScreen` / `addAllPages` (`canvasModel.ts:572-600`);
  - first run, one desktop frame per discovered route without parameters, with `scanLinks` finding real URLs for `:id` routes (`packages/ui/src/editor2/hostPages.ts:1-50`);
  - Duplicate (`canvasModel.ts:782`).
- **The task's guess that "all frames share one URL" is false.** Frames are already routed by URL. What they lack is a routed **source** identity.

### 1.2 Route discovery (exists, #264 / #1173)

`discoverRoutes(root)` in `packages/core/src/routes.ts:305-363` merges three sources. It is served at `GET /api/routes` (`packages/cli/src/routes/app-routes.ts:31-37`), used by the Pages tab, the composer and MCP `get_canvas` (`packages/cli/src/mcp/tools/app-map.ts`).

| Source | How it is found | `file:line` it records |
| --- | --- | --- |
| react-router | `<Route path>` JSX and route objects, nested paths joined (`routes.ts:121-170`). Only in files that import `react-router` / `react-router-dom` (`:53`). | The `<Route>` line in the **router file** (`:130`) |
| File routes | `src/pages`, `src/routes`, `app/routes`, `pages` (`:230`, `fileRoutePath` `:211`, which covers TanStack `$id` and Remix flat routes). Next App and Pages Router via `nextAppRoutePath` / `nextPagesRoutePath` (`:247-286`). | The **page file**, line 1 |
| Links | Static `href` / `to` and `{href,label}` objects (`:173-209`) | The **link** (a nav item) |

Static HTML projects map each `.html` file to a route (`app-routes.ts:12-28`).

What is missing:

- `AppRoute` has no **component** field. For react-router, the record says where the route is declared, never which component `element={<X/>}` / `Component` / `lazy` renders, or which file that component lives in.
- Layout routes and `<Outlet>` nesting are walked only for path joining.
- Not detected:
  - TanStack code routes (`createRoute({ path, component })`);
  - React Router 7 framework `app/routes.ts` (`route("x", "routes/x.tsx")`), which imports `@react-router/dev/routes` and is missed by `ROUTER_IMPORT`;
  - hand-rolled routers, other than through their links.
- On the demo app (`examples/ledgerly`, a hand-rolled `useState(path)` router in `src/App.tsx:13-46`), discovery gives `router: "links"`. Every route's `file` is `src/layout/Sidebar.tsx`. This is pinned by `packages/core/src/routes.test.ts:35-46`.

### 1.3 Click → selection → focus

1. **Overlay first (capture phase).** `OverlayLayer` `onDown` (`packages/editor/src/overlay/OverlayLayer.tsx:751-770`) hit-tests the frame's cached box tree (`overlay/hit.ts:70-90`).
   - If anything stamped is under the pointer, that element is selected (`markHandled`), and its frame is selected with it (`overlay/selection.ts:82-95`).
   - `hitTest` returns the innermost **component instance** around the deepest box, else the deepest box.
   - Only where no stamped element is under the pointer does the canvas select the bare frame (`OverlayLayer.tsx:762-766`, then `Canvas.tsx:775-791`).
2. **In practice almost every click selects an element.** An app's outer `<div className="app">` / `<main>` cover the whole frame, so a press on any blank part of a page selects a **shell element written in `App.tsx`**.
   - Example in ledgerly: `<main className="app__main">` at `App.tsx:42`, or `Sidebar`.
   - Nothing in the box tree says an element is shared by every route. The data to tell exists: each frame reports `inspa:page-srcs`, every `data-inspa-src` on its page, stored per frame in `overlay.srcs` (`OverlayLayer.tsx:569`, `selection.ts:41-42`). Nothing uses it to classify shell elements.
3. **The bare frame is selected another way:** click the frame header, marquee, or ⌘P (`e2e/editor-composer-core.spec.ts:248-253`). The e2e suite selects screens only through ⌘P. **No test covers a plain click on a frame body.**
4. **Focus is camera only.** Double-click or `F` calls `view.focusFrame` (`packages/editor/src/view.ts:317-318`; `Canvas.tsx:876-886`, `:956-965`), which selects the frame and flies to it.
   - Focus never reaches the prompt.
   - Opening the composer from a chip clears it (`composer/Composer.tsx:283-287`).
   - An element selected earlier stays the composer target over the frame (`targetsFor`, `Composer.tsx:151-171`).
5. **The frame's route can drift.** With Interact on (OV-14), a link clicked inside a frame navigates the iframe, and the overlay posts `inspa:route`. Only `FlowRecorder` listens to it (`packages/editor/src/flow/FlowRecorder.tsx:69`), so `frame.route` stays the old one.
   - Redirects have the same effect: ledgerly sends `/` and unknown paths to `/invoices` (`App.tsx:8-11`).
   - The prompt is then sent with the route the frame was created with, not the page it shows. `sessionScreens.ts:38-46` already knows about "landed" routes, but only for a filter.

### 1.4 What the agent gets (`createPrompt`, `packages/ui/src/editor2/hostComposer.ts:162-221`)

| Target | Selection `src` sent to `POST /api/edit` | Context appended to the prompt text |
| --- | --- | --- |
| Element selected | The element's `data-inspa-src` (or its usage) (`:203-210`) | `Screen: <name> (<route>)` |
| Whole screen | `routeSrc(routes, frame.route)`: the `file:line` that **declares** the route, links excluded (`:46-49`, `:212-216`) | `Screen: <name> (<route>)` |
| Screen known only by links (demo) | Nothing: fails with "Couldn't tell which file draws …" (`:213`; e2e `editor-composer-core.spec.ts:283-301`) | n/a |
| No frame, or a draft | The router entry `file:line`; the prompt says it is "about the whole app" (`:186-200`, `projectContext` `:70-94`) | Every screen and every route |

On the server and agent side:

- `route` on the edit request only records the step and the shots. It never narrows anything (`packages/cli/src/edit-api.ts:30-31`).
- The agent prompt says `Selected element: <src>` with the surrounding source of that file (`packages/agents/src/prompt-parts.ts:37-50`).
- `scopedFiles` scopes the run to the target's file plus the stylesheets it imports (`packages/agents/src/mode.ts:96-116`, `:101`).
- `hostRuns` marks the run `scope: "screen"` when no tag is set (`hostRuns.ts:607`), so the aura follows the route.

---

## 2. Root causes

1. **A screen's edit target is the route declaration, not the screen.**
   - With react-router, `routeSrc` gives `src/App.tsx:<Route line>`.
   - The scoped run may then touch only `App.tsx` and `App.css`: the shell, the router and the global styles. "Make the header calmer" on the Invoices screen changes the header of every screen.
   - This is encoded as expected behaviour in the e2e test `editor-composer-core.spec.ts:276-278`: `selection.src` is `src/App.tsx:<line>`.
   - `promptContext`'s own comment admits it: "the source location is where its route is declared and not the screen itself" (`hostComposer.ts:52-55`).
2. **Clicks land on shell elements.** A click on a screen's blank area selects `<main>`, `<div class="app">` or the `Sidebar` instance, which are written in `App.tsx` / the layout. The edit is element-scoped to the shell, so it changes every screen.
   - This is the "focuses on the app" half of the report: the chip reads `main` / `◇ App`-like names, not the screen.
3. **No route → page component mapping exists anywhere.**
   - `AppRoute` carries only the declaration.
   - Nothing resolves `element={<Invoices/>}` → `src/pages/Invoices.tsx`, or lists that page's local imports.
   - For hand-rolled routers (the demo) there is nothing at all. Every non-invoices route in ledgerly renders the same placeholder at `App.tsx:43`, so even a perfect resolver finds no page of its own there.
4. **Focus is a camera state, not an edit scope.** Focusing a screen changes nothing about where a prompt goes. The frame's `route` is the creation-time route, not the page it shows.
5. **New screens are not routes.**
   - A draft frame ("New screen") has no route, so its prompt runs as a project-level request (`hostComposer.ts:186`).
   - Promotion (`packages/core/src/prototypes.ts:86-103`) writes a page file where file routers pick it up, but never adds a `<Route>` or route object to a react-router config.

---

## 3. Design

### 3.1 Screen identity

Extend the route record. Engine, `packages/core/src/routes.ts`; the protocol type mirrors it:

```ts
interface AppRoute {
  path; label; dynamic; source; file; line;                 // as today (file:line = declaration)
  page?: { file: string; line: number; component?: string }; // what the route renders
  layouts?: string[];                                        // parent layout files, outer first (shared)
}
```

Persist the resolved page on the `Screen` only as a cache (`page?: string`). It is always re-resolved from `GET /api/routes`, so a moved file never strands a screen.

### 3.2 Route → page component, per framework (engine)

| Framework | Rule |
| --- | --- |
| Next App Router | `page.tsx` is the page. Layouts are the `layout.tsx` files of its ancestor folders. |
| Next Pages Router, TanStack file routes, Remix/RR flat `app/routes` | The route file is the page. TanStack `__root.tsx` and RR `root.tsx` are layouts. |
| react-router JSX `<Route element={<X/>}>` | Take the element's tag `X`, resolve `X`'s import in that file to a project file (reuse `resolveModule`, `packages/core/src/edit/text-trace.ts:511`, extended for tsconfig `paths` aliases). Same-file components resolve to their declaration line. |
| react-router objects | `element: <X/>`, `Component: X`, `lazy: () => import("./x")` (the import's file), `lazy: { Component }` (RR 7.5). Parent routes with an element are `layouts`. |
| RR 7 framework `app/routes.ts` | `route(path, "routes/x.tsx")`, `index("…")`, `layout("…", [...])`. Recognise the `@react-router/dev/routes` import. |
| TanStack code routes | `createRoute({ path, component: X })`. `getParentRoute` gives the layouts. |
| Hand-rolled / links only | No static page. Fall back to the runtime rule below. |

**Runtime fallback, and a cross-check for every framework (editor host, no new engine work).**

- With two or more live route frames, **shell files** are the srcs present on every route frame.
- A frame's **own files** are its `overlay.srcs` minus the shell files.
- The frame's page component is the outermost stamped component whose file is in its own set.
- When a frame has no own files (the ledgerly placeholders), the screen has **no page yet**. The prompt then says so and asks the agent to make one (§3.6).

### 3.3 Edit scope for a screen (engine: core context, agents mode and prompt, cli edit-api)

Add `screen?: { route: string; page?: string; own?: string[]; shell?: string[] }` to the edit request and `EditTask.context`. The server re-derives `page`, `own` and `shell` from `discoverRoutes` plus a bounded local import walk (depth ≤ 3, ≤ 20 files, project files only). It **never trusts the client's list**: the client's `own` from page-srcs is only a hint, intersected with the server's walk.

- **Target:** `selection.src = page.file:page.line` (no longer the `<Route>` line).
- **`scopedFiles`:** the page file, plus imported files used by no other route (exclusive imports), plus their stylesheets.
  - Shared components and layouts are **not** in scope. They are listed read-only in the prompt with their use counts.
- **New prompt lines** (`describeScreen`, beside `describeScope`):

  > Scope: the designer selected the SCREEN `/invoices`, drawn by `InvoicesPage` (`src/billing/InvoicesPage.tsx`). Change this screen only. `src/App.tsx` and `src/layout/Sidebar.tsx` are shared by all 4 screens: don't edit them. If the change truly needs them, reply `NEEDS_WIDER_SEARCH`.

  This keeps the existing scoped-then-open escape (`mode.ts:125-160`), and the open retry is told which files are shared.
- **Element targets inside a screen keep today's path.** When the element's file is a shell file, the prompt adds the screen line and the run card warns "shared by N screens" (see §3.4).

### 3.4 Click and focus model (editor)

- **Shell-aware hit test.** In `hitTest` / `OverlayLayer.onDown`, a press whose result is a shell element (src file in the shell set and not in the frame's own set) selects the **screen**, not the element. The chip reads the screen name, e.g. "Invoices".
  - ⌘-click (deep) still reaches shell elements. The chip then says `◇ Sidebar · on every screen` so a global edit is a choice, not an accident.
  - Until the shell set is known (fewer than two live frames, or srcs not reported yet), fall back to the static `layouts` / shell list from `/api/routes`.
- **Focus = scope.** `focusFrame(id)` makes that screen the composer's default target when no element is selected, and the composer chip shows the route ("Invoices · /invoices"). Esc out of focus returns to the canvas default. Composer.tsx stops clearing focus when the composer opens from a chip on that frame.
- **Live route.** Each frame listens for its own `inspa:route` / `inspa:ready`. When the page it shows differs from `screen.route`, either because Interact navigated or because of a redirect:
  - the header shows the landed route;
  - prompts use the **landed** route;
  - a one-click "Keep /customers" rewrites `screen.route`.
- **Dynamic routes:** a screen keeps its concrete URL (`/invoices/42`). Matching to `AppRoute` uses the pattern (`/invoices/:id`), which `matchRoute` adds next to `routeSrc`.

### 3.5 Frames per route

No change to how frames load: they already open `new URL(route, appUrl)`. Add:

- `hostPages` marks discovered routes with no screen as "Add N more" (exists).
- The Pages panel shows each route's page file (`page.file`) instead of the declaration line.

### 3.6 New screens become routes

- A draft frame gets a **proposed route** from its name (`/new-screen` → editable in its header).
- "Make it real" runs a screen-creation edit with an explicit plan:
  1. Create the page file at `promotionTarget(root, slug)` (`prototypes.ts:86`).
  2. **Wire the route.** Engine adds `addRouteDeclaration(root, route, file, component)` as a deterministic AST codemod:
     - react-router JSX: insert `<Route path element>` next to its siblings in the declaring file, plus the import;
     - react-router objects / RR 7 `routes.ts`: insert an entry;
     - file routers: nothing to do.
     - When the codemod can't place it (hand-rolled router), hand the agent the router file and the page as scope, with "add a route for /x that renders X".
  3. The draft frame becomes a `Screen` with `route` and `page`.
- A project-level prompt such as "add a pricing page" also ends by creating a screen for each route the run added. The diff of `discoverRoutes` before and after gives them.

---

## 4. Implementation plan (feature-sized tickets, in claim order)

### T1 · engine · Route → page resolution in discovery

Paths: `packages/core/src/routes.ts`, a new `routes-page.ts`, `packages/protocol` `AppRoute`, `packages/cli/src/routes/app-routes.ts`, `mcp/tools/app-map.ts`.

Acceptance:
- `AppRoute.page` and `.layouts` are filled for react-router JSX (`element`), objects (`element`, `Component`, `lazy` import), Next App and Pages Router, TanStack file routes, and RR 7 `app/routes.ts`. There is a unit fixture per framework, including aliases (`@/pages/X`), default versus named exports, and same-file components.
- Unresolvable cases leave `page` unset and never throw. The ledgerly result is unchanged (`router: "links"`, no `page`).
- `GET /api/routes` and MCP `get_canvas` return `page`. `get_canvas` text lists "drawn by <file>".
- Large-repo budget: discovery on a 2k-file fixture stays under the current time plus 20%.

### T2 · engine · Screen edit scope on the server

Depends on T1. Paths: `packages/core` context and edit, `packages/agents/src/{mode,prompt,prompt-parts}.ts`, `packages/cli/src/edit-api.ts`.

Acceptance:
- `POST /api/edit` accepts `screen: { route, page?, own? }`. The server resolves page, own and shell from T1 plus a bounded import walk, ignoring client files that fall outside it.
- A screen edit's `scopedFiles` is the page, its exclusive imports and their stylesheets, never the router file or a layout. A unit test on a react-router fixture shows `App.tsx` is not in scope.
- The prompt has the screen scope lines (§3.3), with shared files and their use counts. `NEEDS_WIDER_SEARCH` still escalates, and the open retry is told which files are shared.
- With the fake agent, an e2e "Overdue rows louder" on the Invoices screen of a react-router fixture changes only `src/pages/Invoices.tsx` (diff asserted).

### T3 · editor · Screen targets send the page, and focus is the scope

Depends on T1 and T2. Paths: `packages/ui/src/editor2/hostComposer.ts`, `hostRuns.ts`, `packages/editor/src/{view.ts,Canvas.tsx,composer/*}`.

Acceptance:
- `createPrompt` sends `selection.src = page.file:line` and `screen` for a frame target. `routeSrc`'s use of the declaration line is gone.
- `e2e/editor-composer-core.spec.ts:276-278` is updated to expect the page file.
- A focused screen (F / double-click) is the composer's target when nothing is selected. The chip shows "Invoices · /invoices". Esc leaves focus.
- Links-only routes use the runtime own-files fallback. When there is none, the run card says "This screen has no page of its own yet" and offers T6's "Make it a page", instead of today's dead-end card.
- Each frame tracks its landed route (`inspa:route` / `inspa:ready`). Prompts use it, and the header shows the drift with "Keep" (e2e: Interact → click a link → the prompt carries the new route).
- Polish evidence per `docs/polish.md` (screenshots and video of the chip, focus and drift).

### T4 · editor · Shell-aware click selection

Depends on T1 (static layouts) and can run in parallel with T3. Paths: `packages/editor/src/overlay/{hit.ts,OverlayLayer.tsx,selection.ts}`, a new `overlay/shell.ts`.

Acceptance:
- `shellFiles(srcs by frame)` is a pure function with unit tests: the intersection over two or more live route frames, falling back to `/api/routes` layouts.
- A plain click on a shell element (the ledgerly `main` / Sidebar) selects the **screen**: chip = screen name, `composer-target` = screen. ⌘-click selects the shell element, and its chip says "on every screen".
- First e2e for clicking a frame body (none exists today): a click on the blank area of Invoices targets the Invoices screen. A click on a table row still targets the row.
- No change to hover cost (still arithmetic on the cached tree, OV-1).

### T5 · engine · Route declaration codemod

Depends on T1. Paths: a new `packages/core/src/route-wire.ts`, plus its CLI endpoint.

Acceptance:
- `addRouteDeclaration` inserts a route plus its import for react-router JSX, route objects and RR 7 `routes.ts`, keeping formatting (Prettier-stable). It is a no-op for file routers.
- It is refused for dynamic segments without a param name, and for duplicates.
- After the codemod, `discoverRoutes` finds the new route with `page` set (round-trip test per router).
- It is undoable as one session step.

### T6 · drafts · New screens become routed screens

Depends on T5 and T3. Paths: `packages/core/src/prototypes.ts`, `packages/cli/src/prototypes.ts`, `packages/ui/src/{CanvasScratch,scratchModel}.*`, `modes/`.

Acceptance:
- A draft frame has an editable proposed route. "Make it real" creates the page at `promotionTarget`, wires it with T5 (or an agent run scoped to router plus page for hand-rolled routers), and turns the draft into a `Screen { route, page }` at the same place on the canvas.
- A project-level prompt that adds routes gets a screen per new route (`discoverRoutes` diff).
- e2e (fake agent): create, make real, then the new frame loads `/pricing` live and a prompt on it targets `src/pages/Pricing.tsx`.

### T7 · engine · Demo app gets a real router (fixture only)

No dependency, but best after T1. Paths: `examples/ledgerly`, which is engine-adjacent with no lane listed in `docs/ownership.md`. Platform owns e2e fixtures, so ask on the platform area ticket.

Acceptance:
- ledgerly gets a page component per nav route (`DashboardPage`, `CustomersPage`, `SettingsPage`) behind its existing router, so the demo shows per-screen edits.
- It stays a hand-rolled router, so the runtime fallback stays covered by tests.
- A second fixture (react-router) is added for T2, T3 and T5 e2e.

Order: T1 → (T2, T4, T5, T7 in parallel) → T3 → T6. T1 and T2 alone fix the "edits the whole app" half for react-router and Next apps. T4 fixes the "focuses on the app" half.

---

## 5. Risks

- **Exclusive versus shared imports is a heuristic.**
  - A component used by one route today may be meant as shared.
  - Mitigation: the shared and exclusive split is advisory; the agent can ask wider (`NEEDS_WIDER_SEARCH`), and the run card names the files it touched.
  - Bound the import walk (depth and count) so huge apps stay fast.
- **Nested layout routes and `<Outlet>`.** A parent layout's content is part of every child screen. Editing "the screen header" may really mean the layout. Layouts are listed as shared with their use counts, never silently in scope.
- **Lazy, re-exported or barrel-exported pages** (`export { default } from`, `index.ts` barrels, `React.lazy` wrappers). Follow one hop of re-export; leave `page` unset beyond that rather than guess.
- **Runtime shell detection needs two or more live frames**, and fails when every frame is the same page (redirects). Fall back to static layouts. Never classify on a single frame.
- **Dynamic routes** (`/invoices/:id`): screens hold concrete URLs. Matching must use the pattern, or the page lookup misses. `matchRoute` needs tests for optional, catch-all and `*`.
- **Redirects and landed routes.** Using the landed route for prompts changes behaviour for existing layouts where `/` lands on `/invoices`. Show the drift, don't silently rewrite `screen.route`.
- **Codemods on router files** touch the one file every screen shares. Keep the change deterministic and diff-reviewable, and refuse rather than guess when the structure is unusual.
- **Behaviour change in tests.** `e2e/editor-composer-core.spec.ts` asserts today's App.tsx anchor. T3 must change it in the same PR, saying why on the ticket.
- **Multi-screen prompts** ("two selected screens", same spec `:303-330`) become two runs with different page scopes. That is fine, but parallel runs editing a shared file now escalate to open mode more often.
- **Doc gap.** The master doc (`docs/architecture.md`) isn't in the repo, so the focus model (§3.4) and Esc-ladder interplay (`packages/editor/src/focus.ts:93-107`) need the founder's confirmation.
