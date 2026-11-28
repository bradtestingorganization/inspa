/** Overlay protocol: page audit, design check marks and stress test. */

import { z } from "zod";
import { VersionSchema } from "./version.js";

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
export const AuditPropertySchema = z.enum(AUDIT_PROPERTIES);
export type AuditProperty = z.infer<typeof AuditPropertySchema>;

/** One stamped element (or several identical ones from the same source location) for the page audit (#351). */
export const AuditElementSchema = z.object({
  /** `data-inspa-src` (`file:line:col`). */
  src: z.string(),
  usage: z.string().optional(),
  component: z.string(),
  tag: z.string(),
  /** How many rendered elements on the page had exactly these facts. */
  count: z.number(),
  /**
   * Computed values. Inherited ones (`color`, `font-size`) only where they differ
   * from the parent's; equal non-zero horizontal margins are reported as `auto`.
   */
  values: z.partialRecord(AuditPropertySchema, z.string()),
  /** For elements with text of their own: the text colour and what is behind it (`A11yFacts` subset). */
  contrast: z
    .object({ color: z.string(), backgrounds: z.array(z.string()), backgroundImage: z.boolean().optional(), fontSize: z.string(), fontWeight: z.string() })
    .optional(),
});
export type AuditElement = z.infer<typeof AuditElementSchema>;

/**
 * UI → app (#351): `on: true` asks for `inspa:audit` now and again after every
 * DOM change (hot reload, route change), debounced; `on: false` stops.
 */
export const GetAuditMessageSchema = z.object({
  type: z.literal("inspa:get-audit"),
  version: VersionSchema,
  on: z.boolean(),
});
export type GetAuditMessage = z.infer<typeof GetAuditMessageSchema>;

/** App → UI (#351): the page audit facts, sent to the origin that asked. */
export const AuditMessageSchema = z.object({
  type: z.literal("inspa:audit"),
  version: VersionSchema,
  /** `location.href` of the app. */
  url: z.string(),
  elements: z.array(AuditElementSchema),
  /** True when the page had more stamped elements than the overlay reads. */
  truncated: z.boolean().optional(),
});
export type AuditMessage = z.infer<typeof AuditMessageSchema>;

/** One off-system value the design check marks on the page (#1376). The UI decides what is off system; the overlay only draws. */
export const CheckMarkSchema = z.object({
  /** Stable id (`<kind>|<src>|<prop>`), echoed in `inspa:check-hover` and `inspa:check-apply`. */
  id: z.string(),
  /** `data-inspa-src` of the element(s). */
  src: z.string(),
  /** A computed longhand and the value it has where the finding is: only elements that have it are outlined. */
  prop: AuditPropertySchema,
  from: z.string(),
  /** The tag's text: `13px → space-3`. */
  label: z.string(),
  /** What hovering the tag previews and clicking it asks for: `padding: var(--space-3)`. Absent: nothing to suggest. */
  fix: z.object({ prop: z.string(), value: z.string() }).optional(),
});
export type CheckMark = z.infer<typeof CheckMarkSchema>;

/**
 * UI → app (#1376): draw these marks. Every element that has a mark's value gets an outline in the
 * warn colour, and the first of them the mark's tag. `null` (or `[]`) removes them all and
 * restores any fix being previewed. Sent again whenever the findings change.
 */
export const CheckMarksMessageSchema = z.object({
  type: z.literal("inspa:check-marks"),
  version: VersionSchema,
  marks: z.array(CheckMarkSchema).nullable(),
});
export type CheckMarksMessage = z.infer<typeof CheckMarksMessageSchema>;

/**
 * Both ways (#1376). App → UI: the pointer is on a mark's tag (`id`) or left it (`null`); the
 * overlay previews the mark's fix on the page meanwhile. UI → app: preview this mark's fix (a row
 * in the UI is hovered), or restore the page (`null`).
 */
export const CheckHoverMessageSchema = z.object({
  type: z.literal("inspa:check-hover"),
  version: VersionSchema,
  id: z.string().nullable(),
});
export type CheckHoverMessage = z.infer<typeof CheckHoverMessageSchema>;

/** App → UI (#1376): a mark's tag was clicked: apply its fix. */
export const CheckApplyMessageSchema = z.object({
  type: z.literal("inspa:check-apply"),
  version: VersionSchema,
  id: z.string(),
});
export type CheckApplyMessage = z.infer<typeof CheckApplyMessageSchema>;

/**
 * Stress test (#428): preview-only toggles that stress the live page.
 * `long-text` pseudo-localises visible text (about +40%), `rtl` sets `dir="rtl"`
 * on `<html>`, `text-200` doubles the root font size, `empty-text` empties
 * visible text, `long-words` adds one unbroken 40-character token per text node.
 * Nothing is written to source; turning a mode off restores the page exactly.
 */
export const STRESS_MODES = ["long-text", "rtl", "text-200", "empty-text", "long-words"] as const;
export const StressModeSchema = z.enum(STRESS_MODES);
export type StressMode = z.infer<typeof StressModeSchema>;

/** Why an element is listed: clipped by its own overflow, overflowing its box, spilling past its parent, overlapping a sibling. */
export const StressReasonSchema = z.enum(["clipped", "overflow", "spill", "overlap"]);
export type StressReason = z.infer<typeof StressReasonSchema>;

/** One broken element under stress. */
export const StressBrokenSchema = z.object({
  /** Id for `inspa:stress-select` (valid until the next `inspa:stress-result`). */
  id: z.number(),
  src: z.string(),
  usage: z.string().optional(),
  component: z.string(),
  tag: z.string(),
  reason: StressReasonSchema,
  /** One line for the list: `text overflows by 38px`, `overlaps <Button>`. */
  detail: z.string(),
});
export type StressBroken = z.infer<typeof StressBrokenSchema>;

/** UI → app (#428): the stress modes to apply now (empty = all off, page restored). */
export const StressMessageSchema = z.object({
  type: z.literal("inspa:stress"),
  version: VersionSchema,
  modes: z.array(StressModeSchema),
});
export type StressMessage = z.infer<typeof StressMessageSchema>;

/** UI → app (#428): select a listed broken element (its `StressBroken.id`). */
export const StressSelectMessageSchema = z.object({
  type: z.literal("inspa:stress-select"),
  version: VersionSchema,
  id: z.number(),
});
export type StressSelectMessage = z.infer<typeof StressSelectMessageSchema>;

/** App → UI (#428): the active modes and what breaks under them; sent after each apply / re-render. */
export const StressResultMessageSchema = z.object({
  type: z.literal("inspa:stress-result"),
  version: VersionSchema,
  modes: z.array(StressModeSchema),
  broken: z.array(StressBrokenSchema),
  /** More than `MAX_STRESS_BROKEN` were found. */
  truncated: z.boolean().optional(),
});
export type StressResultMessage = z.infer<typeof StressResultMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export const AuditToUiMessageSchema = z.discriminatedUnion("type", [
  AuditMessageSchema,
  StressResultMessageSchema,
  CheckHoverMessageSchema,
  CheckApplyMessageSchema,
]);
export type AuditToUiMessage = z.infer<typeof AuditToUiMessageSchema>;
export const AuditToOverlayMessageSchema = z.discriminatedUnion("type", [
  GetAuditMessageSchema,
  StressMessageSchema,
  StressSelectMessageSchema,
  CheckMarksMessageSchema,
  CheckHoverMessageSchema,
]);
export type AuditToOverlayMessage = z.infer<typeof AuditToOverlayMessageSchema>;
