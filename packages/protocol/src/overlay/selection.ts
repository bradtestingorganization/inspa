/** Overlay protocol: hover, selection, pins and highlighting. */

import { z } from "zod";
import { InspaElementInfoSchema, InspaRectSchema, InspaSourceSchema } from "./core.js";
import { VersionSchema } from "./version.js";

/** Hovered element changed while select mode is on (`null` when leaving all stamped elements). */
export const HoverMessageSchema = z.object({
  type: z.literal("inspa:hover"),
  version: VersionSchema,
  element: InspaElementInfoSchema.nullable(),
});
export type HoverMessage = z.infer<typeof HoverMessageSchema>;

/** One element of a multi-selection (#257). */
export const SelectedElementSchema = InspaElementInfoSchema.extend({
  nodeId: z.string().optional(),
});
export type SelectedElement = z.infer<typeof SelectedElementSchema>;

/** The designer clicked an element. Flat fields so the UI can read `msg.src` directly. */
export const SelectMessageSchema = InspaElementInfoSchema.extend({
  type: z.literal("inspa:select"),
  version: VersionSchema,
  /**
   * Set when the overlay re-found the selection after a hot reload or page
   * reload instead of the designer clicking: `kept` (same element and line),
   * `moved` (same element, its stamped line changed). Absent for a click.
   */
  restored: z.enum(["kept", "moved"]).optional(),
  /** The element's `LayerNode.id` in `inspa:tree` (#235). */
  nodeId: z.string().optional(),
  /**
   * Multi-select (#257): every selected element, oldest first, when more than one
   * is selected (shift-click). The flat fields are the primary (the last one
   * added), which is also the last entry here. Absent for a single selection, so
   * a parent that doesn't know it simply sees a single select of the primary.
   */
  multi: z.array(SelectedElementSchema).optional(),
  /**
   * Select matching (#445): set on the `inspa:select` that answers an
   * `inspa:select-matching`. `total` is how many elements matched on this page
   * (the selection holds at most `MAX_SELECTION` of them; 1 = no other match).
   */
  matching: z.object({ scope: z.enum(["line", "component"]), total: z.number() }).optional(),
});
export type SelectMessage = z.infer<typeof SelectMessageSchema>;

/**
 * UI → app (#445): select every element on this page matching the primary selection:
 * `line` (default) = the same source location and call site, e.g. every row of a `.map`;
 * `component` = every instance of the component from any call site. Answered with the usual
 * `inspa:select` (a multi-selection) carrying `matching`. Ignored with nothing selected.
 */
export const SelectMatchingMessageSchema = z.object({
  type: z.literal("inspa:select-matching"),
  version: VersionSchema,
  scope: z.enum(["line", "component"]).optional(),
});
export type SelectMatchingMessage = z.infer<typeof SelectMatchingMessageSchema>;

/**
 * The selected element is gone after a hot reload or page reload (the agent
 * removed it, or it could not be matched any more). The overlay has cleared
 * its selection; the UI should ask the designer to click again.
 */
export const SelectionLostMessageSchema = z.object({
  type: z.literal("inspa:selection-lost"),
  version: VersionSchema,
  /** What was selected before. */
  previous: z.object({ src: z.string(), component: z.string(), label: z.string(), usage: z.string().optional() }),
});
export type SelectionLostMessage = z.infer<typeof SelectionLostMessageSchema>;

/** Selection cleared (Esc, or `inspa:clear`, or mode turned off). */
export const DeselectMessageSchema = z.object({
  type: z.literal("inspa:deselect"),
  version: VersionSchema,
});
export type DeselectMessage = z.infer<typeof DeselectMessageSchema>;

/** Where a reviewer's pin sits: enough to find the element again on a later build. */
export const PinAnchorSchema = z.object({
  /** `data-inspa-src` of the nearest stamped element: `file:line:col`. */
  src: z.string(),
  /** Parsed `src`, or null if it was malformed. */
  source: InspaSourceSchema.nullable(),
  component: z.string(),
  usage: z.string().optional(),
  tag: z.string(),
  /** Short CSS path to the element, e.g. `main > table > tbody > tr:nth-of-type(2) > td:nth-of-type(1)`. */
  path: z.string(),
  /** The element's text, whitespace collapsed, at most 120 characters. */
  text: z.string(),
  /** Click position inside the element's box, as fractions 0..1 of its width and height. */
  offset: z.object({ x: z.number(), y: z.number() }),
});
export type PinAnchor = z.infer<typeof PinAnchorSchema>;

/** App → UI, in `comment` mode: the reviewer clicked to drop a pin. */
export const PinMessageSchema = z.object({
  type: z.literal("inspa:pin"),
  version: VersionSchema,
  /** `location.href` of the app when the pin was made. */
  url: z.string(),
  anchor: PinAnchorSchema,
  /** Element box in the app's viewport, for drawing the pin right away. */
  rect: InspaRectSchema,
});
export type PinMessage = z.infer<typeof PinMessageSchema>;

/** UI → app: clear the current selection. */
export const ClearMessageSchema = z.object({
  type: z.literal("inspa:clear"),
  version: VersionSchema,
});
export type ClearMessage = z.infer<typeof ClearMessageSchema>;

/**
 * UI → app (#187): outline the element the designer selected in the main app,
 * inside a variant (a different dev server, where it can't be "selected").
 * `src: null` removes the outline. Not a selection: nothing is posted back.
 */
