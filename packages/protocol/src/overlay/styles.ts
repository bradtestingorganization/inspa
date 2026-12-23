/** Overlay protocol: style inspection, previews and reordering. */

import { z } from "zod";
import { A11yFactsSchema } from "./a11y.js";
import { InspaStylesSchema } from "./core.js";
import { INSPECTED_PROPERTIES } from "./constants.js";
import { AriaStateSchema, ForcedStateSchema, StateRuleSchema } from "./states.js";
import { VersionSchema } from "./version.js";

/** One of `INSPECTED_PROPERTIES`, the CSS properties the style inspector reads and may preview (#189). */
export const InspectedPropertySchema = z.enum(INSPECTED_PROPERTIES);
export type InspectedProperty = z.infer<typeof InspectedPropertySchema>;

/** App → UI (#189): computed values of `INSPECTED_PROPERTIES` for the selected element. */
export const ComputedStyleMessageSchema = z.object({
  type: z.literal("inspa:computed-style"),
  version: VersionSchema,
  src: z.string(),
  /** The element's call site (`data-inspa-usage`), if stamped: tells instances of one component apart (#257). */
  usage: z.string().optional(),
  style: z.record(z.string(), z.string()),
  /** The state forced on the element when these values were read (#265); absent for the resting state. */
  state: ForcedStateSchema.optional(),
  /** The stylesheet rules that style the forced `state` on this element, in cascade order (#265). */
  rules: z.array(StateRuleSchema).optional(),
  /**
   * State-scoped edits (#453), with `state`: the element's own resting class rule a new state
   * rule goes beside (`.btn--secondary` in `src/components/Button.css`), or null when no
   * stylesheet class rule styles it (inline styles only: its state can't be scoped).
   */
  base: StateRuleSchema.nullable().optional(),
  /** The selected element only (#368): the ARIA/form states it can take and its styles use. */
  states: z.array(AriaStateSchema).optional(),
});
export type ComputedStyleMessage = z.infer<typeof ComputedStyleMessageSchema>;

/** One CSS change from a design-mode drag (#190) or the style inspector (#189). */
export const StyleChangeSchema = z.object({
  /** CSS property, kebab-case: `padding-left`, `padding` (all sides), `width`. */
  prop: z.string(),
  /** CSS value: `var(--space-4)`, `0`, `180px`. */
  value: z.string(),
  /** The spacing token the value snapped to, e.g. `--space-4`. */
  token: z.string().optional(),
  /** True when the value is not on the design system's scale (Shift-drag). */
  offSystem: z.boolean().optional(),
  /** Only in this interaction state (#265): the `:hover` rule, not the resting style. */
  state: ForcedStateSchema.optional(),
});
export type StyleChange = z.infer<typeof StyleChangeSchema>;

/** Who a design-mode message is about: the element's stamp. */
export const DesignTargetSchema = z.object({
  /** `data-inspa-src` of the element. */
  src: z.string(),
  /** `data-inspa-usage` (call site of a composite), if any. */
  usage: z.string().optional(),
  component: z.string(),
  tag: z.string(),
});
export type DesignTarget = z.infer<typeof DesignTargetSchema>;

/**
 * App → UI, design mode: a drag ended and the overlay is previewing these
 * changes on the element. Later changes to the same `prop` replace earlier ones.
 * UI → app (#189), same shape: preview the style inspector's pending changes
 * for this element (replacing its previous inspector preview; `[]` drops it).
 */
export const StylePreviewMessageSchema = DesignTargetSchema.extend({
  type: z.literal("inspa:style-preview"),
  version: VersionSchema,
  changes: z.array(StyleChangeSchema),
});
export type StylePreviewMessage = z.infer<typeof StylePreviewMessageSchema>;

/**
 * App → UI, design mode: the element was dragged to a new place among its
 * siblings. `beforeSrc` (or `afterSrc` when dropped last) is the call site
 * (`usage` if it has one, else `src`) of the sibling it now sits next to.
 */
export const ReorderPreviewMessageSchema = DesignTargetSchema.extend({
  type: z.literal("inspa:reorder-preview"),
  version: VersionSchema,
  beforeSrc: z.string().optional(),
  afterSrc: z.string().optional(),
  /** Component name of that sibling. */
  siblingComponent: z.string(),
  /**
   * #1754: the selection tokens of the element's and the sibling's places, by location, as the page
   * could prove them when the move was made (see `InspaElementInfo.tokens`). The UI sends them in
   * place of the plain locations.
   */
  tokens: z.record(z.string(), z.string()).optional(),
  /**
   * #340: how the move was asked for: a drop (`drag`, previewed with CSS `order`) or
   * ⌘/Ctrl+Alt+↑/↓ (`key`, previewed the same way when the parent is flex/grid).
   */
  via: z.enum(["drag", "key"]).optional(),
  /**
   * #340: the element and that sibling come from the same source line (a list rendered
   * with `.map`): nothing was previewed, and moving one item means reordering the data.
   */
  list: z.boolean().optional(),
});
export type ReorderPreviewMessage = z.infer<typeof ReorderPreviewMessageSchema>;

/**
 * UI → app (#340): the move landed in the source (or was refused): drop the CSS `order`
 * the overlay set to preview it. Other design previews stay.
 */
