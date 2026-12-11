/** Shared constants of the overlay client (./client.ts). */

/** Selected (#63): the inspa `--sel`. The selection and hover boxes take it from the canvas kit (./kit-css.ts). */
export const ACCENT = "#2F5BFF";
/** A component's name on the hover tag (Ink `--ip-component`): purple, as in the Inspa UI's layers and bar. */
export const COMPONENT_ACCENT = "#6D28D9";
/** Margin knobs and the reorder drop line use a second colour so they read apart from padding. */
export const MARGIN_ACCENT = "#E8590C";
/** Redlines (#280): measured distances and token hover. The inspa `--measure` (#63, the canvas kit). */
export const REDLINE = "#E0367A";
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
 * selected; pointing at it says why. Not on Next's App Router in development, where the server's
 * stack is mapped through the dev server's module map (#1372, ./runtime-source/react19/reader.ts).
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
/** The selection chip's label (#76): a span in the chip, so the name can crossfade while the chip's colour stays. */
export const CHIP_LABEL = "chiplabel";
/** How long the chip's label crossfades when one selection follows another (docs/polish.md: 80 ms, linear). */
export const CHIP_FADE_MS = 80;
/**
 * OV-8 (master doc › E06, POL-Motion's "Drag to reorder"): neighbours make room in 180 ms with --ease-out. The same
 * numbers as @inspa/kit/reorder's REORDER_MS and the kit's --ease-out (the overlay carries no kit import).
 */
export const REORDER_MS = 180;
export const REORDER_EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
/**
 * Overlay motion (#744, #76), per docs/polish.md. The values are literals that mirror the UI's motion tokens; this
 * sheet lives in the user's app, which has no access to them. Nothing moves under `prefers-reduced-motion: reduce`.
 *
 * Hover never animates: the hover tag appears in the same frame as the pointer (it used to fade in 140 ms).
 * The chip's label crossfades in 80 ms, linear, when one selection follows another: the script marks the new label
 * `data-fade` (it fades in from its starting style) and the old one `data-out` (absolute over the new, fading out,
 * then removed). Under reduced motion the old one is hidden at once.
 *
 * The selection's own motion is the canvas kit's (#63, ./kit-css.ts, docs/polish.md's Select row): only while one
 * selection follows another (`data-glide`) do the box and its chip travel, by transform, 140 ms ease-out, together;
 * the handles fade in 80 ms; the size snaps; from nothing selected the box appears at once. No rule here may target
 * the selection box or chip: one that did (it glided 180 ms, in size too) won over the kit's and left the chip behind.
 */
export const MOTION_CSS = `[${OVERLAY_ATTRIBUTE}="${CHIP_LABEL}"][data-out] { position: absolute; inset: 0; padding: inherit; display: inherit; align-items: inherit; overflow: hidden; opacity: 0; }
@media (prefers-reduced-motion: no-preference) {
[${OVERLAY_ATTRIBUTE}="${CHIP_LABEL}"] { transition: opacity ${CHIP_FADE_MS}ms linear; }
@starting-style { [${OVERLAY_ATTRIBUTE}="${CHIP_LABEL}"][data-fade] { opacity: 0; } }
}`;
/** The selection chip's height (the kit's `.k-selchip`, #63). */
export const SELCHIP_HEIGHT = 20;
/**
 * How far above the selection box the chip's top sits (#63, the master doc's DS-Canvas and C04: a 20 px chip, 4 px
 * clear of the box). The editor's element bar must keep at least this clear above the selection.
 */
export const SELCHIP_ABOVE = 24;
/** Marks the selected element while Selection colours (#515) previews a swap inside it. */
export const COLOUR_SCOPE_ATTRIBUTE = "data-inspa-colour-scope";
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
