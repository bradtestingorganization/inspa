/**
 * The selection bar's pure parts (master doc › E16 Draw, DR-12 "Click a component: a bar that follows it"): where the
 * bar sits, which controls a kind of layer gets, and the keys inside it. No DOM, so all of it tests without one.
 */
import { isSafeHref, type Layer } from "@inspa/protocol";

export type BarKind = "text" | "box" | "component" | "shape" | "path" | "multi";

export type ControlId =
  | "likeCount"
  | "justThisOne"
  | "style"
  | "parent"
  | "textColor"
  | "bold"
  | "italic"
  | "underline"
  | "link"
  | "list"
  | "align"
  | "fill"
  | "layout"
  | "radius"
  | "padding"
  | "variant"
  | "stroke"
  | "weight"
  | "boolean"
  | "count"
  | "alignMany"
  | "stack"
  | "wrap"
  | "ask"
  | "done"
  | "lock"
  | "comment"
  | "more";

/** The bar sits this far below (or above) the selection, at screen size. */
export const GAP = 8;
/** Keep this far from the window's edge. */
export const EDGE = 8;
/** Under this zoom the bar is not drawn. */
export const MIN_ZOOM = 0.15;
/** It comes back this long after a drag, resize, draw or typing ends. */
export const RETURN_MS = 150;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Placement {
  x: number;
  y: number;
  /** Below the selection (no room above). */
  below: boolean;
  /** Pulled in from the window's edge. */
  clamped: boolean;
  visible: boolean;
}

/** The canvas's safe area as edges in screen px (V3-02): the bar stays inside it. */
export interface SafeRect {
  top: number;
  left: number;
  right: number;
  bottom: number;
}

export interface PlaceOptions {
  /** The safe area's edges; the window less EDGE when omitted. */
  safe?: SafeRect;
  /** The frame's box on screen: the bar is centred and clamped to its visible width. */
  frame?: Rect;
  /** The frame's header lane on screen (V3-02): the bar never lands on it. */
  header?: Rect;
  /** Every other frame's name strip on screen (#1793): a drawn mark's bar never lands on one either. */
  headers?: readonly Rect[];
}

const meets = (a: Rect, b: Rect) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/**
 * The bar's top-left, in the canvas's own screen px (V3-03 › Anatomy, "Selection bar"; T-SEL-01). `anchor` is the
 * selection's box on screen. The bar sits 8 px BELOW it, centred; above only when below would cross the safe area's
 * bottom and above fits under its top; never on the frame's header lane (V3-02 T-CV-03, T-CV-06). With room on neither
 * side it stays inside the safe area over the selection's lower part. x is centred, clamped to the frame's visible
 * width and the safe area, then kept inside the window.
 */
export function placeBar(anchor: Rect, bar: { w: number; h: number }, win: { w: number; h: number }, zoom: number, opts: PlaceOptions = {}): Placement {
  const safe = opts.safe ?? { top: EDGE, left: EDGE, right: win.w - EDGE, bottom: win.h - EDGE };
  // x: centred on the selection, then inside the frame's visible width (when it is wide enough), the safe area and the window.
  const wantX = anchor.x + anchor.w / 2 - bar.w / 2;
  let lo = safe.left;
  let hi = safe.right - bar.w;
  if (opts.frame && opts.frame.w >= bar.w) {
    lo = Math.max(lo, opts.frame.x);
    hi = Math.min(hi, opts.frame.x + opts.frame.w - bar.w);
  }
  let x = Math.min(Math.max(wantX, lo), Math.max(lo, hi));
  x = Math.max(EDGE, Math.min(x, Math.max(EDGE, win.w - bar.w - EDGE)));
  // y: below; above only when below would leave the safe area and above fits (and is off the header lane).
  const bottom = Math.min(safe.bottom, win.h - EDGE);
  const belowY = anchor.y + anchor.h + GAP;
  const aboveY = anchor.y - GAP - bar.h;
  const lanes = [...(opts.header ? [opts.header] : []), ...(opts.headers ?? [])];
  const hitLane = (y: number) => lanes.find((l) => meets({ x, y, w: bar.w, h: bar.h }, l));
  const onHeader = (y: number) => !!hitLane(y);
  const fitsBelow = belowY + bar.h <= bottom;
  const fitsAbove = aboveY >= Math.max(safe.top, EDGE) && !onHeader(aboveY);
  let below = fitsBelow || !fitsAbove;
  let y = below ? belowY : aboveY;
  // Nowhere outside the selection: stay on screen (and inside the safe area) over the selection's lower part.
  y = Math.max(EDGE, Math.min(y, Math.max(EDGE, bottom - bar.h)));
  const lane = hitLane(y);
  if (lane) {
    // Above the strip when the bar was going above (or that clears it), else just under it.
    const overY = lane.y - GAP - bar.h;
    if (!below && overY >= Math.max(safe.top, EDGE) && !hitLane(overY)) y = overY;
    else if (below && fitsAbove) {
      y = aboveY;
      below = false;
    } else {
      y = lane.y + lane.h + GAP;
      below = true;
    }
  }
  return { x, y, below, clamped: x !== wantX, visible: zoom >= MIN_ZOOM };
}

