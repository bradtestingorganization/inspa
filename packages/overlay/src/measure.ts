/**
 * Measure and redlines (#280): the pure math behind the overlay's measuring.
 *
 * - `measureBoxes` gives the distances between two element boxes: the gap
 *   between them on each axis where they are apart, or, when one sits inside
 *   (or overlaps) the other, the inset from each edge to the matching edge.
 * - `matchSpacing` names a distance with the spacing token it equals, or
 *   flags it off-scale with the nearest token.
 * - `spacingRegionAt` says whether a point is over an element's padding (which
 *   side) or the gap between its children, for token hover.
 * - `gridColumns` / `readGridSpec` lay out the layout grid overlay.
 *
 * No DOM access here, so it is unit-tested directly; client.ts wires it up.
 */
import type { MeasureLine } from "./protocol.js";
import type { Side, Sides, SpacingToken } from "./design.js";
import { parseLength } from "./design.js";

/** A box in viewport px. */
export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A distance's px value is matched to a token within this tolerance (sub-pixel layout). */
export const TOKEN_TOLERANCE = 0.5;

/** px rounded to 2 decimals, so 12.000001 reads as 12. */
function tidy(px: number): number {
  return Math.round(px * 100) / 100;
}

/** What a distance is on the spacing scale. */
export interface SpacingMatch {
  px: number;
  /** The token the value equals (within `TOKEN_TOLERANCE`). */
  token?: string;
  /** True when the value is not 0 and equals no token. */
  offScale: boolean;
  /** For an off-scale value: the nearest token. */
  nearest?: string;
}

/** Name `px` with the spacing token it equals, or the nearest one when it is off the scale. */
export function matchSpacing(px: number, scale: readonly SpacingToken[]): SpacingMatch {
  const v = tidy(Math.abs(px));
  if (v < TOKEN_TOLERANCE) return { px: 0, offScale: false };
  let nearest: SpacingToken | null = null;
  for (const t of scale) {
    if (t.px <= 0) continue;
    if (!nearest || Math.abs(t.px - v) < Math.abs(nearest.px - v)) nearest = t;
  }
  if (nearest && Math.abs(nearest.px - v) <= TOKEN_TOLERANCE) return { px: v, token: nearest.name, offScale: false };
  return { px: v, offScale: true, ...(nearest ? { nearest: nearest.name } : {}) };
}

/** `16px · --space-4`, `13px · off-scale (nearest: --space-3)`, `13px` (no scale at all). */
export function spacingLabel(m: SpacingMatch): string {
  const px = `${m.px}px`;
  if (m.token) return `${px} · ${m.token}`;
  if (m.offScale && m.nearest) return `${px} · off-scale (nearest: ${m.nearest})`;
  return px;
}

/** One redline: a distance along one axis, drawn from (x1, y1) to (x2, y2) in viewport px. */
export interface Redline extends MeasureLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

const right = (r: Rect) => r.left + r.width;
const bottom = (r: Rect) => r.top + r.height;

/** Middle of the overlap of [a1, a2] and [b1, b2], or of [a1, a2] when they don't overlap. */
function overlapMid(a1: number, a2: number, b1: number, b2: number): number {
  const lo = Math.max(a1, b1);
  const hi = Math.min(a2, b2);
  return lo <= hi ? (lo + hi) / 2 : (a1 + a2) / 2;
}

/**
 * Distances from the selected box `from` to the hovered box `to`.
 *
 * - Apart on an axis (e.g. `to` is right of `from`): one line across the gap,
 *   at the middle of where the two overlap on the other axis.
 * - Not apart on either axis (one is inside the other, like an element and its
 *   parent, or they overlap): one line per side from each edge of the inner
 *   box to the same edge of the outer one, skipping sides that line up.
 *
 * `side` is the side of `from` the line leaves from.
 */
export function measureBoxes(from: Rect, to: Rect, scale: readonly SpacingToken[] = []): Redline[] {
  const out: Redline[] = [];
  const line = (side: Side, x1: number, y1: number, x2: number, y2: number) => {
    const px = side === "left" || side === "right" ? Math.abs(x2 - x1) : Math.abs(y2 - y1);
    const m = matchSpacing(px, scale);
    if (m.px === 0) return;
    out.push({ side, ...m, x1, y1, x2, y2 });
  };
  const apartX = to.left >= right(from) || right(to) <= from.left;
  const apartY = to.top >= bottom(from) || bottom(to) <= from.top;
  if (apartX || apartY) {
    const y = overlapMid(from.top, bottom(from), to.top, bottom(to));
    const x = overlapMid(from.left, right(from), to.left, right(to));
    if (to.left >= right(from)) line("right", right(from), y, to.left, y);
    else if (right(to) <= from.left) line("left", from.left, y, right(to), y);
    if (to.top >= bottom(from)) line("bottom", x, bottom(from), x, to.top);
    else if (bottom(to) <= from.top) line("top", x, from.top, x, bottom(to));
    return out;
  }
  // Inside or overlapping: edge to matching edge, through the middle of the inner box.
  const cy = overlapMid(from.top, bottom(from), to.top, bottom(to));
  const cx = overlapMid(from.left, right(from), to.left, right(to));
  line("top", cx, from.top, cx, to.top);
  line("right", right(from), cy, right(to), cy);
  line("bottom", cx, bottom(from), cx, bottom(to));
  line("left", from.left, cy, to.left, cy);
  return out;
}

/** Where a point is, for token hover: on a padding side, or in the gap between children. */
export type SpacingRegion = { kind: "padding"; side: Side; px: number } | { kind: "gap"; px: number };

