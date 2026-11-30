/**
 * Connectors (master doc › E05 Flow, FR-12 and FR-13), testable without a DOM: where a connector starts and ends,
 * how it is routed round the frames, how parallel ones bundle, how each kind is stroked, how strong it is drawn, and
 * where its label sits. Positions are never stored: routes are computed from the frames every time they move.
 */
import { type Box, HEADER_ROOM } from "../doc.js";

/** The four kinds (E05): a link in the code, a redirect in a handler, an open into a pinned state, one only seen in Interact mode. */
export type ConnectorKind = "link" | "redirect" | "opens" | "seen";

/** A connector the engine found (engine #314, FR-12): from an element in one screen to another screen. */
export interface Connector {
  id: string;
  kind: ConnectorKind;
  from: string;
  to: string;
  /** The navigating element's text ("Globex row"), for the label. */
  text: string;
  /** Where the element sits in the source frame, in canvas px from the frame's top-left, when the engine knows it. */
  at?: { x: number; y: number; w: number; h: number };
  /** Its source, for Go to source ("InvoiceTable.tsx:31"); none for a seen one. */
  source?: { file: string; line: number };
  /** Found in the code, or only seen in Interact mode. */
  found: "code" | "seen";
}

export interface Point {
  x: number;
  y: number;
}

/** The point at `i` of a route that has it. */
const pt = <T>(a: readonly T[], i: number): T => a[i] as T;

/** Room every route keeps from every frame, in canvas px (E05: 16 px clear of every frame). */
export const CLEARANCE = 16;
/** The corner radius of a route, in canvas px. */
export const CORNER = 8;
/** Space between parallel connectors in a bundle, in canvas px. */
export const BUNDLE_GAP = 4;
/** Below this zoom a connector is straight, unlabelled, frame to frame. */
export const STRAIGHT_BELOW_ZOOM = 0.15;
/** The label pill's height, in px. */
export const LABEL_H = 20;
/** The strength of a connector that belongs to neither the selected nor the hovered frame. */
export const FAINT = 0.35;

/** How each kind is stroked (E05's legend): solid, dashed, dotted, half strength. */
export interface Stroke {
  dash: string | null;
  width: number;
  /** Multiplies the strength: a seen connector is drawn at half. */
  opacity: number;
}

export function strokeOf(kind: ConnectorKind): Stroke {
  switch (kind) {
    case "link":
      return { dash: null, width: 1.5, opacity: 1 };
    case "redirect":
      return { dash: "6 4", width: 1.5, opacity: 1 };
    case "opens":
      return { dash: "2 3", width: 2, opacity: 1 };
    case "seen":
      return { dash: null, width: 1.5, opacity: 0.5 };
  }
}

/** What decides how strong a connector is drawn. */
export interface StrengthContext {
  selectedFrame?: string | null;
  hoveredFrame?: string | null;
  /** ⇧C: every connector at full strength. */
  showAll?: boolean;
  /** Seen connectors exist only in Interact mode. */
  interact?: boolean;
}

/** The connector's opacity: full for the selected or hovered frame's, 35% for the rest, ⇧C all at full; seen ones at half, and none outside Interact mode. */
export function strengthOf(c: Pick<Connector, "kind" | "from" | "to">, ctx: StrengthContext): number {
  if (c.kind === "seen" && !ctx.interact) return 0;
  const mine = (f: string | null | undefined) => f != null && (c.from === f || c.to === f);
  const base = ctx.showAll || mine(ctx.selectedFrame) || mine(ctx.hoveredFrame) ? 1 : FAINT;
  return base * strokeOf(c.kind).opacity;
}

/** Whether the label shows: on hover, for the selected frame's connectors, and always with ⇧C; never below 15% zoom. */
export function labelShown(c: Pick<Connector, "id" | "from" | "to">, ctx: StrengthContext & { hoveredConnector?: string | null; zoom: number }): boolean {
  if (ctx.zoom < STRAIGHT_BELOW_ZOOM) return false;
  if (ctx.showAll) return true;
  if (ctx.hoveredConnector === c.id) return true;
  const sel = ctx.selectedFrame;
  return sel != null && (c.from === sel || c.to === sel);
}

/** The label's words: the link's text, then its kind ("Globex row · link"). */
export function labelText(c: Pick<Connector, "text" | "kind">): string {
  const t = c.text.trim();
  return t ? `${t} · ${c.kind}` : c.kind;
}

type Side = "left" | "right" | "top" | "bottom";

