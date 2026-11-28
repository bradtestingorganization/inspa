/** Shared constants of the overlay client (./client.ts). */

/** Selected (#63): the inspa `--sel`. The selection and hover boxes take it from the canvas kit (./kit-css.ts). */
export const ACCENT = "#2F5BFF";
/** A component's name on the hover tag (Ink `--ip-component`): purple, as in the Inspa UI's layers and bar. */
export const COMPONENT_ACCENT = "#6D28D9";
/** Margin knobs and the reorder drop line use a second colour so they read apart from padding. */
export const MARGIN_ACCENT = "#E8590C";
/** Redlines (#280): measured distances and token hover. The inspa `--measure` (#63, the canvas kit). */
export const REDLINE = "#E2366F";
/** Layout grid / baseline overlay (#280). */
export const GRID_COLOR = "rgba(229, 36, 107, 0.08)";
export const BASELINE_COLOR = "rgba(43, 89, 255, 0.18)";
/** Outline of an element an option changed (#272), and of one in a file outside the selected component. */
export const EDIT_ACCENT = "#7C3AED";
export const EDIT_OUTSIDE_ACCENT = "#B7791F";
/** Quiet period after DOM changes before re-finding the edited elements (#272). */
export const EDITS_SETTLE_MS = 120;
export const SRC_ATTRIBUTE = "data-inspa-src";
export const COMPONENT_ATTRIBUTE = "data-inspa-component";
export const USAGE_ATTRIBUTE = "data-inspa-usage";
/**
 * On the root element of a component instance that has no source of its own (#1611): the name of
 * the component. Its `data-inspa-src` is then the USAGE: where that component is used in the
 * project's own files (`<Button ...>` in src/App.tsx), not where the element is written (a sibling
 * package, `node_modules`, `createElement` ...). Written by the overlay, never by the build plugin.
 */
export const USAGE_OF_ATTRIBUTE = "data-inspa-usage-of";
/**
 * On an element the runtime lookup knows a location for but must not give (#1422): the element was
 * made before its file last changed. `src`: the element itself, which has no stamps and cannot be
 * selected; `usage`: only its call site, so it is selectable without its instance props.
 */
export const STALE_ATTRIBUTE = "data-inspa-stale";
/**
 * On an element the runtime lookup can never give a location for, and why (#1530): `server`, an
 * element a React Server Component made, which no client-side lookup sees (#1433). It cannot be
 * selected; pointing at it says why.
 */
export const NO_SOURCE_ATTRIBUTE = "data-inspa-nosource";
/** Quiet period after DOM changes before re-sending the layers tree (#235). */
export const TREE_SETTLE_MS = 120;
/** Quiet period after DOM changes before re-sending the page audit (#351). */
export const AUDIT_SETTLE_MS = 200;
/** How long the overlay waits for an `inspa:inspect`ed element to render (#188). */
export const INSPECT_WAIT_MS = 3000;
/** Marks the overlay's own nodes so they are never picked. */
export const OVERLAY_ATTRIBUTE = "data-inspa-overlay";
/**
 * Overlay motion (#744): the selection outline glides to its new element and the hover / selection
 * labels fade in. The values mirror the UI's motion tokens (packages/ui/src/tokens.css: --dur-instant,
 * --dur-fast, --ease-standard); this sheet lives in the user's app, which has no access to them.
 * Only transform and opacity move (the boxes are placed with `transform`, see place()); a box's size
 * snaps, since animating width/height would re-lay out every frame, except for the 220ms after one selection
 * follows another (Ink v8: `data-glide`), when the outline glides to its new element in size too. Nothing moves under
 * `prefers-reduced-motion: reduce`. A short duration keeps the outline glued to its element on scroll.
 */
export const MOTION_CSS = `@media (prefers-reduced-motion: no-preference) {
[${OVERLAY_ATTRIBUTE}="select"] { transition: transform 80ms cubic-bezier(0.2, 0, 0, 1), opacity 140ms cubic-bezier(0.2, 0, 0, 1); }
[${OVERLAY_ATTRIBUTE}="select"][data-glide] { transition: transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1), width 180ms cubic-bezier(0.2, 0.8, 0.2, 1), height 180ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 140ms cubic-bezier(0.2, 0, 0, 1); }
[${OVERLAY_ATTRIBUTE}="label"] { transition: opacity 140ms cubic-bezier(0.2, 0, 0, 1); }
@starting-style { [${OVERLAY_ATTRIBUTE}="select"], [${OVERLAY_ATTRIBUTE}="label"] { opacity: 0; } }
}`;
/** Marks the selected element while Selection colours (#515) previews a swap inside it. */
export const COLOUR_SCOPE_ATTRIBUTE = "data-inspa-colour-scope";
/** Colour of the designer-note markers (#299). */
export const NOTE_ACCENT = "#D97706";
/** Locked from the agent (Ink v8): the warn amber of the dashed outline and its tag. */
export const LOCK_ACCENT = "#9A5B00";
/** Quiet period after DOM changes before re-placing note markers and re-sending the page's srcs (#299). */
export const NOTES_SETTLE_MS = 150;
/** At most this many note markers are drawn. */
export const MAX_NOTE_MARKERS = 200;
/**
 * Colour of the saved-thread pins (#941): Note orange, the inspa `--note` (#63). The pins are the kit's `.k-pin`, which
 * reads the token; blue means selected only.
 */
export const THREAD_ACCENT = "#C2410C";
/** Colour of the Focus order badges (#281). */
export const FOCUS_ACCENT = "#7A3FF2";
/** Tokens "Where used" outlines (#356). */
export const TOKEN_ACCENT = "#D6336C";
/**
 * The design check's outlines and tags (#1376): the warn colour. One fixed amber that reads on light and
 * dark pages (the UI's --ip-warn is themed; this sheet lives in the user's app). Never the accent, never the spark.
 */
export const CHECK_WARN = "#B45309";
/** At most this many Focus order badges are drawn. */
export const MAX_FOCUS_BADGES = 300;

/** Max length of `PinAnchor.text`. */
export const PIN_TEXT_MAX = 120;

/** Attribute that marks elements with a live style-inspector preview (#189). */
export const PREVIEW_ATTRIBUTE = "data-inspa-preview";

/** How far (in lines) a stamped call site may move and still count as the same element. */
export const MOVED_LINE_WINDOW = 40;
/** sessionStorage key for the selection, so it survives a full reload of the frame. */
export const SELECTION_STORAGE_KEY = "inspa:selection";
