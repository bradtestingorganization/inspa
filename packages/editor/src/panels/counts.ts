/**
 * The rail's count badges (master doc › E08 Panels, PN-1: "counts in a 16 px badge (ink for checks, orange for
 * comments)"). A panel that knows its count says it here and the rail draws it on the panel's button, so the badge
 * outlives the panel being closed. Checks keeps the ids of the off-token values and contrast (suggestions don't
 * count) over every screen that has been read, each by its frame (the Checks panel reads the selected one,
 * backgroundChecks.ts the others); the badge counts the distinct ones not dismissed (PN-8, dismissed.ts). Comments counts the
 * open pins. Null until known, and nothing is drawn for null or 0. One editor per window.
 */
import { createStore } from "zustand/vanilla";

export interface RailCounts {
  /** Checks, by frame id: the finding ids each read screen has. */
  checksBy: Readonly<Record<string, readonly string[]>>;
  comments: number | null;
  /** C: bumped to ask the Comments panel to focus its comment field. */
  compose: number;
  requestCompose: () => void;
  /**
   * C's action (E08 PN-9), set by the rail while the host can add a comment: open Comments with its field focused. The
   * composer's + menu row Show comments (V3-08 CM-2, #1310) calls the same handler; null, and the row is left out.
   */
  startComment: (() => void) | null;
  setStartComment: (fn: (() => void) | null) => void;
  setChecks: (frameId: string, ids: readonly string[]) => void;
  /**
   * A Fix was written: its findings are gone from the source, so from every screen that had them, including a screen
   * that can't be read again now (culled, far away). A finding's id is its kind, source and property, the same on every
   * screen. A later read that still finds one puts it back.
   */
  clearChecks: (ids: readonly string[]) => void;
  dropChecks: (frameIds: readonly string[]) => void;
  setComments: (n: number | null) => void;
}

const same = (a: readonly string[] | undefined, b: readonly string[]) => !!a && a.length === b.length && a.every((x, i) => x === b[i]);

export const railCounts = createStore<RailCounts>((set) => ({
  checksBy: {},
  comments: null,
  compose: 0,
  requestCompose: () => set((s) => ({ compose: s.compose + 1 })),
  startComment: null,
  setStartComment: (fn) => set((s) => (s.startComment === fn ? s : { startComment: fn })),
  setChecks: (frameId, ids) => set((s) => (same(s.checksBy[frameId], ids) ? s : { checksBy: { ...s.checksBy, [frameId]: [...ids] } })),
  clearChecks: (gone) =>
    set((s) => {
      let changed = false;
      const next: Record<string, readonly string[]> = {};
      for (const [frameId, ids] of Object.entries(s.checksBy)) {
        const keep = ids.filter((id) => !gone.includes(id));
        if (keep.length !== ids.length) changed = true;
        next[frameId] = keep;
      }
      return changed ? { checksBy: next } : s;
    }),
  dropChecks: (ids) =>
    set((s) => {
      const keep = Object.fromEntries(Object.entries(s.checksBy).filter(([id]) => !ids.includes(id)));
      return Object.keys(keep).length === Object.keys(s.checksBy).length ? s : { checksBy: keep };
    }),
  setComments: (n) => set((s) => (s.comments === n ? s : { comments: n })),
}));

/**
 * The Checks badge: the distinct findings not dismissed over the screens read, or null when none was. A finding's id is
 * its kind, source and property, the same on every screen, so one component that several screens render is one issue,
 * as the all-screens list shows it (#1225; V3-06 T-LS-10: one Fix takes "4 issues" to "3 issues").
 */
export function checksTotal(by: Readonly<Record<string, readonly string[]>>, dismissed: ReadonlySet<string> = new Set()): number | null {
  const v = Object.values(by);
  if (!v.length) return null;
  const ids = new Set<string>();
  for (const list of v) for (const id of list) if (!dismissed.has(id)) ids.add(id);
  return ids.size;
}