/** A ring whose top is this close (screen px) to its frame's top wears its tab inside (V3-03 › Name tab). */
export const TAB_TUCK = 26;

/**
 * The name tab (V3-03 › Name tab, T-SEL-02): fused to the ring's top-left, outside above it; inside it (4 px down) when
 * the ring's top is within TAB_TUCK of its frame's top (`frameTop`, on screen), so the frame's header lane stays clear.
 */
export function tagPlacement(anchor: Rect, tag: { h: number; w?: number }, frameTop?: number, avoid?: TagAvoid): { x: number; y: number; inside: boolean } {
  const p = placeTag(
    anchor,
    { w: tag.w ?? 0, h: tag.h },
    {
      ...avoid,
      ...(frameTop !== undefined ? { frameTop } : {}),
      gap: 0,
      top: Number.NEGATIVE_INFINITY,
    },
  );
  return { x: p.x, y: p.y, inside: p.side === "inside" || p.side === "inside-right" };
}

/** What a tab placed near the frame's top must stay off, besides the header lane (#1793). */
export interface TagAvoid {
  /** The selected element's own text (and icons) on screen: the tab never covers its first line. */
  text?: readonly Rect[];
  /** The selection bar on screen, when it is drawn: a tab below the selection never lands on it. */
  bar?: Rect;
  /** The lowest y the tab may reach (the canvas's safe bottom). */
  bottom?: number;
  /** The selection is its frame's root: its tab stays inside the ring's top-left (V3-03 T-SEL-06). */
  root?: boolean;
}

export interface TagOptions extends TagAvoid {
  /** The frame's top on screen: a ring within TAB_TUCK of it keeps its tab off the header lane. */
  frameTop?: number;
  /** The highest y the tab may reach (the canvas's top). */
  top?: number;
  /** Space between the ring and a tab outside it. */
  gap?: number;
}

export type TagSide = "above" | "inside" | "inside-right" | "below";

/**
 * The one placement rule for a selection's name tab, live or drawn (V3-03 › Name tab; #1793). Outside above the ring
 * normally. When that would sit on the frame's header lane (the ring's top within TAB_TUCK of the frame's top) or above
 * the canvas, it tries, in order: inside the ring's top-left, inside its top-right, and outside below it (under the
 * selection bar when the bar is below there too), taking the first that covers none of the element's own text and
 * stays on screen. A frame's root keeps the inside top-left (its text is the whole screen). Nothing fits: inside
 * top-left, as before.
 */
