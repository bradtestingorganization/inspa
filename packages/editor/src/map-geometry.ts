/**
 * The minimap's geometry (master doc › E03 Canvas, SH-5), testable without a DOM. The map is 232 × 168 on screen and
 * never scrolls: it scales the whole content box (every frame and its header) into the space it has, centred, and
 * draws the camera's view box over it. A click centres the camera on that point at the zoom it has; dragging the view
 * box pans by the drag, scaled back up to canvas px. Also the minimap's key, M, as a pure test of a keydown.
 */
import { frameBounds, type Box, type Camera } from "./doc.js";

/** The minimap's size on screen (the popover), its padding, and the caption row under the map. */
export const MAP_W = 232;
export const MAP_H = 168;
export const MAP_PAD = 10;
export const MAP_CAPTION = 16;
export const MAP_GAP = 8;
/** The space the map itself draws in: the popover less its padding and caption. */
export const MAP_INNER = { w: MAP_W - 2 * MAP_PAD, h: MAP_H - 2 * MAP_PAD - MAP_CAPTION - MAP_GAP } as const;
/** Room round the content box, as a share of its larger side, so the outer frames don't touch the map's edge. */
export const MAP_MARGIN = 0.04;

/** How the content box sits in the map: map px = (canvas px − content origin) × s + offset. */
export interface MapFit {
  /** The content box, in canvas px (margin included). */
  content: Box;
  /** Map px per canvas px. */
  s: number;
  ox: number;
  oy: number;
}

/** The map's fit for `frames` in a `w` × `h` map, or null when there is nothing to draw. */
export function mapFit(frames: readonly Box[], w: number = MAP_INNER.w, h: number = MAP_INNER.h): MapFit | null {
  const b = frameBounds(frames);
  if (!b) return null;
  const m = Math.max(b.w, b.h) * MAP_MARGIN;
  const content = { x: b.x - m, y: b.y - m, w: b.w + 2 * m, h: b.h + 2 * m };
  const s = Math.min(w / Math.max(1, content.w), h / Math.max(1, content.h));
  return { content, s, ox: (w - content.w * s) / 2, oy: (h - content.h * s) / 2 };
}

/** A canvas box in map px. */
export function toMap(b: Box, m: MapFit): Box {
  return { x: (b.x - m.content.x) * m.s + m.ox, y: (b.y - m.content.y) * m.s + m.oy, w: b.w * m.s, h: b.h * m.s };
}

/**
 * A map box cut to the map's `w` × `h`, so the view box's border is drawn on the map even when the camera shows more
 * than the content box (after a fit, or zoomed out): never two stray edges with the rest clipped away.
 */
export function clipToMap(b: Box, w: number = MAP_INNER.w, h: number = MAP_INNER.h): Box {
  const x0 = Math.min(w, Math.max(0, b.x));
  const y0 = Math.min(h, Math.max(0, b.y));
  const x1 = Math.max(x0, Math.min(w, b.x + b.w));
  const y1 = Math.max(y0, Math.min(h, b.y + b.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The canvas point under map point (mx, my). */
export function fromMap(mx: number, my: number, m: MapFit): { x: number; y: number } {
  return { x: (mx - m.ox) / m.s + m.content.x, y: (my - m.oy) / m.s + m.content.y };
}

/** What the camera shows of the canvas in a `vw` × `vh` window, in canvas px. */
export function viewBoxOf(cam: Camera, vw: number, vh: number): Box {
  return { x: -cam.x / cam.zoom, y: -cam.y / cam.zoom, w: vw / cam.zoom, h: vh / cam.zoom };
}

/** The camera, at the zoom it has, with canvas point (x, y) in the middle of the window. */
export function centreOn(cam: Camera, x: number, y: number, vw: number, vh: number): Camera {
  return { zoom: cam.zoom, x: vw / 2 - x * cam.zoom, y: vh / 2 - y * cam.zoom };
}

/** A text field (or anything editable) has the key: single-letter shortcuts leave it alone. */
export function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable === true);
}

/**
 * Whether a keydown is M, which opens and closes the minimap (master doc › E14 System, SY-1): a bare M, not held
 * down, and not while a text field has focus (⌘M minimises the window on macOS, and ⌘⇧M is the depth switch).
 */
export function isMinimapKey(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "repeat" | "target">): boolean {
  return !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.repeat && (e.key === "m" || e.key === "M") && !isTyping(e.target);
}

/** The camera after dragging the view box (dmx, dmy) map px from where it was at `start`. */
export function panByMap(start: Camera, dmx: number, dmy: number, m: MapFit): Camera {
  return { zoom: start.zoom, x: start.x - (dmx / m.s) * start.zoom, y: start.y - (dmy / m.s) * start.zoom };
}
