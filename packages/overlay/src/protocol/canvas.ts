/**
 * Inspa overlay protocol: canvas tools: measure, grid, notes, insert, eyedropper, present, file drop. Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/canvas.ts) and their types
 * are re-exported here. This file keeps what the overlay runs: the constants and the helpers.
 */

export type {
  CanvasToOverlayMessage,
  CanvasToUiMessage,
  ColorSample,
  EyedropperMessage,
  EyedropperSampleMessage,
  FileDragMessage,
  FileDropMessage,
  GridMessage,
  InsertBeginMessage,
  InsertCancelMessage,
  InsertDropMessage,
  InsertDropTarget,
  InsertWhere,
  LockMarkersMessage,
  MeasureLine,
  MeasureMessage,
  NoteMarker,
  NoteMarkersMessage,
  PresentMessage,
  ProposedMarker,
  ProposedMarkersMessage,
} from "@inspa/protocol";

/** The app URL query parameter that starts the overlay in Present mode (#331). */
export const PRESENT_QUERY = "__inspa_present";

/** The keys a presenting frame forwards to the UI (#331). */
export function presentForwardsKey(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; target?: unknown }): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  if (e.key === "Escape") return true;
  const t = e.target as { tagName?: string; isContentEditable?: boolean } | null | undefined;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return false;
  return e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "n" || e.key === "N";
}
