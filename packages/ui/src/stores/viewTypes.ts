/**
 * The view store's own types and defaults (#15), with no imports, so the store stands alone: `@inspa/editor` (#312)
 * can build on it without the old shell's modules. Each one is still exported from where it used to live
 * (canvasModel, Workspace, LeftPanel, RightPanel, CanvasOutline), so callers keep their imports.
 */

/** A box in canvas px. */
export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}
