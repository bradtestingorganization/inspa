/** Inspa overlay protocol: page audit and stress test. Re-exported by `../protocol.ts`; see its header for the rules. */

import { PROTOCOL_VERSION } from "./core.js";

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
export type AuditProperty = (typeof AUDIT_PROPERTIES)[number];

/** One stamped element (or several identical ones from the same source location) for the page audit (#351). */
export interface AuditElement {
  /** `data-inspa-src` (`file:line:col`). */
  src: string;
  usage?: string;
  component: string;
  tag: string;
  /** How many rendered elements on the page had exactly these facts. */
  count: number;
  /**
   * Computed values. Inherited ones (`color`, `font-size`) only where they differ
   * from the parent's; equal non-zero horizontal margins are reported as `auto`.
   */
  values: Partial<Record<AuditProperty, string>>;
  /** For elements with text of their own: the text colour and what is behind it (`A11yFacts` subset). */
  contrast?: { color: string; backgrounds: string[]; backgroundImage?: boolean; fontSize: string; fontWeight: string };
}

/**
 * UI → app (#351): `on: true` asks for `inspa:audit` now and again after every
 * DOM change (hot reload, route change), debounced; `on: false` stops.
 */
export interface GetAuditMessage {
  type: "inspa:get-audit";
  version: typeof PROTOCOL_VERSION;
  on: boolean;
}

/** App → UI (#351): the page audit facts, sent to the origin that asked. */
export interface AuditMessage {
  type: "inspa:audit";
  version: typeof PROTOCOL_VERSION;
  /** `location.href` of the app. */
  url: string;
  elements: AuditElement[];
  /** True when the page had more stamped elements than the overlay reads. */
  truncated?: boolean;
}

/**
 * Design check on the live screen (#1376): the properties a check mark's fix may set while it is
 * previewed. The audited longhands plus the shorthands the audit merges equal sides into.
 */
export const CHECK_FIX_PROPERTIES: readonly string[] = [...AUDIT_PROPERTIES, "padding", "margin", "gap", "border-radius"];
/** At most this many marks are drawn (and this many outlines). */
export const MAX_CHECK_MARKS = 300;

/** One off-system value the design check marks on the page (#1376). The UI decides what is off system; the overlay only draws. */
export interface CheckMark {
  /** Stable id (`<kind>|<src>|<prop>`), echoed in `inspa:check-hover` and `inspa:check-apply`. */
  id: string;
  /** `data-inspa-src` of the element(s). */
  src: string;
  /** A computed longhand and the value it has where the finding is: only elements that have it are outlined. */
  prop: AuditProperty;
  from: string;
  /** The tag's text: `13px → space-3`. */
  label: string;
  /** What hovering the tag previews and clicking it asks for: `padding: var(--space-3)`. Absent: nothing to suggest. */
  fix?: { prop: string; value: string };
}

/**
 * UI → app (#1376): draw these marks. Every element that has a mark's value gets an outline in the
 * warn colour, and the first of them the mark's tag. `null` (or `[]`) removes them all and
 * restores any fix being previewed. Sent again whenever the findings change.
 */
export interface CheckMarksMessage {
  type: "inspa:check-marks";
  version: typeof PROTOCOL_VERSION;
  marks: CheckMark[] | null;
}

/**
 * Both ways (#1376). App → UI: the pointer is on a mark's tag (`id`) or left it (`null`); the
 * overlay previews the mark's fix on the page meanwhile. UI → app: preview this mark's fix (a row
 * in the UI is hovered), or restore the page (`null`).
 */
export interface CheckHoverMessage {
  type: "inspa:check-hover";
  version: typeof PROTOCOL_VERSION;
  id: string | null;
}

/** App → UI (#1376): a mark's tag was clicked: apply its fix. */
export interface CheckApplyMessage {
  type: "inspa:check-apply";
  version: typeof PROTOCOL_VERSION;
  id: string;
}

/**
 * Stress test (#428): preview-only toggles that stress the live page (./stress.ts).
 * `long-text` pseudo-localises visible text (about +40%), `rtl` sets `dir="rtl"`
 * on `<html>`, `text-200` doubles the root font size, `empty-text` empties
 * visible text, `long-words` adds one unbroken 40-character token per text node.
 * Nothing is written to source; turning a mode off restores the page exactly.
 */
export const STRESS_MODES = ["long-text", "rtl", "text-200", "empty-text", "long-words"] as const;
export type StressMode = (typeof STRESS_MODES)[number];
/** The modes that change the page's text (inline text editing and Apply pause while one is on). */
export const STRESS_TEXT_MODES: readonly StressMode[] = ["long-text", "empty-text", "long-words"];
/** At most this many broken elements are reported. */
export const MAX_STRESS_BROKEN = 200;

/** Why an element is listed: clipped by its own overflow, overflowing its box, spilling past its parent, overlapping a sibling. */
export type StressReason = "clipped" | "overflow" | "spill" | "overlap";

/** One broken element under stress. */
export interface StressBroken {
  /** Id for `inspa:stress-select` (valid until the next `inspa:stress-result`). */
  id: number;
  src: string;
  usage?: string;
  component: string;
  tag: string;
  reason: StressReason;
  /** One line for the list: `text overflows by 38px`, `overlaps <Button>`. */
  detail: string;
}

/** UI → app (#428): the stress modes to apply now (empty = all off, page restored). */
export interface StressMessage {
  type: "inspa:stress";
  version: typeof PROTOCOL_VERSION;
  modes: StressMode[];
}

/** UI → app (#428): select a listed broken element (its `StressBroken.id`). */
export interface StressSelectMessage {
  type: "inspa:stress-select";
  version: typeof PROTOCOL_VERSION;
  id: number;
}

/** App → UI (#428): the active modes and what breaks under them; sent after each apply / re-render. */
export interface StressResultMessage {
  type: "inspa:stress-result";
  version: typeof PROTOCOL_VERSION;
  modes: StressMode[];
  broken: StressBroken[];
  /** More than `MAX_STRESS_BROKEN` were found. */
  truncated?: boolean;
}

/** The stress modes in `value` (an `inspa:stress` message's `modes`), deduplicated, in `STRESS_MODES` order. */
export function parseStressModes(value: unknown): StressMode[] {
  if (!Array.isArray(value)) return [];
  return STRESS_MODES.filter((m) => value.includes(m));
}

/** This file's messages by direction: ../protocol.ts builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export type AuditToUiMessage = AuditMessage | StressResultMessage | CheckHoverMessage | CheckApplyMessage;
export type AuditToOverlayMessage = GetAuditMessage | StressMessage | StressSelectMessage | CheckMarksMessage | CheckHoverMessage;
