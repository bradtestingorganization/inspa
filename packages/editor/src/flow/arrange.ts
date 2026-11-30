/**
 * Arrange by flow (master doc › E05 Flow, FR-15), testable without a DOM: left to right in navigation order from the
 * entry route (/), one column per depth, 80 px between frames and 120 px between rows. The flows' steps set the order;
 * links found in the code (a nav that links every screen to every other) only place the screens no step reaches, so
 * a global nav never folds a flow into one column. Pinned states sit right of
 * their screen, drafts park in a row below everything, unlinked screens go last. Frames moved by hand stay put unless
 * the person chooses Rearrange everything. The glide (320 ms) and the single undo step are the canvas's.
 */

/** 80 px between frames in a row. */
export const COL_GAP = 80;
/** 120 px between rows. */
export const ROW_GAP = 120;
/** The glide to the new places, in ms (instant under reduced motion). */
export const ARRANGE_MS = 320;

export interface ArrangeFrame {
  id: string;
  route: string;
  x: number;
  y: number;
  w: number;
  h: number;
  draft?: boolean;
  /** A pinned state (a modal, a drawer) of this screen: it sits right of it. */
  pinnedOf?: string;
  /** Moved by hand since the last arrange: it stays unless `everything`. */
  moved?: boolean;
}

export interface ArrangeLink {
  from: string;
  to: string;
  /** Found in the code (a link or redirect), not a step of a flow: followed only to reach screens no step reaches. */
  found?: boolean;
}

/**
 * The navigation order and depth of each reachable screen: breadth first from `/` (or the first screen), links in
 * order. The flows' steps go first; then the found links carry on from every screen reached so far, in that order.
 */
export function flowOrder(frames: readonly ArrangeFrame[], links: readonly ArrangeLink[]): { order: string[]; depth: Map<string, number> } {
  const screens = frames.filter((f) => !f.draft && !f.pinnedOf);
  const ids = new Set(screens.map((f) => f.id));
  const entry = screens.find((f) => f.route === "/") ?? screens[0];
  const depth = new Map<string, number>();
  const order: string[] = [];
  if (!entry) return { order, depth };
  const steps = new Map<string, string[]>();
  const found = new Map<string, string[]>();
  for (const l of links) {
    if (!ids.has(l.from) || !ids.has(l.to)) continue;
    const out = l.found ? found : steps;
    out.set(l.from, [...(out.get(l.from) ?? []), l.to]);
  }
  // Breadth first over `order` as it grows: each screen's outgoing links in turn (its steps before its found links).
  const walk = (outs: Map<string, string[]>[]) => {
    for (let i = 0; i < order.length; i++) {
      const id = order[i] as string;
      for (const n of outs.flatMap((out) => out.get(id) ?? [])) {
        if (depth.has(n)) continue;
        depth.set(n, (depth.get(id) as number) + 1);
        order.push(n);
      }
    }
  };
  depth.set(entry.id, 0);
  order.push(entry.id);
  walk([steps]);
  if (found.size) walk([steps, found]);
  return { order, depth };
}

/**
 * Where every frame goes, by id (frames that stay put are left out). One column per depth; the unlinked screens in
 * one more column after the last; the drafts in a row below everything.
 */
export function arrangeByFlow(
  frames: readonly ArrangeFrame[],
  links: readonly ArrangeLink[],
  opts: { everything?: boolean } = {},
): Map<string, { x: number; y: number }> {
  const byId = new Map(frames.map((f) => [f.id, f]));
  const { order, depth } = flowOrder(frames, links);
  const pinned = new Map<string, ArrangeFrame[]>();
  for (const f of frames) if (f.pinnedOf && byId.has(f.pinnedOf)) pinned.set(f.pinnedOf, [...(pinned.get(f.pinnedOf) ?? []), f]);
  const reached = new Set(order);
  const unlinked = frames.filter((f) => !f.draft && !(f.pinnedOf && byId.has(f.pinnedOf)) && !reached.has(f.id));
  const columns: ArrangeFrame[][] = [];
  for (const id of order) {
    const d = depth.get(id) as number;
    (columns[d] ??= []).push(byId.get(id) as ArrangeFrame);
  }
  if (unlinked.length) columns.push(unlinked);

  const place = new Map<string, { x: number; y: number }>();
  const rowW = (f: ArrangeFrame) => f.w + (pinned.get(f.id) ?? []).reduce((n, p) => n + COL_GAP + p.w, 0);
  const rowH = (f: ArrangeFrame) => Math.max(f.h, ...(pinned.get(f.id) ?? []).map((p) => p.h));
  let x = 0;
  let bottom = 0;
  for (const col of columns) {
    if (!col?.length) continue;
    let y = 0;
    for (const f of col) {
      place.set(f.id, { x, y });
      let px = x + f.w + COL_GAP;
      for (const p of pinned.get(f.id) ?? []) {
        place.set(p.id, { x: px, y });
        px += p.w + COL_GAP;
      }
      y += rowH(f) + ROW_GAP;
    }
    bottom = Math.max(bottom, y - ROW_GAP);
    x += Math.max(...col.map(rowW)) + COL_GAP;
  }
  let dx = 0;
  const draftsY = place.size ? bottom + ROW_GAP : 0;
  for (const f of frames.filter((d) => d.draft)) {
    place.set(f.id, { x: dx, y: draftsY });
    dx += f.w + COL_GAP;
  }
  // Pinned states whose screen is gone count as unlinked; already placed above. Hand-moved frames stay.
  if (!opts.everything) for (const f of frames) if (f.moved) place.delete(f.id);
  return place;
}
