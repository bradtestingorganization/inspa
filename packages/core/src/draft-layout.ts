/**
 * Blank-canvas drafts, part 1 (#217, master doc › PANEL-Actions P0-7, gate test 5): a designer drops
 * library components anywhere in an empty draft, and {@link inferDraftLayout} turns that free
 * arrangement into a tree of flex rows/columns and grids whose gaps and padding are the project's
 * own spacing tokens. Pure: no files, no DOM. Writing the draft's code from the tree is part 2.
 *
 * The rules (also in `docs/drafts.md`, "Blank drafts"):
 * - Placements are split recursively: into bands stacked top to bottom (a `column`) where their
 *   vertical extents don't overlap, else into bands side by side (a `row`) where their horizontal
 *   extents don't overlap.
 * - Equal-sized items in 2+ rows and 2+ columns become a `grid`, at any depth (a heading above a
 *   2×3 set of tiles is a column of [item, grid]; a sidebar beside a 2×2 set is a row of [item, grid]).
 * - Boxes that overlap so neither cut separates them are stacked in reading order (top-left first,
 *   ties by id) in a column with no gap. Nothing is ever dropped.
 * - Every gap and the root's padding snap to the nearest spacing token (`--space-*`, `--spacing-*`,
 *   …, through {@link nearestSpaceToken}); pass the Tailwind scale as tokens with
 *   `tailwindTokens(theme)` when the project uses Tailwind. The tree holds token names, never px.
 *   A space with no token to snap to is left out of the tree and listed in `offToken`.
 * - Deterministic: the same placements give the same tree, whatever order they come in.
 */
import { nearestSpaceToken } from "./edit/wrap.js";

/** One library component dropped into a draft. `x`, `y` are px from the draft's top-left corner. */
export interface DraftPlacement {
  id: string;
  /** The component's export name, e.g. `StatCard`. */
  component: string;
  /** Where it is imported from, e.g. `@/components/StatCard`. */
  importPath: string;
  props?: Record<string, unknown>;
  x: number;
  y: number;
  width: number;
  height: number;
  /**
   * A lo-fi sketch draft's mark (#1795, PF-Explore OV-12 / FR-16): `box` draws the component inside a dashed
   * placeholder block of the drawn box's size (with `label` as text in it when the component takes none); `text` is a
   * drawn text, written as plain text (`props.children`) with no component and no import.
   */
  sketch?: { kind: "box"; label?: string } | { kind: "text" };
}

export type DraftAlign = "start" | "center" | "end";
export type DraftJustify = "start";

export type DraftLayoutNode =
  | {
      kind: "flex";
      direction: "row" | "column";
      /** A spacing token name (`--space-4`), or null for no gap. */
      gap: string | null;
      /** A spacing token name; only on the root, when the content sits away from the draft's corner. */
      padding?: string;
      /** Cross-axis alignment of the children. */
      align: DraftAlign;
      /** Main-axis distribution; gaps carry the spacing, so always `start` for now. */
      justify: DraftJustify;
      children: DraftLayoutNode[];
    }
  | {
      kind: "grid";
      columns: number;
      /** A spacing token name, or null for no gap. */
      gap: string | null;
      /** As on a flex node: only on the root. */
      padding?: string;
      /** Row-major: the first row left to right, then the next. */
      children: DraftLayoutNode[];
    }
  | { kind: "item"; placement: DraftPlacement };

/** A space that had no spacing token to snap to. */
export interface DraftOffToken {
  /** Child indexes from the root to the node (`[]` is the root). */
  path: number[];
  property: "gap" | "padding";
  /** The measured space. */
  px: number;
}

export interface DraftLayout {
  root: DraftLayoutNode;
  /** Expected empty when the project has any spacing scale. */
  offToken: DraftOffToken[];
}

interface Box {
  x: number;
  y: number;
  r: number;
  b: number;
}

type Axis = "x" | "y";

/** Spaces at or under this are "touching": no gap, nothing to snap. */
const NO_SPACE_PX = 0.5;
/** Edges and sizes this close count as equal. */
const EDGE_PX = 2;

