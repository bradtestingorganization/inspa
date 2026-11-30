/**
 * The rail's count badges (master doc › E08 Panels, PN-1: "counts in a 16 px badge (ink for checks, orange for
 * comments)"). A panel that knows its count says it here and the rail draws it on the panel's button, so the badge
 * outlives the panel being closed: Checks counts off-token values and contrast (suggestions don't), Comments the open
 * pins. Null until known, and nothing is drawn for null or 0. One editor per window, so one store.
 */
import { createStore } from "zustand/vanilla";

export interface RailCounts {
  checks: number | null;
  comments: number | null;
  set: (key: "checks" | "comments", n: number | null) => void;
}

export const railCounts = createStore<RailCounts>((set) => ({
  checks: null,
  comments: null,
  set: (key, n) => set((s) => (s[key] === n ? s : { [key]: n })),
}));
