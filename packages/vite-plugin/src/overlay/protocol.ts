/**
 * The postMessage protocol between the overlay client (inside the user's app,
 * usually in an iframe) and the Inspa UI (the parent window).
 *
 * This file and the feature files under `./protocol/` (re-exported here, #960)
 * are the single source of truth for the message shapes. It has no
 * runtime dependencies, so the UI can import it from
 * `@inspa/vite-plugin/protocol`.
 *
 * Every message carries `version` (currently 1). A receiver must ignore
 * messages whose `type` does not start with `inspa:` or whose `version` it
 * does not know. New optional fields may be added without a version bump;
 * removing or changing a field requires bumping `PROTOCOL_VERSION`.
 *
 * The messages of each direction are listed where they are defined: every
 * `./protocol/<feature>.ts` ends with its `<Feature>ToUiMessage` (app → UI) and
 * `<Feature>ToOverlayMessage` (UI → app) unions, and `OverlayToUiMessage` /
 * `UiToOverlayMessage` below are built from those.
 *
 * Source stamps (#1420, ./features/runtime-source.ts): `inspa:ready` carries `source`
 * (`plugin`, `runtime` or `none`) and `react` (the major version) when the page is already
 * rendered at install; otherwise, and when it changes, the overlay posts `inspa:source`,
 * with a `detail` sentence when it is `none`.
 *
 * Design check on the live screen (#1376, ./check.ts): the UI sends the off-system
 * values it found (`inspa:check-marks`, from the page audit's facts and the
 * project's tokens); the overlay outlines each one's elements in the warn colour
 * and tags the first with `13px → space-3`. Pointing at a tag previews the fix
 * on the page with the Inspector's preview sheet and posts `inspa:check-hover`;
 * leaving restores it. Clicking a tag posts `inspa:check-apply`; the UI writes
 * the fix. `marks: null` removes everything.
 *
 * Draw on the page (#734, ./protocol/draw.ts): the UI draws marks over the frame
 * itself; on send it asks `inspa:get-boxes` (with a `requestId`) and the
 * overlay answers `inspa:boxes` to that origin with every visible stamped
 * element's viewport rect (`MarkBox`) plus the scroll position. The UI
 * hit-tests its marks against those boxes, so the agent gets the source
 * location under each mark.
 *
 * Presence (#739, ./presence.ts): `inspa:watch-pointer` (`on`) makes the
 * overlay post `inspa:pointer` (page coordinates plus an element anchor, or
 * `cursor: null` when the pointer leaves) to the asking origin, at most once
 * per frame. `inspa:peer-cursors` draws other people's named cursors, each
 * placed at its anchor element when this page has it.
 *
 * Eyedropper (#382): `inspa:eyedropper` (`on`) puts the overlay in pick mode
 * (./eyedropper.ts): hovering outlines the stamped element under the pointer
 * and posts `inspa:eyedropper-sample` (`event: "hover"`) with its computed
 * text, background and border colours; a click posts `event: "pick"` and ends
 * pick mode; Esc posts `event: "cancel"` and ends it. Pick mode never selects,
 * never changes the selection, and the app sees none of the clicks.
 *
 * Designer notes (#299): `inspa:note-markers` lists the session's notes
 * pinned on this page (id, marker number, the element's `data-inspa-src`).
 * The overlay draws a numbered marker at the top-left corner of each note's
 * element (`file:line` without a column matches any column) and keeps it
 * there through scroll, resize and hot reloads; `notes: []` removes them.
 * From then on it posts `inspa:page-srcs` (every distinct
 * `data-inspa-src` on the page) to the asking origin, right away and
 * whenever that set changes, so the UI can mark notes whose element is gone
 * as detached. An empty page (still rendering) is not reported.
 *
 * Locks (Ink v8): `inspa:lock-markers` lists the elements locked from the agent
 * (`file:line` matches any column); the overlay draws a dashed outline and a
 * "Locked" tag on each, through scroll, resize and hot reloads; `locks: []`
 * removes them.
 *
 * Component proposals (./features/proposed.ts): `inspa:proposed-markers` lists the elements
 * proposals were made from (by `data-inspa-src` or `data-inspa-usage`); the overlay draws a
 * dashed component-colour outline tagged "proposed <Name>" on each; `proposals: []` removes them.
 *
 * Accessibility (#281): right after each `inspa:computed-style` for the
 * primary selection the overlay posts `inspa:a11y` with the element's
 * accessibility facts (`A11yFacts`: colours behind it, text size, accessible
 * name, role, focusability). The contrast math is done by the UI
 * (`@inspa/core/contrast`). `inspa:get-a11y` asks for them again (the UI
 * does after an edit, to catch a contrast regression once hot reload lands);
 * `inspa:styles` answers carry them too, so the variant board can compare.
 * `inspa:focus-order` (`on`) numbers the page's keyboard-focusable elements
 * in tab order, as badges on the overlay layer.
 *
 * Measure and redlines (#280): with an element selected, holding Alt (Option)
 * while hovering another element draws redlines between the two boxes on the
 * canvas (or from the selection to the edges of a parent it sits in), each
 * labelled in px with the spacing token it equals, or "off-scale (nearest:
 * token)". Hovering an element's padding or child gap while Alt is held labels
 * that padding/gap with its token. The overlay posts `inspa:measure` with
 * what it shows (`null` when it stops), so the UI or a test can read it. The
 * UI turns the layout grid / baseline overlay on and off with `inspa:grid`;
 * the overlay reads the column count, gutter, margin and baseline step from
 * the app's custom properties (see `GRID_TOKENS` in ./measure.ts) and falls
 * back to `DEFAULT_GRID`. Each frame has its own overlay, so in Breakpoints
 * mode measuring in one frame never draws in another.
 *
 * Pages (#264): the overlay posts `inspa:route` (the app's `location.href`)
 * whenever the app's URL changes without a reload (history.pushState /
 * replaceState, back/forward, hash changes); a full load says `inspa:ready`
 * as before. The UI navigates the app with `inspa:route-go`: `path` pushes
 * a same-origin path and fires `popstate`, which client routers (react-router,
 * hand-rolled ones) listen to, so the app re-renders without a reload;
 * `to: "back" | "forward"` walks the app's own history. The UI keeps its own
 * stack of routes and only asks for back/forward when it has one to go to, so
 * it never walks the frame out of the app.
 *
 * Data states (#291): an app declares its data states in the plugin options
 * (`inspa({ dataStates: { query: "state", values: ["empty", "error"] } })`).
 * The overlay reads them from `window.__INSPA__` and sends them on
 * `inspa:ready` as `dataStates`. The UI shows a state by reloading the frame
 * on the current route with `?<query>=<value>` (see `withDataState`); when the
 * app navigates and drops the parameter, the UI puts it back with
 * `inspa:route-go` + `replace: true` (history.replaceState + popstate).
 *
 * States (#265): the UI sends `inspa:force-state` with `hover`,
 * `focus-visible`, `active` or `disabled` (or `null` to clear). The overlay
 * forces that state on the selected element(s) without touching app source:
 * every stylesheet rule with the matching pseudo-class (`:hover`, `:focus` /
 * `:focus-visible`, `:active`, `:disabled`) is copied into an overlay
 * `<style>` with the pseudo-class rewritten to `[data-inspa-force~="…"]`,
 * and the selection gets that attribute (rebuilt when the app's styles hot
 * reload). It answers with `inspa:computed-style` carrying `state` and the
 * matching `rules` (original selector + root-relative file in dev), so the
 * inspector shows and edits that state's styles. Style changes may carry a
 * `state`: their preview applies only in that state (real or forced).
 * Rules where the element is an ancestor (`.card:hover .title` for `.card`)
 * are forced too, and listed with `inside: true` (#368). ARIA/form states
 * (#368: `checked`, `invalid`, `expanded`, `selected`) work the same way
 * (`:checked`, `[aria-expanded="true"]`… rewritten), offered per element via
 * `states` on the selection's `inspa:computed-style`.
 *
 * Themes (#289): after `inspa:hello` (and whenever the app's styles change)
 * the overlay posts `inspa:themes` to the hello origin: the theme
 * mechanisms it found (`prefers-color-scheme` media rules; a `data-theme` /
 * `data-color-mode` / `data-bs-theme` attribute or `.dark`/`.light` class on
 * `<html>`/`<body>`, with the values the stylesheets use), the themes to offer,
 * the forced one, and each custom property's value in it. The UI answers with
 * `inspa:force-theme` (a theme from that list, or `null` for the system
 * theme): the overlay sets the attribute/class and rewrites the media rules in
 * place (CSSOM only, never the file), then re-reports computed styles.
 *
 * Layers (#235): the UI sends `inspa:get-tree`; the overlay answers
 * `inspa:tree` (the page's stamped elements, nested as rendered, unstamped
 * wrappers collapsed) to the asking origin only, and re-sends it to that
 * origin after every DOM change (hot reload, an edit), debounced. Each node
 * has an `id` that stays the same while its DOM node lives. The UI selects a
 * node with `inspa:select-node` (answered with the usual `inspa:select`,
 * or a fresh `inspa:tree` when the node is gone) and outlines one with
 * `inspa:hover-node` (`id: null` removes it). `inspa:select` carries the
 * selected element's `nodeId`, so the tree can follow canvas clicks.
 *
 * Inline text editing (#236): double-clicking the selected element (edit or
 * design mode) posts `inspa:text-request` with its text. The UI asks the
 * server whether that text is a static string in the source; if so it answers
 * `inspa:text-begin` and the overlay makes the element editable in place.
 * `inspa:text-ask` (the element bar's Edit text) makes the same request as a double-click.
 * Enter or blur posts `inspa:text-commit` (new text plus the text before),
 * Escape (or no change) restores the text and posts `inspa:text-cancel`.
 * After a commit the element shows the typed text until hot reload brings the
 * real change; if the edit fails the UI sends `inspa:text-revert`. These
 * carry page text, so the overlay sends them only to the hello origin.
 *
 * Style inspector (#189): just before each `inspa:select` the overlay posts
 * `inspa:computed-style` with the element's computed values for
 * `INSPECTED_PROPERTIES` (with the padding/margin/radius shorthands and the
 * flex alignment the inspector edits; #188's `styles` are longhands for the
 * board). The UI sends `inspa:style-preview` the other way (same shape) with
 * the inspector's pending changes for one element: the overlay marks it with a
 * temporary `data-inspa-preview` attribute and an injected `!important`
 * rule, replacing that element's previous inspector preview (an empty
 * `changes` drops it). `inspa:discard-preview` drops these too. Both answer
 * with a fresh `inspa:computed-style`.
 * Styles (#188): `inspa:select` carries the element's computed `styles`
 * (`STYLE_PROPERTIES`). The variant board sends `inspa:inspect` to each
 * variant's preview to read the same element's styles there; the overlay
 * answers `inspa:styles` to the asking origin only, so the board can show
 * per-property before → after.
 *
 * Full-screen variants (#187): the UI asks the option it is leaving for its
 * place (`inspa:get-view` → `inspa:view` with the URL and scroll), opens
 * the next option at the same path, and once that one says `inspa:ready`
 * sends `inspa:goto` (scroll) and `inspa:highlight` (outline the element
 * the designer had selected, re-found by the hot-reload rules below without
 * the look check, since the agent may have changed it).
 *
 * Variant compare (#272): `inspa:mark-edits` lists the lines an option
 * changed (per file, from its diff). The overlay outlines every stamped
 * element whose source (`data-inspa-src`) or call site (`data-inspa-usage`)
 * is on one of those lines (else the nearest stamped element above the change,
 * for a multi-line opening tag), tags each with a numbered badge, and answers
 * `inspa:edits` (each element's key and computed `styles`) to the asking
 * origin, again whenever the set changes (the app rendered late, hot reload).
 * With `scroll: true` (#168, the variant board's tiles) the overlay also
 * scrolls the first outlined element into view, once per request.
 * `inspa:edit-details` gives the hover text of each badge (before → after per
 * property). `inspa:watch-view` makes the overlay post `inspa:view` to the
 * asking origin whenever the URL or scroll changes, so the UI can keep panes in
 * sync.
 *
 * Modes (#179): `edit` (the local designer loop: a click selects), `comment`
 * (a reviewer in Inspa Cloud: a click drops a pin, nothing is selected) and
 * `off` (the app behaves normally). `inspa:mode` with only `on` means
 * `edit`/`off`, so older parents keep working.
 *
 * Design mode (#190): like `edit` (a click selects), plus handles on the
 * selection: resize (edges, corners), padding and margin knobs, and dragging
 * the element itself among the children of a flex/grid parent. Drags snap to
 * the app's `--space-*` scale (Shift: no snapping, marked off-system; Alt:
 * all sides). The overlay previews the change with inline styles (CSS `order`
 * for a reorder) and, when the drag ends, posts `inspa:style-preview` or
 * `inspa:reorder-preview`. The parent collects them as pending changes; on
 * Apply or Discard it sends `inspa:discard-preview` so the overlay puts the
 * inline styles back (an applied change then arrives through hot reload).
 * An overlay that doesn't know `design` treats it as `edit` (it falls back to `on`).
 *
 * Reorder (#340): the drop line also shows where an element can go among
 * siblings that come from the same source line (a `.map` list: the label says
 * "reorder the data instead?", nothing is previewed, and the message carries
 * `list: true`). In select and design modes ⌘/Ctrl+Alt+↑/↓ moves the selection
 * one place among its siblings (`via: "key"`; the UI can ask for the same with
 * `inspa:move-selection`). The UI moves the JSX itself (`POST /api/move`) and
 * then sends `inspa:clear-order`, which drops only the `order` previews.
 *
 * Origins (#179): the overlay only acts on messages whose `source` is its own
 * `window.parent`. `inspa:pin` carries page content (a text snippet), so it
 * is only sent after the parent said `inspa:hello`, and only to the origin
 * that hello came from. The parent must check `event.origin` and
 * `event.source` before trusting anything (see SECURITY.md).
 *
 * Keeping the selection across hot reload (#128): the overlay remembers the
 * selected element's key (`src`, `usage`, component, tag, and its instance
 * index among elements with the same `src`/`usage`), also in the app's
 * `sessionStorage` so it survives a full reload of the frame. When the
 * selected node is replaced or removed (Vite HMR / React Fast Refresh) or the
 * page reloads, the overlay re-finds it:
 *   1. the same DOM node, if React kept it (its stamped line may have changed);
 *   2. an element with the exact same `src` + `usage` (the instance index picks
 *      among several);
 *   3. fallback for shifted lines: same component + tag whose call site
 *      (`usage`, else `src`) is in the same file, nearest line within
 *      `MOVED_LINE_WINDOW` lines.
 * Every match (including a node React kept) must also look the same: own
 * text, identifying attributes (id, role, scope, href, aria-label, …), and,
 * when it has no own text, its class or child tags. So when the agent removes
 * the element, a neighbour that slides onto its line is not picked; the
 * selection is reported lost. One exception: the same node, on the same line,
 * with nothing of its kind removed, is kept even if its text changed (the
 * agent edited the text in place).
 * When found it re-sends `inspa:select` with `restored: "kept" | "moved"`,
 * which the UI applies without resetting the edit result. When not found
 * within a short grace period (HMR can pass through in-between DOM states,
 * #1058), or after a full reload not found within a few seconds, or the page
 * path changed, it posts `inspa:selection-lost` and clears the selection.
 */

