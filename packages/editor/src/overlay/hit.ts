/**
 * Hit-testing on a frame's cached box tree (master doc › E06 Overlay, OV-1: "hit-tested from a cached box tree, never
 * a DOM walk per move"). The in-frame overlay answers `inspa:get-boxes` with every visible stamped element in
 * document order, outer before inner; `buildTree` turns that pre-order list into a tree by containment, once per
 * answer, and every pointer move after that is arithmetic on it. Pure, so it is unit tested directly.
 */
import type { MarkBox } from "@inspa/protocol";
import type { ElementRef } from "./selection.js";
import { plainName } from "../inspector/context.js";
import { placeTag, type TagAvoid } from "../selectionBar/barModel.js";

/** One element of a frame, with its place in the tree. Coordinates are the frame's viewport CSS px. */
export interface BoxNode {
  /** Its index in the tree's `nodes` (document order). */
  i: number;
  box: MarkBox;
  parent: number | null;
  children: number[];
}

export interface BoxTree {
  nodes: BoxNode[];
  roots: number[];
}

export const EMPTY_TREE: BoxTree = { nodes: [], roots: [] };

function contains(o: MarkBox, b: MarkBox): boolean {
  return b.x >= o.x - 0.5 && b.y >= o.y - 0.5 && b.x + b.width <= o.x + o.width + 0.5 && b.y + b.height <= o.y + o.height + 0.5;
}

/**
 * The tree of a pre-order box list: a box's parent is the nearest open box before it that contains it. The DOM parent
 * of an element that overflows its parent is not known from rects alone, so such an element hangs from the nearest box
 * that does hold it.
 */
export function buildTree(boxes: readonly MarkBox[]): BoxTree {
  const nodes: BoxNode[] = [];
  const roots: number[] = [];
  const open: number[] = [];
  boxes.forEach((box, i) => {
    while (open.length && !contains(nodes[open[open.length - 1]!]!.box, box)) open.pop();
    const parent = open.length ? open[open.length - 1]! : null;
    nodes.push({ i, box, parent, children: [] });
    if (parent === null) roots.push(i);
    else nodes[parent]!.children.push(i);
    open.push(i);
  });
  return { nodes, roots };
}

function inside(b: MarkBox, x: number, y: number): boolean {
  return x >= b.x && y >= b.y && x < b.x + b.width && y < b.y + b.height;
}

const fileOf = (src: string) => src.replace(/:\d+(?::\d+)?$/, "");

/**
 * A component instance's root: the element carries the place it is used (`data-inspa-usage`), or it is the outermost
 * element written in its component (as a StatusPill's span is inside InvoiceTable's td). What a page puts inside another
 * component (`<Main><h1>`) is not one: the component around it is used in the file it is written in.
 */
export function isInstance(tree: BoxTree, n: BoxNode): boolean {
  if (n.box.usage) return true;
  // A lower-case name is a plain function that returns JSX (a table column's `cell`), not a component.
  if (!n.box.component || /^[a-z]/.test(n.box.component)) return false;
  const file = fileOf(n.box.src);
  for (let p = up(tree, n); p; p = up(tree, p)) if (p.box.component === n.box.component || (p.box.usage && fileOf(p.box.usage) === file)) return false;
  return true;
}

const up = (tree: BoxTree, n: BoxNode): BoxNode | null => (n.parent === null ? null : tree.nodes[n.parent]!);

const INLINE = /^(span|b|strong|em|i|small|kbd|code|sup|sub|mark|svg)$/;
const TEXT_BLOCK = /^(h[1-6]|p|label|dt|dd|summary|blockquote|figcaption|legend)$/;
const DRAWN = /^(path|g|circle|rect|line|polyline|polygon|ellipse|use|defs)$/;
const CONTROL = /^(button|select|textarea|input)$/;
/** A component this low that holds only words and icons is one thing (a pill, a tag). */
const PILL_PX = 40;

/**
 * What someone means by a click whose deepest element is `at`: the button or link, not its label; the icon, not its
 * path; the heading, cell or pill they pointed at; and over empty space inside a component, that component.
 */
function meant(tree: BoxTree, at: BoxNode): BoxNode {
  let control: BoxNode | null = null;
  let icon: BoxNode | null = null;
  let words = true;
  for (let n: BoxNode | null = at; n; n = up(tree, n)) {
    if (n.box.tag === "svg") icon = n;
    if (CONTROL.test(n.box.tag) || (n.box.tag === "a" && (words || n === at))) control = n;
    // In a link round a whole card, the heading or picture is its own thing.
    if (!INLINE.test(n.box.tag) && !DRAWN.test(n.box.tag)) words = false;
  }
  if (control) return control;
  if (icon) return icon;
  if (at.children.length) {
    for (let n: BoxNode | null = at; n && n.box.component === at.box.component; n = up(tree, n)) if (isInstance(tree, n)) return n;
    return at;
  }
  let to = at;
  for (let p = up(tree, to); p && INLINE.test(to.box.tag); p = up(tree, to)) {
    const same = p.box.width - to.box.width < 1 && p.box.height - to.box.height < 1;
    if (isInstance(tree, to) && !same) break;
    if (!INLINE.test(p.box.tag) && !TEXT_BLOCK.test(p.box.tag) && !(p.box.height <= PILL_PX && isInstance(tree, p) && p.box.component === to.box.component))
      break;
    to = p;
  }
  return to;
}

