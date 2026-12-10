# Research: Figma-like wireframing on the inspa canvas

Founder's question (10 Dec 2026): "research ways to make wireframes like Figma." The goal is direct manipulation on the canvas: frames, shapes, text, auto layout, constraints, components and instances, a lo-fi kit, snapping, smart guides, multi-select, align and distribute, and layers. A wireframe should become a real code screen, and a code screen should come back as a wireframe.

Research only. No source was changed. All refs are to `main` at `275ba5f` (#1088).

**Short answer:** inspa already chose the right foundation. The E16 "Draw anywhere" scene is our own DOM-native scene graph: a Yjs tree of layers with free, stack and grid layout, constraints, and component instances, rendered by a sandboxed host as real flex and grid CSS. Don't adopt tldraw. Finish the missing DR items (handles and snapping, layers, Stack/Grid/Tidy, the inspector, project components, Make it real), then add the reverse direction (code to scene). Figma's own model (a property map per object, a parent link plus fractional index, last-writer-wins per property) is close to ours. The one gap worth fixing is how a layer's parent and position are stored.

---

## 1. What exists today

### Docs
- `docs/architecture.md`, `docs/polish.md` and `docs/drafts.md` are **gone from main**. #1088 removed them as "stale: not the latest design". Only `docs/ownership.md` was restored.
- For this note I read the pre-#1088 copies (`git show 275ba5f^:docs/…`). They may not match the founder's master doc. Code comments cite the master doc's E16 / DR-n ids, and I treat those as the current truth.
- Polish rules still worth applying to drawing (from the old polish.md):
  - hover and press at 0 ms
  - select: the box travels 140 ms ease-out
  - drag follows the pointer with no lag
  - "spacing snaps token to token"
  - hairlines at 1/zoom
  - hold ⌥ to measure
  - Enter / ⇧Enter / Tab walk the tree
  - scrub numbers by their label
  - no long task over 50 ms during drag

### The scene: our scene graph (E16, DR-1, DR-2, DR-7 are built)

**Schema:** `packages/protocol/src/scene.ts`
- `LayerSchema` (:94–149) is one discriminated union:
  - `frame`, with `layout` and `clip`
  - `rect`, `ellipse`, `line`/`arrow` (whose ends can bind to layers through `from`/`to`)
  - `path`, `pencil`
  - `text`: type-style token, bold/italic/underline, align, list, href
  - `image`
  - `component`: `component`, `from`, `props`
  - `note`
- Every layer has `box` (x, y, w, h, rotation), `style` (fill, stroke, radius, shadow and opacity as `{token}|{value}`), `constraints`, `sizing` (`fixed|hug|fill` per axis), and `locked`/`hidden`/`canvasOnly` (:75–90).
- `LayoutSchema` (:53–72) is `free`, `stack` (direction, gap, padding, align, wrap) or `grid` (CSS track strings, gap).
- `ConstraintSchema` (:43–48) is Figma's set: left/right/center/stretch/scale.
- `isCanvasOnly` (:333–340): notes, pencil and anything outside a top-level frame never reach code.
- The pure reducer `applySceneOp` takes create/update/move/reorder/delete. Saved as JSON with `SCENE_VERSION = 1`.

**Storage and multiplayer:** `packages/editor/src/scene/yscene.ts`
- `scene.layers` maps id to a `Y.Map` of fields, so two people editing different fields merge.
- `scene.children` maps a parent to a `Y.Array` of child ids (:26–27).
- One op is one transaction is one undo step. `sceneUndo` is per person (:124).
- The canvas-level scene is `canvasScene.ts:34`. Per #1085 it is persisted under `scene` in `.inspa/workspace.json`, not yet `inspa/canvas.json`.

**Rendering:** draft host, DR-7
- `scene/host.tsx`, `hostRuntime.ts` and `SceneView.tsx` render inside an iframe, driven by `protocol/src/scene-host.ts` messages (init, then patches of ops).
- `SceneView.tsx:56–78`:
  - `sizing` maps to `100%`/`auto`
  - `stack` maps to `display:flex` (direction, wrap)
  - `grid` maps to `display:grid` with `gridTemplateColumns/Rows`
- `SceneView.tsx:183–186`: a `component` renders only from `WIREFRAME_COMPONENTS`. Project components show "missing".
- Tokens are `var(--token)` from the project sheet.
- `constraints` are stored but not applied on resize.

**Drawing:** DR-2
- `scene/CanvasDraw.tsx` (header :1–14): draw anywhere, with tools V F R O L ⇧L P T N (`draw.ts:14–25`).
- A shape started inside a drawn frame becomes its child (`frameAt`, `draw.ts:75`). F around existing layers adopts them.
- Over an app frame, a drawing is a canvas-only annotation.
- The mode machine is `scene/mode.ts`: select / draw / interact, one-shot or locked tools, the Esc ladder.
- Also built:
  - marquee pick, Delete, ⌘Z
  - Library drop onto the scene (`sceneDrop.ts`)
  - drawn layers in the Layers panel (`layers/LayersPanel.tsx:144`, `DrawnLayers`)
  - the selection bar's text styling (`selectionBar/`)
  - e2e: `e2e/editor-draw.spec.ts`
- The selection rides to the composer as context (`drawnContext`, `draw.ts:28`), so "Make this" goes through the agent.
- Explicitly **not built** (`CanvasDraw.tsx:13`):
  - DR-3: resize handles and snapping
  - DR-4: layer tree
  - DR-5: Stack and Grid (and Tidy)
  - DR-6: project components and tokens
  - DR-8: inspector Draw section, pen and images
  - DR-9: Make it real
- The only board ticket for any of these is **#1085 DR-9** (lane:engine, todo, depends on DR-5 and DR-6).

### Around the scene
- **Snapping exists for app frames only.** `editor/src/frames/guides-geometry.ts:113` has a pure `snapFrame`:
  - snaps to edges, centres and the 80 px house gap
  - threshold `SNAP_PX = 6` in screen px
  - pink guides drawn by `frames/Guides.tsx`
- Spacing handles on live DOM: `overlay/SpacingHandles.tsx`.
- **Wireframe kit:** `packages/kit/wireframe.js`
  - 11 parts: WFBox, WFText, WFButton, WFInput, WFCheckbox, WFNav, WFTabs, WFTable, WFImage, WFCard, WFAvatar
  - the manifest `WIREFRAME_COMPONENTS` (:173) and spacing scale `--wf-space-1..8` (:167)
  - styles in `wireframe.css`
  - plain `createElement`, no build step
- **Fidelity dial:** `packages/kit/fidelity.js:22` and `fidelity.css`
  - levels: Lo-fi / Mid / Real
  - `applyFidelity` (:116) puts a grayscale veil and resets inside the running app
  - view only by design: "the code never changes". It does not make a screen editable as a wireframe.
- **Layout inference and codegen** (live in core and cli):
  - `core/src/draft-layout.ts:255`: `inferDraftLayout` turns free placements into a flex/grid tree, with gaps snapped to spacing tokens
  - `core/src/draft-blank.ts:127`: `blankDraftSource` writes TSX plus Tailwind, CSS Modules or CSS. Called from `cli/src/prototypes.ts`
  - `core/src/draft-sketch.ts` with `/api/sketch-drafts`: sketch to lo-fi takes. Its input was the OV-12 sketch marks, which #1088 deleted from the editor. The API still exists, but nothing in the editor calls it.
  - `swapKitPlacements` (kit part to repo component) is gone.
- **Explore drafts:** `core/src/explore-drafts.ts:269`. Lo-fi by default (`EXPLORE_DEFAULT_FIDELITY`, :63), kept on `refs/inspa/explore/<session>`.
- **Figma on-ramp:** `core/src/figma-import.ts` reads a Figma frame (GET only) into a lo-fi explore draft, mapped to repo components via Code Connect or by name.
- Name clash: `core/src/scratch.ts` is the `.inspa/` lockfile, unrelated to drawing. `ui/src/scratchModel.ts` is the older notes and draft-boxes model, still used by `ui` canvas code. `CanvasScratch*` no longer exists.

---

## 2. What others do

| Tool | Model | What to take | Licence |
| --- | --- | --- | --- |
| **Figma** | Tree of objects, `Map<ObjectID, Map<Property, Value>>`. Parent link and fractional-index position are **one property**, so a reparent is atomic. LWW per property, server-ordered, not OT or a full CRDT [1]. Auto layout: direction, gap (incl. auto/space-between), padding per side, hug/fill/fixed + min/max, wrap, grid flow, "ignore auto layout" (absolute) [2]. Constraints L/R/L+R/C/Scale, only for children of non-auto-layout frames [2][3]. Components: variants, boolean/text/instance-swap props, overrides kept on swap where layers match [4]. | Property vocabulary (we already match most), absolute-in-stack, min/max, space-between, override semantics, atomic reparent. | Proprietary |
| **Figma Make** | Prompt to React app, refined incrementally, code editable in-app [5]. | Confirms "draw then make real through an agent". Our edge is landing in the user's repo with their components. | Proprietary |
| **tldraw SDK** | Store of JSON records. `ShapeUtil` per shape (props validators, `getGeometry` for hit-testing, React `component` in `HTMLContainer`), bindings (arrows), built-in snapping [6]. "Make Real": screenshot of the selection to a vision model, which returns HTML shown in an iframe shape; annotate and repeat [7]. | Make-real loop; shape-util pattern. | **Dev-only by default.** Production needs a licence key: a 100-day trial, a commercial licence (price not published; a $6k/yr figure online is unverified third-party), or a hobby licence with the watermark [8][9]. |
| **Excalidraw** | Embeddable React component; shape libraries; wireframe-to-code only in the hosted app [10]. | Hand-drawn "sketch" look for lo-fi; library format. | MIT |
| **Penpot** | Flex and Grid layout built on CSS Flexbox/Grid (static vs absolute children, `fr`/`auto`/px tracks, named areas), Inspect gives "production-ready" CSS, native design tokens [11][12]. | Closest open reference for layout that is literally CSS; grid areas. | MPL-2.0 |
| **Framer** | Frames (absolute) vs Stacks/Grids (relative children), absolute/fixed escape hatches [13]. | Same split as our free/stack/grid; "relative by default" is the good default inside stacks. | Proprietary |
| **Onlook** | Visual editor over a running Next.js + Tailwind app that edits the real repo files [14]. I could not confirm from its README how DOM nodes map back to source. | Reference for code to canvas edits. | Apache-2.0 |
| **Balsamiq** | "Intentionally low-fi so the team debates the idea, not the pixels" [15]. | Rationale for the kit and the Lo-fi default. | Proprietary |
| **Moveable / Selecto** (daybrush) | DOM transform handles (drag, resize, rotate, group, snappable guidelines) and marquee selection [16]. | Fallback if our own handles stall. | MIT |

---

## 3. Options

**A. Build on the tldraw SDK.** Swap `CanvasDraw` and the scene for tldraw shapes, with our kit as custom ShapeUtils.
- For: mature handles, snapping, bindings, arrows, pen and text out of the box.
- Against:
  - Licence: production needs a paid key, and a desktop product can't ship the trial.
  - tldraw owns the store, so it would replace our Yjs scene, `@inspa/protocol` ops, per-person undo and the MCP/agent reading of the scene.
  - Its canvas is its own world. App frames are live iframes in *our* camera, and tldraw would sit beside them, not be them.
  - Layout: tldraw has no flex/grid auto layout. We would rebuild it on top.
- **No.**

**B. Our own scene graph, canvas/SVG-rendered (Excalidraw-like).**
- Simpler hit-testing and perf.
- But a rectangle is not a `<div>` with flex. Layout would be re-implemented in JS, and promotion to code would translate twice.
- **No.**

**C. Our own scene graph rendered as DOM-native frames with real components (what E16 started).**
- A frame is a real `div` with `display:flex|grid`, sizing is CSS, and an instance is the actual kit or project component.
- The browser does layout, so what you see is what codegen writes, and code shown at low fidelity can be the same nodes.
- Cost: we build handles, snapping, layout editing and the inspector ourselves. Pure-geometry pieces already exist (`snapFrame`, `hitTest`, `inferDraftLayout`).
- **Yes.** It is the only option that fits "the running app is the canvas".

---

## 4. Recommendation

1. **Keep the scene as the one wireframe model.** A wireframe is a top-level `frame` in the scene. Everything Figma has maps to a CSS concept already in `LayerSchema` or one field away (§5). No second model, no tldraw.
2. **Layout is CSS, edited directly.**
   - `free` frames use absolute boxes plus constraints.
   - `stack` is flex and `grid` is grid.
   - **Tidy** (DR-5) converts a free frame to stack/grid with `inferDraftLayout`, snapping gaps and padding to the project's spacing tokens. In the browser, the core logic must be importable without `node:fs` (see risk R3).
   - Shift+A wraps the selection in a stack (Figma's key).
3. **Components:** the kit first, then the project's own.
   - `component` layers render the wireframe kit everywhere.
   - When a repo is linked, the host loads the project's components (DR-6), and a kit part maps to the repo component by manifest name (bring back `swapKitPlacements`' rule as a pure function).
   - **Instances are components, not copies.** Overrides are `props`. A scene-local "main component" (Figma-style symbols) is out of scope until users ask. The project's code components are the mains.
4. **Wireframe to code (DR-9, #1085).**
   - Make it real walks a top-level frame. stack/grid emit flex/grid code through `blankDraftSource` (extend it to take an explicit layout tree, not only inferred placements). Free frames go through Tidy first, and anything that can't convert is listed.
   - It writes an explore draft (`createExploreDraft`), so nothing touches the working tree until picked.
   - The agent path ("Make this", `drawnContext`) stays for fuzzy input (pencil, notes). The deterministic path is for structured frames.
5. **Code to wireframe ("and back"): new work, in two levels.**
   - **View:** the existing fidelity dial. Lo-fi greys the live app. Done.
   - **Edit as wireframe:** read the live frame's DOM through the overlay into a scene frame.
     - A flex/grid element becomes a stack/grid frame.
     - A known component instance (the editor already resolves a selected call site and its props from the component catalog: `ui/src/instancePropsModel.ts`, #212) becomes a `component` layer with its props.
     - Text becomes `text` and an image becomes `image`.
     - Each layer gets a `source` field (file, component, loc) so Make it real can rewrite the *same* file instead of a new draft.
   - This is the Onlook-style round-trip. Ship one-way capture first, and round-trip writes only when `source` matches.
6. **Direct manipulation: reuse our geometry.**
   - Generalise `snapFrame` to `snapBox(moving, others, opts)` for layers (edges, centres, equal spacing, token gaps) and resize edges.
   - Keep the screen-px threshold. Draw guides with the same `Guides` component.
   - Moveable is the MIT fallback, but our handles must live in the editor's camera and selection store, so I'd build them.
7. **Multiplayer fix before more features land on it.**
   - Figma stores parent and position as one atomic value [1]. We store `parent` on the layer *and* the id in a per-parent `Y.Array`.
   - If two people move one layer to two different parents at the same time, Yjs merges both array inserts. The layer can then be listed under both parents, or twice under one.
   - `yscene.test.ts` covers concurrent field updates only (:88–98), not concurrent moves. This is an **open risk, not verified**.
   - Fix options:
     - (a) store `{parent, order}` (a fractional index string) as one field on the layer and derive children on read
     - (b) keep the arrays but repair on read: the layer's `parent` field wins, and duplicates are dropped
   - (a) matches Figma and removes the class of bug.

---

## 5. Data model: diff against `LayerSchema`

```ts
// base (all layers)
+ position?: "flow" | "absolute"            // in a stack/grid parent: Figma "ignore auto layout", Framer absolute
+ min?: { w?: number; h?: number }; max?: { w?: number; h?: number }
+ order?: string                             // fractional index; with `parent`, one atomic field (fix R1). Children derived.
+ source?: { file: string; export?: string; loc?: [number, number] }  // set by "Edit as wireframe"; Make it real rewrites it
  sizing: { w, h: fixed|hug|fill }           // keep; 'fill' => flex:1 in a stack, 100% in free

// frame.layout
  stack: + justify?: "start"|"center"|"end"|"space-between"
         + padding?: ValueRef | { t, r, b, l: ValueRef }   // per side
         + align adds "baseline"
  grid:  + areas?: string[]; + align/justify?   // child: + cell?: { col: string; row: string } (grid-column/row)

// component
  props: Record<string, unknown>              // overrides; validated against the component's manifest props
+ variant?: string                            // shorthand for the manifest's variant prop, shown as a picker
// kit manifest (WIREFRAME_COMPONENTS): + props schema, + `maps` hints (e.g. WFButton -> /button/i) for kit -> repo swap
```

CSS mapping:
- frame `free` is `position:relative`, and children are `position:absolute` at their box. Constraints become `left/right/width/%`.
- `stack` is `display:flex`, with `gap`, `padding`, `align-items` and `justify-content` as tokens.
- `grid` is `display:grid`.
- Sizing: `hug` is `width:auto` (fit-content), `fill` is `flex:1 1 0` along the main axis and `align-self:stretch` across it, `fixed` is px. min/max become `min-/max-width`.
- Penpot's mapping [11] is the reference.

Persistence: decide `inspa/canvas.json` vs `.inspa/workspace.json` once on #1085. The architecture copy says `canvas.json`. Code uses workspace.json.

---

## 6. Interactions (target; "built" marks what exists)

**Create**
- Tools F R O L ⇧L P T N (built).
- Drag-to-size; a click places a default size (built).
- Drop a Library card (built).
- Paste an image.
- ⌘D duplicate; ⌥-drag duplicate.

**Select**
- Click (built). ⇧-click adds (built). Marquee (built).
- ⌘-click selects deep. Double-click enters a frame or group, Enter goes into children, ⇧Enter to the parent, Tab to the next sibling.
- Esc ladder (built).

**Transform**
- 8 resize handles: ⇧ keeps aspect, ⌥ resizes from the centre.
- Rotate outside a corner.
- Arrow nudge 1 px, ⇧ 10 px.
- Drag into or out of a frame reparents, with the drop target highlighted.

**Snap and guides**
- Edges, centres, equal-gap distribution markers, and the parent's padding edges.
- Inside stacks, gaps snap token to token.
- ⌥ hover measures the distance to siblings.
- ⌘ held disables snapping.

**Layout**
- ⇧A wraps the selection in a stack, inferring direction and gap. ⌥⇧A removes it.
- In a stack, dragging reorders with neighbours making room (180 ms, polish table).
- Spacing handles on the frame show and edit gap and padding (reuse `SpacingHandles`).
- Tidy on a free frame.
- Resizing a free frame applies constraints live.

**Arrange**
- Align L/C/R/T/M/B (⌥A/⌥H/⌥D/⌥W/⌥V/⌥S, as in Figma).
- Distribute and tidy-up for multi-select.
- Bring forward / send back (⌘] ⌘[).
- Group (⌘G) as a frame with `layout: free` and no fill. Ungroup (⇧⌘G).
- Lock ⇧⌘L, hide ⇧⌘H.

**Layers panel**
- Tree with drag reorder and reparent, rename on double-click, eye and lock, and select-sync (partly built: the list exists).

**Inspector (Draw section)**
- Position and size: scrub numbers by their label.
- Sizing hug/fill/fixed, min/max, constraints widget, layout section, style tokens, component props and variant picker.

**Fidelity**
- ⇧F on a drawn frame switches the kit rendering between sketchy, clean grey and real (project components).
- On an app frame, ⇧F stays view-only.

**Convert**
- Make it real (frame menu, ⌘⇧↵ in a draft).
- Make this (agent).
- Edit as wireframe (app frame menu).

---

## 7. Tickets (feature-sized; fill the existing DR ids, don't duplicate)

Only DR-9 (#1085) is on the board. Each below should be created with `board.py create` and named by its DR id. Lanes follow `docs/ownership.md`:
- editor owns `packages/editor/` and `packages/ui/src` TS
- engine owns `packages/protocol`, `core`, `cli`
- drafts owns explore and draft files
- kit is paused, so editor may edit `packages/kit/` under the kit's rules

**DR-1b: Atomic reparent and order in the scene** (engine, P1; blocks DR-3/DR-4)
- AC: a fractional-index `order` stored with `parent` as one field; children derived on read; migration from `scene.children` arrays.
- AC: a new `yscene.test.ts` case, where two docs move one layer to different parents concurrently, converges with the layer under exactly one parent. Same for concurrent reorders.
- AC: `applySceneOp` and `applyOp` still agree (the existing parity test). Perf test at 2,000 layers unchanged (`scene.perf.test.ts`).

**DR-3: Handles, snapping and smart guides for drawn layers** (editor, P1)
- AC: 8 resize handles plus rotate on any selection (multi-select uses the union box). ⇧ keeps aspect, ⌥ resizes from the centre. Arrow nudge 1/10.
- AC: `snapFrame` generalised to `snapBox` (pure, unit-tested) for move and resize. Snaps to sibling and parent edges, centres, padding, and equal spacing, with pink guides and distance labels. ⌘ held disables it. Threshold in screen px.
- AC: drag into or out of a frame reparents, with the drop target highlighted.
- AC: e2e in `editor-draw.spec.ts`. No long task over 50 ms while dragging 200 layers. Polish evidence video.

**DR-4: Layers tree and arrange commands** (editor, P1)
- AC: Layers panel shows the scene tree, with drag to reorder and reparent, rename, hide and lock, and selection synced both ways.
- AC: group and ungroup, align (6), distribute (2), z-order, duplicate (⌘D, ⌥-drag), copy and paste between frames. Each is one undo step.
- AC: Enter, ⇧Enter and Tab walk the tree. All commands are in ⌘K with shortcuts in tooltips.

**DR-5: Stack, Grid and Tidy (auto layout)** (editor + engine, P1)
- engine part: the schema additions in §5 (`position`, min/max, `justify`, padding per side, grid `cell`); host CSS for each; constraints applied when a free frame resizes; `inferDraftLayout` callable from the browser (pure module, no `node:` imports).
- editor part: ⇧A wrap and ⌥⇧A unwrap; reorder-in-stack drag with neighbours making room; spacing handles for gap and padding snapping token to token; Tidy on a free frame with unconvertible layers listed.
- AC: a free frame of 6 kit parts becomes a stack/grid whose rendered positions are within 2 px of the drawn ones, with every gap a token.
- This lands as two PRs (`--part`): engine first, editor second.

**DR-8: Inspector Draw section** (editor, P2; after DR-5)
- AC: position and size scrubbing; sizing hug/fill/fixed plus min/max; constraints widget (free parent) or position flow/absolute (stack parent); layout controls; fill, stroke, radius and shadow tokens with off-token marking; text styles.
- AC: for a `component` layer, props from the manifest (string, boolean, enum) and a variant picker. Edits are one op each.

**DR-6: Project components and the kit-to-repo swap** (engine for discovery and bundle, editor for host and Library; P1)
- AC: with a linked repo, the draft host renders the project's own components (bundled through the vite-plugin); the Library lists them with props.
- AC: kit parts map to repo components by manifest hint and name (pure, unit-tested), shown as a "→ Button" chip, and swap keeps box and text.
- AC: unmappable parts stay kit parts and are listed. Never guess silently.

**DR-6k: Wireframe kit v2** (kit lane, or editor while kit is paused; P2)
- AC: props schemas for all 11 parts in `WIREFRAME_COMPONENTS`, plus Select, Radio, Toggle, Modal, List, Breadcrumb, Pagination, Icon placeholder and Chart placeholder.
- AC: two skins on `data-inspa-fidelity`: sketch (hand-drawn stroke, Balsamiq/Excalidraw feel) and clean grey. Tokens only, light and dark key for key, `kit-css --check` passes.

**DR-9: Make it real from the scene** (engine, #1085, P2; after DR-5 and DR-6)
- Extend the existing ticket.
- AC: `blankDraftSource` accepts an explicit layout tree. stack/grid/sizing/constraints emit flex/grid code in the project's styling (Tailwind, CSS Modules or CSS) with 0 off-token values.
- AC: notes, pencil and canvas-only layers never appear in the output. The result is an explore draft beside the drawing.
- AC: Ledgerly "New invoice" ships.

**DR-10 (new): Edit as wireframe (code to scene)** (editor + engine, P2; after DR-6 and DR-9)
- AC: on an app frame, "Edit as wireframe" captures the live DOM (via overlay) into a scene frame:
  - flex/grid become stack/grid
  - known components become `component` layers with props
  - text becomes `text` and images become `image`
  - each layer gets `source`
- AC: it shows at Lo-fi next to the app frame. Edits there plus Make it real rewrite the source file in place when `source` still matches the file's hash. Otherwise it falls back to a new explore draft and says why.
- AC: round-trip test: capture then Make it real with no edits produces no diff on a fixture screen.

---

## 8. Risks and open questions
- **R1:** the concurrent move/reorder divergence described above. Unverified, cheap to test first.
- **R2:** canvas performance. Hundreds of DOM layers inside a zoomed world layer. Use the existing LOD (`lod.ts`) and snapshot tiles at far zoom, and keep guides and handles outside React (polish: rAF transforms).
- **R3:** `inferDraftLayout` and `blankDraftSource` sit in `@inspa/core` next to `node:fs` code. Tidy in the browser needs the pure parts exported without Node (engine seam `core/src/index.ts`).
- **R4:** the docs are gone from main. The founder should confirm E16's DR list and the persistence location (`canvas.json` vs `workspace.json`) before DR-1b lands.
- **R5:** tldraw licence. If anyone proposes it later: production use needs a key, and pricing isn't published [8][9].

## Sources
1. Figma, How Figma's multiplayer technology works: https://www.figma.com/blog/how-figmas-multiplayer-technology-works/
2. Figma Help, Guide to auto layout: https://help.figma.com/hc/en-us/articles/360040451373-Guide-to-auto-layout
3. Figma Help, Apply constraints: https://help.figma.com/hc/en-us/articles/360039957734-Apply-constraints-to-define-how-layers-resize
4. Figma Help, Explore component properties: https://help.figma.com/hc/en-us/articles/5579474826519-Explore-component-properties
5. Figma Make: https://figma.com/blog/introducing-figma-make/ and https://developers.figma.com/docs/code/intro-to-figma-make/
6. tldraw docs, Shapes: https://tldraw.dev/docs/shapes
7. tldraw, Make Real, the story so far: https://tldraw.dev/blog/make-real-the-story-so-far
8. tldraw licence: https://tldraw.dev/community/license and https://tldraw.dev/legal/tldraw-license
9. tldraw pricing and SDK 4.0: https://tldraw.dev/pricing and https://tldraw.dev/blog/tldraw-sdk-4-0
10. Excalidraw (MIT): https://github.com/excalidraw/excalidraw
11. Penpot, Flexible layouts: https://help.penpot.app/user-guide/designing/flexible-layouts/
12. Penpot repo (MPL-2.0): https://github.com/penpot/penpot
13. Framer Academy, Stacks and relative positioning: https://www.framer.com/academy/lessons/framer-fundamentals-stacks-and-relative-positioning
14. Onlook (Apache-2.0): https://github.com/onlook-dev/onlook
15. Balsamiq Wireframes: https://balsamiq.com/wireframes/
16. Moveable (MIT): https://github.com/daybrush/moveable
