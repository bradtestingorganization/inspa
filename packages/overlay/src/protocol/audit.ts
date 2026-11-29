/**
 * Inspa overlay protocol: page audit and stress test. Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/audit.ts) and their types
 * are re-exported here, and the constants the schemas are built from come from the zod-free
 * `@inspa/protocol/overlay/constants` (#51). This file keeps what the overlay runs: its own constants and the helpers.
 */

import { AUDIT_PROPERTIES, STRESS_MODES } from "@inspa/protocol/overlay/constants";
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

export { AUDIT_PROPERTIES, STRESS_MODES };

/**
 * Design check on the live screen (#1376): the properties a check mark's fix may set while it is
 * previewed. The audited longhands plus the shorthands the audit merges equal sides into.
 */
export const CHECK_FIX_PROPERTIES: readonly string[] = [...AUDIT_PROPERTIES, "padding", "margin", "gap", "border-radius"];

/** At most this many marks are drawn (and this many outlines). */
export const MAX_CHECK_MARKS = 300;

/** The modes that change the page's text (inline text editing and Apply pause while one is on). */
export const STRESS_TEXT_MODES: readonly StressMode[] = ["long-text", "empty-text", "long-words"];

/** At most this many broken elements are reported. */
export const MAX_STRESS_BROKEN = 200;

/** The stress modes in `value` (an `inspa:stress` message's `modes`), deduplicated, in `STRESS_MODES` order. */
export function parseStressModes(value: unknown): StressMode[] {
  if (!Array.isArray(value)) return [];
  return STRESS_MODES.filter((m) => value.includes(m));
}
