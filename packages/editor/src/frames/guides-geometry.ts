/**
 * Alignment guides while a frame is dragged by its header (OV-13; master doc › E06 Overlay, "Direct edits you can
 * feel"): the frame snaps to the other frames' edges and centres, and to the 80 px house gap, and pink lines show
 * what it snapped to. Pure: the drag (FrameHeader.tsx, through Guides.tsx's `useFrameSnap`) calls `snapFrame` per
 * move with the frames it culled once at the press.
 *
 * Everything is in canvas px except the threshold, which is screen px (`SNAP_PX`), so a snap feels the same at 25%
 * and at 200%. Each axis snaps on its own: the nearest candidate within the threshold wins. A gap only snaps when
 * the two frames overlap on the other axis (they sit side by side, or one above the other).
 *
 * Notes (FR-16) are slice 6: once they land, their drag calls the same `snapFrame` with notes among `others`.
 */

/** The house gap between screens, in canvas px (E06 draws "80"). */
export const HOUSE_GAP = 80;
/** How close (in screen px) an edge, centre or gap must come before it snaps. */
export const SNAP_PX = 6;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * One guide line, in canvas px. `axis: "x"` is a vertical line at x = `at` running from `from` to `to` on y; `axis:
 * "y"` is a horizontal line at y = `at` running on x. A gap guide (`gap` set) spans the gap itself and carries its
 * label.
 */
export interface Guide {
  axis: "x" | "y";
  at: number;
  from: number;
  to: number;
  gap?: number;
}

export interface Snap {
  x: number;
  y: number;
  guides: Guide[];
}

export interface SnapOptions {
  /** The camera's zoom: the threshold is `SNAP_PX / zoom` canvas px. */
  zoom: number;
  /** ⌘ (or Ctrl) held: no snapping, no guides. */
  off?: boolean;
}

interface Candidate {
  delta: number;
  kind: "edge" | "gap";
  /** The snapped line on this axis (an edge or centre), or the gap's two ends. */
  at: number;
  other: Rect;
  gapFrom?: number;
  gapTo?: number;
}

const lo = (r: Rect, axis: "x" | "y") => (axis === "x" ? r.x : r.y);
const size = (r: Rect, axis: "x" | "y") => (axis === "x" ? r.w : r.h);
const cross = (axis: "x" | "y"): "x" | "y" => (axis === "x" ? "y" : "x");

/** Whether two rects share some span on `axis`. */
function overlaps(a: Rect, b: Rect, axis: "x" | "y"): boolean {
  return lo(a, axis) < lo(b, axis) + size(b, axis) && lo(b, axis) < lo(a, axis) + size(a, axis);
}

function best(moving: Rect, others: readonly Rect[], axis: "x" | "y", threshold: number): Candidate | null {
  const a0 = lo(moving, axis);
  const len = size(moving, axis);
  const mine = [a0, a0 + len / 2, a0 + len];
  let win: Candidate | null = null;
  const offer = (c: Candidate) => {
    if (Math.abs(c.delta) <= threshold && (!win || Math.abs(c.delta) < Math.abs(win.delta))) win = c;
  };
  for (const o of others) {
    const b0 = lo(o, axis);
    const blen = size(o, axis);
    const theirs = [b0, b0 + blen / 2, b0 + blen];
    // Edges and centres: left to left, centre to centre, right to right, and an edge to the other's far edge.
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        if ((i === 1) !== (j === 1)) continue; // a centre only lines up with a centre
        offer({ delta: theirs[j]! - mine[i]!, kind: "edge", at: theirs[j]!, other: o });
      }
    }
    // The house gap, only when the two sit side by side on this axis.
    if (overlaps(moving, o, cross(axis))) {
      const after = b0 + blen + HOUSE_GAP; // the moving frame after the other one
      offer({ delta: after - a0, kind: "gap", at: after, other: o, gapFrom: b0 + blen, gapTo: after });
      const before = b0 - HOUSE_GAP - len; // the moving frame before it
      offer({ delta: before - a0, kind: "gap", at: b0, other: o, gapFrom: b0 - HOUSE_GAP, gapTo: b0 });
    }
  }
  return win;
}

function guideFor(c: Candidate, moved: Rect, axis: "x" | "y"): Guide {
  const c2 = cross(axis);
  const lo2 = Math.min(lo(moved, c2), lo(c.other, c2));
  const hi2 = Math.max(lo(moved, c2) + size(moved, c2), lo(c.other, c2) + size(c.other, c2));
  if (c.kind === "edge") return { axis, at: c.at, from: lo2, to: hi2 };
  // A gap line runs across the gap, halfway down the span the two frames share.
  const s0 = Math.max(lo(moved, c2), lo(c.other, c2));
  const s1 = Math.min(lo(moved, c2) + size(moved, c2), lo(c.other, c2) + size(c.other, c2));
  return { axis: c2, at: Math.round((s0 + s1) / 2), from: c.gapFrom!, to: c.gapTo!, gap: HOUSE_GAP };
}

/** Where a frame dragged to `moving` lands, and the guides that show why. */
export function snapFrame(moving: Rect, others: readonly Rect[], opts: SnapOptions): Snap {
  if (opts.off || !others.length) return { x: moving.x, y: moving.y, guides: [] };
  const threshold = SNAP_PX / Math.max(opts.zoom, 0.01);
  const cx = best(moving, others, "x", threshold);
  const cy = best(moving, others, "y", threshold);
  const x = Math.round(moving.x + (cx?.delta ?? 0));
  const y = Math.round(moving.y + (cy?.delta ?? 0));
  const moved = { ...moving, x, y };
  const guides: Guide[] = [];
  if (cx) guides.push(guideFor(cx, moved, "x"));
  if (cy) guides.push(guideFor(cy, moved, "y"));
  return { x, y, guides };
}

/** The frames worth testing: those on screen (`view`, in canvas px), so 40 frames stay cheap per move (SY-6). */
export function onScreen<T extends Rect>(frames: readonly T[], view: Rect): T[] {
  return frames.filter((f) => overlaps(f, view, "x") && overlaps(f, view, "y"));
}

/** The canvas px a canvas element of `w` × `h` screen px shows under `camera` (screen = canvas × zoom + camera). */
export function viewRect(camera: { x: number; y: number; zoom: number }, w: number, h: number): Rect {
  return { x: (0 - camera.x) / camera.zoom, y: (0 - camera.y) / camera.zoom, w: w / camera.zoom, h: h / camera.zoom };
}
