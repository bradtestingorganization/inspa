/**
 * SF-7 (master doc › E12 Surfaces): resetting a session is the confirm's own example ("reset to main"). It can't be
 * taken back with Undo, so it asks first, in the confirm dialog, and its button says the verb. Git words only with
 * "I ship code" on (Decisions, 29 Nov): without it the session starts over "from the original".
 */
import type { ConfirmOptions } from "../surfaces/Overlays.js";

export function resetAsk(shipCode: boolean): Omit<ConfirmOptions, "opener"> {
  return {
    title: shipCode ? "Reset this session to main?" : "Start this session over from the original?",
    body:
      "Every file this session changed goes back to how it was when the session started, including edits that were never recorded as a step. " +
      "A copy of what is discarded is kept in .inspa/recovered, and the steps stay in History. Drawings on the canvas are kept.",
    action: shipCode ? "Reset" : "Start over",
    danger: true,
  };
}
