# @inspa/vite-plugin

## 0.2.0

### Minor Changes

- cb63e70: The frame header's design check chip now counts the off-system values on the screen and shows them where they are: while its popover is open each one is outlined on the page with a tag (`13px → space-3`); pointing at a tag previews the token, clicking writes it, **Fix all N** writes every near token as one change, and **Mark as intentional** records an exception. An exception is an inline comment (`// inspa-ignore-next-line [kinds]`, `/* inspa-ignore-line */`) that the editor, the check on each change, the handoff check and `inspa check` all honour; `inspa check` reports how many values were marked (`summary.intentional`).
- 3ff5db3: First public preview (0.2.0; the 0.1.x versions of `inspa` were used in 2017 and can never be reused). Run `npx inspa` next to a React + Vite dev server to open the Inspa UI: click any element on the running page and ask an agent to change it, compare variants side by side on the canvas, check guardrails and design-system context, and hand the result off as a pull request. `@inspa/vite-plugin` stamps JSX with source locations and injects the in-page overlay, `@inspa/core` holds the agent adapters, context, variants, handoff and guardrails, and `@inspa/ui` ships the prebuilt browser UI.
- df44d39: Overlay: `inspa:anchors` re-attaches numbered pins to saved Inspa Cloud review threads (source location, then component, then text) and answers `inspa:anchors-result` with which threads it found and which are missing (#941).

### Patch Changes

- cb63e70: Canvas home: the first time in a project (no `.inspa/workspace.json`), the canvas is laid out from the app's routes: one screen per page (at most 24, the rest offered as "Add N more"), in sections named from the first path segment, with a bar that says what was laid out and an Undo. Pages are then asked for their links (`inspa:get-links`, a new overlay message): links in a page's content become arrows between screens, and a real URL found for a route with parameters becomes a screen; routes still without one are listed as "needs an example". **Tidy** in the canvas tools puts sections in route order without overlaps and removes empty ones (Shift also lines up the screens inside). A saved canvas is never laid out again on its own. `GET /api/workspace` says `fresh: true` until a layout is saved.
