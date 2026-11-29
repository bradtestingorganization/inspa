/**
 * The view store's own types and defaults (#15), with no imports, so the store stands alone: `@inspa/editor` (#312)
 * can build on it without the old shell's modules. Each one is still exported from where it used to live
 * (canvasModel, Workspace, LeftPanel, RightPanel, CanvasOutline), so callers keep their imports.
 */

/** The canvas camera. */
export interface Camera {
  /** Screen-space offset of the canvas origin, in CSS px. */
  x: number;
  y: number;
  /** Scale: 1 = screens at their real size. */
  zoom: number;
}

/** A box in canvas px. */
export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Default side-panel widths (#898); tokens.css --ip-panel-left / --ip-panel-right hold the same values. */
export const PANEL_LEFT = 248;
export const PANEL_RIGHT = 304;

/** The editor's left panel tabs. */
export type LeftTab = "layers" | "components" | "library" | "pages";

/** The editor's right panel tabs. */
export type RightTab = "prompt" | "inspector" | "options" | "run" | "history" | "review";

/** The canvas's left bar tabs. */
export type OutlineView = "screens" | "flows" | "system";