export function placeTag(anchor: Rect, tag: { w: number; h: number }, opts: TagOptions = {}): { x: number; y: number; side: TagSide } {
  const gap = opts.gap ?? 4;
  const top = opts.top ?? 0;
  const tuck = opts.frameTop !== undefined && anchor.y - opts.frameTop < TAB_TUCK;
  const aboveY = anchor.y - gap - tag.h;
  if (!tuck && aboveY >= top) return { x: anchor.x, y: aboveY, side: "above" };
  if (opts.root && tuck) return { x: anchor.x, y: anchor.y + 4, side: "inside" };
  const text = opts.text ?? [];
  const clear = (x: number, y: number) => !text.some((r) => meets({ x, y, w: tag.w, h: tag.h }, r));
  const candidates: { x: number; y: number; side: TagSide }[] = [];
  if (tuck) {
    candidates.push({ x: anchor.x, y: anchor.y + 4, side: "inside" });
    if (anchor.w >= tag.w + 8) candidates.push({ x: anchor.x + anchor.w - 4 - tag.w, y: anchor.y + 4, side: "inside-right" });
  }
  let belowY = anchor.y + anchor.h + gap;
  const bar = opts.bar;
  if (bar && bar.y >= anchor.y + anchor.h - 1 && meets({ x: anchor.x, y: belowY, w: tag.w, h: tag.h }, bar)) belowY = bar.y + bar.h + gap;
  const below = { x: anchor.x, y: belowY, side: "below" as const };
  const fitsBelow = opts.bottom === undefined || belowY + tag.h <= opts.bottom;
  for (const c of candidates) if (clear(c.x, c.y)) return c;
  if (fitsBelow) return below;
  // Nowhere clear: inside the top-left when tucked (off the header), else below the ring as before.
  return tuck ? { x: anchor.x, y: anchor.y + 4, side: "inside" } : below;
}

const TEXT_TAGS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "span",
  "a",
  "label",
  "li",
  "strong",
  "em",
  "small",
  "b",
  "i",
  "td",
  "th",
  "dt",
  "dd",
  "blockquote",
  "code",
  "figcaption",
  "legend",
]);
const SHAPE_TAGS = new Set(["img", "svg", "picture", "video", "canvas", "hr"]);

/** The kind of a live element, from what the overlay knows (its tag, or the component it is an instance of). */
export function kindOfElement(e: { name: string; isComponent: boolean }, count = 1): BarKind {
  if (count > 1) return "multi";
  if (e.isComponent) return "component";
  const tag = e.name.toLowerCase();
  return TEXT_TAGS.has(tag) ? "text" : SHAPE_TAGS.has(tag) ? "shape" : "box";
}

/** The kind of a drawn layer. A note is words, a pencil mark a path, an image a shape with no fill. */
export function kindOfLayer(l: Pick<Layer, "kind">, count = 1): BarKind {
  if (count > 1) return "multi";
  switch (l.kind) {
    case "text":
    case "note":
      return "text";
    case "frame":
      return "box";
    case "component":
      return "component";
    case "path":
    case "pencil":
      return "path";
    default:
      return "shape";
  }
}

/**
 * The bar's controls, in order (V3-03 Anatomy, T-SEL-02). A live element gets only the tail: its style is
 * the Design tab's. Never includes the element's own name (the tab has it). Tail is Ask, Comment, Lock, More. All-like-this mode shows count + Just this one;
 * in-place text editing shows Bold, Italic, Style, Done.
 */
export function controlsFor(
  kind: BarKind,
  opts: { hasParent?: boolean; rectangle?: boolean; allLike?: boolean; editingText?: boolean; live?: boolean } = {},
): ControlId[] {
  if (opts.allLike) return ["likeCount", "justThisOne"];
  if (opts.editingText) return ["bold", "italic", "style", "done"];
  const tail: ControlId[] = ["ask", "comment", "lock", "more"];
  // What is on a page is styled in the Design tab.
  if (opts.live) return kind === "multi" ? ["count", ...tail] : tail;
  const head: ControlId[] = [];
  if (kind === "multi") head.push("count");
  else if (kind === "text") head.push("style");
  if (opts.hasParent) head.push("parent");
  const mid: Record<BarKind, ControlId[]> = {
    text: ["textColor", "bold", "italic", "underline", "link", "list", "align"],
    box: ["textColor", "fill", "layout", "radius", "padding"],
    component: ["textColor", "variant"],
    shape: opts.rectangle ? ["fill", "stroke", "weight", "radius"] : ["fill", "stroke", "weight"],
    path: ["fill", "stroke", "weight", "boolean"],
    multi: ["alignMany", "stack", "wrap"],
  };
  return [...head, ...mid[kind], ...tail];
}