export * from "./protocol/core.js";
export * from "./protocol/selection.js";
export * from "./protocol/routes.js";
export * from "./protocol/requests.js";
export * from "./protocol/styles.js";
export * from "./protocol/states.js";
export * from "./protocol/themes.js";
export * from "./protocol/a11y.js";
export * from "./protocol/edits.js";
export * from "./protocol/layers.js";
export * from "./protocol/canvas.js";
export * from "./protocol/audit.js";
export * from "./protocol/tokens.js";
export * from "./protocol/anchors.js";
export * from "./protocol/presence.js";
export * from "./protocol/draw.js";

import { type A11yToOverlayMessage, type A11yToUiMessage } from "./protocol/a11y.js";
import { type AnchorsToOverlayMessage, type AnchorsToUiMessage } from "./protocol/anchors.js";
import { type AuditToOverlayMessage, type AuditToUiMessage } from "./protocol/audit.js";
import { type CanvasToOverlayMessage, type CanvasToUiMessage } from "./protocol/canvas.js";
import { OVERLAY_MODES, PROTOCOL_VERSION, type ModeMessage, type OverlayMode, type CoreToOverlayMessage, type CoreToUiMessage } from "./protocol/core.js";
import { type DrawToOverlayMessage, type DrawToUiMessage } from "./protocol/draw.js";
import { type EditsToOverlayMessage, type EditsToUiMessage } from "./protocol/edits.js";
import { type LayersToOverlayMessage, type LayersToUiMessage } from "./protocol/layers.js";
import { type PresenceToOverlayMessage, type PresenceToUiMessage } from "./protocol/presence.js";
import { type RequestsToOverlayMessage, type RequestsToUiMessage } from "./protocol/requests.js";
import { type RoutesToOverlayMessage, type RoutesToUiMessage } from "./protocol/routes.js";
import { type SelectionToOverlayMessage, type SelectionToUiMessage } from "./protocol/selection.js";
import { type StatesToOverlayMessage } from "./protocol/states.js";
import { type StylesToOverlayMessage, type StylesToUiMessage } from "./protocol/styles.js";
import { type ThemesToOverlayMessage, type ThemesToUiMessage } from "./protocol/themes.js";
import { type TokensToOverlayMessage, type TokensToUiMessage } from "./protocol/tokens.js";