const centre = (b: Box): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/**
 * The source dot: on the source frame's edge nearest the navigating element (its centre), or, with no element known,
 * the edge facing the target. Never the top edge, where the header sits.
 */
export function sourceDot(src: Box, target: Box, at?: Connector["at"]): { p: Point; side: Side } {
  const t = centre(target);
  if (!at) {
    const c = centre(src);
    const dx = t.x - c.x;
    const dy = t.y - c.y;
    if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? { p: { x: src.x + src.w, y: c.y }, side: "right" } : { p: { x: src.x, y: c.y }, side: "left" };
    return dy >= 0 ? { p: { x: c.x, y: src.y + src.h }, side: "bottom" } : { p: { x: src.x + src.w, y: c.y }, side: "right" };
  }
  const ex = Math.min(src.w, Math.max(0, at.x + at.w / 2));
  const ey = Math.min(src.h, Math.max(0, at.y + at.h / 2));
  const d: [Side, number][] = [
    ["left", ex],
    ["right", src.w - ex],
    ["bottom", src.h - ey],
  ];
  // Ties go to the side facing the target.
  d.sort((a, b) => a[1] - b[1] || facing(b[0], src, t) - facing(a[0], src, t));
  const side = (d[0] as [Side, number])[0];
  if (side === "left") return { p: { x: src.x, y: src.y + ey }, side };
  if (side === "right") return { p: { x: src.x + src.w, y: src.y + ey }, side };
  return { p: { x: src.x + ex, y: src.y + src.h }, side };
}

function facing(side: Side, src: Box, t: Point): number {
  if (side === "left") return t.x < src.x ? 1 : 0;
  if (side === "right") return t.x > src.x + src.w ? 1 : 0;
  return t.y > src.y + src.h ? 1 : 0;
}

/**
 * Where the connector enters the target: its left edge when the source end is left of it, otherwise its top edge,
 * stopping above the header (HEADER_ROOM) so a line never runs through the header.
 */
export function targetEntry(target: Box, from: Point, headerRoom: number = HEADER_ROOM): { p: Point; side: "left" | "top" } {
  if (from.x < target.x) {
    // Level with the source when the source end faces the edge, so frames in a row join with a straight line.
    const y = from.y >= target.y + CORNER && from.y <= target.y + target.h - CORNER ? from.y : target.y + Math.min(target.h / 2, 48);
    return { p: { x: target.x, y }, side: "left" };
  }
  return { p: { x: target.x + Math.min(target.w / 2, 48), y: target.y - headerRoom }, side: "top" };
}

/** A frame grown by `pad` on every side, its header (`headerRoom` tall) included above. */
function inflate(b: Box, pad: number, headerRoom: number = HEADER_ROOM): Box {
  return { x: b.x - pad, y: b.y - headerRoom - pad, w: b.w + 2 * pad, h: b.h + headerRoom + 2 * pad };
}

/** Whether the axis-aligned segment a→b passes through the inside of box `o`. */
export function segmentHits(a: Point, b: Point, o: Box): boolean {
  const x0 = Math.min(a.x, b.x);
  const x1 = Math.max(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const y1 = Math.max(a.y, b.y);
  return x1 > o.x && x0 < o.x + o.w && y1 > o.y && y0 < o.y + o.h;
}

function clear(pts: readonly Point[], obstacles: readonly Box[]): boolean {
  for (let i = 0; i < pts.length - 1; i++) for (const o of obstacles) if (segmentHits(pt(pts, i), pt(pts, i + 1), o)) return false;
  return true;
}

function step(p: Point, side: Side, d: number): Point {
  if (side === "left") return { x: p.x - d, y: p.y };
  if (side === "right") return { x: p.x + d, y: p.y };
  if (side === "top") return { x: p.x, y: p.y - d };
  return { x: p.x, y: p.y + d };
}

/** Drops repeated points and the middle of three collinear ones. */
export function simplify(pts: readonly Point[]): Point[] {
  const out: Point[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.x - p.x) < 0.01 && Math.abs(last.y - p.y) < 0.01) continue;
    out.push(p);
    while (out.length >= 3) {
      const a = pt(out, out.length - 3);
      const b = pt(out, out.length - 2);
      const c = pt(out, out.length - 1);
      const col = (Math.abs(a.x - b.x) < 0.01 && Math.abs(b.x - c.x) < 0.01) || (Math.abs(a.y - b.y) < 0.01 && Math.abs(b.y - c.y) < 0.01);
      if (!col) break;
      out.splice(out.length - 2, 1);
    }
  }
  return out;
}

