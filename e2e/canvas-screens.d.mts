// Types for e2e/canvas-screens.mjs (#126), so the perf spec type-checks.
export interface CanvasScreen {
  id: string;
  route: string;
  viewport: "desktop";
  x: number;
  y: number;
  w: number;
  h: number;
}
export const SCREEN_ROUTES: string[];
export const SCREEN_COLS: number;
export function canvasScreens(count: number): CanvasScreen[];
export function canvasWorkspace(count: number): { schemaVersion: 1; screens: CanvasScreen[] };
