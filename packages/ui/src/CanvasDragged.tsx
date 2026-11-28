import { type ReactNode, useMemo } from "react";
import { type Bounds, dropTargets, moveItems, moveSection, resizeSection, type WorkspaceDoc } from "./canvasModel.js";
import { type CanvasDrag, useView } from "./stores/viewStore.js";

/** A section being resized by its handles, shown at this box (the Canvas grouping docs page). */
export interface SectionResize {
  id: string;
  box: Bounds;
}

/**
 * The layout as shown (the Canvas grouping docs page): a drag or resize applied through the same model function its drop
 * runs, so the sections' boxes and what they hold move in the same frame and the preview is what the drop does.
 */
export function shownLayout(doc: WorkspaceDoc, drag: CanvasDrag | null, resizing: SectionResize | null): WorkspaceDoc {
  if (resizing) return resizeSection(doc, resizing.id, resizing.box);
  if (!drag) return doc;
  if (drag.section) return moveSection(doc, drag.section, drag.dx, drag.dy);
  return moveItems(doc, { screens: drag.ids, scratch: drag.scratch ?? [] }, drag.dx, drag.dy);
}

const NONE: readonly string[] = [];

export interface Dragged {
  /** The layout as drawn: the drag's (or the resize's) offset applied. */
  shown: WorkspaceDoc;
  /** The move in progress, or null. */
  drag: CanvasDrag | null;
  /** The sections the drag would drop its screens or notes into: lit up while dragging. */
  dropOn: readonly string[];
}

/**
 * Renders `children` with the layout as a drag shows it (#15). It alone reads the view store's `drag`, so a move
 * renders only what it builds (the screens, sections, Scratch and the selected screen's Focus button), never the
 * whole canvas with its bars, panels and hooks, as the marquee and the section draft already do.
 */
export function CanvasDragged({ doc, resizing, children }: { doc: WorkspaceDoc; resizing: SectionResize | null; children: (d: Dragged) => ReactNode }) {
  const drag = useView((s) => s.drag);
  const shown = useMemo(() => shownLayout(doc, drag, resizing), [doc, drag, resizing]);
  const dropOn = useMemo(() => (drag && !drag.section ? dropTargets(shown, { screens: drag.ids, scratch: drag.scratch ?? [] }) : NONE), [shown, drag]);
  return <>{children({ shown, drag, dropOn })}</>;
}
