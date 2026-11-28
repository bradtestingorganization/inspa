/**
 * Grid controls (#429): CSS grid as designers think about it — a number of
 * columns (and optionally rows), gaps from the spacing scale, how many tracks a
 * child spans, and "make this a grid". Pure: no React, no DOM. `GridControls.tsx`
 * renders it; its changes go into the shared pending list like any other
 * Inspector change (live preview, one Apply, one History step).
 *
 * The overlay adds the grid facts to the computed style (`readGridContext`):
 * `parent-grid-template-columns` / `-rows` when the parent is a grid, and the
 * element's children as `child-boxes` (`x,y,w,h;…`) plus `child-count`.
 */
import { matchToken, tokenChange } from "./inspectorModel.js";
import type { StyleChange } from "./protocol.js";
import type { Token } from "./tokens.js";

/** The most columns / rows / span the steppers go to. */
export const MAX_TRACKS = 12;
/** Row span's limit when the parent has no explicit rows (rows are then implicit, created as needed). */
export const IMPLICIT_ROW_SPAN = 6;

/** `repeat(N, minmax(0, 1fr))`: N equal columns that shrink below their content's min width. */
export function formatTemplate(count: number): string {
  return `repeat(${clampTracks(count)}, minmax(0, 1fr))`;
}

export function clampTracks(n: number): number {
  return Math.max(1, Math.min(MAX_TRACKS, Math.round(n)));
}

/** Split on top-level whitespace, keeping `(…)` and `[…]` groups whole. */
function topLevel(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of value.trim()) {
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (cur) out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * How many tracks a `grid-template-columns` / `-rows` value has: the computed
 * form (`200px 200px 200px`), `repeat(3, 1fr)`, mixed lists with line names
 * (`[a] 1fr repeat(2, 100px) [b]`). 0 for `none`/empty; null when it can't tell
 * (`repeat(auto-fill, …)`, `subgrid`, `masonry`, a `var()`).
 */
export function trackCount(value: string | undefined | null): number | null {
  const v = (value ?? "").trim();
  if (!v || v === "none") return 0;
  if (/\b(subgrid|masonry)\b|var\(/.test(v)) return null;
  let n = 0;
  for (const part of topLevel(v)) {
    if (part.startsWith("[")) continue;
    const rep = /^repeat\(\s*([^,]+?)\s*,\s*(.*)\)$/s.exec(part);
    if (rep) {
      const times = Number(rep[1]);
      if (!Number.isInteger(times) || times < 1) return null;
      const inner = trackCount(rep[2]!);
      if (inner === null) return null;
      n += times * inner;
    } else n += 1;
  }
  return n;
}

/** The template's track count when it is the plain equal-columns form the stepper writes. */
export function isUniform(value: string | undefined | null): boolean {
  return /^repeat\(\s*\d+\s*,\s*(minmax\(\s*0(px)?\s*,\s*1fr\s*\)|1fr)\s*\)$/.test((value ?? "").trim());
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** `x,y,w,h;…` from the overlay → boxes (bad entries dropped). */
export function parseBoxes(value: string | undefined | null): Box[] {
  return (value ?? "")
    .split(";")
    .map((s) => s.split(",").map(Number))
    .filter((p) => p.length === 4 && p.every(Number.isFinite))
    .map(([x, y, w, h]) => ({ x: x!, y: y!, w: w!, h: h! }));
}

/**
 * How many columns the children visually sit in: the number of (non-empty)
 * children in the first row, where the first row is every box whose top is
 * above the middle of the top-most box. A column stack gives 1, a row of 4 gives 4.
 */
export function visualColumns(boxes: readonly Box[]): number {
  const seen = boxes.filter((b) => b.w > 0 && b.h > 0);
  if (!seen.length) return 1;
  const top = Math.min(...seen.map((b) => b.y));
  const first = seen.filter((b) => b.y === top);
  const cut = top + Math.min(...first.map((b) => b.h)) / 2;
  const row = seen.filter((b) => b.y < cut);
  // Overlapping boxes (absolutely positioned decoration) count once per distinct left edge.
  return clampTracks(new Set(row.map((b) => Math.round(b.x))).size);
}

/** `span 2` / `span 2 / span 2` / `1 / span 3` → 2 / 2 / 3; `auto` or a line placement → 1. */
export function parseSpan(value: string | undefined | null): number {
  const m = /\bspan\s+(\d+)/.exec(value ?? "");
  if (m) return Math.max(1, Number(m[1]));
  const lines = /^\s*(-?\d+)\s*\/\s*(-?\d+)\s*$/.exec(value ?? "");
  if (lines) {
    const d = Number(lines[2]) - Number(lines[1]);
    if (d > 0) return d;
  }
  return 1;
}

export function formatSpan(n: number): string {
  return `span ${Math.max(1, Math.round(n))}`;
}

/** The largest column / row span a grid child can take, from its parent's tracks. */
export function spanLimits(computed: Record<string, string> | null | undefined): { columns: number; rows: number } {
  const cols = trackCount(computed?.["parent-grid-template-columns"]);
  const rows = trackCount(computed?.["parent-grid-template-rows"]);
  return {
    columns: cols ? Math.min(cols, MAX_TRACKS) : MAX_TRACKS,
    rows: rows && rows > 1 ? Math.min(Math.max(rows, IMPLICIT_ROW_SPAN), MAX_TRACKS) : IMPLICIT_ROW_SPAN,
  };
}

export const isGridDisplay = (display: string | undefined | null) => /^(inline-)?grid$/.test((display ?? "").trim());
export const isGridParent = (computed: Record<string, string> | null | undefined) => isGridDisplay(computed?.["parent-display"]);

/** Whether Convert to grid is offered: a block or flex container with at least one element child. */
export function canConvert(display: string | undefined | null, computed: Record<string, string> | null | undefined): boolean {
  const d = (display ?? "").trim();
  if (!/^(block|flex|inline-flex|inline-block|flow-root)$/.test(d)) return false;
  return Number(computed?.["child-count"] ?? 0) > 0;
}

/**
 * Convert to grid (#429), as one set of changes: `display: grid`, the children's
 * current visual column count as equal columns, and the current gap as its
 * spacing token (or as is when it's off the scale; nothing when there's none).
 */
export function convertChanges(computed: Record<string, string> | null | undefined, tokens: readonly Token[]): StyleChange[] {
  const cols = visualColumns(parseBoxes(computed?.["child-boxes"]));
  const out: StyleChange[] = [
    { prop: "display", value: "grid" },
    { prop: "grid-template-columns", value: formatTemplate(cols) },
  ];
  const gap = (computed?.gap ?? "").trim();
  if (gap && gap !== "normal" && !/^0(px)?$/.test(gap)) {
    const t = matchToken("spacing", gap, tokens);
    out.push(t ? tokenChange("gap", t.name) : { prop: "gap", value: gap });
  }
  return out;
}
