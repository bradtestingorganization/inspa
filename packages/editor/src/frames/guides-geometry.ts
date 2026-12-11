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

/** Which part of the moving box a drag moves on one axis: all of it (a move), or only its low or high edge (a resize). */
export type SnapEdge = "move" | "lo" | "hi" | "fixed";

export interface SnapBoxOptions extends SnapOptions {
  /**
   * The box's parent (a drawn frame), in the same canvas px: its edges and centre are candidates, and with `padding` its
   * inner edges `padding` px in.
   */
  parent?: Rect;
  padding?: number;
  /** A fixed gap that snaps beside a box that sits side by side with it (frames: `HOUSE_GAP`). Default none. */
  gap?: number;
  /** Equal spacing: a gap to a neighbour equal to one already between two others, or centred between two. Default on. */
  equalSpacing?: boolean;
  /** Per axis, what the drag moves (default `"move"`): a resize snaps only the edge in hand and keeps the other still. */
  edges?: { x?: SnapEdge; y?: SnapEdge };
  /** An edge or centre snap to a box apart on the other axis also measures the distance between the two. Default on. */
  distances?: boolean;
}

export interface BoxSnap {
  box: Rect;
  guides: Guide[];
}

type Role = "lo" | "mid" | "hi";

interface Candidate {
  delta: number;
  kind: "edge" | "gap";
  /** The snapped line on this axis (an edge or centre). */
  at: number;
  other: Rect;
  /** Gap guides on this axis (their own `from`/`to`; `at` is filled in once the cross axis is known). */
  gaps?: { from: number; to: number; gap: number; across: Rect }[];
}

const lo = (r: Rect, axis: "x" | "y") => (axis === "x" ? r.x : r.y);
const size = (r: Rect, axis: "x" | "y") => (axis === "x" ? r.w : r.h);
const hi = (r: Rect, axis: "x" | "y") => lo(r, axis) + size(r, axis);
const cross = (axis: "x" | "y"): "x" | "y" => (axis === "x" ? "y" : "x");

/** Whether two rects share some span on `axis`. */
function overlaps(a: Rect, b: Rect, axis: "x" | "y"): boolean {
  return lo(a, axis) < hi(b, axis) && lo(b, axis) < hi(a, axis);
}

/** The gaps already between two of `others` that sit side by side on `axis` (for equal spacing), each once, nearest pairs only. */
function existingGaps(others: readonly Rect[], axis: "x" | "y"): { gap: number; a: Rect; b: Rect }[] {
  const out: { gap: number; a: Rect; b: Rect }[] = [];
  for (const a of others) {
    // The nearest box after `a` on this axis that it sits beside: only adjacent pairs make a spacing people see.
    let next: Rect | null = null;
    for (const b of others) {
      if (b === a || lo(b, axis) < hi(a, axis) || !overlaps(a, b, cross(axis))) continue;
      if (!next || lo(b, axis) < lo(next, axis)) next = b;
    }
    if (next && lo(next, axis) > hi(a, axis)) out.push({ gap: lo(next, axis) - hi(a, axis), a, b: next });
  }
  return out;
}