/** The Select parent button's words: "↑ Card". */
export const parentLabel = (name: string): string => `↑ ${name}`;

/** ⇧↑: select the parent. Not in a text field, and not with ⌘ ⌥ held. */
export function isParentKey(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): boolean {
  return e.key === "ArrowUp" && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
}

/** The roving tabindex: which control is next from `at` with Tab or ⇧Tab (null leaves the bar at its end). */
export function tabFrom(at: number, count: number, back: boolean): number | null {
  const to = at + (back ? -1 : 1);
  return to < 0 || to >= count ? null : to;
}

/** The type styles offered when the project names none: the system's own scale. */
export const FALLBACK_TYPE_STYLES = ["Display", "Heading", "Body", "Label", "Caption"] as const;

/** The six ways to align a group of layers inside their shared bounds. */
export const ALIGN_MANY = [
  { id: "left", label: "Align left" },
  { id: "hcenter", label: "Align centres" },
  { id: "right", label: "Align right" },
  { id: "top", label: "Align top" },
  { id: "vcenter", label: "Align middles" },
  { id: "bottom", label: "Align bottom" },
] as const;
export type AlignId = (typeof ALIGN_MANY)[number]["id"];

/** The box each layer would have after aligning: the shared bounds are the group's (same parent, so coordinates agree). */
export function alignBoxes(boxes: readonly { id: string; x: number; y: number; w: number; h: number }[], how: AlignId): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>();
  if (boxes.length < 2) return out;
  const x1 = Math.min(...boxes.map((b) => b.x));
  const y1 = Math.min(...boxes.map((b) => b.y));
  const x2 = Math.max(...boxes.map((b) => b.x + b.w));
  const y2 = Math.max(...boxes.map((b) => b.y + b.h));
  for (const b of boxes) {
    const x = how === "left" ? x1 : how === "right" ? x2 - b.w : how === "hcenter" ? (x1 + x2) / 2 - b.w / 2 : b.x;
    const y = how === "top" ? y1 : how === "bottom" ? y2 - b.h : how === "vcenter" ? (y1 + y2) / 2 - b.h / 2 : b.y;
    out.set(b.id, { x: Math.round(x), y: Math.round(y) });
  }
  return out;
}

/** The shared bounds of boxes. */
export function boundsOf(boxes: readonly Rect[]): Rect {
  const x1 = Math.min(...boxes.map((b) => b.x));
  const y1 = Math.min(...boxes.map((b) => b.y));
  return { x: x1, y: y1, w: Math.max(...boxes.map((b) => b.x + b.w)) - x1, h: Math.max(...boxes.map((b) => b.y + b.h)) - y1 };
}

/**
 * Whether a text control (Bold, Italic, Underline, Align, Link, List) is on, and why not when it is off. A drawn text
 * layer takes all six (whole-layer styling); a note takes none. A live element's style goes through the inspector's
 * write, but Link and List change its structure, which is code's.
 */
export function textControl(id: ControlId, o: { live: boolean; canWrite: boolean; layerKind?: Layer["kind"] }): { enabled: boolean; why?: string } {
  if (o.live) {
    if (id === "link" || id === "list") return { enabled: false, why: "Edit in code" };
    return o.canWrite ? { enabled: true } : { enabled: false, why: "Coming in the new editor" };
  }
  return o.layerKind === "text" ? { enabled: true } : { enabled: false, why: "Notes have no text styling" };
}

/** What is wrong with a typed link target, or null when it is fine (empty is fine: it removes the link). */
export const linkError = (v: string): string | null => (!v || isSafeHref(v) ? null : "Use https://…, mailto: or a relative path");
