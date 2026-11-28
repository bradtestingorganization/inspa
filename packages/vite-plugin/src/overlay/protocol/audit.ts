/**
 * Inspa overlay protocol: page audit and stress test. Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/audit.ts) and their types
 * are re-exported here. This file keeps what the overlay runs: the constants and the helpers.
 */

import type * as Protocol from "@inspa/protocol";
import type { StressMode } from "@inspa/protocol";

export type {
  AuditElement,
  AuditMessage,
  AuditProperty,
  AuditToOverlayMessage,
  AuditToUiMessage,
  CheckApplyMessage,
  CheckHoverMessage,
  CheckMark,
  CheckMarksMessage,
  GetAuditMessage,
  StressBroken,
  StressMessage,
  StressMode,
  StressReason,
  StressResultMessage,
  StressSelectMessage,
} from "@inspa/protocol";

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
] as const satisfies typeof Protocol.AUDIT_PROPERTIES;

/**
 * Design check on the live screen (#1376): the properties a check mark's fix may set while it is
 * previewed. The audited longhands plus the shorthands the audit merges equal sides into.
 */
export const CHECK_FIX_PROPERTIES: readonly string[] = [...AUDIT_PROPERTIES, "padding", "margin", "gap", "border-radius"];

/** At most this many marks are drawn (and this many outlines). */
export const MAX_CHECK_MARKS = 300;

/**
 * Stress test (#428): preview-only toggles that stress the live page (./stress.ts).
 * `long-text` pseudo-localises visible text (about +40%), `rtl` sets `dir="rtl"`
 * on `<html>`, `text-200` doubles the root font size, `empty-text` empties
 * visible text, `long-words` adds one unbroken 40-character token per text node.
 * Nothing is written to source; turning a mode off restores the page exactly.
 */
export const STRESS_MODES = ["long-text", "rtl", "text-200", "empty-text", "long-words"] as const satisfies typeof Protocol.STRESS_MODES;

/** The modes that change the page's text (inline text editing and Apply pause while one is on). */
export const STRESS_TEXT_MODES: readonly StressMode[] = ["long-text", "empty-text", "long-words"];

/** At most this many broken elements are reported. */
export const MAX_STRESS_BROKEN = 200;

/** The stress modes in `value` (an `inspa:stress` message's `modes`), deduplicated, in `STRESS_MODES` order. */
export function parseStressModes(value: unknown): StressMode[] {
  if (!Array.isArray(value)) return [];
  return STRESS_MODES.filter((m) => value.includes(m));
}