/** The number of bends in a route. */
export const bends = (pts: readonly Point[]) => Math.max(0, simplify(pts).length - 2);

/**
 * The route from `src` to `dst` as an orthogonal polyline in canvas px: out of the source dot, round every frame in
 * `frames` with CLEARANCE to spare, into the target's left or top edge. Two bends at most where a clear route has
 * them (the candidates are tried from the fewest bends up); otherwise round the outside of everything. Below 15% zoom,
 * a straight line between the frames' centres, cut at their edges.
 */
export function route(src: Box, dst: Box, frames: readonly Box[], opts: { at?: Connector["at"]; zoom?: number; headerRoom?: number } = {}): Point[] {
  if ((opts.zoom ?? 1) < STRAIGHT_BELOW_ZOOM) return straight(src, dst);
  const room = opts.headerRoom ?? HEADER_ROOM;
  return routeRound(src, dst, obstaclesOf(frames, room), room, opts.at);
}

/** Every frame as a route must go round it: CLEARANCE to spare, its header included. The same for every connector. */
function obstaclesOf(frames: readonly Box[], headerRoom: number): Box[] {
  return frames.map((f) => inflate(f, CLEARANCE - 0.5, headerRoom));
}

/** `route` round `obstacles` (obstaclesOf the frames, computed once for all the connectors of a layout). */
function routeRound(src: Box, dst: Box, obstacles: readonly Box[], room: number, at: Connector["at"]): Point[] {
  const s = sourceDot(src, dst, at);
  const e = targetEntry(dst, s.p, room);
  const s1 = step(s.p, s.side, CLEARANCE);
  const e1 = step(e.p, e.side, CLEARANCE);
  // The source and target count too (in `obstacles`), except the stubs that leave and enter them.
  const candidates: Point[][] = [];
  // Frames in rows and columns share their sides: each channel once (a repeat could never beat the first).
  const xs = new Set(channelsX(s1, e1, obstacles));
  const ys = new Set(channelsY(s1, e1, obstacles));
  // One bend.
  candidates.push([s1, { x: e1.x, y: s1.y }, e1], [s1, { x: s1.x, y: e1.y }, e1]);
  // Two bends: a vertical run at some x, or a horizontal run at some y.
  for (const x of xs) candidates.push([s1, { x, y: s1.y }, { x, y: e1.y }, e1]);
  for (const y of ys) candidates.push([s1, { x: s1.x, y }, { x: e1.x, y }, e1]);
  // The clear candidate with the fewest bends, then the shortest; the first of equals. Whether a candidate is clear is
  // the costly part, so it is asked only of one that would beat the best so far.
  let best: Point[] | null = null;
  let bestBends = 0;
  let bestLength = 0;
  for (const c of candidates) {
    const full = simplify([s.p, ...c, e.p]);
    const b = bends(full);
    const l = length(full);
    if (best && !(b < bestBends || (b === bestBends && l < bestLength))) continue;
    if (!clear(c, obstacles)) continue;
    best = full;
    bestBends = b;
    bestLength = l;
  }
  if (best) return best;
  // Round the outside: up over everything (or down under it), then across and in.
  const all = obstacles.reduce((a, o) => ({ top: Math.min(a.top, o.y), bottom: Math.max(a.bottom, o.y + o.h) }), { top: Infinity, bottom: -Infinity });
  const over = all.top - CLEARANCE;
  return simplify([s.p, s1, { x: s1.x, y: over }, { x: e1.x, y: over }, e1, e.p]);
}

function length(pts: readonly Point[]): number {
  let n = 0;
  for (let i = 0; i < pts.length - 1; i++) n += Math.abs(pt(pts, i + 1).x - pt(pts, i).x) + Math.abs(pt(pts, i + 1).y - pt(pts, i).y);
  return n;
}

/** Candidate x's for a vertical run: the midpoint, and just outside every obstacle's side. */
function channelsX(a: Point, b: Point, obstacles: readonly Box[]): number[] {
  const xs = [(a.x + b.x) / 2, a.x, b.x];
  for (const o of obstacles) xs.push(o.x - 1, o.x + o.w + 1);
  return xs;
}

function channelsY(a: Point, b: Point, obstacles: readonly Box[]): number[] {
  const ys = [(a.y + b.y) / 2, a.y, b.y];
  for (const o of obstacles) ys.push(o.y - 1, o.y + o.h + 1);
  return ys;
}

/** The low-zoom connector: centre to centre, cut where the line leaves the source and meets the target. */
export function straight(src: Box, dst: Box): Point[] {
  const a = centre(src);
  const b = centre(dst);
  return [edgeHit(src, a, b), edgeHit(dst, b, a)];
}

