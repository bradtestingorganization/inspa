/**
 * The view store (docs/architecture.md, "The editor's three stores"): what this window shows, local and never
 * synced, holding nothing about the project. The shell's slice so far is which island popover is open; the camera,
 * panels and hover join it with the slices that need them (#312).
 */
import { createStore, type StoreApi } from "zustand/vanilla";

/** A popover hung off an island: the main menu (the mark) or History (the step counter). One at a time. */
export type Popover = "menu" | "history";

export interface ViewData {
  popover: Popover | null;
  /** `prefers-reduced-motion`, read once when the editor opens (docs/polish.md). */
  reducedMotion: boolean;
}

export interface ViewState extends ViewData {
  /** Opens `p` (closing any other), or closes everything with null. */
  open: (p: Popover | null) => void;
  /** Opens `p`, or closes it when it is the one open. */
  toggle: (p: Popover) => void;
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
    ...init,
    open: (p) => set((s) => (s.popover === p ? s : { popover: p })),
    toggle: (p) => set((s) => ({ popover: s.popover === p ? null : p })),
  }));
}
