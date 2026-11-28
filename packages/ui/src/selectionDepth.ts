/**
 * What the selection shows at each depth (#15; master doc › Simple and Pro, "What each depth shows", Selection):
 * Simple shows an outline and a plain name, Pro the component, file and line, and its props and slots.
 *
 * The props and slots half lives here, in editor code, until `DepthFlags` (modes/, drafts-owned) has a flag of its
 * own for it; then `useSelectionProps` becomes `useDepthFlags().props` and this file goes.
 */
import { useDepth, type Depth } from "./modes/index.js";

/** Whether `depth` shows a selected instance's props and slots (Instance props, Slots, the element bar's prop picks). */
export function selectionProps(depth: Depth): boolean {
  return depth === "pro";
}

/** `selectionProps` at the current depth; re-renders when the person switches. */
export function useSelectionProps(): boolean {
  return selectionProps(useDepth());
}
