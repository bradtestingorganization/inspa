/**
 * Mock overlay (#485): the designer's own reference (a Figma/PNG export) laid over the live app,
 * remembered per route for the session. Pure: the per-route state, nudging, the opacity clamp and
 * why it can't be turned on. Nothing here is ever written to the repo or put in a handoff.
 */

/** The reference image. `src` is a `data:` URL (paste, drop, upload) or a repo image's URL. */
export interface MockImage {
  src: string;
  name: string;
  /** `upload` = read in the browser only; `repo` = an image already in the assets folder. */
  from: "upload" | "repo";
}

/** One route's mock: the image, how it's drawn, and where (offset in app CSS px). */
export interface MockState {
  image: MockImage;
  /** 0–100. */
  opacity: number;
  difference: boolean;
  x: number;
  y: number;
}

/** Every route's mock, keyed by route (`/` when the route isn't known). */
export type MockOverlays = Readonly<Record<string, MockState>>;

export const DEFAULT_OPACITY = 50;
export const NUDGE = 1;
export const NUDGE_BIG = 10;
/** Keep the image findable: never pushed more than this far off the frame. */
export const MAX_OFFSET = 4000;

/** The key a route is stored under. */
export const routeKey = (route: string | null | undefined): string => (route && route.trim() ? route : "/");

/** Opacity as a whole number 0–100 (bad input → the default). */
export function clampOpacity(v: unknown): number {
  const n = typeof v === "string" ? Number(v.trim()) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) return DEFAULT_OPACITY;
  return Math.min(100, Math.max(0, Math.round(n)));
}

const clampOffset = (n: number) => Math.min(MAX_OFFSET, Math.max(-MAX_OFFSET, Math.round(n)));

/** A fresh mock for a newly picked image: 50%, normal blend, no offset. */
export function newMock(image: MockImage): MockState {
  return { image, opacity: DEFAULT_OPACITY, difference: false, x: 0, y: 0 };
}

export function mockFor(all: MockOverlays, route: string | null | undefined): MockState | null {
  return all[routeKey(route)] ?? null;
}

/** Set (or, with null, forget) a route's mock. */
export function setMockFor(all: MockOverlays, route: string | null | undefined, state: MockState | null): MockOverlays {
  const key = routeKey(route);
  const next: Record<string, MockState> = { ...all };
  if (state) next[key] = state;
  else delete next[key];
  return next;
}

/** Change one route's mock, if it has one. */
export function updateMock(all: MockOverlays, route: string | null | undefined, f: (s: MockState) => MockState): MockOverlays {
  const cur = mockFor(all, route);
  return cur ? setMockFor(all, route, f(cur)) : all;
}

/** The offset an arrow key means: 1px, or 10px with Shift. Null for other keys. */
export function nudgeDelta(key: string, shift: boolean): { dx: number; dy: number } | null {
  const step = shift ? NUDGE_BIG : NUDGE;
  switch (key) {
    case "ArrowLeft":
      return { dx: -step, dy: 0 };
    case "ArrowRight":
      return { dx: step, dy: 0 };
    case "ArrowUp":
      return { dx: 0, dy: -step };
    case "ArrowDown":
      return { dx: 0, dy: step };
    default:
      return null;
  }
}

/** Move the mock by an arrow key; unchanged for other keys. */
export function nudge(s: MockState, key: string, shift: boolean): MockState {
  const d = nudgeDelta(key, shift);
  return d ? { ...s, x: clampOffset(s.x + d.dx), y: clampOffset(s.y + d.dy) } : s;
}

/** Reset: back to 0,0 at 50% with the normal blend; the image stays. */
export function resetMock(s: MockState): MockState {
  return newMock(s.image);
}

export const withOpacity = (s: MockState, v: unknown): MockState => ({ ...s, opacity: clampOpacity(v) });

/** Why the mock overlay can't be turned on (one canvas at a time), or undefined when it can. */
export function mockBlockedReason(o: { breakpoints: boolean; compare: boolean; componentView: boolean }): string | undefined {
  if (o.breakpoints) return "Turn Breakpoints off to overlay a mock";
  if (o.compare) return "Stop comparing with main to overlay a mock";
  if (o.componentView) return "Back to the app to overlay a mock";
  return undefined;
}

/** "x 3, y −10" — the offset the bar shows. */
export function offsetLabel(s: Pick<MockState, "x" | "y">): string {
  const n = (v: number) => (v < 0 ? `−${-v}` : String(v));
  return `x ${n(s.x)}, y ${n(s.y)}`;
}

/** Only images can be a mock (same types as an asset). */
export const MOCK_TYPES = ["image/png", "image/jpeg", "image/webp", "image/svg+xml", "image/gif"] as const;
/** A reference can be bigger than an asset: it never leaves the browser. */
export const MAX_MOCK_BYTES = 20 * 1024 * 1024;

export function mockFileProblem(file: { type: string; size: number; name?: string }): string | null {
  const name = file.name ? `${file.name}: ` : "";
  if (!(MOCK_TYPES as readonly string[]).includes(file.type)) return `${name}pick a PNG, JPEG, WebP, GIF or SVG image.`;
  if (file.size > MAX_MOCK_BYTES) return `${name}that image is ${(file.size / (1024 * 1024)).toFixed(1)} MB; a mock can be at most 20 MB.`;
  return null;
}