export const HighlightMessageSchema = z.object({
  type: z.literal("inspa:highlight"),
  version: VersionSchema,
  src: z.string().nullable(),
  usage: z.string().optional(),
  /** Used to re-find the element when the agent moved it to another line. */
  component: z.string().optional(),
  tag: z.string().optional(),
});
export type HighlightMessage = z.infer<typeof HighlightMessageSchema>;

/**
 * UI → app (#63, the master doc's DS-Canvas "Agent working"): the spark comet on the element the agent is working on,
 * and the agent chip under it; `src: null` clears both. `agent` is the name on the chip (e.g. "Claude Code"); without
 * it the chip says "Agent".
 */
export const GlintMessageSchema = z.object({
  type: z.literal("inspa:glint"),
  version: VersionSchema,
  src: z.string().nullable(),
  agent: z.string().optional(),
});
export type GlintMessage = z.infer<typeof GlintMessageSchema>;

/**
 * UI → app (#210): select the element stamped at `src`, a call site
 * (`data-inspa-usage`, e.g. from the Components tab) or a source location
 * (`data-inspa-src`); `file:line` without a column matches any column. The
 * element is scrolled into view and the usual `inspa:select` follows. When no
 * element on the page matches, the overlay answers `inspa:select-missing`.
 */
export const SelectSrcMessageSchema = z.object({
  type: z.literal("inspa:select-src"),
  version: VersionSchema,
  src: z.string(),
  /**
   * Find instances (#338): select EVERY element on the page rendered from any of
   * these call sites (`data-inspa-usage`), as one multi-selection (at most
   * `MAX_SELECTION`). `src` is what `inspa:select-missing` names when none is here.
   */
  srcs: z.array(z.string()).optional(),
  /** Leave the page where it is: the location is only asked for its proof (ui source-rev.ts), not shown to anyone. */
  stay: z.boolean().optional(),
});
export type SelectSrcMessage = z.infer<typeof SelectSrcMessageSchema>;

/**
 * UI → app (Ink v8, one canvas): which element is at this point of the page (viewport CSS px)? The canvas asks it of
 * an overview frame when the designer clicks into it, then focuses that screen with the element selected. Nothing is
 * selected here; the answer is `inspa:hit`.
 */
export const HitTestMessageSchema = z.object({
  type: z.literal("inspa:hit-test"),
  version: VersionSchema,
  x: z.number(),
  y: z.number(),
  /** Echoed back, so the asker can match the answer. */
  id: z.string(),
});
export type HitTestMessage = z.infer<typeof HitTestMessageSchema>;

/** App → UI (Ink v8): the stamped element at an `inspa:hit-test` point (its `data-inspa-src`), or null. */
export const HitMessageSchema = z.object({
  type: z.literal("inspa:hit"),
  version: VersionSchema,
  id: z.string(),
  src: z.string().nullable(),
  /** `<Component>` or the tag, for the composer's chip while the focus opens. */
  label: z.string().nullable(),
});
export type HitMessage = z.infer<typeof HitMessageSchema>;

/** App → UI (#210): nothing on the current page matches an `inspa:select-src`. */
export const SelectMissingMessageSchema = z.object({
  type: z.literal("inspa:select-missing"),
  version: VersionSchema,
  src: z.string(),
});
export type SelectMissingMessage = z.infer<typeof SelectMissingMessageSchema>;

/** One selected element's locations as the page can prove them now (see `InspaElementInfo`). */
export const SelectionProofItemSchema = z.object({
  src: z.string(),
  usage: z.string().optional(),
  rev: z.record(z.string(), z.string()).optional(),
  tokens: z.record(z.string(), z.string()).optional(),
});
export type SelectionProofItem = z.infer<typeof SelectionProofItemSchema>;

/**
 * App → UI (#1586): the selected elements' locations as the page can prove them now, posted when
 * that changes without a new `inspa:select` (a hot update the page applied: the text its stamps
 * are true of, and with it the tokens, moved on). The UI shares it with the server
 * (`PUT /api/selection`), which re-binds the selection to the text the page now shows.
 */
export const SelectionProofMessageSchema = z.object({
  type: z.literal("inspa:selection-proof"),
  version: VersionSchema,
  /** The primary. */
  element: SelectionProofItemSchema,
  /** The other elements of a multi-selection, oldest first. */
  extras: z.array(SelectionProofItemSchema),
});
export type SelectionProofMessage = z.infer<typeof SelectionProofMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export const SelectionToUiMessageSchema = z.discriminatedUnion("type", [
  HoverMessageSchema,
  SelectMessageSchema,
  DeselectMessageSchema,
  SelectionLostMessageSchema,
  PinMessageSchema,
  SelectMissingMessageSchema,
  SelectionProofMessageSchema,
  HitMessageSchema,
]);
export type SelectionToUiMessage = z.infer<typeof SelectionToUiMessageSchema>;
export const SelectionToOverlayMessageSchema = z.discriminatedUnion("type", [
  ClearMessageSchema,
  HighlightMessageSchema,
  SelectSrcMessageSchema,
  SelectMatchingMessageSchema,
  HitTestMessageSchema,
  GlintMessageSchema,
]);
export type SelectionToOverlayMessage = z.infer<typeof SelectionToOverlayMessageSchema>;