function best(moving: Rect, others: readonly Rect[], axis: "x" | "y", threshold: number, opts: SnapBoxOptions): Candidate | null {
  const edge = opts.edges?.[axis] ?? "move";
  if (edge === "fixed") return null; // a side handle leaves this axis alone
  const a0 = lo(moving, axis);
  const len = size(moving, axis);
  const all: [Role, number][] = [
    ["lo", a0],
    ["mid", a0 + len / 2],
    ["hi", a0 + len],
  ];
  const mine = edge === "move" ? all : all.filter(([r]) => r === edge);
  const has = (r: Role) => mine.some(([m]) => m === r);
  const pos = (r: Role) => mine.find(([m]) => m === r)![1];
  let win: Candidate | null = null;
  const offer = (c: Candidate) => {
    if (Math.abs(c.delta) <= threshold && (!win || Math.abs(c.delta) < Math.abs(win.delta))) win = c;
  };
  const roles: Role[] = ["lo", "mid", "hi"];
  for (const o of others) {
    const theirs = [lo(o, axis), lo(o, axis) + size(o, axis) / 2, hi(o, axis)];
    // Edges and centres: left to left, centre to centre, right to right, and an edge to the other's far edge.
    for (const [i, p] of mine) {
      for (let j = 0; j < 3; j++) {
        if ((i === "mid") !== (j === 1)) continue; // a centre only lines up with a centre
        offer({ delta: theirs[j]! - p, kind: "edge", at: theirs[j]!, other: o });
      }
    }
    // The fixed gap, only when the two sit side by side on this axis.
    if (opts.gap && overlaps(moving, o, cross(axis))) {
      const after = hi(o, axis) + opts.gap; // the moving box after the other one
      if (has("lo")) offer({ delta: after - pos("lo"), kind: "gap", at: after, other: o, gaps: [{ from: hi(o, axis), to: after, gap: opts.gap, across: o }] });
      const before = lo(o, axis) - opts.gap; // the moving box before it
      if (has("hi"))
        offer({ delta: before - pos("hi"), kind: "gap", at: before, other: o, gaps: [{ from: before, to: lo(o, axis), gap: opts.gap, across: o }] });
    }
  }
  const p = opts.parent;
  if (p) {
    const theirs = [lo(p, axis), lo(p, axis) + size(p, axis) / 2, hi(p, axis)];
    for (const [i, at] of mine) offer({ delta: theirs[roles.indexOf(i)]! - at, kind: "edge", at: theirs[roles.indexOf(i)]!, other: p });
    const pad = opts.padding ?? 0;
    if (pad > 0) {
      const inLo = lo(p, axis) + pad;
      const inHi = hi(p, axis) - pad;
      if (has("lo")) offer({ delta: inLo - pos("lo"), kind: "gap", at: inLo, other: p, gaps: [{ from: lo(p, axis), to: inLo, gap: pad, across: moving }] });
      if (has("hi")) offer({ delta: inHi - pos("hi"), kind: "gap", at: inHi, other: p, gaps: [{ from: inHi, to: hi(p, axis), gap: pad, across: moving }] });
    }
  }
  if (opts.equalSpacing !== false && others.length > 1) {
    const beside = others.filter((o) => overlaps(moving, o, cross(axis)));
    // A gap to a neighbour the size of one already there.
    for (const g of existingGaps(others, axis)) {
      const ref = { from: hi(g.a, axis), to: lo(g.b, axis), gap: g.gap, across: g.a };
      // Continuing the row (after b, before a) or starting a new one beside any neighbour, on the side the box is on.
      for (const o of beside) {
        const after = hi(o, axis) + g.gap;
        if (has("lo") && pos("lo") >= hi(o, axis) - threshold)
          offer({ delta: after - pos("lo"), kind: "gap", at: after, other: o, gaps: [ref, { from: hi(o, axis), to: after, gap: g.gap, across: o }] });
        const before = lo(o, axis) - g.gap;
        if (has("hi") && pos("hi") <= lo(o, axis) + threshold)
          offer({ delta: before - pos("hi"), kind: "gap", at: before, other: o, gaps: [ref, { from: before, to: lo(o, axis), gap: g.gap, across: o }] });
      }
    }
    // Centred between two neighbours on either side (a move only: a resize keeps its other edge).
    if (edge === "move") {
      for (const l of beside) {
        for (const r of beside) {
          if (l === r || hi(l, axis) > lo(r, axis)) continue;
          const room = lo(r, axis) - hi(l, axis) - len;
          if (room <= 0) continue;
          const at = hi(l, axis) + room / 2;
          const g = Math.round((room / 2) * 100) / 100;
          offer({
            delta: at - a0,
            kind: "gap",
            at,
            other: l,
            gaps: [
              { from: hi(l, axis), to: at, gap: g, across: l },
              { from: at + len, to: lo(r, axis), gap: g, across: r },
            ],
          });
        }
      }
    }
  }
  return win;
}