export const ClearOrderMessageSchema = z.object({
  type: z.literal("inspa:clear-order"),
  version: VersionSchema,
});
export type ClearOrderMessage = z.infer<typeof ClearOrderMessageSchema>;

/**
 * UI → app (#340): move the selection one place up (`-1`) or down (`1`) among its siblings
 * (⌘/Ctrl+Alt+↑/↓ pressed while the UI has focus). The overlay answers with
 * `inspa:reorder-preview` (`via: "key"`), as when the key is pressed in the app.
 */
export const MoveSelectionMessageSchema = z.object({
  type: z.literal("inspa:move-selection"),
  version: VersionSchema,
  dir: z.literal([-1, 1]),
});
export type MoveSelectionMessage = z.infer<typeof MoveSelectionMessageSchema>;

/**
 * One element as the editor's box tree names it (OV-8): the `nth` (0-based) of the frame's visible stamped elements
 * whose `data-inspa-src` is `src`, in document order, as `inspa:boxes` lists them. `usage`, when given, must match too.
 */
export const BoxRefSchema = z.object({
  src: z.string(),
  usage: z.string().optional(),
  nth: z.number().int().min(0),
});
export type BoxRef = z.infer<typeof BoxRefSchema>;

/**
 * UI → app (OV-8, master doc › E06 Overlay: "neighbours make room in 180 ms"): the editor's reorder drag would drop
 * this element next to `target` (`where` it lands). The overlay slides the element and its siblings into that order,
 * transform only (the CSS `translate` property), 180 ms --ease-out, retargeted from where each is drawn; under reduced
 * motion they jump. Sent on every drop-index change. No `target`: put them back (Esc, a drop where it was, a failed
 * write), animated. No `target` and `landed`: the move was written, so hold the preview until the page re-renders
 * (at most ~2 s), then drop it at once, so nothing jumps back first. `inspa:discard-preview` drops it too.
 */
export const ReorderRoomMessageSchema = BoxRefSchema.extend({
  type: z.literal("inspa:reorder-room"),
  version: VersionSchema,
  target: BoxRefSchema.extend({ where: z.enum(["before", "after"]) }).optional(),
  landed: z.boolean().optional(),
});
export type ReorderRoomMessage = z.infer<typeof ReorderRoomMessageSchema>;

/** UI → app: drop every design-mode preview (inline styles, CSS order) the overlay applied. */
export const DiscardPreviewMessageSchema = z.object({
  type: z.literal("inspa:discard-preview"),
  version: VersionSchema,
});
export type DiscardPreviewMessage = z.infer<typeof DiscardPreviewMessageSchema>;

/**
 * UI → app (#188): report the computed styles of the element stamped `src`
 * (+ `usage`). When the exact stamp is gone (the edit moved lines), the same
 * component + tag nearest that line in the same file is used. The overlay
 * waits up to ~3 s for the app to render it.
 */
export const InspectMessageSchema = z.object({
  type: z.literal("inspa:inspect"),
  version: VersionSchema,
  /** Echoed back in the answer. */
  requestId: z.string(),
  src: z.string(),
  usage: z.string().optional(),
  component: z.string().optional(),
  tag: z.string().optional(),
  /** Which of the visible elements written at `src` (the rows of a list), counted as `BoxRefSchema` does; the first without it. */
  nth: z.number().int().min(0).optional(),
});
export type InspectMessage = z.infer<typeof InspectMessageSchema>;

/** App → UI: the answer to `inspa:inspect`, sent only to the origin that asked. */
export const StylesMessageSchema = z.object({
  type: z.literal("inspa:styles"),
  version: VersionSchema,
  requestId: z.string(),
  /** False when no matching element was found. */
  found: z.boolean(),
  /** `data-inspa-src` of the element found. */
  src: z.string().optional(),
  styles: InspaStylesSchema.optional(),
  /** Accessibility facts of the element found (#281), so the board can flag a contrast regression. */
  a11y: A11yFactsSchema.optional(),
  /**
   * #1800 (master doc › V3-07: the scope chip shows "only when they matter"): whether the rules that style
   * the element differ across sizes (a width `@media` rule or a Tailwind size variant) and themes (a
   * theme-scoped or `prefers-color-scheme` rule, or a `dark:` class). A token that swaps per theme is not a
   * difference. Absent when the page's stylesheets couldn't be read.
   */
  scoped: z.object({ size: z.boolean(), theme: z.boolean() }).optional(),
});
export type StylesMessage = z.infer<typeof StylesMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export const StylesToUiMessageSchema = z.discriminatedUnion("type", [
  StylesMessageSchema,
  StylePreviewMessageSchema,
  ReorderPreviewMessageSchema,
  ComputedStyleMessageSchema,
]);
export type StylesToUiMessage = z.infer<typeof StylesToUiMessageSchema>;
export const StylesToOverlayMessageSchema = z.discriminatedUnion("type", [
  InspectMessageSchema,
  DiscardPreviewMessageSchema,
  ClearOrderMessageSchema,
  MoveSelectionMessageSchema,
  StylePreviewMessageSchema,
  ReorderRoomMessageSchema,
]);
export type StylesToOverlayMessage = z.infer<typeof StylesToOverlayMessageSchema>;
