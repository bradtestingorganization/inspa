import type { ViewState } from "../view.js";

/** Pages are being picked (Move in hand, one or more picked): the headers have checkboxes and the rest of the canvas dims. */
export function picking(s: Pick<ViewState, "tool" | "draw" | "selection" | "focusedFrame" | "historyViewing">): boolean {
  return s.tool === "move" && s.draw === null && s.selection.length > 0 && s.focusedFrame === null && s.historyViewing === null;
}
