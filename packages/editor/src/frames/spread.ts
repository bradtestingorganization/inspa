/**
 * Spread's bracket (FR-7; master doc › E04 Frames, the "FR-7 Spread" card): pure geometry and words, so they test
 * without a DOM. A screen whose states are spread out has its state frames (`<screen>~state-<id>`, `stateOf` the
 * screen) in a row to its right; the bracket spans the screen and that row, with "Spread · Invoices · 5 states" on
 * its line (the screen's own state counts: the row shows all five) and Collapse ⇧S at its right end. Pinned frames (`~pin-`) ride in the same row but are not spread states,
 * so they neither count nor stretch the bracket.
 */
import type { Frame } from "../doc.js";
import type { FrameFacts } from "./facts.js";

export interface SpreadRow {
  /** The screen the states were spread from: Collapse folds them back into it. */
  screen: string;
  /** The screen's canvas name. */
  name: string;
  /** How many states the row shows: the screen's own, then each spread state frame (the chip's count: "Data 5"). */
  count: number;
  /** How many sizes (`~size-`) and themes (`~theme-`) the row spreads; 0 when it spreads none. */
  sizes?: number;
  themes?: number;
  /** The bracket's box in canvas px: from the screen's left edge to the last spread frame's right edge; `y` is the frames' top. */
  x: number;
  y: number;
  w: number;
}

/** Whether a frame is one of `screen`'s spread frames: a state, a size or a theme (not a pinned state). */
/** A states × sizes cell (`<screen>~state-<s>~size-<w>`): it counts as neither a state nor a size on the bracket. */
const isCell = (rest: string) => rest.startsWith("state-") && rest.includes("~size-");

export const isSpreadOf = (f: Pick<Frame, "id" | "stateOf">, screen: string) =>
  f.stateOf === screen && (f.id.startsWith(`${screen}~state-`) || f.id.startsWith(`${screen}~size-`) || f.id.startsWith(`${screen}~theme-`));

const axisOf = (f: Pick<Frame, "id" | "stateOf">): "state" | "size" | "theme" | "cell" => {
  const rest = f.id.slice((f.stateOf ?? "").length + 1);
  if (isCell(rest)) return "cell";
  return rest.startsWith("size-") ? "size" : rest.startsWith("theme-") ? "theme" : "state";
};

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
    const n = (a: "state" | "size" | "theme" | "cell") => spread.filter((s) => axisOf(s) === a).length;
    const sizes = n("size");
    const themes = n("theme");
    rows.push({
      screen: f.id,
      name: f.name,
      count: n("state") + 1,
      ...(sizes ? { sizes } : {}),
      ...(themes ? { themes } : {}),
      x,
      y: Math.min(...all.map((s) => s.y)),
      w: right - x,
    });
  }
  return rows;
}

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * The bracket's label (Simple says "All looks"; SY-3), and its Collapse button's words: "Spread · Invoices · 4 states",
 * or what a size or theme spread shows ("Spread · Invoices · 5 sizes", "… · 3 states · 2 themes").
 */
export function spreadLabel(row: Pick<SpreadRow, "name" | "count" | "sizes" | "themes">, simple: boolean): string {
  if (simple) return `All looks · ${row.name}`;
  const parts = [
    ...(row.count > 1 || (!row.sizes && !row.themes) ? [many(row.count, "state")] : []),
    ...(row.sizes ? [many(row.sizes, "size")] : []),
    ...(row.themes ? [many(row.themes, "theme")] : []),
  ];
  return `Spread · ${row.name} · ${parts.join(" · ")}`;
}

export const collapseLabel = (simple: boolean) => (simple ? "Fold back" : "Collapse");

/**
 * How far above the frames' top the bracket's line sits, in screen px: clear of the frame headers (22 px, 6 px above
 * the frame, FR-2) plus the bracket's 10 px legs and a 12 px gap, so the label never covers a header.
 */
export const SPREAD_LIFT = 22 + 6 + 10 + 12;

/**
 * Spreading states × sizes asks first when it would make more than this many frames (E04 FR-7: "Spreading states ×
 * sizes asks first if it would make more than 12 frames").
 */
export const SPREAD_CONFIRM_OVER = 12;

/** The fixture states a states × sizes Spread puts in rows under the size row: every one but the state the frame shows. */
export function gridStates(facts: Pick<FrameFacts, "states" | "current"> | null): string[] {
  if (!facts) return [];
  return [...new Set(facts.states.filter((s) => s.kind === "fixture" && s.id && s.id !== facts.current).map((s) => s.id))].slice(0, 8);
}

/**
 * How many frames a states × sizes Spread makes: the states row (each grid state), the size row (the screen's own
 * state at every width), and each grid state at every width under it.
 */
export const gridFrameCount = (states: number, sizes: number) => states + sizes + states * sizes;

/** Whether that Spread asks first. */
export const gridNeedsConfirm = (frames: number) => frames > SPREAD_CONFIRM_OVER;
