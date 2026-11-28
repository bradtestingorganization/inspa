/** Canvas viewport (#209): device presets and zoom for the app frame. Pure, so it's unit-tested. */

import { presetOf, resolveSize } from "./canvasModel.js";

/**
 * The editor's viewport: Fit, one of the three device classes, or a resolution preset's size choice
 * (canvasModel's `ScreenSizeId`, e.g. `iphone-15` or `ipad:landscape`), laid out at that preset's width.
 */
export type ViewportId = "fit" | "desktop" | "tablet" | "phone" | (string & {});

export interface ViewportPreset {
  id: ViewportId;
  label: string;
  /** CSS width the app is laid out at; undefined = fill the canvas. */
  width?: number;
}

export const VIEWPORTS: ViewportPreset[] = [
  { id: "desktop", label: "Desktop", width: 1280 },
  { id: "tablet", label: "Tablet", width: 768 },
  { id: "phone", label: "Phone", width: 390 },
  { id: "fit", label: "Fit" },
];

/** A viewport's preset: one of VIEWPORTS, or a resolution preset as one (its label and width); undefined for an unknown id. */
export function viewportPreset(id: ViewportId): ViewportPreset | undefined {
  const own = VIEWPORTS.find((v) => v.id === id);
  if (own) return own;
  const r = resolveSize(id);
  const m = r && presetOf(r);
  return r && m ? { id, label: m.landscape ? `${m.preset.label} landscape` : m.preset.label, width: r.w } : undefined;
}

export const ZOOM_STEPS = [50, 75, 100, 125, 150, 200] as const;
export const MIN_ZOOM = ZOOM_STEPS[0];
export const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1]!;

/** The next zoom step in a direction, clamped to 50–200%. */
export function stepZoom(current: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOM_STEPS.find((z) => z > current) ?? MAX_ZOOM;
  return [...ZOOM_STEPS].reverse().find((z) => z < current) ?? MIN_ZOOM;
}

export interface FrameLayout {
  /** Style of the box that takes up space in the canvas (scaled size). */
  box: { width: string; height: string };
  /** Style of the iframe: laid out at its logical size, then scaled into the box. */
  frame: { width: string; height: string; transform?: string };
}

/**
 * Where the app frame goes. The iframe is laid out at the preset width (or the canvas width
 * for Fit) and the full canvas height, both divided by the zoom, then scaled by the zoom, so
 * the app sees the real viewport width (media queries apply) and fills the canvas height.
 * The overlay lives inside the iframe, so selection works the same at every size.
 */
export function frameLayout(viewport: ViewportId, zoom: number): FrameLayout {
  const s = zoom / 100;
  const preset = viewportPreset(viewport);
  const width = preset?.width;
  const logical = (pct: string) => (s === 1 ? pct : `calc(${pct} / ${s})`);
  return {
    box: { width: width ? `${Math.round(width * s)}px` : "100%", height: "100%" },
    frame: {
      width: width ? `${width}px` : logical("100%"),
      height: logical("100%"),
      ...(s === 1 ? {} : { transform: `scale(${s})` }),
    },
  };
}

/* ---------- Breakpoints mode (#263): the app at 2–3 widths side by side ---------- */

export interface Breakpoint {
  label: string;
  width: number;
}

/** Phone / tablet / desktop, the widths designers check most. */
export const DEFAULT_BREAKPOINTS: Breakpoint[] = [
  { label: "Phone", width: 390 },
  { label: "Tablet", width: 834 },
  { label: "Desktop", width: 1440 },
];
export const MIN_BREAKPOINT = 240;
export const MAX_BREAKPOINT = 3840;
export const BREAKPOINTS_KEY = "inspa:breakpoints";
/** sessionStorage key for the canvas layout grid / baseline overlay toggle (#280): remembered for the session. */
export const GRID_KEY = "inspa:grid";

/** A typed width, clamped to 240–3840px; `null` when it isn't a number. */
export function clampBreakpoint(w: unknown): number | null {
  const n = typeof w === "string" ? Number(w.trim()) : w;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return null;
  return Math.min(MAX_BREAKPOINT, Math.max(MIN_BREAKPOINT, Math.round(n)));
}

/**
 * The remembered widths (a JSON array of numbers, from localStorage) applied to the default
 * frames. Anything unreadable falls back to the default for that frame; 2–3 frames are kept.
 */
export function parseBreakpoints(stored: string | null | undefined): Breakpoint[] {
  let widths: unknown[] = [];
  try {
    const v: unknown = stored ? JSON.parse(stored) : null;
    if (Array.isArray(v)) widths = v;
  } catch {
    /* defaults */
  }
  const count = widths.length === 2 ? 2 : 3;
  return DEFAULT_BREAKPOINTS.slice(0, count).map((d, i) => ({ label: d.label, width: clampBreakpoint(widths[i]) ?? d.width }));
}

export function serializeBreakpoints(bps: Breakpoint[]): string {
  return JSON.stringify(bps.map((b) => b.width));
}

export interface BreakpointsLayout {
  /** One scale for every frame, so their widths compare truthfully. At most 1. */
  scale: number;
  frames: Array<FrameLayout & { width: number }>;
}

/**
 * Lay the frames out side by side in a `availWidth` × `availHeight` area (the canvas minus
 * the frame labels), `gap` px apart. Each iframe is laid out at its real width (so media
 * queries apply) and the canvas height divided by the scale, then scaled down by one shared
 * factor so all frames fit across. Never scales up; an unmeasured canvas gives scale 1.
 */
export function breakpointsLayout(
  widths: number[],
  availWidth: number,
  availHeight: number,
  gap = 16,
): BreakpointsLayout {
  const total = widths.reduce((a, w) => a + w, 0);
  const room = availWidth - gap * Math.max(0, widths.length - 1);
  const raw = total > 0 && room > 0 ? room / total : 1;
  // Floor to 3 decimals so rounding never pushes the row past the canvas.
  const scale = Math.max(0.05, Math.min(1, Math.floor(raw * 1000) / 1000));
  const height = availHeight > 0 ? availHeight : 600;
  const logicalHeight = Math.round(height / scale);
  return {
    scale,
    frames: widths.map((w) => ({
      width: w,
      box: { width: `${Math.floor(w * scale)}px`, height: `${Math.floor(logicalHeight * scale)}px` },
      frame: {
        width: `${w}px`,
        height: `${logicalHeight}px`,
        ...(scale === 1 ? {} : { transform: `scale(${scale})` }),
      },
    })),
  };
}
