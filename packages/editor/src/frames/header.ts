/**
 * The frame header's rules (FR-2, FR-9; master doc › E04 Frames), pure so they test without a DOM: what the header
 * shows at a given on-screen frame width and zoom, and where a viewport-edge drag snaps (FR-1).
 *
 * "Under 200 px of frame the route hides; under 260 px every chip but the state chip hides; under 15% zoom only the
 * name." The route truncates before the name does (V3-02 header lane, AU-1 #1190; this replaces E04's "the name
 * truncates first"), which frame-parts.css draws. Simple (SY-3) shows the page name only, never the route. A draft (FR-9)
 * shows its file in place of a route.
 */
import type { AppViewports } from "./facts.js";

/** Under this many on-screen px of frame width, the route hides. */
export const ROUTE_MIN_PX = 200;
/** Under this many on-screen px of frame width, every chip but the state chip hides. */
export const CHIPS_MIN_PX = 260;
/**
 * Under this many on-screen px of frame width the header is compact: the size and theme chips give way (AU-4 #1193).
 * The name, the state, size and theme islands and ⋯ need about this much once the route has given way, so below it they
 * would run past the frame's right edge into the next frame's header (a 1280 frame at 24% is 307 px). Size and theme stay
 * in the inspector; labels (Explore, Sample) and ⋯ stay in the header.
 */
export const CHIPS_ALL_MIN_PX = 440;
/**
 * Under this many on-screen px of frame width the state chip shrinks to its badge, "2/5" (#1412): its words
 * ("Overdue · 2 of 3") need about 120 px, more than a phone-width frame has at 24% (390 px is 94 px), so they would
 * cross the frame's right edge. The badge keeps the chip's name, tooltip and menu.
 */
export const STATE_BADGE_MIN_PX = 200;
/** Under this many on-screen px of frame width even the badge doesn't fit beside the name: only the name shows. */
export const BADGE_MIN_PX = 64;
/** Under this zoom only the name shows. */
export const NAME_ONLY_ZOOM = 0.15;

// ---- The header lane (V3-02 › Anatomy, "Header lane"; T-CV-03) ----

/** The lane is 24 px tall on screen at any zoom (counter-scaled) ... */
export const HEADER_H = 24;
/** ... and sits 4 px above the frame's top edge: frame y − 28 at 100%. */
export const HEADER_GAP = 4;

/** How much the header is scaled to keep its size on screen: 1 / zoom, held from 15% down (it hides below that). */
export const headerScale = (zoom: number) => 1 / Math.max(zoom, NAME_ONLY_ZOOM);

/** The lane above `f` in world (canvas) px at `zoom`: as wide as the frame, 24 px tall on screen, 4 px above it. */
export function headerLane(f: { x: number; y: number; w: number }, zoom: number): { x: number; y: number; w: number; h: number } {
  const s = headerScale(zoom);
  return { x: f.x, y: f.y - (HEADER_H + HEADER_GAP) * s, w: f.w, h: HEADER_H * s };
}

/** The lane on screen under `cam`, in the canvas's screen px. */
export function headerLaneOnScreen(f: { x: number; y: number; w: number }, cam: { x: number; y: number; zoom: number }) {
  const l = headerLane(f, cam.zoom);
  return { x: l.x * cam.zoom + cam.x, y: l.y * cam.zoom + cam.y, w: l.w * cam.zoom, h: l.h * cam.zoom };
}

/**
 * Which chips show: all of them, all but size and theme (compact), the state chip only, the state chip as its badge
 * (narrower still), or none.
 */
export type ChipsShown = "all" | "compact" | "state" | "badge" | "none";

export interface HeaderMode {
  /** Show the route (or a draft's file) after the name. */
  route: boolean;
  chips: ChipsShown;
}

/** What the header shows for a frame `screenWidth` px wide on screen, at `zoom`. */
export function headerMode(screenWidth: number, zoom: number, simple: boolean): HeaderMode {
  if (zoom < NAME_ONLY_ZOOM) return { route: false, chips: "none" };
  const chips: ChipsShown =
    screenWidth >= CHIPS_ALL_MIN_PX
      ? "all"
      : screenWidth >= CHIPS_MIN_PX
        ? "compact"
        : screenWidth >= STATE_BADGE_MIN_PX
          ? "state"
          : screenWidth >= BADGE_MIN_PX
            ? "badge"
            : "none";
  return { route: !simple && screenWidth >= ROUTE_MIN_PX, chips };
}

/**
 * Whether the size and theme chips are out of the header (any mode but "all"), so the frame menu (⋯ or a right-click)
 * carries Size and Theme instead (#1412): the controls stay one click from the frame at every zoom.
 */
