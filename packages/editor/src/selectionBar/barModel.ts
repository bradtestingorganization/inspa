/**
 * The selection bar's pure parts (master doc › E16 Draw, DR-12 "Click a component: a bar that follows it"): where the
 * bar sits, which controls a kind of layer gets, and the keys inside it. No DOM, so all of it tests without one.
 */
import { isSafeHref, type Layer } from "@inspa/protocol";

export type BarKind = "text" | "box" | "component" | "shape" | "path" | "multi";

export type ControlId =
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
  | "lock"
  | "comment"
  | "more";

/** The pill sits this far above the selection, at screen size. */
export const GAP = 8;
/** Less than this much room above the selection and the bar goes below it. */
export const FLIP_BELOW = 44;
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
}

const meets = (a: Rect, b: Rect) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/**
 * The bar's top-left, in the canvas's own screen px. `anchor` is the selection's box on screen. The bar sits 8 px above
 * it, centred; below it when there is less than 44 px above (or, given the safe area, when above would leave it); and
 * never on the frame's header lane (V3-02 T-CV-03, T-CV-06): where above would cover the header, it goes below. x is
 * clamped to the frame's visible width and the safe area, then kept inside the window. (V3-03 moves the default below
 * the selection with the rest of its selection model, part 3 of #1089.)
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
  // y: above by default; below with no room above (under 44 px, or out of the safe area when one is given), or where
  // above would land on the frame's header lane.
  const belowY = anchor.y + anchor.h + GAP;
  const aboveY = anchor.y - GAP - bar.h;
  const onHeader = (y: number) => !!opts.header && meets({ x, y, w: bar.w, h: bar.h }, opts.header);
  let below = anchor.y < FLIP_BELOW || (!!opts.safe && aboveY < safe.top) || onHeader(aboveY);
  let y = below ? belowY : aboveY;
  // Nowhere outside the selection: stay on screen (and inside the safe area) over the selection's lower part.
  y = Math.max(EDGE, Math.min(y, Math.max(EDGE, Math.min(safe.bottom, win.h - EDGE) - bar.h)));
  if (onHeader(y) && opts.header) {
    y = opts.header.y + opts.header.h + GAP;
    below = true;
  }
  return { x, y, below, clamped: x !== wantX, visible: zoom >= MIN_ZOOM };
}

/** Under the bar's top-left edge: the blue name tag sits on the selection's top-left, under the bar when the bar is above. */
export function tagPlacement(anchor: Rect, tag: { h: number }, below: boolean): { x: number; y: number } {
  return { x: anchor.x, y: below ? anchor.y - tag.h - 2 : anchor.y };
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
 * The bar's controls, in order. It always starts with the style picker (a group of layers has "3 layers" instead), then
 * Select parent when there is one, then the controls for the kind, then Lock, Comment and the menu. No Ask: prompting
 * stays in the composer.
 */
export function controlsFor(kind: BarKind, opts: { hasParent: boolean; rectangle?: boolean } = { hasParent: false }): ControlId[] {
  const head: ControlId[] = kind === "multi" ? ["count"] : ["style"];
  if (opts.hasParent) head.push("parent");
  const tail: ControlId[] = ["lock", "comment", "more"];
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
