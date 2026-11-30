/**
 * Spread's bracket (FR-7; master doc › E04 Frames, the "FR-7 Spread" card): pure geometry and words, so they test
 * without a DOM. A screen whose states are spread out has its state frames (`<screen>~state-<id>`, `stateOf` the
 * screen) in a row to its right; the bracket spans the screen and that row, with "Spread · Invoices · 5 states" on
 * its line (the screen's own state counts: the row shows all five) and Collapse ⇧S at its right end. Pinned frames (`~pin-`) ride in the same row but are not spread states,
 * so they neither count nor stretch the bracket.
 */
import type { Frame } from "../doc.js";

export interface SpreadRow {
  /** The screen the states were spread from: Collapse folds them back into it. */
  screen: string;
  /** The screen's canvas name. */
  name: string;
  /** How many states the row shows: the screen's own, then each spread state frame (the chip's count: "Data 5"). */
  count: number;
  /** The bracket's box in canvas px: from the screen's left edge to the last spread frame's right edge; `y` is the frames' top. */
  x: number;
  y: number;
  w: number;
}

/** Whether a frame is one of `screen`'s spread state frames (not a pinned state). */
export const isSpreadOf = (f: Pick<Frame, "id" | "stateOf">, screen: string) => f.stateOf === screen && f.id.startsWith(`${screen}~state-`);

/** One bracket per screen that has spread states, in the doc's frame order. */
export function spreadRows(frames: readonly Frame[]): SpreadRow[] {
  const byScreen = new Map<string, Frame[]>();
  for (const f of frames) {
    if (!f.stateOf || !isSpreadOf(f, f.stateOf)) continue;
    const list = byScreen.get(f.stateOf) ?? [];
    list.push(f);
    byScreen.set(f.stateOf, list);
  }
  const rows: SpreadRow[] = [];
  for (const f of frames) {
    const spread = byScreen.get(f.id);
    if (!spread?.length) continue;
    const all = [f, ...spread];
    const x = Math.min(...all.map((s) => s.x));
    const right = Math.max(...all.map((s) => s.x + s.w));
    rows.push({ screen: f.id, name: f.name, count: spread.length + 1, x, y: Math.min(...all.map((s) => s.y)), w: right - x });
  }
  return rows;
}

/** The bracket's label (Simple says "All looks"; SY-3), and its Collapse button's words. */
export function spreadLabel(row: Pick<SpreadRow, "name" | "count">, simple: boolean): string {
  if (simple) return `All looks · ${row.name}`;
  return `Spread · ${row.name} · ${row.count} ${row.count === 1 ? "state" : "states"}`;
}

export const collapseLabel = (simple: boolean) => (simple ? "Fold back" : "Collapse");

/**
 * How far above the frames' top the bracket's line sits, in screen px: clear of the frame headers (22 px, 6 px above
 * the frame, FR-2) plus the bracket's 10 px legs and a 12 px gap, so the label never covers a header.
 */
export const SPREAD_LIFT = 22 + 6 + 10 + 12;
