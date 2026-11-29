/**
 * The view store (docs/architecture.md, "The editor's three stores"): what this window shows, local and never
 * synced, holding nothing about the project. The shell's slice so far is which island popover is open, whether the
 * chrome is hidden (⌘\) and the depth (Simple or Pro); the camera, panels and hover join it with the slices that need
 * them (#312).
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Depth } from "./session.js";

/** A popover hung off an island (master doc › E07 Islands). One at a time. */
export type Popover = "menu" | "project" | "status" | "session" | "history" | "share";

export interface ViewData {
  popover: Popover | null;
  /** `prefers-reduced-motion`, read once when the editor opens (docs/polish.md). */
  reducedMotion: boolean;
  /** ⌘\ hid all chrome (master doc › E14 System, SY-1): the islands, the navigator and the minimap read it. */
  chromeHidden: boolean;
  /** Simple or Pro (SY-3, SH-15): per person, remembered per project (depth.ts). Switching never moves the canvas. */
  depth: Depth;
}

export interface ViewState extends ViewData {
  /** Opens `p` (closing any other), or closes everything with null. */
  open: (p: Popover | null) => void;
  /** Opens `p`, or closes it when it is the one open. */
  toggle: (p: Popover) => void;
  /** ⌘\: hides all chrome, or brings it back. Hiding closes any open popover. */
  toggleChrome: () => void;
  setDepth: (d: Depth) => void;
}

export type ViewStore = StoreApi<ViewState>;

export function readReducedMotion(): boolean {
  try {
    return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export function createViewStore(init: Partial<ViewData> = {}): ViewStore {
  return createStore<ViewState>((set) => ({
    popover: null,
    reducedMotion: readReducedMotion(),
    chromeHidden: false,
    depth: "pro",
    ...init,
    open: (p) => set((s) => (s.popover === p ? s : { popover: p })),
    toggle: (p) => set((s) => ({ popover: s.popover === p ? null : p })),
    toggleChrome: () => set((s) => (s.chromeHidden ? { chromeHidden: false } : { chromeHidden: true, popover: null })),
    setDepth: (d) => set((s) => (s.depth === d ? s : { depth: d })),
  }));
}