/** Applies a snap of `delta` on `axis` to `box`, by what the drag moves. */
function shift(box: Rect, axis: "x" | "y", delta: number, edge: SnapEdge): Rect {
  const k = axis === "x" ? "x" : "y";
  const s = axis === "x" ? "w" : "h";
  if (edge === "move") return { ...box, [k]: Math.round(box[k] + delta) };
  if (edge === "hi") return { ...box, [s]: Math.round(box[k] + box[s] + delta) - box[k] };
  const end = box[k] + box[s];
  const start = Math.round(box[k] + delta);
  return { ...box, [k]: start, [s]: end - start };
}

function guidesFor(c: Candidate, moved: Rect, axis: "x" | "y", distances: boolean): Guide[] {
  const c2 = cross(axis);
  if (c.kind === "edge") {
    const lo2 = Math.min(lo(moved, c2), lo(c.other, c2));
    const hi2 = Math.max(hi(moved, c2), hi(c.other, c2));
    const line: Guide = { axis, at: c.at, from: lo2, to: hi2 };
    if (!distances) return [line];
    // The distance between the two along the line, when they are apart on it (not for the parent, which holds the box).
    const near0 = Math.min(hi(moved, c2), hi(c.other, c2));
    const near1 = Math.max(lo(moved, c2), lo(c.other, c2));
    return near1 > near0 ? [line, { axis, at: c.at, from: near0, to: near1, gap: Math.round(near1 - near0) }] : [line];
  }
  // A gap line runs across the gap, halfway down the span the two boxes share.
  return (c.gaps ?? []).map((g) => {
    const s0 = Math.max(lo(moved, c2), lo(g.across, c2));
    const s1 = Math.min(hi(moved, c2), hi(g.across, c2));
    const mid = s1 > s0 ? (s0 + s1) / 2 : lo(g.across, c2) + size(g.across, c2) / 2;
    return { axis: c2, at: Math.round(mid), from: g.from, to: g.to, gap: g.gap };
  });
}

/**
 * Where a box dragged or resized to `moving` lands, and the guides that show why: the other boxes' edges and centres, the
 * parent's edges and padding, a fixed gap, and equal spacing. Each axis on its own; the nearest candidate within
 * `SNAP_PX` screen px wins. ⌘ (`off`) snaps nothing.
 */
export function snapBox(moving: Rect, others: readonly Rect[], opts: SnapBoxOptions): BoxSnap {
  if (opts.off || (!others.length && !opts.parent)) return { box: { ...moving }, guides: [] };
  const threshold = SNAP_PX / Math.max(opts.zoom, 0.01);
  const ex = opts.edges?.x ?? "move";
  const ey = opts.edges?.y ?? "move";
  const cx = best(moving, others, "x", threshold, opts);
  const cy = best(moving, others, "y", threshold, opts);
  let box = shift(moving, "x", cx?.delta ?? 0, ex);
  box = shift(box, "y", cy?.delta ?? 0, ey);
  const guides: Guide[] = [];
  const d = opts.distances !== false;
  if (cx) guides.push(...guidesFor(cx, box, "x", d));
  if (cy) guides.push(...guidesFor(cy, box, "y", d));
  return { box, guides };
}

/** Where a frame dragged to `moving` lands (OV-13): `snapBox` with the 80 px house gap and no equal spacing. */
export function snapFrame(moving: Rect, others: readonly Rect[], opts: SnapOptions): Snap {
  if (opts.off || !others.length) return { x: moving.x, y: moving.y, guides: [] };
  const s = snapBox(moving, others, { ...opts, gap: HOUSE_GAP, equalSpacing: false, distances: false });
  return { x: s.box.x, y: s.box.y, guides: s.guides };
}

/** The frames worth testing: those on screen (`view`, in canvas px), so 40 frames stay cheap per move (SY-6). */
export function onScreen<T extends Rect>(frames: readonly T[], view: Rect): T[] {
  return frames.filter((f) => overlaps(f, view, "x") && overlaps(f, view, "y"));
}

/** The canvas px a canvas element of `w` × `h` screen px shows under `camera` (screen = canvas × zoom + camera). */
export function viewRect(camera: { x: number; y: number; zoom: number }, w: number, h: number): Rect {
  return { x: (0 - camera.x) / camera.zoom, y: (0 - camera.y) / camera.zoom, w: w / camera.zoom, h: h / camera.zoom };
}