/**
 * The two directions of the protocol, built from each feature file's own unions: a new message
 * is added to `<Feature>ToUiMessage` / `<Feature>ToOverlayMessage` in its `./protocol/<feature>.ts`,
 * not here. Only a new feature file needs a line in each list below.
 */
export type OverlayToUiMessage =
  | CoreToUiMessage
  | SelectionToUiMessage
  | RoutesToUiMessage
  | RequestsToUiMessage
  | StylesToUiMessage
  | ThemesToUiMessage
  | A11yToUiMessage
  | EditsToUiMessage
  | LayersToUiMessage
  | CanvasToUiMessage
  | AuditToUiMessage
  | TokensToUiMessage
  | AnchorsToUiMessage
  | PresenceToUiMessage
  | DrawToUiMessage;
export type UiToOverlayMessage =
  | CoreToOverlayMessage
  | SelectionToOverlayMessage
  | RoutesToOverlayMessage
  | RequestsToOverlayMessage
  | StylesToOverlayMessage
  | StatesToOverlayMessage
  | ThemesToOverlayMessage
  | A11yToOverlayMessage
  | EditsToOverlayMessage
  | LayersToOverlayMessage
  | CanvasToOverlayMessage
  | AuditToOverlayMessage
  | TokensToOverlayMessage
  | AnchorsToOverlayMessage
  | PresenceToOverlayMessage
  | DrawToOverlayMessage;
export type InspaMessage = OverlayToUiMessage | UiToOverlayMessage;

/** True if `data` looks like an Inspa message of a version this code understands. */
export function isInspaMessage(data: unknown): data is InspaMessage {
  if (!data || typeof data !== "object") return false;
  const d = data as { type?: unknown; version?: unknown };
  return typeof d.type === "string" && d.type.startsWith("inspa:") && d.version === PROTOCOL_VERSION;
}

/** The mode an `inspa:mode` message asks for (`mode` wins; else `on` → edit/off). */
export function modeOf(msg: Pick<ModeMessage, "on" | "mode">): OverlayMode {
  if (typeof msg.mode === "string" && (OVERLAY_MODES as readonly string[]).includes(msg.mode)) return msg.mode;
  return msg.on ? "edit" : "off";
}