/** Whether node `a` is node `b` or holds it. */
export function holds(tree: BoxTree, a: number, b: number): boolean {
  for (let n: BoxNode | null = tree.nodes[b] ?? null; n; n = up(tree, n)) if (n.i === a) return true;
  return false;
}

/** One step from `from` towards `at` inside it: the next component on the way, else the element pointed at (an icon whole). */
function stepIn(tree: BoxTree, from: BoxNode, at: BoxNode): BoxNode {
  const path: BoxNode[] = [];
  for (let n: BoxNode | null = at; n && n !== from; n = up(tree, n)) path.unshift(n);
  const svg = path.findIndex((n) => n.box.tag === "svg");
  if (svg >= 0) path.length = svg + 1;
  return path.find((n) => isInstance(tree, n)) ?? path[path.length - 1] ?? from;
}

/**
 * What a plain click on `at` picks while `from` is selected, as in Figma: nothing selected round it, what a click there
 * means (`meant`). With the selection holding the point, the click goes into it: the next component inside it, or the
 * element itself, so each click reaches one level further. With the selection beside the point in the same thing (the
 * label of a button whose icon is clicked), the one beside it is picked, not the whole thing again.
 */
export function pick(tree: BoxTree, at: BoxNode, from: number | null): BoxNode {
  const to = meant(tree, at);
  if (from === null || !holds(tree, to.i, from)) return to;
  let shared = tree.nodes[from]!;
  while (!holds(tree, shared.i, at.i)) shared = up(tree, shared)!;
  if (shared === at || (shared.i === from && shared.box.tag === "svg")) return shared;
  return stepIn(tree, shared, at);
}

/** Page furniture with nothing of its own at the point: a click there is a click on the screen, not on the app round the page. */
export function isBlank(n: BoxNode): boolean {
  const { tag, height } = n.box;
  if (CONTROL.test(tag) || TEXT_BLOCK.test(tag) || tag === "a" || tag === "svg" || tag === "img") return false;
  return n.children.length > 0 || height > PILL_PX;
}

/** The element under (x, y): the deepest one with `deep` (⌘ held), else what a click there picks while `from` is selected. */
export function hitTest(tree: BoxTree, x: number, y: number, deep = false, from: number | null = null): BoxNode | null {
  let at: BoxNode | null = null;
  let level = tree.roots;
  for (;;) {
    let next: BoxNode | null = null;
    // The last child under the point is the one drawn on top (later in document order).
    for (let k = level.length - 1; k >= 0; k--) {
      const n = tree.nodes[level[k]!]!;
      if (inside(n.box, x, y)) {
        next = n;
        break;
      }
    }
    if (!next) break;
    at = next;
    level = next.children;
  }
  return !at || deep ? at : pick(tree, at, from);
}

/** ⇧↵: the parent. */
export function parentOf(tree: BoxTree, i: number): number | null {
  return tree.nodes[i]?.parent ?? null;
}

/** ↵: the first child. */
export function childOf(tree: BoxTree, i: number): number | null {
  return tree.nodes[i]?.children[0] ?? null;
}

/** Tab and ⇧Tab: the next or previous sibling, wrapping round. */
export function siblingOf(tree: BoxTree, i: number, dir: 1 | -1): number | null {
  const n = tree.nodes[i];
  if (!n) return null;
  const level = n.parent === null ? tree.roots : tree.nodes[n.parent]!.children;
  if (level.length < 2) return null;
  const k = level.indexOf(i);
  return level[(k + dir + level.length) % level.length]!;
}

/** Every element written at the same place as `i` (⌘⇧A, "Select all like this"), in document order. */
export function sameSource(tree: BoxTree, i: number): number[] {
  const src = tree.nodes[i]?.box.src;
  return src ? tree.nodes.filter((n) => n.box.src === src).map((n) => n.i) : [];
}

/** The name the chip shows, as the code has it: the component for an instance, else the tag. */
export function nameOf(tree: BoxTree, n: BoxNode): string {
  return isInstance(tree, n) && n.box.component ? n.box.component : n.box.tag;
}

/** The plain word for an element whose component's name says how it is built, not what it is: an icon, a TooltipTrigger's link. */
function labelFor(name: string, tag: string): string | null {
  if (tag === "svg") return "Icon";
  return /(Trigger|Slot|Primitive|Root|Wrapper|^Component|^Comp|^Anonymous)$/.test(name) ? plainName(tag, false) : null;
}

