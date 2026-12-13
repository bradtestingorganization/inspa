/**
 * The bridge between the runs and the composer while deciding (master doc › V3-08 Composer, "The capsule becomes the
 * decide strip", RN-8): the runs host (runs/DecideBridge.tsx) offers the newest ×3 run whose options wait for a pick,
 * with its pick command; the composer takes its third shape and draws the strip. A run decided or kept here is not
 * offered again. Per window, never synced.
 */
import { createStore } from "zustand/vanilla";
import type { DecideOption } from "./decide.js";

export interface DecideOffer {
  runId: string;
  prompt: string;
  /** `frameIds` (OP-3): every frame an open run's option shows on; `frameId` is the first. */
  options: Array<DecideOption & { frameId: string; frameIds?: string[] }>;
  /** A pick is on its way (the host is busy with it). */
  busy?: boolean;
}

export interface DecideBridge {
  offer: DecideOffer | null;
  pick: ((runId: string, optionId: string) => void) | null;
  /** Esc / Keep all: the run's `keep`, which settles it (#1732). */
  keep: ((runId: string) => void) | null;
  /** Runs decided or kept as explore drafts here, until the runs store says so (hides the strip at once). */
  done: readonly string[];
  setOffer: (offer: DecideOffer | null, pick: DecideBridge["pick"], keep?: DecideBridge["keep"]) => void;
  finish: (runId: string) => void;
}

export const decideBridge = createStore<DecideBridge>((set) => ({
  offer: null,
  pick: null,
  keep: null,
  done: [],
  setOffer: (offer, pick, keep = null) => set({ offer, pick, keep }),
  finish: (runId) => set((s) => ({ done: s.done.includes(runId) ? s.done : [...s.done, runId], offer: s.offer?.runId === runId ? null : s.offer })),
}));