/** Where the ray from `c` (inside `box`) towards `toward` leaves the box. */
function edgeHit(box: Box, c: Point, toward: Point): Point {
  const dx = toward.x - c.x;
  const dy = toward.y - c.y;
  if (dx === 0 && dy === 0) return c;
  const tx = dx === 0 ? Infinity : box.w / 2 / Math.abs(dx);
  const ty = dy === 0 ? Infinity : box.h / 2 / Math.abs(dy);
  const t = Math.min(tx, ty);
  return { x: c.x + dx * t, y: c.y + dy * t };
}

/**
 * Bundles parallel connectors: interior segments that run along the same line and overlap are spread BUNDLE_GAP apart,
 * centred on that line. The ends stay on their dots. Returns new routes, in the same order.
 */
export function bundle(routes: readonly (readonly Point[])[]): Point[][] {
  const out = routes.map((r) => r.map((p) => ({ ...p })));
  interface Seg {
    r: number;
    i: number;
    vertical: boolean;
    at: number;
    lo: number;
    hi: number;
  }
  const segs: Seg[] = [];
  out.forEach((r, ri) => {
    for (let i = 1; i < r.length - 2; i++) {
      const a = pt(r, i);
      const b = pt(r, i + 1);
      const vertical = Math.abs(a.x - b.x) < 0.5;
      if (!vertical && Math.abs(a.y - b.y) >= 0.5) continue;
      segs.push(
        vertical
          ? { r: ri, i, vertical, at: a.x, lo: Math.min(a.y, b.y), hi: Math.max(a.y, b.y) }
          : { r: ri, i, vertical, at: a.y, lo: Math.min(a.x, b.x), hi: Math.max(a.x, b.x) },
      );
    }
  });
  // Segments on the same line are within half a pixel of each other: bucketed by direction and whole pixel, a
  // segment's neighbours are in its bucket or the two beside it (in segment order, which sets each one's offset).
  const buckets = new Map<string, number[]>();
  const bucketKey = (vertical: boolean, px: number) => `${vertical ? "v" : "h"}${px}`;
  segs.forEach((g, k) => {
    const key = bucketKey(g.vertical, Math.floor(g.at));
    const list = buckets.get(key);
    if (list) list.push(k);
    else buckets.set(key, [k]);
  });
  const done = new Set<Seg>();
  for (const s of segs) {
    if (done.has(s)) continue;
    const px = Math.floor(s.at);
    const near = [px - 1, px, px + 1].flatMap((n) => buckets.get(bucketKey(s.vertical, n)) ?? []).sort((a, b) => a - b);
    const group = near
      .map((k) => segs[k] as Seg)
      .filter((t) => !done.has(t) && t.vertical === s.vertical && Math.abs(t.at - s.at) < 0.5 && t.r !== s.r && t.lo < s.hi && t.hi > s.lo);
    if (!group.length) continue;
    const all = [s, ...group];
    all.forEach((g, k) => {
      done.add(g);
      const off = (k - (all.length - 1) / 2) * BUNDLE_GAP;
      const r = pt(out, g.r);
      for (const p of [pt(r, g.i), pt(r, g.i + 1)]) {
        if (g.vertical) p.x += off;
        else p.y += off;
      }
    });
  }
  return out;
}

