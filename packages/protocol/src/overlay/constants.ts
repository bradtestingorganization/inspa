/**
 * The overlay protocol's constants, with no imports (#51): `@inspa/protocol/overlay/constants`.
 *
 * The schemas in this folder are built from these, and `@inspa/overlay` imports them from here at run time instead
 * of keeping copies. The overlay runs in the user's app frame, so this module must stay import-free: importing it
 * must never pull zod (or anything else) into the overlay's bundle. `constants.test.ts` holds that.
 */

/** The overlay protocol's version. Every message carries it; see `./index.ts` for the rules. */
export const PROTOCOL_VERSION = 1 as const;

/**
 * The query parameter that names a frame's state (#243, #440): `?__inspa_state=no-invoices` on a frame's URL makes the
 * proxy answer that page's API calls from that state's fixtures, and a pinned state's recipe records it as its `state`
 * (master doc › E04 Frames › FR-10: "records the route, the fixture and the clicks and keys").
 */
export const FRAME_STATE_PARAM = "__inspa_state";

/**
 * App → UI (#1372): the `type` of the message the Vite plugin's client module sends when Vite applied a hot update
 * in the app frame (`HotUpdateMessageSchema` in `./core.ts`).
 */
export const HOT_UPDATE_MESSAGE = "inspa:hot-update";

/** How a click in the app is interpreted. */
export const OVERLAY_MODES = ["edit", "design", "comment", "off"] as const;

/**
 * Page audit (#351): the computed properties the overlay reports for every
 * stamped element. Colours, spacing longhands, font size and corner radii.
 */
export const AUDIT_PROPERTIES = [
  "color",
  "background-color",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "row-gap",
  "column-gap",
  "font-size",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
] as const;

/**
 * Stress test (#428): preview-only toggles that stress the live page.
 * `long-text` pseudo-localises visible text (about +40%), `rtl` sets `dir="rtl"`
 * on `<html>`, `text-200` doubles the root font size, `empty-text` empties
 * visible text, `long-words` adds one unbroken 40-character token per text node.
 * Nothing is written to source; turning a mode off restores the page exactly.
 */
export const STRESS_MODES = ["long-text", "rtl", "text-200", "empty-text", "long-words"] as const;

/** Forced request states (#307): the modes the overlay can hold the page's requests in (`RequestHoldModeSchema` in `./requests.ts`). */
export const REQUEST_HOLD_MODES = ["loading", "error", "network", "not-found", "no-access"] as const;

/** Interaction states the overlay can force on the selection (#265). */
export const INTERACTION_STATES = ["hover", "focus-visible", "active", "disabled"] as const;

/**
 * ARIA/form states (#368): `:checked` / `[aria-checked="true"]`, `:invalid` /
 * `[aria-invalid="true"]`, `[aria-expanded="true"]`, `[aria-selected="true"]`.
 * Forced like the interaction states (overlay-side rule copies, never the app's
 * own attributes), and only offered for an element that can take the state and
 * whose styles (its own rules, or rules where it is the ancestor) use it: the
 * overlay lists them in `inspa:computed-style`'s `states`.
 */
export const ARIA_STATES = ["checked", "invalid", "expanded", "selected"] as const;

/** Every state the overlay can force on the selection (#265, #368). */
export const FORCED_STATES = [...INTERACTION_STATES, ...ARIA_STATES] as const;

/** CSS properties (kebab-case) the style inspector reads and may preview (#189). */
export const INSPECTED_PROPERTIES = [
  "width",
  "height",
  "padding",
  "margin",
  "gap",
  "display",
  "flex-direction",
  "align-items",
  "justify-content",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "letter-spacing",
  "text-align",
  "color",
  "background-color",
  "border",
  "border-radius",
  "box-shadow",
  "opacity",
  "overflow",
  "text-transform",
  "border-width",
  "border-style",
  "border-color",
  "border-top-width",
  "border-top-style",
  "border-top-color",
  "filter",
  "backdrop-filter",
  // Hug / Fill / Fixed sizing (#422): what Fill writes in a flex parent.
  "flex",
  "flex-grow",
  "min-width",
  "min-height",
  "align-self",
  // Grid (#429): the container's template and gaps, and a grid child's span.
  "grid-template-columns",
  "grid-template-rows",
  "column-gap",
  "row-gap",
  "grid-column",
  "grid-row",
  "max-width",
  "max-height",
  "aspect-ratio",
  "flex-wrap",
  "position",
  "top",
  "right",
  "bottom",
  "left",
  "z-index",
  "background-image",
  "object-fit",
  "object-position",
  "font-style",
  "text-decoration",
  "rotate",
] as const;

/**
 * Tokens tab "Where used" (#356): CSS properties the overlay may compare against a
 * token's resolved value. The UI picks the ones that fit the token's kind.
 */
export const TOKEN_USAGE_PROPERTIES = [
  "color",
  "background-color",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "outline-color",
  "fill",
  "stroke",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "row-gap",
  "column-gap",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
  "font-size",
  "font-family",
  "font-weight",
  "line-height",
  "letter-spacing",
  "box-shadow",
] as const;
