import type { ViewState } from "../view.js";

/** Versions of a page are on the canvas: they are looked at side by side, so none dims for the one that is picked. */
export const showsVersions = (frames: readonly { id: string }[]) => frames.some((f) => f.id.startsWith("option-"));

/** Pages are being picked (Move in hand, one or more picked): the headers have checkboxes and the rest of the canvas dims. */
export function picking(s: Pick<ViewState, "tool" | "draw" | "selection" | "focusedFrame" | "historyViewing">): boolean {
  return s.tool === "move" && s.draw === null && s.selection.length > 0 && s.focusedFrame === null && s.historyViewing === null;
}
