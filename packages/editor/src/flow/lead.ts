/**
 * The hover lead (master doc › E05 Flow, FR-12 › Source): hovering a connector draws a dashed blue lead from its
 * source dot to the element that navigates, and outlines that element. The engine finds links statically, so it knows
 * the element's file and line but not where it is (engine #314: "the element's rect has to come from the overlay at
 * runtime"). This finds it among the frame's visible stamped elements (`inspa:boxes`), testable without a DOM.
 *
 * A link written in JSX (`<Link to="/invoices/1">`) is stamped at its own line: that box is the element. A link in a
 * nav list (`{ href: "/customers", label: "Customers" }`) is rendered elsewhere, by one JSX line for every item, so
 * the line can't say which; then the frame's layers tree (`inspa:tree`, which carries each element's text) picks the
 * one whose text is the link's. Anything less than one sure element draws no lead: never a wrong one.
 */
import type { LayerNode, MarkBox } from "@inspa/protocol";
import type { Box } from "../doc.js";
import type { Point } from "./connectors.js";

/** A `data-inspa-src` (`file:line:col`, or `file:line`) split into file and line; null when it has no line. */
export function parseSrc(src: string): { file: string; line: number } | null {
  const m = /^(.*?):(\d+)(?::\d+)?$/.exec(src);
  return m ? { file: m[1] as string, line: Number(m[2]) } : null;
}

/** Same file, whichever of the two is written from further up the tree (`src/a.tsx` and `a.tsx`, or `/abs/src/a.tsx`). */
export function sameFile(a: string, b: string): boolean {
  const x = a.replace(/\\/g, "/").replace(/^\.\//, "");
  const y = b.replace(/\\/g, "/").replace(/^\.\//, "");
  return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`);
}

/** Is `src` (or `usage`) written at `source`'s file and line? A column is ignored. */
function writtenAt(loc: string | undefined, source: { file: string; line: number }): boolean {
  const p = loc ? parseSrc(loc) : null;
  return !!p && p.line === source.line && sameFile(p.file, source.file);
}

function inFile(loc: string | undefined, file: string): boolean {
  const p = loc ? parseSrc(loc) : null;
  return !!p && sameFile(p.file, file);
}

const keyOf = (n: { src: string; usage?: string }) => `${n.src}|${n.usage ?? ""}`;

/** Every shown node of the tree in document order (outer before inner), each with its nearest shown ancestors. */
function flatten(nodes: readonly LayerNode[], out: { node: LayerNode; parent: number }[] = [], parent = -1) {
  for (const n of nodes) {
    if (n.hidden) continue;
    const at = out.length;
    out.push({ node: n, parent });
    flatten(n.children, out, at);
  }
  return out;
}

/** Text as the tree keeps it: whitespace collapsed, the first ~40 characters. */
const norm = (t: string) => t.replace(/\s+/g, " ").trim();

/**
 * The box of the element that navigates, from the frame's boxes (and its layers tree, for a link whose line is shared
 * or is not an element's), or null when it is not one sure element on the page.
 */
export function elementBoxFor(
  boxes: readonly MarkBox[],
  source: { file: string; line: number },
  text?: string,
  tree?: readonly LayerNode[],
): MarkBox | null {
  const exact = boxes.filter((b) => writtenAt(b.src, source) || writtenAt(b.usage, source));
  if (exact.length === 1) return exact[0] as MarkBox;
  if (!text || !tree) return null;
  const want = norm(text);
  if (!want) return null;
  const flat = flatten(tree);
  // The elements with the link's text: written at its line when that is an element's, else anywhere in its file.
  const near = (n: LayerNode) => (exact.length ? writtenAt(n.src, source) || writtenAt(n.usage, source) : inFile(n.src, source.file) || inFile(n.usage, source.file));
  // The tree keeps the first ~40 characters of an element's text.
  const says = (t: string | undefined) => {
    const s = t === undefined ? "" : norm(t);
    return !!s && (s === want || (s.length >= 40 && want.startsWith(s)));
  };
  const named = flat.map((f, i) => ({ ...f, i })).filter((f) => near(f.node) && says(f.node.text));
  // The innermost of them: a list item around the link has the link's text too.
  const inner = named.filter((f) => !named.some((g) => g.i !== f.i && hasAncestor(flat, g.i, f.i)));
  if (inner.length !== 1) return null;
  const hit = (inner[0] as (typeof inner)[number]).node;
  // Which of the elements written where it is: boxes and tree rows are both in document order, so the nth row with
  // its source is the nth box with it, when the two have as many (a box is only sent for a visible element).
  const rows = flat.filter((f) => keyOf(f.node) === keyOf(hit)).map((f) => f.node);
  const same = boxes.filter((b) => keyOf(b) === keyOf(hit));
  if (rows.length !== same.length) return null;
  return same[rows.indexOf(hit)] ?? null;
}

/** Is row `a` an ancestor of row `i`? */
function hasAncestor(flat: readonly { parent: number }[], i: number, a: number): boolean {
  for (let p = flat[i]?.parent ?? -1; p >= 0; p = flat[p]?.parent ?? -1) if (p === a) return true;
  return false;
}

/**
 * The element's box on the canvas: the frame's box plus the element's (in the frame's CSS px, like the overlay's
 * boxes), clipped to the frame. Null when nothing of it shows (scrolled out of the frame).
 */
export function elementOnCanvas(frame: Box, el: Pick<MarkBox, "x" | "y" | "width" | "height">): Box | null {
  const x0 = Math.max(0, el.x);
  const y0 = Math.max(0, el.y);
  const x1 = Math.min(frame.w, el.x + el.width);
  const y1 = Math.min(frame.h, el.y + el.height);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: frame.x + x0, y: frame.y + y0, w: x1 - x0, h: y1 - y0 };
}

/** The lead: from the source dot to the nearest point of the element's box. */
export function leadOf(dot: Point, el: Box): { from: Point; to: Point } {
  const to = { x: Math.min(el.x + el.w, Math.max(el.x, dot.x)), y: Math.min(el.y + el.h, Math.max(el.y, dot.y)) };
  return { from: dot, to };
}
