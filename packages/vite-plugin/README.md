# @inspa/vite-plugin

Copyright (c) 2026 Bradley Huang.
All rights reserved.
Proprietary and confidential.
Use is governed by the licence in [LICENSE](LICENSE).

Stamps every JSX element with its source location so the Inspa overlay can map a click back to code.

## Setup (one line)

```ts
// vite.config.ts
import react from "@vitejs/plugin-react";
import inspa from "@inspa/vite-plugin";

export default defineConfig({ plugins: [react(), inspa()] });
```

## What it adds

Host elements (`<div>`, `<td>`, …):

```html
<td data-inspa-src="src/billing/InvoiceTable.tsx:42:5" data-inspa-component="InvoiceTable">
```

- `data-inspa-src` is `path:line:column`.
  The path is relative to the Vite root with POSIX slashes (also on Windows);
  line and column are 1-based and point at the `<` of the opening tag.
- `data-inspa-component` is the nearest enclosing component:
  a capitalized function/class, `const X = () => …`, `memo(…)` / `forwardRef(…)` wrappers included.
  JSX in lower-case helpers (`renderRow`) is attributed to the component around them;
  JSX outside any component falls back to the nearest named function, then the file name.

### Composite components (`<Button>`)

Composite elements get **`data-inspa-usage`** with the call site, and the host elements *inside* the component are stamped as usual:

```tsx
// Button.tsx
export function Button(props) { return <button className="btn" {...props} />; }
// InvoiceTable.tsx:57
<Button>Pay</Button>
```

renders as

```html
<button data-inspa-src="src/ui/Button.tsx:2:40" data-inspa-component="Button"
        data-inspa-usage="src/billing/InvoiceTable.tsx:57:9" class="btn">Pay</button>
```

So the overlay knows both where the element is defined and where this instance is used.
The usage attribute only reaches the DOM when the component spreads its remaining props onto its root element (`{...props}` / `{...rest}`), the usual pattern for design-system components and the one the demo app uses.
Components that don't forward props are still attributable through `data-inspa-src`.
Fragments are never stamped.
Turn usage stamping off with `inspa({ stampComposites: false })`.

## When it runs

