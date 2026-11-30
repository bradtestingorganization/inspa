/**
 * The rail's count badges (master doc › E08 Panels, PN-1: "counts in a 16 px badge (ink for checks, orange for
 * comments)"). A panel that knows its count says it here and the rail draws it on the panel's button, so the badge
 * outlives the panel being closed. Checks counts off-token values and contrast (suggestions don't) over every screen
 * that has been read, each by its frame (the Checks panel reads the selected one, backgroundChecks.ts the others);
 * Comments counts the open pins. Null until known, and nothing is drawn for null or 0. One editor per window.
 */
import { createStore } from "zustand/vanilla";

export interface RailCounts {
  /** Checks, by frame id: what each read screen has. */
  checksBy: Readonly<Record<string, number>>;
  comments: number | null;
  /** C: bumped to ask the Comments panel to focus its comment field. */
  compose: number;
  requestCompose: () => void;
  setChecks: (frameId: string, n: number) => void;
  dropChecks: (frameIds: readonly string[]) => void;
  setComments: (n: number | null) => void;
}

export const railCounts = createStore<RailCounts>((set) => ({
  checksBy: {},
  comments: null,
  compose: 0,
  requestCompose: () => set((s) => ({ compose: s.compose + 1 })),
  setChecks: (frameId, n) => set((s) => (s.checksBy[frameId] === n ? s : { checksBy: { ...s.checksBy, [frameId]: n } })),
  dropChecks: (ids) =>
    set((s) => {
      const keep = Object.fromEntries(Object.entries(s.checksBy).filter(([id]) => !ids.includes(id)));
      return Object.keys(keep).length === Object.keys(s.checksBy).length ? s : { checksBy: keep };
    }),
  setComments: (n) => set((s) => (s.comments === n ? s : { comments: n })),
}));

/** The Checks badge: the sum over the screens read, or null when none was. */
export function checksTotal(by: Readonly<Record<string, number>>): number | null {
  const v = Object.values(by);
  return v.length ? v.reduce((a, b) => a + b, 0) : null;
}
