/** Overlay protocol: accessibility facts and focus order. */

import { z } from "zod";
import { VersionSchema } from "./version.js";

/**
 * What the overlay knows about an element's accessibility (#281). Raw facts only:
 * the contrast ratio and token names are computed by the UI.
 */
export const A11yFactsSchema = z.object({
  /** Computed `color`. */
  color: z.string(),
  /** Computed `background-color` of the element, then of each ancestor up to the first opaque one, innermost first. */
  backgrounds: z.array(z.string()),
  /** True when the element or an ancestor before the opaque one has a `background-image` (contrast is then approximate). */
  backgroundImage: z.boolean().optional(),
  /** Computed `font-size` / `font-weight`. */
  fontSize: z.string(),
  fontWeight: z.string(),
  /** Accessible name (simplified accname: aria-labelledby, aria-label, label, alt, text, title), whitespace collapsed. */
  name: z.string(),
  /** Where the name came from: `aria-labelledby`, `aria-label`, `label`, `alt`, `contents`, `title`, `placeholder`, or `none`. */
  nameFrom: z.string(),
  /** ARIA role, explicit or implied by the tag (`button`, `link`, `textbox`, `img`, …), or `generic`. */
  role: z.string(),
  /** True when the element is a control or image that needs a name and has none. */
  missingLabel: z.boolean(),
  /** Reachable with Tab (natively focusable or `tabindex >= 0`, not disabled, rendered). */
  focusable: z.boolean(),
  /** The element's `tabIndex`. */
  tabIndex: z.number(),
});
export type A11yFacts = z.infer<typeof A11yFactsSchema>;

/** App → UI (#281): accessibility facts for an element (the primary selection, or the one `inspa:get-a11y` named). */
export const A11yMessageSchema = z.object({
  type: z.literal("inspa:a11y"),
  version: VersionSchema,
  src: z.string(),
  usage: z.string().optional(),
  facts: A11yFactsSchema,
});
export type A11yMessage = z.infer<typeof A11yMessageSchema>;

/** UI → app (#281): send `inspa:a11y` for the selected element again (after an edit, once hot reload has landed). */
export const GetA11yMessageSchema = z.object({
  type: z.literal("inspa:get-a11y"),
  version: VersionSchema,
});
export type GetA11yMessage = z.infer<typeof GetA11yMessageSchema>;

/** UI → app (#281): show (`on: true`) or hide the tab-order numbers on the page's focusable elements. */
export const FocusOrderMessageSchema = z.object({
  type: z.literal("inspa:focus-order"),
  version: VersionSchema,
  on: z.boolean(),
});
export type FocusOrderMessage = z.infer<typeof FocusOrderMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export const A11yToUiMessageSchema = A11yMessageSchema;
export type A11yToUiMessage = z.infer<typeof A11yToUiMessageSchema>;
export const A11yToOverlayMessageSchema = z.discriminatedUnion("type", [GetA11yMessageSchema, FocusOrderMessageSchema]);
export type A11yToOverlayMessage = z.infer<typeof A11yToOverlayMessageSchema>;
