/**
 * V3-04 Focus and keyboard, the pure half (master doc › V3-04): which of the five regions comes next on F6, which
 * action a key means where focus is, and which one rung of the Esc ladder a press takes. No DOM here, so it is unit
 * tested directly (focus.test.ts, keys.test.ts); regions.tsx is the DOM half.
 */

/** The five regions, in F6 order (V3-04 › Anatomy › Regions). */
export type Region = "banner" | "panels" | "canvas" | "inspector" | "composer";
export const REGIONS: readonly Region[] = ["banner", "panels", "canvas", "inspector", "composer"];

/**
 * F6 (⇧F6 with `back`): the region after `current` that is open, wrapping round; closed regions are skipped. From no
 * region, the first open one (the last, going back). Null when none is open.
 */
export function nextRegion(current: Region | null, open: Iterable<Region>, back = false): Region | null {
  const on = new Set(open);
  const n = REGIONS.length;
  const step = back ? -1 : 1;
  const at = current === null ? (back ? 0 : n - 1) : REGIONS.indexOf(current);
  for (let k = 1; k <= n; k++) {
    const r = REGIONS[(((at + step * k) % n) + n) % n]!;
    if (on.has(r)) return r;
  }
  return null;
}