| | stamped? |
| --- | --- |
| `vite` / `vite serve` (dev) | yes |
| `vite build` | **no**, the plugin is a no-op |
| `vite build` in a Vercel, Netlify or Render preview build | **no**: Inspa no longer reads hosted app previews, so preview mode no longer turns itself on (the [No project hosting](https://inspa.app/docs/no-project-hosting.html) docs page) |
| `vite build` with `inspa({ preview: true })`, or env `INSPA_PREVIEW=1` and no `preview` option | yes (preview mode, opt-in), and it prints one `[inspa] Preview mode on` line saying what the build ships and how to turn it off |
| `vite build` with `inspa({ preview: false })`, or env `INSPA_PREVIEW=0` and no `preview` option | no |
| `vite build` with the `preview` option and `INSPA_PREVIEW` both set | the option decides |
| `inspa({ enabled: false })` / `true` | forced off / on |

## Overlay client hook

When enabled, the plugin injects `<script type="module" src="/@inspa/client">` into `index.html` (bundled normally in preview builds).
On the dev server it also appends that tag after the last byte of pages a framework renders itself with no `index.html` (React Router 7, Remix 2), so those are selectable too;
the browser puts it at the end of `<body>`.

Content-Security-Policy:
when such a page's response enforces a policy whose `script-src-elem`, `script-src` or `default-src` has a `'nonce-…'`, the tag gets that response's own nonce (also under `'strict-dynamic'`);
the header is not changed.
When the policy would block the tag anyway (only hashes, `'strict-dynamic'` with no nonce, no source for the page's own origin, or two policies with different nonces),
no tag is added and the dev server prints one warning naming the directive and what to add, usually a nonce or `'self'` in development.
A policy in a `<meta http-equiv>` tag is not seen, and `Content-Security-Policy-Report-Only` changes nothing.
The module sets `window.__INSPA__ = { version: 1, root }` (`root` is only included in dev, so deploys don't leak local paths), installs the overlay (below), and imports `options.client` if given.
App code can also import it explicitly as `virtual:inspa/client`.
Disable injection with `injectClient: false`, or keep the client but drop the overlay with `overlay: false`.

## Overlay (hover, select, postMessage)

`src/overlay/client.ts` runs inside the app, only where the plugin is enabled (dev, or preview builds), never in a normal `vite build`.

- **Select mode** is off by default so the app behaves normally.
  The Inspa UI turns it on by posting `inspa:mode` into the iframe.
  When you open the app directly, **hold Alt (Option on macOS)** to turn it on while held.
- **Hover:** a dashed `#2B59FF` outline around the nearest element with `data-inspa-src`, plus a label like `<InvoiceTable> src/billing/InvoiceTable.tsx:42`.
- **Click:** selects it (solid outline, stays until Esc, another click, or `inspa:clear`).
  The app's own click/mousedown/pointer handlers don't run while select mode is on.
- **Select parent / child:** with a selection, `Alt+ArrowUp` (or **Select parent** on the Inspa UI's element bar, which sends `inspa:navigate`) selects the nearest ancestor with `data-inspa-src`;
  `Alt+ArrowDown` returns to the child it came from.
  Each step posts a normal `inspa:select`.
  The UI sends `inspa:navigate` `{ to: "parent" | "child" }` when the keys are pressed in its own window.
  At the root nothing happens.
- The overlay is a `position: fixed; pointer-events: none` layer appended to `<html>` (marked `data-inspa-overlay`), so it never changes the app's layout.
- **Inline styles after hot reload (#1363):** React Fast Refresh patches an element's inline style one property at a time, which is not always what the new source renders:
  when `margin` leaves a `style` object that keeps `marginTop`, React clears `margin` (and `margin-top` with it) and never sets the unchanged `marginTop` again.
  So after each Vite hot update (the client module forwards `vite:afterUpdate` as the window event `inspa:hot-update`) the overlay compares every stamped element's inline style with the `style` React holds for it and applies React's style again where one of its properties reads differently (`src/overlay/style-sync.ts`).
  Properties React's style doesn't name are left alone; an empty `style=""` React left behind is removed.
  Without this, dropping or undoing a change (Tidy up above all) put the files back but left the old layout on the screen.

### Source layout: adding an overlay feature

`installOverlay()` in `src/overlay/client.ts` owns the selection, the mode, the hover / select outlines, the event listeners and the order things are drawn in.
Everything else is a feature module that owns its own state, its DOM in the overlay layer and the messages it answers:

- `src/overlay/features.ts`: what a feature is (`OverlayFeature`: `onMessage`, `render`, `dispose`) and the message dispatch table.
  Every UI → overlay message is routed by `type` to the one feature that handles it;
  two features naming the same type throw when the overlay installs.
- `src/overlay/context.ts`:
  the `OverlayContext` every feature gets (window, document, the layer, `post()`, `schedule()`, the selection and mode as read-only values, and a few actions such as `select()`).
- `src/overlay/features/*.ts`: one feature per file.
  `features/index.ts` lists the self-contained ones, one line each.
- `src/overlay/protocol/*.ts`:
  each feature's message types, ending with its `<Feature>ToUiMessage` / `<Feature>ToOverlayMessage` unions, which `protocol.ts` combines.

To add a feature, write `src/overlay/features/<name>.ts` exporting `install<Name>(ctx): OverlayFeature`,
add `export { install<Name> } from "./<name>.js";` to `features/index.ts`, and put its messages in `src/overlay/protocol/<name>.ts`.
No edit to `client.ts` is needed unless the feature has to run at a fixed point of a pointer / key handler or of the draw order (see the note in `features.ts`).

### Message protocol (v1)

Types live in [`src/overlay/protocol.ts`](src/overlay/protocol.ts); import them in the UI from `@inspa/vite-plugin/protocol`.
Every message has `type` and `version: 1`; ignore anything else.

| Direction | `type` | Payload |
| --- | --- | --- |
| app → UI | `inspa:ready` | `url`. Sent once on load; answer with `inspa:mode`. |
| app → UI | `inspa:hover` | `element: InspaElementInfo \| null` (only while select mode is on) |
| app → UI | `inspa:select` | the `InspaElementInfo` fields, flat: `src`, `source {file,line,column}`, `component`, `usage?`, `tag`, `props`, `rect {x,y,width,height}`, `label`, `text` |
| app → UI | `inspa:deselect` | none |
| UI → app | `inspa:mode` | `on: boolean` |
| UI → app | `inspa:clear` | none |

`props` are the props of the React instance named by `data-inspa-component`, read from React's fiber (best effort; `{}` when unavailable), made JSON-safe:
functions become `"[function]"`, elements `"[element]"`, `children` is dropped.
`rect` is in the app window's viewport coordinates; the UI adds the iframe's offset.
The app only accepts `inspa:mode` / `inspa:clear` from `window.parent`.

## Component view: `/__inspa/component` (dev only)

`http://localhost:5173/__inspa/component?name=Button` renders one component on its own:
a grid with a cell per distinct combination of **literal** props it is really used with in your app (found by scanning your `.jsx`/`.tsx` files, tests and `node_modules` skipped),
plus its defaults, each labelled with its props (`variant="secondary" children="Export"`).
Expression props (`onClick={go}`) aren't reproduced; a cell that can't render without them shows the error.
Add `&file=src/components/Button.tsx` to pick the file (otherwise it is found by name).
The Inspa UI opens it on the canvas from the Components tab, and the overlay works there as in the app:
select an element in a cell and prompt to edit the component.

With `&single=1` (the UI's Library tab, #338) it renders **one** instance instead:
`&props={"variant":"secondary"}` (JSON, literal values only), `&state=hover|focus-visible|active|disabled` (forced like the canvas States row), children text taken from the first call site that has some.
There is no overlay on this page.
It posts `{ type: "inspa-library:render", ok, error?, tokens: [{ name, prop, selector }] }` to its parent:
the `var(--…)`s of the rules that style the render.
If the component throws, it shows "needs props" and posts `ok: false`.

It loads the app's global CSS:
the local `.css` imports of the entry module (`<script type="module" src>` in `index.html`, e.g. `import "./tokens.css"` in `src/main.tsx`).
Options:

```ts
inspa({
  componentHarness: {
    wrapper: "src/Providers.tsx", // default export ({ children }) => …: wraps each cell (theme, router, query client…)
    styles: ["src/index.css"],    // instead of the entry module's CSS imports
  },
})
```

`componentHarness: false` turns it off.
It is served by the dev server only (`configureServer`): never by `vite build` (preview builds included) or `vite preview`.

## Prototype screens: `/__inspa/proto/<slug>` (dev only, #332)

New screens the designer asks for are drafts in the committed design workspace, `inspa/drafts/<slug>/A.tsx` (slug: lowercase letters, digits and dashes), outside your app's source: the app never imports them.
Each is a normal React module that imports your app's real components and tokens and default-exports the page:

```tsx
// inspa/drafts/invoice-onboarding/A.tsx
import { Button } from "../../../src/components/Button";
export default function InvoiceOnboarding() {
  return <main><h1>No invoices yet</h1><Button>New invoice</Button></main>;
}
```

`http://localhost:5173/__inspa/proto/invoice-onboarding` renders it with the app's global CSS and inside `componentHarness.wrapper` (your providers), through the same transforms as app code:
it is stamped (so the overlay can select and edit it) and hot-reloads.
An unknown slug is a 404.
Component proposals are drafts too: `/__inspa/proposal/<Name>` renders `inspa/drafts/<kebab-name>/<Name>.tsx` (`StatCardDense` is in `stat-card-dense/`) once per variant.
The component view's scan of your source skips `inspa/drafts/`, so drafts are never listed as app components.
Like the component view, it exists only on the dev server:
`componentHarness: false` turns it off, and no build (preview builds included) contains it.

## Data states (#291)

If your app renders its empty / error / loading states from a URL query parameter, declare them:

```ts
inspa({ dataStates: { query: "state", values: ["empty", "error"] } })
```

The client module puts the declaration in `window.__INSPA__.dataStates` and the overlay sends it to the Inspa UI on `inspa:ready`.
The Inspector's **Data** row then offers **Live** plus each value:
choosing one reloads the canvas (every Breakpoints frame) on the current route with `?state=<value>`, and if the app navigates and drops the parameter, the UI puts it back (`inspa:route-go` with `replace: true`).
Names and values may use letters, digits, `_`, `.` and `-` (at most 12 values); anything else is ignored with a warning.

## Forced request states (#307)

No option needed.
On `inspa:request-hold` from the UI the overlay (`src/overlay/requests.ts`) wraps `window.fetch` and holds same-origin requests (`loading`) or answers them with a 500 (`error`) or a network error (`network`),
optionally only those matching a substring / `*` glob.
The state is kept in the app URL (`?__inspa_requests=<mode>&__inspa_requests_match=<filter>`) and read when the overlay installs,
before the app's modules run, so the page's first requests after a reload are already held.
The overlay reports `inspa:requests` (state, held count, requests seen via resource timing).
`fetch` is untouched while no state is forced; the dev server's own requests (`/@…`, `/__…`, `/node_modules/…`) are never matched;
`XMLHttpRequest` is not intercepted.

## Options

`enabled`, `preview`, `include` (default `/\.[jt]sx$/`), `exclude` (default `node_modules`), `stampComposites`, `client`, `injectClient`, `overlay`, `componentHarness`, `dataStates`.
See `src/index.ts`.

Parsing uses `@babel/parser` (TS + JSX) and edits with `magic-string`, so the original code is untouched apart from the inserted attributes and sourcemaps stay exact.

## Test

```sh
cd product && npm test -w packages/vite-plugin
```

### + New screen (#436)

The canvas's **+ New screen** asks for a description;
the CLI (`POST /api/prototypes { prompt, name? }`) creates a placeholder `inspa/drafts/<slug>/A.tsx` and runs the agent on it with instructions to build the page from the app's own components and tokens (default export = the page).
The screen is added to the canvas at `/__inspa/proto/<slug>`, so select, prompt, Inspector, variants and Present work on it.
`GET /api/prototypes` lists them.
Drafts are ordinary files to git, so edits to them show up in diffs and the Design Check, and session checkpoints cover them (Undo/Redo restore or remove a prototype like any other file),
but a session handoff branch never carries `inspa/drafts/` (see #437 below).
Options (variants) on a prototype screen:
each option's worktree gets a copy of the drafts, committed or not, in its own commit ("Inspa: drafts", the option's `baseCommit`, when any differ from HEAD),
so its dev server can serve them and its patch (Continue with this option) holds only the agent's change.

### Links between screens and handoff promotion (#437)

- **Inspector → Link to screen** (shown when the editor is on a prototype screen and one element is selected) makes the element go to another prototype:
  `POST /api/link { src, href }` sets `href` on an `<a>`, `to` on a router `<Link>`, or wraps the element in `<a href="/__inspa/proto/<other>">`, with no agent.
  It's an `inspector` session step (History, Undo, handoff).
  Inside the hidden route the link opens the other prototype page.
- **Hand off → New screens** lists every prototype, unticked.
  Ticking one promotes it:
  the branch gets the page at the place shown (picked from the repo's conventions by core's `promotionTarget`: `app/<slug>/page.tsx` for Next's App Router, else `src/pages` / `src/routes` / `pages` named like the files already there, else `src/pages/<Name>.tsx`; the designer can edit the file and the route).
  Relative imports are re-pointed for the new folder, and links to other promoted prototypes become their routes (links to unpromoted ones are left and listed in the PR body).
  The PR body has a **New pages** section; wiring the route into a hand-rolled router is left to the reviewing engineer.
  Unticked prototypes stay in `inspa/drafts/`, out of the branch.
  `GET /api/prototypes` answers each prototype's default `promote: { file, route }`;
  `POST /api/session/handoff` takes `prototypes: [{ slug, file, route }]`.
