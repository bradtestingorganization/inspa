/**
 * OV-5 Measure (master doc › E06 Overlay): hold ⌥ with something selected, and pink lines run from the selection to
 * the hovered element, or to its parent's edges when nothing else is hovered. Labels show px, then the token when the
 * distance equals one ("12 · space-3").
 *
 * Everything here is in the frame's own CSS px, read from the cached box tree (hit.ts), never from the DOM, so a token
 * matches the real distance whatever the zoom; Measure.tsx projects the lines to the screen only to draw them. The
 * distance math is the overlay's (`measureBoxes`, `@inspa/overlay/measure`), which the host runs through
 * `OverlayCommands.measure` with the project's spacing scale: nothing here re-implements it. Pure, so it is unit tested.
 */
import type { BoxTree } from "./hit.js";
import type { OverlayRect, OverlayRedline } from "./commands.js";
import type { ElementRef } from "./selection.js";

/** What Measure needs to know to draw anything. */
export interface MeasureInput {
  /** ⌥ is held (useMeasureKeys). */
  alt: boolean;
  /** Simple has no Measure (SY-3: "Outline and a plain name"). */
  simple: boolean;
  /** Interact mode gives the app the pointer: no Measure. */
  interact: boolean;
  selection: readonly ElementRef[];
}

/** Measure is on: ⌥ held, one element selected, not in Simple or Interact. */
export function measuring(s: MeasureInput): boolean {
  return s.alt && !s.simple && !s.interact && s.selection.length === 1;
}

const rectOf = (b: { x: number; y: number; width: number; height: number }): OverlayRect => ({ left: b.x, top: b.y, width: b.width, height: b.height });

/** The tree node written at `src` that is the `nth` there (an `ElementRef`'s identity), or -1. */
export function nodeIndex(tree: BoxTree, src: string, nth: number): number {
  let k = 0;
  for (const n of tree.nodes) {
    if (n.box.src !== src) continue;
    if (k === nth) return n.i;
    k++;
  }
  return -1;
}

const same = (a: ElementRef, b: ElementRef) => a.frameId === b.frameId && a.src === b.src && a.nth === b.nth;

/**
 * The two boxes to measure between, in the frame's CSS px: the selection, and the hovered element when it is another
 * element in the same frame, else the selection's parent in the box tree (its edges give the insets). Null when there
 * is nothing to measure to (a root element with nothing hovered, or the tree is not there yet).
 */
export function measurePair(tree: BoxTree | undefined, selected: ElementRef, hover: ElementRef | null): { from: OverlayRect; to: OverlayRect } | null {
  const from = rectOf(selected.box);
  if (hover && hover.frameId === selected.frameId && !same(hover, selected)) return { from, to: rectOf(hover.box) };
  if (!tree) return null;
  const i = nodeIndex(tree, selected.src, selected.nth);
  const parent = i >= 0 ? tree.nodes[i]!.parent : null;
  if (parent === null) return null;
  return { from, to: rectOf(tree.nodes[parent]!.box) };
}

/** A token's name as the board writes it: `--space-3` → `space-3`. */
export function tokenName(token: string): string {
  return token.replace(/^--/, "");
}

/** "12 · space-3" when the distance equals a token, else "12" (px, rounded to at most 2 decimals). */
export function measureLabel(line: Pick<OverlayRedline, "px" | "token">): string {
  const px = String(Math.round(line.px * 100) / 100);
  return line.token ? `${px} · ${tokenName(line.token)}` : px;
}

/** The camera and a frame's place on the canvas: enough to put a frame px on the screen. */
export interface Projection {
  camera: { x: number; y: number; zoom: number };
  frame: { x: number; y: number };
}

/** A line's two ends on the screen (the overlay layer's px). */
export function lineOnScreen(l: Pick<OverlayRedline, "x1" | "y1" | "x2" | "y2">, p: Projection): { x1: number; y1: number; x2: number; y2: number } {
  const { x, y, zoom } = p.camera;
  const sx = (v: number) => x + (p.frame.x + v) * zoom;
  const sy = (v: number) => y + (p.frame.y + v) * zoom;
  return { x1: sx(l.x1), y1: sy(l.y1), x2: sx(l.x2), y2: sy(l.y2) };
}