/** The SVG path of a route with CORNER-radius corners (each corner no rounder than half its shorter segment). */
export function pathD(pts: readonly Point[], radius: number = CORNER): string {
  if (pts.length < 2) return "";
  const f = (n: number) => Math.round(n * 100) / 100;
  let d = `M${f(pt(pts, 0).x)} ${f(pt(pts, 0).y)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pt(pts, i);
    const a = pt(pts, i - 1);
    const b = pt(pts, i + 1);
    const la = Math.hypot(p.x - a.x, p.y - a.y);
    const lb = Math.hypot(b.x - p.x, b.y - p.y);
    const r = Math.min(radius, la / 2, lb / 2);
    const p0 = { x: p.x + ((a.x - p.x) / (la || 1)) * r, y: p.y + ((a.y - p.y) / (la || 1)) * r };
    const p1 = { x: p.x + ((b.x - p.x) / (lb || 1)) * r, y: p.y + ((b.y - p.y) / (lb || 1)) * r };
    d += ` L${f(p0.x)} ${f(p0.y)} Q${f(p.x)} ${f(p.y)} ${f(p1.x)} ${f(p1.y)}`;
  }
  const last = pt(pts, pts.length - 1);
  return `${d} L${f(last.x)} ${f(last.y)}`;
}

/** Where the label pill's centre sits: the middle of the route's longest segment (FR-13). */
export function labelAt(pts: readonly Point[]): Point {
  let best = 0;
  let at: Point = pts[0] ?? { x: 0, y: 0 };
  for (let i = 0; i < pts.length - 1; i++) {
    const l = Math.hypot(pt(pts, i + 1).x - pt(pts, i).x, pt(pts, i + 1).y - pt(pts, i).y);
    if (l > best) {
      best = l;
      at = { x: (pt(pts, i).x + pt(pts, i + 1).x) / 2, y: (pt(pts, i).y + pt(pts, i + 1).y) / 2 };
    }
  }
  return at;
}

/** Hidden connectors (code links can only be hidden, never deleted): the visible ones, and the set after a hide or a restore. */
export function visibleConnectors<C extends Pick<Connector, "id">>(all: readonly C[], hidden: ReadonlySet<string>): C[] {
  return all.filter((c) => !hidden.has(c.id));
}

/** What the canvas draws for one connector: its route, its SVG path and where its label sits. */
export interface ConnectorLayout {
  id: string;
  from: string;
  to: string;
  /** The kind when the engine found it; null for an arrow the document only orders (a flow step), drawn plain and unlabelled. */
  kind: ConnectorKind | null;
  text: string;
  /** Where the link is in the code, for the popover's From and Go to source; null for a seen link or a flow step. */
  source: { file: string; line: number } | null;
  points: Point[];
  d: string;
  label: Point;
}

/** An arrow of the canvas document, with the connector fields the engine adds when it found the link (#314). */
export interface ConnectorInput {
  from: string;
  to: string;
  kind?: ConnectorKind;
  text?: string;
  at?: Connector["at"];
  source?: Connector["source"];
}

/**
 * Every connector's route, round every frame and bundled with its neighbours (FR-12). Below 15% zoom (`straightLines`)
 * each is straight, frame to frame, and nothing is bundled. Arrows whose frames are gone are left out. `headerRoom` is
 * how tall the headers are in canvas px at this zoom (they keep their size on screen, so they grow as the canvas
 * shrinks): routes stay clear of them and enter a top edge above them.
 */
export function layoutConnectors(
  frames: readonly (Box & { id: string })[],
  arrows: readonly ConnectorInput[],
  straightLines = false,
  headerRoom: number = HEADER_ROOM,
): ConnectorLayout[] {
  const byId = new Map(frames.map((f) => [f.id, f]));
  const obstacles = straightLines ? [] : obstaclesOf(frames, headerRoom);
  const kept: { a: ConnectorInput; pts: Point[] }[] = [];
  for (const a of arrows) {
    const src = byId.get(a.from);
    const dst = byId.get(a.to);
    if (!src || !dst || src === dst) continue;
    kept.push({ a, pts: straightLines ? straight(src, dst) : routeRound(src, dst, obstacles, headerRoom, a.at) });
  }
  const routes = straightLines ? kept.map((k) => k.pts) : bundle(kept.map((k) => k.pts));
  return kept.map(({ a }, i) => {
    const points = routes[i] ?? [];
    return {
      // The kind keeps a found link apart from the flow step between the same two frames (both can be drawn).
      id: `${a.from}>${a.to}${a.kind ? `~${a.kind}` : ""}${a.text ? `:${a.text}` : ""}`,
      from: a.from,
      to: a.to,
      kind: a.kind ?? null,
      text: a.text ?? "",
      source: a.source ?? null,
      points,
      d: pathD(points, straightLines ? 0 : CORNER),
      label: labelAt(points),
    };
  });
}

/** The distance from `p` to the segment from `a` to `b`. */
function toSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * The connector whose line is nearest `p` (canvas px): bundled connectors run BUNDLE_GAP apart, much closer than a hit stroke is wide, so the pointer picks the line
 * it is nearest rather than whichever was drawn last. A tie goes to the first in `layouts`.
 */
export function nearestConnector(layouts: readonly Pick<ConnectorLayout, "id" | "points">[], p: Point): string | null {
  let best: string | null = null;
  let bestD = Number.POSITIVE_INFINITY;
  for (const c of layouts) {
    for (let i = 1; i < c.points.length; i++) {
      const d = toSegment(p, pt(c.points, i - 1), pt(c.points, i));
      if (d < bestD) {
        bestD = d;
        best = c.id;
      }
    }
  }
  return best;
}
