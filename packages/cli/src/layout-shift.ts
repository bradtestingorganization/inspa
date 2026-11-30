/**
 * Layout shift outside the selection (#444, master doc › E15 › RN-11 › Look: "a layout shift outside the selection over
 * 2% of the frame"). The check pass takes a baseline of the run's own frame when the edit starts (before the agent
 * writes), and after the step compares the same page's element boxes with it:
 *
 * - elements are matched by DOM path (the edit shifts line numbers, so `data-inspa-src` can't match them), and only
 *   when their tag and class are the same in both, so a sibling the edit added doesn't pair two different elements;
 * - the selection's subtree and its ancestors are left out (they are meant to change);
 * - only elements whose size changed count (a pure move is reflow from the selection growing), in the frame too (a
 *   column that only grew below the fold looks the same), and only the outermost of them (a changed column's cells
 *   are the column's change);
 * - their area in the frame (clipped to the viewport) over the viewport's is the shift; over 2% is a finding.
 *
 * Pages that don't compare (the selection isn't on the baseline, or most elements don't match, as when the app's data
 * had not loaded in one of the two) give no shift: the check never guesses.
 */

/** One element's box: its DOM path (`0/2/1`, child indexes from body), its tag and class, and its rect in CSS px. */
export type LayoutBox = [path: string, key: string, x: number, y: number, w: number, h: number];

/** What {@link LAYOUT_SCRIPT} returns from a page. */
export interface LayoutCapture {
  vw: number;
  vh: number;
  boxes: LayoutBox[];
  /** The DOM paths of the elements the selection's selectors matched (empty when none were given or none matched). */
  selection: string[];
}

/** The share of the frame a shift may change before it is a finding (RN-11: "over 2% of the frame"). */
export const LAYOUT_SHIFT_SHARE = 0.02;
/** Under this share of the baseline's outside elements found again in the step's page, the two don't compare. */
const MIN_MATCHED = 0.8;
/** A size change smaller than this (CSS px) is rounding, not a shift. */
const SIZE_EPSILON = 1;
/** The most elements a capture reads (a page with more is compared on its first ones). */
export const MAX_LAYOUT_BOXES = 4000;

/**
 * The in-page script (a string, as the other check scripts are, so no compiler helper leaks into the page): called
 * with the selection's selectors, it returns a {@link LayoutCapture}. SVG insides are left out (the `svg` itself
 * counts), and so is inspa's own overlay UI.
 */
export const LAYOUT_SCRIPT = `(selectors) => {
  const max = ${MAX_LAYOUT_BOXES};
  const boxes = [];
  const paths = new Map();
  const walk = (el, path) => {
    if (boxes.length >= max) return;
    const tag = el.tagName.toLowerCase();
    if (tag === "script" || tag === "style" || tag === "link" || tag === "meta" || tag === "template") return;
    if (tag.startsWith("inspa-") || (el.id && el.id.startsWith("inspa-")) || el.hasAttribute("data-inspa-ui")) return;
    paths.set(el, path);
    const r = el.getBoundingClientRect();
    const cls = typeof el.className === "string" ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 3).join(".") : "";
    boxes.push([path, cls ? tag + "." + cls : tag, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]);
    if (tag === "svg") return;
    let i = 0;
    for (const c of el.children) walk(c, path + "/" + i++);
  };
  let i = 0;
  if (document.body) for (const c of document.body.children) walk(c, String(i++));
  const selection = [];
  for (const s of selectors || []) {
    let found = [];
    try { found = document.querySelectorAll(s); } catch { found = []; }
    for (const el of found) {
      const p = paths.get(el);
      if (p !== undefined && !selection.includes(p)) selection.push(p);
    }
  }
  return { vw: window.innerWidth, vh: window.innerHeight, boxes, selection };
}`;

/** What a step did to the layout outside its selection. */
export interface LayoutShift {
  /** The changed area over the frame's (0 to 1). */
  share: number;
  /** The outermost elements outside the selection whose size changed (`tag.class`), largest first. */
  elements: string[];
}

const within = (p: string, root: string) => p === root || p.startsWith(root + "/");

/** The size of the part of a box inside the viewport ([0, 0] when none of it is). */
function clipped(b: LayoutBox, vw: number, vh: number): [number, number] {
  const w = Math.min(b[2] + b[4], vw) - Math.max(b[2], 0);
  const h = Math.min(b[3] + b[5], vh) - Math.max(b[3], 0);
  return w > 0 && h > 0 ? [w, h] : [0, 0];
}

const resized = (a: readonly [number, number], b: readonly [number, number]) => Math.abs(a[0] - b[0]) > SIZE_EPSILON || Math.abs(a[1] - b[1]) > SIZE_EPSILON;

/**
 * The shift between `before` (the baseline, with the selection's paths) and `after` (the step's page), or undefined when
 * the two don't compare (no selection on the baseline, another viewport, or too few elements found again).
 */
export function layoutShift(before: LayoutCapture, after: LayoutCapture): LayoutShift | undefined {
  if (!before.selection.length || before.vw !== after.vw || before.vh !== after.vh) return undefined;
  const sel = before.selection;
  // Outside the selection: neither in its subtree nor one of its ancestors.
  const outside = (p: string) => !sel.some((s) => within(p, s) || within(s, p));
  const now = new Map(after.boxes.map((b) => [b[0], b]));
  let compared = 0;
  let matched = 0;
  const changed: Array<{ path: string; key: string; area: number }> = [];
  for (const b of before.boxes) {
    if (!outside(b[0])) continue;
    compared++;
    const a = now.get(b[0]);
    if (!a || a[1] !== b[1]) continue;
    matched++;
    // Its size changed (a pure move is not a shift), and so did the part of it in the frame (a full-height column that
    // only grew below the fold, because the page got taller, looks the same).
    if (!resized([a[4], a[5]], [b[4], b[5]])) continue;
    const was = clipped(b, before.vw, before.vh);
    const is = clipped(a, after.vw, after.vh);
    if (!resized(was, is)) continue;
    changed.push({ path: b[0], key: b[1], area: Math.max(was[0] * was[1], is[0] * is[1]) });
  }
  if (!compared || matched / compared < MIN_MATCHED) return undefined;
  // Only the outermost changed elements: a changed element inside another is part of that one's change.
  const outer = changed.filter((c) => !changed.some((o) => o !== c && c.path.startsWith(o.path + "/")));
  const area = outer.reduce((n, c) => n + c.area, 0);
  const frame = before.vw * before.vh;
  return {
    share: frame > 0 ? Math.min(1, area / frame) : 0,
    elements: outer.sort((x, y) => y.area - x.area).map((c) => c.key),
  };
}

/** The finding's sentence for a shift over {@link LAYOUT_SHIFT_SHARE}: one line. */
export function layoutShiftMessage(shift: LayoutShift): string {
  const n = shift.elements.length;
  const pct = Math.max(1, Math.round(shift.share * 100));
  const names = shift.elements.slice(0, 3).join(", ");
  return `Layout shift outside the selection: ${n} element${n === 1 ? "" : "s"} changed size, ${pct}% of the frame (${names}${n > 3 ? ", …" : ""}).`.slice(
    0,
    300,
  );
}