/**
 * The padding side or child gap of an element under (`x`, `y`).
 * `box` is the element's border box; `border` and `padding` its widths; `gap`
 * its (row/column) gap and `children` its children's boxes. Padding wins over
 * the gap; a point over a child is neither. Zero-width padding never matches.
 */
export function spacingRegionAt(
  el: { box: Rect; border: Sides; padding: Sides; gap?: { row: number; column: number }; children?: readonly Rect[] },
  x: number,
  y: number,
): SpacingRegion | null {
  const { box, border, padding } = el;
  const inside = (r: Rect) => x >= r.left && x <= right(r) && y >= r.top && y <= bottom(r);
  if (!inside(box)) return null;
  if (el.children?.some(inside)) return null;
  const pad: Rect = {
    left: box.left + border.left,
    top: box.top + border.top,
    width: box.width - border.left - border.right,
    height: box.height - border.top - border.bottom,
  };
  if (!inside(pad)) return null; // on the border itself
  if (padding.top > 0 && y < pad.top + padding.top) return { kind: "padding", side: "top", px: padding.top };
  if (padding.bottom > 0 && y > bottom(pad) - padding.bottom) return { kind: "padding", side: "bottom", px: padding.bottom };
  if (padding.left > 0 && x < pad.left + padding.left) return { kind: "padding", side: "left", px: padding.left };
  if (padding.right > 0 && x > right(pad) - padding.right) return { kind: "padding", side: "right", px: padding.right };
  const kids = el.children ?? [];
  const gap = el.gap;
  if (!gap || kids.length < 2) return null;
  // Between two children on a row (side by side) → column gap; stacked → row gap.
  const between = (a: Rect, b: Rect, axis: "x" | "y") =>
    axis === "x"
      ? right(a) <= x && x <= b.left && y >= Math.min(a.top, b.top) && y <= Math.max(bottom(a), bottom(b))
      : bottom(a) <= y && y <= b.top && x >= Math.min(a.left, b.left) && x <= Math.max(right(a), right(b));
  for (const a of kids) {
    for (const b of kids) {
      if (a === b) continue;
      if (gap.column > 0 && between(a, b, "x")) return { kind: "gap", px: gap.column };
      if (gap.row > 0 && between(a, b, "y")) return { kind: "gap", px: gap.row };
    }
  }
  return null;
}

/** The layout grid overlay's settings. */
export interface GridSpec {
  columns: number;
  /** px between columns. */
  gutter: number;
  /** px on each side of the outermost columns. */
  margin: number;
  /** px between baseline rules. */
  baseline: number;
  /** Whether each value came from the app's tokens (else the default). */
  fromTokens: { columns: boolean; gutter: boolean; margin: boolean; baseline: boolean };
}

/**
 * Defaults when the app declares no grid tokens: a 12-column grid with 24px
 * gutters and margins, and an 8px baseline.
 */
export const DEFAULT_GRID = { columns: 12, gutter: 24, margin: 24, baseline: 8 } as const;

/**
 * Grid tokens the overlay reads from the app's root element (custom
 * properties). The first one present wins for each setting.
 */
export const GRID_TOKENS = {
  columns: ["--grid-columns", "--layout-columns", "--columns"],
  gutter: ["--grid-gutter", "--layout-gutter", "--gutter"],
  margin: ["--grid-margin", "--layout-margin"],
  baseline: ["--baseline", "--grid-baseline", "--baseline-grid"],
} as const;

/** The grid from custom property values (`read(name)` → the value or ""), falling back to `DEFAULT_GRID`. */
export function readGridSpec(read: (name: string) => string, rootPx = 16): GridSpec {
  const first = (names: readonly string[], parse: (v: string) => number | null) => {
    for (const n of names) {
      const v = parse(read(n).trim());
      if (v !== null) return v;
    }
    return null;
  };
  const int = (v: string) => (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 48 ? Number(v) : null);
  const len = (v: string) => {
    const n = v ? parseLength(v, rootPx) : null;
    return n !== null && n >= 0 && n <= 1000 ? n : null;
  };
  const pos = (v: string) => {
    const n = len(v);
    return n !== null && n >= 2 ? n : null; // a baseline under 2px would just paint the page
  };
  const columns = first(GRID_TOKENS.columns, int);
  const gutter = first(GRID_TOKENS.gutter, len);
  const margin = first(GRID_TOKENS.margin, len);
  const baseline = first(GRID_TOKENS.baseline, pos);
  return {
    columns: columns ?? DEFAULT_GRID.columns,
    gutter: gutter ?? DEFAULT_GRID.gutter,
    margin: margin ?? gutter ?? DEFAULT_GRID.margin,
    baseline: baseline ?? DEFAULT_GRID.baseline,
    fromTokens: { columns: columns !== null, gutter: gutter !== null, margin: margin !== null, baseline: baseline !== null },
  };
}

/** Column boxes (left, width) for a viewport `width` px wide. Empty when the columns don't fit. */
export function gridColumns(width: number, spec: Pick<GridSpec, "columns" | "gutter" | "margin">): Array<{ left: number; width: number }> {
  const n = Math.max(1, Math.floor(spec.columns));
  const inner = width - 2 * spec.margin - (n - 1) * spec.gutter;
  if (!(inner > 0)) return [];
  const col = inner / n;
  return Array.from({ length: n }, (_, i) => ({ left: tidy(spec.margin + i * (col + spec.gutter)), width: tidy(col) }));
}