const boxOf = (p: DraftPlacement): Box => ({ x: p.x, y: p.y, r: p.x + p.width, b: p.y + p.height });

function bounds(items: readonly DraftPlacement[]): Box {
  const bs = items.map(boxOf);
  return {
    x: Math.min(...bs.map((b) => b.x)),
    y: Math.min(...bs.map((b) => b.y)),
    r: Math.max(...bs.map((b) => b.r)),
    b: Math.max(...bs.map((b) => b.b)),
  };
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Reading order: top to bottom, then left to right, then id. */
const readingOrder = (a: DraftPlacement, b: DraftPlacement): number => a.y - b.y || a.x - b.x || compareText(a.id, b.id);

/**
 * The items split into bands along `axis` (`y`: stacked bands, `x`: side by side), where a band is
 * a run of items whose extents on that axis overlap. Bands come in axis order; items in reading order.
 */
function bands(items: readonly DraftPlacement[], axis: Axis): DraftPlacement[][] {
  const start = (p: DraftPlacement) => (axis === "y" ? p.y : p.x);
  const end = (p: DraftPlacement) => (axis === "y" ? p.y + p.height : p.x + p.width);
  const sorted = [...items].sort((a, b) => start(a) - start(b) || end(a) - end(b) || compareText(a.id, b.id));
  const out: DraftPlacement[][] = [];
  let reach = -Infinity;
  for (const p of sorted) {
    if (out.length && start(p) < reach) {
      out[out.length - 1]!.push(p);
      reach = Math.max(reach, end(p));
    } else {
      out.push([p]);
      reach = end(p);
    }
  }
  return out.map((band) => band.sort(readingOrder));
}

function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** The median space between neighbouring groups along `axis` (never negative). */
function spaceBetween(groups: ReadonlyArray<readonly DraftPlacement[]>, axis: Axis): number {
  const bs = groups.map(bounds);
  const spaces: number[] = [];
  for (let i = 1; i < bs.length; i++) spaces.push(axis === "y" ? bs[i]!.y - bs[i - 1]!.b : bs[i]!.x - bs[i - 1]!.r);
  return spaces.length ? Math.max(0, median(spaces)) : 0;
}

const near = (a: number, b: number, size: number) => Math.abs(a - b) <= Math.max(EDGE_PX, size * 0.05);

/** The items as rows × columns when they are 2+ by 2+ equal-sized boxes on a lattice, else undefined. */
function asGrid(items: readonly DraftPlacement[]): { rows: DraftPlacement[][]; columns: number } | undefined {
  if (items.length < 4) return undefined;
  const first = items[0]!;
  if (!items.every((p) => near(p.width, first.width, first.width) && near(p.height, first.height, first.height))) return undefined;
  const rows = bands(items, "y");
  const cols = bands(items, "x");
  if (rows.length < 2 || cols.length < 2 || rows.length * cols.length !== items.length) return undefined;
  if (!rows.every((r) => r.length === cols.length) || !cols.every((c) => c.length === rows.length)) return undefined;
  return { rows: rows.map((r) => [...r].sort((a, b) => a.x - b.x || compareText(a.id, b.id))), columns: cols.length };
}

/** Cross-axis alignment: shared start edges, then centres, then end edges; `start` otherwise. */
function alignOf(groups: ReadonlyArray<readonly DraftPlacement[]>, direction: "row" | "column"): DraftAlign {
  const bs = groups.map(bounds);
  const lo = bs.map((b) => (direction === "row" ? b.y : b.x));
  const hi = bs.map((b) => (direction === "row" ? b.b : b.r));
  const same = (vs: number[]) => vs.every((v) => Math.abs(v - vs[0]!) <= EDGE_PX);
  if (same(lo)) return "start";
  if (same(lo.map((v, i) => (v + hi[i]!) / 2))) return "center";
  if (same(hi)) return "end";
  return "start";
}

class Builder {
  readonly offToken: DraftOffToken[] = [];
  constructor(private readonly tokens: ReadonlyArray<{ name: string; value: string }>) {}

  /** The token for a measured space, or null for none; an unsnappable space is recorded in `offToken`. */
  snap(px: number, path: number[], property: DraftOffToken["property"]): string | null {
    if (!(px > NO_SPACE_PX)) return null;
    const token = nearestSpaceToken(this.tokens, px);
    if (token) return token.name;
    this.offToken.push({ path, property, px: Math.round(px * 100) / 100 });
    return null;
  }

  node(items: readonly DraftPlacement[], path: number[]): DraftLayoutNode {
    if (items.length === 1) return { kind: "item", placement: items[0]! };

    const grid = asGrid(items);
    if (grid) return this.grid(grid, path);

    const stacked = bands(items, "y");
    if (stacked.length > 1) return this.flex(groupGrids(stacked), "column", path);

    const side = bands(items, "x");
    if (side.length > 1) return this.flex(groupGrids(side), "row", path);

    // Overlapping in both directions: kept, one after another in reading order.
    const ordered = [...items].sort(readingOrder);
    return {
      kind: "flex",
      direction: "column",
      gap: null,
      align: "start",
      justify: "start",
      children: ordered.map((p) => ({ kind: "item", placement: p })),
    };
  }

  private flex(groups: DraftPlacement[][], direction: "row" | "column", path: number[]): DraftLayoutNode {
    const gap = this.snap(spaceBetween(groups, direction === "row" ? "x" : "y"), path, "gap");
    return {
      kind: "flex",
      direction,
      gap,
      align: alignOf(groups, direction),
      justify: "start",
      children: groups.map((g, i) => this.node(g, [...path, i])),
    };
  }

  private grid({ rows, columns }: { rows: DraftPlacement[][]; columns: number }, path: number[]): DraftLayoutNode {
    const cols: DraftPlacement[][] = Array.from({ length: columns }, (_, c) => rows.map((r) => r[c]!));
    const spaces = [spaceBetween(rows, "y"), spaceBetween(cols, "x")];
    return {
      kind: "grid",
      columns,
      gap: this.snap(median(spaces), path, "gap"),
      children: rows.flat().map((p) => ({ kind: "item", placement: p })),
    };
  }
}

/**
 * Consecutive bands (stacked or side by side) that together form a grid become one group (one grid
 * child), so a heading above tiles or a sidebar beside them is [item, grid].
 */
function groupGrids(bandsInOrder: DraftPlacement[][]): DraftPlacement[][] {
  const out: DraftPlacement[][] = [];
  for (let i = 0; i < bandsInOrder.length; ) {
    let j = i;
    while (j + 1 < bandsInOrder.length && asGrid(bandsInOrder.slice(i, j + 2).flat())) j++;
    out.push(bandsInOrder.slice(i, j + 1).flat());
    i = j + 1;
  }
  return out;
}

/**
 * The layout tree for a free arrangement of components in a blank draft (rules at the top of this
 * file). `spacingTokens` is the project's token list (`discoverTokens(root).tokens`, plus
 * `tailwindTokens(theme)` for a Tailwind project); only its spacing tokens are used.
 */
export function inferDraftLayout(
  placements: readonly DraftPlacement[],
  spacingTokens: ReadonlyArray<{ name: string; value: string }>,
): DraftLayout {
  const builder = new Builder(spacingTokens);
  if (placements.length === 0) {
    return { root: { kind: "flex", direction: "column", gap: null, align: "start", justify: "start", children: [] }, offToken: [] };
  }
  let root = builder.node([...placements].sort(readingOrder), []);
  const box = bounds(placements);
  const inset = Math.min(box.x, box.y);
  if (inset > NO_SPACE_PX) {
    if (root.kind === "item") root = { kind: "flex", direction: "column", gap: null, align: "start", justify: "start", children: [root] };
    const padding = builder.snap(inset, [], "padding");
    if (padding) root = { ...root, padding };
  }
  return { root, offToken: builder.offToken };
}