export const sizeThemeInMenu = (chips: ChipsShown): boolean => chips !== "all";

/** The mode as one string, for a store selector that re-renders only when the mode changes. */
export const modeKey = (m: HeaderMode) => `${m.route ? "r" : "-"}${m.chips}`;
export const modeOf = (key: string): HeaderMode => ({ route: key[0] === "r", chips: key.slice(1) as ChipsShown });

/** The text after the name: the route, or a draft's file; none in Simple or when the mode hides it. */
export function headerSub(
  frame: { route: string; draft?: boolean; parent?: string; name?: string },
  file: string | undefined,
  mode: HeaderMode,
): string | null {
  if (!mode.route) return null;
  if (frame.draft) return file ?? null;
  // A pinned state (FR-10) names the screen it was pinned from, in place of the route, so its own name keeps the room.
  if (frame.parent) return frame.parent;
  // Never the route twice (AU-1): a frame whose name is its route shows it once.
  if (frame.name !== undefined && frame.name.trim() === frame.route) return null;
  return frame.route || null;
}

/** `pricing plans` → `/pricing-plans`: what a typed route becomes (lower case, one leading slash, hyphens for gaps). */
export function cleanRoute(text: string): string {
  const parts = text
    .trim()
    .toLowerCase()
    .split("/")
    .map((p) => p.replace(/[^a-z0-9._~-]+/g, "-").replace(/^-+|-+$/g, ""))
    .filter(Boolean);
  return parts.length ? `/${parts.join("/")}` : "";
}

// ---- The viewport edge (FR-1) ----

/** How close, in CSS px of viewport, a drag must come to a breakpoint to snap to it. */
export const SNAP_PX = 48;
export const MIN_VIEWPORT = 240;

export interface SnapStop {
  /** "md", "Tablet"; a plain @media width has no name. */
  name?: string;
  width: number;
  /** A device preset (Phone, Tablet, Desktop), not one of the app's breakpoints: it names only its own width. */
  preset?: true;
}

/**
 * The widths an edge drag snaps to: the app's breakpoints in Pro, the presets (Phone, Tablet, Desktop) in Simple or
 * when the app has no breakpoints.
 */
export function snapStops(v: AppViewports, simple: boolean): SnapStop[] {
  const preset = simple || !v.breakpoints.length;
  return [...(preset ? v.presets : v.breakpoints)]
    .map((s): SnapStop => ({ ...(s.name ? { name: s.name } : {}), width: s.width, ...(preset ? { preset: true as const } : {}) }))
    .sort((a, b) => a.width - b.width);
}

/** The width a drag to `width` lands on: the nearest stop within SNAP_PX, or the width itself. */
export function snapWidth(width: number, stops: readonly SnapStop[]): { width: number; stop: SnapStop | null } {
  const w = Math.max(MIN_VIEWPORT, Math.round(width));
  let best: SnapStop | null = null;
  for (const s of stops) if (Math.abs(s.width - w) <= SNAP_PX && (!best || Math.abs(s.width - w) < Math.abs(best.width - w))) best = s;
  return best ? { width: best.width, stop: best } : { width: w, stop: null };
}

/** The stop at or under `width`: the breakpoint the frame is in ("md" for 900 when md is 768). */
export function stopAt(width: number, stops: readonly SnapStop[]): SnapStop | null {
  let at: SnapStop | null = null;
  for (const s of stops) if (s.width <= width) at = s;
  return at;
}

/**
 * The stop that names `width`. A breakpoint names every width from it up to the next ("md" for 900 when md is 768);
 * a device preset names only its own width: a 1280 frame is not a Tablet because Tablet (834) is under it.
 */
export function stopNaming(width: number, stops: readonly SnapStop[]): SnapStop | null {
  if (stops.some((s) => s.preset)) return stops.find((s) => s.width === width) ?? null;
  return stopAt(width, stops);
}

/**
 * The label beside the edge while it is dragged: where it started and where it is, "md · 768 → lg 1024", or with the
 * presets for stops "1280 → Tablet 834". In Simple the device names only ("Tablet → Desktop"), as the presets have no
 * breakpoint words.
 */
export function resizeLabel(from: number, to: number, stops: readonly SnapStop[], simple: boolean): string {
  if (simple) {
    const name = (w: number) => (w < 600 ? "Phone" : w < 1100 ? "Tablet" : "Desktop");
    return `${name(from)} → ${name(to)}`;
  }
  const a = stopNaming(from, stops);
  const b = stopNaming(to, stops);
  const left = a?.name ? `${a.name} · ${from}` : `${from}`;
  const right = b?.name ? `${b.name} ${to}` : `${to}`;
  return `${left} → ${right}`;
}