/** Text and table cells: their size follows their content and their table, so they get no handles (V3-03 › Handles). */
const NO_HANDLES = /^(p|h[1-6]|span|a|label|li|strong|em|small|b|i|code|blockquote|figcaption|legend|dt|dd|td|th|caption)$/i;
/** Elements whose size is set by their content even when they are inline (an image, a field, an embed). */
const REPLACED_TAGS = /^(img|svg|video|canvas|iframe|input|textarea|select|picture|object|embed)$/i;

/**
 * V3-03 T-SEL-04 (OV-6, OV-7): corner handles only on boxes that can size: a box, a component, a shape, the frame's
 * root. Never on text or a table cell, and never on what can't be sized at all (display contents or none, or inline
 * unless replaced: OV-2).
 */
export function hasHandles(el: { name: string; isComponent: boolean }, styles: Readonly<Record<string, string>> | undefined): boolean {
  const display = (styles?.display ?? "").trim();
  if (display === "contents" || display === "none") return false;
  if (!el.isComponent && NO_HANDLES.test(el.name)) return false;
  return display !== "inline" || (!el.isComponent && REPLACED_TAGS.test(el.name));
}

/** A selection this close (screen px) to its frame's top wears its tab inside the ring (V3-03 › Name tab). */
export const TUCK_PX = 26;

/**
 * OV-3: where the chip goes. Above the box (its bottom `gap` px over the box's top); below the box when there is no
 * room above inside the canvas (`top` is the canvas's top edge in the same coordinates). With `frameTop` (the frame's
 * top on screen), a box within TUCK_PX of it takes the chip inside, 4 px down, so the header lane stays clear. With
 * `typing` (OV-9) the chip never goes inside: where it would, or where there is no room above, it goes below the box and
 * below the selection bar, so it never covers the text being typed.
 */
export function chipPlacement(
  box: { y: number; height: number },
  chipHeight: number,
  top = 0,
  gap = 4,
  frameTop?: number,
  typing?: TypingChip,
  avoid?: ChipAvoid,
): { y: number; below: boolean; inside?: boolean; x?: number } {
  // V3-02 / V3-03: the frame's header lane is never covered. A selection whose top is within TUCK_PX of its frame's top
  // wears the tab inside its ring instead of above it, in the header lane.
  const tuck = frameTop !== undefined && box.y - frameTop < TUCK_PX;
  const above = box.y - gap - chipHeight;
  if (!tuck && above >= top) return { y: above, below: false };
  // OV-9: while its text is typed into, the chip never sits on the box (that would hide the words being typed): with no
  // room above it goes below, under the selection bar when the bar is below the box too.
  if (typing) return { y: box.y + box.height + (typing.barBelow ? BAR_GAP + typing.barHeight : 0) + gap, below: true };
  // #1793: the one tab rule (selectionBar/barModel placeTag): inside a corner that covers none of the element's own
  // text, else below it (under the bar), so "Invoices" stays readable while PageHeader is selected.
  if (avoid) {
    const p = placeTag(
      { x: avoid.x, y: box.y, w: avoid.width, h: box.height },
      { w: avoid.chipWidth, h: chipHeight },
      { ...avoid, top, gap, ...(frameTop !== undefined ? { frameTop } : {}) },
    );
    if (p.side === "below") return { y: p.y, x: p.x, below: true };
    return { y: p.y, x: p.x, below: false, ...(p.side === "above" ? {} : { inside: true }) };
  }
  if (tuck) return { y: box.y + 4, below: false, inside: true };
  return { y: box.y + box.height + gap, below: true };
}

/** #1793: what the chip needs to keep off the selected element's own text: its box's x and width, the chip's width. */
export interface ChipAvoid extends TagAvoid {
  x: number;
  width: number;
  chipWidth: number;
}

/** The selection bar's gap under the box (V3-03: "Bar 8 px BELOW"; GAP in selectionBar/barModel.ts). */
export const BAR_GAP = 8;

/** OV-9: the chip is placed for typing; the selection bar, while typing, is `barHeight` tall and below the box or not. */
export interface TypingChip {
  barBelow: boolean;
  barHeight: number;
}

/** Node `i` of `frameId`'s tree as a selectable element: its source, which of the elements written there it is, its box and name. */
export function refOf(frameId: string, tree: BoxTree, i: number): ElementRef {
  const n = tree.nodes[i]!;
  const b = n.box;
  let nth = 0;
  for (let k = 0; k < i; k++) if (tree.nodes[k]!.box.src === b.src) nth++;
  const name = nameOf(tree, n);
  const isComponent = isInstance(tree, n);
  const label = isComponent ? labelFor(name, b.tag) : null;
  return {
    frameId,
    src: b.src,
    nth,
    box: { x: b.x, y: b.y, width: b.width, height: b.height },
    name,
    isComponent,
    ...(label ? { label } : {}),
    ...(b.usage ? { usage: b.usage } : {}),
  };
}
